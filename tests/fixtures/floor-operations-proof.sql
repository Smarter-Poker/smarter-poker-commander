-- Run after floor-operations-schema and the floor operations migration on an empty disposable PostgreSQL database.
do $$
declare
  table1 uuid := gen_random_uuid(); table2 uuid := gen_random_uuid(); table3 uuid := gen_random_uuid();
  dealer1 uuid := gen_random_uuid(); dealer2 uuid := gen_random_uuid(); dealer3 uuid := gen_random_uuid();
  game1 uuid; game2 uuid; r1 uuid; r2 uuid; req uuid; intent jsonb; first_result jsonb;
begin
  insert into commander_tables(id,venue_id,table_number) values(table1,7,1),(table2,7,2),(table3,7,3);
  insert into commander_dealers(id,venue_id,name,is_active,current_status) values
    (dealer1,7,'First',true,'dealing'),(dealer2,7,'Last',true,'dealing'),(dealer3,7,'Next',true,'available');
  insert into commander_game_types values(7,'NLH12',true);
  begin
    perform commander_floor_open(8,gen_random_uuid(),'{"max_players":2,"game_type":"nlh12","stakes":"1/2"}');
    raise exception 'other room catalog code accepted';
  exception when check_violation then null; end;
  req := gen_random_uuid();
  intent := jsonb_build_object('table_id',table1,'max_players',10,'game_type','nlh12','stakes','1/2');
  first_result := commander_floor_open(7,req,intent);
  assert first_result=commander_floor_open(7,req,intent), 'open replay changed result';
  game1 := (first_result->'game'->>'id')::uuid;
  assert (select count(*) from commander_seats where game_id=game1)=9;
  begin perform commander_floor_open(7,gen_random_uuid(),intent); raise exception 'second game at same table'; exception when sqlstate 'P0409' then null; end;
  insert into commander_games(venue_id,table_id,game_type,stakes,status) values(7,table2,'nlh','1/2','breaking');
  begin perform commander_floor_open(7,gen_random_uuid(),intent || jsonb_build_object('table_id',table2)); raise exception 'breaking table reopened'; exception when sqlstate 'P0409' then null; end;
  update commander_games set status='closed',closed_at=now() where venue_id=7 and table_id=table2;
  game2 := (commander_floor_open(7,gen_random_uuid(),intent || jsonb_build_object('table_id',table2,'parent_game_id',game1))->'game'->>'id')::uuid;
  update commander_seats set status='occupied',player_name='Ada',buyin_amount=240,seated_at=now() where game_id=game2 and seat_number=2;
  insert into commander_table_seats(venue_id,table_number,seat_number,player_name,status) values(7,2,2,'Ada','occupied'),(7,1,1,'Held','reserved');
  insert into commander_table_sessions(venue_id,table_number,seat_number,status,player_name) values(7,2,2,'paused','Ada');
  req := gen_random_uuid();
  intent := jsonb_build_object('source',game2,'target',game1,'target_seat_number',1,'seat_id',
    (select id from commander_seats where game_id=game2 and seat_number=2));
  begin perform commander_floor_move(7,req,intent); raise exception 'occupied target was overwritten'; exception when sqlstate 'P0409' then null; end;
  assert (select status from commander_seats where game_id=game1 and seat_number=1)='empty','partial target write';
  assert (select status from commander_seats where game_id=game2 and seat_number=2)='occupied','partial source write';
  intent := intent || '{"target_seat_number":3}';
  update commander_table_sessions set player_name='Wrong timer' where table_number=2;
  begin perform commander_floor_move(7,req,intent); raise exception 'other player session moved'; exception when sqlstate 'P0409' then null; end;
  update commander_table_sessions set player_name='Ada' where table_number=2;
  update commander_table_seats set status='reserved' where table_number=2;
  begin perform commander_floor_move(7,req,intent); raise exception 'reserved source moved'; exception when sqlstate 'P0409' then null; end;
  update commander_table_seats set status='occupied',member_id=dealer1 where table_number=2;
  update commander_table_sessions set member_id=dealer2 where table_number=2;
  begin perform commander_floor_move(7,req,intent); raise exception 'other member timer moved'; exception when sqlstate 'P0409' then null; end;
  update commander_table_sessions set member_id=dealer1 where table_number=2;
  update commander_games set max_players=2 where id=game1;
  begin perform commander_floor_move(7,req,intent); raise exception 'game size limit ignored'; exception when sqlstate 'P0409' then null; end;
  update commander_games set max_players=9 where id=game1;
  insert into commander_table_seats(venue_id,table_number,seat_number,status) values(7,2,7,'occupied');
  first_result := commander_floor_move(7,req,intent);
  assert first_result=commander_floor_move(7,req,intent),'transfer replay changed result';
  assert (select buyin_amount from commander_seats where game_id=game1 and seat_number=3)=240;
  assert exists(select from commander_table_sessions where table_number=1 and seat_number=3 and status='paused');
  assert exists(select from commander_table_seats where table_number=1 and seat_number=3 and player_name='Ada');
  assert (select current_players from commander_games where id=game1)=1;
  assert (select current_players from commander_games where id=game2)=1;
  insert into commander_dealer_rotations(venue_id,dealer_id,dealer_name,table_id,table_number) values(7,dealer1,'First',table1,1) returning id into r1;
  insert into commander_dealer_rotations(venue_id,dealer_id,dealer_name,table_id,table_number) values(7,dealer2,'Last',table2,2) returning id into r2;
  req := gen_random_uuid();
  intent := jsonb_build_object('slots',jsonb_build_array(jsonb_build_object('table_id',table1,'dealer_id',dealer1,'rotation_id',r1),
    jsonb_build_object('table_id',table2,'dealer_id',dealer2,'rotation_id',r2)),'all_tables',true,'incoming_id',dealer3);
  first_result := commander_floor_push(7,req,intent);
  assert first_result=commander_floor_push(7,req,intent),'push replay doubled down';
  assert exists(select from commander_dealer_rotations where dealer_id=dealer1 and table_id=table2 and ended_at is null);
  assert exists(select from commander_dealer_rotations where dealer_id=dealer3 and table_id=table1 and ended_at is null);
  assert exists(select from commander_dealers where id=dealer2 and current_status='on_break');
  begin perform commander_floor_push(7,gen_random_uuid(),intent); raise exception 'stale rotation advanced'; exception when sqlstate 'P0409' then null; end;
  intent := jsonb_build_object('mode','inactive','tables',jsonb_build_array(jsonb_build_object('id',table1),jsonb_build_object('id',table2)));
  begin perform commander_floor_allocate(7,gen_random_uuid(),intent); raise exception 'busy table released'; exception when sqlstate 'P0409' then null; end;
  assert (select current_game_id from commander_tables where id=table2)=game2,'partial bulk release';
  req := gen_random_uuid();
  intent := jsonb_build_object('mode','inactive','tables',jsonb_build_array(jsonb_build_object('id',table3)));
  first_result := commander_floor_allocate(7,req,intent);
  assert first_result=commander_floor_allocate(7,req,intent),'allocation replay returned different update';
  insert into commander_waitlist(venue_id,game_type,stakes,status,player_name) values(7,'NLH12','$1/$2','waiting','Chosen'),
      (7,'NLH12','1/2','waiting','Unselected'),(8,'NLH12','1/2','waiting','Other room');
  req := gen_random_uuid();
  intent := jsonb_build_object('table_id',table3,'game_type','nlh12','max_players',9,'stakes','1/2','launch_interest',true,
    'waitlist_ids',jsonb_build_array((select id from commander_waitlist where player_name='Chosen')));
  first_result := commander_floor_open(7,req,intent);
  assert (first_result->>'called_count')::int=1,'launch called wrong number of entries';
  assert (commander_floor_open(7,req,intent)->>'replayed')::boolean,'lost launch reply unmarked';
  assert exists(select from commander_waitlist where player_name='Chosen' and status='called' and call_count=1);
  assert not exists(select from commander_waitlist where player_name <> 'Chosen' and status='called');
  assert not has_function_privilege('authenticated','commander_floor_push(int,uuid,jsonb)','execute');
  assert not has_table_privilege('authenticated','commander_floor_operation_receipts','select');
end $$;
