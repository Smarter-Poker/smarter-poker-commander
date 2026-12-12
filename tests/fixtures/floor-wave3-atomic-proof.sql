-- Proof for Wave 3 atomic floor RPCs:
--   commander_floor_swap_dealers
--   commander_floor_undo_push
--   commander_floor_table_change_seat
-- Verifies fault-injected full rollback, idempotency receipts, stale-drift 409,
-- 5-minute DB-timestamp undo enforcement (blocking spoofed future push_timestamp),
-- off-duty & legacy table_id IS NULL drift guards, pre-seeded 'empty' physical seat
-- promotion to 'occupied', maintenance/tournament table rejection, room isolation,
-- and 3-table seat/session/count integrity.
BEGIN;

CREATE FUNCTION pg_temp.reject_wave3_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'injected wave3 failure' USING errcode = 'P0199'; END $$;

DO $$
DECLARE
  room int := 93;
  ta uuid := gen_random_uuid();
  tb uuid := gen_random_uuid();
  tc_maint uuid := gen_random_uuid();
  da uuid := gen_random_uuid();
  db uuid := gen_random_uuid();
  dc uuid := gen_random_uuid();
  d_off uuid := gen_random_uuid();
  rot_a uuid;
  rot_b uuid;
  req uuid := gen_random_uuid();
  swap_plan jsonb;
  answer jsonb;
  push_tick timestamptz := now() - interval '60 seconds';
  old_tick timestamptz := now() - interval '20 minutes';
  pushed_rot_a uuid;
  pushed_rot_b uuid;
  legacy_rot uuid;
  undo_plan jsonb;
  ga uuid := gen_random_uuid();
  gb uuid := gen_random_uuid();
  gm uuid := gen_random_uuid();
  seat_id uuid;
  seat2_id uuid;
  sess_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  tc_plan jsonb;
BEGIN
  -- 1) Atomic dealer swap proof (fault rollback, idempotency, stale guard, room scope).
  INSERT INTO commander_tables(id, venue_id, table_number, max_seats, status, mode) VALUES
    (ta, room, 11, 9, 'in_use', 'cash'),
    (tb, room, 12, 9, 'in_use', 'cash'),
    (tc_maint, room, 13, 9, 'maintenance', 'cash');
  INSERT INTO commander_dealers(id, venue_id, is_active, current_status, name) VALUES
    (da, room, true, 'dealing', 'Alice'),
    (db, room, true, 'dealing', 'Bob'),
    (dc, room, true, 'available', 'Carlos'),
    (d_off, room, true, 'off_duty', 'Dana');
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

  answer := commander_floor_swap_dealers(room, req, swap_plan);
  ASSERT answer = commander_floor_swap_dealers(room, req, swap_plan);
  ASSERT answer->'table_a'->>'new_dealer_name' = 'Bob';
  ASSERT answer->'table_b'->>'new_dealer_name' = 'Alice';
  ASSERT (SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = ta AND ended_at IS NULL) = db;
  ASSERT (SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = tb AND ended_at IS NULL) = da;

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

  -- 2) Atomic undo push proof (DB-row 5-minute enforcement, spoofed future push_timestamp rejected,
  --    off-duty dealer rejected, unrelated entered_dealer_id cannot clobber off-duty, legacy table_id IS NULL drift rejected).
  UPDATE commander_dealer_rotations SET ended_at = push_tick WHERE venue_id = room AND ended_at IS NULL;
  INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
    VALUES (room, dc, 'Carlos', ta, 11, old_tick) RETURNING id INTO pushed_rot_a;
  INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
    VALUES (room, da, 'Alice', tb, 12, old_tick) RETURNING id INTO pushed_rot_b;

  undo_plan := jsonb_build_object(
    'push_timestamp', now(),
    'current_rotation_ids', jsonb_build_array(pushed_rot_a, pushed_rot_b),
    'restore_assignments', jsonb_build_array(
      jsonb_build_object('table_id', ta, 'dealer_id', da),
      jsonb_build_object('table_id', tb, 'dealer_id', db)
    ),
    'entered_dealer_id', d_off
  );

  -- Spoofed recent push_timestamp against 20-minute-old DB rotations MUST reject P0409!
  BEGIN
    PERFORM commander_floor_undo_push(room, gen_random_uuid(), undo_plan);
    RAISE EXCEPTION 'spoofed timestamp bypassed 5-min DB bound';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL;
  END;

  -- Future push_timestamp rejected P0400.
  BEGIN
    PERFORM commander_floor_undo_push(room, gen_random_uuid(), undo_plan || jsonb_build_object('push_timestamp', now() + interval '10 minutes'));
    RAISE EXCEPTION 'future timestamp accepted';
  EXCEPTION WHEN sqlstate 'P0400' THEN NULL;
  END;

  -- Now set rotations to real fresh push_tick within 5 minutes.
  UPDATE commander_dealer_rotations SET started_at = push_tick WHERE id IN (pushed_rot_a, pushed_rot_b);
  UPDATE commander_dealers SET current_status = 'dealing', break_started_at = NULL WHERE id IN (dc, da);
  UPDATE commander_dealers SET current_status = 'on_break', break_started_at = push_tick WHERE id = db;
  undo_plan := undo_plan || jsonb_build_object('push_timestamp', push_tick);

  -- Off-duty restored dealer MUST reject P0409.
  UPDATE commander_dealers SET current_status = 'off_duty' WHERE id = db;
  BEGIN
    PERFORM commander_floor_undo_push(room, gen_random_uuid(), undo_plan);
    RAISE EXCEPTION 'off_duty dealer resurrected';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL;
  END;
  UPDATE commander_dealers SET current_status = 'on_break', break_started_at = push_tick WHERE id = db;

  -- Legacy open rotation with table_id IS NULL on table 11 MUST trigger drift rejection P0409.
  INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
    VALUES (room, d_off, 'Dana', NULL, 11, push_tick) RETURNING id INTO legacy_rot;
  BEGIN
    PERFORM commander_floor_undo_push(room, gen_random_uuid(), undo_plan);
    RAISE EXCEPTION 'legacy table_id IS NULL rotation ignored';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL;
  END;
  DELETE FROM commander_dealer_rotations WHERE id = legacy_rot;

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

  -- Successful undo + replay + unrelated entered_dealer_id (d_off) stays off_duty!
  answer := commander_floor_undo_push(room, req, undo_plan);
  ASSERT answer = commander_floor_undo_push(room, req, undo_plan);
  ASSERT (answer->>'restored_count')::int = 2;
  ASSERT (SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = ta AND ended_at IS NULL) = da;
  ASSERT (SELECT dealer_id FROM commander_dealer_rotations WHERE table_id = tb AND ended_at IS NULL) = db;
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id = dc AND current_status = 'available');
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id = d_off AND current_status = 'off_duty');
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id = db AND current_status = 'dealing' AND break_started_at IS NULL);

  -- 3) Atomic table-change seat transfer proof:
  --    - pre-seeded 'empty' source commander_table_seats MUST still write 'occupied' on destination!
  --    - maintenance destination table MUST reject P0409!
  --    - fault rollback, idempotency, 3-table sync, cross-venue rejection.
  INSERT INTO commander_games(id, venue_id, table_id, game_type, stakes, status, max_players, current_players) VALUES
    (ga, room, ta, 'nlh', '1/3', 'running', 9, 2),
    (gb, room, tb, 'nlh', '1/3', 'running', 9, 0),
    (gm, room, tc_maint, 'nlh', '1/3', 'running', 9, 0);
  UPDATE commander_tables SET current_game_id = ga WHERE id = ta;
  UPDATE commander_tables SET current_game_id = gb WHERE id = tb;
  UPDATE commander_tables SET current_game_id = gm WHERE id = tc_maint;

  INSERT INTO commander_table_sessions(id, venue_id, table_number, seat_number, status, member_id, player_name, time_allocated_minutes, amount_paid)
    VALUES (sess_id, room, 11, 3, 'active', member_id, 'Jordan', 120, 20);
  INSERT INTO commander_seats(game_id, seat_number, status, player_id, player_name, seated_at, buyin_amount, session_id)
    VALUES (ga, 3, 'occupied', member_id, 'Jordan', now() - interval '30 minutes', 500, sess_id)
    RETURNING id INTO seat_id;
  -- Seat 4 has a pre-seeded 'empty' row in commander_table_seats (live prod state!).
  INSERT INTO commander_seats(game_id, seat_number, status, player_name, seated_at, buyin_amount)
    VALUES (ga, 4, 'occupied', 'Casey', now() - interval '10 minutes', 300)
    RETURNING id INTO seat2_id;
  INSERT INTO commander_table_seats(venue_id, table_number, seat_number, status, member_id, player_name, seated_at) VALUES
    (room, 11, 3, 'occupied', member_id, 'Jordan', now() - interval '30 minutes'),
    (room, 11, 4, 'empty', NULL, NULL, NULL);

  -- Moving to a maintenance table MUST fail P0409.
  BEGIN
    PERFORM commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
      'source_game_id', ga, 'target_game_id', gm, 'seat_id', seat_id, 'target_seat_number', 1
    ));
    RAISE EXCEPTION 'maintenance table destination accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL;
  END;

  -- Moving Casey (whose source physical row was pre-seeded 'empty') MUST set destination physical status = 'occupied'!
  answer := commander_floor_table_change_seat(room, gen_random_uuid(), jsonb_build_object(
    'source_game_id', ga, 'target_game_id', gb, 'seat_id', seat2_id, 'target_seat_number', 2
  ));
  ASSERT (SELECT status FROM commander_table_seats WHERE venue_id = room AND table_number = 12 AND seat_number = 2) = 'occupied';
  ASSERT (SELECT player_name FROM commander_table_seats WHERE venue_id = room AND table_number = 12 AND seat_number = 2) = 'Casey';

  tc_plan := jsonb_build_object(
    'source_game_id', ga,
    'target_game_id', gb,
    'seat_id', seat_id,
    'source_seat_number', 3,
    'target_seat_number', 5,
    'expected', jsonb_build_object('player_id', member_id, 'player_name', 'Jordan')
  );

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
  ASSERT (SELECT current_players FROM commander_games WHERE id = gb) = 2;

  BEGIN
    PERFORM commander_floor_table_change_seat(room, gen_random_uuid(), tc_plan);
    RAISE EXCEPTION 'stale table-change accepted';
  EXCEPTION WHEN sqlstate 'P0409' THEN NULL;
  END;
  BEGIN
    PERFORM commander_floor_table_change_seat(room + 1, gen_random_uuid(), tc_plan);
    RAISE EXCEPTION 'foreign table-change accepted';
  EXCEPTION WHEN sqlstate 'P0403' THEN NULL;
  END;
END $$;

ROLLBACK;
