#!/usr/bin/env bash
# Zero-mock PostgreSQL 17 integration proof for Phase 6 Master Migration:
# set-based scale refactor, cached snapshots, soft-landing/archives, dormancy,
# anniversary bonus, expired kiosk voucher auto-refund, grandfathering & duo,
# mobile Stripe fulfillment, gift passes, and hardened duplicate member merge.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/rewards_p6.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi; rm -rf "$scratch"' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch' -c timezone=UTC" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")

"${psql[@]}" -c "
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create table public.poker_venues (id bigint primary key, name text, timezone text default 'America/Chicago');
  create table public.commander_venue_settings (venue_id bigint primary key, room_open boolean default true);
  create table public.commander_tables (id uuid primary key default gen_random_uuid(), venue_id bigint, table_number integer, game_type text, stakes text);
  create table public.commander_members (
    id uuid primary key default gen_random_uuid(),
    venue_id bigint not null,
    user_id uuid,
    first_name text,
    last_name text,
    member_number text,
    email text,
    phone text,
    address jsonb,
    date_of_birth date,
    id_type text,
    id_number text,
    id_state text,
    id_expiry date,
    photo_url text,
    qr_code text,
    previous_qr_codes text[] default array[]::text[],
    notes text,
    membership_tier text,
    membership_status text default 'active',
    membership_active boolean default true,
    membership_expires timestamptz,
    membership_expires_at timestamptz,
    time_balance_minutes integer default 0,
    comp_balance numeric default 0,
    comp_lifetime_earned numeric default 0,
    comp_lifetime_redeemed numeric default 0,
    total_visits integer default 0,
    total_hours_played numeric default 0,
    last_visit timestamptz,
    waiver_signed_at timestamptz,
    waiver_version text,
    waiver_signer_name text,
    id_front_storage_path text,
    id_back_storage_path text,
    waiver_signature_storage_path text,
    id_images_captured_at timestamptz,
    last_edited_at timestamptz,
    last_edited_by text,
    last_edited_by_staff_id uuid,
    cashier_membership_revision uuid default gen_random_uuid(),
    created_at timestamptz default now(),
    updated_at timestamptz default now()
  );
  create table public.commander_membership_plans (
    id uuid primary key default gen_random_uuid(),
    venue_id bigint not null,
    tier text not null,
    name text,
    price_daily numeric,
    price_weekly numeric,
    price_monthly numeric,
    price_yearly numeric,
    guest_passes_per_month integer default 0,
    is_active boolean default true,
    created_at timestamptz default now(),
    updated_at timestamptz default now()
  );
  create table public.commander_table_sessions (
    id uuid primary key default gen_random_uuid(),
    venue_id bigint not null,
    member_id uuid,
    table_number integer,
    status text default 'ended',
    started_at timestamptz,
    ended_at timestamptz,
    paused_at timestamptz,
    total_paused_minutes integer default 0,
    duration_minutes integer
  );
  create table public.commander_tournaments (
    id uuid primary key default gen_random_uuid(),
    venue_id bigint not null,
    status text default 'scheduled'
  );
  create table public.commander_tournament_entries (
    id uuid primary key default gen_random_uuid(),
    tournament_id uuid not null,
    player_id uuid,
    status text default 'registered',
    cancelled_at timestamptz,
    registered_at timestamptz default now(),
    created_at timestamptz default now(),
    metadata jsonb
  );
  create table public.commander_cash_transactions (
    id uuid primary key default gen_random_uuid(),
    venue_id bigint not null,
    player_name text,
    type text,
    amount numeric,
    chip_count numeric,
    payment_method text,
    processed_by uuid,
    notes text,
    idempotency_key text,
    voided_at timestamptz,
    created_at timestamptz default now()
  );
  create table public.commander_cashier_memberships (
    transaction_id uuid primary key,
    member_id uuid,
    plan_id uuid,
    plan_name text,
    before_tier text,
    before_status text,
    before_expires timestamptz,
    sold_expires timestamptz,
    revision uuid,
    void_transaction_id uuid
  );
  create table public.commander_day_closes (venue_id bigint, close_date date);
  create table public.commander_member_comp_log (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid, amount numeric, type text);
  create table public.commander_member_invites (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid);
  create table public.commander_player_reputation (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid, player_id uuid);
  create table public.commander_self_exclusions (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid, player_id uuid);
  create table public.commander_spending_limits (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid, player_id uuid);
  create table public.commander_card_time_receipts (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid);
  create table public.commander_table_seats (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid);
  create table public.commander_checkins (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid);
  create table public.commander_time_purchases (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid);
  create table public.commander_player_boxes (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid);
  create table public.commander_satellite_tickets (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid);
  create table public.commander_activity_log (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid);
  create table public.commander_staff (id uuid primary key default gen_random_uuid(), venue_id bigint, member_id uuid);
  create table public.commander_comp_balances (
    id uuid primary key default gen_random_uuid(), venue_id bigint, player_id uuid,
    current_balance numeric default 0, lifetime_earned numeric default 0, lifetime_redeemed numeric default 0,
    lifetime_expired numeric default 0, lifetime_adjusted numeric default 0,
    last_earned_at timestamptz, last_redeemed_at timestamptz, is_frozen boolean default false, updated_at timestamptz default now()
  );
  create table public.commander_audit_logs (
    id uuid primary key default gen_random_uuid(),
    venue_id bigint, staff_id uuid, actor_type text, actor_name text, action text, action_category text,
    target_type text, target_id text, target_name text, changes jsonb, metadata jsonb, status text, created_at timestamptz default now()
  );
" >/dev/null

migrations=(
  supabase/migrations/20261211152000_commander_venue_membership_rewards.sql
  supabase/migrations/20261211190000_commander_rewards_session_cap_and_expired_play.sql
  supabase/migrations/20261213064500_commander_rewards_opt_in_and_templates.sql
  supabase/migrations/20261213064600_commander_monthly_plan_default_30.sql
  supabase/migrations/20261213110000_commander_rewards_engine_v2_and_plans_hardening.sql
  supabase/migrations/20261214033649_commander_membership_lifecycle.sql
  supabase/migrations/20261214034243_commander_membership_credit_from_sale.sql
  supabase/migrations/20261214040446_commander_reward_loyalty_mechanics.sql
  supabase/migrations/20261214043643_commander_reward_session_bonus_window_dates.sql
  supabase/migrations/20261214133941_commander_floor_host_alerts_and_tier_badges.sql
  supabase/migrations/20261214134001_commander_reward_kiosk_vouchers.sql
  supabase/migrations/20261214134017_commander_member_message_log.sql
  supabase/migrations/20261214184912_commander_reward_staff_tools.sql
  supabase/migrations/20261214190538_commander_rewards_economics_and_member_events.sql
  supabase/migrations/20261215001254_commander_rewards_phase6a_schema_and_eval.sql
  supabase/migrations/20261215001429_commander_rewards_phase6b_set_based_and_snapshots.sql
  supabase/migrations/20261215001618_commander_rewards_phase6c_lifecycle_commerce_and_merge.sql
)

for m in "${migrations[@]}"; do
  "${psql[@]}" -f "$m" >/dev/null
done

"${psql[@]}" -f tests/fixtures/rewards-phase6-master-proof.sql >/dev/null

for p6 in \
  supabase/migrations/20261215001254_commander_rewards_phase6a_schema_and_eval.sql \
  supabase/migrations/20261215001429_commander_rewards_phase6b_set_based_and_snapshots.sql \
  supabase/migrations/20261215001618_commander_rewards_phase6c_lifecycle_commerce_and_merge.sql; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$p6")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
  # Repeat install idempotency check
  "${psql[@]}" -f "$p6" >/dev/null
  [[ "$("${psql[@]}" -c "select $predicate")" = t ]]
done

# 2026-12-18: the merge covers tournament entries, incidents and notifications
# and refuses to seat one person twice.
merge_ext='supabase/migrations/20261218043817_commander_member_merge_entries_and_refusal.sql'
"${psql[@]}" -f "$merge_ext" >/dev/null
"${psql[@]}" -f tests/fixtures/member-merge-entries-proof.sql >/dev/null
[[ "$("${psql[@]}" -c "select $(sed -n '1s/^-- @live-proof: //p' "$merge_ext")")" = t ]]

printf '%s\n' 'Passed Phase 6 Master PostgreSQL 17 proof, @live-proof predicates, repeat installs, and merge of entries, incidents and notifications.'
