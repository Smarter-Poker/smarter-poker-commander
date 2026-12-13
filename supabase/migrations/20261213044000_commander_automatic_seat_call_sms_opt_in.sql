-- @live-proof: position('automatic_sms_disabled' in pg_get_functiondef('public.commander_claim_seat_open_call(integer,integer,integer,text)'::regprocedure))>0 AND has_function_privilege('service_role','public.commander_claim_seat_open_call(integer,integer,integer,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_claim_seat_open_call(integer,integer,integer,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_claim_seat_open_call(integer,integer,integer,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout='2s';
CREATE OR REPLACE FUNCTION public.commander_claim_seat_open_call(p_venue integer,p_table integer,p_seat integer,p_vacancy text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp SET lock_timeout='2s' AS $$
DECLARE
  t commander_tables%rowtype;
  g commander_games%rowtype;
  w commander_waitlist%rowtype;
  changed commander_waitlist%rowtype;
  capacity integer;
  called integer;
  result jsonb;
  reason text := 'unavailable';
BEGIN
  IF p_vacancy IS NULL OR length(p_vacancy)>200 THEN RAISE EXCEPTION 'Invalid vacancy identity'; END IF;
  -- Serialize the room's automatic allocation. A manual caller still competes
  -- on the exact waitlist row, and a changed/expired row cannot be recalled here.
  PERFORM pg_advisory_xact_lock(1246903889,p_venue);
  IF EXISTS(SELECT FROM commander_seat_open_calls WHERE venue_id=p_venue AND vacancy_key=p_vacancy) THEN
    RETURN jsonb_build_object('claimed',false,'reason','replayed');
  END IF;
  -- Automatic calls need the existing room/provider opt-in. Lock the flags
  -- for this allocation so a concurrent disable cannot be read inconsistently.
  PERFORM id FROM poker_venues WHERE id=p_venue FOR SHARE;
  PERFORM venue_id FROM commander_venue_settings WHERE venue_id=p_venue FOR SHARE;
  IF EXISTS(SELECT FROM poker_venues WHERE id=p_venue AND auto_text_enabled IS FALSE)
    OR EXISTS(SELECT FROM commander_venue_settings WHERE venue_id=p_venue AND sms_notifications_enabled IS FALSE) THEN
    RETURN jsonb_build_object('claimed',false,'reason','automatic_sms_disabled');
  END IF;
  SELECT * INTO t FROM commander_tables WHERE venue_id=p_venue AND table_number=p_table FOR UPDATE;
  IF NOT FOUND OR p_seat<1 OR p_seat>coalesce(t.max_seats,9) OR t.status<>'in_use' OR t.mode='tournament' OR t.table_purpose='tournament' OR t.tournament_id IS NOT NULL THEN
    RETURN jsonb_build_object('claimed',false,'reason','not_live_cash');
  END IF;
  PERFORM 1 FROM commander_table_seats WHERE venue_id=p_venue AND table_number=p_table AND seat_number=p_seat
    AND status='empty' AND vacancy_key=p_vacancy FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('claimed',false,'reason','vacancy_changed'); END IF;
  SELECT * INTO g FROM commander_games WHERE venue_id=p_venue AND table_id=t.id AND status='running' ORDER BY started_at,id LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('claimed',false,'reason','no_running_game'); END IF;
  IF EXISTS(SELECT FROM commander_seats WHERE game_id=g.id AND seat_number=p_seat AND status IN ('occupied','away'))
    OR EXISTS(SELECT FROM commander_table_sessions WHERE venue_id=p_venue AND table_number=p_table AND seat_number=p_seat AND status IN ('active','paused','meal_break')) THEN
    RETURN jsonb_build_object('claimed',false,'reason','seat_occupied');
  END IF;
  -- Staff-reviewed must-move and table-change requests retain first refusal.
  IF EXISTS(SELECT FROM commander_games feeder JOIN commander_seats s ON s.game_id=feeder.id
      WHERE feeder.venue_id=p_venue AND feeder.status IN ('running','breaking') AND feeder.is_must_move
      AND (feeder.parent_game_id=g.id OR feeder.must_move_to=g.id) AND s.status IN ('occupied','away')) THEN
    reason := 'must_move_priority';
  ELSIF EXISTS(SELECT FROM commander_waitlist WHERE venue_id=p_venue AND status='waiting'
      AND lower(game_type)=lower(g.game_type) AND regexp_replace(stakes,'[$[:space:]]','','g')=regexp_replace(g.stakes,'[$[:space:]]','','g')
      AND coalesce(notes,'') ~* '\[TC:' AND (hold_expires_at IS NULL OR hold_expires_at>clock_timestamp())) THEN
    reason := 'table_change_priority';
  ELSIF EXISTS(SELECT FROM commander_venue_settings cfg CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(cfg.desk_customization #> '{tc_config,table_changes}')='array'
        THEN cfg.desk_customization #> '{tc_config,table_changes}' ELSE '[]'::jsonb END) request
      WHERE cfg.venue_id=p_venue AND coalesce(request->>'status','waiting')='waiting'
      AND (request->>'game_type' IS NULL OR lower(request->>'game_type')=lower(g.game_type))
      AND (request->>'stakes' IS NULL OR regexp_replace(request->>'stakes','[$[:space:]]','','g')=regexp_replace(g.stakes,'[$[:space:]]','','g'))
      AND EXISTS(SELECT FROM commander_table_seats origin WHERE origin.venue_id=p_venue AND origin.table_number::text=request->>'from_table' AND origin.seat_number::text=request->>'from_seat' AND origin.status='occupied' AND origin.player_name=request->>'player_name')
      AND (coalesce(request->>'target_table','any')='any' OR request->>'target_table'=p_table::text)
      AND (coalesce(request->>'seat_preference','any')='any' OR request->>'seat_preference'=p_seat::text
        OR (request->>'seat_preference'='end_seats' AND p_seat IN (1,coalesce(t.max_seats,9)))
        OR (request->>'seat_preference'='middle' AND p_seat BETWEEN 2 AND coalesce(t.max_seats,9)-1))) THEN
    reason := 'table_change_priority';
  ELSE
    -- Existing called players already consume available seats for this queue.
    SELECT count(*) INTO capacity FROM commander_games game JOIN commander_seats seat ON seat.game_id=game.id
      JOIN commander_tables tab ON tab.id=game.table_id AND tab.venue_id=p_venue
      WHERE game.venue_id=p_venue AND game.status='running' AND lower(game.game_type)=lower(g.game_type)
      AND regexp_replace(game.stakes,'[$[:space:]]','','g')=regexp_replace(g.stakes,'[$[:space:]]','','g')
      AND tab.status='in_use' AND coalesce(tab.mode,'cash')<>'tournament' AND tab.tournament_id IS NULL
      AND seat.status='empty'
      AND NOT EXISTS(SELECT FROM commander_table_seats ts WHERE ts.venue_id=p_venue AND ts.table_number=tab.table_number AND ts.seat_number=seat.seat_number AND ts.status='occupied')
      AND NOT EXISTS(SELECT FROM commander_table_sessions ses WHERE ses.venue_id=p_venue AND ses.table_number=tab.table_number AND ses.seat_number=seat.seat_number AND ses.status IN ('active','paused','meal_break'));
    SELECT count(*) INTO called FROM commander_waitlist WHERE venue_id=p_venue AND status='called'
      AND lower(game_type)=lower(g.game_type) AND regexp_replace(stakes,'[$[:space:]]','','g')=regexp_replace(g.stakes,'[$[:space:]]','','g')
      AND (call_expires_at IS NULL OR call_expires_at>clock_timestamp());
    IF capacity>called THEN
      SELECT * INTO w FROM commander_waitlist WHERE venue_id=p_venue AND status='waiting'
        AND lower(game_type)=lower(g.game_type) AND regexp_replace(stakes,'[$[:space:]]','','g')=regexp_replace(g.stakes,'[$[:space:]]','','g')
        AND coalesce(notes,'') !~* '\[TC:' AND (hold_expires_at IS NULL OR hold_expires_at>clock_timestamp())
        ORDER BY position NULLS LAST,created_at,id LIMIT 1 FOR UPDATE;
      IF FOUND THEN
        -- Do not bypass a player without a phone or split a together-only group.
        IF w.group_id IS NOT NULL AND w.prefer_same_table AND NOT coalesce(w.accept_split,false) THEN reason := 'group_priority';
        ELSE
          UPDATE commander_waitlist SET status='called',last_called_at=clock_timestamp(),call_count=coalesce(call_count,0)+1
            WHERE id=w.id AND status='waiting' RETURNING * INTO changed;
          IF FOUND THEN reason := 'called'; END IF;
        END IF;
      ELSE reason := 'no_waiting_player'; END IF;
    ELSE reason := 'capacity_reserved'; END IF;
  END IF;
  INSERT INTO commander_seat_open_calls(venue_id,vacancy_key,table_number,seat_number,waitlist_id,called_at,previous_called_at,reason)
    VALUES(p_venue,p_vacancy,p_table,p_seat,changed.id,changed.last_called_at,w.last_called_at,reason);
  RETURN jsonb_build_object('claimed',changed.id IS NOT NULL,'reason',reason,'entry',to_jsonb(w),'updated_entry',to_jsonb(changed),'table_number',p_table);
END $$;
REVOKE ALL ON FUNCTION public.commander_claim_seat_open_call(integer,integer,integer,text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_claim_seat_open_call(integer,integer,integer,text) TO service_role;
COMMIT;
