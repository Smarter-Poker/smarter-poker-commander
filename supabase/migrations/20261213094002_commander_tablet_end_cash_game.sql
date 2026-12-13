-- @live-proof: to_regprocedure('public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)') IS NOT NULL AND has_function_privilege('service_role','public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION public.commander_tablet_end_cash_game(
  p_venue integer, p_table uuid, p_table_number integer, p_game uuid, p_staff uuid, p_key uuid
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  g commander_games%ROWTYPE;
  t commander_tables%ROWTYPE;
  saved jsonb;
  list_result jsonb;
  original_type text;
  original_stakes text;
BEGIN
  saved := commander_floor_begin(p_venue,p_key,'tablet_end_cash_game',
    jsonb_build_object('table',p_table,'number',p_table_number,'game',p_game,'staff',p_staff));
  IF saved IS NOT NULL THEN RETURN saved; END IF;

  SELECT game_type,stakes INTO original_type,original_stakes FROM commander_games
    WHERE venue_id=p_venue AND id=p_game AND table_id=p_table;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0404', MESSAGE='Game Not Found'; END IF;
  PERFORM commander_waitlist_game_lock(p_venue,original_type,original_stakes);
  SELECT * INTO t FROM commander_tables WHERE id=p_table AND venue_id=p_venue AND table_number=p_table_number FOR UPDATE;
  SELECT * INTO g FROM commander_games WHERE id=p_game AND venue_id=p_venue FOR UPDATE;

  IF t.id IS NULL OR t.mode IS DISTINCT FROM 'cash' OR g.id IS NULL OR g.status IS NULL OR g.status IN ('closed','ended','cancelled')
     OR g.table_id IS DISTINCT FROM t.id OR g.game_type IS DISTINCT FROM original_type
     OR g.stakes IS DISTINCT FROM original_stakes THEN
    RAISE EXCEPTION USING ERRCODE='P0409', MESSAGE='The Table Assignment Changed. Refresh Before Closing The Game.';
  END IF;
  IF coalesce(g.current_players,0)>0 OR coalesce(t.occupied_seats,0)>0 OR coalesce(t.player_count,0)>0 THEN
    RAISE EXCEPTION USING ERRCODE='P0409', MESSAGE='The Game Still Has Players Or Live Sessions. Review The Table Break Before Closing.';
  END IF;
  PERFORM commander_floor_close_cash(p_venue,p_game,'{}'::jsonb);
  list_result := commander_close_waitlist_interest(p_venue,g.game_type,g.stakes,p_staff,gen_random_uuid(),true);
  saved := jsonb_build_object('closed',true,'game_id',g.id,'table_id',t.id,
    'kept_running',list_result->'kept_running','removed_count',list_result->'removed_count');
  UPDATE commander_floor_operation_receipts SET result=saved WHERE venue_id=p_venue AND request_id=p_key;
  RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commander_tablet_end_cash_game(integer,uuid,integer,uuid,uuid,uuid) TO service_role;
COMMIT;
