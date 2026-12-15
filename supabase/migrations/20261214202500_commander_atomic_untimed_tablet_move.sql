-- @live-proof: to_regprocedure('public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)') IS NOT NULL AND (SELECT NOT prosecdef AND prosrc LIKE '%source_occupancy_id%' AND prosrc LIKE '%current_chips%' FROM pg_proc WHERE oid=to_regprocedure('public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)')) AND has_function_privilege('service_role','public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('service_role','public.commander_cash_seat_chip_identity()','EXECUTE') AND NOT has_function_privilege('service_role','public.commander_cash_session_chip_identity()','EXECUTE')
-- A dealer move used several independent writes and could overwrite a count
-- saved after its initial seat read. Keep the existing untimed move in one
-- transaction, including physical-only seats and moves within the same table.
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION public.commander_tablet_move_untimed_seat(p_venue integer,p_key uuid,p_move jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  answer jsonb;
  intent jsonb := p_move - 'source_occupancy_id';
  src_num integer := (p_move->>'source_table_number')::integer;
  src_seat integer := (p_move->>'source_seat_number')::integer;
  dst_num integer := (p_move->>'target_table_number')::integer;
  dst_seat integer := (p_move->>'target_seat_number')::integer;
  src_table public.commander_tables%ROWTYPE;
  dst_table public.commander_tables%ROWTYPE;
  source_seat public.commander_table_seats%ROWTYPE;
  target_seat public.commander_table_seats%ROWTYPE;
  src_game public.commander_games%ROWTYPE;
  dst_game public.commander_games%ROWTYPE;
  source_game_seat public.commander_seats%ROWTYPE;
  expected_identity uuid := nullif(p_move->>'expected_occupancy_id','')::uuid;
  snapshot_identity uuid := nullif(p_move->>'source_occupancy_id','')::uuid;
  actor_id uuid := nullif(p_move->>'actor','')::uuid;
  stamp timestamptz := clock_timestamp();
  affected record;
  occupied_count integer;
BEGIN
  IF p_venue IS NULL OR p_venue<1 OR p_key IS NULL OR src_num IS NULL OR src_num<1 OR src_seat IS NULL OR src_seat<1
    OR dst_num IS NULL OR dst_num<1 OR dst_seat IS NULL OR dst_seat<1 OR (src_num=dst_num AND src_seat=dst_seat) THEN
    RAISE EXCEPTION USING errcode='P0400',message='Choose a different valid target seat.';
  END IF;
  -- The server's fresh seat snapshot is a precondition, not caller intent.
  -- An exact request retry can therefore replay after its source seat emptied.
  answer := public.commander_floor_begin(p_venue,p_key,'tablet_untimed_move',intent);
  IF answer IS NOT NULL THEN RETURN answer; END IF;

  PERFORM id FROM public.commander_tables WHERE venue_id=p_venue AND table_number IN (src_num,dst_num) ORDER BY id FOR UPDATE;
  SELECT * INTO src_table FROM public.commander_tables WHERE venue_id=p_venue AND table_number=src_num;
  SELECT * INTO dst_table FROM public.commander_tables WHERE venue_id=p_venue AND table_number=dst_num;
  IF src_table.id IS NULL OR dst_table.id IS NULL THEN
    RAISE EXCEPTION USING errcode='P0404',message='Table not found at this venue.';
  END IF;
  IF src_table.mode='tournament' OR src_table.table_purpose='tournament' OR src_table.tournament_id IS NOT NULL
    OR dst_table.mode='tournament' OR dst_table.table_purpose='tournament' OR dst_table.tournament_id IS NOT NULL
    OR dst_table.status IN ('closed','maintenance','reserved') THEN
    RAISE EXCEPTION USING errcode='P0409',message='Table mode changed. Refresh before moving this cash player.';
  END IF;
  IF src_seat>coalesce(src_table.max_seats,10) OR dst_seat>coalesce(dst_table.max_seats,10) THEN
    RAISE EXCEPTION USING errcode='P0400',message='Choose a valid seat at this table.';
  END IF;

  PERFORM id FROM public.commander_games WHERE venue_id=p_venue AND table_id IN (src_table.id,dst_table.id)
    AND status IN ('waiting','running','breaking') ORDER BY id FOR UPDATE;
  IF EXISTS(SELECT table_id FROM public.commander_games WHERE venue_id=p_venue AND table_id IN (src_table.id,dst_table.id)
    AND status IN ('waiting','running','breaking') GROUP BY table_id HAVING count(*)>1) THEN
    RAISE EXCEPTION USING errcode='P0409',message='More than one active game uses this table. Review the table first.';
  END IF;
  SELECT * INTO src_game FROM public.commander_games WHERE venue_id=p_venue AND table_id=src_table.id AND status IN ('waiting','running','breaking');
  SELECT * INTO dst_game FROM public.commander_games WHERE venue_id=p_venue AND table_id=dst_table.id AND status IN ('waiting','running','breaking');
  IF dst_game.id IS NOT NULL AND dst_seat>coalesce(dst_game.max_players,10) THEN
    RAISE EXCEPTION USING errcode='P0400',message='Choose a valid seat in this game.';
  END IF;
  PERFORM id FROM public.commander_seats WHERE (game_id=src_game.id AND seat_number=src_seat)
    OR (game_id=dst_game.id AND seat_number=dst_seat) ORDER BY game_id,seat_number FOR UPDATE;
  SELECT * INTO source_game_seat FROM public.commander_seats WHERE game_id=src_game.id AND seat_number=src_seat AND status IN ('occupied','away');

  -- Same table -> physical seat -> session ordering as cash count edits.
  PERFORM seat_number FROM public.commander_table_seats WHERE venue_id=p_venue
    AND ((table_number=src_num AND seat_number=src_seat) OR (table_number=dst_num AND seat_number=dst_seat))
    ORDER BY table_number,seat_number FOR UPDATE;
  SELECT * INTO source_seat FROM public.commander_table_seats WHERE venue_id=p_venue AND table_number=src_num AND seat_number=src_seat;
  IF source_seat.status IS DISTINCT FROM 'occupied' THEN
    RAISE EXCEPTION USING errcode='P0404',message='No player is seated at this seat.';
  END IF;
  IF coalesce(expected_identity,snapshot_identity) IS NULL
    OR source_seat.occupancy_id IS DISTINCT FROM coalesce(expected_identity,snapshot_identity)
    OR (expected_identity IS NOT NULL AND snapshot_identity IS NOT NULL AND expected_identity IS DISTINCT FROM snapshot_identity) THEN
    RAISE EXCEPTION USING errcode='P0409',message='The selected player changed. Refresh before moving.';
  END IF;
  IF p_move ? 'expected_chip_count' AND source_seat.current_chips IS DISTINCT FROM (p_move->>'expected_chip_count')::integer THEN
    RAISE EXCEPTION USING errcode='P0409',message='The chip count changed. Refresh before moving.';
  END IF;
  IF source_game_seat.id IS NOT NULL AND lower(trim(source_game_seat.player_name)) IS DISTINCT FROM lower(trim(source_seat.player_name)) THEN
    RAISE EXCEPTION USING errcode='P0409',message='The game seat and physical seat identify different players.';
  END IF;

  PERFORM id FROM public.commander_table_sessions WHERE venue_id=p_venue AND status IN ('active','paused','meal_break')
    AND ((table_number=src_num AND seat_number=src_seat) OR (table_number=dst_num AND seat_number=dst_seat)) ORDER BY id FOR UPDATE;
  IF EXISTS(SELECT FROM public.commander_table_sessions WHERE venue_id=p_venue AND table_number=src_num AND seat_number=src_seat AND status IN ('active','paused','meal_break')) THEN
    RAISE EXCEPTION USING errcode='P0409',message='This player now has a timed session. Refresh before moving.';
  END IF;
  SELECT * INTO target_seat FROM public.commander_table_seats WHERE venue_id=p_venue AND table_number=dst_num AND seat_number=dst_seat;
  IF (target_seat.status IS NOT NULL AND target_seat.status<>'empty')
    OR EXISTS(SELECT FROM public.commander_seats WHERE game_id=dst_game.id AND seat_number=dst_seat AND status<>'empty')
    OR EXISTS(SELECT FROM public.commander_table_sessions WHERE venue_id=p_venue AND table_number=dst_num AND seat_number=dst_seat AND status IN ('active','paused','meal_break')) THEN
    RAISE EXCEPTION USING errcode='P0400',message='The target seat is occupied. Choose an open seat.';
  END IF;
  IF dst_game.id IS NULL AND coalesce(source_game_seat.buyin_amount,0)>0 THEN
    RAISE EXCEPTION USING errcode='P0409',message='This player has a recorded buy-in. Choose a destination with an active cash game.';
  END IF;

  IF dst_game.id IS NOT NULL THEN
    INSERT INTO public.commander_seats(game_id,seat_number,status,player_id,player_name,buyin_amount,session_id,seated_at,away_since)
      VALUES(dst_game.id,dst_seat,coalesce(source_game_seat.status,CASE WHEN source_seat.away_status IS NOT NULL THEN 'away' ELSE 'occupied' END),
        source_game_seat.player_id,source_seat.player_name,source_game_seat.buyin_amount,NULL,stamp,source_game_seat.away_since)
      ON CONFLICT(game_id,seat_number) DO UPDATE SET status=excluded.status,player_id=excluded.player_id,player_name=excluded.player_name,
        buyin_amount=excluded.buyin_amount,session_id=NULL,seated_at=excluded.seated_at,away_since=excluded.away_since WHERE commander_seats.status='empty';
    IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0409',message='The target game seat changed. Review the move.'; END IF;
  END IF;
  INSERT INTO public.commander_table_seats(venue_id,table_number,seat_number,status,member_id,player_name,seated_at,away_status,away_since,missed_blinds,occupancy_id,current_chips,last_chip_count_at)
    VALUES(p_venue,dst_num,dst_seat,'occupied',source_seat.member_id,source_seat.player_name,stamp,source_seat.away_status,source_seat.away_since,source_seat.missed_blinds,
      source_seat.occupancy_id,source_seat.current_chips,source_seat.last_chip_count_at)
    ON CONFLICT(venue_id,table_number,seat_number) DO UPDATE SET status='occupied',member_id=excluded.member_id,player_name=excluded.player_name,
      seated_at=excluded.seated_at,away_status=excluded.away_status,away_since=excluded.away_since,missed_blinds=excluded.missed_blinds,
      occupancy_id=excluded.occupancy_id,current_chips=excluded.current_chips,last_chip_count_at=excluded.last_chip_count_at WHERE commander_table_seats.status='empty';
  IF NOT FOUND THEN RAISE EXCEPTION USING errcode='P0409',message='The target physical seat changed. Review the move.'; END IF;

  UPDATE public.commander_table_seats SET status='empty',member_id=NULL,player_name=NULL,seated_at=NULL,away_status=NULL,away_since=NULL,missed_blinds=0
    WHERE venue_id=p_venue AND table_number=src_num AND seat_number=src_seat AND occupancy_id=source_seat.occupancy_id;
  UPDATE public.commander_seats SET status='empty',player_id=NULL,player_name=NULL,buyin_amount=NULL,session_id=NULL,seated_at=NULL,away_since=NULL
    WHERE id=source_game_seat.id;
  FOR affected IN SELECT id,table_id FROM public.commander_games WHERE id IN (src_game.id,dst_game.id) LOOP
    SELECT count(*) INTO occupied_count FROM (
      SELECT s.seat_number FROM public.commander_seats s WHERE s.game_id=affected.id AND s.status IN ('occupied','away')
      UNION SELECT s.seat_number FROM public.commander_table_seats s JOIN public.commander_tables t USING(venue_id,table_number)
        WHERE t.id=affected.table_id AND s.status IN ('occupied','away')
      UNION SELECT s.seat_number FROM public.commander_table_sessions s JOIN public.commander_tables t USING(venue_id,table_number)
        WHERE t.id=affected.table_id AND s.status IN ('active','paused','meal_break')
    ) occupied WHERE seat_number IS NOT NULL;
    UPDATE public.commander_games SET current_players=occupied_count WHERE id=affected.id;
  END LOOP;
  answer := jsonb_build_object('action','move','player_name',source_seat.player_name,'from_table',src_num,'from_seat',src_seat,
    'to_table',dst_num,'to_seat',dst_seat,'session_id',NULL,'occupancy_id',source_seat.occupancy_id,'current_chips',source_seat.current_chips);
  INSERT INTO public.commander_activity_log(venue_id,event_type,message,metadata,actor_id)
    VALUES(p_venue,'seat_move',format('%s moved from Table %s Seat %s to Table %s Seat %s',source_seat.player_name,src_num,src_seat,dst_num,dst_seat),answer,actor_id);
  UPDATE public.commander_floor_operation_receipts SET result=answer WHERE venue_id=p_venue AND request_id=p_key;
  RETURN answer;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_tablet_move_untimed_seat(integer,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_tablet_move_untimed_seat(integer,uuid,jsonb) TO service_role;
-- Production defaults grant service EXECUTE on new functions. Trigger callers
-- need table privileges; they do not need to invoke trigger functions directly.
REVOKE ALL ON FUNCTION public.commander_cash_seat_chip_identity() FROM service_role;
REVOKE ALL ON FUNCTION public.commander_cash_session_chip_identity() FROM service_role;
COMMIT;
