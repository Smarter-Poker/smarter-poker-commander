-- @live-proof: to_regclass('public.commander_seat_open_calls') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_seat_open_calls'::regclass) AND (SELECT count(*)=4 AND bool_and(has_function_privilege('service_role',p.oid,'EXECUTE') AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.commander_claim_seat_open_call(integer,integer,integer,text)'),to_regprocedure('public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb)'),to_regprocedure('public.commander_end_session_with_seat(uuid,text,integer,jsonb)'),to_regprocedure('public.commander_claim_seat_open_sms(integer,text,uuid,timestamptz,integer,jsonb)')))
BEGIN;
SET LOCAL lock_timeout = '2s';
-- A vacancy belongs to one occupancy transition, not the reusable chair number.
ALTER TABLE public.commander_table_seats ADD COLUMN IF NOT EXISTS vacancy_key text;
CREATE TABLE public.commander_seat_open_calls (
  venue_id integer NOT NULL,
  vacancy_key text NOT NULL,
  table_number integer NOT NULL,
  seat_number integer NOT NULL,
  waitlist_id uuid,
  called_at timestamptz,
  previous_called_at timestamptz,
  delivery_started_at timestamptz,
  notification_id uuid,
  sms_status text NOT NULL DEFAULT 'unattempted',
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id,vacancy_key)
);
ALTER TABLE public.commander_seat_open_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_seat_open_calls FROM public,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.commander_seat_open_calls TO service_role;

-- Both mirrors and the occupancy generation change in the same transaction.
CREATE FUNCTION public.commander_release_seat_occupancy(p_venue integer,p_table integer,p_seat integer,p_vacancy text,p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp SET lock_timeout='2s' AS $$
DECLARE t commander_tables%rowtype; occupied commander_table_seats%rowtype; g record; claim jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(1246903889,p_venue);
  SELECT * INTO t FROM commander_tables WHERE venue_id=p_venue AND table_number=p_table FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"released":false,"reason":"table_changed"}'::jsonb; END IF;
  SELECT * INTO occupied FROM commander_table_seats WHERE venue_id=p_venue AND table_number=p_table AND seat_number=p_seat FOR UPDATE;
  IF NOT FOUND OR occupied.status<>'occupied'
    OR occupied.member_id IS DISTINCT FROM (p_expected->>'member_id')::uuid
    OR occupied.player_name IS DISTINCT FROM (p_expected->>'player_name')
    OR occupied.seated_at IS DISTINCT FROM (p_expected->>'seated_at')::timestamptz
    OR EXISTS(SELECT FROM commander_table_sessions WHERE venue_id=p_venue AND table_number=p_table AND seat_number=p_seat AND status IN ('active','paused','meal_break')) THEN
    RETURN '{"released":false,"reason":"occupancy_changed"}'::jsonb;
  END IF;
  PERFORM id FROM commander_games WHERE venue_id=p_venue AND table_id=t.id AND status IN ('waiting','running','breaking') ORDER BY id FOR UPDATE;
  PERFORM s.id FROM commander_seats s JOIN commander_games game ON game.id=s.game_id
    WHERE game.venue_id=p_venue AND game.table_id=t.id AND game.status IN ('waiting','running','breaking') AND s.seat_number=p_seat FOR UPDATE OF s;
  IF EXISTS(SELECT FROM commander_seats s JOIN commander_games game ON game.id=s.game_id
    WHERE game.venue_id=p_venue AND game.table_id=t.id AND game.status IN ('waiting','running','breaking') AND s.seat_number=p_seat
      AND s.status IN ('occupied','away') AND s.player_name IS DISTINCT FROM occupied.player_name) THEN
    RETURN '{"released":false,"reason":"mirror_changed"}'::jsonb;
  END IF;
  UPDATE commander_table_seats SET status='empty',player_name=NULL,member_id=NULL,seated_at=NULL,away_status=NULL,away_since=NULL,missed_blinds=0,vacancy_key=p_vacancy
    WHERE venue_id=p_venue AND table_number=p_table AND seat_number=p_seat;
  FOR g IN SELECT id FROM commander_games WHERE venue_id=p_venue AND table_id=t.id AND status IN ('waiting','running','breaking') ORDER BY id LOOP
    UPDATE commander_seats SET status='empty',player_id=NULL,player_name=NULL,buyin_amount=NULL,seated_at=NULL,away_since=NULL
      WHERE game_id=g.id AND seat_number=p_seat AND status IN ('occupied','away');
    UPDATE commander_games SET current_players=(SELECT count(*) FROM commander_seats WHERE game_id=g.id AND status IN ('occupied','away')) WHERE id=g.id;
  END LOOP;
  claim := commander_claim_seat_open_call(p_venue,p_table,p_seat,p_vacancy);
  RETURN jsonb_build_object('released',true,'reason','released','seat_call_claim',claim);
END $$;
REVOKE ALL ON FUNCTION public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb) TO service_role;

-- Keep the original one-winner session transition and chair release atomic.
-- Refund/comp computation stays in the existing handlers after this commits.
CREATE FUNCTION public.commander_end_session_with_seat(p_session_id uuid,p_ended_by text,p_venue integer,p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp SET lock_timeout='2s' AS $$
DECLARE ended commander_table_sessions%rowtype; released jsonb;
BEGIN
  PERFORM id FROM commander_table_sessions WHERE id=p_session_id AND venue_id=p_venue FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"ended_session":null}'::jsonb; END IF;
  SELECT * INTO ended FROM commander_end_table_session(p_session_id,p_ended_by);
  IF ended.id IS NULL THEN RETURN '{"ended_session":null}'::jsonb; END IF;
  IF p_expected IS NULL THEN released := '{"released":false,"reason":"occupancy_missing"}'::jsonb;
  ELSE released := commander_release_seat_occupancy(p_venue,ended.table_number,ended.seat_number,p_session_id::text,p_expected);
  END IF;
  RETURN jsonb_build_object('ended_session',to_jsonb(ended),'seat_release',released);
END $$;
REVOKE ALL ON FUNCTION public.commander_end_session_with_seat(uuid,text,integer,jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_end_session_with_seat(uuid,text,integer,jsonb) TO service_role;

CREATE FUNCTION public.commander_claim_seat_open_call(p_venue integer,p_table integer,p_seat integer,p_vacancy text)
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
-- The request's dispatch ownership and canonical SMS intent are inseparable.
CREATE FUNCTION public.commander_claim_seat_open_sms(p_venue integer,p_vacancy text,p_entry uuid,p_called_at timestamptz,p_call_count integer,p_notice jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp SET lock_timeout='2s' AS $$
DECLARE receipt commander_seat_open_calls%rowtype; notice commander_notifications%rowtype;
BEGIN
  SELECT * INTO receipt FROM commander_seat_open_calls WHERE venue_id=p_venue AND vacancy_key=p_vacancy FOR UPDATE;
  IF NOT FOUND OR receipt.waitlist_id IS DISTINCT FROM p_entry OR receipt.called_at IS DISTINCT FROM p_called_at THEN
    RETURN '{"claimed":false,"status":"call_changed"}'::jsonb;
  END IF;
  IF receipt.delivery_started_at IS NOT NULL THEN
    SELECT * INTO notice FROM commander_notifications WHERE id=receipt.notification_id AND venue_id=p_venue;
    RETURN jsonb_build_object('claimed',false,'notice',to_jsonb(notice),'status',receipt.sms_status);
  END IF;
  PERFORM id FROM commander_waitlist WHERE venue_id=p_venue AND id=p_entry AND status='called'
    AND last_called_at=p_called_at AND call_count=p_call_count AND (call_expires_at IS NULL OR call_expires_at>clock_timestamp()) FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"claimed":false,"status":"call_changed"}'::jsonb; END IF;
  INSERT INTO commander_notifications(venue_id,player_id,notification_type,title,channel,status,message,metadata)
    VALUES(p_venue,(p_notice->>'player_id')::uuid,'called_for_seat','Seat Call','sms','pending',p_notice->>'message',p_notice->'metadata') RETURNING * INTO notice;
  UPDATE commander_seat_open_calls SET delivery_started_at=clock_timestamp(),notification_id=notice.id,
    sms_status=coalesce(notice.metadata->>'sms_outcome','unknown') WHERE venue_id=p_venue AND vacancy_key=p_vacancy;
  RETURN jsonb_build_object('claimed',true,'notice',to_jsonb(notice));
END $$;
REVOKE ALL ON FUNCTION public.commander_claim_seat_open_sms(integer,text,uuid,timestamptz,integer,jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_claim_seat_open_sms(integer,text,uuid,timestamptz,integer,jsonb) TO service_role;
COMMIT;
