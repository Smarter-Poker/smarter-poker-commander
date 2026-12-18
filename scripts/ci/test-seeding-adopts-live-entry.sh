#!/usr/bin/env bash
# Real PostgreSQL proves seeding adopts a qualifier's own live entry, never
# seats one person twice, and that the one-live-entry rule now covers seeded
# entries (pending: docs/database/pending/commander_seeding_adopts_live_entry.sql).
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/seedadopt.XXXXXX")"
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
"${psql[@]}" -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS'
"${psql[@]}" -f tests/fixtures/seeding-adopts-live-entry.sql
migration='docs/database/pending/commander_seeding_adopts_live_entry.sql'
"${psql[@]}" -f "$migration"
proof="$(sed -n '1s/^-- @live-proof: //p' "$migration")"
[[ "$("${psql[@]}" -c "select $proof")" = t ]]

F=f0000000-0000-4000-8000-000000000001
T=70000000-0000-4000-8000-000000000001
q() { "${psql[@]}" -c "$1"; }
count() { q "select count(*) from commander_tournament_entries where player_id='10000000-0000-4000-8000-00000000000$1'"; }

# P1 registered and waiting: seed_entry adopts it, earned stack, drawn seat, seated.
[[ "$(q "select public.commander_freeroll_seed_entry(1,'$F','90000000-0000-4000-8000-000000000001','$T',15000)")" = ok ]]
[[ "$(count 1)" = 1 ]]
[[ "$(q "select current_chips||':'||status||':'||table_number||':'||seat_number||':'||(metadata->>'qualification_id') from commander_tournament_entries where id='e0000000-0000-4000-8000-000000000001'")" = "25000:seated:2:3:90000000-0000-4000-8000-000000000001" ]]
[[ "$(q "select seeded_entry_id from commander_freeroll_qualifications where id='90000000-0000-4000-8000-000000000001'")" = e0000000-0000-4000-8000-000000000001 ]]

# P2 already playing at 4/7: batch adopts the markers only; stack and seat unchanged. P3 is inserted.
r="$(q "select public.commander_freeroll_seed_batch(1,'$F','$T',array['90000000-0000-4000-8000-000000000002','90000000-0000-4000-8000-000000000003']::uuid[],15000)")"
[[ "$(q "select ('$r'::jsonb->>'seeded_count')")" = 2 ]]
[[ "$(count 2)" = 1 && "$(count 3)" = 1 ]]
[[ "$(q "select current_chips||':'||status||':'||table_number||':'||seat_number||':'||(metadata->>'adopted_from_status') from commander_tournament_entries where id='e0000000-0000-4000-8000-000000000002'")" = "23456:active:4:7:active" ]]

# Podium auto-seat for a player already in play answers already_seated and moves nobody.
q "insert into commander_freeroll_qualifications (id,freeroll_id,player_id,player_name,starting_chips) values ('90000000-0000-4000-8000-000000000004','$F','10000000-0000-4000-8000-000000000004','P4',20000)"
q "insert into commander_tournament_entries (id,tournament_id,player_id,player_name,current_chips,status,table_number,seat_number) values ('e0000000-0000-4000-8000-000000000004','$T','10000000-0000-4000-8000-000000000004','P4',9000,'seated',3,5)"
r="$(q "select public.commander_freeroll_podium_autoseat(1,'$F','90000000-0000-4000-8000-000000000004','$T',15000,9)")"
[[ "$(q "select ('$r'::jsonb->>'status')||':'||('$r'::jsonb->>'entry_id')")" = "already_seated:e0000000-0000-4000-8000-000000000004" ]]
[[ "$(count 4)" = 1 && "$(q "select table_number||':'||seat_number||':'||current_chips from commander_tournament_entries where id='e0000000-0000-4000-8000-000000000004'")" = "3:5:9000" ]]

# The helper: member identity for an entry with no player, nothing for no identity.
q "insert into commander_tournament_entries (id,tournament_id,player_name,current_chips,status,metadata) values ('e0000000-0000-4000-8000-000000000005','$T','Mia',1000,'registered','{\"member_id\":\"aaaaaaaa-0000-4000-8000-000000000001\"}')"
[[ "$(q "select (public.commander_adopt_live_entry('$T',NULL,'aaaaaaaa-0000-4000-8000-000000000001','{\"league_qualifier_of\":\"x\"}'::jsonb,30000,1,9)->>'entry_id')")" = e0000000-0000-4000-8000-000000000005 ]]
[[ "$(q "select current_chips||':'||status from commander_tournament_entries where id='e0000000-0000-4000-8000-000000000005'")" = "30000:seated" ]]
[[ "$(q "select coalesce(public.commander_adopt_live_entry('$T',NULL,NULL,'{}'::jsonb)::text,'none')")" = none ]]

# The rule now covers seeded entries: a blind second seeded insert is refused.
if q "insert into commander_tournament_entries (tournament_id,player_id,status,metadata) values ('$T','10000000-0000-4000-8000-000000000003','seated','{\"qualification_id\":\"z\"}')" 2>/dev/null; then
  echo 'a second live seeded entry was accepted'; exit 1
fi

# Grants: server-only.
[[ "$(q "select has_function_privilege('authenticated','public.commander_adopt_live_entry(uuid,uuid,text,jsonb,integer,integer,integer)','execute') or has_function_privilege('anon','public.commander_freeroll_seed_batch(integer,uuid,uuid,uuid[],integer)','execute')")" = f ]]
echo 'Passed seeding adoption: waiting entry seated with earned stack, in-play entry untouched, podium no move, member identity, rule covers seeded entries, grants.'
