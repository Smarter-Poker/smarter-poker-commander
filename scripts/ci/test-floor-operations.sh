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
  -f supabase/migrations/20261211022000_commander_floor_staff_transitions.sql \
  -f tests/fixtures/floor-operations-proof.sql \
  -f tests/fixtures/floor-staff-transitions-proof.sql \
  -f supabase/migrations/20261208170100_commander_closed_game_frees_its_table.sql \
  -f supabase/migrations/20261211022100_commander_safe_cash_close.sql \
  -f tests/fixtures/floor-close-proof.sql \
  -f supabase/migrations/20261211033000_commander_atomic_table_break.sql \
  -f tests/fixtures/floor-break-proof.sql \
  -f supabase/migrations/20261212160626_commander_floor_wave3_atomic_rpcs.sql \
  -f tests/fixtures/floor-wave3-atomic-proof.sql \
  -f tests/fixtures/waitlist-game-close-schema.sql \
  -f supabase/migrations/20261213094001_commander_waitlist_close_game.sql \
  -f tests/fixtures/waitlist-game-close-proof.sql \
  -f supabase/migrations/20261213094002_commander_tablet_end_cash_game.sql \
  -f tests/fixtures/tablet-end-cash-game-proof.sql \
  -f supabase/migrations/20261213104001_commander_waitlist_open_game.sql \
  -f tests/fixtures/waitlist-game-open-proof.sql \
  -f supabase/migrations/20261213110100_commander_waitlist_reorder.sql \
  -f tests/fixtures/waitlist-reorder-proof.sql
for migration in supabase/migrations/{20261211000100_commander_floor_operations,20261211022000_commander_floor_staff_transitions,20261211022100_commander_safe_cash_close,20261211033000_commander_atomic_table_break,20261212160626_commander_floor_wave3_atomic_rpcs,20261213094001_commander_waitlist_close_game,20261213094002_commander_tablet_end_cash_game,20261213104001_commander_waitlist_open_game,20261213110100_commander_waitlist_reorder}.sql; do
  proof=$(sed -n '1s/^-- @live-proof: //p' "$migration")
  [[ -n "$proof" && $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $proof") == t ]] || exit 1
done
node tests/fixtures/floor-operations-races.mjs
node tests/fixtures/floor-wave3-races.mjs
node tests/fixtures/waitlist-close-race.mjs
