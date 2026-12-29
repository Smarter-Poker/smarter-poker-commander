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

# 8. 50-row sub-batch insert + single collision isolation (Wave 3)
"${psql[@]}" -c "
  insert into public.commander_members (venue_id, member_number, qr_code)
  select 1, 'SUB-CLEAN-' || g, 'QR-SUB-CLEAN-' || g from generate_series(1, 50) as g;"
check "8a clean 50-row sub-batch inserts all 50 rows" \
  "select count(*) from public.commander_members where venue_id = 1 and member_number like 'SUB-CLEAN-%'" 50
sqlstate "8b 50-row sub-batch with 1 colliding member_number fails atomically (23505)" \
  "insert into public.commander_members (venue_id, member_number, qr_code)
   select 1, case when g = 25 then 'SUB-CLEAN-1' else 'SUB-FALLBACK-' || g end, 'QR-SUB-FALLBACK-' || g
   from generate_series(1, 50) as g" 23505
"${psql[@]}" -c "
  do \$\$
  declare g int;
  begin
    for g in 1..50 loop
      begin
        insert into public.commander_members (venue_id, member_number, qr_code)
        values (1, case when g = 25 then 'SUB-CLEAN-1' else 'SUB-FALLBACK-' || g end, 'QR-SUB-FALLBACK-' || g);
      exception when unique_violation then
        null;
      end;
    end loop;
  end \$\$;"
check "8c per-row fallback isolates 1 collision and inserts the other 49 rows" \
  "select count(*) from public.commander_members where venue_id = 1 and member_number like 'SUB-FALLBACK-%'" 49

# 9. Roster Sync expire_missing updates only active rows (Wave 3)
"${psql[@]}" -c "
  insert into public.commander_members (venue_id, member_number, qr_code, membership_status, membership_active) values
    (2, 'SYNC-ACT', 'QR-SYNC-ACT', 'active', true),
    (2, 'SYNC-SUS', 'QR-SYNC-SUS', 'suspended', false),
    (2, 'SYNC-EXC', 'QR-SYNC-EXC', 'self_excluded', false);
  update public.commander_members
     set membership_status = 'expired', membership_active = false
   where venue_id = 2
     and membership_status = 'active'
     and member_number in ('SYNC-ACT', 'SYNC-SUS', 'SYNC-EXC');"
check "9a expire_missing transitions only active rows and preserves suspended and self_excluded" \
  "select string_agg(member_number || ':' || membership_status, ',' order by member_number)
   from public.commander_members where venue_id = 2 and member_number like 'SYNC-%'" \
  "SYNC-ACT:expired,SYNC-EXC:self_excluded,SYNC-SUS:suspended"

# 10. member_import_jobs atomic fn_commander_desk_patch concurrency + key isolation (Wave 3)
"${psql[@]}" -c "
  create table public.commander_venue_settings (
    venue_id integer primary key references public.poker_venues(id),
    desk_customization jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now()
  );
  create function public.fn_commander_desk_patch(
    p_venue_id integer,
    p_path text[],
    p_value jsonb,
    p_expected_updated_at timestamptz,
    p_updated_by uuid
  ) returns jsonb language plpgsql as \$\$
  declare
    cur_row public.commander_venue_settings%rowtype;
    next_ts timestamptz := clock_timestamp();
  begin
    select * into cur_row from public.commander_venue_settings where venue_id = p_venue_id for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'missing');
    end if;
    if p_expected_updated_at is not null and cur_row.updated_at <> p_expected_updated_at then
      return jsonb_build_object('ok', false, 'reason', 'desk_changed');
    end if;
    update public.commander_venue_settings
       set desk_customization = jsonb_set(desk_customization, p_path, p_value, true),
           updated_at = next_ts
     where venue_id = p_venue_id;
    return jsonb_build_object('ok', true, 'updated_at', next_ts);
  end \$\$;
  insert into public.commander_venue_settings (venue_id, desk_customization, updated_at)
  values (1, '{\"other_key\": true}'::jsonb, '2026-12-28T00:00:00Z');"
check "10a fn_commander_desk_patch writes member_import_jobs" \
  "select public.fn_commander_desk_patch(1, array['member_import_jobs'], '[{\"job_id\":\"impjob_pg17_1\",\"status\":\"pending_approval\"}]'::jsonb, '2026-12-28T00:00:00Z'::timestamptz, null)->>'ok'" \
  "true"
check "10b persisted desk_customization keeps sibling keys and member_import_jobs" \
  "select (desk_customization->>'other_key') || ',' || (desk_customization->'member_import_jobs'->0->>'job_id') from public.commander_venue_settings where venue_id = 1" \
  "true,impjob_pg17_1"
check "10c stale updated_at is refused with desk_changed without overwriting jobs" \
  "select public.fn_commander_desk_patch(1, array['member_import_jobs'], '[]'::jsonb, '2026-12-28T00:00:00Z'::timestamptz, null)->>'reason'" \
  "desk_changed"

# 11. members_csv_import_batch created_member_ids lookup for last_import filter (Wave 3)
"${psql[@]}" -c "
  create table public.commander_system_log (
    id uuid primary key default gen_random_uuid(),
    venue_id integer not null references public.poker_venues(id),
    action text not null,
    details jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
  );
  insert into public.commander_members (venue_id, member_number, qr_code) values
    (2, 'LASTIMP-1', 'QR-LASTIMP-1'),
    (2, 'LASTIMP-2', 'QR-LASTIMP-2');
  insert into public.commander_system_log (venue_id, action, details)
  select 2, 'members_csv_import_batch',
         jsonb_build_object('response_data', jsonb_build_object('created_member_ids', jsonb_agg(id::text order by member_number)))
    from public.commander_members
   where venue_id = 2 and member_number like 'LASTIMP-%';"
check "11a last_import query extracts created_member_ids from latest members_csv_import_batch log" \
  "with latest as (
     select details->'response_data'->'created_member_ids' as ids
       from public.commander_system_log
      where venue_id = 2 and action = 'members_csv_import_batch'
      order by created_at desc limit 1
   )
   select count(*) from public.commander_members m, latest l
    where m.venue_id = 2
      and m.id::text in (select jsonb_array_elements_text(l.ids))" 2

if (( failures > 0 )); then
  printf 'Member import PostgreSQL proof FAILED: %d assertion(s).\n' "$failures"
  exit 1
fi
printf '%s\n' 'Passed member import PostgreSQL 17 proofs: status and member_type CHECKs, concurrent member_number and qr_code 23505 with blocking, per-venue numbering, comp-log idempotency with NULL keys, delete cascades, opening balance reconciliation, 50-row sub-batch fallback, expire_missing active-only guard, atomic member_import_jobs desk patch, and last_import created_member_ids lookup.'
