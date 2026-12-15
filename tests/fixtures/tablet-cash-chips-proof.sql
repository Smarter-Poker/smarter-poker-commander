DO $$
DECLARE
  session_key uuid := gen_random_uuid();
  member_key uuid := gen_random_uuid();
  sitting_key uuid;
  moved_key uuid;
  result jsonb;
  count_at timestamptz;
BEGIN
  INSERT INTO commander_tables(venue_id,table_number) VALUES(7,1),(7,2),(8,1);
  INSERT INTO commander_table_sessions(id,venue_id,table_number,seat_number,member_id,player_name,status,started_at,time_allocated_minutes,amount_paid)
    VALUES(session_key,7,1,1,member_key,'Timed Player','active',now(),120,50);
  INSERT INTO commander_table_seats(venue_id,table_number,seat_number,member_id,player_name,status,seated_at)
    VALUES(7,1,1,member_key,'Timed Player','occupied',now()),(7,1,2,NULL,'Desk Player','occupied',now());

  result := commander_set_cash_chip_count(7,1,1,15000,session_key,NULL,NULL);
  ASSERT (result->>'ok')::boolean, 'session count is saved';
  ASSERT (result->>'previous_chips') IS NULL, 'unknown count is distinct from zero';
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id=session_key AND current_chips=15000 AND time_allocated_minutes=120 AND amount_paid=50), 'only informational columns change';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=7 AND table_number=1 AND seat_number=1 AND current_chips=15000), 'matching physical seat is mirrored';
  result := commander_set_cash_chip_count(7,1,1,16000,session_key,NULL,NULL);
  ASSERT result->>'code'='CHIP_COUNT_CHANGED', 'simultaneous editor cannot overwrite a newer count';
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id=session_key AND current_chips=15000), 'stale edit leaves count untouched';
  result := commander_set_cash_chip_count(8,1,1,17000,session_key,NULL,15000);
  ASSERT result->>'code'='STALE_PLAYER', 'session guard is venue scoped';
  UPDATE commander_tables SET mode='tournament' WHERE venue_id=7 AND table_number=1;
  result := commander_set_cash_chip_count(7,1,1,17000,session_key,NULL,15000);
  ASSERT result->>'code'='TABLE_MODE_CHANGED', 'mode change is checked while locked';
  UPDATE commander_tables SET mode='cash' WHERE venue_id=7 AND table_number=1;

  UPDATE commander_table_sessions SET table_number=2,seat_number=3 WHERE id=session_key;
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id=session_key AND current_chips=15000), 'session move retains player count';
  result := commander_set_cash_chip_count(7,1,1,17000,session_key,NULL,15000);
  ASSERT result->>'code'='STALE_PLAYER', 'old table editor cannot follow a moved player';
  result := commander_set_cash_chip_count(7,2,3,0,session_key,NULL,15000);
  ASSERT (result->>'ok')::boolean AND (result->>'delta')::integer=-15000, 'zero is a real editable count';
  UPDATE commander_table_sessions SET member_id=gen_random_uuid(),player_name='Replacement' WHERE id=session_key;
  ASSERT EXISTS(SELECT FROM commander_table_sessions WHERE id=session_key AND current_chips IS NULL), 'reused session never leaks count';

  SELECT occupancy_id INTO sitting_key FROM commander_table_seats WHERE venue_id=7 AND table_number=1 AND seat_number=2;
  result := commander_set_cash_chip_count(7,1,2,8000,NULL,sitting_key,NULL);
  ASSERT (result->>'ok')::boolean, 'desk seat receives a count without billing';
  UPDATE commander_table_seats SET away_status='meal_break',away_since=now() WHERE venue_id=7 AND table_number=1 AND seat_number=2;
  SELECT last_chip_count_at INTO count_at FROM commander_table_seats WHERE venue_id=7 AND table_number=1 AND seat_number=2;
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE occupancy_id=sitting_key AND current_chips=8000), 'away state retains identity and count';
  UPDATE commander_table_seats SET status='empty',player_name=NULL,member_id=NULL,seated_at=NULL WHERE venue_id=7 AND table_number=1 AND seat_number=2;
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=7 AND table_number=1 AND seat_number=2 AND current_chips IS NULL AND occupancy_id<>sitting_key), 'unseat clears count and rotates token';
  INSERT INTO commander_table_seats(venue_id,table_number,seat_number,status,player_name,seated_at,occupancy_id,current_chips,last_chip_count_at)
    VALUES(7,2,4,'occupied','Desk Player',now(),sitting_key,8000,count_at);
  result := commander_set_cash_chip_count(7,1,2,9000,NULL,sitting_key,8000);
  ASSERT result->>'code'='STALE_PLAYER', 'old desk editor cannot update a move';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE venue_id=7 AND table_number=2 AND seat_number=4 AND current_chips=8000), 'explicit move retains desk count';

  UPDATE commander_table_seats SET player_name='New Player',seated_at=now()+interval '1 second' WHERE venue_id=7 AND table_number=2 AND seat_number=4;
  SELECT occupancy_id INTO moved_key FROM commander_table_seats WHERE venue_id=7 AND table_number=2 AND seat_number=4;
  ASSERT moved_key<>sitting_key, 'replacement rotates identity even at occupied seat';
  ASSERT EXISTS(SELECT FROM commander_table_seats WHERE occupancy_id=moved_key AND current_chips IS NULL AND last_chip_count_at IS NULL), 'new occupant inherits no information';
  result := commander_set_cash_chip_count(7,2,4,10000,NULL,sitting_key,NULL);
  ASSERT result->>'code'='STALE_PLAYER', 'stale occupant reference is refused';
  result := commander_set_cash_chip_count(7,2,4,-1,NULL,moved_key,NULL);
  ASSERT result->>'code'='INVALID_CHIP_UPDATE', 'negative counts are rejected';

  ASSERT NOT has_function_privilege('anon','public.commander_set_cash_chip_count(integer,integer,integer,integer,uuid,uuid,integer)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','public.commander_set_cash_chip_count(integer,integer,integer,integer,uuid,uuid,integer)','EXECUTE');
  ASSERT has_function_privilege('service_role','public.commander_set_cash_chip_count(integer,integer,integer,integer,uuid,uuid,integer)','EXECUTE');
END;
$$;
