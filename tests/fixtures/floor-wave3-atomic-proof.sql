-- Proof for Wave 3 atomic floor RPCs:
--   commander_floor_swap_dealers
--   commander_floor_undo_push
--   commander_floor_table_change_seat
-- Verifies fault-injected full rollback, idempotency receipts, stale-drift 409,
-- 5-minute undo expiration, room isolation, and 3-table seat/session/count integrity.
BEGIN;

CREATE FUNCTION pg_temp.reject_wave3_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'injected wave3 failure' USING errcode = 'P0199'; END $$;

DO $$
DECLARE
  room int := 93;
  ta uuid := gen_random_uuid();
  tb uuid := gen_random_uuid();
  da uuid := gen_random_uuid();
  db uuid := gen_random_uuid();
  dc uuid := gen_random_uuid();
  rot_a uuid;
  rot_b uuid;
  req uuid := gen_random_uuid();
  swap_plan jsonb;
  answer jsonb;
  push_tick timestamptz := now() - interval '60 seconds';
  pushed_rot_a uuid;
  pushed_rot_b uuid;
  undo_plan jsonb;
  ga uuid := gen_random_uuid();
  gb uuid := gen_random_uuid();
  seat_id uuid;
  sess_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  tc_plan jsonb;
BEGIN
  -- 1) Atomic dealer swap proof (fault rollback, idempotency, stale guard, room scope).
  INSERT INTO commander_tables(id, venue_id, table_number, max_seats, status, mode)
    VALUES (ta, room, 11, 9, 'in_use', 'cash'), (tb, room, 12, 9, 'in_use', 'cash');
  INSERT INTO commander_dealers(id, venue_id, is_active, current_status, name) VALUES
    (da, room, true, 'dealing', 'Alice'),
    (db, room, true, 'dealing', 'Bob'),
    (dc, room, true, 'available', 'Carlos');
  INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
    VALUES (room, da, 'Alice', ta, 11, now() - interval '15 minutes') RETURNING id INTO rot_a;
  INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
    VALUES (room, db, 'Bob', tb, 12, now() - interval '15 minutes') RETURNING id INTO rot_b;

  swap_plan := jsonb_build_object(
    'table_a_id', ta,
    'table_b_id', tb,
    'expected_rotation_a_id', rot_a,
    'expected_rotation_b_id', rot_b
  );

  -- Fault injected on dealer update must roll back both rotation closures & inserts + receipt.
  CREATE TRIGGER fail_swap_dealer BEFORE UPDATE ON commander_dealers
    FOR EACH ROW WHEN (NEW.current_status = 'dealing') EXECUTE FUNCTION pg_temp.reject_wave3_write();
  BEGIN
    PERFORM commander_floor_swap_dealers(room, req, swap_plan);
    RAISE EXCEPTION 'missing swap write fault';
  EXCEPTION WHEN sqlstate 'P0199' THEN NULL;
  END;
  ASSERT EXISTS(SELECT FROM commander_dealer_rotations WHERE id = rot_a AND ended_at IS NULL);
  ASSERT EXISTS(SELECT FROM commander_dealer_rotations WHERE id = rot_b AND ended_at IS NULL);
  ASSERT NOT EXISTS(SELECT FROM commander_floor_operation_receipts WHERE request_id = req);
  DROP TRIGGER fail_swap_dealer ON commander_dealers;

  -- Successful swap + idempotent replay.
  answer := commander_floor_swap_dealers(room, req, swap_plan);
  ASSERT answer = commander_floor_swap_dealers(room, req, swap_plan);
  ASSERT answer->'table_a'->>'new_dealer_name' = 'Bob';
  ASSERT answer->'table_b'->>'new_dealer_name' = 'Alice';
  ASSERT (SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = ta AND ended_at IS NULL) = db;
  ASSERT (SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = tb AND ended_at IS NULL) = da;
  ASSERT (SELECT count(*) FROM commander_dealer_rotations WHERE venue_id = room AND ended_at IS NULL) = 2;

  -- Stale expected rotation and cross-venue rejected.
  BEGIN
    PERFORM commander_floor_swap_dealers(room, gen_random_uuid(), swap_plan);
    RAISE EXCEPTION 'stale swap accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL;
  END;
  BEGIN
    PERFORM commander_floor_swap_dealers(room + 1, gen_random_uuid(), swap_plan);
    RAISE EXCEPTION 'foreign swap accepted';
  EXCEPTION WHEN sqlstate 'P0404' THEN NULL;
  END;

  -- 2) Atomic undo push proof (expired window, fault rollback, replay, post-push drift).
  UPDATE commander_dealer_rotations SET ended_at = push_tick WHERE venue_id = room AND ended_at IS NULL;
  INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
    VALUES (room, dc, 'Carlos', ta, 11, push_tick) RETURNING id INTO pushed_rot_a;
  INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
    VALUES (room, da, 'Alice', tb, 12, push_tick) RETURNING id INTO pushed_rot_b;
  UPDATE commander_dealers SET current_status = 'dealing', break_started_at = NULL WHERE id IN (dc, da);
  UPDATE commander_dealers SET current_status = 'on_break', break_started_at = push_tick WHERE id = db;

  undo_plan := jsonb_build_object(
    'push_timestamp', push_tick,
    'current_rotation_ids', jsonb_build_array(pushed_rot_a, pushed_rot_b),
    'restore_assignments', jsonb_build_array(
      jsonb_build_object('table_id', ta, 'dealer_id', da),
      jsonb_build_object('table_id', tb, 'dealer_id', db)
    ),
    'entered_dealer_id', dc
  );

  -- Expired >5m push must reject.
  BEGIN
    PERFORM commander_floor_undo_push(room, gen_random_uuid(), undo_plan || jsonb_build_object('push_timestamp', now() - interval '6 minutes'));
    RAISE EXCEPTION 'expired undo accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL;
  END;

  -- Fault injected mid-undo rolls back cleanly.
  req := gen_random_uuid();
  CREATE TRIGGER fail_undo_dealer BEFORE UPDATE ON commander_dealers
    FOR EACH ROW WHEN (NEW.current_status = 'available') EXECUTE FUNCTION pg_temp.reject_wave3_write();
  BEGIN
    PERFORM commander_floor_undo_push(room, req, undo_plan);
    RAISE EXCEPTION 'missing undo write fault';
  EXCEPTION WHEN sqlstate 'P0199' THEN NULL;
  END;
  ASSERT EXISTS(SELECT FROM commander_dealer_rotations WHERE id = pushed_rot_a AND ended_at IS NULL);
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id = db AND current_status = 'on_break');
  ASSERT NOT EXISTS(SELECT FROM commander_floor_operation_receipts WHERE request_id = req);
  DROP TRIGGER fail_undo_dealer ON commander_dealers;

  -- Successful undo + idempotent replay + drift rejection.
  answer := commander_floor_undo_push(room, req, undo_plan);
  ASSERT answer = commander_floor_undo_push(room, req, undo_plan);
  ASSERT (answer->>'restored_count')::int = 2;
  ASSERT (SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = ta AND ended_at IS NULL) = da;
  ASSERT (SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = tb AND ended_at IS NULL) = db;
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id = dc AND current_status = 'available');
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id = db AND current_status = 'dealing' AND break_started_at IS NULL);

  BEGIN
    PERFORM commander_floor_undo_push(room, gen_random_uuid(), undo_plan);
    RAISE EXCEPTION 'stale undo accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL;
  END;

  -- 3) Atomic table-change seat transfer proof (seats + physical + session + counts + rollback).
  INSERT INTO commander_games(id, venue_id, table_id, game_type, stakes, status, max_players, current_players)
    VALUES (ga, room, ta, 'nlh', '1/3', 'running', 9, 1),
           (gb, room, tb, 'nlh', '1/3', 'running', 9, 0);
  INSERT INTO commander_table_sessions(id, venue_id, table_number, seat_number, status, member_id, player_name, time_allocated_minutes, amount_paid)
    VALUES (sess_id, room, 11, 3, 'active', member_id, 'Jordan', 120, 20);
  INSERT INTO commander_seats(game_id, seat_number, status, player_id, player_name, seated_at, buyin_amount, session_id)
    VALUES (ga, 3, 'occupied', member_id, 'Jordan', now() - interval '30 minutes', 500, sess_id)
    RETURNING id INTO seat_id;
  INSERT INTO commander_table_seats(venue_id, table_number, seat_number, status, member_id, player_name, seated_at)
    VALUES (room, 11, 3, 'occupied', member_id, 'Jordan', now() - interval '30 minutes');

  tc_plan := jsonb_build_object(
    'source_game_id', ga,
    'target_game_id', gb,
    'seat_id', seat_id,
    'source_seat_number', 3,
    'target_seat_number', 5,
    'expected', jsonb_build_object('player_id', member_id, 'player_name', 'Jordan')
  );

  -- Fault on session update rolls back destination seat & source clear completely.
  req := gen_random_uuid();
  CREATE TRIGGER fail_tc_session BEFORE UPDATE ON commander_table_sessions
    FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_wave3_write();
  BEGIN
    PERFORM commander_floor_table_change_seat(room, req, tc_plan);
    RAISE EXCEPTION 'missing table-change fault';
  EXCEPTION WHEN sqlstate 'P0199' THEN NULL;
  END;
  ASSERT EXISTS(SELECT FROM commander_seats WHERE id = seat_id AND status = 'occupied' AND player_name = 'Jordan');
  ASSERT NOT EXISTS(SELECT FROM commander_seats WHERE game_id = gb AND seat_number = 5 AND status <> 'empty');
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id = sess_id AND table_number = 11 AND seat_number = 3);
  ASSERT NOT EXISTS(SELECT FROM commander_floor_operation_receipts WHERE request_id = req);
  DROP TRIGGER fail_tc_session ON commander_table_sessions;

  -- Successful transfer + idempotent replay.
  answer := commander_floor_table_change_seat(room, req, tc_plan);
  ASSERT answer = commander_floor_table_change_seat(room, req, tc_plan);
  ASSERT (answer->>'from_table')::int = 11 AND (answer->>'from_seat')::int = 3;
  ASSERT (answer->>'to_table')::int = 12 AND (answer->>'to_seat')::int = 5;
  ASSERT (answer->>'session_moved')::boolean IS TRUE;
  ASSERT (SELECT status FROM commander_seats WHERE id = seat_id) = 'empty';
  ASSERT EXISTS(SELECT FROM commander_seats WHERE game_id = gb AND seat_number = 5 AND status = 'occupied' AND player_name = 'Jordan' AND buyin_amount = 500 AND session_id = sess_id);
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id = room AND table_number = 12 AND seat_number = 5 AND status = 'occupied' AND player_name = 'Jordan');
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id = sess_id AND table_number = 12 AND seat_number = 5);
  ASSERT (SELECT current_players FROM commander_games WHERE id = ga) = 0;
  ASSERT (SELECT current_players FROM commander_games WHERE id = gb) = 1;

  -- Stale replay with new key rejected (player already moved).
  BEGIN
    PERFORM commander_floor_table_change_seat(room, gen_random_uuid(), tc_plan);
    RAISE EXCEPTION 'stale table-change accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL;
  END;

  -- Cross-venue rejected.
  BEGIN
    PERFORM commander_floor_table_change_seat(room + 1, gen_random_uuid(), tc_plan);
    RAISE EXCEPTION 'foreign table-change accepted';
  EXCEPTION WHEN sqlstate 'P0403' THEN NULL;
  END;
END $$;

ROLLBACK;
