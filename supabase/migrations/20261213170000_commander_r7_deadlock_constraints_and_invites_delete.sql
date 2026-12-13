-- @live-proof: (to_regprocedure('public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)') IS NOT NULL AND has_function_privilege('service_role','public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)','EXECUTE') AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('public.commander_close_waitlist_interest(integer,text,text,uuid,uuid,boolean)') AND NOT p.prosecdef AND strpos(substr(p.prosrc,strpos(upper(p.prosrc),'BEGIN')),'commander_venue_settings')>0 AND strpos(substr(p.prosrc,strpos(upper(p.prosrc),'BEGIN')),'commander_venue_settings')<strpos(substr(p.prosrc,strpos(upper(p.prosrc),'BEGIN')),'commander_tables')) AND to_regprocedure('public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)') IS NOT NULL AND has_function_privilege('service_role','public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)','EXECUTE') AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)') AND NOT p.prosecdef AND strpos(substr(p.prosrc,strpos(upper(p.prosrc),'BEGIN')),'commander_venue_settings')>0 AND strpos(substr(p.prosrc,strpos(upper(p.prosrc),'BEGIN')),'commander_venue_settings')<strpos(substr(p.prosrc,strpos(upper(p.prosrc),'BEGIN')),'commander_tables')) AND to_regprocedure('public.commander_floor_table_change_seat(integer,uuid,jsonb)') IS NOT NULL AND has_function_privilege('service_role','public.commander_floor_table_change_seat(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_floor_table_change_seat(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_floor_table_change_seat(integer,uuid,jsonb)','EXECUTE') AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('public.commander_floor_table_change_seat(integer,uuid,jsonb)') AND NOT p.prosecdef AND p.prosrc LIKE '%dst_tbl.tournament_id%' AND p.prosrc LIKE '%dst_tbl.table_purpose%' AND p.prosrc LIKE '%src_tbl.tournament_id%' AND p.prosrc LIKE '%src_tbl.table_purpose%') AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_member_invites'::regclass) AND has_table_privilege('service_role','public.commander_member_invites','DELETE') AND NOT has_table_privilege('anon','public.commander_member_invites','SELECT') AND NOT has_table_privilege('authenticated','public.commander_member_invites','SELECT') AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='commander_member_invites' AND indexname='idx_commander_member_invites_venue_created') AND (SELECT count(*)=2 FROM pg_constraint WHERE conrelid='public.commander_member_invites'::regclass AND convalidated AND conname IN ('commander_member_invites_email_nonempty','commander_member_invites_token_hash_len')) AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.commander_member_invites'::regclass AND conname='commander_member_invites_expires_after_created') AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.commander_waitlist_closed_games'::regclass AND convalidated AND conname='commander_waitlist_closed_games_game_key_len'))
--
-- Round 7 DB deadlock elimination, tournament seat-change guard, invite DELETE
-- privilege, and hot index / validated CHECK constraints (2026-12-13):
--   1. P0-1 AB/BA Deadlock Fix (40P01):
--      commander_close_waitlist_interest and commander_tablet_end_cash_game now
--      lock public.commander_venue_settings FOR UPDATE BEFORE locking
--      public.commander_tables and public.commander_games, matching
--      commander_waitlist_open_game in one global acyclic lock order:
--        advisory game lock -> commander_venue_settings -> commander_tables -> commander_games
--   2. P2-4 Tournament Table Guard:
--      commander_floor_table_change_seat rejects both destination and source
--      tournament tables across all three indicators (mode, tournament_id,
--      table_purpose).
--   3. P0-2 DELETE Privilege on public.commander_member_invites:
--      Grants DELETE to service_role while keeping PUBLIC/anon/authenticated
--      completely revoked and RLS enabled.
--   4. P2-1 Hot Index & Validated Constraints:
--      Adds idx_commander_member_invites_venue_created and idempotent NOT VALID
--      + VALIDATE CHECK constraints on commander_member_invites and
--      commander_waitlist_closed_games.
--      Note: No FK from commander_waitlist_closed_games(venue_id) to
--      poker_venues(id) is added because clean-room floor fixtures intentionally
--      close waitlists on synthetic venues absent from poker_venues (and
--      floor-operations-schema.sql defines poker_venues without a PK).
BEGIN;
SET LOCAL lock_timeout = '2s';

-- ============================================================================
-- 1. P0-1: Acyclic lock order in commander_close_waitlist_interest
-- ============================================================================
CREATE OR REPLACE FUNCTION public.commander_close_waitlist_interest(
  p_venue integer,
  p_game_type text,
  p_stakes text,
  p_staff uuid,
  p_request_id uuid,
  p_keep_if_running boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  k text[] := public.commander_waitlist_game_key(p_game_type, p_stakes);
  answer jsonb;
  signer text;
  owner_id uuid;
  original jsonb;
  remaining jsonb;
  protected boolean;
  game_row record;
  table_row record;
  removed_count int := 0;
  games_closed int := 0;
  tables_cleared int := 0;
BEGIN
  IF p_request_id IS NULL OR k[1] = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0400', MESSAGE = 'Choose a waitlist game.';
  END IF;
  SELECT coalesce(nullif(display_name, ''), role) INTO signer FROM public.commander_staff
    WHERE venue_id = p_venue AND id = p_staff AND is_active IS TRUE FOR SHARE;
  IF NOT FOUND AND p_keep_if_running THEN
    SELECT sub.owner_id INTO owner_id FROM public.commander_subscriptions sub
      WHERE sub.venue_id = p_venue AND sub.owner_id = p_staff
        AND sub.status IN ('active', 'trialing') FOR SHARE;
    IF FOUND THEN signer := 'Owner'; END IF;
  END IF;
  IF signer IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0403', MESSAGE = 'An active staff signer is required.';
  END IF;
  answer := public.commander_floor_begin(p_venue, p_request_id, 'waitlist_close',
    jsonb_build_object('game', k, 'staff_id', p_staff, 'keep_if_running', p_keep_if_running));
  IF answer IS NOT NULL THEN RETURN answer; END IF;
  PERFORM public.commander_waitlist_game_lock(p_venue, p_game_type, p_stakes);

  -- Global acyclic lock order matching commander_waitlist_open_game and
  -- commander_tablet_end_cash_game:
  --   advisory game lock -> commander_venue_settings -> commander_tables -> commander_games
  SELECT coalesce(desk_customization->'gameTypes', '[]'::jsonb) INTO original
    FROM public.commander_venue_settings
    WHERE venue_id = p_venue
    FOR UPDATE;
  original := coalesce(original, '[]'::jsonb);

  -- Lock tables before games, as in the floor RPCs. A matching linked game
  -- owns its table even if the denormalized table label is stale.
  FOR table_row IN SELECT t.* FROM public.commander_tables t WHERE t.venue_id = p_venue
        AND t.tournament_id IS NULL AND t.mode IS DISTINCT FROM 'tournament' AND t.table_purpose IS DISTINCT FROM 'tournament'
        AND (public.commander_waitlist_game_key(t.game_type, t.stakes) = k OR EXISTS (
          SELECT FROM public.commander_games g WHERE g.venue_id = p_venue AND (g.table_id = t.id OR g.id = t.current_game_id)
            AND g.status NOT IN ('closed', 'ended', 'cancelled') AND public.commander_waitlist_game_key(g.game_type, g.stakes) = k))
      ORDER BY t.id FOR UPDATE OF t
  LOOP
    protected := coalesce(table_row.occupied_seats, 0) > 0 OR coalesce(table_row.player_count, 0) > 0 OR
      EXISTS (SELECT FROM public.commander_table_seats s WHERE s.venue_id = p_venue AND s.table_number = table_row.table_number AND s.status <> 'empty') OR
      EXISTS (SELECT FROM public.commander_table_sessions s WHERE s.venue_id = p_venue AND s.table_number = table_row.table_number AND s.status IN ('active', 'paused', 'meal_break')) OR
      (table_row.current_game_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM public.commander_games cg WHERE cg.venue_id = p_venue AND cg.id = table_row.current_game_id
          AND public.commander_waitlist_game_key(cg.game_type, cg.stakes) = k));
    EXIT WHEN protected;
  END LOOP;
  IF NOT coalesce(protected, false) THEN
    FOR game_row IN SELECT g.* FROM public.commander_games g LEFT JOIN public.commander_tables t ON t.id = g.table_id AND t.venue_id = p_venue
        WHERE g.venue_id = p_venue AND to_jsonb(g)->>'tournament_id' IS NULL AND public.commander_waitlist_game_key(g.game_type, g.stakes) = k
          AND g.status NOT IN ('closed', 'ended', 'cancelled') AND (g.table_id IS NULL OR (
            t.id IS NOT NULL AND t.tournament_id IS NULL AND t.mode IS DISTINCT FROM 'tournament' AND t.table_purpose IS DISTINCT FROM 'tournament'))
        ORDER BY g.id FOR UPDATE OF g
    LOOP
      protected := p_keep_if_running OR game_row.status <> 'waiting' OR game_row.started_at IS NOT NULL OR coalesce(game_row.current_players, 0) > 0 OR
        EXISTS (SELECT FROM public.commander_seats s WHERE s.game_id = game_row.id AND s.status <> 'empty');
      EXIT WHEN protected;
    END LOOP;
  END IF;
  IF protected THEN
    IF NOT p_keep_if_running THEN
      RAISE EXCEPTION USING ERRCODE = 'P0409', MESSAGE = 'End the running game on the dealer tablet before closing this waitlist.', DETAIL = 'GAME_IN_PLAY';
    END IF;
    answer := jsonb_build_object('kept_running', true, 'removed_count', 0, 'game_types', original);
  ELSE
    FOR game_row IN SELECT g.id FROM public.commander_games g LEFT JOIN public.commander_tables t ON t.id = g.table_id AND t.venue_id = p_venue
        WHERE g.venue_id = p_venue AND to_jsonb(g)->>'tournament_id' IS NULL AND public.commander_waitlist_game_key(g.game_type, g.stakes) = k AND g.status = 'waiting'
          AND (g.table_id IS NULL OR (t.id IS NOT NULL AND t.tournament_id IS NULL AND t.mode IS DISTINCT FROM 'tournament' AND t.table_purpose IS DISTINCT FROM 'tournament'))
        ORDER BY g.id
    LOOP
      PERFORM public.commander_floor_close_cash(p_venue, game_row.id, '{}'::jsonb);
      games_closed := games_closed + 1;
    END LOOP;
    -- An idle legacy cash table can still carry a game label without an open
    -- game row. Clear only that stale label, leaving the table and its controls.
    UPDATE public.commander_tables SET game_type = NULL, stakes = NULL WHERE venue_id = p_venue AND current_game_id IS NULL
      AND tournament_id IS NULL AND mode IS DISTINCT FROM 'tournament' AND table_purpose IS DISTINCT FROM 'tournament'
      AND public.commander_waitlist_game_key(game_type, stakes) = k;
    GET DIAGNOSTICS tables_cleared = ROW_COUNT;

    SELECT coalesce(jsonb_agg(label ORDER BY n), '[]'::jsonb) INTO remaining
      FROM jsonb_array_elements_text(original) WITH ORDINALITY AS labels(label, n)
      WHERE public.commander_waitlist_label_key(label) <> k;
    IF remaining IS DISTINCT FROM original THEN
      UPDATE public.commander_venue_settings
        SET desk_customization = jsonb_set(coalesce(desk_customization, '{}'::jsonb), '{gameTypes}', remaining),
            updated_at = clock_timestamp()
        WHERE venue_id = p_venue;
    END IF;
    WITH removed AS (
      UPDATE public.commander_waitlist w SET status = 'removed'
        WHERE w.venue_id = p_venue AND w.status IN ('waiting', 'called')
          AND public.commander_waitlist_game_key(w.game_type, w.stakes) = k
          AND public.commander_cash_waitlist_row(w)
      RETURNING w.*
    )
    INSERT INTO public.commander_waitlist_history(venue_id, player_id, game_type, stakes, wait_time_minutes, was_seated, signup_method)
      SELECT venue_id, player_id, game_type, stakes, greatest(0, round(extract(epoch FROM (now() - created_at)) / 60))::int, false, signup_method FROM removed;
    GET DIAGNOSTICS removed_count = ROW_COUNT;
    IF NOT p_keep_if_running AND remaining = original AND removed_count = 0 AND games_closed = 0 AND tables_cleared = 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'P0404', MESSAGE = 'This waitlist is already closed or unavailable.';
    END IF;
    INSERT INTO public.commander_waitlist_closed_games(venue_id, game_key) VALUES (p_venue, k)
      ON CONFLICT (venue_id, game_key) DO UPDATE SET closed_at = clock_timestamp();
    answer := jsonb_build_object('kept_running', false, 'removed_count', removed_count, 'game_types', remaining);
    INSERT INTO public.commander_audit_logs(venue_id, user_id, staff_id, actor_type, actor_name, action, action_category, target_type, target_name, metadata)
      VALUES (p_venue, owner_id, CASE WHEN owner_id IS NULL THEN p_staff END, CASE WHEN owner_id IS NULL THEN 'staff' ELSE 'user' END,
        signer, 'waitlist_game_closed', 'waitlist', 'waitlist_game', btrim(p_game_type) || ' ' || btrim(p_stakes),
        jsonb_build_object('game_type', p_game_type, 'stakes', p_stakes, 'removed_count', removed_count, 'request_id', p_request_id));
  END IF;
  UPDATE public.commander_floor_operation_receipts SET result = answer WHERE venue_id = p_venue AND request_id = p_request_id;
  RETURN answer;
END $$;

REVOKE ALL ON FUNCTION public.commander_close_waitlist_interest(integer, text, text, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_close_waitlist_interest(integer, text, text, uuid, uuid, boolean) TO service_role;

-- ============================================================================
-- 2. P0-1: Acyclic lock order in commander_tablet_end_cash_game
-- ============================================================================
CREATE OR REPLACE FUNCTION public.commander_tablet_end_cash_game(
  p_venue integer,
  p_table uuid,
  p_table_number integer,
  p_game uuid,
  p_staff uuid,
  p_key uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  g public.commander_games%ROWTYPE;
  t public.commander_tables%ROWTYPE;
  saved jsonb;
  list_result jsonb;
  original_type text;
  original_stakes text;
BEGIN
  saved := public.commander_floor_begin(p_venue, p_key, 'tablet_end_cash_game',
    jsonb_build_object('table', p_table, 'number', p_table_number, 'game', p_game, 'staff', p_staff));
  IF saved IS NOT NULL THEN RETURN saved; END IF;

  SELECT game_type, stakes INTO original_type, original_stakes
    FROM public.commander_games
    WHERE venue_id = p_venue AND id = p_game AND table_id = p_table;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0404', MESSAGE = 'Game Not Found';
  END IF;

  -- Global acyclic lock order matching commander_waitlist_open_game and
  -- commander_close_waitlist_interest:
  --   advisory game lock -> commander_venue_settings -> commander_tables -> commander_games
  PERFORM public.commander_waitlist_game_lock(p_venue, original_type, original_stakes);
  PERFORM 1 FROM public.commander_venue_settings WHERE venue_id = p_venue FOR UPDATE;
  SELECT * INTO t FROM public.commander_tables
    WHERE id = p_table AND venue_id = p_venue AND table_number = p_table_number FOR UPDATE;
  SELECT * INTO g FROM public.commander_games
    WHERE id = p_game AND venue_id = p_venue FOR UPDATE;

  IF t.id IS NULL OR t.mode IS DISTINCT FROM 'cash' OR g.id IS NULL OR g.status IS NULL OR g.status IN ('closed', 'ended', 'cancelled')
     OR g.table_id IS DISTINCT FROM t.id OR g.game_type IS DISTINCT FROM original_type
     OR g.stakes IS DISTINCT FROM original_stakes THEN
    RAISE EXCEPTION USING ERRCODE = 'P0409', MESSAGE = 'The Table Assignment Changed. Refresh Before Closing The Game.';
  END IF;
  IF coalesce(g.current_players, 0) > 0 OR coalesce(t.occupied_seats, 0) > 0 OR coalesce(t.player_count, 0) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0409', MESSAGE = 'The Game Still Has Players Or Live Sessions. Review The Table Break Before Closing.';
  END IF;
  PERFORM public.commander_floor_close_cash(p_venue, p_game, '{}'::jsonb);
  list_result := public.commander_close_waitlist_interest(p_venue, g.game_type, g.stakes, p_staff, gen_random_uuid(), true);
  saved := jsonb_build_object('closed', true, 'game_id', g.id, 'table_id', t.id,
    'kept_running', list_result->'kept_running', 'removed_count', list_result->'removed_count');
  UPDATE public.commander_floor_operation_receipts SET result = saved WHERE venue_id = p_venue AND request_id = p_key;
  RETURN saved;
END $$;

REVOKE ALL ON FUNCTION public.commander_tablet_end_cash_game(integer, uuid, integer, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_tablet_end_cash_game(integer, uuid, integer, uuid, uuid, uuid) TO service_role;

-- ============================================================================
-- 3. P2-4: Reject both source and destination tournament tables in
--    commander_floor_table_change_seat across mode, tournament_id, table_purpose
-- ============================================================================
CREATE OR REPLACE FUNCTION public.commander_floor_table_change_seat(
  p_venue integer,
  p_key uuid,
  p_change jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  answer jsonb;
  src_id uuid;
  dst_id uuid;
  orig_src_table_id uuid;
  orig_dst_table_id uuid;
  src_tbl public.commander_tables%rowtype;
  dst_tbl public.commander_tables%rowtype;
  src public.commander_games%rowtype;
  dst public.commander_games%rowtype;
  player public.commander_seats%rowtype;
  physical public.commander_table_seats%rowtype;
  physical_active boolean := false;
  source_session public.commander_table_sessions%rowtype;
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
  answer := public.commander_floor_begin(p_venue, p_key, 'table_change', p_change);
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
  SELECT table_id INTO orig_src_table_id FROM public.commander_games WHERE venue_id = p_venue AND id = src_id;
  SELECT table_id INTO orig_dst_table_id FROM public.commander_games WHERE venue_id = p_venue AND id = dst_id;
  IF orig_src_table_id IS NULL OR orig_dst_table_id IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.commander_games WHERE venue_id = p_venue AND id = src_id)
       OR NOT EXISTS (SELECT 1 FROM public.commander_games WHERE venue_id = p_venue AND id = dst_id) THEN
      RAISE EXCEPTION USING errcode = 'P0403', message = 'Game is outside this room.';
    END IF;
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both games are not assigned to an active table.';
  END IF;
  IF orig_src_table_id = orig_dst_table_id THEN
    RAISE EXCEPTION USING errcode = 'P0400', message = 'Choose a different destination table.';
  END IF;

  PERFORM id FROM public.commander_tables
    WHERE venue_id = p_venue AND id IN (orig_src_table_id, orig_dst_table_id)
    ORDER BY id FOR UPDATE;

  PERFORM id FROM public.commander_games
    WHERE venue_id = p_venue AND id IN (src_id, dst_id)
    ORDER BY id FOR UPDATE;

  SELECT * INTO src FROM public.commander_games WHERE venue_id = p_venue AND id = src_id;
  SELECT * INTO dst FROM public.commander_games WHERE venue_id = p_venue AND id = dst_id;
  IF src.id IS NULL OR dst.id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0403', message = 'Game is outside this room.';
  END IF;
  IF src.status NOT IN ('waiting', 'running') OR dst.status NOT IN ('waiting', 'running') THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both games are no longer active.';
  END IF;
  IF src.table_id IS DISTINCT FROM orig_src_table_id OR dst.table_id IS DISTINCT FROM orig_dst_table_id THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Table assignment changed. Refresh and review the transfer.';
  END IF;

  SELECT * INTO src_tbl FROM public.commander_tables WHERE venue_id = p_venue AND id = src.table_id;
  SELECT * INTO dst_tbl FROM public.commander_tables WHERE venue_id = p_venue AND id = dst.table_id;
  IF src_tbl.id IS NULL OR dst_tbl.id IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0404', message = 'Table not found in this room.';
  END IF;
  IF dst_tbl.status IN ('maintenance', 'reserved', 'closed')
     OR dst_tbl.mode = 'tournament'
     OR dst_tbl.tournament_id IS NOT NULL
     OR dst_tbl.table_purpose = 'tournament'
     OR src_tbl.mode = 'tournament'
     OR src_tbl.tournament_id IS NOT NULL
     OR src_tbl.table_purpose = 'tournament'
     OR (dst_tbl.current_game_id IS NOT NULL AND dst_tbl.current_game_id IS DISTINCT FROM dst.id)
     OR (src_tbl.current_game_id IS NOT NULL AND src_tbl.current_game_id IS DISTINCT FROM src.id) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'One or both tables are unavailable for a table change.';
  END IF;

  src_num := src_tbl.table_number;
  dst_num := dst_tbl.table_number;
  cap := least(coalesce(dst_tbl.max_seats, 10), coalesce(dst.max_players, 9), 10);

  SELECT * INTO player FROM public.commander_seats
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

  SELECT * INTO physical FROM public.commander_table_seats
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number FOR UPDATE;
  IF physical.status IS NOT NULL AND physical.status NOT IN ('empty', 'occupied', 'away') THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The source seat is held. Review the physical table.';
  END IF;
  physical_active := (physical.status IN ('occupied', 'away'));
  IF physical_active AND physical.player_name IS NOT NULL
     AND lower(trim(physical.player_name)) IS DISTINCT FROM lower(trim(player.player_name)) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The physical seat occupant changed.';
  END IF;

  PERFORM id FROM public.commander_table_sessions
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number
      AND status IN ('active', 'paused', 'meal_break')
    ORDER BY id FOR UPDATE;

  SELECT count(*) INTO session_count FROM public.commander_table_sessions
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number
      AND status IN ('active', 'paused', 'meal_break');
  IF session_count > 1 THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Multiple sessions are assigned to the source seat.';
  END IF;

  SELECT * INTO source_session FROM public.commander_table_sessions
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
      WHERE NOT EXISTS (SELECT FROM public.commander_seats WHERE game_id = dst.id AND seat_number = n AND status <> 'empty')
        AND NOT EXISTS (SELECT FROM public.commander_table_seats WHERE venue_id = p_venue AND table_number = dst_num AND seat_number = n AND status <> 'empty')
        AND NOT EXISTS (SELECT FROM public.commander_table_sessions WHERE venue_id = p_venue AND table_number = dst_num AND seat_number = n AND status IN ('active', 'paused', 'meal_break'))
      ORDER BY n LIMIT 1;
  END IF;
  IF dest IS NULL OR dest NOT BETWEEN 1 AND cap THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'Choose an open destination seat.';
  END IF;

  INSERT INTO public.commander_seats(game_id, seat_number, status, player_id, player_name, seated_at, buyin_amount, session_id, away_since)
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
  INSERT INTO public.commander_table_seats(venue_id, table_number, seat_number, status, member_id, player_name, seated_at, away_status, away_since, missed_blinds)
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
    SELECT FROM public.commander_table_sessions
    WHERE venue_id = p_venue AND table_number = dst_num AND seat_number = dest
      AND status IN ('active', 'paused', 'meal_break')
  ) THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The destination seat already has a live session.';
  END IF;

  UPDATE public.commander_seats
    SET status = 'empty', player_id = NULL, player_name = NULL, seated_at = NULL,
        buyin_amount = NULL, session_id = NULL, away_since = NULL
    WHERE id = player.id;

  UPDATE public.commander_table_seats
    SET status = 'empty', player_name = NULL, member_id = NULL, seated_at = NULL,
        away_since = NULL, away_status = NULL, missed_blinds = 0
    WHERE venue_id = p_venue AND table_number = src_num AND seat_number = player.seat_number;

  IF source_session.id IS NOT NULL THEN
    UPDATE public.commander_table_sessions
      SET table_number = dst_num, seat_number = dest, updated_at = tick
      WHERE venue_id = p_venue AND id = source_session.id;
  END IF;

  WITH occupied AS (
    SELECT g.table_id, s.seat_number FROM public.commander_games g JOIN public.commander_seats s ON s.game_id = g.id
      WHERE g.id IN (src.id, dst.id) AND s.status IN ('occupied', 'away')
    UNION SELECT t.id, s.seat_number FROM public.commander_tables t JOIN public.commander_table_seats s USING (venue_id, table_number)
      WHERE t.id IN (src.table_id, dst.table_id) AND s.status IN ('occupied', 'away')
    UNION SELECT t.id, s.seat_number FROM public.commander_tables t JOIN public.commander_table_sessions s USING (venue_id, table_number)
      WHERE t.id IN (src.table_id, dst.table_id) AND s.status IN ('active', 'paused', 'meal_break')
  )
  SELECT count(*) FILTER (WHERE table_id = src.table_id),
         count(*) FILTER (WHERE table_id = dst.table_id)
    INTO src_count, dst_count
    FROM occupied WHERE seat_number IS NOT NULL;

  IF coalesce(src.current_players, 0) - 1 > src_count OR coalesce(dst.current_players, 0) + 1 > dst_count THEN
    RAISE EXCEPTION USING errcode = 'P0409', message = 'The player count does not match the seat records. Review the tables before moving.';
  END IF;

  UPDATE public.commander_games SET current_players = src_count WHERE id = src.id;
  UPDATE public.commander_games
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

  INSERT INTO public.commander_activity_log(venue_id, event_type, message, metadata, actor_id)
    VALUES (p_venue, 'table_change_transfer', answer->>'message', answer, actor_id);

  UPDATE public.commander_floor_operation_receipts
    SET result = answer
    WHERE venue_id = p_venue AND request_id = p_key;

  RETURN answer;
END $$;

REVOKE ALL ON FUNCTION public.commander_floor_table_change_seat(integer, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_floor_table_change_seat(integer, uuid, jsonb) TO service_role;

-- ============================================================================
-- 4. P0-2: Restore DELETE privilege for service_role on commander_member_invites
-- ============================================================================
ALTER TABLE public.commander_member_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_member_invites FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commander_member_invites TO service_role;

-- ============================================================================
-- 5. P2-1: Hot index and validated CHECK constraints
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_commander_member_invites_venue_created
  ON public.commander_member_invites (venue_id, created_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.commander_member_invites'::regclass
      AND conname = 'commander_member_invites_email_nonempty'
  ) THEN
    ALTER TABLE public.commander_member_invites
      ADD CONSTRAINT commander_member_invites_email_nonempty
      CHECK (char_length(trim(email)) > 0) NOT VALID;
  END IF;
  ALTER TABLE public.commander_member_invites
    VALIDATE CONSTRAINT commander_member_invites_email_nonempty;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.commander_member_invites'::regclass
      AND conname = 'commander_member_invites_token_hash_len'
  ) THEN
    ALTER TABLE public.commander_member_invites
      ADD CONSTRAINT commander_member_invites_token_hash_len
      CHECK (char_length(token_hash) = 64) NOT VALID;
  END IF;
  ALTER TABLE public.commander_member_invites
    VALIDATE CONSTRAINT commander_member_invites_token_hash_len;

  -- Deliberately do NOT add CHECK (expires_at > created_at): enroll.js and
  -- resend-invite.js revoke undelivered/rotated invites with JS
  -- new Date().toISOString() (millisecond precision) against Postgres
  -- DEFAULT now() (microsecond precision) or slight NTP skew, so immediate
  -- revocation can legitimately produce expires_at <= created_at.
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.commander_waitlist_closed_games'::regclass
      AND conname = 'commander_waitlist_closed_games_game_key_len'
  ) THEN
    ALTER TABLE public.commander_waitlist_closed_games
      ADD CONSTRAINT commander_waitlist_closed_games_game_key_len
      CHECK (cardinality(game_key) = 2) NOT VALID;
  END IF;
  ALTER TABLE public.commander_waitlist_closed_games
    VALIDATE CONSTRAINT commander_waitlist_closed_games_game_key_len;
END $$;

COMMIT;
