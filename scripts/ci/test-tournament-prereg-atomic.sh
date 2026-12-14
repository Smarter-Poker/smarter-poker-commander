#!/usr/bin/env bash
# Real PostgreSQL sessions prove conversion rollback, isolation, and concurrency.
set -euo pipefail
: "${TMPDIR:?Set TMPDIR to task-owned scratch}"
pg="${PG_BIN:-/usr/lib/postgresql/17/bin}"
data="$(mktemp -d "$TMPDIR/prereg.XXXXXX")"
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
"${psql[@]}" -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS'
# The SQL wrapper is defined after its callee; its schema fixture first omits it.
sed '/^CREATE FUNCTION public.test_prereg_convert/,$d' tests/fixtures/tournament-prereg-atomic.sql | "${psql[@]}"
migration='supabase/migrations/20261214154707_commander_tournament_prereg_atomic.sql'
"${psql[@]}" -f "$migration"
sed -n '/^CREATE FUNCTION public.test_prereg_convert/,$p' tests/fixtures/tournament-prereg-atomic.sql | "${psql[@]}"
proof="$(sed -n '1s/^-- @live-proof: //p' "$migration")"
[[ "$("${psql[@]}" -c "select $proof")" = t ]]
"${psql[@]}" <<'SQL'
DO $$ BEGIN
  BEGIN
    PERFORM test_prereg_convert('30000000-0000-4000-8000-000000000001','Fail Receipt');
    RAISE EXCEPTION 'receipt failure was swallowed';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF (SELECT count(*) FROM commander_tournament_entries)<>1
    OR (SELECT status FROM commander_tournament_entries)<>'registered'
    OR (SELECT count(*) FROM commander_cash_transactions)<>0
    OR (SELECT current_entries FROM commander_tournaments)<>1 THEN
    RAISE EXCEPTION 'receipt failure did not roll back every write';
  END IF;
  BEGIN
    PERFORM test_prereg_convert('10000000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'entry failure was swallowed';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF (SELECT status FROM commander_tournament_entries)<>'registered' THEN RAISE EXCEPTION 'entry failure lost the online registration'; END IF;
  BEGIN
    PERFORM test_prereg_convert('30000000-0000-4000-8000-000000000001','Pat Fixture',8);
    RAISE EXCEPTION 'wrong venue passed';
  EXCEPTION WHEN no_data_found THEN NULL; END;
  BEGIN
    PERFORM test_prereg_convert('30000000-0000-4000-8000-000000000001','Pat Fixture',7,'20000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'wrong player passed';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'PREREGISTRATION_CHANGED' THEN RAISE; END IF; END;
  UPDATE commander_tournament_entries SET metadata=metadata||'{"satellite_seat_awarded":true}';
  BEGIN
    PERFORM test_prereg_convert('30000000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'covered seat was charged';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'PREREGISTRATION_CHANGED' THEN RAISE; END IF; END;
  UPDATE commander_tournament_entries SET metadata=metadata-'satellite_seat_awarded';
END $$;
SQL
convert() {
  "${psql[@]}" -c "set role service_role; select test_prereg_convert('30000000-0000-4000-8000-00000000000$1')->'entry'->>'id'"
}
convert 1 > "$data/first" 2>&1 &
first=$!
convert 2 > "$data/second" 2>&1 &
second=$!
first_status=0; second_status=0
wait "$first" || first_status=$?
wait "$second" || second_status=$?
if [[ "$first_status" = 0 && "$second_status" != 0 ]]; then
  grep -q PREREGISTRATION_CHANGED "$data/second"
elif [[ "$first_status" != 0 && "$second_status" = 0 ]]; then
  grep -q PREREGISTRATION_CHANGED "$data/first"
else
  cat "$data/first" "$data/second"
  exit 1
fi
"${psql[@]}" <<'SQL'
DO $$ BEGIN
  IF (SELECT count(*) FROM commander_tournament_entries WHERE status='registered')<>1
     OR (SELECT count(*) FROM commander_cash_transactions)<>1
     OR (SELECT sum(amount) FROM commander_cash_transactions)<>120
     OR (SELECT current_entries FROM commander_tournaments)<>1
     OR (SELECT total_invested FROM commander_tournament_entries WHERE status='registered')<>120
     OR (SELECT metadata->'alerts_off' FROM commander_tournament_entries WHERE status='registered') IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'concurrent conversion result is not one paid entry with one matching receipt and preserved preferences';
  END IF;
  IF EXISTS(SELECT FROM commander_cash_transactions c WHERE NOT EXISTS(
    SELECT FROM commander_tournament_entries e WHERE e.status='registered' AND c.notes LIKE '%'||e.id::text||'%')) THEN
    RAISE EXCEPTION 'cash receipt points at the wrong entry';
  END IF;
  IF NOT EXISTS (
    SELECT FROM commander_tournament_entries old_entry
    JOIN commander_tournament_entries paid_entry ON paid_entry.id::text=old_entry.metadata->>'converted_to_entry_id'
    JOIN commander_cash_transactions receipt ON receipt.idempotency_key='tournament_prereg:'||old_entry.id
    WHERE old_entry.status='cancelled' AND paid_entry.status='registered'
      AND paid_entry.metadata->>'converted_from_entry_id'=old_entry.id::text
  ) THEN RAISE EXCEPTION 'conversion cannot be reconciled from its durable entry and receipt identities'; END IF;
  BEGIN
    PERFORM test_prereg_convert('30000000-0000-4000-8000-000000000003');
    RAISE EXCEPTION 'committed conversion was charged again';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'PREREGISTRATION_CHANGED' THEN RAISE; END IF; END;
END $$;
SET ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.commander_convert_tournament_preregistration(NULL,NULL,NULL,NULL,'{}','{}');
    RAISE EXCEPTION 'player invoked the staff transaction';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SQL
echo 'Passed atomic conversion, cash and entry rollback, venue/player isolation, covered-seat refusal, two-cashier contention, receipt totals, preference preservation, and service-only execution.'
