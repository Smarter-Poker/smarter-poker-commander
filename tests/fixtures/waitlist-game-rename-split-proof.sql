-- A game is renamed everywhere at once; one table of a game becomes its own game.
begin;
do $$
declare
  venue integer := 7872;
  signer uuid := gen_random_uuid();
  rename_key uuid := gen_random_uuid();
  split_key uuid := gen_random_uuid();
  t1 uuid := gen_random_uuid(); t2 uuid := gen_random_uuid(); t3 uuid := gen_random_uuid(); t4 uuid := gen_random_uuid(); t9 uuid := gen_random_uuid();
  g1 uuid := gen_random_uuid(); g2 uuid := gen_random_uuid(); g3 uuid := gen_random_uuid(); g4 uuid := gen_random_uuid();
  event uuid := gen_random_uuid(); g9 uuid := gen_random_uuid();
  output jsonb;
begin
  insert into poker_venues(id,commander_enabled) values(venue,true);
  insert into commander_staff(id,venue_id,role,is_active,display_name) values(signer,venue,'manager',true,'Evening Lead');
  insert into commander_game_types(venue_id,short_code,is_active) values(venue,'PLO2510',true),(venue,'DEALERS CHOICE',true),(venue,'RETIRED',false);
  insert into commander_venue_settings(venue_id,desk_customization)
    values(venue,'{"gameTypes":["NLH 1/3","PLO 2/5","HORSE 5/10","PLO $2/$5"],"other_setting":true}');
  insert into commander_tables(id,venue_id,table_number,mode,status,game_type,stakes,current_game_id,tournament_id) values
    (t1,venue,1,'cash','in_use','nlh','1/3',g1,null),(t2,venue,2,'cash','in_use','nlh','1/3',g2,null),
    (t3,venue,3,'cash','in_use','nlh','1/3',g3,null),(t4,venue,4,'cash','in_use','plo','2/5',g4,null),
    (t9,venue,9,'tournament','in_use','plo','2/5',g9,event);
  insert into commander_games(id,venue_id,table_id,game_type,stakes,status,is_must_move,parent_game_id,created_at) values
    (g1,venue,t1,'nlh','1/3','running',false,null,now()-interval '4 hours'),
    (g2,venue,t2,'nlh','1/3','running',true,g1,now()-interval '3 hours'),
    (g3,venue,t3,'nlh','1/3','running',true,g2,now()-interval '2 hours'),
    (g4,venue,t4,'plo','2/5','running',false,null,now()-interval '1 hour'),
    (g9,venue,t9,'plo','2/5','running',false,null,now());
  insert into commander_waitlist(venue_id,game_type,stakes,status,position,player_name,game_id,called_table_number,created_at) values
    (venue,'plo','2/5','waiting',1,'Waits For PLO',g4,null,now()-interval '20 minutes'),
    (venue,'PLO','$2/$5','called',2,'Called For PLO',g4,4,now()-interval '10 minutes'),
    (venue,'plo','2/5','waiting',1,'Tournament Alternate',g9,null,now()),
    (venue,'nlh','1/3','waiting',1,'Waits For NLH',g2,null,now()-interval '30 minutes'),
    (venue,'nlh','1/3','waiting',2,'Waits For Any NLH',null,null,now()-interval '5 minutes'),
    (venue,'horse','5/10','waiting',1,'Waits For Horse',null,null,now());
  insert into commander_waitlist_closed_games(venue_id,game_key) values(venue,array['PLO2510','2/5']);

  -- RENAME. A name that is already a list or a table is refused before anything changes.
  begin
    perform commander_waitlist_rename_game(venue,gen_random_uuid(),signer,'PLO','2/5','HORSE','5/10','HORSE 5/10');
    assert false, 'a game took the name of a list that is on the board';
  exception when sqlstate 'P0409' then null; end;
  begin
    perform commander_waitlist_rename_game(venue,gen_random_uuid(),signer,'PLO','2/5','nlh','$1/$3','NLH 1/3');
    assert false, 'a game took the name of a game in play';
  exception when sqlstate 'P0409' then null; end;
  -- A type the room cannot deal is refused by the catalog, and nothing is renamed.
  begin
    perform commander_waitlist_rename_game(venue,gen_random_uuid(),signer,'PLO','2/5','PLO 2 5 10','2/5','PLO 2 5 10::2/5');
    assert false, 'a game in play took a name outside the room catalog';
  exception when sqlstate '23514' then null; end;
  begin
    perform commander_waitlist_rename_game(venue,gen_random_uuid(),signer,'PLO','2/5','RETIRED','2/5','RETIRED 2/5');
    assert false, 'a game in play took a retired catalog code';
  exception when sqlstate '23514' then null; end;
  begin
    perform commander_waitlist_rename_game(venue,gen_random_uuid(),signer,'PLO','2/5',' ','2/5','');
    assert false, 'a game was renamed to nothing';
  exception when sqlstate 'P0400' then null; end;
  begin
    perform commander_waitlist_rename_game(venue,gen_random_uuid(),gen_random_uuid(),'PLO','2/5','PLO2510','2/5','PLO2510 2/5');
    assert false, 'an unknown signer renamed a game';
  exception when sqlstate 'P0403' then null; end;
  assert (select game_type='plo' and stakes='2/5' from commander_games where id=g4)
    and (select count(*) from commander_waitlist where venue_id=venue and status in ('waiting','called') and game_id=g4 and lower(game_type)='plo')=2
    and (select desk_customization->'gameTypes' from commander_venue_settings where venue_id=venue)='["NLH 1/3","PLO 2/5","HORSE 5/10","PLO $2/$5"]'::jsonb,
    'a refused rename changed the room';

  -- The game in play, its table, everyone waiting or called and the board change together.
  output := commander_waitlist_rename_game(venue,rename_key,signer,'PLO','2/5','PLO2510','2/5','PLO2510 2/5');
  assert output->>'game_type'='plo2510' and output->>'stakes'='2/5' and output->>'label'='PLO2510 2/5', 'wrong name reported: '||output::text;
  assert (output->>'renamed_waiting')::int=2 and (output->>'renamed_tables')::int=1, 'wrong rename counts: '||output::text;
  assert output->'game_types'='["NLH 1/3","PLO2510 2/5","HORSE 5/10"]'::jsonb, 'the board must carry the new name once: '||output::text;
  assert (select game_type='plo2510' and stakes='2/5' and status='running' from commander_games where id=g4), 'the game in play kept its old name';
  assert (select game_type='plo2510' and stakes='2/5' and current_game_id=g4 from commander_tables where id=t4), 'the table kept its old name';
  assert (select count(*) from commander_waitlist where venue_id=venue and status in ('waiting','called') and game_id=g4
    and game_type='plo2510' and stakes='2/5')=2, 'a waiting or called player was left on the old name';
  assert not exists(select from commander_waitlist where venue_id=venue and status in ('waiting','called') and game_id=g4 and lower(game_type)='plo'),
    'the old name still has a list';
  assert (select game_type='plo' from commander_games where id=g9) and (select game_type='plo' from commander_tables where id=t9)
    and (select game_type='plo' from commander_waitlist where venue_id=venue and game_id=g9), 'a tournament was renamed';
  assert not exists(select from commander_waitlist_closed_games where venue_id=venue and game_key=array['PLO2510','2/5']), 'the renamed game is still marked closed';
  assert (select desk_customization->>'other_setting' from commander_venue_settings where venue_id=venue)='true', 'unrelated setting lost';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_game_renamed' and staff_id=signer)=1, 'rename lost its signer';

  output := commander_waitlist_rename_game(venue,rename_key,signer,'PLO','2/5','PLO2510','2/5','PLO2510 2/5');
  assert (output->>'replayed')::boolean, 'missing replay';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_game_renamed')=1, 'a replay renamed twice';
  begin
    perform commander_waitlist_rename_game(venue,rename_key,signer,'PLO','2/5','PLO5','2/5','PLO5 2/5');
    assert false, 'different request intent accepted';
  exception when sqlstate 'P0409' then null; end;
  begin
    perform commander_waitlist_rename_game(venue,gen_random_uuid(),signer,'PLO','2/5','PLO5','2/5','PLO5 2/5');
    assert false, 'a game that is gone was renamed again';
  exception when sqlstate 'P0404' then null; end;

  -- An interest list has no table, so any name can be typed; a room code of two words stays as the room wrote it.
  output := commander_waitlist_rename_game(venue,gen_random_uuid(),signer,'HORSE','5/10','Dealers  Choice','10/20','DEALERS CHOICE 10/20');
  assert output->>'game_type'='dealers choice' and (output->>'renamed_waiting')::int=1 and (output->>'renamed_tables')::int=0, 'wrong interest rename: '||output::text;
  assert output->'game_types'='["NLH 1/3","PLO2510 2/5","DEALERS CHOICE 10/20"]'::jsonb, 'wrong board after the interest rename: '||output::text;
  assert commander_waitlist_game_spelling(venue,'Dealers  Choice')='dealers choice' and commander_waitlist_game_spelling(venue,'Big O')='big_o',
    'a game in play must be stored the way the room can deal it';
  -- The same game spelled another way is a respelling, not a second game.
  output := commander_waitlist_rename_game(venue,gen_random_uuid(),signer,'PLO2510','2/5','plo2510','$2/$5','PLO2510 $2/$5');
  assert (select stakes='$2/$5' from commander_games where id=g4) and output->'game_types'->>1='PLO2510 $2/$5', 'a respelling was not applied: '||output::text;

  -- SPLIT. Three tables of one game: T1 main, T2 feeds T1, T3 feeds T2.
  begin
    perform commander_waitlist_split_table(venue,gen_random_uuid(),signer,4,'PLO5','2/5','PLO5 2/5');
    assert false, 'the only table of a game was split out';
  exception when sqlstate 'P0409' then null; end;
  begin
    perform commander_waitlist_split_table(venue,gen_random_uuid(),signer,2,'PLO2510','2/5','PLO2510 2/5');
    assert false, 'a table was split into a game that is already on the board';
  exception when sqlstate 'P0409' then null; end;
  begin
    perform commander_waitlist_split_table(venue,gen_random_uuid(),signer,2,'NLH','$1/$3','NLH 1/3');
    assert false, 'a table was split into its own game';
  exception when sqlstate 'P0400' then null; end;
  begin
    perform commander_waitlist_split_table(venue,gen_random_uuid(),signer,2,'NOT A GAME','1/3','NOT A GAME 1/3');
    assert false, 'a table was split into a game outside the room catalog';
  exception when sqlstate '23514' then null; end;
  begin
    perform commander_waitlist_split_table(venue,gen_random_uuid(),signer,77,'NLH','2/5','NLH 2/5');
    assert false, 'a table that does not exist was split';
  exception when sqlstate 'P0404' then null; end;
  begin
    perform commander_waitlist_split_table(venue,gen_random_uuid(),signer,9,'NLH','2/5','NLH 2/5');
    assert false, 'a tournament table was split';
  exception when sqlstate 'P0409' then null; end;
  update commander_waitlist set status='called', called_table_number=2 where venue_id=venue and player_name='Waits For NLH';
  begin
    perform commander_waitlist_split_table(venue,gen_random_uuid(),signer,2,'NLH','2/5','NLH 2/5');
    assert false, 'a table with a called player was split';
  exception when sqlstate 'P0409' then null; end;
  update commander_waitlist set status='waiting', called_table_number=null where venue_id=venue and player_name='Waits For NLH';
  assert (select is_must_move and parent_game_id=g1 and game_type='nlh' from commander_games where id=g2)
    and (select is_must_move and parent_game_id=g2 from commander_games where id=g3), 'a refused split changed the links';

  output := commander_waitlist_split_table(venue,split_key,signer,2,'NLH','2/5','NLH 2/5');
  assert output->>'game_type'='nlh' and output->>'stakes'='2/5' and (output->>'table_number')::int=2 and output->>'game_id'=g2::text, 'wrong split reported: '||output::text;
  assert (select game_type='nlh' and stakes='2/5' and status='running' and not is_must_move and parent_game_id is null from commander_games where id=g2),
    'the split table is not its own game';
  assert (select game_type='nlh' and stakes='2/5' and current_game_id=g2 from commander_tables where id=t2), 'the split table kept its old name';
  assert (select is_must_move and parent_game_id=g1 from commander_games where id=g3), 'the table that fed the split table must feed the table it fed';
  assert (select stakes='1/3' and not coalesce(is_must_move,false) and parent_game_id is null from commander_games where id=g1), 'the main game changed';
  assert output->'remaining_tables'='[1,3]'::jsonb and output->'relinked_tables'='[3]'::jsonb and (output->>'main_table')::int=1
    and output->'feeder_tables'='[3]'::jsonb, 'wrong links reported: '||output::text;
  assert (select count(*) from commander_waitlist where venue_id=venue and status='waiting' and game_type='nlh' and stakes='1/3')=2
    and (output->>'waiting_kept')::int=2, 'everyone waiting must stay with the original game: '||output::text;
  assert (select game_id=g1 from commander_waitlist where venue_id=venue and player_name='Waits For NLH'), 'a waiting player still points at the split table';
  assert not exists(select from commander_waitlist where venue_id=venue and status in ('waiting','called') and stakes='2/5' and game_type='nlh'), 'a waiting player followed the split table';
  assert output->'game_types'='["NLH 1/3","PLO2510 $2/$5","DEALERS CHOICE 10/20","NLH 2/5"]'::jsonb, 'the new game must join the board: '||output::text;
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_table_split' and staff_id=signer)=1, 'split lost its signer';

  output := commander_waitlist_split_table(venue,split_key,signer,2,'NLH','2/5','NLH 2/5');
  assert (output->>'replayed')::boolean, 'missing split replay';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_table_split')=1, 'a replay split twice';
  begin
    perform commander_waitlist_split_table(venue,split_key,signer,3,'NLH','2/5','NLH 2/5');
    assert false, 'different split intent accepted';
  exception when sqlstate 'P0409' then null; end;

  -- A retry still gets its answer after the split game has ended.
  update commander_games set status='closed', closed_at=now() where id=g2;
  output := commander_waitlist_split_table(venue,split_key,signer,2,'NLH','2/5','NLH 2/5');
  assert (output->>'replayed')::boolean and output->>'game_id'=g2::text, 'a late retry lost its answer';
  begin
    perform commander_waitlist_split_table(venue,gen_random_uuid(),signer,2,'NLH','2/5','NLH 2/5');
    assert false, 'a table with no game was split';
  exception when sqlstate 'P0409' then null; end;

  -- Splitting the main table out leaves its feeders unlinked, as removing a link does.
  output := commander_waitlist_split_table(venue,gen_random_uuid(),signer,1,'NLH','5/10','NLH 5/10');
  assert (select not is_must_move and parent_game_id is null and stakes='1/3' from commander_games where id=g3), 'a feeder kept a link to a main game that left';
  assert output->'main_table'='null'::jsonb and output->'feeder_tables'='[]'::jsonb and output->'remaining_tables'='[3]'::jsonb, 'wrong links after the main table left: '||output::text;
  begin
    perform commander_waitlist_split_table(venue,gen_random_uuid(),gen_random_uuid(),1,'NLH','10/20','NLH 10/20');
    assert false, 'an unknown signer split a table';
  exception when sqlstate 'P0403' then null; end;
end $$;
rollback;
