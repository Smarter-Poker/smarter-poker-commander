#!/usr/bin/env bash
# Proves the membership lifecycle migration (20261214033649) against a scratch
# PostgreSQL 17: early renewal keeps the days left, a plan change credits the
# unused paid term, promo codes (caps, windows, plan lock, first purchase,
# per member) and their release on void, membership holds and their early
# end, guest passes per calendar month, replay safety and privileges.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/lifecycle.XXXXXX")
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
"${psql[@]}" \
  -f tests/fixtures/cashier-settlement-schema.sql \
  -f supabase/migrations/20261211001000_commander_card_time_receipts.sql \
  -f supabase/migrations/20261211004000_commander_prepaid_cash_settlement.sql \
  -f supabase/migrations/20261211010000_commander_membership_cash_settlement.sql \
  -f supabase/migrations/20261213092100_commander_member_cashier_history.sql >/dev/null
"${psql[@]}" -c "
  alter table public.commander_members add column if not exists membership_active boolean,
    add column if not exists membership_expires_at timestamptz;
  alter table public.commander_membership_plans add column if not exists guest_passes_per_month integer default 0;"
migration=supabase/migrations/20261214033649_commander_membership_lifecycle.sql
followup=supabase/migrations/20261214034243_commander_membership_credit_from_sale.sql
"${psql[@]}" -f "$migration" -f "$followup" >/dev/null
"${psql[@]}" -f tests/fixtures/membership-lifecycle-proof.sql >/dev/null
for installed in "$migration" "$followup"; do
  predicate=$(sed -n '1s/^-- @live-proof: //p' "$installed")
  [[ -n "$predicate" && "$("${psql[@]}" -c "select $predicate")" = t ]]
done
printf '%s\n' 'Passed early renewal, upgrade credit, promo codes and void release, holds, guest passes, replays and privileges.'
