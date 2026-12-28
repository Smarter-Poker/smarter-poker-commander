#!/usr/bin/env bash
# Proves the database facts Club Commander's Member Import relies on, against a
# scratch PostgreSQL 17 loaded with scripts/ci/member-import-schema.sql (a
# minimal reproduction of the production catalog read on 2026-12-28):
#   1. membership_status accepts 'self_excluded' (with membership_active false)
#      and refuses 'deleted'.
#   2. member_type refuses 'vip' and accepts 'player'.
#   3. Concurrent inserts of the same (venue_id, member_number) and of the same
#      (venue_id, qr_code): the second session blocks on the first, then fails
#      with SQLSTATE 23505 after the first commits; exactly one row survives.
#   4. The same member_number in a different venue is allowed.
#   5. A replayed comp-log idempotency_key is refused with 23505; two NULL keys
#      are both allowed.
#   6. Deleting a member cascades its comp-log, reward point adjustment and
#      self exclusion rows.
#   7. Opening comp balances reconcile: SUM(comp_balance) equals SUM(amount) of
#      the 'csv_import_opening_balance' award rows.
set -euo pipefail
: "${TMPDIR:?Use task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch=$(mktemp -d "$TMPDIR/member-import.XXXXXX")
cleanup() {
  local job
  for job in $(jobs -p); do kill "$job" 2>/dev/null || true; done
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
"${psql[@]}" -f scripts/ci/member-import-schema.sql >/dev/null

failures=0
pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; failures=$((failures + 1)); }
# check <label> <sql returning one value> <expected value>
check() {
  local got
  got=$("${psql[@]}" -c "$2" 2>&1) || got="error: $got"
  if [[ "$got" == "$3" ]]; then pass "$1"; else fail "$1 (expected '$3', got '$got')"; fi
}
# sqlstate <label> <statement> <expected 'ok' or SQLSTATE>
sqlstate() {
  local stmt=${2//\'/\'\'}
  check "$1" "select public.proof_sqlstate('$stmt')" "$3"
}
# wait_for <sql returning t> : polls up to 15 seconds
wait_for() {
  local i
  for ((i = 0; i < 150; i++)); do
    [[ "$("${psql[@]}" -c "$1")" == t ]] && return 0
    sleep 0.1
  done
  return 1
}

# 1. membership_status
sqlstate "1a self_excluded member with membership_active false inserts" \
  "insert into public.commander_members (venue_id, member_number, qr_code, membership_status, membership_active) values (1, 'SX-1', 'QR-SX-1', 'self_excluded', false)" ok
check "1b self_excluded row stored with membership_active false" \
  "select count(*) from public.commander_members where member_number = 'SX-1' and membership_status = 'self_excluded' and membership_active is false" 1
sqlstate "1c membership_status 'deleted' refused by CHECK (23514)" \
  "insert into public.commander_members (venue_id, member_number, qr_code, membership_status) values (1, 'DEL-1', 'QR-DEL-1', 'deleted')" 23514

# 2. member_type
sqlstate "2a member_type 'vip' refused by CHECK (23514)" \
  "insert into public.commander_members (venue_id, member_number, qr_code, member_type) values (1, 'VIP-1', 'QR-VIP-1', 'vip')" 23514
sqlstate "2b member_type 'player' accepted" \
  "insert into public.commander_members (venue_id, member_number, qr_code, member_type) values (1, 'PL-1', 'QR-PL-1', 'player')" ok

# 3. concurrent duplicate inserts
# race <label> <insert for session A> <insert for session B> <count sql that must be 1>
race() {
  local label=$1 insert_a=$2 insert_b=$3 count_sql=$4 blocked=no a_status=0 b_status=0
  PGAPPNAME="race_a_$label" "${psql[@]}" -c "begin; $insert_a; select pg_sleep(3); commit;" \
    >"$scratch/race_a_$label.log" 2>&1 &
  local a_pid=$!
  if ! wait_for "select exists (select 1 from pg_stat_activity where application_name = 'race_a_$label' and wait_event = 'PgSleep')"; then
    fail "3 $label: session A never reached its open transaction"
  fi
  PGAPPNAME="race_b_$label" "${psql[@]}" -c "do \$\$ begin $insert_b; insert into public.proof_outcomes values ('$label', 'inserted'); exception when unique_violation then insert into public.proof_outcomes values ('$label', sqlstate); end \$\$;" \
    >"$scratch/race_b_$label.log" 2>&1 &
  local b_pid=$!
  if wait_for "select exists (select 1 from pg_stat_activity where application_name = 'race_b_$label' and wait_event_type = 'Lock')"; then
    blocked=yes
  fi
  wait "$a_pid" || a_status=$?
  wait "$b_pid" || b_status=$?
  if [[ $a_status -eq 0 ]]; then pass "3 $label: session A committed"; else fail "3 $label: session A failed: $(cat "$scratch/race_a_$label.log")"; fi
  if [[ $b_status -ne 0 ]]; then fail "3 $label: session B errored: $(cat "$scratch/race_b_$label.log")"; fi
  if [[ $blocked == yes ]]; then pass "3 $label: session B blocked on A's uncommitted row"; else fail "3 $label: session B was never observed waiting on a lock"; fi
  check "3 $label: session B refused with SQLSTATE 23505 after A committed" \
    "select outcome from public.proof_outcomes where label = '$label'" 23505
  check "3 $label: exactly one row exists" "$count_sql" 1
}
race member_number \
  "insert into public.commander_members (venue_id, member_number, qr_code) values (1, 'RACE-1', 'QR-RACE-A')" \
  "insert into public.commander_members (venue_id, member_number, qr_code) values (1, 'RACE-1', 'QR-RACE-B')" \
  "select count(*) from public.commander_members where venue_id = 1 and member_number = 'RACE-1'"
race qr_code \
  "insert into public.commander_members (venue_id, member_number, qr_code) values (1, 'RACE-QA', 'QR-RACE-2')" \
  "insert into public.commander_members (venue_id, member_number, qr_code) values (1, 'RACE-QB', 'QR-RACE-2')" \
  "select count(*) from public.commander_members where venue_id = 1 and qr_code = 'QR-RACE-2'"

# 4. same member_number in another venue
sqlstate "4a same member_number in venue 2 allowed" \
  "insert into public.commander_members (venue_id, member_number, qr_code) values (2, 'RACE-1', 'QR-RACE-A')" ok
sqlstate "4b same member_number in venue 1 still refused (23505)" \
  "insert into public.commander_members (venue_id, member_number, qr_code) values (1, 'RACE-1', 'QR-OTHER')" 23505

# 5. comp-log idempotency
member="(select id from public.commander_members where venue_id = 1 and member_number = 'PL-1')"
sqlstate "5a first comp-log insert with idempotency_key inserts" \
  "insert into public.commander_member_comp_log (venue_id, member_id, amount, idempotency_key) values (1, $member, 5, 'import-key-1')" ok
sqlstate "5b replayed idempotency_key refused (23505)" \
  "insert into public.commander_member_comp_log (venue_id, member_id, amount, idempotency_key) values (1, $member, 5, 'import-key-1')" 23505
sqlstate "5c first NULL idempotency_key allowed" \
  "insert into public.commander_member_comp_log (venue_id, member_id, amount, idempotency_key) values (1, $member, 1, null)" ok
sqlstate "5d second NULL idempotency_key allowed" \
  "insert into public.commander_member_comp_log (venue_id, member_id, amount, idempotency_key) values (1, $member, 1, null)" ok
check "5e three comp-log rows for the member" \
  "select count(*) from public.commander_member_comp_log where member_id = $member" 3

# 6. cascade on member delete
"${psql[@]}" -c "
  insert into public.commander_reward_point_adjustments (venue_id, member_id, points) values (1, $member, 50), (1, $member, -10);
  insert into public.commander_self_exclusions (venue_id, member_id, reason) values (1, $member, 'proof');"
check "6a before delete: 3 comp-log, 2 adjustments, 1 self exclusion" \
  "select (select count(*) from public.commander_member_comp_log where member_id = $member) || ',' ||
          (select count(*) from public.commander_reward_point_adjustments where member_id = $member) || ',' ||
          (select count(*) from public.commander_self_exclusions where member_id = $member)" "3,2,1"
member_id=$("${psql[@]}" -c "select $member")
"${psql[@]}" -c "delete from public.commander_members where id = '$member_id'"
check "6b after delete: comp-log, adjustments and self exclusions cascaded to 0" \
  "select (select count(*) from public.commander_member_comp_log where member_id = '$member_id') || ',' ||
          (select count(*) from public.commander_reward_point_adjustments where member_id = '$member_id') || ',' ||
          (select count(*) from public.commander_self_exclusions where member_id = '$member_id')" "0,0,0"

# 7. opening balance reconciliation
"${psql[@]}" -c "
  insert into public.commander_members (venue_id, member_number, qr_code, comp_balance) values
    (2, 'OPEN-1', 'QR-OPEN-1', 10.00), (2, 'OPEN-2', 'QR-OPEN-2', 25.50), (2, 'OPEN-3', 'QR-OPEN-3', 0.00);
  insert into public.commander_member_comp_log (venue_id, member_id, amount, type, comp_category, balance_after, idempotency_key)
    select venue_id, id, comp_balance, 'award', 'csv_import_opening_balance', comp_balance, 'opening:' || member_number
    from public.commander_members where member_number like 'OPEN-%' and comp_balance <> 0;"
check "7a award rows written only for the two non-zero balances" \
  "select count(*) from public.commander_member_comp_log where comp_category = 'csv_import_opening_balance'" 2
check "7b SUM(comp_balance) equals SUM(opening award amount) (35.50)" \
  "select (select sum(comp_balance) from public.commander_members where member_number like 'OPEN-%') || '=' ||
          (select sum(amount) from public.commander_member_comp_log where comp_category = 'csv_import_opening_balance' and type = 'award')" "35.50=35.50"

if (( failures > 0 )); then
  printf 'Member import PostgreSQL proof FAILED: %d assertion(s).\n' "$failures"
  exit 1
fi
printf '%s\n' 'Passed member import PostgreSQL 17 proofs: status and member_type CHECKs, concurrent member_number and qr_code 23505 with blocking, per-venue numbering, comp-log idempotency with NULL keys, delete cascades, and opening balance reconciliation.'
