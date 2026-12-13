-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='program_name') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='template_key') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='vip_label') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='vip_perk') AND pg_get_functiondef('public.commander_member_play_rewards(bigint,uuid)'::regprocedure) LIKE '%coalesce(r.enabled, false)%' AND has_function_privilege('service_role','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_member_play_rewards(bigint,uuid)','EXECUTE')
BEGIN;
set local lock_timeout = '2s';

-- Earned Venue Rewards is strictly opt-in: venues without a configured row have
-- rewards disabled and hidden until the owner sets up a program (from one of
-- the 5 pre-made templates or fully customized during account setup / Settings).
alter table public.commander_venue_reward_rules
  alter column enabled set default false,
  add column if not exists template_key text
    check (template_key is null or char_length(trim(template_key)) between 1 and 40),
  add column if not exists program_name text not null default 'Earned Venue Rewards'
    check (char_length(trim(program_name)) between 1 and 80),
  add column if not exists standard_label text not null default 'Standard'
    check (char_length(trim(standard_label)) between 1 and 40),
  add column if not exists gold_label text not null default 'Gold'
    check (char_length(trim(gold_label)) between 1 and 40),
  add column if not exists platinum_label text not null default 'Platinum'
    check (char_length(trim(platinum_label)) between 1 and 40),
  add column if not exists vip_label text not null default 'VIP'
    check (char_length(trim(vip_label)) between 1 and 40),
  add column if not exists standard_perk text not null default ''
    check (char_length(standard_perk) <= 120),
  add column if not exists gold_perk text not null default ''
    check (char_length(gold_perk) <= 120),
  add column if not exists platinum_perk text not null default ''
    check (char_length(platinum_perk) <= 120),
  add column if not exists vip_perk text not null default ''
    check (char_length(vip_perk) <= 120);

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
    select occupied.covered - timed_coverage.covered as credited from occupied cross join timed_coverage
    union all
    select tstzmultirange(tstzrange(started_at,started_at + active_seconds * interval '1 second','[)'))
    from table_time where active_seconds > 0
  ), spans as (
    select unnest(range_agg(credited)) as span from credits
  ), totals as (
    select coalesce(sum(extract(epoch from upper(span) - lower(span))), 0) as seconds from spans
  ), score as (
    select
      t.seconds,
      (r.venue_id is not null) as configured,
      coalesce(r.enabled, false) as enabled,
      case when coalesce(r.enabled, false) then floor(t.seconds * coalesce(r.points_per_hour, 10) / 3600) else 0 end as points,
      coalesce(r.gold_points, 100) as gold,
      coalesce(r.platinum_points, 250) as platinum,
      coalesce(r.vip_points, 500) as vip,
      r.template_key,
      coalesce(r.program_name, 'Earned Venue Rewards') as program_name,
      coalesce(r.standard_label, 'Standard') as standard_label,
      coalesce(r.gold_label, 'Gold') as gold_label,
      coalesce(r.platinum_label, 'Platinum') as platinum_label,
      coalesce(r.vip_label, 'VIP') as vip_label,
      coalesce(r.standard_perk, '') as standard_perk,
      coalesce(r.gold_perk, '') as gold_perk,
      coalesce(r.platinum_perk, '') as platinum_perk,
      coalesce(r.vip_perk, '') as vip_perk
    from totals t left join public.commander_venue_reward_rules r on r.venue_id = p_venue
  )
  select jsonb_build_object(
    'configured', configured,
    'enabled', enabled,
    'hours', round(seconds / 3600, 2),
    'points', points,
    'tier', case when points >= vip then 'VIP' when points >= platinum then 'Platinum' when points >= gold then 'Gold' else 'Standard' end,
    'next_tier', case when not enabled or points >= vip then null when points >= platinum then 'VIP' when points >= gold then 'Platinum' else 'Gold' end,
    'points_to_next', case when not enabled or points >= vip then 0 when points >= platinum then vip - points when points >= gold then platinum - points else gold - points end,
    'template_key', template_key,
    'program_name', program_name,
    'tier_label', case when points >= vip then vip_label when points >= platinum then platinum_label when points >= gold then gold_label else standard_label end,
    'next_tier_label', case when not enabled or points >= vip then null when points >= platinum then vip_label when points >= gold then platinum_label else gold_label end,
    'tier_perk', case when points >= vip then vip_perk when points >= platinum then platinum_perk when points >= gold then gold_perk else standard_perk end
  )
  from score where exists (select from member);
$$;
revoke all on function public.commander_member_play_rewards(bigint, uuid) from public, anon, authenticated;
grant execute on function public.commander_member_play_rewards(bigint, uuid) to service_role;

COMMIT;
