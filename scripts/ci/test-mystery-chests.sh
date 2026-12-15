#!/usr/bin/env bash
# Real concurrent tournament director and dealer selections, in a disposable cluster.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/chests.XXXXXX")"
"$pg/initdb" -D "$data/db" -U postgres -A trust --no-sync --no-locale --encoding=UTF8 >/dev/null
connection=(-h "$data")
server_options="-c listen_addresses='' -k '$data'"
# Filesystem-backed development environments may not implement Unix sockets.
# A task-owned loopback port keeps the same real PostgreSQL qualification.
if [[ -n "${PG_TEST_TCP_PORT:-}" ]]; then
  connection=(-h 127.0.0.1 -p "$PG_TEST_TCP_PORT")
  server_options="-c listen_addresses='127.0.0.1' -k '' -p '$PG_TEST_TCP_PORT'"
fi
"$pg/pg_ctl" -D "$data/db" -l "$data/server.log" -o "$server_options" -w start >/dev/null
trap '"$pg/pg_ctl" -D "$data/db" -m fast -w stop >/dev/null' EXIT
psql=("$pg/psql" -XAtq -v ON_ERROR_STOP=1 -U postgres "${connection[@]}")
"${psql[@]}" -f tests/fixtures/mystery-chests.sql
"${psql[@]}" -f supabase/migrations/20261207205000_commander_claim_finish_position_skips_reentered.sql
"${psql[@]}" -f supabase/migrations/20261215162800_commander_mystery_chests.sql
"${psql[@]}" -f supabase/migrations/20261215164300_commander_mystery_chest_access.sql
"${psql[@]}" <<'SQL'
DO $$ BEGIN
  IF has_function_privilege('anon','public.commander_mystery_chests(uuid,text,uuid,integer,integer,text)','execute')
     OR has_table_privilege('service_role','public.commander_mystery_chest_draws','delete,truncate,references,trigger')
     OR has_table_privilege('authenticated','public.commander_mystery_chest_draws','select') THEN RAISE EXCEPTION 'Public prize access'; END IF;
END $$;
SET ROLE service_role;
DO $$
DECLARE d uuid; r jsonb;
BEGIN
  PERFORM commander_claim_mystery_finish(ticket(6),ticket(0),null,9,6,null);
  IF EXISTS(SELECT 1 FROM commander_mystery_chest_draws) THEN RAISE EXCEPTION 'Bubble ticket'; END IF;
  BEGIN
    PERFORM commander_claim_mystery_finish(ticket(5),ticket(0),ticket(1),4,5,2);
    RAISE EXCEPTION 'Wrong seat';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'MYSTERY_WINNER_INVALID' THEN RAISE; END IF; END;
  PERFORM commander_claim_mystery_finish(ticket(5),ticket(0),ticket(1),4,5,1);
  PERFORM commander_claim_mystery_finish(ticket(5),ticket(0),ticket(1),4,5,1);
  PERFORM commander_claim_mystery_finish(ticket(4),ticket(0),ticket(2),4,4,2);
  IF (SELECT count(*) FROM commander_mystery_chest_draws)<>2 THEN RAISE EXCEPTION 'Replay created a prize'; END IF;
  UPDATE commander_tournament_entries SET status='active',table_number=4,seat_number=4,finish_position=null WHERE id=ticket(4);
  IF (SELECT count(*) FROM commander_mystery_chest_draws)<>1 THEN RAISE EXCEPTION 'Restore kept a prize'; END IF;
  PERFORM commander_claim_mystery_finish(ticket(4),ticket(0),ticket(2),4,4,2);
  PERFORM commander_claim_mystery_finish(ticket(3),ticket(0),ticket(1),4,3,1);
  BEGIN
    PERFORM commander_claim_mystery_finish(ticket(2),ticket(0),ticket(1),4,2,1);
    RAISE EXCEPTION 'Overspent pool';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'MYSTERY_POOL_EMPTY' THEN RAISE; END IF; END;
  r:=commander_mystery_chests(ticket(0),'status');
  d:=(r#>>'{draw,id}')::uuid;
  IF r#>>'{draw,prizes}' IS NOT NULL OR r#>>'{draw,selected}' IS NOT NULL OR
      r#>>'{draw,playerName}' IS DISTINCT FROM 'Test 1' OR (r->>'pending')::int<>3 THEN RAISE EXCEPTION 'Wrong queue: %',r; END IF;
  IF commander_mystery_chests(ticket(0),'pick',d,2,9,'bad')->>'error' IS DISTINCT FROM 'WRONG_TABLE' THEN RAISE EXCEPTION 'Wrong table'; END IF;
  BEGIN
    INSERT INTO commander_cash_transactions VALUES(ticket(0),'cash_out','tournament-payout:'||ticket(1)||':1',null);
    RAISE EXCEPTION 'Payout before selection';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'MYSTERY_DRAW_PENDING' THEN RAISE; END IF; END;
  BEGIN
    UPDATE commander_tournaments SET settings='{}';
    RAISE EXCEPTION 'Pool replaced during draw';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'MYSTERY_DRAW_PENDING' THEN RAISE; END IF; END;
  PERFORM commander_mystery_chests(ticket(0),'pause',d);
  IF commander_mystery_chests(ticket(0),'pick',d,2,4,'dealer')->>'error' IS DISTINCT FROM 'PAUSED' THEN RAISE EXCEPTION 'Pause failed'; END IF;
  PERFORM commander_mystery_chests(ticket(0),'resume',d);
END $$;
SQL
id="$("${psql[@]}" -c "SELECT commander_mystery_chests(ticket(0),'status')#>>'{draw,id}'")"
for n in 0 1 2; do
  table=4; if [[ $n == 0 ]]; then table=null; fi
  "${psql[@]}" -c "SET ROLE service_role; SELECT commander_mystery_chests(ticket(0),'pick','$id',$n,$table,'test$n')" >"$data/pick$n" &
  jobs_for_draw+=("$!")
done
for pid in "${jobs_for_draw[@]}"; do wait "$pid"; done
[[ "$(grep -l ALREADY_REVEALED "$data"/pick* | wc -l)" == 2 ]]
"${psql[@]}" <<'SQL'
SET ROLE service_role;
DO $$
DECLARE d commander_mystery_chest_draws%ROWTYPE; r jsonb; i int;
BEGIN
  SELECT * INTO STRICT d FROM commander_mystery_chest_draws WHERE selected IS NOT NULL;
  IF NOT d.prizes @> ARRAY[5000,1000,250]::numeric[] THEN RAISE EXCEPTION 'Sample used depleted or duplicate prizes'; END IF;
  PERFORM commander_mystery_chests(ticket(0),'pick',d.id,d.selected,4,'retry');
  IF (SELECT bounty_winnings FROM commander_tournament_entries WHERE id=ticket(1)) IS DISTINCT FROM d.prizes[d.selected+1]
    OR (SELECT bounties_collected FROM commander_tournament_entries WHERE id=ticket(1))<>1 THEN RAISE EXCEPTION 'Duplicate or missing credit'; END IF;
  BEGIN
    UPDATE commander_tournament_entries SET status='active' WHERE id=ticket(5);
    RAISE EXCEPTION 'Paid bust restored';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM <> 'MYSTERY_PRIZE_SETTLED' THEN RAISE; END IF; END;
  FOR i IN 1..2 LOOP
    UPDATE commander_mystery_chest_draws SET expires_at=now()-interval '1 second' WHERE selected IS NOT NULL;
    r:=commander_mystery_chests(ticket(0),'status');
    r:=commander_mystery_chests(ticket(0),'pick',(r#>>'{draw,id}')::uuid,2,null,'director');
    IF jsonb_array_length(r#>'{draw,prizes}') IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'Missing reveal: %',r; END IF;
  END LOOP;
  IF (SELECT sum(bounty_winnings) FROM commander_tournament_entries)<>6250 OR
     (SELECT jsonb_array_length(settings#>'{mystery_bounty,draws}') FROM commander_tournaments)<>3 OR
     (SELECT sum((x->>'remaining_count')::int) FROM commander_tournaments, jsonb_array_elements(settings#>'{mystery_bounty,tiers}') x)<>0
    THEN RAISE EXCEPTION 'Money or inventory lost'; END IF;
END $$;
SQL
echo "Mystery bounty concurrency and settlement passed"
