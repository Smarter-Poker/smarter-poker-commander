-- A player keeps the time they first sat in a game across seat changes and table moves
-- (room setting feederOrder), and a feeder breaks into its main game longest seated first.
begin;
-- commander_seat_waitlist_atomic reads the call deadline the floor fixture does not carry.
alter table commander_waitlist add column if not exists call_expires_at timestamptz;
do $$
declare
  room integer := 7873;
  strict_room integer := 7874;
  desk_room integer := 7875;
  t0 timestamptz := now();
  t1 uuid := gen_random_uuid(); t2 uuid := gen_random_uuid(); t3 uuid := gen_random_uuid(); t4 uuid := gen_random_uuid(); t5 uuid := gen_random_uuid();
  g1 uuid := gen_random_uuid(); g2 uuid := gen_random_uuid(); g3 uuid := gen_random_uuid(); g4 uuid := gen_random_uuid(); g5 uuid := gen_random_uuid();
  s1 uuid := gen_random_uuid(); s2 uuid := gen_random_uuid(); h1 uuid := gen_random_uuid(); h2 uuid := gen_random_uuid();
  ben_token uuid := gen_random_uuid(); ivy_token uuid := gen_random_uuid();
  cal uuid; dee uuid; ivy uuid;
  k1 uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); k3 uuid := gen_random_uuid();
  kt1 uuid := gen_random_uuid(); kt2 uuid := gen_random_uuid(); kt3 uuid := gen_random_uuid();
  same_game uuid := gen_random_uuid(); other_game uuid := gen_random_uuid(); walk_in uuid := gen_random_uuid(); seated jsonb;
  plain jsonb; preview jsonb; output jsonb; break_key uuid := gen_random_uuid();
begin
  insert into poker_venues(id,commander_enabled) values(room,true),(strict_room,true);
  insert into commander_venue_settings(venue_id,desk_customization) values
    (room,'{"gameTypes":["NLH 1/3"]}'),(strict_room,'{"feederOrder":"reseat"}');
  insert into commander_tables(id,venue_id,table_number,status,mode,current_game_id,max_seats,game_type,stakes) values
    (t1,room,1,'in_use','cash',g1,9,'nlh','1/3'),(t2,room,2,'in_use','cash',g2,9,'nlh','1/3'),(t3,room,3,'in_use','cash',g3,9,'nlh','1/3'),
    (t4,room,4,'in_use','cash',g4,9,'plo','2/5'),(t5,room,5,'in_use','cash',g5,9,'nlh','1/3'),
    (s1,strict_room,1,'in_use','cash',h1,9,'nlh','1/3'),(s2,strict_room,2,'in_use','cash',h2,9,'nlh','1/3');
  -- T1 is the main game, T2 feeds T1, T3 feeds T2, T5 feeds T3. T4 is another game.
  insert into commander_games(id,venue_id,table_id,game_type,stakes,status,current_players,max_players,is_must_move,parent_game_id,created_at) values
    (g1,room,t1,'nlh','1/3','running',1,9,false,null,t0-interval '6 hours'),
    (g2,room,t2,'nlh','$1/$3','running',1,9,true,g1,t0-interval '5 hours'),
    (g3,room,t3,'nlh','1/3','running',3,9,true,g2,t0-interval '4 hours'),
    (g4,room,t4,'plo','2/5','running',0,9,false,null,t0-interval '4 hours'),
    (g5,room,t5,'nlh','1/3','running',0,9,true,g3,t0-interval '1 hour'),
    (h1,strict_room,s1,'nlh','1/3','running',0,9,false,null,t0-interval '6 hours'),
    (h2,strict_room,s2,'nlh','1/3','running',1,9,true,h1,t0-interval '5 hours');
  insert into commander_seats(game_id,seat_number,status,player_name,seated_at) values
    (g1,1,'occupied','Mia',t0-interval '5 hours'),(g2,1,'occupied','Ben',t0-interval '2 hours'),
    (g3,2,'occupied','Dee',t0-interval '1 hour'),(g3,7,'occupied','Eli',t0-interval '90 minutes'),
    (h2,1,'occupied','Ivy',t0-interval '2 hours');
  insert into commander_seats(game_id,seat_number,status,player_name,seated_at) values(g3,4,'occupied','Cal',t0-interval '3 hours') returning id into cal;
  insert into commander_table_seats(venue_id,table_number,seat_number,status,player_name,seated_at,occupancy_id) values
    (room,2,1,'occupied','Ben',t0-interval '2 hours',ben_token),(strict_room,2,1,'occupied','Ivy',t0-interval '2 hours',ivy_token);

  -- (a) A seat change at the same table keeps the time (tablet seat move).
  perform commander_tablet_move_untimed_seat(room,gen_random_uuid(),jsonb_build_object('source_table_number',2,'source_seat_number',1,
    'target_table_number',2,'target_seat_number',5,'source_occupancy_id',ben_token));
  assert (select seated_at=t0-interval '2 hours' from commander_seats where game_id=g2 and seat_number=5 and player_name='Ben'),
    'a seat change at the same table restarted the game seat time';
  assert (select seated_at=t0-interval '2 hours' and occupancy_id=ben_token from commander_table_seats where venue_id=room and table_number=2 and seat_number=5),
    'a seat change at the same table restarted the table seat time';

  -- (c) A must-move transfer up from a lower feeder keeps the time, so the player is ahead of one who sat down later.
  perform commander_floor_move(room,gen_random_uuid(),jsonb_build_object('source',g3,'target',g2,'seat_id',cal,'target_seat_number',2));
  assert (select seated_at=t0-interval '3 hours' from commander_seats where game_id=g2 and seat_number=2 and player_name='Cal'),
    'a move between feeder tables restarted the time';
  assert (select seated_at=t0-interval '3 hours' from commander_table_seats where venue_id=room and table_number=2 and seat_number=2),
    'the table seat of a moved feeder player does not carry the kept time';
  assert (select array_agg(player_name order by seated_at) from commander_seats where game_id=g2 and status='occupied')=array['Cal','Ben'],
    'the feeder list must put the player who sat first ahead';

  -- A table change inside the game keeps it; so does a tablet move to another table of the game.
  select id into cal from commander_seats where game_id=g2 and seat_number=2;
  perform commander_floor_table_change_seat(room,gen_random_uuid(),jsonb_build_object('source_game_id',g2,'target_game_id',g3,'seat_id',cal,'target_seat_number',4));
  assert (select seated_at=t0-interval '3 hours' from commander_seats where game_id=g3 and seat_number=4 and player_name='Cal'),
    'a table change inside the game restarted the time';
  perform commander_tablet_move_untimed_seat(room,gen_random_uuid(),jsonb_build_object('source_table_number',2,'source_seat_number',5,
    'target_table_number',3,'target_seat_number',9,'source_occupancy_id',ben_token));
  assert (select seated_at=t0-interval '2 hours' from commander_seats where game_id=g3 and seat_number=9 and player_name='Ben')
    and (select seated_at=t0-interval '2 hours' from commander_table_seats where venue_id=room and table_number=3 and seat_number=9),
    'a tablet move to another table of the game restarted the time';

  -- A move to a different game always starts a new time.
  select id into dee from commander_seats where game_id=g3 and seat_number=2;
  perform commander_floor_table_change_seat(room,gen_random_uuid(),jsonb_build_object('source_game_id',g3,'target_game_id',g4,'seat_id',dee,'target_seat_number',1));
  assert (select seated_at>=t0 from commander_seats where game_id=g4 and seat_number=1 and player_name='Dee'), 'a move to another game kept the old time';
  select id into dee from commander_seats where game_id=g4 and seat_number=1;
  perform commander_floor_table_change_seat(room,gen_random_uuid(),jsonb_build_object('source_game_id',g4,'target_game_id',g3,'seat_id',dee,'target_seat_number',2));
  assert (select seated_at>=t0 from commander_seats where game_id=g3 and seat_number=2 and player_name='Dee'), 'a player back from another game kept a time';

  -- The rule itself.
  assert commander_seat_time_after_move(room,g3,g2,t0-interval '1 hour',t0)=t0-interval '1 hour', 'same game, original order';
  assert commander_seat_time_after_move(room,g3,g4,t0-interval '1 hour',t0)=t0, 'another game';
  assert commander_seat_time_after_move(room,g3,null,t0-interval '1 hour',t0)=t0, 'no game at the new seat';
  assert commander_seat_time_after_move(room,g3,g2,null,t0)=t0 and commander_seat_time_after_move(room,g3,g2,t0+interval '1 hour',t0)=t0, 'no usable time';
  assert commander_seat_time_after_move(strict_room,h2,h1,t0-interval '1 hour',t0)=t0, 'reseat room, table change';
  assert commander_seat_time_after_move(strict_room,h2,h2,t0-interval '1 hour',t0)=t0-interval '1 hour', 'reseat room, same table';
  assert commander_seat_time_after_move(room,h2,g2,t0-interval '1 hour',t0)=t0, 'a game of another room';

  -- A room that chose reseat: a seat change keeps the time, a table change restarts it.
  perform commander_tablet_move_untimed_seat(strict_room,gen_random_uuid(),jsonb_build_object('source_table_number',2,'source_seat_number',1,
    'target_table_number',2,'target_seat_number',3,'source_occupancy_id',ivy_token));
  assert (select seated_at=t0-interval '2 hours' from commander_seats where game_id=h2 and seat_number=3 and player_name='Ivy'),
    'reseat room: a seat change at the same table restarted the time';
  select id into ivy from commander_seats where game_id=h2 and seat_number=3;
  perform commander_floor_move(strict_room,gen_random_uuid(),jsonb_build_object('source',h2,'target',h1,'seat_id',ivy,'target_seat_number',1));
  assert (select seated_at>=t0 from commander_seats where game_id=h1 and seat_number=1 and player_name='Ivy')
    and (select seated_at>=t0 from commander_table_seats where venue_id=strict_room and table_number=1 and seat_number=1),
    'reseat room: a table change kept the old time';

  -- A seated player seated from a waitlist entry (the desk moves them): same game keeps the time, another game restarts it.
  insert into poker_venues(id,commander_enabled) values(desk_room,true);
  insert into commander_tables(id,venue_id,table_number,status,mode,current_game_id,max_seats,game_type,stakes) values
    (kt1,desk_room,1,'in_use','cash',k1,9,'nlh','1/3'),(kt2,desk_room,2,'in_use','cash',k2,9,'nlh','1/3'),(kt3,desk_room,3,'in_use','cash',k3,9,'plo','2/5');
  insert into commander_games(id,venue_id,table_id,game_type,stakes,status,current_players,max_players) values
    (k1,desk_room,kt1,'nlh','1/3','running',0,9),(k2,desk_room,kt2,'nlh','1/3','running',1,9),(k3,desk_room,kt3,'plo','2/5','running',0,9);
  insert into commander_seats(game_id,seat_number,status,player_name,seated_at) values(k2,1,'occupied','Kit',t0-interval '2 hours');
  insert into commander_table_seats(venue_id,table_number,seat_number,status,player_name,seated_at) values(desk_room,2,1,'occupied','Kit',t0-interval '2 hours');
  insert into commander_waitlist(id,venue_id,game_type,stakes,status,position,player_name) values
    (same_game,desk_room,'nlh','1/3','waiting',1,'Kit'),(other_game,desk_room,'plo','2/5','waiting',1,'Kit'),(walk_in,desk_room,'nlh','1/3','waiting',2,'Lou');
  seated := commander_seat_waitlist_atomic(desk_room,same_game,k1,kt1,4,null,2,1,'waiting',null);
  assert (select seated_at=t0-interval '2 hours' from commander_seats where game_id=k1 and seat_number=4 and player_name='Kit')
    and (select seated_at=t0-interval '2 hours' from commander_table_seats where venue_id=desk_room and table_number=1 and seat_number=4),
    'a seated player moved from the waitlist inside the game restarted the time';
  assert (seated->>'seated_at')::timestamptz>=t0 and (select seated_at>=t0 and status='seated' from commander_waitlist where id=same_game)
    and (select status='empty' from commander_seats where game_id=k2 and seat_number=1), 'the waitlist entry must still record when it was seated';
  seated := commander_seat_waitlist_atomic(desk_room,other_game,k3,kt3,2,null,1,4,'waiting',null);
  assert (select seated_at>=t0 from commander_seats where game_id=k3 and seat_number=2 and player_name='Kit'), 'a seated player moved to another game kept the old time';
  seated := commander_seat_waitlist_atomic(desk_room,walk_in,k1,kt1,5,null,null,null,'waiting',null);
  assert (select seated_at>=t0 from commander_seats where game_id=k1 and seat_number=5 and player_name='Lou'), 'a player who just sat down did not start now';

  -- BREAK A FEEDER. T3 holds Cal (3h), Ben (2h), Eli (90m) and Dee (just back); T2 and T1 have one open seat each.
  update commander_games set max_players=1, current_players=0 where id=g2;
  update commander_games set max_players=2 where id=g1;
  update commander_games set current_players=4 where id=g3;
  -- Without the order, the break is what it was: by seat number, into the table with the most open seats (the lower feeder T5).
  plain := commander_floor_break(room,null,jsonb_build_object('game_id',g3,'dry_run',true));
  assert (select array_agg(value->>'player_name' order by ord) from jsonb_array_elements(plain->'moves') with ordinality m(value,ord))=array['Dee','Cal','Eli','Ben']
    and (select bool_and((value->>'to_table')::int=5) from jsonb_array_elements(plain->'moves')) and not plain ? 'order',
    'the plain break changed: '||plain::text;
  begin
    perform commander_floor_break(room,null,jsonb_build_object('game_id',g1,'dry_run',true,'order','feeder'));
    assert false, 'a main game was broken as a feeder';
  exception when sqlstate 'P0409' then null; end;

  preview := commander_floor_break(room,null,jsonb_build_object('game_id',g3,'dry_run',true,'order','feeder'));
  assert preview->>'order'='feeder' and preview->>'target_game_id'=g2::text and preview->>'preview'<>plain->>'preview', 'wrong feeder preview: '||preview::text;
  assert (select array_agg(format('%s:T%s:S%s',value->>'player_name',value->>'to_table',value->>'to_seat') order by ord)
    from jsonb_array_elements(preview->'moves') with ordinality m(value,ord))=array['Cal:T2:S1','Ben:T1:S2'],
    'the longest seated must take the table the feeder feeds, then the next table up: '||preview::text;
  assert (select array_agg(value->>'player_name' order by ord) from jsonb_array_elements(preview->'waitlist') with ordinality w(value,ord))=array['Eli','Dee'],
    'the players without a seat must be the ones who sat down last, in order: '||preview::text;
  assert (preview->'moves'->0->>'seated_at')::timestamptz=t0-interval '3 hours', 'the preview must show the time each player is ranked by';
  begin
    perform commander_floor_break(room,break_key,jsonb_build_object('game_id',g3,'expected',plain->'preview','order','feeder'));
    assert false, 'a plain preview confirmed a feeder break';
  exception when sqlstate 'P0409' then null; end;

  output := commander_floor_break(room,break_key,jsonb_build_object('game_id',g3,'expected',preview->'preview','order','feeder'));
  assert (output->>'closed')::boolean and (output->>'moved')::int=2 and (output->>'listed')::int=2, 'wrong break result: '||output::text;
  assert (select seated_at=t0-interval '3 hours' from commander_seats where game_id=g2 and seat_number=1 and player_name='Cal' and status='occupied')
    and (select seated_at=t0-interval '2 hours' from commander_seats where game_id=g1 and seat_number=2 and player_name='Ben' and status='occupied'),
    'a broken feeder player lost their seat or their time';
  assert (select array_agg(player_name order by position) from commander_waitlist where venue_id=room and status='waiting' and notes like '[Table Break]%')=array['Eli','Dee'],
    'the players without a seat must head the list in the order they sat';
  assert (select status='closed' from commander_games where id=g3) and not exists(select from commander_seats where game_id=g3 and status<>'empty'), 'the feeder is still open';
  assert (select is_must_move and parent_game_id=g2 from commander_games where id=g5), 'the table that fed the broken feeder must feed the table it fed';
  assert (select is_must_move and parent_game_id=g1 from commander_games where id=g2), 'another link changed';
  assert commander_floor_break(room,break_key,jsonb_build_object('game_id',g3,'expected',preview->'preview','order','feeder'))=output, 'missing replay';
end $$;
rollback;
