-- @live-proof: (SELECT count(*)=3 AND bool_and(has_function_privilege('service_role',oid,'EXECUTE') AND NOT has_function_privilege('anon',oid,'EXECUTE') AND NOT has_function_privilege('authenticated',oid,'EXECUTE')) FROM pg_proc WHERE oid IN (to_regprocedure('public.commander_floor_swap_dealers(integer,uuid,jsonb)'),to_regprocedure('public.commander_floor_undo_push(integer,uuid,jsonb)'),to_regprocedure('public.commander_floor_table_change_seat(integer,uuid,jsonb)')))
--
-- Club Commander Tables & Floor Wave 3 atomic floor RPCs:
--   1. public.commander_floor_swap_dealers(integer, uuid, jsonb)
--      Replaces sequential multi-query JS writes in pages/api/dealers/swap.js with a single
--      transactional swap using the same lock order (tables -> dealers -> rotations) as
--      commander_floor_push and commander_floor_dealer, backed by commander_floor_operation_receipts.
--   2. public.commander_floor_undo_push(integer, uuid, jsonb)
--      Replaces sequential JS writes in pages/api/dealers/undo-push.js with an atomic, strictly
--      5-minute-bounded undo (verified against locked DB rotation timestamps, not caller input
--      alone) that locks tables -> dealers -> rotations, rejects post-push drift (including legacy
--      table_id IS NULL rotations and off-duty dealers) with P0409, and restores prior rotations.
--   3. public.commander_floor_table_change_seat(integer, uuid, jsonb)
--      Upgrades voluntary Table-Change requests (pages/api/floor/table-changes.js) from status-only
--      notes to a real atomic seat transfer locking commander_tables FIRST then commander_games
--      SECOND (matching commander_floor_break / close_cash / allocate to prevent AB/BA deadlocks),
--      preserving 'occupied' physical mirror status across commander_seats, commander_table_seats,
--      commander_table_sessions, and commander_games.current_players.
--
-- Security: SECURITY INVOKER, pinned search_path=public,pg_temp, service_role EXECUTE only.
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION public.commander_floor_swap_dealers(
  p_venue integer,
  p_key uuid,
  p_change jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  answer jsonb;
  t_a_id uuid;
  t_b_id uuid;
  t_a commander_tables%rowtype;
  t_b commander_tables%rowtype;
  rot_a commander_dealer_rotations%rowtype;
  rot_b commander_dealer_rotations%rowtype;
  d_a commander_dealers%rowtype;
  d_b commander_dealers%rowtype;
  exp_rot_a uuid;
  exp_rot_b uuid;
  new_rot_a_id uuid;
  new_rot_b_id uuid;
  actor_id uuid;
  tick timestamptz := clock_timestamp();
BEGIN
  answer := commander_floor_begin(p_venue, p_key, 'swap_dealers', p_change);
  IF answer IS NOT NULL THEN RETURN answer; END IF;

  IF NULLIF(trim(coalesce(p_change->>'table_a_id', '')), '') IS NULL
     OR NULLIF(trim(coalesce(p_change->>'table_b_id', '')), '') IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Two valid table IDs are required.';
  END IF;

  t_a_id := (p_change->>'table_a_id')::uuid;
  t_b_id := (p_change->>'table_b_id')::uuid;
  IF t_a_id = t_b_id THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Choose two different tables to swap.';
  END IF;

  IF NULLIF(trim(coalesce(p_change->>'expected_rotation_a_id', '')), '') IS NOT NULL THEN
    exp_rot_a := (p_change->>'expected_rotation_a_id')::uuid;
  END IF;
  IF NULLIF(trim(coalesce(p_change->>'expected_rotation_b_id', '')), '') IS NOT NULL THEN
    exp_rot_b := (p_change->>'expected_rotation_b_id')::uuid;
  END IF;
  IF NULLIF(trim(coalesce(p_change->>'actor', '')), '') IS NOT NULL THEN
    actor_id := (p_change->>'actor')::uuid;
  END IF;

  -- Lock order matching commander_floor_push & commander_floor_dealer: tables -> dealers -> rotations.
  PERFORM id FROM commander_tables
    WHERE venue_id = p_venue AND id IN (t_a_id, t_b_id)
    ORDER BY id FOR UPDATE;

  SELECT * INTO t_a FROM commander_tables WHERE venue_id = p_venue AND id = t_a_id;
  SELECT * INTO t_b FROM commander_tables WHERE venue_id = p_venue AND id = t_b_id;
  IF t_a.id IS NULL OR t_b.id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0404', message = 'One or both tables were not found in this room.';
  END IF;

  PERFORM id FROM commander_dealers
    WHERE venue_id = p_venue AND is_active IS NOT FALSE
    ORDER BY id FOR UPDATE;

  PERFORM id FROM commander_dealer_rotations
    WHERE venue_id = p_venue AND ended_at IS NULL
    ORDER BY id FOR UPDATE;

  SELECT * INTO rot_a FROM commander_dealer_rotations
    WHERE venue_id = p_venue AND ended_at IS NULL
      AND (table_id = t_a.id OR (table_id IS NULL AND table_number = t_a.table_number))
    ORDER BY started_at DESC NULLS LAST, id DESC LIMIT 1;

  SELECT * INTO rot_b FROM commander_dealer_rotations
    WHERE venue_id = p_venue AND ended_at IS NULL
      AND (table_id = t_b.id OR (table_id IS NULL AND table_number = t_b.table_number))
    ORDER BY started_at DESC NULLS LAST, id DESC LIMIT 1;

  IF rot_a.id IS NULL OR rot_b.id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Both tables must have an active dealer assigned before swapping.';
  END IF;

  IF (exp_rot_a IS NOT NULL AND rot_a.id IS DISTINCT FROM exp_rot_a)
     OR (exp_rot_b IS NOT NULL AND rot_b.id IS DISTINCT FROM exp_rot_b) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Active dealer assignments changed. Refresh and review the swap.';
  END IF;

  IF rot_a.dealer_id IS NULL OR rot_b.dealer_id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Both tables must have valid assigned dealers.';
  END IF;

  IF rot_a.dealer_id = rot_b.dealer_id THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Both tables already have the same dealer assigned.';
  END IF;

  SELECT * INTO d_a FROM commander_dealers
    WHERE venue_id = p_venue AND id = rot_a.dealer_id AND is_active IS NOT FALSE AND current_status IS DISTINCT FROM 'off_duty';
  SELECT * INTO d_b FROM commander_dealers
    WHERE venue_id = p_venue AND id = rot_b.dealer_id AND is_active IS NOT FALSE AND current_status IS DISTINCT FROM 'off_duty';
  IF d_a.id IS NULL OR d_b.id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both assigned dealers are no longer active in this room.';
  END IF;

  -- Close both active rotations BEFORE inserting swapped rows (respects unique open-dealer index).
  UPDATE commander_dealer_rotations
    SET ended_at = tick
    WHERE venue_id = p_venue AND id IN (rot_a.id, rot_b.id) AND ended_at IS NULL;

  INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
    VALUES (p_venue, d_b.id, d_b.name, t_a.id, t_a.table_number, tick)
    RETURNING id INTO new_rot_a_id;

  INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
    VALUES (p_venue, d_a.id, d_a.name, t_b.id, t_b.table_number, tick)
    RETURNING id INTO new_rot_b_id;

  UPDATE commander_dealers
    SET current_status = 'dealing', break_started_at = NULL
    WHERE venue_id = p_venue AND id IN (d_a.id, d_b.id);

  answer := jsonb_build_object(
    'message', format('Swapped %s And %s Between Table %s And Table %s', d_a.name, d_b.name, t_a.table_number, t_b.table_number),
    'swapped_at', tick,
    'table_a', jsonb_build_object(
      'id', t_a.id,
      'table_number', t_a.table_number,
      'previous_dealer_id', d_a.id,
      'previous_dealer_name', d_a.name,
      'new_dealer_id', d_b.id,
      'new_dealer_name', d_b.name,
      'new_rotation_id', new_rot_a_id
    ),
    'table_b', jsonb_build_object(
      'id', t_b.id,
      'table_number', t_b.table_number,
      'previous_dealer_id', d_b.id,
      'previous_dealer_name', d_b.name,
      'new_dealer_id', d_a.id,
      'new_dealer_name', d_a.name,
      'new_rotation_id', new_rot_b_id
    )
  );

  INSERT INTO commander_activity_log(venue_id, event_type, message, metadata, actor_id)
    VALUES (p_venue, 'dealer_swap', answer->>'message', answer, actor_id);

  UPDATE commander_floor_operation_receipts
    SET result = answer
    WHERE venue_id = p_venue AND request_id = p_key;

  RETURN answer;
END $$;

CREATE OR REPLACE FUNCTION public.commander_floor_undo_push(
  p_venue integer,
  p_key uuid,
  p_change jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  answer jsonb;
  push_ts timestamptz;
  max_age integer := least(greatest(coalesce((p_change->>'max_age_seconds')::integer, 300), 1), 300);
  curr_ids uuid[] := ARRAY[]::uuid[];
  restore_table_ids uuid[] := ARRAY[]::uuid[];
  restore_table_numbers integer[] := ARRAY[]::integer[];
  restore_dealer_ids uuid[] := ARRAY[]::uuid[];
  displaced_dealer_ids uuid[] := ARRAY[]::uuid[];
  entry jsonb;
  tbl commander_tables%rowtype;
  dlr commander_dealers%rowtype;
  new_rot_id uuid;
  restored jsonb := '[]'::jsonb;
  actor_id uuid;
  open_match_count integer;
  fresh_open_count integer;
  tick timestamptz := clock_timestamp();
BEGIN
  answer := commander_floor_begin(p_venue, p_key, 'undo_push', p_change);
  IF answer IS NOT NULL THEN RETURN answer; END IF;

  IF NULLIF(trim(coalesce(p_change->>'push_timestamp', '')), '') IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Push timestamp is required.';
  END IF;
  push_ts := (p_change->>'push_timestamp')::timestamptz;

  IF push_ts > tick + interval '60 seconds' THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Push timestamp cannot be in the future.';
  END IF;

  IF tick - push_ts > make_interval(secs => max_age) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Undo window expired. Only pushes within the last 5 minutes can be undone.';
  END IF;

  IF p_change->'restore_assignments' IS NULL
     OR jsonb_typeof(p_change->'restore_assignments') <> 'array'
     OR jsonb_array_length(p_change->'restore_assignments') = 0 THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'At least one prior dealer assignment is required to undo.';
  END IF;

  IF p_change->'current_rotation_ids' IS NOT NULL AND jsonb_typeof(p_change->'current_rotation_ids') = 'array' THEN
    SELECT coalesce(array_agg(DISTINCT value::uuid), ARRAY[]::uuid[])
      INTO curr_ids
      FROM jsonb_array_elements_text(p_change->'current_rotation_ids') AS value;
  END IF;

  IF NULLIF(trim(coalesce(p_change->>'actor', '')), '') IS NOT NULL THEN
    actor_id := (p_change->>'actor')::uuid;
  END IF;

  -- Validate uniqueness of restore tables & dealers up front.
  FOR entry IN SELECT value FROM jsonb_array_elements(p_change->'restore_assignments') LOOP
    IF NULLIF(trim(coalesce(entry->>'table_id', '')), '') IS NULL
       OR NULLIF(trim(coalesce(entry->>'dealer_id', '')), '') IS NULL THEN
      RAISE EXCEPTION USING errcode = 'P0400', message = 'Each restored assignment requires a table and dealer.';
    END IF;
    IF (entry->>'table_id')::uuid = ANY(restore_table_ids) THEN
      RAISE EXCEPTION USING errcode = 'P0400', message = 'Duplicate table in undo plan.';
    END IF;
    IF (entry->>'dealer_id')::uuid = ANY(restore_dealer_ids) THEN
      RAISE EXCEPTION USING errcode = 'P0400', message = 'Duplicate dealer in undo plan.';
    END IF;
    restore_table_ids := array_append(restore_table_ids, (entry->>'table_id')::uuid);
    restore_dealer_ids := array_append(restore_dealer_ids, (entry->>'dealer_id')::uuid);
  END LOOP;

  -- Lock order matching commander_floor_push & commander_floor_dealer: tables -> dealers -> rotations.
  PERFORM id FROM commander_tables WHERE venue_id = p_venue ORDER BY id FOR UPDATE;
  PERFORM id FROM commander_dealers WHERE venue_id = p_venue ORDER BY id FOR UPDATE;
  PERFORM id FROM commander_dealer_rotations WHERE venue_id = p_venue AND ended_at IS NULL ORDER BY id FOR UPDATE;

  -- Verify all target tables and dealers exist in this room (and collect table_numbers for legacy drift check).
  FOR entry IN SELECT value FROM jsonb_array_elements(p_change->'restore_assignments') ORDER BY value->>'table_id' LOOP
    SELECT * INTO tbl FROM commander_tables WHERE venue_id = p_venue AND id = (entry->>'table_id')::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING errcode = 'P0404', message = 'Table not found in this room.';
    END IF;
    restore_table_numbers := array_append(restore_table_numbers, tbl.table_number);

    SELECT * INTO dlr FROM commander_dealers
      WHERE venue_id = p_venue AND id = (entry->>'dealer_id')::uuid
        AND is_active IS NOT FALSE
        AND current_status IS DISTINCT FROM 'off_duty';
    IF NOT FOUND THEN
      RAISE EXCEPTION USING errcode = 'P0409', message = 'A dealer in the prior push is no longer active.';
    END IF;
  END LOOP;

  -- Enforce 5-minute undo bound directly against locked DB rotation timestamps (never trust caller push_timestamp alone).
  IF cardinality(curr_ids) > 0 THEN
    SELECT count(*) INTO open_match_count
      FROM commander_dealer_rotations
      WHERE venue_id = p_venue AND ended_at IS NULL AND id = ANY(curr_ids);
    IF open_match_count <> cardinality(curr_ids) THEN
      RAISE EXCEPTION USING errcode = 'P0409', message = 'Dealer assignments changed after the push. Refresh before undoing.';
    END IF;

    SELECT count(*) INTO fresh_open_count
      FROM commander_dealer_rotations
      WHERE venue_id = p_venue AND ended_at IS NULL AND id = ANY(curr_ids)
        AND started_at IS NOT NULL
        AND started_at <= tick + interval '60 seconds'
        AND tick - started_at <= make_interval(secs => max_age);
    IF fresh_open_count <> cardinality(curr_ids) THEN
      RAISE EXCEPTION USING errcode = 'P0409', message = 'Undo window expired. Only pushes within the last 5 minutes can be undone.';
    END IF;

    SELECT coalesce(array_agg(DISTINCT dealer_id), ARRAY[]::uuid[])
      INTO displaced_dealer_ids
      FROM commander_dealer_rotations
      WHERE venue_id = p_venue AND id = ANY(curr_ids) AND dealer_id IS NOT NULL;
  ELSE
    -- Single-table push-to-break (no new open rotations created): verify a recently ended rotation exists
    -- within max_age for every restored (table_id/table_number, dealer_id) pair.
    FOR entry IN SELECT value FROM jsonb_array_elements(p_change->'restore_assignments') ORDER BY value->>'table_id' LOOP
      SELECT * INTO STRICT tbl FROM commander_tables WHERE venue_id = p_venue AND id = (entry->>'table_id')::uuid;
      IF NOT EXISTS (
        SELECT 1 FROM commander_dealer_rotations
        WHERE venue_id = p_venue
          AND dealer_id = (entry->>'dealer_id')::uuid
          AND (table_id = tbl.id OR (table_id IS NULL AND table_number = tbl.table_number))
          AND ended_at IS NOT NULL
          AND ended_at <= tick + interval '60 seconds'
          AND tick - ended_at <= make_interval(secs => max_age)
      ) THEN
        RAISE EXCEPTION USING errcode = 'P0409', message = 'Undo window expired. Only pushes within the last 5 minutes can be undone.';
      END IF;
    END LOOP;
  END IF;

  -- Reject if any involved table (including legacy table_id IS NULL rows) or dealer holds a DIFFERENT open rotation.
  IF EXISTS (
    SELECT 1 FROM commander_dealer_rotations
    WHERE venue_id = p_venue AND ended_at IS NULL
      AND (
        table_id = ANY(restore_table_ids)
        OR (table_id IS NULL AND table_number = ANY(restore_table_numbers))
        OR dealer_id = ANY(restore_dealer_ids)
      )
      AND NOT (id = ANY(curr_ids))
  ) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'A table or dealer was reassigned after the push. Refresh before undoing.';
  END IF;

  -- Close all open rotations created by the push first.
  IF cardinality(curr_ids) > 0 THEN
    UPDATE commander_dealer_rotations
      SET ended_at = tick
      WHERE venue_id = p_venue AND id = ANY(curr_ids) AND ended_at IS NULL;
  END IF;

  -- Re-open the prior table assignments deterministically.
  FOR entry IN SELECT value FROM jsonb_array_elements(p_change->'restore_assignments') ORDER BY value->>'table_id' LOOP
    SELECT * INTO STRICT tbl FROM commander_tables WHERE venue_id = p_venue AND id = (entry->>'table_id')::uuid;
    SELECT * INTO STRICT dlr FROM commander_dealers WHERE venue_id = p_venue AND id = (entry->>'dealer_id')::uuid;

    INSERT INTO commander_dealer_rotations(venue_id, dealer_id, dealer_name, table_id, table_number, started_at)
      VALUES (p_venue, dlr.id, dlr.name, tbl.id, tbl.table_number, tick)
      RETURNING id INTO new_rot_id;

    UPDATE commander_dealers
      SET current_status = 'dealing', break_started_at = NULL
      WHERE venue_id = p_venue AND id = dlr.id;

    restored := restored || jsonb_build_array(jsonb_build_object(
      'table_id', tbl.id,
      'table_number', tbl.table_number,
      'dealer_id', dlr.id,
      'dealer_name', dlr.name,
      'rotation_id', new_rot_id
    ));
  END LOOP;

  -- Only return dealers actually displaced from closed curr_ids (who are active, not off_duty,
  -- not in restore_dealer_ids, and hold no other open rotation) to available.
  IF cardinality(displaced_dealer_ids) > 0 THEN
    UPDATE commander_dealers
      SET current_status = 'available', break_started_at = NULL
      WHERE venue_id = p_venue
        AND id = ANY(displaced_dealer_ids)
        AND NOT (id = ANY(restore_dealer_ids))
        AND is_active IS NOT FALSE
        AND current_status IS DISTINCT FROM 'off_duty'
        AND NOT EXISTS (
          SELECT 1 FROM commander_dealer_rotations r
          WHERE r.venue_id = p_venue AND r.dealer_id = commander_dealers.id AND r.ended_at IS NULL
        );
  END IF;

  answer := jsonb_build_object(
    'message', format('Undid Last Push And Restored %s Dealer Assignment%s', jsonb_array_length(restored), CASE WHEN jsonb_array_length(restored) = 1 THEN '' ELSE 's' END),
    'undone_at', tick,
    'restored_count', jsonb_array_length(restored),
    'restored', restored
  );

  INSERT INTO commander_activity_log(venue_id, event_type, message, metadata, actor_id)
    VALUES (p_venue, 'dealer_push_undo', answer->>'message', answer, actor_id);

  UPDATE commander_floor_operation_receipts
    SET result = answer
    WHERE venue_id = p_venue AND request_id = p_key;

  RETURN answer;
END $$;

CREATE OR REPLACE FUNCTION public.commander_floor_table_change_seat(
  p_venue integer,
  p_key uuid,
  p_change jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  answer jsonb;
  src_id uuid;
  dst_id uuid;
  orig_src_table_id uuid;
  orig_dst_table_id uuid;
  src_tbl commander_tables%rowtype;
  dst_tbl commander_tables%rowtype;
  src commander_games%rowtype;
  dst commander_games%rowtype;
  player commander_seats%rowtype;
  physical commander_table_seats%rowtype;
  physical_active boolean := false;
  source_session commander_table_sessions%rowtype;
  session_count integer;
  src_num integer;
  dst_num integer;
  cap integer;
  dest integer := (p_change->>'target_seat_number')::integer;
  actor_id uuid;
  tick timestamptz := clock_timestamp();
  src_count integer;
  dst_count integer;
BEGIN
  answer := commander_floor_begin(p_venue, p_key, 'table_change', p_change);
  IF answer IS NOT NULL THEN RETURN answer; END IF;

  IF NULLIF(trim(coalesce(p_change->>'source_game_id', '')), '') IS NULL
     OR NULLIF(trim(coalesce(p_change->>'target_game_id', '')), '') IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Source and target games are required.';
  END IF;

  src_id := (p_change->>'source_game_id')::uuid;
  dst_id := (p_change->>'target_game_id')::uuid;
  IF src_id = dst_id THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Choose a different destination table.';
  END IF;
  IF NULLIF(trim(coalesce(p_change->>'actor', '')), '') IS NOT NULL THEN
    actor_id := (p_change->>'actor')::uuid;
  END IF;

  -- Discover table IDs unlocked first, then lock commander_tables FIRST and commander_games SECOND
  -- (matching commander_floor_break, commander_floor_close_cash, and commander_floor_allocate
  -- to eliminate AB/BA deadlock risk).
  SELECT table_id INTO orig_src_table_id FROM commander_games WHERE venue_id = p_venue AND id = src_id;
  SELECT table_id INTO orig_dst_table_id FROM commander_games WHERE venue_id = p_venue AND id = dst_id;
  IF orig_src_table_id IS NULL OR orig_dst_table_id IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM commander_games WHERE venue_id = p_venue AND id = src_id)
       OR NOT EXISTS (SELECT 1 FROM commander_games WHERE venue_id = p_venue AND id = dst_id) THEN
      RAISE EXCEPTION USING errcode = 'P0403', message = 'Game is outside this room.';
    END IF;
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both games are not assigned to an active table.';
  END IF;
  IF orig_src_table_id = orig_dst_table_id THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Choose a different destination table.';
  END IF;

  PERFORM id FROM commander_tables
    WHERE venue_id = p_venue AND id IN (orig_src_table_id, orig_dst_table_id)
    ORDER BY id FOR UPDATE;

  PERFORM id FROM commander_games
    WHERE venue_id = p_venue AND id IN (src_id, dst_id)
    ORDER BY id FOR UPDATE;

  SELECT * INTO src FROM commander_games WHERE venue_id = p_venue AND id = src_id;
  SELECT * INTO dst FROM commander_games WHERE venue_id = p_venue AND id = dst_id;
  IF src.id IS NULL OR dst.id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0403', message = 'Game is outside this room.';
  END IF;
  IF src.status NOT IN ('waiting', 'running') OR dst.status NOT IN ('waiting', 'running') THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both games are no longer active.';
  END IF;
  IF src.table_id IS DISTINCT FROM orig_src_table_id OR dst.table_id IS DISTINCT FROM orig_dst_table_id THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Table assignment changed. Refresh and review the transfer.';
  END IF;

  SELECT * INTO src_tbl FROM commander_tables WHERE venue_id = p_venue AND id = src.table_id;
  SELECT * INTO dst_tbl FROM commander_tables WHERE venue_id = p_venue AND id = dst.table_id;
  IF src_tbl.id IS NULL OR dst_tbl.id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0404', message = 'Table not found in this room.';
  END IF;
  IF dst_tbl.status IN ('maintenance', 'reserved', 'closed')
     OR dst_tbl.mode = 'tournament'
     OR (dst_tbl.current_game_id IS NOT NULL AND dst_tbl.current_game_id IS DISTINCT FROM dst.id)
     OR (src_tbl.current_game_id IS NOT NULL AND src_tbl.current_game_id IS DISTINCT FROM src.id) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both tables are unavailable for a table change.';
  END IF;

  src_num := src_tbl.table_number;
  dst_num := dst_tbl.table_number;
  cap := least(coalesce(dst_tbl.max_seats, 10), coalesce(dst.max_players, 9), 10);

  SELECT * INTO player FROM commander_seats
    WHERE game_id = src.id AND status IN ('occupied', 'away')
      AND (NULLIF(trim(coalesce(p_change->>'seat_id', '')), '') IS NULL OR id = (p_change->>'seat_id')::uuid)
      AND (p_change->>'source_seat_number' IS NULL OR seat_number = (p_change->>'source_seat_number')::integer)
    ORDER BY seated_at NULLS LAST, created_at, id LIMIT 1 FOR UPDATE;

  IF NOT FOUND OR (p_change ? 'expected' AND (
      (p_change->'expected'->>'seated_at' IS NOT NULL AND (p_change->'expected'->>'seated_at')::timestamptz IS DISTINCT FROM player.seated_at)
      OR (p_change->'expected'->>'player_id' IS NOT NULL AND p_change->'expected'->>'player_id' IS DISTINCT FROM player.player_id::text)
      OR (p_change->'expected'->>'player_name' IS NOT NULL AND lower(trim(p_change->'expected'->>'player_name')) IS DISTINCT FROM lower(trim(player.player_name)))
  )) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The selected player changed. Refresh and review the transfer.';
  END IF;

  SELECT * INTO physical FROM commander_table_seats
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number FOR UPDATE;
  IF physical.status IS NOT NULL AND physical.status NOT IN ('empty', 'occupied', 'away') THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The source seat is held. Review the physical table.';
  END IF;
  physical_active := (physical.status IN ('occupied', 'away'));
  IF physical_active AND physical.player_name IS NOT NULL
     AND lower(trim(physical.player_name)) IS DISTINCT FROM lower(trim(player.player_name)) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The physical seat occupant changed.';
  END IF;

  PERFORM id FROM commander_table_sessions
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number
      AND status IN ('active', 'paused', 'meal_break')
    ORDER BY id FOR UPDATE;

  SELECT count(*) INTO session_count FROM commander_table_sessions
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number
      AND status IN ('active', 'paused', 'meal_break');
  IF session_count > 1 THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Multiple sessions are assigned to the source seat.';
  END IF;

  SELECT * INTO source_session FROM commander_table_sessions
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number
      AND status IN ('active', 'paused', 'meal_break');
  IF (player.session_id IS NOT NULL AND player.session_id IS DISTINCT FROM source_session.id) OR
     (source_session.id IS NOT NULL AND (
       (physical_active AND physical.member_id IS NOT NULL AND source_session.member_id IS NOT NULL AND physical.member_id <> source_session.member_id) OR
       (source_session.player_name IS NOT NULL AND lower(trim(source_session.player_name)) IS DISTINCT FROM lower(trim(player.player_name))) OR
       (source_session.player_name IS NULL AND player.session_id IS NULL AND
         (NOT physical_active OR physical.member_id IS NULL OR physical.member_id IS DISTINCT FROM source_session.member_id))
     )) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The source session belongs to a different or unverified player.';
  END IF;

  IF dest IS NULL THEN
    SELECT n INTO dest FROM generate_series(1, cap) n
      WHERE NOT EXISTS (SELECT FROM commander_seats WHERE game_id = dst.id AND seat_number = n AND status <> 'empty')
        AND NOT EXISTS (SELECT FROM commander_table_seats WHERE venue_id = p_venue AND table_number = dst_num AND seat_number = n AND status <> 'empty')
        AND NOT EXISTS (SELECT FROM commander_table_sessions WHERE venue_id = p_venue AND table_number = dst_num AND seat_number = n AND status IN ('active', 'paused', 'meal_break'))
      ORDER BY n LIMIT 1;
  END IF;
  IF dest IS NULL OR dest NOT BETWEEN 1 AND cap THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Choose an open destination seat.';
  END IF;

  INSERT INTO commander_seats(game_id, seat_number, status, player_id, player_name, seated_at, buyin_amount, session_id, away_since)
    VALUES (dst.id, dest, player.status, player.player_id, player.player_name, tick, player.buyin_amount, coalesce(player.session_id, source_session.id), player.away_since)
    ON CONFLICT (game_id, seat_number) DO UPDATE SET
      status = excluded.status,
      player_id = excluded.player_id,
      player_name = excluded.player_name,
      seated_at = tick,
      buyin_amount = excluded.buyin_amount,
      session_id = excluded.session_id,
      away_since = excluded.away_since
    WHERE commander_seats.status = 'empty';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The destination seat is no longer open.';
  END IF;

  -- Always write status = 'occupied' to commander_table_seats (matching commander_floor_move and
  -- preserving away_status/away_since/missed_blinds under trg_commander_table_seat_clears_away_state
  -- as well as commander_record_reward_seat). Never carry stale fields from an 'empty' physical row.
  INSERT INTO commander_table_seats(venue_id, table_number, seat_number, status, member_id, player_name, seated_at, away_status, away_since, missed_blinds)
    VALUES (
      p_venue,
      dst_num,
      dest,
      'occupied',
      coalesce(CASE WHEN physical_active THEN physical.member_id END, source_session.member_id),
      player.player_name,
      tick,
      CASE WHEN physical_active THEN physical.away_status ELSE NULL END,
      CASE WHEN physical_active THEN physical.away_since ELSE player.away_since END,
      CASE WHEN physical_active THEN coalesce(physical.missed_blinds, 0) ELSE 0 END
    )
    ON CONFLICT (venue_id, table_number, seat_number) DO UPDATE SET
      status = 'occupied',
      member_id = excluded.member_id,
      player_name = excluded.player_name,
      seated_at = tick,
      away_since = excluded.away_since,
      away_status = excluded.away_status,
      missed_blinds = excluded.missed_blinds
    WHERE commander_table_seats.status = 'empty';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The physical destination seat is no longer open.';
  END IF;

  IF EXISTS (
    SELECT FROM commander_table_sessions
    WHERE venue_id = p_venue AND table_number = dst_num AND seat_number = dest
      AND status IN ('active', 'paused', 'meal_break')
  ) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The destination seat already has a live session.';
  END IF;

  UPDATE commander_seats
    SET status = 'empty', player_id = NULL, player_name = NULL, seated_at = NULL,
        buyin_amount = NULL, session_id = NULL, away_since = NULL
    WHERE id = player.id;

  UPDATE commander_table_seats
    SET status = 'empty', player_name = NULL, member_id = NULL, seated_at = NULL,
        away_since = NULL, away_status = NULL, missed_blinds = 0
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number;

  IF source_session.id IS NOT NULL THEN
    UPDATE commander_table_sessions
      SET table_number = dst_num, seat_number = dest, updated_at = tick
      WHERE venue_id = p_venue AND id = source_session.id;
  END IF;

  WITH occupied AS (
    SELECT g.table_id, s.seat_number FROM commander_games g JOIN commander_seats s ON s.game_id = g.id
      WHERE g.id IN (src.id, dst.id) AND s.status IN ('occupied', 'away')
    UNION SELECT t.id, s.seat_number FROM commander_tables t JOIN commander_table_seats s USING (venue_id, table_number)
      WHERE t.id IN (src.table_id, dst.table_id) AND s.status IN ('occupied', 'away')
    UNION SELECT t.id, s.seat_number FROM commander_tables t JOIN commander_table_sessions s USING (venue_id, table_number)
      WHERE t.id IN (src.table_id, dst.table_id) AND s.status IN ('active', 'paused', 'meal_break')
  )
  SELECT count(*) FILTER (WHERE table_id = src.table_id),
         count(*) FILTER (WHERE table_id = dst.table_id)
    INTO src_count, dst_count
    FROM occupied WHERE seat_number IS NOT NULL;

  IF coalesce(src.current_players, 0) - 1 > src_count OR coalesce(dst.current_players, 0) + 1 > dst_count THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The player count does not match the seat records. Review the tables before moving.';
  END IF;

  UPDATE commander_games SET current_players = src_count WHERE id = src.id;
  UPDATE commander_games
    SET current_players = dst_count,
        status = 'running',
        started_at = CASE WHEN status = 'waiting' THEN tick ELSE started_at END
    WHERE id = dst.id;

  answer := jsonb_build_object(
    'from_table', src_num,
    'from_seat', player.seat_number,
    'to_table', dst_num,
    'to_seat', dest,
    'player_name', player.player_name,
    'player_id', player.player_id,
    'source_players', src_count,
    'target_players', dst_count,
    'session_moved', (source_session.id IS NOT NULL),
    'message', format('%s Moved From Table %s Seat %s To Table %s Seat %s', player.player_name, src_num, player.seat_number, dst_num, dest)
  );

  INSERT INTO commander_activity_log(venue_id, event_type, message, metadata, actor_id)
    VALUES (p_venue, 'table_change_transfer', answer->>'message', answer, actor_id);

  UPDATE commander_floor_operation_receipts
    SET result = answer
    WHERE venue_id = p_venue AND request_id = p_key;

  RETURN answer;
END $$;

REVOKE ALL ON FUNCTION
  public.commander_floor_swap_dealers(integer, uuid, jsonb),
  public.commander_floor_undo_push(integer, uuid, jsonb),
  public.commander_floor_table_change_seat(integer, uuid, jsonb)
FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.commander_floor_swap_dealers(integer, uuid, jsonb),
  public.commander_floor_undo_push(integer, uuid, jsonb),
  public.commander_floor_table_change_seat(integer, uuid, jsonb)
TO service_role;

COMMIT;
