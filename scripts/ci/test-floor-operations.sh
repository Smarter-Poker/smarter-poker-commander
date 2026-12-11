#!/usr/bin/env bash
# Run the room workflows on a private PostgreSQL instance with no TCP listener.
set -euo pipefail
: "${PG_BIN:?Set PG_BIN to the PostgreSQL 17 binaries}"
: "${TMPDIR:?Set TMPDIR to private scratch}"
export PATH="$PG_BIN:$PATH"
scratch=$(mktemp -d "$TMPDIR/floor.XXXXXX")
export PGHOST="$scratch" PGUSER=postgres PGDATABASE=floorops
cleanup() {
  if [[ -f "$scratch/data/postmaster.pid" ]]; then
    pg_ctl -D "$scratch/data" -m immediate -w stop
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
initdb -D "$scratch/data" -U postgres -A trust --no-locale --encoding=UTF8 --no-sync >/dev/null
pg_ctl -D "$scratch/data" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start || { cat "$scratch/server.log" >&2; exit 1; }
createdb "$PGDATABASE"
psql -Xq -v ON_ERROR_STOP=1 \
  -f tests/fixtures/floor-operations-schema.sql \
  -f supabase/migrations/20261211000100_commander_floor_operations.sql \
  -f tests/fixtures/floor-operations-proof.sql
migration=supabase/migrations/20261211000100_commander_floor_operations.sql
proof=$(sed -n '1s/^-- @live-proof: //p' "$migration")
[[ -n "$proof" && $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $proof") == t ]]
node tests/fixtures/floor-operations-races.mjs
