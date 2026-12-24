#!/usr/bin/env bash
# Proves commander_enroll_member_bundle (membership + first seat time / open
# tournament entry in one payment) against a real scratch PostgreSQL 17:
#   - one call writes the membership and the add-on in ONE transaction;
#   - a failure in the seat-time or tournament part rolls the membership back;
#   - a retry with the same operation replays both parts and adds nothing;
#   - two concurrent submits of the same sale produce exactly one charge;
#   - the drawer rows equal the rows of the two separate purchases;
#   - the cage's later rules hold inside the function: late registration, waiting
#     alternates, expired ID, self-exclusion, member tag, drawer, one live entry;
#   - service-role only, SECURITY DEFINER, explicit search_path, @live-proof.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/bundle.XXXXXX")
cleanup() {
  if test -r "$scratch/db/postmaster.pid"; then
    "$pg/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null 2>&1 || true
  fi
  [[ -n "${KEEP_SCRATCH:-}" ]] || rm -rf -- "$scratch"
}
trap cleanup EXIT

"$pg/initdb" -D "$scratch/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
export PGOPTIONS="-c client_min_messages=warning"
if (( ${#scratch} + 15 <= 103 )); then
  "$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null
  psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$scratch")
else
  port=$(node -e "const n=require('net').createServer();n.listen(0,'127.0.0.1',()=>{console.log(n.address().port);n.close();});")
  "$pg/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses='127.0.0.1' -c port=$port -c unix_socket_directories=''" -w start >/dev/null
  psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h 127.0.0.1 -p "$port")
fi

first_migration='supabase/migrations/20261214040354_commander_enroll_member_bundle_checkout.sql'
bundle_migration='supabase/migrations/20261224143100_commander_member_bundle_obeys_the_cage.sql'

"${psql[@]}" -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;'
"${psql[@]}" \
  -f tests/fixtures/cashier-settlement-schema.sql \
  -f supabase/migrations/20261211001000_commander_card_time_receipts.sql \
  -f supabase/migrations/20261211004000_commander_prepaid_cash_settlement.sql \
  -f supabase/migrations/20261211010000_commander_membership_cash_settlement.sql \
  -f tests/fixtures/member-bundle-checkout-schema.sql \
  -f supabase/migrations/20261213013913_commander_member_enrollment_and_invites.sql \
  -f supabase/migrations/20261213021029_commander_enroll_member_idempotency_hardening.sql \
  -f supabase/migrations/20261213031334_commander_enrollment_hardening_v2.sql \
  -f supabase/migrations/20261213160000_commander_adjust_card_minutes_replayed_and_user_id.sql \
  -f supabase/migrations/20261213162825_commander_member_id_security_waiver_and_prefill.sql \
  -f supabase/migrations/20261213210450_commander_enroll_compliance_atomic_and_prefill_hardening.sql \
  -f "$first_migration" \
  -f supabase/migrations/20261218023535_commander_tournament_entry_live_identity.sql \
  -f supabase/migrations/20261218024235_commander_cash_rows_carry_member.sql \
  -f supabase/migrations/20261218191243_commander_cashier_drawers.sql \
  -f supabase/migrations/20261224033945_commander_member_can_be_self_excluded.sql \
  -f supabase/migrations/20261224102033_commander_late_registration_follows_the_level.sql >/dev/null

proof=$(sed -n '1s/^-- @live-proof: //p' "$bundle_migration")
[[ -n "$proof" ]] || { echo "Missing @live-proof header in $bundle_migration" >&2; exit 1; }
[[ "$("${psql[@]}" -c "SELECT $proof")" = f ]] || { echo "@live-proof true before install" >&2; exit 1; }
# Installing twice proves the migration is re-runnable.
"${psql[@]}" -f "$bundle_migration" >/dev/null
"${psql[@]}" -f "$bundle_migration" >/dev/null
[[ "$("${psql[@]}" -c "SELECT $proof")" = t ]] || { echo "@live-proof false after install" >&2; exit 1; }

"${psql[@]}" -f tests/fixtures/member-bundle-checkout-proof.sql >/dev/null

# Concurrent double submit: the same sale sent twice at once is charged once.
concurrent() {
  local tag=$1 op=$2 addon=$3
  local member="{\"first_name\":\"Race\",\"last_name\":\"$tag\",\"email\":\"$tag@example.com\",\"phone\":\"+15550004242\",\"member_number\":\"R-$tag\",\"qr_code\":\"CMD-1-$tag\"}"
  local call="SELECT public.commander_enroll_member_bundle(1, '$member'::jsonb, '20000000-0000-4000-8000-000000000005', 120, 'cash', '90000000-0000-4000-8000-000000000001', 'Cage One', '$op', DATE '2026-12-13', 'America/Chicago', '$addon'::jsonb)->>'replayed'"
  ( "${psql[@]}" -c "BEGIN" -c "$call" -c "SELECT pg_sleep(1.5)" -c "COMMIT" > "$scratch/a.out" 2>&1 ) &
  local a=$!
  sleep 0.4
  ( "${psql[@]}" -c "SET ROLE service_role" -c "$call" > "$scratch/b.out" 2>&1 ) &
  local b=$!
  wait "$a"; wait "$b"
  grep -qx false "$scratch/a.out" || { echo "first concurrent submit did not charge ($tag):" >&2; cat "$scratch/a.out" >&2; exit 1; }
  grep -qx true "$scratch/b.out" || { echo "second concurrent submit was not a replay ($tag):" >&2; cat "$scratch/b.out" >&2; exit 1; }
  [[ "$("${psql[@]}" -c "SELECT count(*) FROM commander_cash_transactions WHERE idempotency_key LIKE '%$op'")" = 2 ]] || {
    echo "concurrent submits wrote other than two ledger rows ($tag)" >&2; exit 1;
  }
  [[ "$("${psql[@]}" -c "SELECT count(*) FROM commander_members WHERE email = '$tag@example.com'")" = 1 ]] || {
    echo "concurrent submits created other than one member ($tag)" >&2; exit 1;
  }
}
concurrent raceseat b0000000-0000-4000-8000-000000000001 '{"kind":"seat_time","minutes":180,"price":30}'
concurrent raceevent b0000000-0000-4000-8000-000000000002 '{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-000000000001","price":120,"judged":{"status":"registration","current_level":0,"late_registration_levels":6,"late_reg_open":null}}'

printf '%s\n' 'Passed member bundle checkout: atomic membership + seat time / tournament entry, rollback, replay, concurrent double submit, drawer parity, grants and @live-proof.'
