BEGIN;
CREATE FUNCTION pg_temp.reject_break_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION USING errcode='P0199',message='Injected failure after transfer and list shift'; END $$;
DO $$
DECLARE
  room integer := 933;
  src uuid:=gen_random_uuid(); dst uuid:=gen_random_uuid(); st uuid:=gen_random_uuid(); dt uuid:=gen_random_uuid();
  timed uuid:=gen_random_uuid(); member uuid:=gen_random_uuid(); waiter uuid:=gen_random_uuid(); before_key uuid:=gen_random_uuid();
  src_player uuid:=gen_random_uuid(); held uuid:=gen_random_uuid(); target_player uuid:=gen_random_uuid();
  preview jsonb; intent jsonb; answer jsonb; req uuid:=gen_random_uuid();
BEGIN
  INSERT INTO commander_tables(id,venue_id,table_number,current_game_id,max_seats,status,mode)
    VALUES(st,room,1,src,9,'in_use','cash'),(dt,room,2,dst,9,'in_use','cash');
  INSERT INTO commander_games(id,venue_id,game_type,stakes,table_id,status,current_players,max_players) VALUES
    (src,room,'nlh','$1/$2',st,'running',2,9),(dst,room,'nlh','1/2',dt,'running',0,2);
  INSERT INTO commander_table_sessions(id,venue_id,table_number,seat_number,status,time_allocated_minutes,amount_paid,member_id,player_name)
    VALUES(timed,room,1,1,'paused',145,35,member,'Timed');
  INSERT INTO commander_seats(game_id,seat_number,status,player_id,player_name,buyin_amount,session_id)
    VALUES(src,1,'occupied',src_player,'Timed',180,timed),(src,3,'occupied',target_player,'Game Only',NULL,NULL),(dst,2,'reserved',NULL,'Held',NULL,NULL);
  INSERT INTO commander_waitlist(id,venue_id,game_type,stakes,position,status,player_name) VALUES(waiter,room,'nlh','1/2',1,'waiting','Next');
  INSERT INTO commander_waitlist(venue_id,game_id,game_type,stakes,position,status,player_name,player_id,player_phone,seated_at)
    VALUES(room,src,'nlh','1/2',2,'seated','Game Only',held,'incorrect',now()),(room,src,'nlh','1/2',2,'seated','Game Only',target_player,'correct',now());
  preview:=commander_floor_break(room,req,jsonb_build_object('dry_run',true,'game_id',src));
  ASSERT preview->'moves'->0->>'to_seat'='1' AND preview->'waitlist'->0->>'from_seat'='3';
  ASSERT NOT EXISTS(SELECT FROM commander_floor_operation_receipts WHERE request_id=req);
  intent:=jsonb_build_object('dry_run',false,'game_id',src,'expected',preview->'preview');

  -- Held game-seat, live-session-only and physical-seat-only targets are never available.
  INSERT INTO commander_table_seats(venue_id,table_number,seat_number,status,player_name) VALUES(room,2,1,'reserved','Held');
  BEGIN PERFORM commander_floor_break(room,req,intent); RAISE EXCEPTION 'timed overflow listed'; EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id=timed AND table_number=1 AND amount_paid=35);
  DELETE FROM commander_table_seats WHERE venue_id=room AND table_number=2;
  UPDATE commander_seats SET player_name='Changed' WHERE game_id=src AND seat_number=3;
  BEGIN PERFORM commander_floor_break(room,req,intent); RAISE EXCEPTION 'stale person accepted'; EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;
  UPDATE commander_seats SET player_name='Game Only' WHERE game_id=src AND seat_number=3;
  BEGIN PERFORM commander_floor_break(room+1,req,intent); RAISE EXCEPTION 'foreign room'; EXCEPTION WHEN sqlstate 'P0404' THEN NULL; END;

  CREATE TRIGGER fail_break BEFORE INSERT ON commander_waitlist FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_break_insert();
  BEGIN PERFORM commander_floor_break(room,req,intent); RAISE EXCEPTION 'missing injected fault'; EXCEPTION WHEN sqlstate 'P0199' THEN NULL; END;
  ASSERT EXISTS(SELECT FROM commander_games WHERE id=src AND status='running' AND current_players=2);
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id=timed AND table_number=1 AND seat_number=1 AND amount_paid=35 AND time_allocated_minutes=145);
  ASSERT EXISTS(SELECT FROM commander_waitlist WHERE id=waiter AND position=1);
  ASSERT NOT EXISTS(SELECT FROM commander_seats WHERE game_id=dst AND seat_number=1 AND status='occupied');
  ASSERT NOT EXISTS(SELECT FROM commander_floor_operation_receipts WHERE request_id=req);
  DROP TRIGGER fail_break ON commander_waitlist;
  answer:=commander_floor_break(room,req,intent);
  ASSERT answer->>'closed'='true' AND answer->>'moved'='1' AND answer->>'listed'='1';
  ASSERT answer=commander_floor_break(room,req,intent);
  ASSERT answer=commander_floor_break(room,req,jsonb_build_object('dry_run',true,'game_id',src));
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id=timed AND member_id=member AND table_number=2 AND seat_number=1 AND status='paused' AND amount_paid=35 AND time_allocated_minutes=145);
  ASSERT EXISTS(SELECT FROM commander_seats WHERE game_id=dst AND seat_number=1 AND buyin_amount=180 AND player_id=src_player AND session_id=timed);
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=2 AND member_id=member AND player_name='Timed');
  ASSERT EXISTS(SELECT FROM commander_games WHERE id=dst AND current_players=1);
  ASSERT EXISTS(SELECT FROM commander_games WHERE id=src AND status='closed');
  ASSERT EXISTS(SELECT FROM commander_tables WHERE id=st AND current_game_id IS NULL AND status='available');
  ASSERT EXISTS(SELECT FROM commander_waitlist WHERE venue_id=room AND position=1 AND player_id=target_player AND player_phone='correct' AND status='waiting');
  ASSERT EXISTS(SELECT FROM commander_waitlist WHERE id=waiter AND position=2);
END $$;
ROLLBACK;

BEGIN;
DO $$
DECLARE
  room int:=807; source uuid:=gen_random_uuid(); st uuid:=gen_random_uuid();
  destination uuid:=gen_random_uuid(); dt uuid:=gen_random_uuid();
  account uuid:=gen_random_uuid(); active_entry uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
  preview jsonb; req uuid:=gen_random_uuid();
BEGIN
  INSERT INTO commander_tables(id,venue_id,table_number,current_game_id,max_seats,status,mode) VALUES
    (st,room,4,source,2,'in_use','cash'),(dt,room,5,destination,8,'in_use','cash');
  INSERT INTO commander_games(id,venue_id,game_type,stakes,table_id,status,current_players,max_players) VALUES
    (source,room,'plo','2/5',st,'running',2,2),(destination,room,'plo','2/5',dt,'running',1,1);
  INSERT INTO commander_table_sessions(venue_id,table_number,seat_number,status,member_id,player_name)
    VALUES(room,5,1,'meal_break',gen_random_uuid(),'Other table timed player');
  INSERT INTO commander_seats(game_id,seat_number,status,player_id,player_name,buyin_amount) VALUES
    (source,1,'occupied',account,'Match',120),(source,2,'occupied',NULL,'Same Name',NULL);
  INSERT INTO commander_waitlist(id,venue_id,game_type,stakes,position,status,player_name,player_id,player_phone,seated_at)
    VALUES(active_entry,room,'plo','2/5',6,'waiting','Match',account,'verified',NULL),
      (gen_random_uuid(),room,'plo','2/5',1,'seated','Same Name',other,'someone else',now());
  BEGIN PERFORM commander_floor_break(room,req,jsonb_build_object('game_id',source,'dry_run',true));
    RAISE EXCEPTION 'positive buy-in lost'; EXCEPTION WHEN sqlstate 'P0409' THEN NULL; END;
  UPDATE commander_seats SET buyin_amount=NULL WHERE game_id=source AND seat_number=1;
  preview:=commander_floor_break(room,req,jsonb_build_object('game_id',source,'dry_run',true));
  ASSERT jsonb_array_length(preview->'moves')=0 AND jsonb_array_length(preview->'waitlist')=2;
  PERFORM commander_floor_break(room,req,jsonb_build_object('game_id',source,'expected',preview->'preview'));
  ASSERT (SELECT count(*) FROM commander_waitlist WHERE venue_id=room AND status='waiting')=2;
  ASSERT EXISTS(SELECT FROM commander_waitlist WHERE id=active_entry AND position=1 AND player_phone='verified' AND player_id=account);
  ASSERT EXISTS(SELECT FROM commander_waitlist WHERE venue_id=room AND status='waiting' AND position=2 AND player_phone IS NULL AND player_id IS NULL AND player_name='Same Name');
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE venue_id=room AND table_number=5 AND seat_number=1 AND status='meal_break');
END $$;
ROLLBACK;

-- Preserve the reviewed balancing rule: most open seats first, then lower table and seat.
BEGIN;
DO $$
DECLARE
  g1 uuid:=gen_random_uuid(); g2 uuid:=gen_random_uuid(); g3 uuid:=gen_random_uuid();
  t1 uuid:=gen_random_uuid(); t2 uuid:=gen_random_uuid(); t3 uuid:=gen_random_uuid(); preview jsonb;
BEGIN
  INSERT INTO commander_tables(id,venue_id,table_number,status,mode) VALUES
    (t1,951,1,'in_use','cash'),(t2,951,2,'in_use','cash'),(t3,951,3,'in_use','cash');
  INSERT INTO commander_games(id,venue_id,game_type,stakes,table_id,status,max_players) VALUES
    (g1,951,'nlh','$1/$3',t1,'running',9),(g2,951,'nlh','1/3',t2,'running',2),(g3,951,'nlh','1/3',t3,'running',1);
  INSERT INTO commander_seats(game_id,seat_number,status,player_name) VALUES
    (g1,4,'occupied','Bob'),(g1,1,'occupied','Ann'),(g1,7,'occupied','Cy');
  preview:=commander_floor_break(951,NULL,jsonb_build_object('game_id',g1,'dry_run',true));
  ASSERT (SELECT array_agg(format('%s:%s:%s',v->>'player_name',v->>'to_table',v->>'to_seat') ORDER BY n)
    FROM jsonb_array_elements(preview->'moves') WITH ORDINALITY r(v,n))=array['Ann:2:1','Bob:2:2','Cy:3:1'];
END $$;
ROLLBACK;
