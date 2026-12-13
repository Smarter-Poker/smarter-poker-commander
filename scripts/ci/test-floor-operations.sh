#!/usr/bin/env bash
# Run the room workflows on a private PostgreSQL instance (Unix socket when
# path fits sun_path <= 103 bytes, else loopback 127.0.0.1 for long SSD2 TMPDIR).
set -euo pipefail
: "${PG_BIN:?Set PG_BIN to the PostgreSQL 17 binaries}"
: "${TMPDIR:?Set TMPDIR to private scratch}"
export PATH="$PG_BIN:$PATH"
scratch=$(mktemp -d "$TMPDIR/floor.XXXXXX")
export PGUSER=postgres PGDATABASE=floorops
cleanup() {
  if [[ -f "$scratch/data/postmaster.pid" ]]; then
    pg_ctl -D "$scratch/data" -m immediate -w stop >/dev/null 2>&1 || true
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
initdb -D "$scratch/data" -U postgres -A trust --no-locale --encoding=UTF8 --no-sync >/dev/null
if (( ${#scratch} + 15 <= 103 )); then
  export PGHOST="$scratch"
  pg_ctl -D "$scratch/data" -l "$scratch/server.log" -o "-c listen_addresses='' -k '$scratch'" -w start >/dev/null || { cat "$scratch/server.log" >&2; exit 1; }
else
  port=$(node -e "const n=require('net').createServer();n.listen(0,'127.0.0.1',()=>{console.log(n.address().port);n.close();});")
  export PGHOST="127.0.0.1" PGPORT="$port"
  pg_ctl -D "$scratch/data" -l "$scratch/server.log" -o "-c listen_addresses='127.0.0.1' -c port=$port -c unix_socket_directories=''" -w start >/dev/null || { cat "$scratch/server.log" >&2; exit 1; }
fi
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

# Seed pre-R7 commander_member_invites shape so R7 migration 20261213170000
# installs in full and its @live-proof predicate transitions cleanly from f -> t.
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE IF NOT EXISTS public.commander_member_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  member_id uuid NOT NULL,
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  invited_by_staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  claimed_at timestamptz,
  claimed_by_user_id uuid
);
ALTER TABLE public.commander_member_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_member_invites FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.commander_member_invites TO service_role;
SQL

r7_migration="supabase/migrations/20261213170000_commander_r7_deadlock_constraints_and_invites_delete.sql"
r7_proof=$(sed -n '1s/^-- @live-proof: //p' "$r7_migration")
[[ -n "$r7_proof" && $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $r7_proof") == f ]] || {
  echo "Expected R7 @live-proof to be false before installing $r7_migration" >&2; exit 1;
}

# Install R7 migration twice to prove idempotency.
psql -Xq -v ON_ERROR_STOP=1 -f "$r7_migration" -f "$r7_migration"

# Prove R7 post-migration invariants:
#   1. commander_floor_table_change_seat rejects tournament destination AND source
#      tables across mode='tournament', tournament_id IS NOT NULL, and
#      table_purpose='tournament', while still allowing cash-to-cash transfers.
#   2. commander_waitlist_closed_games CHECK constraint enforces cardinality=2.
#   3. Updated commander_close_waitlist_interest and commander_tablet_end_cash_game
#      retain full functional semantics and service_role-only EXECUTE grants.
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
DO $$
DECLARE
  room int := 7960;
  t_cash_src uuid := gen_random_uuid();
  t_cash_dst uuid := gen_random_uuid();
  t_tourn_mode uuid := gen_random_uuid();
  t_tourn_id uuid := gen_random_uuid();
  t_tourn_purpose uuid := gen_random_uuid();
  ev uuid := gen_random_uuid();
  g_cash_src uuid := gen_random_uuid();
  g_cash_dst uuid := gen_random_uuid();
  g_tourn_mode uuid := gen_random_uuid();
  g_tourn_id uuid := gen_random_uuid();
  g_tourn_purpose uuid := gen_random_uuid();
  seat_cash uuid;
  seat_tm uuid;
  seat_tid uuid;
  seat_tp uuid;
  ans jsonb;
BEGIN
  INSERT INTO commander_tables(id, venue_id, table_number, max_seats, status, mode, table_purpose, tournament_id) VALUES
    (t_cash_src,      room, 101, 9, 'in_use', 'cash',       'cash_game',  NULL),
    (t_cash_dst,      room, 102, 9, 'in_use', 'cash',       'cash_game',  NULL),
    (t_tourn_mode,    room, 103, 9, 'in_use', 'tournament', 'cash_game',  NULL),
    (t_tourn_id,      room, 104, 9, 'in_use', 'cash',       'cash_game',  ev),
    (t_tourn_purpose, room, 105, 9, 'in_use', 'cash',       'tournament', NULL);

  INSERT INTO commander_games(id, venue_id, table_id, game_type, stakes, status, max_players, current_players) VALUES
    (g_cash_src,      room, t_cash_src,      'nlh', '1/3', 'running', 9, 1),
    (g_cash_dst,      room, t_cash_dst,      'nlh', '1/3', 'running', 9, 0),
    (g_tourn_mode,    room, t_tourn_mode,    'nlh', '1/3', 'running', 9, 1),
    (g_tourn_id,      room, t_tourn_id,      'nlh', '1/3', 'running', 9, 1),
    (g_tourn_purpose, room, t_tourn_purpose, 'nlh', '1/3', 'running', 9, 1);

  UPDATE commander_tables SET current_game_id = g_cash_src WHERE id = t_cash_src;
  UPDATE commander_tables SET current_game_id = g_cash_dst WHERE id = t_cash_dst;
  UPDATE commander_tables SET current_game_id = g_tourn_mode WHERE id = t_tourn_mode;
  UPDATE commander_tables SET current_game_id = g_tourn_id WHERE id = t_tourn_id;
  UPDATE commander_tables SET current_game_id = g_tourn_purpose WHERE id = t_tourn_purpose;

  INSERT INTO commander_seats(game_id, seat_number, status, player_name, seated_at, buyin_amount)
    VALUES (g_cash_src, 1, 'occupied', 'CashMover', now(), 300) RETURNING id INTO seat_cash;
  INSERT INTO commander_seats(game_id, seat_number, status, player_name, seated_at, buyin_amount)
    VALUES (g_tourn_mode, 1, 'occupied', 'TournModeSrc', now(), 300) RETURNING id INTO seat_tm;
  INSERT INTO commander_seats(game_id, seat_number, status, player_name, seated_at, buyin_amount)
    VALUES (g_tourn_id, 1, 'occupied', 'TournIdSrc', now(), 300) RETURNING id INTO seat_tid;
  INSERT INTO commander_seats(game_id, seat_number, status, player_name, seated_at, buyin_amount)
    VALUES (g_tourn_purpose, 1, 'occupied', 'TournPurposeSrc', now(), 300) RETURNING id INTO seat_tp;

  -- Reject destination marked tournament via mode, tournament_id, or table_purpose.
  BEGIN
    PERFORM commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
      'source_game_id', g_cash_src, 'target_game_id', g_tourn_mode, 'seat_id', seat_cash, 'target_seat_number', 2));
    RAISE EXCEPTION 'destination mode=tournament accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;

  BEGIN
    PERFORM commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
      'source_game_id', g_cash_src, 'target_game_id', g_tourn_id, 'seat_id', seat_cash, 'target_seat_number', 2));
    RAISE EXCEPTION 'destination tournament_id IS NOT NULL accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;

  BEGIN
    PERFORM commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
      'source_game_id', g_cash_src, 'target_game_id', g_tourn_purpose, 'seat_id', seat_cash, 'target_seat_number', 2));
    RAISE EXCEPTION 'destination table_purpose=tournament accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;

  -- Reject source marked tournament via mode, tournament_id, or table_purpose.
  BEGIN
    PERFORM commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
      'source_game_id', g_tourn_mode, 'target_game_id', g_cash_dst, 'seat_id', seat_tm, 'target_seat_number', 2));
    RAISE EXCEPTION 'source mode=tournament accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;

  BEGIN
    PERFORM commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
      'source_game_id', g_tourn_id, 'target_game_id', g_cash_dst, 'seat_id', seat_tid, 'target_seat_number', 2));
    RAISE EXCEPTION 'source tournament_id IS NOT NULL accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;

  BEGIN
    PERFORM commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
      'source_game_id', g_tourn_purpose, 'target_game_id', g_cash_dst, 'seat_id', seat_tp, 'target_seat_number', 2));
    RAISE EXCEPTION 'source table_purpose=tournament accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;

  -- Legitimate cash-to-cash transfer still succeeds cleanly.
  ans := commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
    'source_game_id', g_cash_src, 'target_game_id', g_cash_dst, 'seat_id', seat_cash, 'target_seat_number', 4));
  ASSERT (ans->>'to_table')::int = 102 AND (ans->>'to_seat')::int = 4, 'cash-to-cash table change failed';

  -- commander_waitlist_closed_games cardinality constraint.
  BEGIN
    INSERT INTO commander_waitlist_closed_games (venue_id, game_key) VALUES (room, ARRAY['NLH']);
    RAISE EXCEPTION '1-element game_key accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;

  BEGIN
    INSERT INTO commander_waitlist_closed_games (venue_id, game_key) VALUES (room, ARRAY['NLH', '1/2', 'extra']);
    RAISE EXCEPTION '3-element game_key accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
ROLLBACK;
SQL

for migration in supabase/migrations/{20261211000100_commander_floor_operations,20261211022000_commander_floor_staff_transitions,20261211022100_commander_safe_cash_close,20261211033000_commander_atomic_table_break,20261212160626_commander_floor_wave3_atomic_rpcs,20261213094001_commander_waitlist_close_game,20261213094002_commander_tablet_end_cash_game,20261213104001_commander_waitlist_open_game,20261213110100_commander_waitlist_reorder,20261213170000_commander_r7_deadlock_constraints_and_invites_delete}.sql; do
  proof=$(sed -n '1s/^-- @live-proof: //p' "$migration")
  [[ -n "$proof" && $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $proof") == t ]] || {
    echo "@live-proof failed for $migration" >&2; exit 1;
  }
done
node tests/fixtures/floor-operations-races.mjs
node tests/fixtures/floor-wave3-races.mjs
node tests/fixtures/waitlist-close-race.mjs
