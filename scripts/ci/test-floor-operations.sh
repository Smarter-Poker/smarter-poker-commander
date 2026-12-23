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

# One game under two names on the desk: merged into one list, with a main table and its feeders.
merge_migration="supabase/migrations/20261223023747_commander_waitlist_merge_games.sql"
psql -Xq -v ON_ERROR_STOP=1 -f "$merge_migration" -f "$merge_migration" -f tests/fixtures/waitlist-game-merge-proof.sql
[[ $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $(sed -n '1s/^-- @live-proof: //p' "$merge_migration")") == t ]] || {
  echo "The merge migration's @live-proof is false after installing it" >&2; exit 1;
}

# A table leaving play frees its dealer, whichever path released it. The failing
# case first: without the migration the same proof must fail.
freed_migration="supabase/migrations/20261223070500_commander_dealer_freed_when_table_leaves_play.sql"
if psql -Xq -v ON_ERROR_STOP=1 -f tests/fixtures/dealer-freed-proof.sql >/dev/null 2>&1; then
  echo "The dealer proof passed without its migration, so it proves nothing" >&2; exit 1
fi
psql -Xq -v ON_ERROR_STOP=1 -f "$freed_migration" -f "$freed_migration" -f tests/fixtures/dealer-freed-proof.sql
[[ $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $(sed -n '1s/^-- @live-proof: //p' "$freed_migration")") == t ]] || {
  echo "The dealer migration's @live-proof is false after installing it" >&2; exit 1;
}
# A list cannot be split from its running game again (name lock), and a merge can be undone for ten minutes.
# The merge proof runs again on the replaced merge function, under the new guard.
undo_migration="supabase/migrations/20261223053130_commander_waitlist_name_lock_and_merge_undo.sql"
[[ $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $(sed -n '1s/^-- @live-proof: //p' "$undo_migration")") == f ]] || {
  echo "The name lock migration's @live-proof is true before installing it" >&2; exit 1;
}
psql -Xq -v ON_ERROR_STOP=1 -f "$undo_migration" -f "$undo_migration" \
  -f tests/fixtures/waitlist-game-merge-proof.sql \
  -f tests/fixtures/waitlist-game-close-proof.sql \
  -f tests/fixtures/waitlist-name-lock-and-merge-undo-proof.sql
[[ $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $(sed -n '1s/^-- @live-proof: //p' "$undo_migration")") == t ]] || {
  echo "The name lock migration's @live-proof is false after installing it" >&2; exit 1;
}
# A game renamed everywhere at once (in play or not); one table of a game split out as its own game.
rename_migration="supabase/migrations/20261223054312_commander_waitlist_rename_and_split.sql"
psql -Xq -v ON_ERROR_STOP=1 -f "$rename_migration" -f "$rename_migration" -f tests/fixtures/waitlist-game-rename-split-proof.sql
[[ $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $(sed -n '1s/^-- @live-proof: //p' "$rename_migration")") == t ]] || {
  echo "The rename and split migration's @live-proof is false after installing it" >&2; exit 1;
}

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

# Re-run full behavioral proof suites AFTER installing R7 migration to prove zero
# regressions across all three updated SECURITY INVOKER RPCs.
psql -Xq -v ON_ERROR_STOP=1 \
  -f tests/fixtures/floor-wave3-atomic-proof.sql \
  -f tests/fixtures/waitlist-game-close-proof.sql \
  -f tests/fixtures/waitlist-game-open-proof.sql

# Replay verbatim tablet-end-cash-game-proof.sql inside a rolled-back transaction
# after clearing its first-run venue 7 fixture rows.
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
DELETE FROM commander_waitlist WHERE venue_id = 7 AND stakes = '81/162';
DELETE FROM commander_table_sessions WHERE venue_id = 7 AND table_number IN (854, 855);
DELETE FROM commander_games WHERE venue_id = 7 AND stakes = '81/162';
DELETE FROM commander_tables WHERE venue_id = 7 AND table_number IN (854, 855);
DELETE FROM commander_waitlist_closed_games WHERE venue_id = 7 AND game_key = ARRAY['NLH', '81/162'];
\i tests/fixtures/tablet-end-cash-game-proof.sql
ROLLBACK;
SQL

# Prove R7 post-migration invariants under production-equivalent service_role
# (SECURITY INVOKER execution) AND strict 42501 refusal for anon & authenticated:
#   1. All three updated RPCs are SECURITY INVOKER (NOT prosecdef), executable
#      by service_role, and denied to PUBLIC/anon/authenticated.
#   2. Under SET ROLE service_role:
#      - commander_floor_table_change_seat rejects tournament destination AND
#        source tables across mode='tournament', tournament_id IS NOT NULL, and
#        table_purpose='tournament', while still allowing cash-to-cash transfers.
#      - commander_close_waitlist_interest executes and closes a waitlist cleanly.
#      - commander_tablet_end_cash_game executes and closes a cash game cleanly.
#   3. Under SET ROLE anon and SET ROLE authenticated:
#      - All three updated RPCs fail with SQLSTATE 42501 (insufficient_privilege).
#   4. commander_waitlist_closed_games CHECK constraint enforces cardinality=2.
psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
ALTER ROLE service_role BYPASSRLS;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON
  public.poker_venues,
  public.commander_game_types,
  public.commander_tables,
  public.commander_games,
  public.commander_seats,
  public.commander_table_seats,
  public.commander_table_sessions,
  public.commander_dealers,
  public.commander_dealer_rotations,
  public.commander_activity_log,
  public.commander_tournaments,
  public.commander_tournament_entries,
  public.commander_waitlist,
  public.commander_waitlist_history,
  public.commander_staff,
  public.commander_subscriptions,
  public.commander_venue_settings,
  public.commander_audit_logs
TO service_role;

-- Verify SECURITY INVOKER metadata and catalog privileges.
DO $$
DECLARE sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)',
    'public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)',
    'public.commander_floor_table_change_seat(integer,uuid,jsonb)'
  ] LOOP
    ASSERT EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure(sig) AND NOT prosecdef), sig || ' must be SECURITY INVOKER';
    ASSERT has_function_privilege('service_role', sig, 'EXECUTE'), 'service_role executes ' || sig;
    ASSERT NOT has_function_privilege('authenticated', sig, 'EXECUTE'), 'authenticated denied ' || sig;
    ASSERT NOT has_function_privilege('anon', sig, 'EXECUTE'), 'anon denied ' || sig;
    ASSERT NOT has_function_privilege('public', sig, 'EXECUTE'), 'public denied ' || sig;
  END LOOP;
END $$;

-- Execute all three updated SECURITY INVOKER RPCs as service_role.
SET LOCAL ROLE service_role;
DO $$
DECLARE
  room int := 7960;
  signer uuid := gen_random_uuid();
  t_cash_src uuid := gen_random_uuid();
  t_cash_dst uuid := gen_random_uuid();
  t_tourn_mode uuid := gen_random_uuid();
  t_tourn_id uuid := gen_random_uuid();
  t_tourn_purpose uuid := gen_random_uuid();
  t_end uuid := gen_random_uuid();
  ev uuid := gen_random_uuid();
  g_cash_src uuid := gen_random_uuid();
  g_cash_dst uuid := gen_random_uuid();
  g_tourn_mode uuid := gen_random_uuid();
  g_tourn_id uuid := gen_random_uuid();
  g_tourn_purpose uuid := gen_random_uuid();
  g_end uuid := gen_random_uuid();
  seat_cash uuid;
  seat_tm uuid;
  seat_tid uuid;
  seat_tp uuid;
  ans jsonb;
  close_ans jsonb;
  end_ans jsonb;
BEGIN
  INSERT INTO commander_staff(id, venue_id, display_name, role, is_active)
    VALUES (signer, room, 'Service Role Lead', 'manager', true);
  INSERT INTO commander_venue_settings(venue_id, desk_customization)
    VALUES (room, '{"gameTypes":["NLH 1/2","PLO 2/5"]}'::jsonb);

  INSERT INTO commander_tables(id, venue_id, table_number, max_seats, status, mode, table_purpose, tournament_id, game_type, stakes) VALUES
    (t_cash_src,      room, 101, 9, 'in_use', 'cash',       'cash_game',  NULL, 'nlh', '1/3'),
    (t_cash_dst,      room, 102, 9, 'in_use', 'cash',       'cash_game',  NULL, 'nlh', '1/3'),
    (t_tourn_mode,    room, 103, 9, 'in_use', 'tournament', 'cash_game',  NULL, 'nlh', '1/3'),
    (t_tourn_id,      room, 104, 9, 'in_use', 'cash',       'cash_game',  ev,   'nlh', '1/3'),
    (t_tourn_purpose, room, 105, 9, 'in_use', 'cash',       'tournament', NULL, 'nlh', '1/3'),
    (t_end,           room, 106, 9, 'in_use', 'cash',       'cash_game',  NULL, 'plo', '2/5');

  INSERT INTO commander_games(id, venue_id, table_id, game_type, stakes, status, max_players, current_players, started_at) VALUES
    (g_cash_src,      room, t_cash_src,      'nlh', '1/3', 'running', 9, 1, now()),
    (g_cash_dst,      room, t_cash_dst,      'nlh', '1/3', 'running', 9, 0, now()),
    (g_tourn_mode,    room, t_tourn_mode,    'nlh', '1/3', 'running', 9, 1, now()),
    (g_tourn_id,      room, t_tourn_id,      'nlh', '1/3', 'running', 9, 1, now()),
    (g_tourn_purpose, room, t_tourn_purpose, 'nlh', '1/3', 'running', 9, 1, now()),
    (g_end,           room, t_end,           'plo', '2/5', 'running', 9, 0, now());

  UPDATE commander_tables SET current_game_id = g_cash_src WHERE id = t_cash_src;
  UPDATE commander_tables SET current_game_id = g_cash_dst WHERE id = t_cash_dst;
  UPDATE commander_tables SET current_game_id = g_tourn_mode WHERE id = t_tourn_mode;
  UPDATE commander_tables SET current_game_id = g_tourn_id WHERE id = t_tourn_id;
  UPDATE commander_tables SET current_game_id = g_tourn_purpose WHERE id = t_tourn_purpose;
  UPDATE commander_tables SET current_game_id = g_end WHERE id = t_end;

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

  -- Legitimate cash-to-cash transfer succeeds under service_role (SECURITY INVOKER).
  ans := commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
    'source_game_id', g_cash_src, 'target_game_id', g_cash_dst, 'seat_id', seat_cash, 'target_seat_number', 4));
  ASSERT (ans->>'to_table')::int = 102 AND (ans->>'to_seat')::int = 4, 'cash-to-cash table change failed under service_role';

  -- commander_close_waitlist_interest succeeds under service_role (SECURITY INVOKER).
  close_ans := commander_close_waitlist_interest(room, 'NLH', '1/2', signer, gen_random_uuid(), false);
  ASSERT (close_ans->>'kept_running')::boolean IS FALSE, 'close_waitlist_interest failed under service_role';

  -- commander_tablet_end_cash_game succeeds under service_role (SECURITY INVOKER).
  end_ans := commander_tablet_end_cash_game(room, t_end, 106, g_end, signer, gen_random_uuid());
  ASSERT (end_ans->>'closed')::boolean IS TRUE, 'tablet_end_cash_game failed under service_role';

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
RESET ROLE;

-- Verify active SQLSTATE 42501 refusal for anon and authenticated across all 3 updated RPCs.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', r);

    BEGIN
      PERFORM public.commander_close_waitlist_interest(7960, 'NLH', '1/2', gen_random_uuid(), gen_random_uuid(), false);
      RAISE EXCEPTION 'FAILED: % executed commander_close_waitlist_interest', r;
    EXCEPTION WHEN sqlstate '42501' THEN NULL; END;

    BEGIN
      PERFORM public.commander_tablet_end_cash_game(7960, gen_random_uuid(), 106, gen_random_uuid(), gen_random_uuid(), gen_random_uuid());
      RAISE EXCEPTION 'FAILED: % executed commander_tablet_end_cash_game', r;
    EXCEPTION WHEN sqlstate '42501' THEN NULL; END;

    BEGIN
      PERFORM public.commander_floor_table_change_seat(7960, gen_random_uuid(), '{}'::jsonb);
      RAISE EXCEPTION 'FAILED: % executed commander_floor_table_change_seat', r;
    EXCEPTION WHEN sqlstate '42501' THEN NULL; END;

    RESET ROLE;
  END LOOP;
END $$;
ROLLBACK;
SQL

# Observational stack counts retain the established floor transaction guards.
# Reproduce production's default service EXECUTE grant; the third migration
# must remove direct execution of the trigger functions without breaking writes.
psql -Xq -v ON_ERROR_STOP=1 -c 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role'
psql -Xq -v ON_ERROR_STOP=1 \
  -f supabase/migrations/20261214194000_commander_cash_chip_counts.sql \
  -f supabase/migrations/20261214194001_commander_cash_chip_moves.sql \
  -f supabase/migrations/20261214202500_commander_atomic_untimed_tablet_move.sql \
  -f tests/fixtures/tablet-untimed-move-proof.sql \
  -f tests/fixtures/tablet-cash-chip-moves-proof.sql \
  -f tests/fixtures/floor-wave3-atomic-proof.sql \
  -f tests/fixtures/floor-break-proof.sql
# Feeder order: seat time kept across seat changes and table moves inside one game, and a feeder
# broken into its main game longest seated first. The migration replaces the four latest floor
# functions (move, table change, tablet seat move, break), so it installs after them and every
# proof of those functions runs again on the replaced bodies.
feeder_migration="supabase/migrations/20261223051732_commander_feeder_order_and_feeder_break.sql"
psql -Xq -v ON_ERROR_STOP=1 -f "$feeder_migration" -f "$feeder_migration" \
  -f tests/fixtures/feeder-order-proof.sql \
  -f tests/fixtures/tablet-untimed-move-proof.sql \
  -f tests/fixtures/tablet-cash-chip-moves-proof.sql \
  -f tests/fixtures/floor-wave3-atomic-proof.sql \
  -f tests/fixtures/floor-break-proof.sql
[[ $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $(sed -n '1s/^-- @live-proof: //p' "$feeder_migration")") == t ]] || {
  echo "The feeder order migration's @live-proof is false after installing it" >&2; exit 1;
}
createdb tabletchips
psql -Xq -v ON_ERROR_STOP=1 --dbname=tabletchips \
  -f tests/fixtures/tablet-cash-chips-schema.sql \
  -f supabase/migrations/20261214194000_commander_cash_chip_counts.sql \
  -f tests/fixtures/tablet-cash-chips-proof.sql

for migration in supabase/migrations/{20261211000100_commander_floor_operations,20261211022000_commander_floor_staff_transitions,20261211022100_commander_safe_cash_close,20261211033000_commander_atomic_table_break,20261212160626_commander_floor_wave3_atomic_rpcs,20261213094001_commander_waitlist_close_game,20261213094002_commander_tablet_end_cash_game,20261213104001_commander_waitlist_open_game,20261213110100_commander_waitlist_reorder,20261213170000_commander_r7_deadlock_constraints_and_invites_delete,20261214194000_commander_cash_chip_counts,20261214194001_commander_cash_chip_moves,20261214202500_commander_atomic_untimed_tablet_move}.sql; do
  proof=$(sed -n '1s/^-- @live-proof: //p' "$migration")
  [[ -n "$proof" && $(psql -XAtq -v ON_ERROR_STOP=1 -c "select $proof") == t ]] || {
    echo "@live-proof failed for $migration" >&2; exit 1;
  }
done
node tests/fixtures/floor-operations-races.mjs
node tests/fixtures/floor-wave3-races.mjs
node tests/fixtures/tablet-untimed-move-races.mjs
node tests/fixtures/waitlist-close-race.mjs
