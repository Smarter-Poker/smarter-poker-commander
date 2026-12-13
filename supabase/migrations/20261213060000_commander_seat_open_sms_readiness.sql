-- @live-proof: position('sms_ready' in pg_get_functiondef('public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb)'::regprocedure)) > 0 AND position('sms_provider_unconfigured' in pg_get_functiondef('public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb)'::regprocedure)) > 0 AND has_function_privilege('service_role','public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
-- Readiness is asserted by the guarded service request, never a browser field.
CREATE OR REPLACE FUNCTION public.commander_release_seat_occupancy(p_venue integer,p_table integer,p_seat integer,p_vacancy text,p_expected jsonb)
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
  IF p_expected->'sms_ready' = 'true'::jsonb THEN
    claim := commander_claim_seat_open_call(p_venue,p_table,p_seat,p_vacancy);
  ELSE
    claim := '{"claimed":false,"reason":"sms_provider_unconfigured"}'::jsonb;
  END IF;
  RETURN jsonb_build_object('released',true,'reason','released','seat_call_claim',claim);
END $$;
REVOKE ALL ON FUNCTION public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_release_seat_occupancy(integer,integer,integer,text,jsonb) TO service_role;

COMMIT;
