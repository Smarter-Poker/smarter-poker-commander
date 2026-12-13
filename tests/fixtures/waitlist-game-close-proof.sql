BEGIN;
DO $$
DECLARE
  room int := 7951; signer uuid := gen_random_uuid(); op uuid := gen_random_uuid();
  physical uuid := gen_random_uuid(); live uuid := gen_random_uuid(); event uuid := gen_random_uuid();
  historic uuid := gen_random_uuid(); answer jsonb;
BEGIN
  INSERT INTO commander_staff VALUES (signer,room,'Desk Lead','manager',true);
  INSERT INTO commander_venue_settings(venue_id,desk_customization) VALUES
    (room,'{"gameTypes":["BIG O::Spread Limit","NLH $1/$2","PLO 4/8"],"waitSms":false}');
  INSERT INTO commander_tables(id,venue_id,table_number,mode,tournament_id) VALUES(physical,room,7,'tournament',event);
  INSERT INTO commander_games(id,venue_id,table_id,game_type,stakes,status) VALUES(live,room,physical,'nlh','1/2','running');
  INSERT INTO commander_waitlist(venue_id,status,game_type,stakes,game_id,called_table_number,tournament_id) VALUES
    (room,'waiting','NLH','1/2',null,null,null),(room,'called','nlh','$1 / $2',null,null,null),
    (room,'waiting','NLH','1/2',live,null,null),(room,'called','NLH','1/2',null,7,null),
    (room,'waiting','NLH','1/2',null,null,event),(room+1,'waiting','NLH','1/2',null,null,null);
  BEGIN
    PERFORM commander_close_waitlist_interest(room,'NLH','1/2',gen_random_uuid(),op,false);
    ASSERT false,'unknown signer';
  EXCEPTION WHEN SQLSTATE 'P0403' THEN NULL; END;
  answer := commander_close_waitlist_interest(room,'nlh','1/2',signer,op,false);
  ASSERT answer='{"game_types":["BIG O::Spread Limit","PLO 4/8"],"removed_count":2,"kept_running":false}'::jsonb,'close result';
  ASSERT commander_close_waitlist_interest(room,'NLH','$1/$2',signer,op,false)=answer,'lost response replay';
  ASSERT (SELECT count(*) FROM commander_waitlist WHERE venue_id=room AND status IN ('called','waiting'))=3,'tournament entries changed';
  ASSERT (SELECT count(*) FROM commander_waitlist_history WHERE venue_id=room)=2,'history or replay';
  ASSERT (SELECT count(*) FROM commander_audit_logs WHERE staff_id=signer AND actor_name='Desk Lead' AND metadata->>'request_id'=op::text)=1,'signed audit';
  ASSERT EXISTS (SELECT FROM commander_waitlist WHERE venue_id=room+1 AND status='waiting'),'other venue';
  ASSERT (SELECT desk_customization->>'waitSms' FROM commander_venue_settings WHERE venue_id=room)='false','unrelated setting';
  BEGIN
    INSERT INTO commander_waitlist(venue_id,game_type,stakes,status) VALUES (room,'NLH','1/2','waiting');
    ASSERT false,'stale cash signup';
  EXCEPTION WHEN SQLSTATE 'PWL04' THEN NULL; END;
  INSERT INTO commander_waitlist(venue_id,game_type,stakes,status,tournament_id) VALUES(room,'NLH','1/2','waiting',event);
  INSERT INTO commander_waitlist(venue_id,game_type,stakes,status,game_id) VALUES(room,'NLH','1/2','waiting',live);
  ASSERT (SELECT status FROM commander_games WHERE id=live)='running','tournament game touched';
  INSERT INTO commander_games(id,venue_id,game_type,stakes,status) VALUES(historic,room,'plo','4/8','running');
  BEGIN
    PERFORM commander_close_waitlist_interest(room,'PLO','4/8',signer,gen_random_uuid(),false);
    ASSERT false,'running game closed';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  UPDATE commander_games SET status='waiting' WHERE id=historic;
  INSERT INTO commander_seats(game_id,seat_number,status) VALUES (historic,1,'occupied');
  BEGIN
    PERFORM commander_close_waitlist_interest(room,'PLO','4/8',signer,gen_random_uuid(),false);
    ASSERT false,'occupied waiting game closed';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
  UPDATE commander_seats SET status='empty' WHERE game_id=historic;
  PERFORM commander_close_waitlist_interest(room,'PLO','4/8',signer,gen_random_uuid(),false);
  ASSERT (SELECT status FROM commander_games WHERE id=historic)='closed','empty waiting game stayed open';
  ASSERT commander_waitlist_label_key('BIG O::Spread Limit')=commander_waitlist_game_key('big_o','Spread Limit'),'floor game alias';
  BEGIN
    PERFORM commander_close_waitlist_interest(room,'BIG O','Spread Limit',signer,op,false);
    ASSERT false,'changed operation identity';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL; END;
END $$;

-- Legacy no-stakes list is a separate game. A verified tablet owner without
-- a staff record is attributed to their profile and only within their venue.
DO $$
DECLARE owner_profile uuid := gen_random_uuid(); other uuid := gen_random_uuid(); result jsonb;
BEGIN
  INSERT INTO commander_subscriptions(venue_id,owner_id,status) VALUES(7952,owner_profile,'trialing'),(7953,other,'active');
  INSERT INTO commander_venue_settings(venue_id,desk_customization) VALUES(7952,'{"gameTypes":["PLO","PLO 4/8"]}');
  BEGIN
    PERFORM commander_close_waitlist_interest(7952,'PLO','',other,gen_random_uuid(),true);
    ASSERT false,'cross-venue subscription accepted';
  EXCEPTION WHEN SQLSTATE 'P0403' THEN NULL; END;
  BEGIN
    PERFORM commander_close_waitlist_interest(7952,'PLO','',owner_profile,gen_random_uuid(),false);
    ASSERT false,'desk bypassed staff signer';
  EXCEPTION WHEN SQLSTATE 'P0403' THEN NULL; END;
  result := commander_close_waitlist_interest(7952,'PLO',NULL,owner_profile,gen_random_uuid(),true);
  ASSERT result->'game_types'='["PLO 4/8"]'::jsonb,'null stakes matched another list';
  ASSERT EXISTS (SELECT FROM commander_audit_logs WHERE venue_id=7952 AND user_id=owner_profile AND staff_id IS NULL AND actor_name='Owner'),'owner audit lost';
END $$;

CREATE FUNCTION pg_temp.refuse_close_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='P0199',MESSAGE='Injected audit write failure'; END $$;
CREATE TRIGGER test_refuse_close_audit BEFORE INSERT ON commander_audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_close_audit();
DO $$
DECLARE signer uuid; op uuid := gen_random_uuid();
BEGIN
  SELECT id INTO signer FROM commander_staff WHERE venue_id=7951;
  INSERT INTO commander_waitlist(venue_id,game_type,stakes,status) VALUES(7951,'BIG O','Spread Limit','waiting');
  BEGIN
    PERFORM commander_close_waitlist_interest(7951,'BIG O','Spread Limit',signer,op,false);
    ASSERT false,'injected error lost';
  EXCEPTION WHEN SQLSTATE 'P0199' THEN NULL; END;
  ASSERT EXISTS (SELECT FROM commander_waitlist WHERE venue_id=7951 AND game_type='BIG O' AND status='waiting'),'partial queue write';
  ASSERT (SELECT desk_customization->'gameTypes' FROM commander_venue_settings WHERE venue_id=7951)='["BIG O::Spread Limit"]'::jsonb,'partial settings write';
  ASSERT NOT EXISTS (SELECT FROM commander_waitlist_closed_games WHERE venue_id=7951 AND game_key=commander_waitlist_label_key('BIG O::Spread Limit')),'partial closure';
  ASSERT NOT EXISTS (SELECT FROM commander_floor_operation_receipts WHERE venue_id=7951 AND request_id=op),'partial receipt';
END $$;
ROLLBACK;
