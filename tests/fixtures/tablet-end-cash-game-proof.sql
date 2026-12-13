-- Drive the same transaction the signed dealer tablet invokes.
DO $$
DECLARE
  venue integer := 7;
  staff uuid := gen_random_uuid();
  first_table uuid := gen_random_uuid();
  last_table uuid := gen_random_uuid();
  first_game uuid := gen_random_uuid();
  last_game uuid := gen_random_uuid();
  waiter uuid := gen_random_uuid();
  op uuid := gen_random_uuid();
  first_result jsonb;
  last_result jsonb;
BEGIN
  INSERT INTO commander_staff (id,venue_id,display_name,role,is_active) VALUES(staff,venue,'Fixture Dealer','dealer',true);
  INSERT INTO commander_tables (id,venue_id,table_number,current_game_id,status,mode,table_purpose,game_type,stakes) VALUES
    (first_table,venue,854,first_game,'in_use','cash','cash_game','nlh','81/162'),
    (last_table,venue,855,last_game,'in_use','cash','cash_game','nlh','81/162');
  INSERT INTO commander_games (id,venue_id,table_id,game_type,stakes,status,current_players,started_at) VALUES
    (first_game,venue,first_table,'nlh','81/162','running',0,now()),
    (last_game,venue,last_table,'nlh','81/162','running',0,now());
  INSERT INTO commander_waitlist (id,venue_id,game_type,stakes,status,player_name,position)
    VALUES(waiter,venue,'nlh','81/162','waiting','Fixture Player',1);
  first_result := commander_tablet_end_cash_game(venue,first_table,854,first_game,staff,gen_random_uuid());
  IF first_result->>'kept_running' IS DISTINCT FROM 'true'
     OR (SELECT status FROM commander_waitlist WHERE id=waiter) IS DISTINCT FROM 'waiting'
     OR (SELECT status FROM commander_games WHERE id=last_game) IS DISTINCT FROM 'running' THEN
    RAISE EXCEPTION 'ending first table discarded shared list or other game: %',first_result;
  END IF;
  INSERT INTO commander_table_sessions(venue_id,table_number,seat_number,status) VALUES (venue,855,1,'paused');
  BEGIN
    PERFORM commander_tablet_end_cash_game(venue,last_table,855,last_game,staff,op);
    RAISE EXCEPTION 'paused paid session allowed game to end';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  UPDATE commander_table_sessions SET status='ended' WHERE venue_id=venue AND table_number=855;
  UPDATE commander_games SET current_players=1 WHERE id=last_game;
  BEGIN
    PERFORM commander_tablet_end_cash_game(venue,last_table,855,last_game,staff,op);
    RAISE EXCEPTION 'unreconciled player count allowed game to end';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  UPDATE commander_games SET current_players=0 WHERE id=last_game;
  BEGIN
    PERFORM commander_tablet_end_cash_game(venue,last_table,854,last_game,staff,op);
    RAISE EXCEPTION 'stale tablet number allowed a different game closure';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  IF (SELECT status FROM commander_waitlist WHERE id=waiter) IS DISTINCT FROM 'waiting'
     OR (SELECT current_game_id FROM commander_tables WHERE id=last_table) IS DISTINCT FROM last_game THEN
    RAISE EXCEPTION 'rejected close mutated the list or table';
  END IF;
  last_result := commander_tablet_end_cash_game(venue,last_table,855,last_game,staff,op);
  IF last_result->>'closed' IS DISTINCT FROM 'true' OR (last_result->>'removed_count')::integer IS DISTINCT FROM 1
     OR (SELECT status FROM commander_games WHERE id=last_game) IS DISTINCT FROM 'closed'
     OR (SELECT current_game_id FROM commander_tables WHERE id=last_table) IS NOT NULL
     OR EXISTS(SELECT FROM commander_waitlist WHERE id=waiter AND status='waiting') THEN
    RAISE EXCEPTION 'ending last table failed to close correlated game and list: %',last_result;
  END IF;
  INSERT INTO commander_games(venue_id,game_type,stakes,status,current_players) VALUES(venue,'nlh','81/162','waiting',0);
  INSERT INTO commander_waitlist (venue_id,game_type,stakes,status,player_name,position)
    VALUES(venue,'nlh','81/162','waiting','New Interest',1);
  IF commander_tablet_end_cash_game(venue,last_table,855,last_game,staff,op) IS DISTINCT FROM last_result THEN
    RAISE EXCEPTION 'lost acknowledgement did not recover original receipt';
  END IF;
  BEGIN
    PERFORM commander_tablet_end_cash_game(venue,last_table,855,last_game,staff,gen_random_uuid());
    RAISE EXCEPTION 'a stale close touched a later list';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  IF NOT EXISTS(SELECT FROM commander_waitlist WHERE venue_id=venue AND player_name='New Interest' AND status='waiting') THEN
    RAISE EXCEPTION 'replayed tablet action removed a later player';
  END IF;
END $$;
