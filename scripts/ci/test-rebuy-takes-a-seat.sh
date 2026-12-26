#!/usr/bin/env bash
# Real PostgreSQL proves a rebuy puts a busted player in another chair, once,
# and that finishing places stay right when the field grows after a bust.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/rebuyseat.XXXXXX")"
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
q() { "${psql[@]}" -c "$1"; }
is() { local got; got="$(q "$1")"; [[ "$got" = "$2" ]] || { echo "FAILED: $3: expected [$2] got [$got]" >&2; exit 1; }; }
refused() { if q "$1" >/dev/null 2>"$data/err"; then echo "FAILED: accepted: $2" >&2; exit 1; fi; grep -q "$2" "$data/err" || { cat "$data/err" >&2; exit 1; }; }

q 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS'
"${psql[@]}" -f tests/fixtures/cash-rows-carry-member.sql
"${psql[@]}" <<'SQL'
ALTER TABLE public.commander_tournaments ADD starting_chips integer DEFAULT 10000;
ALTER TABLE public.commander_tournament_entries ADD table_number integer, ADD seat_number integer, ADD finish_position integer,
  ADD eliminated_at timestamptz, ADD eliminated_by uuid, ADD payout_amount numeric, ADD payout_status text,
  ADD reentry_of uuid, ADD registered_at timestamptz DEFAULT now();
CREATE TABLE public.commander_tables (venue_id integer, tournament_id uuid, table_number integer, max_seats integer, status text DEFAULT 'in_use');
CREATE UNIQUE INDEX uq_commander_entries_live_seat ON public.commander_tournament_entries (tournament_id, table_number, seat_number)
  WHERE status IN ('registered','seated','active') AND table_number IS NOT NULL AND seat_number IS NOT NULL;
CREATE UNIQUE INDEX uq_commander_entries_finish_position ON public.commander_tournament_entries (tournament_id, finish_position) WHERE finish_position IS NOT NULL;
-- The one-argument-shorter seat claim, so the drop is the real one.
CREATE FUNCTION public.commander_claim_open_seat(uuid, uuid, text) RETURNS TABLE(table_number integer, seat_number integer) LANGUAGE sql AS 'SELECT 1, 1';
SQL
"${psql[@]}" -f supabase/migrations/20261218024235_commander_cash_rows_carry_member.sql
"${psql[@]}" -f supabase/migrations/20261224200813_commander_rebuy_paid_in_chips.sql
migration="$(ls supabase/migrations/*_commander_rebuy_takes_a_new_seat.sql)"
"${psql[@]}" -f "$migration"
is "select $(sed -n '1s/^-- @live-proof: //p' "$migration")" t 'live proof'

T=22222222-0000-4000-8000-000000000001
e() { printf '33333333-0000-4000-8000-%012d' "$1"; }
bust() { q "select finish_position from public.commander_claim_finish_position('$1','$T')"; }
rebuy() { q "select (r->>'replayed')||' '||(r->'entry'->>'status')||' '||coalesce(r->'entry'->>'table_number','-')||' '||(r->'entry'->>'current_chips') from public.commander_txn_tournament_rebuy('$1','$T',8000,${4:-5},1,1,50,'P',NULL,'$2','${3:-chips}',true) r"; }
chair=supabase/migrations/20261226210325_commander_rebuy_previous_chair_last.sql
"${psql[@]}" -f "$chair"
is "select $(sed -n '1s/^-- @live-proof: //p' "$chair")" t 'chair proof'
at() { q "select status||' '||coalesce(table_number,0)||'/'||coalesce(seat_number,0) from commander_tournament_entries where id='$1'"; }

# Two tables of three: Ann, Bob on 1; Cy, Walk Up on 2.
q "insert into commander_tables (venue_id,tournament_id,table_number,max_seats) values (1,'$T',1,3),(1,'$T',2,3)"
q "update commander_tournament_entries set table_number=1, seat_number=1, current_chips=900, metadata = metadata || '{\"verified_at\":\"x\",\"verified_by\":\"y\"}' where id='$(e 1)'; update commander_tournament_entries set table_number=1, seat_number=2 where id='$(e 2)'; update commander_tournament_entries set table_number=2, seat_number=1 where id='$(e 3)'; update commander_tournament_entries set table_number=2, seat_number=2 where id='$(e 4)'"

# Ann busts from table 1 and buys back in: table 2, though table 1 is emptier.
[[ "$(bust "$(e 1)")" = 4 ]]
q "update commander_tournament_entries set metadata = metadata || '{\"seat_at_bust\":{\"table\":1,\"seat\":1}}' where id='$(e 1)'"
[[ "$(rebuy "$(e 1)" k1)" = 'false seated 2 8000' ]]
is "select rebuy_count||' '||(finish_position is null)||' '||(eliminated_at is null)||' '||(metadata ? 'verified_at')||' '||(metadata #>> '{rebuy_from,table}') from commander_tournament_entries where id='$(e 1)'" '1 true true false 1' 'Ann is back, unverified'
is "select payment_method||' '||amount from commander_cash_transactions where idempotency_key='k1'" 'chips 50.00' 'one row, as paid'
# The same key again: nothing moves, nothing is charged.
[[ "$(rebuy "$(e 1)" k1)" = 'true seated 2 8000' ]]
is "select count(*) from commander_cash_transactions" 1 'charged once'
# A free rebuy has no cash row: the key on the entry stops the second press.
free() { q "select (public.commander_txn_tournament_rebuy('$(e 1)','$T',8000,9,1,1,0,'P',NULL,'free-1','cash',true))->>'replayed'"; }
[[ "$(free)" = false && "$(free)" = true ]]
is "select rebuy_count from commander_tournament_entries where id='$(e 1)'" 2 'a free rebuy counts once'
q "update commander_tournament_entries set rebuy_count=1, table_number=2, seat_number=3 where id='$(e 1)'"
# Table 2 is full. Bob rebuys before his bust was recorded: same table is the only one open, and he still gets a chair.
[[ "$(rebuy "$(e 2)" k2 cash)" = 'false seated 1 8000' ]]
is "select seat_number from commander_tournament_entries where id='$(e 2)'" 1 'another chair on same table'
q "update commander_tables set max_seats=1 where table_number=1"
q "update commander_tournament_entries set metadata=jsonb_set(metadata,'{rebuy_from,seat}','1'),seat_number=null where id='$(e 2)'"
is "select seat_number from public.commander_claim_open_seat('$(e 2)','$T',null,1)" 1 'last available chair'
q "update commander_tables set max_seats=2 where table_number=1"
is "select seat_number from public.commander_claim_open_seat('$(e 2)','$T',null,1)" 2 'avoid previous lowest chair'
q "update commander_tables set max_seats=3 where table_number=1; update commander_tournament_entries set seat_number=1 where id='$(e 2)'"
# Refusals charge nothing: the cap, a paid prize, a card.
refused "select public.commander_txn_tournament_rebuy('$(e 1)','$T',8000,1,1,1,50,'P',NULL,'k3','cash',true)" 'maximum of 1 rebuys'
q "update commander_tournament_entries set payout_amount=10 where id='$(e 4)'"
refused "select public.commander_txn_tournament_rebuy('$(e 4)','$T',8000,5,1,1,50,'P',NULL,'k4','cash',true)" 'prize recorded'
q "update commander_tournament_entries set payout_amount=null where id='$(e 4)'"
refused "select public.commander_txn_tournament_rebuy('$(e 4)','$T',8000,5,1,1,50,'P',NULL,'k5','card',true)" 'cash or chips'
is "select count(*) from commander_cash_transactions" 2 'refusals charge nothing'
# Without p_reseat it only adds chips, as before.
q "select public.commander_txn_tournament_rebuy('$(e 4)','$T',500,5,1,1,50,'P',NULL,'k6')" >/dev/null
[[ "$(at "$(e 4)")" = 'active 2/2' ]]

# One chair, two busted players at two windows: one sits, one is the next alternate, both paid once.
q "update commander_tables set max_seats=2 where table_number=1; insert into commander_tournament_entries (id,tournament_id,player_name,status,table_number,seat_number) values ('$(e 5)','$T','Eve','active',1,2)" 2>/dev/null || true
is "select count(*) from commander_tournament_entries where status in ('registered','seated','active')" 5 'five in'
bust "$(e 1)" >/dev/null; bust "$(e 2)" >/dev/null
q "update commander_tables set max_seats=2 where table_number=2; update commander_tables set max_seats=2 where table_number=1"
rebuy "$(e 1)" c1 > "$data/a" & rebuy "$(e 2)" c2 > "$data/b" & wait
is "select string_agg(status, ',' order by status) from commander_tournament_entries where id in ('$(e 1)','$(e 2)')" 'alternate,seated' 'one chair, one player'
is "select count(*) from commander_cash_transactions where idempotency_key in ('c1','c2')" 2 'both paid'

# Finishing places. Six buy in; F busts 6th, G 5th; F rebuys; everybody plays down.
q "delete from commander_tournament_entries; update commander_tables set max_seats=9"
for n in 11 12 13 14 15 16; do q "insert into commander_tournament_entries (id,tournament_id,player_name,status) values ('$(e $n)','$T','P$n','active')"; done
[[ "$(bust "$(e 11)")" = 6 && "$(bust "$(e 12)")" = 5 ]]
rebuy "$(e 11)" f1 >/dev/null
# A late buy-in after two busts grows the field too.
q "insert into commander_tournament_entries (id,tournament_id,player_name,status) values ('$(e 17)','$T','P17','active')"
got=''; for n in 13 11 17 14 15; do got="$got $(bust "$(e $n)")"; done
[[ "$got" = ' 6 5 4 3 2' ]] || { echo "FAILED: places $got" >&2; exit 1; }
is "select finish_position from commander_tournament_entries where id='$(e 12)'" 7 'the player out before the field grew is last'
is "select count(*) from commander_tournament_entries where finish_position=1" 0 'first place is still to be won'
# A recorded prize is never moved.
q "update commander_tournament_entries set payout_amount=100 where finish_position=2; insert into commander_tournament_entries (id,tournament_id,player_name,status) values ('$(e 18)','$T','P18','active')"
bust "$(e 18)" >/dev/null
is "select finish_position from commander_tournament_entries where id='$(e 15)'" 2 'a paid place stays'

for f in "commander_claim_open_seat(uuid,uuid,text,integer)" "commander_claim_finish_position(uuid,uuid,uuid)" "commander_txn_tournament_rebuy(uuid,uuid,integer,integer,integer,integer,numeric,text,uuid,text,text,boolean)"; do
  is "select has_function_privilege('service_role','public.$f','EXECUTE')::text||has_function_privilege('anon','public.$f','EXECUTE')||has_function_privilege('authenticated','public.$f','EXECUTE')" 'truefalsefalse' "grants on $f"
done
echo 'Passed rebuys: another table first, one chair, replay, refusals, alternates, dealer check cleared, finishing places and grants.'

# The released tournament table leaves its dealer string in the same transaction.
"${psql[@]}" <<'SQL'
ALTER TABLE commander_tables ADD id uuid DEFAULT gen_random_uuid(), ADD mode text DEFAULT 'tournament', ADD current_game_id uuid;
CREATE TABLE commander_dealer_rotations (venue_id integer, table_id uuid, started_at timestamptz DEFAULT now() - interval '5 min', ended_at timestamptz, duration_minutes integer, game_id uuid);
INSERT INTO commander_dealer_rotations(venue_id,table_id) SELECT venue_id,id FROM commander_tables;
INSERT INTO commander_dealer_rotations(venue_id,table_id,game_id) SELECT venue_id,id,gen_random_uuid() FROM commander_tables WHERE table_number=1;
SQL
release=supabase/migrations/20261226214422_commander_release_tournament_down.sql
"${psql[@]}" -f "$release"
is "select $(sed -n '1s/^-- @live-proof: //p' "$release")" t 'release trigger enabled'
q "update commander_tables set tournament_id=null,mode='inactive' where table_number=1"
is "select count(*) from commander_dealer_rotations where ended_at is not null and duration_minutes=5 and game_id is null" 1 'released table leaves the rotation'
is "select count(*) from commander_dealer_rotations where ended_at is null" 2 'cash and other table untouched'
