#!/usr/bin/env bash
# The cashier probe against a real PostgreSQL: the installed prepaid and
# membership functions, the installed cashier drawer migrations, the sandbox
# provisioning and extension SQL, the real
# cage route handlers and the probe itself (tests/postgres/cashierProbe.test.js).
# Proves every operation and its undo leave the books exactly as they were
# (the paid rebuy and add-on through their real routes and functions, retried
# with one key; seeding adoption on the probe's own entry),
# one row per retried key, one closed drawer per business day, cleanup after a
# crash at every point, that the nightly reconciliation agrees, and that what is
# not the probe's is never touched.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch="$(mktemp -d "$TMPDIR/cageprobe.XXXXXX")"
cleanup() {
  if [[ -f "$scratch/db/postmaster.pid" ]]; then "$pg/pg_ctl" -D "$scratch/db" -m immediate -w stop >/dev/null; fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch' -c timezone=UTC" -w start >/dev/null
export PGOPTIONS='-c client_min_messages=warning'
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
"${psql[@]}" -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth;'
"${psql[@]}" \
  -f tests/fixtures/cashier-settlement-schema.sql \
  -f supabase/migrations/20261211001000_commander_card_time_receipts.sql \
  -f supabase/migrations/20261211004000_commander_prepaid_cash_settlement.sql \
  -f supabase/migrations/20261211010000_commander_membership_cash_settlement.sql \
  -f supabase/migrations/20261213092100_commander_member_cashier_history.sql \
  -f supabase/migrations/20261213123020_commander_table_credit_dealer_snapshot.sql \
  -f tests/fixtures/cashier-probe-schema.sql \
  -f supabase/migrations/20261211203500_commander_floor_sandbox_flag.sql \
  -f supabase/migrations/20261213160000_commander_adjust_card_minutes_replayed_and_user_id.sql \
  -f supabase/migrations/20261214033649_commander_membership_lifecycle.sql \
  -f supabase/migrations/20261214034243_commander_membership_credit_from_sale.sql \
  -f supabase/migrations/20261218191243_commander_cashier_drawers.sql \
  -f supabase/migrations/20261218194532_commander_cashier_drawers_access.sql >/dev/null
# The ledger tag rule, exactly as its migration defines it.
awk '/FUNCTION public.commander_member_cash_tag\(/{f=1} f{print} f&&/^\$(function)?\$;/{exit}' \
  supabase/migrations/20261218024235_commander_cash_rows_carry_member.sql > "$scratch/tag.sql"
[[ -s "$scratch/tag.sql" ]] || { echo 'commander_member_cash_tag not found in its migration' >&2; exit 1; }
# The one writer of the room settings value (the chip runner tickets), as production has it.
awk '/FUNCTION (auth.role|public.fn_caller_is_engine|public.fn_commander_desk_patch)\(/{f=1} f{print} f&&/^\$function\$;/{f=0}' \
  tests/fixtures/commander-room-opening-owner-preimages.sql > "$scratch/desk.sql"
grep -q fn_commander_desk_patch "$scratch/desk.sql" || { echo 'fn_commander_desk_patch not found in its fixture' >&2; exit 1; }
# The paid rebuy and add-on (the cash row, its member tag and the key replay)
# and seeding adoption, exactly as their migrations define them (2026-12-22).
fn_from() { awk -v name="FUNCTION public.$1(" 'index($0, name){f=1} f{print} f&&/^\$function\$;/{exit}' "$2"; }
reseat="$(ls supabase/migrations/*_commander_rebuy_takes_a_new_seat.sql)"
undo="$(ls supabase/migrations/*_commander_tournament_money_undo_and_room_printer.sql)"
fn_from commander_txn_tournament_rebuy "$undo" > "$scratch/rebuy.sql"
fn_from commander_claim_open_seat "$reseat" > "$scratch/seat.sql"
fn_from commander_txn_tournament_addon "$undo" > "$scratch/addon.sql"
fn_from commander_void_tournament_charge "$undo" > "$scratch/void.sql"
fn_from commander_adopt_live_entry supabase/migrations/20261218160712_commander_seeding_adopts_live_entry.sql > "$scratch/adopt.sql"
for f in rebuy seat addon void adopt; do
  grep -q '^\$function\$;' "$scratch/$f.sql" || { echo "$f function not found in its migration" >&2; exit 1; }
done
"${psql[@]}" -f "$scratch/tag.sql" -f "$scratch/desk.sql" -f "$scratch/seat.sql" -f "$scratch/rebuy.sql" -f "$scratch/addon.sql" -f "$scratch/void.sql" -f "$scratch/adopt.sql"
"${psql[@]}" -f supabase/migrations/20261227022500_commander_rebuy_house_fee.sql

# The extension refuses to run where there is no cashier sandbox, and writes nothing.
if "${psql[@]}" -f scripts/sandbox/extend-cashier-sandbox.sql >/dev/null 2>&1; then
  echo 'the extension ran without a cashier sandbox' >&2; exit 1
fi
[[ "$("${psql[@]}" -c "select count(*) from commander_dealers")" = 0 ]]

CASHIER_PROBE_PSQL="$pg/psql" CASHIER_PROBE_PGHOST="$scratch" \
  npx vitest run --config tests/postgres/vitest.config.mjs
