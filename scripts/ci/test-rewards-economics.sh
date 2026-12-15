#!/usr/bin/env bash
# Proves the rewards economics and member event stream migration
# (20261214190538) against a scratch PostgreSQL: recurring revenue by plan with
# the grandfathered split, sales by kind, lapses, promo totals, comp balance,
# points outstanding by tier, the append-only deduplicated outbox, and
# privileges (service_role only).
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/economics.XXXXXX")
cleanup() {
  if test -r "$scratch/db/postmaster.pid"; then
    "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null 2>&1 || true
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
export PGOPTIONS="-c client_min_messages=warning"
if (( ${#scratch} + 15 <= 103 )); then
  "$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch' -c timezone=UTC" -w start >/dev/null
  psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
else
  port=$(node -e "const n=require('net').createServer();n.listen(0,'127.0.0.1',()=>{console.log(n.address().port);n.close();});")
  "$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='127.0.0.1' -c port=$port -c unix_socket_directories=''" -w start >/dev/null
  psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h 127.0.0.1 -p "$port")
fi
"${psql[@]}" -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;'
# The installed membership chain, as scripts/ci/test-membership-lifecycle.sh builds it.
"${psql[@]}" \
  -f tests/fixtures/cashier-settlement-schema.sql \
  -f supabase/migrations/20261211001000_commander_card_time_receipts.sql \
  -f supabase/migrations/20261211004000_commander_prepaid_cash_settlement.sql \
  -f supabase/migrations/20261211010000_commander_membership_cash_settlement.sql \
  -f supabase/migrations/20261213092100_commander_member_cashier_history.sql >/dev/null
"${psql[@]}" -c "
  alter table public.commander_members add column if not exists membership_active boolean,
    add column if not exists membership_expires_at timestamptz,
    add column if not exists comp_balance numeric;
  alter table public.commander_membership_plans add column if not exists guest_passes_per_month integer default 0,
    add column if not exists price_change_policy text not null default 'apply_at_next_renewal';"
"${psql[@]}" \
  -f supabase/migrations/20261214033649_commander_membership_lifecycle.sql \
  -f supabase/migrations/20261214034243_commander_membership_credit_from_sale.sql >/dev/null
# The reward tables this migration reads, in their installed shapes. The
# evaluation is a stub: its own proof is scripts/ci/test-venue-membership-rewards.sh.
"${psql[@]}" -c "
  create table public.commander_venue_reward_rules (venue_id bigint primary key, enabled boolean not null default false);
  create table public.commander_reward_point_adjustments (id uuid primary key default gen_random_uuid(), venue_id bigint not null,
    member_id uuid not null, points_delta integer not null default 0, floor_tier text, floor_expires_at timestamptz,
    source text not null, reason text not null default '', created_at timestamptz not null default now());
  create table public.commander_reward_seat_intervals (id bigint generated always as identity primary key, venue_id bigint not null, member_id uuid not null);
  create table public.commander_reward_redemptions (id uuid primary key default gen_random_uuid(), venue_id bigint not null,
    member_id uuid not null, cost_points integer not null, cadence_bucket text not null, voided_at timestamptz,
    created_at timestamptz not null default now());
  create function public.commander_member_play_rewards_eval(p_venue bigint, p_member uuid, p_preview jsonb)
  returns jsonb language plpgsql stable as \$f\$
  declare pts integer;
  begin
    select coalesce(sum(points_delta), 0) into pts from public.commander_reward_point_adjustments where venue_id = p_venue and member_id = p_member;
    if pts >= 100 then
      return jsonb_build_object('enabled', true, 'points', pts * 3, 'tier', 'Gold', 'tier_label', 'Gold', 'comp_multiplier', 1.5,
        'seat_fee_discount_pct', 10, 'cadence_bucket', '2026');
    end if;
    return jsonb_build_object('enabled', true, 'points', pts, 'tier', 'Standard', 'tier_label', 'Standard', 'comp_multiplier', 1,
      'seat_fee_discount_pct', 0, 'cadence_bucket', '2026');
  end \$f\$;"
migration=supabase/migrations/20261214190538_commander_rewards_economics_and_member_events.sql
"${psql[@]}" -f "$migration" >/dev/null
"${psql[@]}" -f tests/fixtures/rewards-economics-proof.sql >/dev/null
predicate=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
printf '%s\n' 'Passed recurring revenue by plan, grandfathered split, sales by kind, lapses, promo and comp totals, points outstanding, the append-only event outbox and privileges.'
