#!/usr/bin/env bash
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/phase4together.XXXXXX")
trap 'if test -r "$scratch/db/postmaster.pid"; then "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null; fi' EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch' -c timezone=UTC" -w start >/dev/null
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'create role anon; create role authenticated; create role service_role bypassrls'
migration='supabase/migrations/20261211152000_commander_venue_membership_rewards.sql'
cap_migration='supabase/migrations/20261211190000_commander_rewards_session_cap_and_expired_play.sql'
optin_migration='supabase/migrations/20261213064500_commander_rewards_opt_in_and_templates.sql'
monthly_migration='supabase/migrations/20261213064600_commander_monthly_plan_default_30.sql'
v2_migration='supabase/migrations/20261213110000_commander_rewards_engine_v2_and_plans_hardening.sql'
"${psql[@]}" -f tests/fixtures/venue-membership-rewards.sql -f "$migration" -f tests/fixtures/venue-membership-rewards-proof.sql
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
"${psql[@]}" -f "$cap_migration" -f tests/fixtures/venue-membership-rewards-cap-proof.sql
"${psql[@]}" -f "$optin_migration" -f tests/fixtures/venue-membership-rewards-opt-in-proof.sql
"${psql[@]}" -c "alter table public.commander_membership_plans add column price_monthly numeric, add column created_at timestamptz;"
"${psql[@]}" -c "update public.commander_membership_plans set price_monthly = 25, created_at = '2026-02-25 00:00:00+00', updated_at = '2026-02-25 00:00:00+00' where venue_id = 1 and tier = 'monthly';"
"${psql[@]}" -c "insert into public.commander_membership_plans(venue_id, tier, name, is_active, price_monthly, created_at, updated_at) values (2, 'monthly', 'Monthly Membership', true, 25, '2026-02-25 00:00:00+00', '2026-03-01 00:00:00+00');"
"${psql[@]}" -f "$monthly_migration"
"${psql[@]}" -c "do \$\$ begin
  if (select price_monthly from public.commander_membership_plans where venue_id = 1 and tier = 'monthly') <> 30 then
    raise exception 'Untouched default monthly plan was not raised to 30';
  end if;
  if (select price_monthly from public.commander_membership_plans where venue_id = 2 and tier = 'monthly') <> 25 then
    raise exception 'Customized monthly plan was unexpectedly overwritten';
  end if;
end \$\$;"
"${psql[@]}" -c "
  alter table public.poker_venues
    add column if not exists timezone text default 'America/Chicago';
  alter table public.commander_members
    add column if not exists user_id uuid,
    add column if not exists first_name text,
    add column if not exists last_name text,
    add column if not exists member_number text,
    add column if not exists membership_status text default 'active';
  create table if not exists public.commander_tournaments (
    id uuid primary key,
    venue_id bigint not null,
    status text default 'scheduled'
  );
  create table if not exists public.commander_tournament_entries (
    id uuid primary key,
    tournament_id uuid not null references public.commander_tournaments(id),
    player_id uuid,
    status text default 'registered',
    cancelled_at timestamptz,
    registered_at timestamptz,
    created_at timestamptz default now(),
    metadata jsonb
  );
  grant select on public.commander_tournaments, public.commander_tournament_entries to service_role;
"
"${psql[@]}" -f "$v2_migration" -f tests/fixtures/venue-membership-rewards-v2-proof.sql
for installed in "$migration" "$cap_migration" "$optin_migration" "$monthly_migration" "$v2_migration"; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$installed")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
done
# Phase 3 loyalty mechanics (20261214040446) on top of the installed rewards engine.
"${psql[@]}" -c "
  alter table public.commander_tables add column if not exists game_type text, add column if not exists stakes text;
  alter table public.commander_table_sessions add column if not exists table_number integer;
  alter table public.commander_members add column if not exists date_of_birth date;
  create table if not exists public.commander_cash_transactions (id uuid primary key default gen_random_uuid(), venue_id bigint, voided_at timestamptz);
  create table if not exists public.commander_cashier_memberships (transaction_id uuid primary key, member_id uuid);
"
loyalty=supabase/migrations/20261214040446_commander_reward_loyalty_mechanics.sql
"${psql[@]}" -f "$loyalty" -f supabase/migrations/20261214043643_commander_reward_session_bonus_window_dates.sql -f tests/fixtures/reward-loyalty-proof.sql >/dev/null
predicate=$(sed -n '1s/^-- @live-proof: //p' "$loyalty")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
# Every Phase 4 migration installed together, in version order, on one database
# (floor host alerts, kiosk vouchers, staff tools), then every Phase 4 proof run
# against that same database: the separate proofs each install only their own.
phase4=(
  supabase/migrations/20261214042317_commander_floor_host_alerts_and_tier_badges.sql
  supabase/migrations/20261214042730_commander_reward_kiosk_vouchers.sql
  supabase/migrations/20261214044512_commander_reward_staff_tools.sql
)
for m in "${phase4[@]}"; do "${psql[@]}" -f "$m" >/dev/null; done
"${psql[@]}" -f tests/fixtures/floor-host-alerts-proof.sql -f tests/fixtures/reward-kiosk-vouchers-proof.sql -f tests/fixtures/reward-staff-tools-proof.sql >/dev/null
for m in "${phase4[@]}"; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$m")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
  "${psql[@]}" -f "$m" >/dev/null
done
printf '%s\n' 'Passed all Phase 4 reward migrations installed together, every Phase 4 proof against one database, and a repeat install.'
