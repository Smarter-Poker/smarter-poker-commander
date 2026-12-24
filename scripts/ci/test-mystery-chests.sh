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
"${psql[@]}" -f supabase/migrations/20261215192600_commander_mystery_chest_vouchers.sql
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
  IF EXISTS (SELECT 1 FROM commander_print_jobs) THEN RAISE EXCEPTION 'Printed before selection'; END IF;
  -- Simulate an unavailable queue. Never commit a prize without its voucher.
  BEGIN
    INSERT INTO commander_print_jobs(id,venue_id,job_type,status,receipt_count,payload)
      VALUES(d,13,'custom','queued',1,'{}');
    PERFORM commander_mystery_chests(ticket(0),'pick',d,2,4,'dealer');
    RAISE EXCEPTION 'Settled despite conflicting print job';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF EXISTS (SELECT 1 FROM commander_print_jobs)
    OR EXISTS (SELECT 1 FROM commander_mystery_chest_draws WHERE selected IS NOT NULL)
    OR EXISTS (SELECT 1 FROM commander_tournament_entries WHERE coalesce(bounty_winnings,0)<>0)
    THEN RAISE EXCEPTION 'Partial settlement on voucher conflict'; END IF;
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
DECLARE d commander_mystery_chest_draws%ROWTYPE; r jsonb; i int; job commander_print_jobs%ROWTYPE; receipt jsonb;
BEGIN
  SELECT * INTO STRICT d FROM commander_mystery_chest_draws WHERE selected IS NOT NULL;
  IF NOT d.prizes @> ARRAY[5000,1000,250]::numeric[] THEN RAISE EXCEPTION 'Sample used depleted or duplicate prizes'; END IF;
  PERFORM commander_mystery_chests(ticket(0),'pick',d.id,d.selected,4,'retry');
  IF (SELECT bounty_winnings FROM commander_tournament_entries WHERE id=ticket(1)) IS DISTINCT FROM d.prizes[d.selected+1]
    OR (SELECT bounties_collected FROM commander_tournament_entries WHERE id=ticket(1))<>1 THEN RAISE EXCEPTION 'Duplicate or missing credit'; END IF;
  SELECT * INTO STRICT job FROM commander_print_jobs;
  receipt:=job.payload#>'{receipts,0}';
  IF job.id<>d.id OR job.venue_id<>12 OR job.tournament_id IS DISTINCT FROM ticket(0) OR job.table_number IS DISTINCT FROM 4
    OR job.source IS DISTINCT FROM 'mystery_bounty_voucher' OR job.job_type<>'payout' OR job.status<>'queued'
    OR job.receipt_count<>1 OR jsonb_array_length(job.payload->'receipts') IS DISTINCT FROM 1
    OR job.payload->>'print_role' IS DISTINCT FROM 'tournament'
    OR job.payload#>>'{mystery_bounty_voucher,draw_id}' IS DISTINCT FROM d.id::text
    OR job.payload#>>'{mystery_bounty_voucher,entry_id}' IS DISTINCT FROM ticket(1)::text
    OR (job.payload#>>'{mystery_bounty_voucher,amount}')::numeric IS DISTINCT FROM d.prizes[d.selected+1]
    OR receipt->>'receipt_kind' IS DISTINCT FROM 'prepared_print_copy'
    OR receipt->>'venueName' IS DISTINCT FROM 'Test Club' OR receipt->>'venueLogoUrl' IS DISTINCT FROM 'https://example.test/logo'
    OR receipt->>'title' IS DISTINCT FROM 'MYSTERY BOUNTY VOUCHER' OR receipt->>'copyLabel' IS DISTINCT FROM 'PLAYER COPY'
    OR receipt#>>'{lines,0,value}' IS DISTINCT FROM 'Test' OR receipt#>>'{lines,1,value}' IS DISTINCT FROM 'Test 1'
    OR receipt->>'player_name' IS DISTINCT FROM d.player_name
    OR receipt#>>'{lines,2,value}' IS DISTINCT FROM '4' OR receipt#>>'{lines,3,value}' IS DISTINCT FROM (d.selected+1)::text
    OR receipt#>>'{lines,4,value}' IS DISTINCT FROM
      (CASE d.prizes[d.selected+1] WHEN 250 THEN '$250.00' WHEN 1000 THEN '$1,000.00' ELSE '$5,000.00' END)
    OR receipt#>>'{lines,5,value}' IS DISTINCT FROM receipt#>>'{lines,4,value}'
    OR (receipt#>>'{lines,6,value}')::timestamptz IS DISTINCT FROM date_trunc('second',d.revealed_at)
    OR receipt#>>'{lines,7,value}' IS DISTINCT FROM d.id::text
    OR receipt#>>'{footer,0}' IS DISTINCT FROM 'TABLE AWARD - NO CAGE VALUE'
    THEN RAISE EXCEPTION 'Incorrect player voucher: %',job; END IF;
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
  IF (SELECT count(*) FROM commander_print_jobs)<>3
    OR EXISTS (SELECT 1 FROM commander_cash_transactions)
    OR EXISTS (SELECT 1 FROM commander_tournament_entries WHERE coalesce(payout_amount,0)<>0 OR paid_at IS NOT NULL)
    OR NOT EXISTS (SELECT 1 FROM commander_print_jobs WHERE payload#>>'{receipts,0,player_name}'='Test 2')
    OR EXISTS (
      SELECT 1 FROM commander_mystery_chest_draws m LEFT JOIN commander_print_jobs j ON j.id=m.id
      WHERE (j.payload#>>'{mystery_bounty_voucher,amount}')::numeric IS DISTINCT FROM m.prizes[m.selected+1]
        OR (j.payload#>>'{mystery_bounty_voucher,bounty_winnings}')::numeric IS DISTINCT FROM (
          SELECT sum(x.prizes[x.selected+1]) FROM commander_mystery_chest_draws x
          WHERE x.winner_id=m.winner_id AND x.revealed_at<=m.revealed_at))
    THEN RAISE EXCEPTION 'Missing, duplicate, wrong subtotal or cage payout on bounty voucher'; END IF;
  IF has_function_privilege('anon','public.commander_mystery_chest_voucher()','execute')
    OR has_function_privilege('authenticated','public.commander_mystery_chest_voucher()','execute')
    THEN RAISE EXCEPTION 'Public voucher function access'; END IF;
END $$;

-- In a standalone club the World Hub table can be absent, even when
-- the entry has an account ID. Test without a name or settings row too.
-- Failed queue access must leave the ticket available.
RESET ROLE;
ALTER TABLE public.profiles RENAME TO detached_profiles;
INSERT INTO poker_venues VALUES(14,NULL);
INSERT INTO commander_tournaments(id,venue_id,name,tournament_type,settings)
  VALUES(ticket(20),14,NULL,'mystery_bounty',
    '{"currency":"CAD","mystery_bounty_activation_mode":"always","mystery_bounty_envelopes":[{"amount":125,"count":1}]}');
INSERT INTO commander_tournament_entries(id,tournament_id,status,table_number,seat_number)
  VALUES(ticket(21),ticket(20),'seated',8,1),(ticket(22),ticket(20),'seated',8,2);
UPDATE commander_tournament_entries SET player_id=ticket(10) WHERE id=ticket(21);
REVOKE INSERT ON commander_print_jobs FROM service_role;
SET ROLE service_role;
DO $$
DECLARE d uuid;
BEGIN
  PERFORM commander_claim_mystery_finish(ticket(22),ticket(20),ticket(21),8,2,1);
  SELECT id INTO STRICT d FROM commander_mystery_chest_draws WHERE tournament_id=ticket(20);
  BEGIN
    PERFORM commander_mystery_chests(ticket(20),'pick',d,0,8,'dealer');
    RAISE EXCEPTION 'Printed without insert permission';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF (SELECT selected FROM commander_mystery_chest_draws WHERE id=d) IS NOT NULL
    OR (SELECT coalesce(bounty_winnings,0) FROM commander_tournament_entries WHERE id=ticket(21))<>0
    OR EXISTS (SELECT 1 FROM commander_print_jobs WHERE id=d)
    THEN RAISE EXCEPTION 'Partial award after permission failure'; END IF;
END $$;
RESET ROLE;
GRANT INSERT ON commander_print_jobs TO service_role;
SET ROLE service_role;
DO $$
DECLARE d uuid; receipt jsonb;
BEGIN
  SELECT id INTO STRICT d FROM commander_mystery_chest_draws WHERE tournament_id=ticket(20);
  PERFORM commander_mystery_chests(ticket(20),'pick',d,0,8,'dealer');
  SELECT payload#>'{receipts,0}' INTO STRICT receipt FROM commander_print_jobs WHERE id=d AND venue_id=14;
  IF receipt->>'venueName' IS DISTINCT FROM 'Club Commander' OR receipt->>'venueLogoUrl' IS NOT NULL
    OR receipt#>>'{lines,0,value}' IS DISTINCT FROM 'Tournament'
    OR receipt#>>'{lines,1,value}' IS DISTINCT FROM ('Entry '||left(ticket(21)::text,8))
    OR receipt#>>'{lines,4,value}' IS DISTINCT FROM 'CAD 125.00'
    THEN RAISE EXCEPTION 'Wrong walk-in receipt after queue recovery'; END IF;
END $$;
SQL
echo "Mystery bounty concurrency, settlement and player voucher checks passed"
