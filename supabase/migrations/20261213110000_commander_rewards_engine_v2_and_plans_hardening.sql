-- @live-proof: to_regclass('public.commander_reward_point_adjustments') IS NOT NULL AND to_regclass('public.commander_reward_tier_events') IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='tier_count') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='reset_cadence') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='publish_on_public_page') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_membership_plans' AND column_name='price_change_policy') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_membership_plans' AND column_name='price_history') AND to_regprocedure('public.commander_member_play_rewards_eval(bigint,uuid,jsonb)') IS NOT NULL AND has_function_privilege('service_role','public.commander_member_play_rewards_eval(bigint,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_member_play_rewards_eval(bigint,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_member_play_rewards_eval(bigint,uuid,jsonb)','EXECUTE') AND to_regprocedure('public.commander_venue_rewards_summary(bigint,jsonb)') IS NOT NULL AND has_function_privilege('service_role','public.commander_venue_rewards_summary(bigint,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_venue_rewards_summary(bigint,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_venue_rewards_summary(bigint,jsonb)','EXECUTE') AND has_function_privilege('service_role','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_member_play_rewards(bigint,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_member_play_rewards(bigint,uuid)','EXECUTE')
BEGIN;
set local lock_timeout = '2s';

-- 1. Extend commander_venue_reward_rules with 3-5 tiers, approved accent colors,
--    structured automated tier perks, reset cadence, tournament entry points,
--    promo multiplier, and opt-in public directory publishing.
alter table public.commander_venue_reward_rules
  add column if not exists tier_count integer not null default 4
    check (tier_count between 3 and 5),
  add column if not exists tier5_label text not null default 'Elite'
    check (char_length(trim(tier5_label)) between 1 and 40),
  add column if not exists tier5_points integer not null default 1000
    check (tier5_points between 1 and 1000000000),
  add column if not exists tier5_perk text not null default ''
    check (char_length(tier5_perk) <= 120),
  add column if not exists standard_color text not null default '#7F97B0'
    check (standard_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists gold_color text not null default '#1054AE'
    check (gold_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists platinum_color text not null default '#BDD0E2'
    check (platinum_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists vip_color text not null default '#0C55C0'
    check (vip_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists tier5_color text not null default '#F2F7FF'
    check (tier5_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists gold_comp_multiplier numeric(5,2) not null default 1.00
    check (gold_comp_multiplier between 1.00 and 10.00),
  add column if not exists platinum_comp_multiplier numeric(5,2) not null default 1.00
    check (platinum_comp_multiplier between 1.00 and 10.00),
  add column if not exists vip_comp_multiplier numeric(5,2) not null default 1.00
    check (vip_comp_multiplier between 1.00 and 10.00),
  add column if not exists tier5_comp_multiplier numeric(5,2) not null default 1.00
    check (tier5_comp_multiplier between 1.00 and 10.00),
  add column if not exists gold_seat_discount_pct integer not null default 0
    check (gold_seat_discount_pct between 0 and 100),
  add column if not exists platinum_seat_discount_pct integer not null default 0
    check (platinum_seat_discount_pct between 0 and 100),
  add column if not exists vip_seat_discount_pct integer not null default 0
    check (vip_seat_discount_pct between 0 and 100),
  add column if not exists tier5_seat_discount_pct integer not null default 0
    check (tier5_seat_discount_pct between 0 and 100),
  add column if not exists gold_priority_waitlist boolean not null default false,
  add column if not exists platinum_priority_waitlist boolean not null default false,
  add column if not exists vip_priority_waitlist boolean not null default false,
  add column if not exists tier5_priority_waitlist boolean not null default false,
  add column if not exists reset_cadence text not null default 'lifetime'
    check (reset_cadence in ('lifetime', 'annual', 'quarterly', 'monthly')),
  add column if not exists points_per_tournament integer not null default 0
    check (points_per_tournament between 0 and 100000),
  add column if not exists promo_multiplier numeric(4,2) not null default 1.00
    check (promo_multiplier between 1.00 and 10.00),
  add column if not exists promo_multiplier_label text not null default ''
    check (char_length(promo_multiplier_label) <= 60),
  add column if not exists publish_on_public_page boolean not null default false;

-- Replace the legacy unconditional `vip_points > platinum_points` check so
-- 3-tier programs (`tier_count = 3`, where Tier 4 is inactive) can set any
-- Tier 3 threshold without being blocked by a hidden `vip_points` column.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.commander_venue_reward_rules'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ~* 'vip_points\s*>\s*platinum_points'
      and conname <> 'commander_reward_rules_vip_order'
  loop
    execute format('alter table public.commander_venue_reward_rules drop constraint %I', c.conname);
  end loop;

  if not exists (
    select 1 from pg_constraint
    where conname = 'commander_reward_rules_vip_order'
      and conrelid = 'public.commander_venue_reward_rules'::regclass
  ) then
    alter table public.commander_venue_reward_rules
      add constraint commander_reward_rules_vip_order
      check (
        gold_points > 0
        and platinum_points > gold_points
        and (tier_count < 4 or vip_points > platinum_points)
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'commander_reward_rules_tier5_order'
      and conrelid = 'public.commander_venue_reward_rules'::regclass
  ) then
    alter table public.commander_venue_reward_rules
      add constraint commander_reward_rules_tier5_order
      check (tier_count < 5 or tier5_points > vip_points);
  end if;
end $$;

-- 2. Extend commander_membership_plans with price-change grandfathering policy and price history.
alter table public.commander_membership_plans
  add column if not exists price_change_policy text not null default 'apply_at_next_renewal'
    check (price_change_policy in ('grandfather_existing', 'apply_at_next_renewal')),
  add column if not exists price_history jsonb not null default '[]'::jsonb
    check (jsonb_typeof(price_history) = 'array');

-- 3. Auditable ledger for Manager Bonus Points, VIP Status Match, and CSV Import starting points.
create table if not exists public.commander_reward_point_adjustments (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  venue_id bigint not null references public.poker_venues(id),
  member_id uuid not null references public.commander_members(id) on delete cascade,
  points_delta integer not null default 0 check (points_delta between -1000000 and 1000000),
  floor_tier text check (floor_tier is null or floor_tier in ('Standard', 'Gold', 'Platinum', 'VIP', 'Tier5')),
  floor_expires_at timestamptz,
  source text not null default 'manager_bonus'
    check (source in ('manager_bonus', 'status_match', 'csv_import', 'promo_bonus', 'correction')),
  reason text not null default '' check (char_length(reason) <= 240),
  created_by_staff_id uuid,
  created_by_name text,
  created_at timestamptz not null default now(),
  check (points_delta <> 0 or floor_tier is not null)
);
alter table public.commander_reward_point_adjustments enable row level security;
revoke all on public.commander_reward_point_adjustments from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.commander_reward_point_adjustments to service_role;
create index if not exists commander_reward_point_adj_venue_member_idx
  on public.commander_reward_point_adjustments (venue_id, member_id, created_at desc);

-- 4. Deduplicated Tier-Up Milestone Events (surfaced on Check-In and Member Profile).
create table if not exists public.commander_reward_tier_events (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  venue_id bigint not null references public.poker_venues(id),
  member_id uuid not null references public.commander_members(id) on delete cascade,
  previous_tier text not null,
  new_tier text not null,
  new_tier_label text not null,
  points_at_event integer not null default 0,
  cadence_bucket text not null default 'lifetime',
  acknowledged_at timestamptz,
  created_at timestamptz not null default now(),
  unique (venue_id, member_id, new_tier, cadence_bucket)
);
alter table public.commander_reward_tier_events enable row level security;
revoke all on public.commander_reward_tier_events from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.commander_reward_tier_events to service_role;
create index if not exists commander_reward_tier_events_member_idx
  on public.commander_reward_tier_events (venue_id, member_id, created_at desc);

-- 5. Unified Member Earned Play Rewards Evaluator (live + exact dry-run preview):
--    - Computes reset cadence window & bucket in the venue's local timezone.
--    - Excludes cancelled tournaments (t.status <> 'cancelled').
--    - Merges optional p_override over saved commander_venue_reward_rules so
--      dry-run previews evaluate raw seconds, tournament entries, bonus points,
--      status matches, max_session_hours, reset_cadence, and tier_count with
--      zero divergence from live scoring.
create or replace function public.commander_member_play_rewards_eval(
  p_venue bigint,
  p_member uuid,
  p_override jsonb default null
)
returns jsonb language sql stable security invoker set search_path = pg_catalog, public as $$
  with member as (
    select id, user_id from public.commander_members where id = p_member and venue_id = p_venue
  ), ov as (
    select case when p_override is not null and jsonb_typeof(p_override) = 'object' then p_override else '{}'::jsonb end as j
  ), venue_tz as (
    select coalesce(
      nullif((select v.timezone from public.poker_venues v where v.id = p_venue), ''),
      'America/Chicago'
    ) as tz
  ), rule_row as (
    select
      (r.venue_id is not null) as configured,
      coalesce((ov.j->>'enabled')::boolean, r.enabled, false) as enabled,
      coalesce((ov.j->>'points_per_hour')::integer, r.points_per_hour, 10) as points_per_hour,
      coalesce((ov.j->>'gold_points')::integer, r.gold_points, 100) as gold_points,
      coalesce((ov.j->>'platinum_points')::integer, r.platinum_points, 250) as platinum_points,
      coalesce((ov.j->>'vip_points')::integer, r.vip_points, 500) as vip_points,
      coalesce((ov.j->>'tier5_points')::integer, r.tier5_points, 1000) as tier5_points,
      greatest(3, least(5, coalesce((ov.j->>'tier_count')::integer, r.tier_count, 4))) as tier_count,
      coalesce((ov.j->>'max_session_hours')::integer, r.max_session_hours, 24) as max_session_hours,
      3600::numeric * coalesce((ov.j->>'max_session_hours')::integer, r.max_session_hours, 24) as cap_seconds,
      coalesce(ov.j->>'template_key', r.template_key) as template_key,
      coalesce(nullif(trim(ov.j->>'program_name'), ''), r.program_name, 'Earned Venue Rewards') as program_name,
      coalesce(nullif(trim(ov.j->>'standard_label'), ''), r.standard_label, 'Standard') as standard_label,
      coalesce(nullif(trim(ov.j->>'gold_label'), ''), r.gold_label, 'Gold') as gold_label,
      coalesce(nullif(trim(ov.j->>'platinum_label'), ''), r.platinum_label, 'Platinum') as platinum_label,
      coalesce(nullif(trim(ov.j->>'vip_label'), ''), r.vip_label, 'VIP') as vip_label,
      coalesce(nullif(trim(ov.j->>'tier5_label'), ''), r.tier5_label, 'Elite') as tier5_label,
      coalesce(ov.j->>'standard_perk', r.standard_perk, '') as standard_perk,
      coalesce(ov.j->>'gold_perk', r.gold_perk, '') as gold_perk,
      coalesce(ov.j->>'platinum_perk', r.platinum_perk, '') as platinum_perk,
      coalesce(ov.j->>'vip_perk', r.vip_perk, '') as vip_perk,
      coalesce(ov.j->>'tier5_perk', r.tier5_perk, '') as tier5_perk,
      coalesce(nullif(ov.j->>'standard_color', ''), r.standard_color, '#7F97B0') as standard_color,
      coalesce(nullif(ov.j->>'gold_color', ''), r.gold_color, '#1054AE') as gold_color,
      coalesce(nullif(ov.j->>'platinum_color', ''), r.platinum_color, '#BDD0E2') as platinum_color,
      coalesce(nullif(ov.j->>'vip_color', ''), r.vip_color, '#0C55C0') as vip_color,
      coalesce(nullif(ov.j->>'tier5_color', ''), r.tier5_color, '#F2F7FF') as tier5_color,
      coalesce((ov.j->>'gold_comp_multiplier')::numeric, r.gold_comp_multiplier, 1.00) as gold_comp_multiplier,
      coalesce((ov.j->>'platinum_comp_multiplier')::numeric, r.platinum_comp_multiplier, 1.00) as platinum_comp_multiplier,
      coalesce((ov.j->>'vip_comp_multiplier')::numeric, r.vip_comp_multiplier, 1.00) as vip_comp_multiplier,
      coalesce((ov.j->>'tier5_comp_multiplier')::numeric, r.tier5_comp_multiplier, 1.00) as tier5_comp_multiplier,
      coalesce((ov.j->>'gold_seat_discount_pct')::integer, r.gold_seat_discount_pct, 0) as gold_seat_discount_pct,
      coalesce((ov.j->>'platinum_seat_discount_pct')::integer, r.platinum_seat_discount_pct, 0) as platinum_seat_discount_pct,
      coalesce((ov.j->>'vip_seat_discount_pct')::integer, r.vip_seat_discount_pct, 0) as vip_seat_discount_pct,
      coalesce((ov.j->>'tier5_seat_discount_pct')::integer, r.tier5_seat_discount_pct, 0) as tier5_seat_discount_pct,
      coalesce((ov.j->>'gold_priority_waitlist')::boolean, r.gold_priority_waitlist, false) as gold_priority_waitlist,
      coalesce((ov.j->>'platinum_priority_waitlist')::boolean, r.platinum_priority_waitlist, false) as platinum_priority_waitlist,
      coalesce((ov.j->>'vip_priority_waitlist')::boolean, r.vip_priority_waitlist, false) as vip_priority_waitlist,
      coalesce((ov.j->>'tier5_priority_waitlist')::boolean, r.tier5_priority_waitlist, false) as tier5_priority_waitlist,
      coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), r.reset_cadence, 'lifetime') as reset_cadence,
      coalesce((ov.j->>'points_per_tournament')::integer, r.points_per_tournament, 0) as points_per_tournament,
      coalesce((ov.j->>'promo_multiplier')::numeric, r.promo_multiplier, 1.00) as promo_multiplier,
      coalesce(ov.j->>'promo_multiplier_label', r.promo_multiplier_label, '') as promo_multiplier_label,
      case coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), r.reset_cadence, 'lifetime')
        when 'annual' then date_trunc('year', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'quarterly' then date_trunc('quarter', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'monthly' then date_trunc('month', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        else '-infinity'::timestamptz
      end as window_start,
      case coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), r.reset_cadence, 'lifetime')
        when 'annual' then to_char(timezone(vtz.tz, statement_timestamp()), 'YYYY')
        when 'quarterly' then to_char(timezone(vtz.tz, statement_timestamp()), 'YYYY-"Q"Q')
        when 'monthly' then to_char(timezone(vtz.tz, statement_timestamp()), 'YYYY-MM')
        else 'lifetime'
      end as cadence_bucket
    from (select 1) _one
    cross join ov
    cross join venue_tz vtz
    left join public.commander_venue_reward_rules r on r.venue_id = p_venue
  ), table_time as (
    select
      greatest(s.started_at, rw.window_start) as started_at,
      coalesce(s.ended_at, statement_timestamp()) as finished_at,
      s.status,
      case when s.status in ('ended','expired') and s.ended_at <= statement_timestamp() then least(
        extract(epoch from s.ended_at - greatest(s.started_at, rw.window_start)),
        greatest(0, extract(epoch from s.ended_at - greatest(s.started_at, rw.window_start))
          - 60 * greatest(0, coalesce(s.total_paused_minutes, 0))
          - case when s.paused_at is null then 0 else
            greatest(0, extract(epoch from s.ended_at - greatest(greatest(s.started_at, rw.window_start), s.paused_at))) end),
        coalesce(s.duration_minutes * 60::numeric, 'Infinity'::numeric),
        rw.cap_seconds
      ) else 0 end as active_seconds
    from public.commander_table_sessions s
    join member m on m.id = s.member_id
    cross join rule_row rw
    where s.venue_id = p_venue
      and s.status in ('ended','expired','active','paused','meal_break')
      and coalesce(s.ended_at, statement_timestamp()) > s.started_at
      and coalesce(s.ended_at, statement_timestamp()) > rw.window_start
  ), timed_coverage as (
    select coalesce(range_agg(tstzrange(started_at, finished_at, '[)')), '{}'::tstzmultirange) as covered
    from table_time
  ), occupied as (
    select coalesce(range_agg(tstzrange(
      greatest(s.started_at, rw.window_start),
      least(s.ended_at, greatest(s.started_at, rw.window_start) + rw.cap_seconds * interval '1 second'),
      '[)'
    )), '{}'::tstzmultirange) as covered
    from public.commander_reward_seat_intervals s
    join member m on m.id = s.member_id
    cross join rule_row rw
    where s.venue_id = p_venue
      and s.ended_at > s.started_at
      and s.ended_at > rw.window_start
      and s.ended_at <= statement_timestamp()
  ), credits as (
    select occupied.covered - timed_coverage.covered as credited from occupied cross join timed_coverage
    union all
    select tstzmultirange(tstzrange(started_at, started_at + active_seconds * interval '1 second', '[)'))
    from table_time where active_seconds > 0
  ), spans as (
    select unnest(range_agg(credited)) as span from credits
  ), totals as (
    select coalesce(sum(extract(epoch from upper(span) - lower(span))), 0) as seconds from spans
  ), tournaments as (
    select count(*)::integer as entry_count
    from public.commander_tournament_entries e
    join public.commander_tournaments t on t.id = e.tournament_id
    join member m on (
      (m.user_id is not null and e.player_id = m.user_id)
      or e.player_id = m.id
      or (e.metadata is not null and e.metadata->>'member_id' = m.id::text)
    )
    cross join rule_row rw
    where t.venue_id = p_venue
      and coalesce(t.status, 'scheduled') <> 'cancelled'
      and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
      and e.cancelled_at is null
      and coalesce(e.registered_at, e.created_at) >= rw.window_start
      and coalesce(e.registered_at, e.created_at) <= statement_timestamp()
  ), adjustments as (
    select
      coalesce(sum(case when rw.reset_cadence = 'lifetime' or a.created_at >= rw.window_start then a.points_delta else 0 end), 0)::integer as bonus_points,
      coalesce(max(
        case
          when a.floor_tier is not null and (a.floor_expires_at is null or a.floor_expires_at > statement_timestamp()) then
            case a.floor_tier
              when 'Tier5' then 5
              when 'VIP' then 4
              when 'Platinum' then 3
              when 'Gold' then 2
              when 'Standard' then 1
              else 0
            end
          else 0
        end
      ), 0)::integer as floor_rank
    from public.commander_reward_point_adjustments a
    join member m on m.id = a.member_id
    cross join rule_row rw
    where a.venue_id = p_venue
  ), computed as (
    select
      rw.*,
      t.seconds,
      tr.entry_count as tournament_count,
      adj.bonus_points as raw_bonus_points,
      adj.floor_rank as raw_floor_rank,
      case when rw.enabled then floor((t.seconds * rw.points_per_hour / 3600.0) * rw.promo_multiplier)::integer else 0 end as play_points,
      case when rw.enabled then (tr.entry_count * rw.points_per_tournament)::integer else 0 end as tournament_points,
      case when rw.enabled then adj.bonus_points else 0 end as applied_bonus_points
    from rule_row rw
    cross join totals t
    cross join tournaments tr
    cross join adjustments adj
  ), ranked as (
    select
      c.*,
      case when c.enabled then greatest(0, c.play_points + c.tournament_points + c.applied_bonus_points) else 0 end as total_points
    from computed c
  ), tiers as (
    select
      r.*,
      case
        when not r.enabled then 1
        else greatest(
          case
            when r.tier_count >= 5 and r.total_points >= r.tier5_points then 5
            when r.tier_count >= 4 and r.total_points >= r.vip_points then 4
            when r.total_points >= r.platinum_points then 3
            when r.total_points >= r.gold_points then 2
            else 1
          end,
          least(r.raw_floor_rank, r.tier_count)
        )
      end as effective_rank,
      case when r.enabled and r.raw_floor_rank > 0 then least(r.raw_floor_rank, r.tier_count) else 0 end as clamped_floor_rank
    from ranked r
  ), final_view as (
    select
      t.*,
      case when not t.enabled or t.effective_rank >= t.tier_count then null else t.effective_rank + 1 end as next_rank
    from tiers t
  )
  select jsonb_build_object(
    'configured', f.configured,
    'enabled', f.enabled,
    'hours', round(f.seconds / 3600.0, 2),
    'points', f.total_points,
    'play_points', f.play_points,
    'tournament_count', f.tournament_count,
    'tournament_points', f.tournament_points,
    'bonus_points', f.applied_bonus_points,
    'tier_count', f.tier_count,
    'tier', case f.effective_rank
      when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else 'Standard'
    end,
    'next_tier', case f.next_rank
      when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else null
    end,
    'points_to_next', case f.next_rank
      when 5 then greatest(0, f.tier5_points - f.total_points)
      when 4 then greatest(0, f.vip_points - f.total_points)
      when 3 then greatest(0, f.platinum_points - f.total_points)
      when 2 then greatest(0, f.gold_points - f.total_points)
      else 0
    end,
    'hours_to_next', case
      when f.next_rank is null or (f.points_per_hour * f.promo_multiplier) <= 0 then 0
      else round((
        case f.next_rank
          when 5 then greatest(0, f.tier5_points - f.total_points)
          when 4 then greatest(0, f.vip_points - f.total_points)
          when 3 then greatest(0, f.platinum_points - f.total_points)
          when 2 then greatest(0, f.gold_points - f.total_points)
          else 0
        end
      )::numeric / (f.points_per_hour * f.promo_multiplier), 1)
    end,
    'template_key', f.template_key,
    'program_name', f.program_name,
    'tier_label', case f.effective_rank
      when 5 then f.tier5_label when 4 then f.vip_label when 3 then f.platinum_label when 2 then f.gold_label else f.standard_label
    end,
    'next_tier_label', case f.next_rank
      when 5 then f.tier5_label when 4 then f.vip_label when 3 then f.platinum_label when 2 then f.gold_label else null
    end,
    'tier_perk', case f.effective_rank
      when 5 then f.tier5_perk when 4 then f.vip_perk when 3 then f.platinum_perk when 2 then f.gold_perk else f.standard_perk
    end,
    'tier_color', case f.effective_rank
      when 5 then f.tier5_color when 4 then f.vip_color when 3 then f.platinum_color when 2 then f.gold_color else f.standard_color
    end,
    'next_tier_color', case f.next_rank
      when 5 then f.tier5_color when 4 then f.vip_color when 3 then f.platinum_color when 2 then f.gold_color else null
    end,
    'comp_multiplier', case when not f.enabled then 1.00 else
      case f.effective_rank
        when 5 then f.tier5_comp_multiplier when 4 then f.vip_comp_multiplier when 3 then f.platinum_comp_multiplier when 2 then f.gold_comp_multiplier else 1.00
      end
    end,
    'seat_fee_discount_pct', case when not f.enabled then 0 else
      case f.effective_rank
        when 5 then f.tier5_seat_discount_pct when 4 then f.vip_seat_discount_pct when 3 then f.platinum_seat_discount_pct when 2 then f.gold_seat_discount_pct else 0
      end
    end,
    'priority_waitlist', case when not f.enabled then false else
      case f.effective_rank
        when 5 then f.tier5_priority_waitlist when 4 then f.vip_priority_waitlist when 3 then f.platinum_priority_waitlist when 2 then f.gold_priority_waitlist else false
      end
    end,
    'reset_cadence', f.reset_cadence,
    'cadence_bucket', f.cadence_bucket,
    'promo_multiplier', f.promo_multiplier,
    'promo_multiplier_label', f.promo_multiplier_label,
    'status_match_tier', case f.clamped_floor_rank
      when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' when 1 then 'Standard' else null
    end
  )
  from final_view f where exists (select from member);
$$;
revoke all on function public.commander_member_play_rewards_eval(bigint, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.commander_member_play_rewards_eval(bigint, uuid, jsonb) to service_role;

create or replace function public.commander_member_play_rewards(p_venue bigint, p_member uuid)
returns jsonb language sql stable security invoker set search_path = pg_catalog, public as $$
  with member as (
    select id, user_id from public.commander_members where id = p_member and venue_id = p_venue
  ), venue_tz as (
    select coalesce(
      nullif((select v.timezone from public.poker_venues v where v.id = p_venue), ''),
      'America/Chicago'
    ) as tz
  ), rule_row as (
    select
      (r.venue_id is not null) as configured,
      coalesce(r.enabled, false) as enabled,
      coalesce(r.points_per_hour, 10) as points_per_hour,
      coalesce(r.gold_points, 100) as gold_points,
      coalesce(r.platinum_points, 250) as platinum_points,
      coalesce(r.vip_points, 500) as vip_points,
      coalesce(r.tier5_points, 1000) as tier5_points,
      greatest(3, least(5, coalesce(r.tier_count, 4))) as tier_count,
      coalesce(r.max_session_hours, 24) as max_session_hours,
      3600::numeric * coalesce(r.max_session_hours, 24) as cap_seconds,
      r.template_key,
      coalesce(r.program_name, 'Earned Venue Rewards') as program_name,
      coalesce(r.standard_label, 'Standard') as standard_label,
      coalesce(r.gold_label, 'Gold') as gold_label,
      coalesce(r.platinum_label, 'Platinum') as platinum_label,
      coalesce(r.vip_label, 'VIP') as vip_label,
      coalesce(r.tier5_label, 'Elite') as tier5_label,
      coalesce(r.standard_perk, '') as standard_perk,
      coalesce(r.gold_perk, '') as gold_perk,
      coalesce(r.platinum_perk, '') as platinum_perk,
      coalesce(r.vip_perk, '') as vip_perk,
      coalesce(r.tier5_perk, '') as tier5_perk,
      coalesce(r.standard_color, '#7F97B0') as standard_color,
      coalesce(r.gold_color, '#1054AE') as gold_color,
      coalesce(r.platinum_color, '#BDD0E2') as platinum_color,
      coalesce(r.vip_color, '#0C55C0') as vip_color,
      coalesce(r.tier5_color, '#F2F7FF') as tier5_color,
      coalesce(r.gold_comp_multiplier, 1.00) as gold_comp_multiplier,
      coalesce(r.platinum_comp_multiplier, 1.00) as platinum_comp_multiplier,
      coalesce(r.vip_comp_multiplier, 1.00) as vip_comp_multiplier,
      coalesce(r.tier5_comp_multiplier, 1.00) as tier5_comp_multiplier,
      coalesce(r.gold_seat_discount_pct, 0) as gold_seat_discount_pct,
      coalesce(r.platinum_seat_discount_pct, 0) as platinum_seat_discount_pct,
      coalesce(r.vip_seat_discount_pct, 0) as vip_seat_discount_pct,
      coalesce(r.tier5_seat_discount_pct, 0) as tier5_seat_discount_pct,
      coalesce(r.gold_priority_waitlist, false) as gold_priority_waitlist,
      coalesce(r.platinum_priority_waitlist, false) as platinum_priority_waitlist,
      coalesce(r.vip_priority_waitlist, false) as vip_priority_waitlist,
      coalesce(r.tier5_priority_waitlist, false) as tier5_priority_waitlist,
      coalesce(r.reset_cadence, 'lifetime') as reset_cadence,
      coalesce(r.points_per_tournament, 0) as points_per_tournament,
      coalesce(r.promo_multiplier, 1.00) as promo_multiplier,
      coalesce(r.promo_multiplier_label, '') as promo_multiplier_label,
      case coalesce(r.reset_cadence, 'lifetime')
        when 'annual' then date_trunc('year', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'quarterly' then date_trunc('quarter', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'monthly' then date_trunc('month', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        else '-infinity'::timestamptz
      end as window_start,
      case coalesce(r.reset_cadence, 'lifetime')
        when 'annual' then to_char(timezone(vtz.tz, statement_timestamp()), 'YYYY')
        when 'quarterly' then to_char(timezone(vtz.tz, statement_timestamp()), 'YYYY-"Q"Q')
        when 'monthly' then to_char(timezone(vtz.tz, statement_timestamp()), 'YYYY-MM')
        else 'lifetime'
      end as cadence_bucket
    from (select 1) _one
    cross join venue_tz vtz
    left join public.commander_venue_reward_rules r on r.venue_id = p_venue
  ), table_time as (
    select
      greatest(s.started_at, rw.window_start) as started_at,
      coalesce(s.ended_at, statement_timestamp()) as finished_at,
      s.status,
      case when s.status in ('ended','expired') and s.ended_at <= statement_timestamp() then least(
        extract(epoch from s.ended_at - greatest(s.started_at, rw.window_start)),
        greatest(0, extract(epoch from s.ended_at - greatest(s.started_at, rw.window_start))
          - 60 * greatest(0, coalesce(s.total_paused_minutes, 0))
          - case when s.paused_at is null then 0 else
            greatest(0, extract(epoch from s.ended_at - greatest(greatest(s.started_at, rw.window_start), s.paused_at))) end),
        coalesce(s.duration_minutes * 60::numeric, 'Infinity'::numeric),
        rw.cap_seconds
      ) else 0 end as active_seconds
    from public.commander_table_sessions s
    join member m on m.id = s.member_id
    cross join rule_row rw
    where s.venue_id = p_venue
      and s.status in ('ended','expired','active','paused','meal_break')
      and coalesce(s.ended_at, statement_timestamp()) > s.started_at
      and coalesce(s.ended_at, statement_timestamp()) > rw.window_start
  ), timed_coverage as (
    select coalesce(range_agg(tstzrange(started_at, finished_at, '[)')), '{}'::tstzmultirange) as covered
    from table_time
  ), occupied as (
    select coalesce(range_agg(tstzrange(
      greatest(s.started_at, rw.window_start),
      least(s.ended_at, greatest(s.started_at, rw.window_start) + rw.cap_seconds * interval '1 second'),
      '[)'
    )), '{}'::tstzmultirange) as covered
    from public.commander_reward_seat_intervals s
    join member m on m.id = s.member_id
    cross join rule_row rw
    where s.venue_id = p_venue
      and s.ended_at > s.started_at
      and s.ended_at > rw.window_start
      and s.ended_at <= statement_timestamp()
  ), credits as (
    select occupied.covered - timed_coverage.covered as credited from occupied cross join timed_coverage
    union all
    select tstzmultirange(tstzrange(started_at, started_at + active_seconds * interval '1 second', '[)'))
    from table_time where active_seconds > 0
  ), spans as (
    select unnest(range_agg(credited)) as span from credits
  ), totals as (
    select coalesce(sum(extract(epoch from upper(span) - lower(span))), 0) as seconds from spans
  ), tournaments as (
    select count(*)::integer as entry_count
    from public.commander_tournament_entries e
    join public.commander_tournaments t on t.id = e.tournament_id
    join member m on (
      (m.user_id is not null and e.player_id = m.user_id)
      or e.player_id = m.id
      or (e.metadata is not null and e.metadata->>'member_id' = m.id::text)
    )
    cross join rule_row rw
    where t.venue_id = p_venue
      and coalesce(t.status, 'scheduled') <> 'cancelled'
      and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
      and e.cancelled_at is null
      and coalesce(e.registered_at, e.created_at) >= rw.window_start
      and coalesce(e.registered_at, e.created_at) <= statement_timestamp()
  ), adjustments as (
    select
      coalesce(sum(case when rw.reset_cadence = 'lifetime' or a.created_at >= rw.window_start then a.points_delta else 0 end), 0)::integer as bonus_points,
      coalesce(max(
        case
          when a.floor_tier is not null and (a.floor_expires_at is null or a.floor_expires_at > statement_timestamp()) then
            case a.floor_tier
              when 'Tier5' then 5
              when 'VIP' then 4
              when 'Platinum' then 3
              when 'Gold' then 2
              when 'Standard' then 1
              else 0
            end
          else 0
        end
      ), 0)::integer as floor_rank
    from public.commander_reward_point_adjustments a
    join member m on m.id = a.member_id
    cross join rule_row rw
    where a.venue_id = p_venue
  ), computed as (
    select
      rw.*,
      t.seconds,
      tr.entry_count as tournament_count,
      adj.bonus_points as raw_bonus_points,
      adj.floor_rank as raw_floor_rank,
      case when rw.enabled then floor((t.seconds * rw.points_per_hour / 3600.0) * rw.promo_multiplier)::integer else 0 end as play_points,
      case when rw.enabled then (tr.entry_count * rw.points_per_tournament)::integer else 0 end as tournament_points,
      case when rw.enabled then adj.bonus_points else 0 end as applied_bonus_points
    from rule_row rw
    cross join totals t
    cross join tournaments tr
    cross join adjustments adj
  ), ranked as (
    select
      c.*,
      case when c.enabled then greatest(0, c.play_points + c.tournament_points + c.applied_bonus_points) else 0 end as total_points
    from computed c
  ), tiers as (
    select
      r.*,
      case
        when not r.enabled then 1
        else greatest(
          case
            when r.tier_count >= 5 and r.total_points >= r.tier5_points then 5
            when r.tier_count >= 4 and r.total_points >= r.vip_points then 4
            when r.total_points >= r.platinum_points then 3
            when r.total_points >= r.gold_points then 2
            else 1
          end,
          least(r.raw_floor_rank, r.tier_count)
        )
      end as effective_rank,
      case when r.enabled and r.raw_floor_rank > 0 then least(r.raw_floor_rank, r.tier_count) else 0 end as clamped_floor_rank
    from ranked r
  ), final_view as (
    select
      t.*,
      case when not t.enabled or t.effective_rank >= t.tier_count then null else t.effective_rank + 1 end as next_rank
    from tiers t
  )
  select jsonb_build_object(
    'configured', f.configured,
    'enabled', f.enabled,
    'hours', round(f.seconds / 3600.0, 2),
    'points', f.total_points,
    'play_points', f.play_points,
    'tournament_count', f.tournament_count,
    'tournament_points', f.tournament_points,
    'bonus_points', f.applied_bonus_points,
    'tier_count', f.tier_count,
    'tier', case f.effective_rank
      when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else 'Standard'
    end,
    'next_tier', case f.next_rank
      when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' else null
    end,
    'points_to_next', case f.next_rank
      when 5 then greatest(0, f.tier5_points - f.total_points)
      when 4 then greatest(0, f.vip_points - f.total_points)
      when 3 then greatest(0, f.platinum_points - f.total_points)
      when 2 then greatest(0, f.gold_points - f.total_points)
      else 0
    end,
    'hours_to_next', case
      when f.next_rank is null or (f.points_per_hour * f.promo_multiplier) <= 0 then 0
      else round((
        case f.next_rank
          when 5 then greatest(0, f.tier5_points - f.total_points)
          when 4 then greatest(0, f.vip_points - f.total_points)
          when 3 then greatest(0, f.platinum_points - f.total_points)
          when 2 then greatest(0, f.gold_points - f.total_points)
          else 0
        end
      )::numeric / (f.points_per_hour * f.promo_multiplier), 1)
    end,
    'template_key', f.template_key,
    'program_name', f.program_name,
    'tier_label', case f.effective_rank
      when 5 then f.tier5_label when 4 then f.vip_label when 3 then f.platinum_label when 2 then f.gold_label else f.standard_label
    end,
    'next_tier_label', case f.next_rank
      when 5 then f.tier5_label when 4 then f.vip_label when 3 then f.platinum_label when 2 then f.gold_label else null
    end,
    'tier_perk', case f.effective_rank
      when 5 then f.tier5_perk when 4 then f.vip_perk when 3 then f.platinum_perk when 2 then f.gold_perk else f.standard_perk
    end,
    'tier_color', case f.effective_rank
      when 5 then f.tier5_color when 4 then f.vip_color when 3 then f.platinum_color when 2 then f.gold_color else f.standard_color
    end,
    'next_tier_color', case f.next_rank
      when 5 then f.tier5_color when 4 then f.vip_color when 3 then f.platinum_color when 2 then f.gold_color else null
    end,
    'comp_multiplier', case when not f.enabled then 1.00 else
      case f.effective_rank
        when 5 then f.tier5_comp_multiplier when 4 then f.vip_comp_multiplier when 3 then f.platinum_comp_multiplier when 2 then f.gold_comp_multiplier else 1.00
      end
    end,
    'seat_fee_discount_pct', case when not f.enabled then 0 else
      case f.effective_rank
        when 5 then f.tier5_seat_discount_pct when 4 then f.vip_seat_discount_pct when 3 then f.platinum_seat_discount_pct when 2 then f.gold_seat_discount_pct else 0
      end
    end,
    'priority_waitlist', case when not f.enabled then false else
      case f.effective_rank
        when 5 then f.tier5_priority_waitlist when 4 then f.vip_priority_waitlist when 3 then f.platinum_priority_waitlist when 2 then f.gold_priority_waitlist else false
      end
    end,
    'reset_cadence', f.reset_cadence,
    'cadence_bucket', f.cadence_bucket,
    'promo_multiplier', f.promo_multiplier,
    'promo_multiplier_label', f.promo_multiplier_label,
    'status_match_tier', case f.clamped_floor_rank
      when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' when 1 then 'Standard' else null
    end
  )
  from final_view f where exists (select from member);
$$;
revoke all on function public.commander_member_play_rewards(bigint, uuid) from public, anon, authenticated;
grant execute on function public.commander_member_play_rewards(bigint, uuid) to service_role;

-- 6. Venue Rewards Summary & Exact Live Threshold Impact Preview RPC:
--    Excludes banned/self_excluded from totals and suspended/banned/self_excluded
--    from retention alerts; delegates dry-run preview directly to
--    commander_member_play_rewards_eval so cadence/cap/status-match/bonus changes
--    match live evaluation with zero rounding or stale-window drift.
create or replace function public.commander_venue_rewards_summary(p_venue bigint, p_preview jsonb default null)
returns jsonb language sql stable security invoker set search_path = pg_catalog, public as $$
  with preview_flag as (
    select (p_preview is not null and jsonb_typeof(p_preview) = 'object') as has_preview
  ), eligible_members as (
    select m.id, m.first_name, m.last_name, m.member_number, coalesce(m.membership_status, 'active') as membership_status
    from public.commander_members m
    where m.venue_id = p_venue
      and coalesce(m.membership_status, 'active') not in ('banned', 'self_excluded')
  ), active_ids as (
    select distinct member_id as id from public.commander_table_sessions where venue_id = p_venue and member_id is not null
    union
    select distinct member_id as id from public.commander_reward_seat_intervals where venue_id = p_venue and member_id is not null
    union
    select distinct member_id as id from public.commander_reward_point_adjustments where venue_id = p_venue and member_id is not null
    union
    select distinct m.id
    from public.commander_tournament_entries e
    join public.commander_tournaments t on t.id = e.tournament_id
    join public.commander_members m on m.venue_id = p_venue and (
      (m.user_id is not null and e.player_id = m.user_id)
      or e.player_id = m.id
      or (e.metadata is not null and e.metadata->>'member_id' = m.id::text)
    )
    where t.venue_id = p_venue
      and coalesce(t.status, 'scheduled') <> 'cancelled'
      and coalesce(e.status, 'registered') not in ('cancelled', 'refunded', 'voided')
      and e.cancelled_at is null
  ), evaluated as (
    select
      em.id,
      em.first_name,
      em.last_name,
      em.member_number,
      em.membership_status,
      r as rew,
      coalesce(r->>'tier', 'Standard') as cur_tier,
      case coalesce(r->>'tier', 'Standard')
        when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 else 1
      end as cur_rank
    from eligible_members em
    join active_ids ai on ai.id = em.id
    cross join lateral public.commander_member_play_rewards_eval(p_venue, em.id, null) r
    where r is not null
  ), inactive_count as (
    select count(*)::integer as cnt
    from eligible_members em
    where not exists (select 1 from active_ids ai where ai.id = em.id)
  ), preview_eval as (
    select
      ev.id,
      ev.cur_rank,
      case
        when not pf.has_preview then ev.cur_rank
        else case coalesce(pr->>'tier', 'Standard')
          when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 else 1
        end
      end as new_rank
    from evaluated ev
    cross join preview_flag pf
    left join lateral (
      select public.commander_member_play_rewards_eval(p_venue, ev.id, p_preview) as pr
      where pf.has_preview
    ) prev on true
  ), cur_dist as (
    select
      (select cnt from inactive_count) + count(*) filter (where cur_rank = 1) as std_cnt,
      count(*) filter (where cur_rank = 2) as gold_cnt,
      count(*) filter (where cur_rank = 3) as plat_cnt,
      count(*) filter (where cur_rank = 4) as vip_cnt,
      count(*) filter (where cur_rank = 5) as t5_cnt,
      count(*) filter (where cur_rank > 1) as tiered_cnt
    from evaluated
  ), new_dist as (
    select
      (select cnt from inactive_count) + count(*) filter (where new_rank = 1) as std_cnt,
      count(*) filter (where new_rank = 2) as gold_cnt,
      count(*) filter (where new_rank = 3) as plat_cnt,
      count(*) filter (where new_rank = 4) as vip_cnt,
      count(*) filter (where new_rank = 5) as t5_cnt,
      count(*) filter (where new_rank > cur_rank) as upgrades_cnt,
      count(*) filter (where new_rank < cur_rank) as downgrades_cnt,
      (select cnt from inactive_count) + count(*) filter (where new_rank = cur_rank) as unchanged_cnt
    from preview_eval
  ), almost_next as (
    select coalesce(jsonb_agg(item order by hours_left asc, pts_left asc), '[]'::jsonb) as list
    from (
      select
        coalesce((ev.rew->>'hours_to_next')::numeric, 999) as hours_left,
        coalesce((ev.rew->>'points_to_next')::integer, 999999) as pts_left,
        jsonb_build_object(
          'member_id', ev.id,
          'first_name', coalesce(ev.first_name, ''),
          'last_name', coalesce(ev.last_name, ''),
          'member_number', coalesce(ev.member_number, ''),
          'tier', ev.cur_tier,
          'tier_label', coalesce(ev.rew->>'tier_label', ev.cur_tier),
          'next_tier', ev.rew->>'next_tier',
          'next_tier_label', ev.rew->>'next_tier_label',
          'points', coalesce((ev.rew->>'points')::integer, 0),
          'points_to_next', coalesce((ev.rew->>'points_to_next')::integer, 0),
          'hours_to_next', coalesce((ev.rew->>'hours_to_next')::numeric, 0)
        ) as item
      from evaluated ev
      where ev.membership_status not in ('banned', 'self_excluded', 'suspended')
        and (ev.rew->>'enabled')::boolean is true
        and ev.rew->>'next_tier' is not null
        and coalesce((ev.rew->>'points_to_next')::integer, 0) > 0
        and coalesce((ev.rew->>'hours_to_next')::numeric, 999) <= 2.0
      order by hours_left asc, pts_left asc
      limit 25
    ) sub
  )
  select jsonb_build_object(
    'total_members', (select count(*)::integer from eligible_members),
    'tiered_member_count', coalesce(cd.tiered_cnt, 0),
    'current_distribution', jsonb_build_object(
      'Standard', coalesce(cd.std_cnt, 0),
      'Gold', coalesce(cd.gold_cnt, 0),
      'Platinum', coalesce(cd.plat_cnt, 0),
      'VIP', coalesce(cd.vip_cnt, 0),
      'Tier5', coalesce(cd.t5_cnt, 0)
    ),
    'almost_next_tier', an.list,
    'preview', case when pf.has_preview then jsonb_build_object(
      'distribution', jsonb_build_object(
        'Standard', coalesce(nd.std_cnt, 0),
        'Gold', coalesce(nd.gold_cnt, 0),
        'Platinum', coalesce(nd.plat_cnt, 0),
        'VIP', coalesce(nd.vip_cnt, 0),
        'Tier5', coalesce(nd.t5_cnt, 0)
      ),
      'upgrades_count', coalesce(nd.upgrades_cnt, 0),
      'downgrades_count', coalesce(nd.downgrades_cnt, 0),
      'unchanged_count', coalesce(nd.unchanged_cnt, 0)
    ) else null end
  )
  from preview_flag pf
  cross join cur_dist cd
  cross join new_dist nd
  cross join almost_next an;
$$;
revoke all on function public.commander_venue_rewards_summary(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.commander_venue_rewards_summary(bigint, jsonb) to service_role;

COMMIT;
