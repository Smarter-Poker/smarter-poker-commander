-- Exercise the real close transition. Failure must leave all ownership and counts intact.
DO $$
DECLARE
  table_id uuid := gen_random_uuid();
  old_game uuid := gen_random_uuid();
  new_game uuid := gen_random_uuid();
  table_num integer := 197;
  answer jsonb;
BEGIN
  INSERT INTO commander_tables (id,venue_id,table_number,current_game_id,status,mode,table_purpose,game_type,stakes)
    VALUES (table_id,7,table_num,old_game,'in_use','cash','cash_game','nlh','1/2');
  INSERT INTO commander_games (id,venue_id,table_id,game_type,stakes,status,current_players)
    VALUES (old_game,7,table_id,'nlh','1/2','running',1);
  INSERT INTO commander_table_sessions (venue_id,table_number,seat_number,status)
    VALUES (7,table_num,1,'paused');
  BEGIN
    PERFORM commander_floor_close_cash(7,old_game,'{}');
    RAISE EXCEPTION 'closed a live timed session';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  IF (SELECT current_players FROM commander_games WHERE id=old_game) <> 1
    OR (SELECT current_game_id FROM commander_tables WHERE id=table_id) IS DISTINCT FROM old_game
    OR NOT EXISTS (SELECT FROM commander_table_sessions WHERE venue_id=7 AND table_number=table_num AND status='paused') THEN
    RAISE EXCEPTION 'refused close altered live state';
  END IF;
  UPDATE commander_table_sessions SET status='ended' WHERE venue_id=7 AND table_number=table_num;
  INSERT INTO commander_seats (game_id,seat_number,status) VALUES (old_game,1,'occupied');
  BEGIN
    PERFORM commander_floor_close_cash(7,old_game,'{}');
    RAISE EXCEPTION 'closed a game with a late seat';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  UPDATE commander_seats SET status='empty' WHERE game_id=old_game;
  BEGIN
    PERFORM commander_floor_close_cash(8,old_game,'{}');
    RAISE EXCEPTION 'closed another room game';
  EXCEPTION WHEN SQLSTATE 'P0404' THEN NULL; END;

  UPDATE commander_tables SET status='maintenance' WHERE id=table_id;
  BEGIN
    PERFORM commander_floor_close_cash(7,old_game,'{}');
    RAISE EXCEPTION 'close replaced the room maintenance state';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  UPDATE commander_tables SET status='in_use' WHERE id=table_id;
  answer := commander_floor_close_cash(7,old_game,'{"settings":{"verified":true}}');
  IF answer->>'status' <> 'closed' OR answer->'settings' <> '{"verified":true}'::jsonb
     OR NOT EXISTS (SELECT FROM commander_tables WHERE id=table_id AND status='available' AND current_game_id IS NULL) THEN
    RAISE EXCEPTION 'closed game did not release its own table and return its persisted state';
  END IF;
  INSERT INTO commander_games (id,venue_id,table_id,game_type,stakes,status,current_players)
    VALUES (new_game,7,table_id,'nlh','1/2','running',1);
  UPDATE commander_tables SET status='in_use', current_game_id=new_game WHERE id=table_id;
  PERFORM commander_floor_close_cash(7,old_game,'{}');
  IF NOT EXISTS (SELECT FROM commander_tables WHERE id=table_id AND status='in_use' AND current_game_id=new_game) THEN
    RAISE EXCEPTION 'replaying close released the new game';
  END IF;
END $$;
