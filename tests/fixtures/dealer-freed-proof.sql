-- The dealer is freed by the row change itself, whatever changed the row.
DO $$
DECLARE
  t1 uuid := gen_random_uuid(); t2 uuid := gen_random_uuid(); t3 uuid := gen_random_uuid();
  g1 uuid := gen_random_uuid();
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); c uuid := gen_random_uuid(); d uuid := gen_random_uuid();
BEGIN
  INSERT INTO commander_tables(id,venue_id,table_number,current_game_id,status,mode,table_purpose,game_type,stakes) VALUES
    (t1,77,1,g1,'in_use','cash','cash_game','nlh','1/2'),
    (t2,77,2,NULL,'in_use','cash','cash_game','nlh','1/2'),
    (t3,77,3,NULL,'reserved','tournament','tournament',NULL,NULL);
  INSERT INTO commander_games(id,venue_id,table_id,game_type,stakes,status,current_players) VALUES (g1,77,t1,'nlh','1/2','running',0);
  INSERT INTO commander_dealers(id,venue_id,is_active,current_status,name) VALUES
    (a,77,true,'dealing','Ana'),(b,77,true,'dealing','Ben'),(c,77,true,'dealing','Cy'),(d,77,true,'on_break','Di');
  INSERT INTO commander_dealer_rotations(venue_id,dealer_id,dealer_name,table_id,table_number,started_at) VALUES
    (77,a,'Ana',t1,1,now()-interval '40 min'),(77,b,'Ben',NULL,2,now()-interval '20 min'),(77,c,'Cy',t3,3,now());

  -- 1. The real close-game function frees the dealer on that table only.
  PERFORM commander_floor_close_cash(77,g1,'{}');
  IF (SELECT status FROM commander_tables WHERE id=t1) <> 'available' THEN RAISE EXCEPTION 'close did not free the table'; END IF;
  IF EXISTS (SELECT FROM commander_dealer_rotations WHERE dealer_id=a AND ended_at IS NULL)
    OR (SELECT current_status FROM commander_dealers WHERE id=a) <> 'available' THEN RAISE EXCEPTION 'closing a game left its dealer dealing'; END IF;
  IF NOT EXISTS (SELECT FROM commander_dealer_rotations WHERE dealer_id=b AND ended_at IS NULL)
    OR (SELECT current_status FROM commander_dealers WHERE id=b) <> 'dealing' THEN RAISE EXCEPTION 'another table''s dealer was touched'; END IF;

  -- 2. Still in play (in_use to reserved, or an edit that is not the status): nothing changes.
  UPDATE commander_tables SET status='reserved' WHERE id=t2;
  UPDATE commander_tables SET stakes='2/5' WHERE id=t2;
  IF NOT EXISTS (SELECT FROM commander_dealer_rotations WHERE dealer_id=b AND ended_at IS NULL) THEN RAISE EXCEPTION 'a table still in play lost its dealer'; END IF;

  -- 3. A down recorded by table number only (older tablets) is ended too.
  UPDATE commander_tables SET status='maintenance' WHERE id=t2;
  IF EXISTS (SELECT FROM commander_dealer_rotations WHERE dealer_id=b AND ended_at IS NULL) THEN RAISE EXCEPTION 'number-only down stayed open'; END IF;

  -- 4. Deactivating a dealer ends the down; one on break leaves the line.
  UPDATE commander_dealers SET is_active=false WHERE id IN (c,d);
  IF EXISTS (SELECT FROM commander_dealer_rotations WHERE dealer_id=c AND ended_at IS NULL)
    OR EXISTS (SELECT FROM commander_dealers WHERE id IN (c,d) AND current_status <> 'off_duty') THEN RAISE EXCEPTION 'a deactivated dealer stayed on'; END IF;

  -- 5. A rolled back close keeps the dealer dealing.
  UPDATE commander_tables SET status='in_use' WHERE id=t1;
  UPDATE commander_dealers SET current_status='dealing' WHERE id=a;
  INSERT INTO commander_dealer_rotations(venue_id,dealer_id,dealer_name,table_id,table_number,started_at) VALUES (77,a,'Ana',t1,1,now());
  BEGIN
    UPDATE commander_tables SET status='available' WHERE id=t1;
    RAISE EXCEPTION USING ERRCODE='P0999', MESSAGE='undo';
  EXCEPTION WHEN SQLSTATE 'P0999' THEN NULL; END;
  IF NOT EXISTS (SELECT FROM commander_dealer_rotations WHERE dealer_id=a AND ended_at IS NULL)
    OR (SELECT current_status FROM commander_dealers WHERE id=a) <> 'dealing' THEN RAISE EXCEPTION 'a failed close freed the dealer'; END IF;
END $$;
