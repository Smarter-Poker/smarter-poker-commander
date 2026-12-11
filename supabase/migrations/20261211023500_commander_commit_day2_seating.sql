-- @live-proof: (SELECT count(*)=2 AND bool_and(NOT p.prosecdef AND has_function_privilege('service_role',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND NOT has_function_privilege('anon',p.oid,'EXECUTE')) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.commander_commit_day2_seating(uuid,integer,text,uuid[],jsonb,jsonb,jsonb,uuid)'),to_regprocedure('public.commander_clear_owned_cash_table(integer,uuid,uuid,timestamptz)')))
BEGIN;
SET LOCAL lock_timeout = '2s';

-- A Day 2 seating batch owns the target, its table claims, any existing bag
-- adjustments and new chairs as one transaction. Prize pool pinning remains an
-- independently retryable application step, with unchanged accounting rules.
CREATE FUNCTION public.commander_commit_day2_seating(
  p_tournament_id uuid, p_venue_id integer, p_expected_status text,
  p_source_ids uuid[], p_source_entries jsonb, p_entries jsonb, p_updates jsonb, p_actor_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  target public.commander_tournaments%ROWTYPE;
  room_table public.commander_tables%ROWTYPE;
  requested_tables integer;
  locked_tables integer := 0;
  stack_count integer := 0;
  claimed jsonb := '[]'::jsonb;
  inserted jsonb;
  actual_sources jsonb;
  expected_sources jsonb;
BEGIN
  IF p_source_ids IS NULL OR jsonb_typeof(p_source_entries) IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_entries) IS DISTINCT FROM 'array' OR jsonb_typeof(p_updates) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'INVALID_DAY2_BATCH' USING ERRCODE = '22023';
  END IF;

  -- Serialize with starts and the single-seat claim RPC. Source tournament
  -- locks also prevent new referencing entries under the tournament FK.
  PERFORM t.id FROM public.commander_tournaments t WHERE t.venue_id = p_venue_id
    AND (t.id = p_tournament_id OR t.id = ANY(p_source_ids))
    ORDER BY t.id FOR UPDATE;
  SELECT * INTO target FROM public.commander_tournaments
  WHERE id = p_tournament_id AND venue_id = p_venue_id;
  IF NOT FOUND OR target.status IS DISTINCT FROM p_expected_status OR target.status IS NULL
    OR target.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'DAY2_CHANGED' USING ERRCODE = '40001';
  END IF;

  -- Keep the route's existing source-eligibility rule, including unlinked flights.
  IF EXISTS (
    SELECT 1 FROM unnest(p_source_ids) AS input(id)
    LEFT JOIN public.commander_tournaments source ON source.id = input.id
    WHERE source.id IS NULL OR source.id = p_tournament_id
      OR source.venue_id IS DISTINCT FROM p_venue_id OR source.is_multi_day IS NOT TRUE
      OR (source.parent_tournament_id IS NOT NULL AND source.parent_tournament_id <> p_tournament_id)
  ) THEN
    RAISE EXCEPTION 'FLIGHT_CHANGED' USING ERRCODE = '40001';
  END IF;

  -- The draw used the source player's current bag and identity. Recheck the
  -- complete surviving field under row locks before touching target state.
  SELECT coalesce(jsonb_agg(to_jsonb(bag) ORDER BY bag.id), '[]'::jsonb) INTO actual_sources
  FROM (
    SELECT e.id, e.tournament_id, e.status, e.current_chips, e.player_id, e.player_name,
      e.player_phone, e.metadata->>'member_id' AS member_id
    FROM public.commander_tournament_entries e
    WHERE e.tournament_id = ANY(p_source_ids)
      AND e.status IN ('registered', 'seated', 'active', 'bagged') AND e.current_chips > 0
    ORDER BY e.id FOR SHARE
  ) AS bag;
  SELECT coalesce(jsonb_agg(bag ORDER BY bag->>'id'), '[]'::jsonb) INTO expected_sources
  FROM jsonb_array_elements(p_source_entries) AS expected(bag);
  IF actual_sources <> expected_sources THEN
    RAISE EXCEPTION 'FLIGHT_CHANGED' USING ERRCODE = '40001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_entries) AS e(id uuid, table_number integer,
      seat_number integer, current_chips integer, player_name text, metadata jsonb)
    WHERE id IS NULL OR table_number IS NULL OR table_number < 1 OR seat_number IS NULL OR seat_number < 1
      OR current_chips IS NULL OR current_chips < 1 OR NULLIF(btrim(player_name), '') IS NULL
      OR jsonb_typeof(metadata) IS DISTINCT FROM 'object'
  ) THEN
    RAISE EXCEPTION 'INVALID_DAY2_ENTRY' USING ERRCODE = '22023';
  END IF;

  SELECT count(DISTINCT e.table_number) INTO requested_tables
  FROM jsonb_to_recordset(p_entries) AS e(table_number integer);

  -- Lock physical tables in a stable order even when different events plan
  -- overlapping batches. Re-read eligibility under that lock.
  FOR room_table IN
    SELECT t.* FROM public.commander_tables t
    WHERE t.venue_id = p_venue_id AND t.table_number IN (
      SELECT e.table_number FROM jsonb_to_recordset(p_entries) AS e(table_number integer)
    )
    ORDER BY t.id FOR UPDATE
  LOOP
    locked_tables := locked_tables + 1;
    IF room_table.status IN ('maintenance', 'reserved', 'closed') OR room_table.current_game_id IS NOT NULL
      OR EXISTS (
        SELECT 1 FROM public.commander_games g
        WHERE g.venue_id = p_venue_id AND g.table_id = room_table.id
          AND g.status IN ('waiting', 'running', 'breaking')
      ) THEN
      RAISE EXCEPTION 'TABLE_CHANGED' USING ERRCODE = '40001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(p_entries) AS e(table_number integer, seat_number integer)
      WHERE e.table_number = room_table.table_number AND e.seat_number > coalesce(room_table.max_seats, 9)
    ) THEN
      RAISE EXCEPTION 'TABLE_CHANGED' USING ERRCODE = '40001';
    END IF;

    IF room_table.tournament_id = p_tournament_id THEN
      CONTINUE;
    END IF;

    IF room_table.tournament_id IS NULL THEN
      IF coalesce(room_table.status, 'available') <> 'available'
        OR (room_table.mode = 'cash' AND room_table.status IS NULL) THEN
        RAISE EXCEPTION 'TABLE_CHANGED' USING ERRCODE = '40001';
      END IF;
    ELSIF NOT (room_table.tournament_id = ANY(p_source_ids)) AND NOT EXISTS (
      SELECT 1 FROM public.commander_tournaments holder
      WHERE holder.id = room_table.tournament_id AND holder.venue_id = p_venue_id
        AND holder.status IN ('completed', 'cancelled')
    ) THEN
      RAISE EXCEPTION 'TABLE_CHANGED' USING ERRCODE = '40001';
    END IF;

    -- A selected source flight can still own a room table, but an
    -- in-play source chair needs to be bagged or cleared before takeover.
    IF room_table.tournament_id = ANY(p_source_ids) AND EXISTS (
      SELECT 1 FROM public.commander_tournament_entries e
      JOIN public.commander_tournaments source ON source.id = e.tournament_id
      WHERE e.tournament_id = room_table.tournament_id AND e.table_number = room_table.table_number
        AND e.seat_number IS NOT NULL AND e.status IN ('registered', 'seated', 'active')
        AND source.status NOT IN ('completed', 'cancelled')
    ) THEN
      RAISE EXCEPTION 'TABLE_CHANGED' USING ERRCODE = '40001';
    END IF;

    UPDATE public.commander_tables
    SET mode = 'tournament', table_purpose = 'tournament', tournament_id = p_tournament_id,
      game_type = NULL, stakes = NULL, status = 'in_use', assigned_at = clock_timestamp(), assigned_by = p_actor_id
    WHERE id = room_table.id;
    claimed := claimed || jsonb_build_array(room_table.table_number);
  END LOOP;

  IF locked_tables <> requested_tables THEN
    RAISE EXCEPTION 'TABLE_CHANGED' USING ERRCODE = '40001';
  END IF;

  IF jsonb_array_length(p_updates) > 0 THEN
    stack_count := public.commander_merge_day2_stacks(p_tournament_id, p_venue_id, p_updates);
  END IF;

  -- Primary and occupied-seat unique constraints remain the final authority.
  -- Any conflict aborts this entire function, including earlier table claims.
  WITH new_entries AS (
    INSERT INTO public.commander_tournament_entries (
      id, tournament_id, player_id, player_name, player_phone, registration_method,
      status, table_number, seat_number, current_chips, metadata
    )
    SELECT e.id, p_tournament_id, e.player_id, e.player_name, e.player_phone, 'app',
      'seated', e.table_number, e.seat_number, e.current_chips, e.metadata
    FROM jsonb_to_recordset(p_entries) AS e(
      id uuid, player_id uuid, player_name text, player_phone text, table_number integer,
      seat_number integer, current_chips integer, metadata jsonb
    ) ORDER BY e.id
    RETURNING id, table_number, seat_number
  )
  SELECT coalesce(jsonb_agg(to_jsonb(new_entries) ORDER BY table_number, seat_number), '[]'::jsonb)
  INTO inserted FROM new_entries;

  RETURN jsonb_build_object('entries', inserted, 'claimed', claimed, 'updated_stacks', stack_count);
END
$$;

REVOKE ALL ON FUNCTION public.commander_commit_day2_seating(uuid,integer,text,uuid[],jsonb,jsonb,jsonb,uuid)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commander_commit_day2_seating(uuid,integer,text,uuid[],jsonb,jsonb,jsonb,uuid)
TO service_role;

-- Cash game close in games/[id] still needs to clear physical seat/session
-- records. Only the game that owns the table under the same lock as Day 2
-- seating may perform that cleanup. The open and allocation RPCs already lock.
CREATE FUNCTION public.commander_clear_owned_cash_table(
  p_venue_id integer, p_table_id uuid, p_game_id uuid, p_closed_at timestamptz
)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  room_table public.commander_tables%ROWTYPE;
BEGIN
  IF p_game_id IS NULL OR p_closed_at IS NULL THEN
    RAISE EXCEPTION 'INVALID_CASH_TABLE_CLEANUP' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO room_table FROM public.commander_tables
    WHERE id = p_table_id AND venue_id = p_venue_id FOR UPDATE;
  IF NOT FOUND OR room_table.current_game_id IS DISTINCT FROM p_game_id
    OR room_table.tournament_id IS NOT NULL OR room_table.mode = 'tournament'
    OR NOT EXISTS (
      SELECT 1 FROM public.commander_games g WHERE g.venue_id = p_venue_id AND g.table_id = p_table_id
        AND g.id = p_game_id AND g.status = 'closed'
    ) THEN
    RETURN false;
  END IF;

  UPDATE public.commander_table_sessions SET status = 'ended', ended_at = p_closed_at
    WHERE venue_id = p_venue_id AND table_number = room_table.table_number
      AND status IN ('active', 'paused', 'meal_break');

  UPDATE public.commander_table_seats SET status = 'empty', player_name = NULL, member_id = NULL, seated_at = NULL
    WHERE venue_id = p_venue_id AND table_number = room_table.table_number;

  UPDATE public.commander_tables SET status = 'available', current_game_id = NULL,
    mode = 'inactive', table_purpose = NULL, game_type = NULL, stakes = NULL
  WHERE id = room_table.id;
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION public.commander_clear_owned_cash_table(integer,uuid,uuid,timestamptz)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commander_clear_owned_cash_table(integer,uuid,uuid,timestamptz)
TO service_role;

COMMIT;
