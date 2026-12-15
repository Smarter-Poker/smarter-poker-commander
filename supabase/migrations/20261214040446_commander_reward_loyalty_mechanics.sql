-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='promo_schedule') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='game_multipliers') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_members' AND column_name='referred_by_member_id') AND to_regclass('public.commander_reward_store_items') IS NOT NULL AND to_regclass('public.commander_reward_redemptions') IS NOT NULL AND to_regclass('public.idx_commander_reward_adjustments_auto_source') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_reward_store_items'::regclass) AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_reward_redemptions'::regclass) AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_session_bonus(bigint,uuid)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_reward_session_bonus(bigint,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_award_referral(bigint,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_award_birthday(bigint,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_redeem(bigint,uuid,uuid,uuid,text,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_reward_spendable(bigint,uuid)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_reward_redeem(bigint,uuid,uuid,uuid,text,uuid)'),'EXECUTE')
-- Club Commander Phase 3 / Phase 3: loyalty mechanics (2026-12-14).
--
-- Bonus points are written as rows in commander_reward_point_adjustments with
-- an `auto:` source key, so the existing rewards evaluation (which already sums
-- adjustments inside the season window) counts them, the player's history shows
-- each one, and a unique index on the key makes every award happen once.
--
-- 1. Scheduled multiplier windows (promo_schedule): e.g. Mon-Thu 10:00-14:00 2x.
--    When a session ends, the active play time inside a window earns
--    (multiplier - 1) x the normal hourly points as a bonus. Windows are in the
--    club's time zone; one that ends before it starts runs past midnight.
-- 2. Game multipliers (game_multipliers): by game type and/or stakes of the
--    table the session ended on, e.g. 5/10 = 1.5x, PLO = 1.25x. The highest
--    matching rule applies, once per session.
-- 3. Play streak: playing on streak_days different days in one week (Mon-Sun,
--    club time zone) earns streak_bonus once that week.
-- 4. Referral: when a member referred by another member buys a first
--    membership, the referrer earns referral_bonus once per referred member.
-- 5. Birthday: within 3 days of a member's birthday, the first check-in earns
--    birthday_bonus once that year.
-- 6. Spendable rewards store: items with a points cost. Spending reduces the
--    spendable balance (this season's points minus this season's redemptions)
--    and never the season points that decide tier rank.

begin;
set local lock_timeout = '5s';

alter table public.commander_venue_reward_rules
  add column if not exists promo_schedule jsonb not null default '[]'::jsonb,
  add column if not exists game_multipliers jsonb not null default '[]'::jsonb,
  add column if not exists streak_days integer not null default 0 check (streak_days between 0 and 7),
  add column if not exists streak_bonus integer not null default 0 check (streak_bonus between 0 and 100000),
  add column if not exists referral_bonus integer not null default 0 check (referral_bonus between 0 and 100000),
  add column if not exists birthday_bonus integer not null default 0 check (birthday_bonus between 0 and 100000),
  add column if not exists store_enabled boolean not null default false;

alter table public.commander_members
  add column if not exists referred_by_member_id uuid;

alter table public.commander_reward_point_adjustments
  drop constraint if exists commander_reward_point_adjustments_source_check;
alter table public.commander_reward_point_adjustments
  add constraint commander_reward_point_adjustments_source_check check (
    source = any (array['manager_bonus','status_match','csv_import','promo_bonus','correction'])
    or source ~ '^auto:(session|streak|referral|birthday):[0-9A-Za-z:-]{1,120}$');

create unique index if not exists idx_commander_reward_adjustments_auto_source
  on public.commander_reward_point_adjustments (venue_id, source) where source like 'auto:%';

create table if not exists public.commander_reward_store_items (
  id uuid primary key default gen_random_uuid(),
  venue_id bigint not null,
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 200),
  cost_points integer not null check (cost_points between 1 and 10000000),
  stock integer check (stock is null or stock >= 0),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_commander_reward_store_items_venue on public.commander_reward_store_items (venue_id, sort_order);

create table if not exists public.commander_reward_redemptions (
  id uuid primary key default gen_random_uuid(),
  venue_id bigint not null,
  member_id uuid not null,
  item_id uuid not null references public.commander_reward_store_items(id),
  item_name text not null,
  cost_points integer not null check (cost_points > 0),
  cadence_bucket text not null,
  operation_id uuid not null unique,
  created_by uuid not null,
  created_by_name text not null default '',
  voided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_commander_reward_redemptions_member
  on public.commander_reward_redemptions (venue_id, member_id, cadence_bucket) where voided_at is null;

alter table public.commander_reward_store_items enable row level security;
alter table public.commander_reward_redemptions enable row level security;
revoke all on public.commander_reward_store_items, public.commander_reward_redemptions from public, anon, authenticated, service_role;
grant select, insert, update on public.commander_reward_store_items, public.commander_reward_redemptions to service_role;

-- ---------------------------------------------------------------- session bonus

create or replace function public.commander_reward_session_bonus(p_venue bigint, p_session uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  s public.commander_table_sessions%rowtype;
  r public.commander_venue_reward_rules%rowtype;
  tz text;
  wall numeric;
  active numeric;
  ratio numeric;
  window_seconds numeric := 0;
  window_bonus numeric := 0;
  w jsonb;
  mult numeric;
  game_mult numeric := 1;
  t_game text;
  t_stakes text;
  g jsonb;
  bonus integer;
  streak_key text;
  days_played integer;
  awarded jsonb := '[]'::jsonb;
begin
  select * into s from public.commander_table_sessions where id=p_session and venue_id=p_venue;
  if not found or s.member_id is null or s.ended_at is null or s.status not in ('ended','expired') then
    return jsonb_build_object('awarded', awarded, 'skipped', 'not an ended member session');
  end if;
  select * into r from public.commander_venue_reward_rules where venue_id=p_venue;
  if not found or not r.enabled then
    return jsonb_build_object('awarded', awarded, 'skipped', 'rewards off');
  end if;
  tz := coalesce(nullif((select v.timezone from public.poker_venues v where v.id=p_venue),''),'America/Chicago');

  wall := greatest(0, extract(epoch from s.ended_at - s.started_at));
  active := least(greatest(0, wall - 60*greatest(0,coalesce(s.total_paused_minutes,0))), 3600.0*coalesce(r.max_session_hours,24));
  if active <= 0 or wall <= 0 then
    return jsonb_build_object('awarded', awarded, 'skipped', 'no active time');
  end if;
  ratio := active / wall;

  -- 1. Scheduled windows: active seconds inside each window, by local day.
  for w in select * from jsonb_array_elements(coalesce(r.promo_schedule,'[]'::jsonb)) loop
    mult := least(5, greatest(1, coalesce((w->>'multiplier')::numeric, 1)));
    continue when mult <= 1;
    select coalesce(sum(greatest(0, extract(epoch from
             least(s.ended_at, (d + (w->>'end')::time + case when (w->>'end')::time <= (w->>'start')::time then interval '1 day' else interval '0' end) at time zone tz)
           - greatest(s.started_at, (d + (w->>'start')::time) at time zone tz)))), 0)
      into window_seconds
      from generate_series((timezone(tz, s.started_at))::date - 1, (timezone(tz, s.ended_at))::date, interval '1 day') as d
     where extract(isodow from d)::int = any (
       select jsonb_array_elements_text(coalesce(w->'days','[]'::jsonb))::int);
    window_bonus := window_bonus + window_seconds * ratio * coalesce(r.points_per_hour,0) / 3600.0 * (mult - 1);
  end loop;

  -- 2. Game multiplier from the table the session ended on (highest match).
  select lower(coalesce(t.game_type,'')), lower(replace(coalesce(t.stakes,''),' ',''))
    into t_game, t_stakes
    from public.commander_tables t where t.venue_id=p_venue and t.table_number=s.table_number limit 1;
  for g in select * from jsonb_array_elements(coalesce(r.game_multipliers,'[]'::jsonb)) loop
    mult := least(5, greatest(1, coalesce((g->>'multiplier')::numeric, 1)));
    if (nullif(trim(coalesce(g->>'game_type','')),'') is null or lower(trim(g->>'game_type')) = t_game)
       and (nullif(trim(coalesce(g->>'stakes','')),'') is null or lower(replace(g->>'stakes',' ','')) = t_stakes)
       and (nullif(trim(coalesce(g->>'game_type','')),'') is not null or nullif(trim(coalesce(g->>'stakes','')),'') is not null)
       and mult > game_mult then
      game_mult := mult;
    end if;
  end loop;

  bonus := floor(window_bonus + active * coalesce(r.points_per_hour,0) / 3600.0 * (game_mult - 1))::integer;
  if bonus > 0 then
    insert into public.commander_reward_point_adjustments(venue_id,member_id,points_delta,source,reason,created_by_name)
      values (p_venue, s.member_id, bonus, 'auto:session:'||s.id,
        left(concat_ws(' + ',
          case when window_bonus >= 1 then 'Bonus Window' end,
          case when game_mult > 1 then format('%sx Game', trim(to_char(game_mult,'FM9.99'))) end), 200),
        'Rewards')
      on conflict (venue_id, source) where source like 'auto:%' do nothing;
    if found then awarded := awarded || jsonb_build_object('kind','session','points',bonus); end if;
  end if;

  -- 3. Play streak for this week.
  if coalesce(r.streak_days,0) > 0 and coalesce(r.streak_bonus,0) > 0 then
    streak_key := 'auto:streak:'||s.member_id||':'||to_char(timezone(tz, s.ended_at),'IYYY-IW');
    select count(distinct (timezone(tz, x.started_at))::date) into days_played
      from public.commander_table_sessions x
     where x.venue_id=p_venue and x.member_id=s.member_id and x.status in ('ended','expired')
       and to_char(timezone(tz, x.started_at),'IYYY-IW') = to_char(timezone(tz, s.ended_at),'IYYY-IW');
    if days_played >= r.streak_days then
      insert into public.commander_reward_point_adjustments(venue_id,member_id,points_delta,source,reason,created_by_name)
        values (p_venue, s.member_id, r.streak_bonus, streak_key, format('Play Streak: %s Days This Week', r.streak_days), 'Rewards')
        on conflict (venue_id, source) where source like 'auto:%' do nothing;
      if found then awarded := awarded || jsonb_build_object('kind','streak','points',r.streak_bonus); end if;
    end if;
  end if;

  return jsonb_build_object('awarded', awarded);
end $function$;

-- ---------------------------------------------------------------- referral

create or replace function public.commander_reward_award_referral(p_venue bigint, p_member uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  r public.commander_venue_reward_rules%rowtype;
begin
  select * into m from public.commander_members where id=p_member and venue_id=p_venue;
  if not found or m.referred_by_member_id is null or m.referred_by_member_id = m.id then
    return jsonb_build_object('awarded', false);
  end if;
  select * into r from public.commander_venue_reward_rules where venue_id=p_venue;
  if not found or not r.enabled or coalesce(r.referral_bonus,0) <= 0 then return jsonb_build_object('awarded', false); end if;
  if not exists (select 1 from public.commander_members where id=m.referred_by_member_id and venue_id=p_venue) then
    return jsonb_build_object('awarded', false);
  end if;
  if not exists (select 1 from public.commander_cashier_memberships l join public.commander_cash_transactions tx on tx.id=l.transaction_id
                  where l.member_id=p_member and tx.venue_id=p_venue and tx.voided_at is null) then
    return jsonb_build_object('awarded', false);
  end if;
  insert into public.commander_reward_point_adjustments(venue_id,member_id,points_delta,source,reason,created_by_name)
    values (p_venue, m.referred_by_member_id, r.referral_bonus, 'auto:referral:'||p_member,
      left('Referral: '||trim(concat_ws(' ',m.first_name,m.last_name)), 200), 'Rewards')
    on conflict (venue_id, source) where source like 'auto:%' do nothing;
  return jsonb_build_object('awarded', found, 'points', r.referral_bonus, 'referrer', m.referred_by_member_id);
end $function$;

-- ---------------------------------------------------------------- birthday

create or replace function public.commander_reward_award_birthday(p_venue bigint, p_member uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  r public.commander_venue_reward_rules%rowtype;
  tz text;
  today date;
  bday date;
begin
  select * into m from public.commander_members where id=p_member and venue_id=p_venue;
  if not found or m.date_of_birth is null then return jsonb_build_object('birthday_week', false, 'awarded', false); end if;
  tz := coalesce(nullif((select v.timezone from public.poker_venues v where v.id=p_venue),''),'America/Chicago');
  today := (timezone(tz, now()))::date;
  -- This year's birthday; Feb 29 falls on Feb 28 in other years.
  bday := make_date(extract(year from today)::int, extract(month from m.date_of_birth)::int,
    least(extract(day from m.date_of_birth)::int,
          extract(day from (make_date(extract(year from today)::int, extract(month from m.date_of_birth)::int, 1) + interval '1 month - 1 day'))::int));
  if abs(today - bday) > 3 then
    -- Near a year boundary the closest birthday may be last or next year.
    if abs(today - (bday + interval '1 year')::date) <= 3 then bday := (bday + interval '1 year')::date;
    elsif abs(today - (bday - interval '1 year')::date) <= 3 then bday := (bday - interval '1 year')::date;
    else return jsonb_build_object('birthday_week', false, 'awarded', false);
    end if;
  end if;
  select * into r from public.commander_venue_reward_rules where venue_id=p_venue;
  if not found or not r.enabled or coalesce(r.birthday_bonus,0) <= 0 then
    return jsonb_build_object('birthday_week', true, 'awarded', false, 'birthday', bday);
  end if;
  insert into public.commander_reward_point_adjustments(venue_id,member_id,points_delta,source,reason,created_by_name)
    values (p_venue, p_member, r.birthday_bonus, 'auto:birthday:'||p_member||':'||extract(year from bday)::int, 'Happy Birthday', 'Rewards')
    on conflict (venue_id, source) where source like 'auto:%' do nothing;
  return jsonb_build_object('birthday_week', true, 'awarded', found, 'points', r.birthday_bonus, 'birthday', bday);
end $function$;

-- ---------------------------------------------------------------- store

create or replace function public.commander_reward_spendable(p_venue bigint, p_member uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  ev jsonb;
  spent integer;
begin
  ev := public.commander_member_play_rewards_eval(p_venue, p_member, null);
  if ev is null then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  select coalesce(sum(cost_points),0) into spent from public.commander_reward_redemptions
   where venue_id=p_venue and member_id=p_member and cadence_bucket=ev->>'cadence_bucket' and voided_at is null;
  return jsonb_build_object('season_points', coalesce((ev->>'points')::int,0), 'spent', spent,
    'spendable', greatest(0, coalesce((ev->>'points')::int,0) - spent), 'cadence_bucket', ev->>'cadence_bucket',
    'enabled', coalesce((ev->>'enabled')::boolean,false));
end $function$;

create or replace function public.commander_reward_redeem(
  p_venue bigint, p_member uuid, p_item uuid, p_actor uuid, p_actor_name text, p_operation uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  it public.commander_reward_store_items%rowtype;
  red public.commander_reward_redemptions%rowtype;
  r public.commander_venue_reward_rules%rowtype;
  bal jsonb;
begin
  if p_member is null or p_item is null or p_actor is null or p_operation is null then
    raise exception using errcode='22023',message='Invalid Redemption';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('reward_redeem:'||p_operation,0));
  select * into red from public.commander_reward_redemptions where operation_id=p_operation;
  if found then
    if red.member_id <> p_member or red.item_id <> p_item or red.venue_id <> p_venue then
      raise exception using errcode='23505',message='The Redemption Key Belongs To Another Request';
    end if;
    return jsonb_build_object('redemption',to_jsonb(red),'replayed',true);
  end if;
  select * into m from public.commander_members where id=p_member and venue_id=p_venue for update;
  if not found then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  if m.membership_status in ('suspended','banned','self_excluded') then
    raise exception using errcode='22023',message='This Member Card Is Restricted';
  end if;
  select * into r from public.commander_venue_reward_rules where venue_id=p_venue;
  if not found or not r.enabled or not r.store_enabled then
    raise exception using errcode='22023',message='The Rewards Store Is Off At This Club';
  end if;
  select * into it from public.commander_reward_store_items where id=p_item and venue_id=p_venue and is_active for update;
  if not found then raise exception using errcode='22023',message='Reward Not Available'; end if;
  if it.stock is not null and it.stock <= 0 then raise exception using errcode='22023',message='Reward Is Out Of Stock'; end if;
  bal := public.commander_reward_spendable(p_venue, p_member);
  if (bal->>'spendable')::int < it.cost_points then
    raise exception using errcode='22023',message=format('Not Enough Points: %s Available, %s Needed', bal->>'spendable', it.cost_points);
  end if;
  insert into public.commander_reward_redemptions(venue_id,member_id,item_id,item_name,cost_points,cadence_bucket,operation_id,created_by,created_by_name)
    values (p_venue,p_member,it.id,it.name,it.cost_points,bal->>'cadence_bucket',p_operation,p_actor,coalesce(p_actor_name,''))
    returning * into red;
  if it.stock is not null then
    update public.commander_reward_store_items set stock=stock-1, updated_at=now() where id=it.id;
  end if;
  return jsonb_build_object('redemption',to_jsonb(red),'spendable',(bal->>'spendable')::int - it.cost_points,'replayed',false);
end $function$;

-- ---------------------------------------------------------------- privileges

revoke all on function public.commander_reward_session_bonus(bigint,uuid) from public, anon, authenticated;
revoke all on function public.commander_reward_award_referral(bigint,uuid) from public, anon, authenticated;
revoke all on function public.commander_reward_award_birthday(bigint,uuid) from public, anon, authenticated;
revoke all on function public.commander_reward_spendable(bigint,uuid) from public, anon, authenticated;
revoke all on function public.commander_reward_redeem(bigint,uuid,uuid,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.commander_reward_session_bonus(bigint,uuid) to service_role;
grant execute on function public.commander_reward_award_referral(bigint,uuid) to service_role;
grant execute on function public.commander_reward_award_birthday(bigint,uuid) to service_role;
grant execute on function public.commander_reward_spendable(bigint,uuid) to service_role;
grant execute on function public.commander_reward_redeem(bigint,uuid,uuid,uuid,text,uuid) to service_role;

commit;
