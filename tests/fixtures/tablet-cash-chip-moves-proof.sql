BEGIN;
DO $$
DECLARE
  room integer := 972;
  source_game uuid := gen_random_uuid(); target_game uuid := gen_random_uuid();
  source_table uuid := gen_random_uuid(); target_table uuid := gen_random_uuid();
  session_key uuid := gen_random_uuid(); member_key uuid := gen_random_uuid();
  desk_key uuid := gen_random_uuid(); desk_seat uuid; result jsonb; preview jsonb; request_key uuid := gen_random_uuid();
BEGIN
  INSERT INTO commander_tables(id,venue_id,table_number,status,mode,current_game_id,max_seats)
    VALUES(source_table,room,1,'in_use','cash',source_game,9),(target_table,room,2,'in_use','cash',target_game,9);
  INSERT INTO commander_games(id,venue_id,table_id,game_type,stakes,status,current_players,max_players,is_must_move,parent_game_id)
    VALUES(source_game,room,source_table,'nlh','1/3','running',2,9,true,target_game),
      (target_game,room,target_table,'nlh','1/3','running',0,9,false,NULL);
  INSERT INTO commander_seats(game_id,seat_number,status,player_name,buyin_amount,seated_at)
    VALUES(source_game,1,'occupied','Desk Player',250,now()) RETURNING id INTO desk_seat;
  INSERT INTO commander_table_seats(venue_id,table_number,seat_number,status,player_name,seated_at,occupancy_id,current_chips,last_chip_count_at)
    VALUES(room,1,1,'occupied','Desk Player',now(),desk_key,9000,now());
  INSERT INTO commander_table_sessions(id,venue_id,table_number,seat_number,status,member_id,player_name,started_at,time_allocated_minutes,amount_paid,current_chips,last_chip_count_at)
    VALUES(session_key,room,1,4,'paused',member_key,'Timed Player',now(),120,30,15000,now());
  INSERT INTO commander_seats(game_id,seat_number,status,player_id,player_name,buyin_amount,session_id,seated_at)
    VALUES(source_game,4,'occupied',member_key,'Timed Player',200,session_key,now());

  result := commander_floor_move(room,gen_random_uuid(),jsonb_build_object('source',source_game,'target',target_game,'seat_id',desk_seat,'target_seat_number',2));
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=2 AND seat_number=2 AND occupancy_id=desk_key AND current_chips=9000), 'must-move retains desk identity and chips';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=1 AND seat_number=1 AND status='empty' AND current_chips IS NULL), 'must-move clears source chips';
  ASSERT EXISTS(SELECT FROM commander_seats WHERE game_id=target_game AND seat_number=2 AND buyin_amount=250), 'buy-in stays unchanged';

  SELECT id INTO desk_seat FROM commander_seats WHERE game_id=target_game AND seat_number=2;
  result := commander_floor_table_change_seat(room,gen_random_uuid(),jsonb_build_object('source_game_id',target_game,'target_game_id',source_game,'seat_id',desk_seat,'target_seat_number',3));
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=1 AND seat_number=3 AND occupancy_id=desk_key AND current_chips=9000), 'table-change retains desk chips';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=2 AND seat_number=2 AND current_chips IS NULL), 'table-change clears source chips';

  preview := commander_floor_break(room,request_key,jsonb_build_object('game_id',source_game,'dry_run',true));
  result := commander_floor_break(room,request_key,jsonb_build_object('game_id',source_game,'expected',preview->'preview'));
  ASSERT (result->>'moved')::integer=2, 'break transfers both players';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=2 AND occupancy_id=desk_key AND current_chips=9000), 'break retains desk chips';
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id=session_key AND table_number=2 AND current_chips=15000 AND time_allocated_minutes=120 AND amount_paid=30), 'break retains timed stack and money fields';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=2 AND member_id=member_key AND current_chips=15000), 'break mirrors timed chips at destination';
  ASSERT NOT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=room AND table_number=1 AND current_chips IS NOT NULL), 'closed table contains no stale count';
END;
$$;
ROLLBACK;
