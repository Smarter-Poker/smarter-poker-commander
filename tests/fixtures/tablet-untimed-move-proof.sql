BEGIN;
ALTER ROLE service_role BYPASSRLS;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON public.commander_tables,public.commander_games,public.commander_seats,public.commander_table_seats,
  public.commander_table_sessions,public.commander_activity_log TO service_role;
-- The seat time rule reads the room's feeder order (20261223051732); production's service role reads this table already.
GRANT SELECT ON public.commander_venue_settings TO service_role;
ALTER TABLE public.commander_table_seats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commander_table_sessions ENABLE ROW LEVEL SECURITY;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  room integer := 985;
  token uuid := gen_random_uuid(); saved_token uuid; operation uuid := gen_random_uuid();
  src_game uuid := gen_random_uuid(); dst_game uuid := gen_random_uuid();
  t1 uuid := gen_random_uuid(); t2 uuid := gen_random_uuid(); t3 uuid := gen_random_uuid(); t4 uuid := gen_random_uuid();
  timed uuid := gen_random_uuid(); response jsonb; replay jsonb; plan jsonb; rejected boolean;
BEGIN
  ASSERT NOT has_function_privilege('service_role','public.commander_cash_seat_chip_identity()','EXECUTE'), 'seat trigger is not directly callable';
  ASSERT NOT has_function_privilege('service_role','public.commander_cash_session_chip_identity()','EXECUTE'), 'session trigger is not directly callable';
  ASSERT NOT (SELECT prosecdef FROM pg_proc WHERE oid='public.commander_tablet_move_untimed_seat(integer,uuid,jsonb)'::regprocedure), 'move is SECURITY INVOKER';
  ASSERT (SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.commander_table_seats'::regclass,'public.commander_table_sessions'::regclass)), 'RLS remains enabled';
  INSERT INTO commander_tables(id,venue_id,table_number,mode,status,max_seats) VALUES
    (t1,room,1,'cash','in_use',9),(t2,room,2,'cash','in_use',9),(t3,room,3,'cash','in_use',9),(t4,room,4,'cash','in_use',9);
  INSERT INTO commander_table_seats(venue_id,table_number,seat_number,status,player_name,seated_at,occupancy_id,current_chips,last_chip_count_at,away_status,away_since,missed_blinds)
    VALUES(room,1,1,'occupied','Desk Player',now(),token,100,now(),'meal_break',now(),2);
  -- API read a 100-chip snapshot. Another dealer committed 200 before the move
  -- took its lock; the move must read 200, never copy the old API count.
  response := commander_set_cash_chip_count(room,1,1,200,NULL,token,100);
  ASSERT (response->>'ok')::boolean, 'interleaved count save succeeds';
  plan := jsonb_build_object('source_table_number',1,'source_seat_number',1,'target_table_number',1,'target_seat_number',2,'source_occupancy_id',token);
  response := commander_tablet_move_untimed_seat(room,operation,plan);
  ASSERT response->>'action'='move' AND (response->>'current_chips')::integer=200 AND response->>'session_id' IS NULL, 'same-table response preserves old contract and latest count';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=1 AND seat_number=2 AND occupancy_id=token AND current_chips=200 AND away_status='meal_break' AND missed_blinds=2), 'physical-only move retains latest stack, identity and away state';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=1 AND seat_number=1 AND status='empty' AND current_chips IS NULL AND last_chip_count_at IS NULL AND occupancy_id<>token), 'service write fires reset trigger after execute revoke';
  replay := commander_tablet_move_untimed_seat(room,operation,plan||jsonb_build_object('source_occupancy_id',NULL));
  ASSERT replay=response, 'lost response retries replay original receipt after source emptied';
  ASSERT (SELECT count(*) FROM commander_activity_log WHERE venue_id=room)=1, 'duplicate does not duplicate activity';

  plan := jsonb_build_object('source_table_number',1,'source_seat_number',2,'target_table_number',2,'target_seat_number',1,'source_occupancy_id',token);
  rejected:=false; BEGIN PERFORM commander_tablet_move_untimed_seat(room,gen_random_uuid(),plan||jsonb_build_object('source_occupancy_id',gen_random_uuid()));
    EXCEPTION WHEN SQLSTATE 'P0409' THEN rejected:=true; END;
  ASSERT rejected, 'stale occupant cannot move replacement';
  rejected:=false; BEGIN PERFORM commander_tablet_move_untimed_seat(room,gen_random_uuid(),plan||'{"expected_chip_count":100}');
    EXCEPTION WHEN SQLSTATE 'P0409' THEN rejected:=true; END;
  ASSERT rejected, 'optional count precondition rejects stale editor without clearing source';
  rejected:=false; BEGIN PERFORM commander_tablet_move_untimed_seat(room+1,gen_random_uuid(),plan);
    EXCEPTION WHEN SQLSTATE 'P0404' THEN rejected:=true; END;
  ASSERT rejected, 'other venue cannot move this seat';
  UPDATE commander_tables SET mode='tournament' WHERE id=t2;
  rejected:=false; BEGIN PERFORM commander_tablet_move_untimed_seat(room,gen_random_uuid(),plan);
    EXCEPTION WHEN SQLSTATE 'P0409' THEN rejected:=true; END;
  ASSERT rejected, 'cash move cannot enter tournament';
  UPDATE commander_tables SET mode='cash' WHERE id=t2;
  INSERT INTO commander_table_sessions(id,venue_id,table_number,seat_number,status,player_name,started_at,current_chips,last_chip_count_at)
    VALUES(timed,room,1,2,'active','Desk Player',now(),200,now());
  rejected:=false; BEGIN PERFORM commander_tablet_move_untimed_seat(room,gen_random_uuid(),plan);
    EXCEPTION WHEN SQLSTATE 'P0409' THEN rejected:=true; END;
  ASSERT rejected, 'new timed source is rejected';
  UPDATE commander_table_sessions SET player_name='Replacement' WHERE id=timed;
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id=timed AND current_chips IS NULL AND last_chip_count_at IS NULL), 'service session update still fires identity trigger after execute revoke';
  DELETE FROM commander_table_sessions WHERE id=timed;
  INSERT INTO commander_table_seats(venue_id,table_number,seat_number,status,player_name) VALUES(room,2,1,'occupied','Rival');
  rejected:=false; BEGIN PERFORM commander_tablet_move_untimed_seat(room,gen_random_uuid(),plan);
    EXCEPTION WHEN SQLSTATE 'P0400' THEN rejected:=true; END;
  ASSERT rejected, 'occupied target is rejected';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=1 AND seat_number=2 AND occupancy_id=token AND current_chips=200), 'all refusals leave source intact';

  INSERT INTO commander_games(id,venue_id,table_id,game_type,stakes,status,max_players,current_players) VALUES
    (src_game,room,t3,'nlh','1/3','running',9,1),(dst_game,room,t4,'nlh','1/3','running',9,0);
  INSERT INTO commander_seats(game_id,seat_number,status,player_name,buyin_amount,seated_at) VALUES(src_game,1,'occupied','Mirrored Player',500,now());
  saved_token := gen_random_uuid();
  INSERT INTO commander_table_seats(venue_id,table_number,seat_number,status,player_name,seated_at,occupancy_id,current_chips,last_chip_count_at)
    VALUES(room,3,1,'occupied','Mirrored Player',now(),saved_token,7500,now());
  plan := jsonb_build_object('source_table_number',3,'source_seat_number',1,'target_table_number',2,'target_seat_number',3,'source_occupancy_id',saved_token);
  rejected:=false; BEGIN PERFORM commander_tablet_move_untimed_seat(room,gen_random_uuid(),plan);
    EXCEPTION WHEN SQLSTATE 'P0409' THEN rejected:=true; END;
  ASSERT rejected, 'recorded buy-in cannot be discarded into a table without a game';
  response := commander_tablet_move_untimed_seat(room,gen_random_uuid(),plan||'{"target_table_number":4,"target_seat_number":2}');
  ASSERT EXISTS(SELECT FROM commander_seats WHERE game_id=dst_game AND seat_number=2 AND buyin_amount=500 AND player_name='Mirrored Player'), 'game mirror and buy-in move together';
  ASSERT EXISTS(SELECT FROM commander_seats WHERE game_id=src_game AND seat_number=1 AND status='empty' AND buyin_amount IS NULL), 'source game mirror cleared';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=4 AND seat_number=2 AND current_chips=7500 AND occupancy_id=saved_token), 'cross-table latest stack retained';
  ASSERT (SELECT current_players FROM commander_games WHERE id=src_game)=0 AND (SELECT current_players FROM commander_games WHERE id=dst_game)=1, 'both game counts updated';
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$ BEGIN
  BEGIN PERFORM public.commander_tablet_move_untimed_seat(985,gen_random_uuid(),'{}');
    RAISE EXCEPTION 'anonymous move unexpectedly succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN PERFORM public.commander_tablet_move_untimed_seat(985,gen_random_uuid(),'{}');
    RAISE EXCEPTION 'authenticated move unexpectedly succeeded'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;
