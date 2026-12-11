-- A failed status change or chain update must preserve all prior assignments and receipts.
BEGIN;
CREATE FUNCTION pg_temp.reject_staff_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'injected write failure' USING errcode='P0199'; END $$;
DO $$
DECLARE
  room int := 91;
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); t uuid := gen_random_uuid();
  former uuid := gen_random_uuid(); feeder uuid := gen_random_uuid(); sibling uuid := gen_random_uuid();
  other uuid := gen_random_uuid(); req uuid := gen_random_uuid();
  plan jsonb; answer jsonb; previous uuid;
BEGIN
  INSERT INTO commander_tables(id,venue_id,table_number) VALUES(t,room,4);
  INSERT INTO commander_dealers(id,venue_id,is_active,current_status,name) VALUES
    (a,room,true,'dealing','Former'),(b,room,true,'available','Relief');
  INSERT INTO commander_dealer_rotations(venue_id,dealer_id,table_id,table_number,started_at)
    VALUES(room,a,t,4,now()) RETURNING id INTO previous;
  plan := jsonb_build_object('dealer_id',b,'table_id',t,'action','push','expected_rotation',null,'expected_status','available','expected_target_rotation',previous);
  BEGIN PERFORM commander_floor_dealer(room,gen_random_uuid(),plan || '{"expected_target_rotation":null}'::jsonb);
    RAISE EXCEPTION 'stale destination accepted'; EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;
  CREATE TRIGGER fail_dealer BEFORE UPDATE ON commander_dealers FOR EACH ROW WHEN(NEW.current_status='dealing') EXECUTE FUNCTION pg_temp.reject_staff_update();
  BEGIN PERFORM commander_floor_dealer(room,req,plan); RAISE EXCEPTION 'missing write fault'; EXCEPTION WHEN sqlstate 'P0199' THEN NULL; END;
  ASSERT EXISTS(SELECT FROM commander_dealer_rotations WHERE id=previous AND ended_at IS NULL);
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id=a AND current_status='dealing');
  ASSERT NOT EXISTS(SELECT FROM commander_floor_operation_receipts WHERE request_id=req);
  DROP TRIGGER fail_dealer ON commander_dealers;
  answer := commander_floor_dealer(room,req,plan);
  ASSERT answer=commander_floor_dealer(room,req,plan);
  ASSERT answer->>'message'='Relief Pushed To Table 4';
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id=a AND current_status='available');
  ASSERT (SELECT count(*) FROM commander_dealer_rotations WHERE table_id=t AND ended_at IS NULL)=1;
  BEGIN PERFORM commander_floor_dealer(room,gen_random_uuid(),plan); RAISE EXCEPTION 'stale push accepted'; EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;
  BEGIN PERFORM commander_floor_dealer(room+1,gen_random_uuid(),plan); RAISE EXCEPTION 'foreign table accepted'; EXCEPTION WHEN sqlstate 'P0404' THEN NULL; END;
  PERFORM commander_floor_dealer(room,gen_random_uuid(),jsonb_build_object('action','break','dealer_id',b));
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id=b AND current_status='on_break' AND break_started_at IS NOT NULL);
  PERFORM commander_floor_dealer(room,gen_random_uuid(),jsonb_build_object('action','return','dealer_id',b));
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id=b AND current_status='available' AND break_started_at IS NULL);
  PERFORM commander_floor_dealer(room,gen_random_uuid(),jsonb_build_object('action','clock_off','dealer_id',b));
  ASSERT EXISTS(SELECT FROM commander_dealers WHERE id=b AND current_status='off_duty');

  INSERT INTO commander_games(id,venue_id,game_type,stakes,status,parent_game_id,is_must_move) VALUES
    (former,room,'nlh','1/2','running',NULL,false),(feeder,room,'nlh','1/2','running',former,true),
    (sibling,room,'nlh','1/2','running',former,true),(other,room,'plo','1/2','running',NULL,false);
  req := gen_random_uuid();
  plan := jsonb_build_object('old_main_game_id',former,'new_main_game_id',feeder);
  CREATE TRIGGER fail_chain BEFORE UPDATE ON commander_games FOR EACH ROW WHEN(OLD.is_must_move=false) EXECUTE FUNCTION pg_temp.reject_staff_update();
  BEGIN PERFORM commander_floor_promote(room,req,plan); RAISE EXCEPTION 'missing chain fault'; EXCEPTION WHEN sqlstate 'P0199' THEN NULL; END;
  ASSERT (SELECT parent_game_id FROM commander_games WHERE id=feeder)=former;
  ASSERT NOT EXISTS(SELECT FROM commander_floor_operation_receipts WHERE request_id=req);
  DROP TRIGGER fail_chain ON commander_games;
  answer := commander_floor_promote(room,req,plan);
  ASSERT answer=commander_floor_promote(room,req,plan);
  ASSERT (SELECT count(*) FROM commander_games WHERE parent_game_id=feeder)=2;
  ASSERT EXISTS(SELECT FROM commander_games WHERE id=feeder AND parent_game_id IS NULL AND NOT is_must_move);
  BEGIN PERFORM commander_floor_promote(room,gen_random_uuid(),plan); RAISE EXCEPTION 'stale chain accepted'; EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;
  BEGIN PERFORM commander_floor_promote(room,gen_random_uuid(),jsonb_build_object('old_main_game_id',other,'new_main_game_id',former));
    RAISE EXCEPTION 'different game promoted'; EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;
END $$;
ROLLBACK;
