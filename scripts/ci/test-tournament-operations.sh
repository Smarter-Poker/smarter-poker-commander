#!/usr/bin/env bash
# Real PostgreSQL sessions exercise both migration inputs and attendance retries.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
scratch="$(cd "$TMPDIR" && pwd -P)"
data="$(mktemp -d "$scratch/pg.XXXXXX")"
"$pg/initdb" -D "$data/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$data/db" -l "$data/server.log" -o "-c listen_addresses='' -k '$data'" -w start >/dev/null
trap '"$pg/pg_ctl" -D "$data/db" -m fast -w stop >/dev/null' EXIT
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$data")
"${psql[@]}" -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS'
"${psql[@]}" -f tests/fixtures/tournament-operations.sql
"${psql[@]}" -f supabase/migrations/20261210234500_commander_clock_screen_assignment.sql
"${psql[@]}" -f supabase/migrations/20261210235510_commander_freeroll_attendance.sql
mark() {
  "${psql[@]}" -c "select public.commander_freeroll_mark_attendance($1,'00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','$2')"
}
[[ "$(mark 8 register)" = not_found ]]
[[ "$(mark 7 check_in)" = registration_required ]]
mark 7 register > "$data/first" &
first=$!
mark 7 register > "$data/second" &
second=$!
wait "$first"
wait "$second"
[[ "$(cat "$data/first")" = ok && "$(cat "$data/second")" = ok ]]
[[ "$(mark 7 check_in)" = ok ]]
stamp="$("${psql[@]}" -c 'select checked_in_at from commander_freeroll_attendance')"
[[ -n "$stamp" && "$(mark 7 check_in)" = ok ]]
[[ "$("${psql[@]}" -c 'select checked_in_at from commander_freeroll_attendance')" = "$stamp" ]]
[[ "$("${psql[@]}" -c 'select count(*) from commander_freeroll_attendance')" = 1 ]]
"${psql[@]}" -c "update commander_freerolls set qualification_type='tournament_points'"
[[ "$(mark 7 register)" = unavailable ]]
"${psql[@]}" -c "update commander_freerolls set qualification_type='custom'; update commander_freeroll_qualifications set is_qualified=false"
[[ "$(mark 7 register)" = unavailable ]]
[[ "$("${psql[@]}" -c "select has_table_privilege('authenticated','commander_freeroll_attendance','select') or has_function_privilege('anon','commander_freeroll_mark_attendance(integer,uuid,uuid,text)','execute')")" = f ]]
"${psql[@]}" -c "insert into commander_tournaments values ('00000000-0000-4000-8000-000000000003'); insert into commander_table_displays(id,clock_tournament_id,reported_tournament_id) select id,id,id from commander_tournaments; delete from commander_tournaments;"
[[ "$("${psql[@]}" -c 'select clock_tournament_id is null and reported_tournament_id is null from commander_table_displays')" = t ]]
echo 'Passed concurrent free roll registration, attendance retries, venue isolation, grants, eligibility, and display assignment references.'
# The fixture starts without the historical version targeted by the audit
# migration's drift check. Install its reviewed function body verbatim.
sed -n '/^CREATE OR REPLACE FUNCTION public.log_audit_event(/,$p' supabase/migrations/20261207_commander_audit_actor_is_never_a_lost_row.sql | "${psql[@]}"
"${psql[@]}" -f tests/fixtures/tournament-correction-history.sql
echo 'Passed transactional seat and ticket history, stale seat revision invalidation, rollback and role checks.'

# A separate database keeps the earlier attendance and entry fixture independent.
"${psql[@]}" -c 'CREATE DATABASE tournament_clock_test'
clock_psql=("${psql[@]}" -d tournament_clock_test)
# The audit function is loaded again because it is database-local.
sed -n '/^CREATE OR REPLACE FUNCTION public.log_audit_event(/,$p' supabase/migrations/20261207_commander_audit_actor_is_never_a_lost_row.sql | "${clock_psql[@]}"
"${clock_psql[@]}" -f tests/fixtures/tournament-clock-correction.sql
echo 'Passed atomic clock history, stale snapshot prevention, rollback and role checks.'

"${psql[@]}" -c 'CREATE DATABASE tournament_day2_test'
"${psql[@]}" -d tournament_day2_test -f tests/fixtures/tournament-day2-stacks.sql
echo 'Passed Day 2 stack receipts, venue isolation, replay prevention and chair preservation.'

day2_psql=("${psql[@]}" -d tournament_day2_test)
"${day2_psql[@]}" -f tests/fixtures/tournament-day2-seating.sql
day2_migration='supabase/migrations/20261211023500_commander_commit_day2_seating.sql'
day2_proof="$(sed -n '1s/^-- @live-proof: //p' "$day2_migration")"
[[ -n "$day2_proof" && "$("${day2_psql[@]}" -c "select $day2_proof")" = t ]]
seat_day2() {
  "${day2_psql[@]}" -c "select public.commander_commit_day2_seating(
  '00000000-0000-4000-8000-00000000000$1',118,'registration','{}','[]',
  jsonb_build_array(public.test_day2_entry($2,7,1)),'[]',null)"
}
# Both sessions plan the same available physical table for different Day 2s.
seat_day2 1 51 > "$data/day2-first" 2>&1 &
first=$!
seat_day2 2 52 > "$data/day2-second" 2>&1 &
second=$!
first_status=0; second_status=0
wait "$first" || first_status=$?
wait "$second" || second_status=$?
if [[ "$first_status" = 0 && "$second_status" != 0 ]]; then
  grep -q TABLE_CHANGED "$data/day2-second"
elif [[ "$first_status" != 0 && "$second_status" = 0 ]]; then
  grep -q TABLE_CHANGED "$data/day2-first"
else
  cat "$data/day2-first" "$data/day2-second"
  exit 1
fi
[[ "$("${day2_psql[@]}" -c 'select count(*)=1 and bool_and(e.tournament_id=t.tournament_id) from public.commander_tournament_entries e join public.commander_tables t using(table_number) where table_number=7')" = t ]]
echo 'Passed atomic Day 2 table claims, entries, stack adjustments, rollback and two-session conflicts.'
