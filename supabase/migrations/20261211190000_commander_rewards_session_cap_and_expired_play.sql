-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='max_session_hours') AND pg_get_functiondef('public.commander_member_play_rewards(bigint,uuid)'::regprocedure) LIKE '%max_session_hours%' AND pg_get_functiondef('public.commander_member_play_rewards(bigint,uuid)'::regprocedure) LIKE '%''expired''%' AND has_function_privilege('service_role','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_member_play_rewards(bigint,uuid)','EXECUTE')
BEGIN;
set local lock_timeout = '2s';

-- A clock nobody stopped is not play. Production holds a 37-hour timed session
-- that would have paid 371 points by itself at the default rate. Each venue sets
-- the longest single sitting it will count.
alter table public.commander_venue_reward_rules
  add column max_session_hours integer not null default 24
  check (max_session_hours between 1 and 72);

-- Points are derived on read, so replacing the function corrects every member's
-- history at once. Two changes from 20261211152000:
--   1. A session whose paid time ran out ('expired') is finished play and earns
--      like an 'ended' one. It earned nothing before.
--   2. No single timed session or recorded seat period counts for longer than
--      the venue's max_session_hours.
create or replace function public.commander_member_play_rewards(p_venue bigint, p_member uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog, public as $$
  with member as (
    select id from public.commander_members where id = p_member and venue_id = p_venue
  ), rule as (
    select 3600::numeric * coalesce(
      (select r.max_session_hours from public.commander_venue_reward_rules r where r.venue_id = p_venue), 24
    ) as cap_seconds
  ), table_time as (
    select s.started_at, coalesce(s.ended_at, statement_timestamp()) as finished_at, s.status,
      case when s.status in ('ended','expired') and s.ended_at <= statement_timestamp() then least(
      extract(epoch from s.ended_at - s.started_at),
      greatest(0, extract(epoch from s.ended_at - s.started_at)
        - 60 * greatest(0, coalesce(s.total_paused_minutes, 0))
        - case when s.paused_at is null then 0 else
          greatest(0, extract(epoch from s.ended_at - greatest(s.started_at, s.paused_at))) end),
      coalesce(s.duration_minutes * 60::numeric, 'Infinity'::numeric),
      rule.cap_seconds
      ) else 0 end as active_seconds
    from public.commander_table_sessions s join member m on m.id = s.member_id cross join rule
    where s.venue_id = p_venue and s.status in ('ended','expired','active','paused','meal_break')
      and coalesce(s.ended_at, statement_timestamp()) > s.started_at
  ), timed_coverage as (
    select coalesce(range_agg(tstzrange(started_at,finished_at,'[)')), '{}'::tstzmultirange) as covered
    from table_time
  ), occupied as (
    select coalesce(range_agg(tstzrange(
      s.started_at, least(s.ended_at, s.started_at + rule.cap_seconds * interval '1 second'), '[)'
    )), '{}'::tstzmultirange) as covered
    from public.commander_reward_seat_intervals s join member m on m.id=s.member_id cross join rule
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
