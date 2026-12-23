#!/usr/bin/env bash
# Real PostgreSQL proves a Commander checkout completes, pays no second comp,
# counts one visit once, and that a visit closes itself with the last seat
# (supabase/migrations/20261223143000_commander_checkout_completes_and_visits_close.sql).
# The first case runs BEFORE the migration and shows the fault it repairs.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/visits.XXXXXX")"
"$pg/initdb" -D "$data/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
"$pg/pg_ctl" -D "$data/db" -l "$data/server.log" -o "-c listen_addresses='' -k '$data'" -w start >/dev/null
trap '"$pg/pg_ctl" -D "$data/db" -m fast -w stop >/dev/null; rm -rf -- "$data"' EXIT
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres -h "$data")
q() { "${psql[@]}" -c "$1"; }
is() { # name  sql  expected
  local got; got="$(q "$2")"
  [[ "$got" = "$3" ]] || { echo "FAILED: $1: got '$got', expected '$3'" >&2; exit 1; }
}
q 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS'
"${psql[@]}" -f tests/fixtures/commander-visits.sql
M() { echo "aaaaaaaa-0000-4000-8000-00000000000$1"; }
P() { echo "10000000-0000-4000-8000-00000000000$1"; }
visit() { q "insert into commander_player_sessions(venue_id,player_id,check_in_at,games_played,total_buyin) values (1,'$(P "$1")',now()-interval '3 hours',${2:-1},200)"; }
clock() { q "insert into commander_table_sessions(venue_id,member_id,table_number,seat_number,status,started_at) values (1,'$(M "$1")',$2,$1,'active',now()-interval '3 hours');
  insert into commander_table_seats(venue_id,table_number,seat_number,status,member_id) values (1,$2,$1,'occupied','$(M "$1")')"; }
stop_clock() { q "update commander_table_sessions set status='ended', ended_at=now()-interval '1 hour' where member_id='$(M "$1")' and status='active'"; }
empty_seat() { q "update commander_table_seats set status='empty', member_id=null where member_id='$(M "$1")'"; }
state() { echo "select status||':'||coalesce(total_time_minutes::text,'-')||':'||coalesce(metadata->>'close_reason','-') from commander_player_sessions where player_id='$(P "$1")' order by check_in_at desc, created_at desc limit 1"; }

# The fault: a checkout is rolled back because the calculation it calls is gone.
visit 1
if q "update commander_player_sessions set status='completed', check_out_at=now() where player_id='$(P 1)'" 2>"$data/before.log"; then
  echo 'FAILED: the checkout worked before the repair, so this proves nothing' >&2; exit 1
fi
grep -q 'function calculate_session_comps(uuid) does not exist' "$data/before.log"
is 'the refused checkout changed nothing' "$(state 1)" 'active:-:-'

migration='supabase/migrations/20261223143000_commander_checkout_completes_and_visits_close.sql'
"${psql[@]}" -f "$migration" && "${psql[@]}" -f "$migration" 2>/dev/null
is 'live proof' "select $(sed -n '1s/^-- @live-proof: //p' "$migration")" t

# A staff checkout completes, records the time and pays no comps of its own.
q "update commander_player_sessions set status='completed', check_out_at=now() where player_id='$(P 1)'"
is 'checkout' "$(state 1)" 'completed:180:-'
is 'no comp ledger moved' 'select (select count(*) from commander_comp_balances)+(select count(*) from commander_member_comp_log)' 0
stats="select total_visits||':'||total_hours||':'||total_buyin||':'||longest_session_hours from commander_player_stats where player_id='$(P 1)'"
is 'visit counted once' "$stats" '1:3.00:200:3.00'
q "update commander_player_sessions set notes='late note' where player_id='$(P 1)'"
is 'a note counts nothing' "$stats" '1:3.00:200:3.00'
q "update commander_player_sessions set total_buyin=500 where player_id='$(P 1)'"
is 'a correction moves the difference' "$stats" '1:3.00:500:3.00'

# Abandoned stays abandoned and is not a visit.
visit 1
q "update commander_player_sessions set status='abandoned', check_out_at=now() where player_id='$(P 1)' and check_out_at is null"
is 'abandoned' "$(state 1)" 'abandoned:180:-'
is 'abandoned is not counted' "$stats" '1:3.00:500:3.00'

# The visit closes with the last seat, in either order, at the time the clock stopped.
visit 2; clock 2 1; stop_clock 2
is 'still in the seat' "$(state 2)" 'active:-:-'
empty_seat 2
is 'seat emptied second' "$(state 2)" 'completed:120:left_last_seat'
visit 3; clock 3 1; empty_seat 3
is 'clock still running' "$(state 3)" 'active:-:-'
stop_clock 3
is 'clock stopped second' "$(state 3)" 'completed:120:left_last_seat'
# The next visit is a new row; one player cannot hold two open visits.
visit 3
if visit 3 2>/dev/null; then echo 'FAILED: a second open visit was accepted' >&2; exit 1; fi

# A table move in one transaction is not a departure.
visit 4; clock 4 1
q "begin; update commander_table_sessions set status='ended', ended_at=now() where member_id='$(M 4)' and status='active';
  update commander_table_seats set status='empty', member_id=null where member_id='$(M 4)';
  insert into commander_table_sessions(venue_id,member_id,table_number,seat_number,status,started_at) values (1,'$(M 4)',2,4,'active',now()); commit"
is 'moved, not gone' "$(state 4)" 'active:-:-'

# Still waiting for another game, or seated in a live tournament: still here.
visit 5; clock 5 1; q "insert into commander_waitlist(venue_id,player_id,status) values (1,'$(P 5)','waiting')"
stop_clock 5; empty_seat 5
is 'on the waitlist' "$(state 5)" 'active:-:-'
visit 6; clock 6 1
q "insert into commander_tournaments(id,venue_id,status) values ('70000000-0000-4000-8000-000000000001',1,'running'); insert into commander_tournament_entries values ('70000000-0000-4000-8000-000000000001','$(P 6)','seated')"
stop_clock 6; empty_seat 6
is 'in a tournament' "$(state 6)" 'active:-:-'

# Close Day closes what is left: the waiting player at their last stop, and a
# player who never sat down with no time. The one still playing stays.
visit 7 0
q "update commander_waitlist set status='removed'; update commander_tournaments set status='completed'"
is 'close day count' 'select commander_close_finished_visits(1)' 4
is 'waited after playing' "$(state 5)" 'completed:120:close_day'
is 'never sat down' "$(state 7)" 'completed:0:close_day'
is 'still playing' "$(state 4)" 'active:-:-'

# A visit left open on an earlier day does not swallow today's: today's new seat
# does not hold it open, it ends at that day's last stop and invents no hours.
old() { q "insert into commander_player_sessions(venue_id,player_id,check_in_at,games_played) values (1,'$(P "$1")',now()-interval '30 hours',1)"; }
left_over() { q "select commander_close_finished_visit(1,'$(P "$1")','next_visit',now()-interval '12 hours') is not null"; }
old 8; q "insert into commander_table_sessions(venue_id,member_id,table_number,seat_number,status,started_at,ended_at) values (1,'$(M 8)',1,8,'ended',now()-interval '30 hours',now()-interval '25 hours')"
q "insert into commander_table_sessions(venue_id,member_id,table_number,seat_number,status,started_at) values (1,'$(M 8)',1,8,'active',now())"
is 'left over closes' "$(echo "select '$(left_over 8)'")" t
is 'left over time' "$(state 8)" 'completed:300:next_visit'
old 9
is 'left over with no clock' "$(echo "select '$(left_over 9)'")" t
is 'no invented hours' "$(state 9)" 'completed:0:next_visit'
old 9; q "insert into commander_table_sessions(venue_id,member_id,table_number,seat_number,status,started_at) values (1,'$(M 9)',3,9,'active',now()-interval '30 hours')"
is 'an overnight session is the same visit' "$(echo "select '$(left_over 9)'")" f
is 'overnight stays open' "$(state 9)" 'active:-:-'

# Closing a visit can fail without undoing the seat stop, which is the money step.
q "alter table commander_player_stats add constraint broken check (total_visits < 0) not valid"
q "update commander_table_sessions set status='ended', ended_at=now() where member_id='$(M 4)' and status='active'" 2>"$data/warn.log"
is 'the seat stop stands' "select count(*) from commander_table_sessions where member_id='$(M 4)' and status='active'" 0
is 'the visit waits for Close Day' "$(state 4)" 'active:-:-'
grep -q 'visit left open for member' "$data/warn.log"

is 'server only' "select has_function_privilege('anon','public.commander_close_finished_visits(integer,timestamptz)','execute') or has_function_privilege('authenticated','public.commander_close_finished_visit(integer,uuid,text,timestamptz)','execute')" f
echo 'Passed Commander visits: checkout refused before and completed after, no second comp, one count per visit, abandoned kept, last seat closes, moves and waits do not, Close Day sweep, failure never undoes a seat stop, grants.'
