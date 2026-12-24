-- Two desk columns that are one game become one list; a main table takes the rest as feeders.
begin;
do $$
declare
  venue integer := 7871;
  signer uuid := gen_random_uuid();
  merge_key uuid := gen_random_uuid();
  t1 uuid := gen_random_uuid(); t2 uuid := gen_random_uuid(); t4 uuid := gen_random_uuid();
  g1 uuid := gen_random_uuid(); g2 uuid := gen_random_uuid(); g4 uuid := gen_random_uuid();
  twice uuid := gen_random_uuid();
  output jsonb;
begin
  insert into poker_venues(id,commander_enabled) values(venue,true);
  insert into commander_staff(id,venue_id,role,is_active,display_name) values(signer,venue,'manager',true,'Evening Lead');
  insert into commander_venue_settings(venue_id,desk_customization)
    values(venue,'{"gameTypes":["HORSE 5/10","PL 2/5/10","PLO 2/5"],"other_setting":true}');
  insert into commander_tables(id,venue_id,table_number,mode,game_type,stakes,current_game_id) values
    (t1,venue,1,'cash','nlh','2/5',g1),(t2,venue,2,'cash','mixed','$2/$5',g2),(t4,venue,4,'cash','plo','2/5',g4);
  insert into commander_games(id,venue_id,table_id,game_type,stakes,status,is_must_move,created_at) values
    (g1,venue,t1,'nlh','2/5','running',false,now()-interval '3 hours'),
    (g2,venue,t2,'mixed','$2/$5','running',false,now()-interval '2 hours'),
    (g4,venue,t4,'plo','2/5','running',false,now()-interval '1 hour');
  -- The interest list typed by hand beside the running table: three waiting, joined out of position order.
  insert into commander_waitlist(venue_id,game_type,stakes,status,position,player_name,player_id,created_at) values
    (venue,'pl','2/5/10','waiting',1,'Third In',null,now()-interval '10 minutes'),
    (venue,'pl','2/5/10','waiting',2,'First In',null,now()-interval '30 minutes'),
    (venue,'pl','2/5/10','waiting',3,'On Both',twice,now()-interval '20 minutes'),
    (venue,'plo','2/5','waiting',1,'On Both',twice,now()-interval '5 minutes'),
    (venue,'horse','5/10','waiting',1,'Someone Else',null,now());

  -- Merged from the running column: the running game keeps its name and its table.
  output := commander_waitlist_merge_games(venue,merge_key,signer,'PLO','2/5','PLO 2/5','PL','2/5/10','PL 2/5/10',null);
  assert output->>'game_type'='plo' and output->>'stakes'='2/5', 'a game in play must keep its own name: '||output::text;
  assert (output->>'moved_waiting')::int=3 and (output->>'duplicates_removed')::int=1, 'wrong merge counts: '||output::text;
  assert output->'game_types'='["HORSE 5/10","PLO 2/5"]'::jsonb, 'the merged name must leave the board once: '||output::text;
  assert (select game_type='plo' and stakes='2/5' and status='running' from commander_games where id=g4), 'the running game was changed';
  assert not exists(select from commander_waitlist where venue_id=venue and status in ('waiting','called') and game_type='pl'), 'a player was left on the merged list';
  assert (select array_agg(player_name order by position) from commander_waitlist
    where venue_id=venue and status='waiting' and game_type='plo' and stakes='2/5')=array['First In','On Both','Third In'],
    'the merged line must follow the time each player joined';
  assert (select count(*) from commander_waitlist where venue_id=venue and player_id=twice and status='waiting')=1
    and (select created_at < now()-interval '15 minutes' from commander_waitlist where venue_id=venue and player_id=twice and status='waiting'),
    'a player on both lists keeps the earlier place, once';
  assert (select count(*) from commander_waitlist where venue_id=venue and game_type='horse' and status='waiting')=1, 'another game lost a player';
  assert (select desk_customization->>'other_setting' from commander_venue_settings where venue_id=venue)='true', 'unrelated setting lost';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_games_merged' and staff_id=signer)=1, 'merge lost its signer';

  output := commander_waitlist_merge_games(venue,merge_key,signer,'PLO','2/5','PLO 2/5','PL','2/5/10','PL 2/5/10',null);
  assert (output->>'replayed')::boolean, 'missing replay';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_games_merged')=1, 'a replay merged twice';
  begin
    perform commander_waitlist_merge_games(venue,merge_key,signer,'PLO','2/5','PLO 2/5','HORSE','5/10','HORSE 5/10',null);
    assert false, 'different request intent accepted';
  exception when sqlstate 'P0409' then null; end;
  begin
    perform commander_waitlist_merge_games(venue,gen_random_uuid(),signer,'PLO','$2/$5','PLO 2/5','plo','2/5','PLO 2/5',null);
    assert false, 'a game was merged into itself';
  exception when sqlstate 'P0400' then null; end;
  begin
    perform commander_waitlist_merge_games(venue,gen_random_uuid(),signer,'PL','2/5/10','PL 2/5/10','PLO','2/5','PLO 2/5',null);
    assert false, 'a game that is gone was merged again';
  exception when sqlstate 'P0404' then null; end;
  begin
    perform commander_waitlist_merge_games(venue,gen_random_uuid(),gen_random_uuid(),'MIXED','2/5','MIXED 2/5','NLH','2/5','NLH 2/5',1);
    assert false, 'an unknown signer merged games';
  exception when sqlstate 'P0403' then null; end;

  -- Two running tables: the second takes the first one's name, and the chosen main table gets the other as its feeder.
  begin
    perform commander_waitlist_merge_games(venue,gen_random_uuid(),signer,'MIXED','2/5','MIXED 2/5','NLH','2/5','NLH 2/5',9);
    assert false, 'a table that is not running the game became the main game';
  exception when sqlstate 'P0409' then null; end;
  assert (select game_type='mixed' from commander_games where id=g2), 'a refused merge changed a game';
  output := commander_waitlist_merge_games(venue,gen_random_uuid(),signer,'MIXED','2/5','MIXED 2/5','NLH','2/5','NLH 2/5',1);
  assert (select game_type='nlh' and stakes='2/5' from commander_games where id=g2), 'the merged running game kept its old name';
  assert (select game_type='nlh' and stakes='2/5' from commander_tables where id=t2), 'the merged table kept its old name';
  assert (select is_must_move and parent_game_id=g1 from commander_games where id=g2), 'the second table is not a feeder of the main game';
  assert (select not coalesce(is_must_move,false) and parent_game_id is null from commander_games where id=g1), 'the main game was linked as a feeder';
  assert output->'feeder_tables'='[2]'::jsonb and (output->>'main_table')::int=1, 'wrong links reported: '||output::text;

  -- The main game can be changed, and cleared, from the same desk.
  output := commander_waitlist_assign_main_game(venue,gen_random_uuid(),signer,'NLH','2/5',2);
  assert (select is_must_move and parent_game_id=g2 from commander_games where id=g1)
    and (select not is_must_move and parent_game_id is null from commander_games where id=g2), 'the main game did not change';
  assert output->'feeder_tables'='[1]'::jsonb, 'wrong feeders after the change: '||output::text;
  output := commander_waitlist_assign_main_game(venue,gen_random_uuid(),signer,'NLH','2/5',null);
  assert not exists(select from commander_games where venue_id=venue and (is_must_move or parent_game_id is not null)), 'links survived clearing the main game';
  assert (select not coalesce(is_must_move,false) and parent_game_id is null from commander_games where id=g4), 'another game was linked';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_main_game_set')=2, 'a main game change lacks its record';
end $$;
rollback;
