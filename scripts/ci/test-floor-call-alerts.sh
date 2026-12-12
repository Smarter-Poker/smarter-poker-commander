#!/usr/bin/env bash
# Prove 20261211200000_commander_floor_call_urgent_alerts.sql on a private
# PostgreSQL instance with no TCP listener: it applies (twice), its
# @live-proof holds, the stage claim is exactly once, and two sessions that
# claim the same stage at the same moment send it once.
set -euo pipefail
: "${PG_BIN:?Set PG_BIN to the PostgreSQL 17 binaries}"
: "${TMPDIR:?Set TMPDIR to private scratch}"
export PATH="$PG_BIN:$PATH"
migration=supabase/migrations/20261211200000_commander_floor_call_urgent_alerts.sql
resolved_migration=supabase/migrations/20261211201000_commander_floor_call_resolved_at.sql
scratch=$(mktemp -d "$TMPDIR/floorcallalerts.XXXXXX")
export PGHOST="$scratch" PGUSER=postgres PGDATABASE=floorcallalerts
cleanup() {
  if [[ -f "$scratch/data/postmaster.pid" ]]; then
    pg_ctl -D "$scratch/data" -m immediate -w stop >/dev/null
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
initdb -D "$scratch/data" -U postgres -A trust --no-locale --encoding=UTF8 --no-sync >/dev/null
pg_ctl -D "$scratch/data" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null || { cat "$scratch/server.log" >&2; exit 1; }
createdb "$PGDATABASE"
psql -Xq -v ON_ERROR_STOP=1 -f tests/fixtures/floor-call-alerts-schema.sql -f "$migration" -f "$migration" -f tests/fixtures/floor-call-alerts-proof.sql
psql -Xq -v ON_ERROR_STOP=1 -f "$resolved_migration" -f "$resolved_migration" -f tests/fixtures/floor-call-resolved-at-proof.sql
for installed in "$migration" "$resolved_migration"; do
  proof=$(sed -n '1s/^-- @live-proof: //p' "$installed")
  [[ -n "$proof" && $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $proof") == t ]] || { echo "live-proof failed: $installed" >&2; exit 1; }
done

# Two runs claim stage 1 of the same call at the same moment. The first holds
# its row lock for a second; the second waits, re-reads the row and gets nothing.
claim="update public.commander_floor_calls set urgent_alert_stage = 1 where table_number = 7 and status = 'pending' and priority = 'urgent' and urgent_alert_stage < 1 returning id"
psql -XAtq -v ON_ERROR_STOP=1 -c "begin" -c "$claim" -c "select pg_sleep(1)" -c "commit" >"$scratch/a.out" &
a_pid=$!
sleep 0.3
psql -XAtq -v ON_ERROR_STOP=1 -c "$claim" >"$scratch/b.out"
wait "$a_pid"
won=$(cat "$scratch/a.out" "$scratch/b.out" | grep -cE '^[0-9a-f-]{36}$' || true)
[[ "$won" == 1 ]] || { echo "concurrent claim sent $won times" >&2; exit 1; }
echo "floor call alerts and resolved_at migrations: applied twice, live-proofs true, resolve time stamped and cleared, concurrent claim won once"
