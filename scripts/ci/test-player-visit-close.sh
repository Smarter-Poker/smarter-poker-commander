#!/usr/bin/env bash
# Real PostgreSQL proves a linked player's visit can be closed, and is counted once.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/visitclose.XXXXXX")"
"$pg/initdb" -D "$data/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
connection=(-h "$data")
server_options="-c listen_addresses='' -k '$data'"
if [[ -n "${PG_TEST_TCP_PORT:-}" ]]; then
  connection=(-h 127.0.0.1 -p "$PG_TEST_TCP_PORT")
  server_options="-c listen_addresses='127.0.0.1' -k '' -p '$PG_TEST_TCP_PORT'"
fi
"$pg/pg_ctl" -D "$data/db" -l "$data/server.log" -o "$server_options" -w start >/dev/null
trap '"$pg/pg_ctl" -D "$data/db" -m fast -w stop >/dev/null' EXIT
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres "${connection[@]}")
"${psql[@]}" -f tests/fixtures/player-visit-can-close.sql
close="update public.commander_player_sessions set status='completed', check_out_at=now(), total_time_minutes=180 where check_out_at is null"
# Before: the missing comps function refuses every close.
if "${psql[@]}" -c "$close" 2>"$data/before.log"; then echo 'Expected the old trigger to refuse the close' >&2; exit 1; fi
grep -q calculate_session_comps "$data/before.log"
migration='supabase/migrations/20261224033943_commander_player_visit_can_close.sql'
"${psql[@]}" -f "$migration"
proof="$(sed -n '1s/^-- @live-proof: //p' "$migration")"
[[ "$("${psql[@]}" -c "select $proof")" = t ]]
"${psql[@]}" -c "$close"
stats="select total_visits || '/' || total_hours from public.commander_player_stats"
[[ "$("${psql[@]}" -c "$stats")" = '1/3.00' ]]
# A later note on the finished visit does not count it again.
"${psql[@]}" -c "update public.commander_player_sessions set notes='left early'"
[[ "$("${psql[@]}" -c "$stats")" = '1/3.00' ]]
# A visit left open for days (273 hours) must not block the visits after it.
next_visit="insert into public.commander_player_sessions (venue_id, player_id, status, check_in_at) select venue_id, player_id, 'active', now() from public.commander_player_sessions limit 1"
long_close="update public.commander_player_sessions set status='completed', check_out_at=now(), check_in_at=now()-interval '273 hours', total_time_minutes=16380 where check_out_at is null"
"${psql[@]}" -c "$next_visit"
if "${psql[@]}" -c "$long_close" 2>"$data/long.log"; then echo 'Expected the narrow columns to refuse a 273 hour visit' >&2; exit 1; fi
grep -q 'numeric field overflow' "$data/long.log"
migration='supabase/migrations/20261224054006_commander_long_visit_can_close.sql'
"${psql[@]}" -f "$migration"
proof="$(sed -n '1s/^-- @live-proof: //p' "$migration")"
[[ "$("${psql[@]}" -c "select $proof")" = t ]]
"${psql[@]}" -c "$long_close"
"${psql[@]}" -c "$next_visit"
"${psql[@]}" -c "$close"
[[ "$("${psql[@]}" -c "select total_visits || '/' || total_hours || '/' || longest_session_hours from public.commander_player_stats")" = '3/276.00/273.00' ]]
echo 'player visit close: ok'
