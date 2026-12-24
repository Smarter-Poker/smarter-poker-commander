-- @live-proof: to_regclass('public.commander_reward_season_archives') IS NOT NULL AND to_regclass('public.commander_membership_gift_passes') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_reward_season_archives'::regclass) AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_membership_gift_passes'::regclass) AND NOT has_table_privilege('anon','public.commander_reward_season_archives','SELECT') AND NOT has_table_privilege('authenticated','public.commander_reward_season_archives','SELECT') AND NOT has_table_privilege('anon','public.commander_membership_gift_passes','SELECT') AND NOT has_table_privilege('authenticated','public.commander_membership_gift_passes','SELECT') AND has_table_privilege('service_role','public.commander_reward_season_archives','SELECT') AND has_table_privilege('service_role','public.commander_membership_gift_passes','SELECT') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_members' AND column_name='earned_tier') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_members' AND column_name='household_primary_member_id') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_reward_rules' AND column_name='soft_landing_mode') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_membership_plans' AND column_name='duo_discount_pct') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_reward_store_items' AND column_name='fair_market_value_usd') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_table_sessions' AND column_name='applied_seat_discount_pct') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_member_comp_log' AND column_name='applied_comp_multiplier') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_tournament_entries' AND column_name='applied_tournament_discount_pct') AND has_function_privilege('service_role',to_regprocedure('public.commander_multirange_seconds(tstzmultirange)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_multirange_seconds(tstzmultirange)'),'EXECUTE')
-- Club Commander Phase 6 (2026-12-14): Set-Based Scale Refactor, Cached
-- Snapshots, Duplicate-Member Merge Data-Integrity Fix, Season Soft-Landing &
-- Archives, Dormancy Expiry, Club Anniversary Bonus, Gift Passes, Duo Discount,
-- Mobile Stripe Fulfillment, Kiosk Voucher Auto-Refund, and Exact Perk/Tax
-- Settlement Snapshots.

begin;
set local lock_timeout = '5s';

-- =============================================================================
-- 1. Additive Columns on Existing Tables
-- =============================================================================

alter table public.commander_members
  add column if not exists earned_tier text
    check (earned_tier is null or earned_tier in ('Standard', 'Gold', 'Platinum', 'VIP', 'Tier5')),
  add column if not exists earned_tier_label text,
  add column if not exists earned_tier_color text
    check (earned_tier_color is null or earned_tier_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists earned_points integer not null default 0,
  add column if not exists earned_spendable_points integer not null default 0,
  add column if not exists earned_cadence_bucket text,
  add column if not exists earned_rules_revision text,
  add column if not exists earned_computed_at timestamptz,
  add column if not exists household_primary_member_id uuid;

alter table public.commander_venue_reward_rules
  add column if not exists soft_landing_mode text not null default 'none'
    check (soft_landing_mode in ('none', 'drop_one_tier', 'carryover_pct')),
  add column if not exists carryover_pct integer not null default 0
    check (carryover_pct between 0 and 50),
  add column if not exists anniversary_bonus integer not null default 0
    check (anniversary_bonus between 0 and 100000),
  add column if not exists points_inactivity_expiry_months integer not null default 0
    check (points_inactivity_expiry_months between 0 and 36);

alter table public.commander_membership_plans
  add column if not exists duo_discount_pct integer not null default 0
    check (duo_discount_pct between 0 and 100);

alter table public.commander_reward_store_items
  add column if not exists fair_market_value_usd numeric(10,2)
    check (fair_market_value_usd is null or (fair_market_value_usd >= 0 and fair_market_value_usd <= 1000000));

alter table public.commander_reward_redemptions
  add column if not exists fair_market_value_usd numeric(10,2) not null default 0
    check (fair_market_value_usd >= 0),
  add column if not exists void_reason text
    check (void_reason is null or char_length(void_reason) <= 120);

alter table public.commander_table_sessions
  add column if not exists applied_seat_discount_pct numeric(5,2)
    check (applied_seat_discount_pct is null or (applied_seat_discount_pct >= 0 and applied_seat_discount_pct <= 100));

alter table public.commander_member_comp_log
  add column if not exists applied_comp_multiplier numeric(5,2)
    check (applied_comp_multiplier is null or (applied_comp_multiplier >= 1 and applied_comp_multiplier <= 20));

alter table public.commander_tournament_entries
  add column if not exists applied_tournament_discount_pct numeric(5,2)
    check (applied_tournament_discount_pct is null or (applied_tournament_discount_pct >= 0 and applied_tournament_discount_pct <= 100)),
  add column if not exists applied_tournament_discount_amount numeric(10,2)
    check (applied_tournament_discount_amount is null or applied_tournament_discount_amount >= 0);

-- Expand auto: adjustment sources to include anniversary and league participation/finishes
alter table public.commander_reward_point_adjustments
  drop constraint if exists commander_reward_point_adjustments_source_check;
alter table public.commander_reward_point_adjustments
  add constraint commander_reward_point_adjustments_source_check check (
    source = any (array['manager_bonus','status_match','csv_import','promo_bonus','correction'])
    or source ~ '^auto:(session|streak|referral|birthday|anniversary|league):[0-9A-Za-z:-]{1,120}$');

-- Expand commander_member_events event_type check to support gift passes
alter table public.commander_member_events
  drop constraint if exists commander_member_events_event_type_check;
alter table public.commander_member_events
  add constraint commander_member_events_event_type_check check (event_type in (
    'member.tier_upgraded', 'membership.renewed', 'membership.expired', 'membership.held',
    'reward.adjustment_created', 'reward.redeemed',
    'membership.gift_issued', 'membership.gift_redeemed'));

-- =============================================================================
-- 2. Composite Partial & B-Tree Indexes for Large-Room Set-Based Queries
-- =============================================================================

create index if not exists idx_commander_table_sessions_venue_member_ended
  on public.commander_table_sessions (venue_id, member_id, ended_at desc)
  where member_id is not null;

create index if not exists idx_commander_reward_seat_intervals_venue_member_ended
  on public.commander_reward_seat_intervals (venue_id, member_id, ended_at desc);

create index if not exists idx_commander_members_venue_earned_tier
  on public.commander_members (venue_id, earned_tier);

create index if not exists idx_commander_members_venue_referred_by
  on public.commander_members (venue_id, referred_by_member_id)
  where referred_by_member_id is not null;

create index if not exists idx_commander_members_venue_household_primary
  on public.commander_members (venue_id, household_primary_member_id)
  where household_primary_member_id is not null;

-- =============================================================================
-- 3. New Phase 6 Tables (Strict RLS + 4-Role REVOKE + service_role Only)
-- =============================================================================

create table if not exists public.commander_reward_season_archives (
  id uuid primary key default gen_random_uuid(),
  venue_id bigint not null references public.poker_venues(id) on delete cascade,
  member_id uuid not null references public.commander_members(id) on delete cascade,
  cadence_bucket text not null check (char_length(cadence_bucket) between 1 and 24),
  final_points integer not null default 0 check (final_points >= 0),
  final_tier text not null default 'Standard' check (final_tier in ('Standard', 'Gold', 'Platinum', 'VIP', 'Tier5')),
  final_tier_label text not null default 'Standard' check (char_length(final_tier_label) <= 60),
  carryover_points integer not null default 0 check (carryover_points >= 0),
  soft_landing_tier text check (soft_landing_tier is null or soft_landing_tier in ('Standard', 'Gold', 'Platinum', 'VIP', 'Tier5')),
  archived_at timestamptz not null default now(),
  unique (venue_id, member_id, cadence_bucket)
);
create index if not exists idx_commander_reward_season_archives_member
  on public.commander_reward_season_archives (venue_id, member_id, archived_at desc);

alter table public.commander_reward_season_archives enable row level security;
revoke all on table public.commander_reward_season_archives from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.commander_reward_season_archives to service_role;

create table if not exists public.commander_membership_gift_passes (
  id uuid primary key default gen_random_uuid(),
  venue_id bigint not null references public.poker_venues(id) on delete cascade,
  plan_id uuid not null references public.commander_membership_plans(id),
  plan_name text not null check (char_length(plan_name) between 1 and 120),
  plan_tier text not null check (char_length(plan_tier) between 1 and 40),
  gift_code text not null check (gift_code ~ '^[A-Z0-9-]{6,32}$'),
  amount_paid numeric(10,2) not null default 0 check (amount_paid >= 0),
  payment_method text not null default 'cash' check (char_length(payment_method) between 1 and 40),
  purchaser_member_id uuid references public.commander_members(id) on delete set null,
  purchaser_name text not null default '' check (char_length(purchaser_name) <= 120),
  recipient_name text not null default '' check (char_length(recipient_name) <= 120),
  status text not null default 'issued' check (status in ('issued', 'redeemed', 'voided')),
  operation_id uuid not null unique,
  transaction_id uuid,
  redeemed_by_member_id uuid references public.commander_members(id) on delete set null,
  redeemed_at timestamptz,
  voided_at timestamptz,
  expires_at timestamptz,
  issued_by_staff_id uuid,
  issued_by_name text not null default '' check (char_length(issued_by_name) <= 120),
  created_at timestamptz not null default now(),
  unique (venue_id, gift_code)
);
create index if not exists idx_commander_membership_gift_passes_venue_status
  on public.commander_membership_gift_passes (venue_id, status, created_at desc);

alter table public.commander_membership_gift_passes enable row level security;
revoke all on table public.commander_membership_gift_passes from public, anon, authenticated, service_role;
grant select, insert, update on table public.commander_membership_gift_passes to service_role;

-- =============================================================================
-- 4. Pure Set-Based Helpers (Multirange Duration & Previous Cadence Bucket)
-- =============================================================================

create or replace function public.commander_multirange_seconds(p_mr tstzmultirange)
returns numeric
language sql
immutable
strict
parallel safe
security invoker
set search_path = pg_catalog, public
as $function$
  select coalesce(sum(extract(epoch from upper(r) - lower(r))), 0)::numeric
  from unnest(p_mr) as r;
$function$;
revoke all on function public.commander_multirange_seconds(tstzmultirange) from public, anon, authenticated;
grant execute on function public.commander_multirange_seconds(tstzmultirange) to service_role;

create or replace function public.commander_prev_cadence_bucket(
  p_cadence text,
  p_tz text,
  p_at timestamptz default statement_timestamp()
)
returns text
language sql
stable
security invoker
set search_path = pg_catalog, public
as $function$
  with z as (
    select coalesce(nullif(trim(p_tz), ''), 'America/Chicago') as tz
  )
  select case lower(coalesce(trim(p_cadence), 'lifetime'))
    when 'annual' then to_char((date_trunc('year', timezone(z.tz, p_at)) - interval '1 day'), 'YYYY')
    when 'quarterly' then to_char((date_trunc('quarter', timezone(z.tz, p_at)) - interval '1 day'), 'YYYY-"Q"Q')
    when 'monthly' then to_char((date_trunc('month', timezone(z.tz, p_at)) - interval '1 day'), 'YYYY-MM')
    else null
  end
  from z;
$function$;
revoke all on function public.commander_prev_cadence_bucket(text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.commander_prev_cadence_bucket(text, text, timestamptz) to service_role;

-- =============================================================================
-- 5. Upgraded Member Earned Play Rewards Evaluator (with Season Countdown,
--    Carryover %, Soft-Landing Tier Floor & Single-Source Delegation)
-- =============================================================================

create or replace function public.commander_member_play_rewards_eval(
  p_venue bigint,
  p_member uuid,
  p_override jsonb default null
)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog, public
as $function$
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
      coalesce(nullif(lower(trim(ov.j->>'soft_landing_mode')), ''), r.soft_landing_mode, 'none') as soft_landing_mode,
      greatest(0, least(50, coalesce((ov.j->>'carryover_pct')::integer, r.carryover_pct, 0))) as carryover_pct,
      coalesce(r.revision::text, '') as rules_revision,
      case coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), r.reset_cadence, 'lifetime')
        when 'annual' then date_trunc('year', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'quarterly' then date_trunc('quarter', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        when 'monthly' then date_trunc('month', timezone(vtz.tz, statement_timestamp())) at time zone vtz.tz
        else '-infinity'::timestamptz
      end as window_start,
      case coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), r.reset_cadence, 'lifetime')
        when 'annual' then (date_trunc('year', timezone(vtz.tz, statement_timestamp())) + interval '1 year') at time zone vtz.tz
        when 'quarterly' then (date_trunc('quarter', timezone(vtz.tz, statement_timestamp())) + interval '3 months') at time zone vtz.tz
        when 'monthly' then (date_trunc('month', timezone(vtz.tz, statement_timestamp())) + interval '1 month') at time zone vtz.tz
        else null
      end as season_ends_at,
      case coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), r.reset_cadence, 'lifetime')
        when 'annual' then to_char(timezone(vtz.tz, statement_timestamp()), 'YYYY')
        when 'quarterly' then to_char(timezone(vtz.tz, statement_timestamp()), 'YYYY-"Q"Q')
        when 'monthly' then to_char(timezone(vtz.tz, statement_timestamp()), 'YYYY-MM')
        else 'lifetime'
      end as cadence_bucket,
      public.commander_prev_cadence_bucket(
        coalesce(nullif(lower(trim(ov.j->>'reset_cadence')), ''), r.reset_cadence, 'lifetime'),
        vtz.tz,
        statement_timestamp()
      ) as prev_cadence_bucket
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
  ), tourney_points as (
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
              when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 when 'Standard' then 1 else 0
            end
          else 0
        end
      ), 0)::integer as floor_rank
    from public.commander_reward_point_adjustments a
    join member m on m.id = a.member_id
    cross join rule_row rw
    where a.venue_id = p_venue
  ), prev_archive as (
    select
      coalesce(max(
        case when rw.enabled and rw.reset_cadence <> 'lifetime' and rw.soft_landing_mode = 'carryover_pct' and rw.carryover_pct > 0
             then greatest(coalesce(sa.carryover_points, 0), floor(coalesce(sa.final_points, 0) * rw.carryover_pct / 100.0)::integer)
             else 0 end
      ), 0)::integer as carryover_points,
      coalesce(max(
        case when rw.enabled and rw.reset_cadence <> 'lifetime' and rw.soft_landing_mode = 'drop_one_tier' then
          case coalesce(sa.soft_landing_tier, '')
            when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 when 'Standard' then 1
            else greatest(1, (case sa.final_tier when 'Tier5' then 5 when 'VIP' then 4 when 'Platinum' then 3 when 'Gold' then 2 else 1 end) - 1)
          end
        else 0 end
      ), 0)::integer as soft_landing_rank
    from rule_row rw
    left join public.commander_reward_season_archives sa
      on sa.venue_id = p_venue and sa.member_id = p_member
     and rw.prev_cadence_bucket is not null
     and sa.cadence_bucket = rw.prev_cadence_bucket
  ), computed as (
    select
      rw.*,
      t.seconds,
      tr.entry_count as tournament_count,
      adj.bonus_points as raw_bonus_points,
      adj.floor_rank as raw_floor_rank,
      pa.carryover_points,
      pa.soft_landing_rank,
      case when rw.enabled then floor((t.seconds * rw.points_per_hour / 3600.0) * rw.promo_multiplier)::integer else 0 end as play_points,
      case when rw.enabled then (tr.entry_count * rw.points_per_tournament)::integer else 0 end as tournament_points,
      case when rw.enabled then adj.bonus_points else 0 end as applied_bonus_points
    from rule_row rw
    cross join totals t
    cross join tourney_points tr
    cross join adjustments adj
    cross join prev_archive pa
  ), ranked as (
    select
      c.*,
      case when c.enabled then greatest(0, c.play_points + c.tournament_points + c.applied_bonus_points + c.carryover_points) else 0 end as total_points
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
          least(greatest(r.raw_floor_rank, r.soft_landing_rank), r.tier_count)
        )
      end as effective_rank,
      case when r.enabled and r.raw_floor_rank > 0 then least(r.raw_floor_rank, r.tier_count) else 0 end as clamped_floor_rank,
      case when r.enabled and r.soft_landing_rank > 0 then least(r.soft_landing_rank, r.tier_count) else 0 end as clamped_soft_landing_rank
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
    'carryover_points', f.carryover_points,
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
    'season_ends_at', f.season_ends_at,
    'days_left_in_season', case
      when f.season_ends_at is null then null
      else greatest(0, ceil(extract(epoch from f.season_ends_at - statement_timestamp()) / 86400.0)::integer)
    end,
    'promo_multiplier', f.promo_multiplier,
    'promo_multiplier_label', f.promo_multiplier_label,
    'soft_landing_mode', f.soft_landing_mode,
    'carryover_pct', f.carryover_pct,
    'rules_revision', f.rules_revision,
    'status_match_tier', case f.clamped_floor_rank
      when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' when 1 then 'Standard' else null
    end,
    'soft_landing_tier', case f.clamped_soft_landing_rank
      when 5 then 'Tier5' when 4 then 'VIP' when 3 then 'Platinum' when 2 then 'Gold' when 1 then 'Standard' else null
    end
  )
  from final_view f where exists (select from member);
$function$;
revoke all on function public.commander_member_play_rewards_eval(bigint, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.commander_member_play_rewards_eval(bigint, uuid, jsonb) to service_role;

create or replace function public.commander_member_play_rewards(p_venue bigint, p_member uuid)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog, public
as $function$
  -- Single source of truth: delegates to commander_member_play_rewards_eval (coalesce(r.enabled, false), max_session_hours cap, and 'expired' sessions)
  select public.commander_member_play_rewards_eval(p_venue, p_member, null);
$function$;
revoke all on function public.commander_member_play_rewards(bigint, uuid) from public, anon, authenticated;
grant execute on function public.commander_member_play_rewards(bigint, uuid) to service_role;


commit;
