-- @live-proof: to_regprocedure('public.commander_floor_close_cash(integer,uuid,jsonb)') IS NOT NULL AND has_function_privilege('service_role','public.commander_floor_close_cash(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_floor_close_cash(integer,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_floor_close_cash(integer,uuid,jsonb)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';

-- Closing is the final step after a table break. Never discard players or
-- release a table that already belongs to another game or tournament.
CREATE OR REPLACE FUNCTION public.commander_floor_close_cash(p_venue integer, p_game uuid, p_settings jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  g commander_games%ROWTYPE;
  t commander_tables%ROWTYPE;
  original_table uuid;
BEGIN
  SELECT table_id INTO original_table FROM commander_games WHERE id=p_game AND venue_id=p_venue;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='P0404', MESSAGE='Game Not Found';
  END IF;

  IF original_table IS NOT NULL THEN
    SELECT * INTO t FROM commander_tables WHERE id=original_table AND venue_id=p_venue FOR UPDATE;
  END IF;
  SELECT * INTO g FROM commander_games WHERE id=p_game AND venue_id=p_venue FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='P0404', MESSAGE='Game Not Found';
  END IF;
  IF g.status = 'closed' THEN
    RETURN to_jsonb(g);
  END IF;
  IF g.table_id IS DISTINCT FROM original_table OR (original_table IS NOT NULL AND (
       t.id IS NULL OR t.status IN ('maintenance','reserved','closed')
       OR t.tournament_id IS NOT NULL OR t.mode='tournament'
       OR t.table_purpose='tournament'
       OR (t.current_game_id IS NOT NULL AND t.current_game_id<>g.id)
       OR EXISTS (SELECT FROM commander_games WHERE venue_id=p_venue AND table_id=t.id AND id<>g.id AND status<>'closed')
  )) THEN
    RAISE EXCEPTION USING ERRCODE='P0409', MESSAGE='The Table Assignment Changed. Refresh Before Closing The Game.';
  END IF;

  IF EXISTS (SELECT FROM commander_seats WHERE game_id=g.id AND status<>'empty')
     OR (t.id IS NOT NULL AND (
       EXISTS (SELECT FROM commander_table_seats WHERE venue_id=p_venue AND table_number=t.table_number AND status<>'empty')
       OR EXISTS (SELECT FROM commander_table_sessions WHERE venue_id=p_venue AND table_number=t.table_number AND status IN ('active','paused','meal_break'))
     )) THEN
    RAISE EXCEPTION USING ERRCODE='P0409', MESSAGE='The Game Still Has Players Or Live Sessions. Review The Table Break Before Closing.';
  END IF;

  UPDATE commander_games SET status='closed', closed_at=now(), current_players=0,
    settings=CASE WHEN p_settings ? 'settings' THEN NULLIF(p_settings->'settings', 'null'::jsonb) ELSE settings END
    WHERE id=g.id AND venue_id=p_venue RETURNING * INTO g;
  -- The closed-game trigger releases rows with an ownership pointer. Handle
  -- older games that have only the table_id link while holding the same lock.
  IF t.id IS NOT NULL AND t.current_game_id IS NULL AND t.status='in_use' THEN
    UPDATE commander_tables SET status='available', mode='inactive', table_purpose=NULL,
      game_type=NULL, stakes=NULL WHERE id=t.id AND venue_id=p_venue;
  END IF;
  RETURN to_jsonb(g);
END $$;

REVOKE ALL ON FUNCTION public.commander_floor_close_cash(integer,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_floor_close_cash(integer,uuid,jsonb) TO service_role;
COMMIT;
