-- @live-proof: to_regprocedure('public.commander_member_play_rewards(bigint,uuid)') IS NOT NULL AND to_regclass('public.commander_venue_reward_rules') IS NOT NULL AND to_regclass('public.commander_reward_seat_intervals') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.commander_table_seats'::regclass AND tgname='commander_track_reward_seat' AND tgenabled <> 'D') AND has_function_privilege('service_role','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_member_play_rewards(bigint,uuid)','EXECUTE')
BEGIN;
set local lock_timeout = '2s';

create table public.commander_venue_reward_rules (
  venue_id bigint primary key references public.poker_venues(id),
  enabled boolean not null default true,
  points_per_hour integer not null default 10 check (points_per_hour between 1 and 10000),
  gold_points integer not null default 100 check (gold_points > 0),
  platinum_points integer not null default 250 check (platinum_points > gold_points),
  vip_points integer not null default 500 check (vip_points > platinum_points and vip_points <= 1000000000),
  revision uuid not null default pg_catalog.gen_random_uuid()
);
alter table public.commander_venue_reward_rules enable row level security;
revoke all on public.commander_venue_reward_rules from public, anon, authenticated, service_role;
grant select, insert, update on public.commander_venue_reward_rules to service_role;

-- Keep grandfathered cards, access, and settlement/void receipts. Old checkout
-- instances also reject these rows because the settlement RPC requires is_active.
update public.commander_membership_plans
set is_active = false, updated_at = transaction_timestamp()
where is_active is true and (
  trim(tier) ~* '^(standard|gold|platinum|vip)([[:space:]_-]+(reward|rewards|member|membership|plan|pass|tier|status|perks))*$'
  or trim(name) ~* '^(standard|gold|platinum|vip)([[:space:]_-]+(reward|rewards|member|membership|plan|pass|tier|status|perks))*$'
);
alter table public.commander_membership_plans
  add constraint commander_earned_status_not_saleable check (
    is_active is not true or (
      trim(tier) !~* '^(standard|gold|platinum|vip)([[:space:]_-]+(reward|rewards|member|membership|plan|pass|tier|status|perks))*$'
      and trim(name) !~* '^(standard|gold|platinum|vip)([[:space:]_-]+(reward|rewards|member|membership|plan|pass|tier|status|perks))*$'
    )
  ) not valid;

create index commander_table_sessions_ended_member_venue_idx
  on public.commander_table_sessions (venue_id, member_id) where status in ('ended','active','paused','meal_break');

-- Record exact service-authorized occupied periods for untimed rooms. No
-- history is inferred from a name, an unverified user, or a preexisting seat.
create table public.commander_reward_seat_intervals (
  id bigint generated always as identity primary key,
  venue_id bigint not null,
  table_number integer not null,
  seat_number integer not null,
  member_id uuid not null,
  started_at timestamptz not null,
  ended_at timestamptz,
  check (ended_at is null or ended_at >= started_at)
);
alter table public.commander_reward_seat_intervals enable row level security;
revoke all on public.commander_reward_seat_intervals from public, anon, authenticated, service_role;
grant select, insert, update on public.commander_reward_seat_intervals to service_role;
create unique index commander_reward_open_seat_idx on public.commander_reward_seat_intervals
  (venue_id, table_number, seat_number) where ended_at is null;
create index commander_reward_member_seat_idx on public.commander_reward_seat_intervals
  (venue_id, member_id) where ended_at is not null;

create function public.commander_record_reward_seat()
returns trigger language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  stamp timestamptz := clock_timestamp();
  member_key uuid;
begin
  -- Core service writes (and existing postgres-owned seat RPCs) are the
  -- trusted producer. This trigger grants no table access to browser roles.
  if current_user not in ('service_role', 'postgres') then return null; end if;
  if TG_OP = 'UPDATE' then
    if row(old.venue_id,old.table_number,old.seat_number,old.status,old.away_status,old.member_id,old.seated_at)
       is not distinct from row(new.venue_id,new.table_number,new.seat_number,new.status,new.away_status,new.member_id,new.seated_at)
    then return null; end if;
  end if;
  if TG_OP <> 'INSERT' then
    update public.commander_reward_seat_intervals
    set ended_at = greatest(stamp, started_at)
    where venue_id = old.venue_id and table_number = old.table_number
      and seat_number = old.seat_number and ended_at is null;
  end if;
  if TG_OP = 'DELETE' then return null; end if;
  if new.status is distinct from 'occupied' or new.away_status is not null then return null; end if;
  if new.member_id is not null then
    select m.id into member_key from public.commander_members m where m.id = new.member_id and m.venue_id = new.venue_id;
  else
    -- The cash-game desk writes the mirrored game seat before the physical
    -- seat. Accept only a unique exact ID present in this venue's member list.
    select (array_agg(distinct m.id))[1] into member_key
    from public.commander_tables t
    join public.commander_games g on g.table_id=t.id and g.venue_id=t.venue_id
    join public.commander_seats s on s.game_id=g.id and s.seat_number=new.seat_number
    join public.commander_members m on m.id=s.player_id and m.venue_id=t.venue_id
    where t.venue_id=new.venue_id and t.table_number=new.table_number
      and g.status in ('running','waiting','active') and s.status='occupied'
      and s.seated_at=new.seated_at
    having count(distinct m.id)=1;
  end if;
  if member_key is not null then
    insert into public.commander_reward_seat_intervals(venue_id,table_number,seat_number,member_id,started_at)
    values(new.venue_id,new.table_number,new.seat_number,member_key,stamp)
    on conflict (venue_id,table_number,seat_number) where ended_at is null do nothing;
  end if;
  return null;
end;
$$;
revoke all on function public.commander_record_reward_seat() from public, anon, authenticated, service_role;
create trigger commander_track_reward_seat
after insert or update or delete on public.commander_table_seats
for each row execute function public.commander_record_reward_seat();

create function public.commander_member_play_rewards(p_venue bigint, p_member uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog, public as $$
  with member as (
    select id from public.commander_members where id = p_member and venue_id = p_venue
  ), table_time as (
    select s.started_at, coalesce(s.ended_at, statement_timestamp()) as finished_at, s.status,
      case when s.status = 'ended' and s.ended_at <= statement_timestamp() then least(
      extract(epoch from s.ended_at - s.started_at),
      greatest(0, extract(epoch from s.ended_at - s.started_at)
        - 60 * greatest(0, coalesce(s.total_paused_minutes, 0))
        - case when s.paused_at is null then 0 else
          greatest(0, extract(epoch from s.ended_at - greatest(s.started_at, s.paused_at))) end),
      coalesce(s.duration_minutes * 60::numeric, 'Infinity'::numeric)
      ) else 0 end as active_seconds
    from public.commander_table_sessions s join member m on m.id = s.member_id
    where s.venue_id = p_venue and s.status in ('ended','active','paused','meal_break')
      and coalesce(s.ended_at, statement_timestamp()) > s.started_at
  ), timed_coverage as (
    select coalesce(range_agg(tstzrange(started_at,finished_at,'[)')), '{}'::tstzmultirange) as covered
    from table_time
  ), occupied as (
    select coalesce(range_agg(tstzrange(s.started_at,s.ended_at,'[)')), '{}'::tstzmultirange) as covered
    from public.commander_reward_seat_intervals s join member m on m.id=s.member_id
    where s.venue_id=p_venue and s.ended_at > s.started_at and s.ended_at <= statement_timestamp()
  ), credits as (
    -- Prefer authoritative timed coverage including pauses. Untimed tracking
    -- only adds the otherwise unrepresented portion of a physical seat visit.
    select occupied.covered - timed_coverage.covered as credited from occupied cross join timed_coverage
    union all
    select tstzmultirange(tstzrange(started_at,started_at + active_seconds * interval '1 second','[)'))
    from table_time where active_seconds > 0
  ), spans as (
    select unnest(range_agg(credited)) as span from credits
  ), totals as (
    select coalesce(sum(extract(epoch from upper(span) - lower(span))), 0) as seconds from spans
  ), score as (
    select t.seconds, coalesce(r.enabled, true) as enabled,
      case when coalesce(r.enabled, true) then floor(t.seconds * coalesce(r.points_per_hour, 10) / 3600) else 0 end as points,
      coalesce(r.gold_points, 100) as gold, coalesce(r.platinum_points, 250) as platinum,
      coalesce(r.vip_points, 500) as vip
    from totals t left join public.commander_venue_reward_rules r on r.venue_id = p_venue
  )
  select jsonb_build_object(
    'enabled', enabled, 'hours', round(seconds / 3600, 2), 'points', points,
    'tier', case when points >= vip then 'VIP' when points >= platinum then 'Platinum' when points >= gold then 'Gold' else 'Standard' end,
    'next_tier', case when not enabled or points >= vip then null when points >= platinum then 'VIP' when points >= gold then 'Platinum' else 'Gold' end,
    'points_to_next', case when not enabled or points >= vip then 0 when points >= platinum then vip - points when points >= gold then platinum - points else gold - points end
  )
  from score where exists (select from member);
$$;
revoke all on function public.commander_member_play_rewards(bigint, uuid) from public, anon, authenticated;
grant execute on function public.commander_member_play_rewards(bigint, uuid) to service_role;

COMMIT;
