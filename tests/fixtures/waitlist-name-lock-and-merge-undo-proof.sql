-- A list cannot be split from its running game again, and a merge can be put back for ten minutes.
begin;
do $$
declare
  venue integer := 7872;
  signer uuid := gen_random_uuid();
  t3 uuid := gen_random_uuid(); t4 uuid := gen_random_uuid(); t5 uuid := gen_random_uuid(); t6 uuid := gen_random_uuid();
  g3 uuid := gen_random_uuid(); g4 uuid := gen_random_uuid(); g5 uuid := gen_random_uuid(); g6 uuid := gen_random_uuid();
  on_plo uuid := gen_random_uuid(); unlinked uuid := gen_random_uuid(); legacy uuid := gen_random_uuid();
  interest uuid := gen_random_uuid(); gone uuid := gen_random_uuid(); fresh uuid;
  twice uuid := gen_random_uuid(); dup_keep uuid := gen_random_uuid(); dup_drop uuid := gen_random_uuid();
  merge_key uuid := gen_random_uuid(); undo_key uuid := gen_random_uuid(); other_merge uuid;
  before_rows jsonb; before_games jsonb; before_tables jsonb; before_board jsonb;
  output jsonb;
begin
  insert into poker_venues(id,commander_enabled) values(venue,true);
  insert into commander_staff(id,venue_id,role,is_active,display_name) values(signer,venue,'manager',true,'Evening Lead');
  insert into commander_venue_settings(venue_id,desk_customization)
    values(venue,'{"gameTypes":["PLO 2/5","PL 2/5/10","NLH 1/2","STUD 5/10","MIXED 4/8"],"other_setting":true}');
  insert into commander_tables(id,venue_id,table_number,mode,game_type,stakes,current_game_id) values
    (t3,venue,3,'cash','nlh','1/2',g3),(t4,venue,4,'cash','plo','2/5',g4),
    (t5,venue,5,'cash','mixed','4/8',g5),(t6,venue,6,'cash','limit','4/8',g6);
  insert into commander_games(id,venue_id,table_id,game_type,stakes,status,is_must_move,created_at) values
    (g3,venue,t3,'nlh','1/2','running',false,now()-interval '4 hours'),
    (g4,venue,t4,'plo','2/5','running',false,now()-interval '3 hours'),
    (g5,venue,t5,'mixed','4/8','running',false,now()-interval '2 hours'),
    (g6,venue,t6,'limit','4/8','running',false,now()-interval '1 hour');
  insert into commander_waitlist(id,venue_id,game_id,game_type,stakes,status,position,player_name,created_at) values
    (on_plo,venue,g4,'plo','2/5','waiting',1,'Tied To Table Four',now()-interval '40 minutes'),
    (unlinked,venue,null,'plo','$2/$5','waiting',2,'Joined Before It Opened',now()-interval '35 minutes'),
    (interest,venue,null,'stud','5/10','waiting',1,'Interest Only',now()-interval '30 minutes');

  -- 1. THE INCIDENT: renaming the waiting players of a game in play. Refused for the entry tied
  --    to the table and for the entry that only shares its name.
  begin
    update commander_waitlist set game_type='pl', stakes='2/5/10' where id=on_plo;
    assert false, 'a player tied to a running table was renamed away from it';
  exception when sqlstate 'P0409' then null; end;
  begin
    update commander_waitlist set game_type='pl', stakes='2/5/10' where id=unlinked;
    assert false, 'a player on a running game''s list was renamed away from it';
  exception when sqlstate 'P0409' then null; end;
  begin
    update commander_waitlist set stakes='2/5/10' where id=on_plo;
    assert false, 'the stakes alone split a running list';
  exception when sqlstate 'P0409' then null; end;
  assert (select count(*) from commander_waitlist where venue_id=venue and game_type='plo' and status='waiting')=2, 'a refused rename changed a row';
  -- The same name spelled another way is not a rename.
  update commander_waitlist set stakes='2/5' where id=unlinked;
  -- Every other write to those rows still works.
  update commander_waitlist set status='called', notes='Called', position=1 where id=on_plo;
  update commander_waitlist set status='waiting' where id=on_plo;

  -- 2. An interest list (no game in play under its name) can still be renamed, and may be tied
  --    to the running game it is renamed onto; it cannot be tied to a game under another name.
  update commander_waitlist set game_type='razz' where id=interest;
  update commander_waitlist set game_type='stud' where id=interest;
  begin
    update commander_waitlist set game_id=g3 where id=interest;
    assert false, 'an entry was tied to a running game with a different name';
  exception when sqlstate 'P0409' then null; end;
  update commander_waitlist set game_type='nlh', stakes='$1/$2', game_id=g3 where id=interest;
  assert (select game_id=g3 and game_type='nlh' from commander_waitlist where id=interest), 'a rename onto a running game was refused';
  update commander_waitlist set status='removed' where id=interest;

  -- 3. A new entry tied to a game in play takes that game's name (a join that raced a merge).
  insert into commander_waitlist(venue_id,game_id,game_type,stakes,status,position,player_name)
    values(venue,g4,'pl','2/5/10','waiting',9,'Late Join') returning id into fresh;
  assert (select game_type='plo' and stakes='2/5' from commander_waitlist where id=fresh), 'a new entry was split from its game';
  update commander_waitlist set status='removed' where id=fresh;
  -- A removed entry may carry any name; restoring it puts it back on its game's list.
  update commander_waitlist set game_type='pl', stakes='2/5/10' where id=fresh;
  update commander_waitlist set status='waiting' where id=fresh;
  assert (select game_type='plo' and stakes='2/5' and status='waiting' from commander_waitlist where id=fresh), 'a restored entry was split from its game';
  update commander_waitlist set status='removed' where id=fresh;
  -- A closed game holds no one: an entry tied to it keeps its own name.
  insert into commander_games(id,venue_id,game_type,stakes,status,closed_at) values(gone,venue,'razz','5/10','closed',now());
  insert into commander_waitlist(venue_id,game_id,game_type,stakes,status,position,player_name)
    values(venue,gone,'stud','5/10','waiting',1,'After The Game Closed') returning id into fresh;
  assert (select game_type='stud' from commander_waitlist where id=fresh), 'a closed game renamed an entry';
  update commander_waitlist set game_type='razz' where id=fresh;
  update commander_waitlist set status='removed' where id=fresh;

  -- 4. Rows split before the guard existed (as in production) keep working, and can be mended.
  set local session_replication_role = replica;
  insert into commander_waitlist(id,venue_id,game_id,game_type,stakes,status,position,player_name,player_id,created_at) values
    (legacy,venue,g4,'pl','2/5/10','waiting',1,'Split Last Night',null,now()-interval '50 minutes'),
    (dup_drop,venue,g4,'pl','2/5/10','waiting',2,'On Both',twice,now()-interval '20 minutes');
  set local session_replication_role = origin;
  insert into commander_waitlist(id,venue_id,game_id,game_type,stakes,status,position,player_name,player_id,created_at) values
    (dup_keep,venue,g4,'plo','2/5','waiting',3,'On Both',twice,now()-interval '5 minutes');
  update commander_waitlist set notes='Arrived', position=1, status='called', last_called_at=now() where id=legacy;
  update commander_waitlist set status='waiting' where id=legacy;
  begin
    update commander_waitlist set game_type='omaha' where id=legacy;
    assert false, 'a split entry was renamed to a third name while tied to its table';
  exception when sqlstate 'P0409' then null; end;

  -- 5. MERGE, with the record the undo needs.
  select jsonb_agg(to_jsonb(w) order by w.id) into before_rows from commander_waitlist w where w.venue_id=venue;
  select jsonb_agg(to_jsonb(g) order by g.id) into before_games from commander_games g where g.venue_id=venue;
  select jsonb_agg(to_jsonb(t) order by t.id) into before_tables from commander_tables t where t.venue_id=venue;
  select desk_customization into before_board from commander_venue_settings where venue_id=venue;
  output := commander_waitlist_merge_games(venue,merge_key,signer,'PL','2/5/10','PL 2/5/10','PLO','2/5','PLO 2/5',null);
  assert output->>'request_id'=merge_key::text, 'the merge answer lacks its request id: '||output::text;
  assert (output->>'undo_until')::timestamptz between clock_timestamp()+interval '9 minutes' and clock_timestamp()+interval '10 minutes',
    'the merge answer lacks its undo deadline: '||output::text;
  assert (output->>'moved_waiting')::int=2 and (output->>'duplicates_removed')::int=1, 'wrong merge counts: '||output::text;
  assert not exists(select from commander_waitlist w join commander_games g on g.id=w.game_id
    where w.venue_id=venue and w.status in ('waiting','called') and g.status='running'
      and commander_waitlist_game_key(w.game_type,w.stakes)<>commander_waitlist_game_key(g.game_type,g.stakes)), 'a split survived the merge';
  assert (select array_agg(player_name order by position) from commander_waitlist
    where venue_id=venue and status='waiting' and game_type='plo')=array['Split Last Night','Tied To Table Four','Joined Before It Opened','On Both'],
    'the merged line must follow the time each player joined';
  assert (select status='removed' from commander_waitlist where id=dup_keep) and (select status='waiting' from commander_waitlist where id=dup_drop),
    'the earlier of two entries must be the one kept';
  assert (select snapshot->'waitlist_before' @> jsonb_build_array(jsonb_build_object('id',legacy,'game_type','pl','stakes','2/5/10'))
      and jsonb_array_length(snapshot->'waitlist_before')=jsonb_array_length(snapshot->'waitlist_after')
      and undone_at is null from commander_waitlist_merge_undo where venue_id=venue and request_id=merge_key), 'the merge kept no record';
  assert (select metadata ? 'feeder_tables' and metadata->>'request_id'=merge_key::text from commander_audit_logs
    where venue_id=venue and action='waitlist_games_merged'), 'the merge record lacks its tables';
  output := commander_waitlist_merge_games(venue,merge_key,signer,'PL','2/5/10','PL 2/5/10','PLO','2/5','PLO 2/5',null);
  assert (output->>'replayed')::boolean and output->>'request_id'=merge_key::text, 'a replay lost the undo handle';

  -- 6. UNDO puts every row back exactly as it was.
  begin
    perform commander_waitlist_undo_merge(venue,gen_random_uuid(),signer,gen_random_uuid());
    assert false, 'an unknown merge was undone';
  exception when sqlstate 'P0404' then null; end;
  begin
    perform commander_waitlist_undo_merge(venue,gen_random_uuid(),gen_random_uuid(),merge_key);
    assert false, 'an unknown signer undid a merge';
  exception when sqlstate 'P0403' then null; end;
  output := commander_waitlist_undo_merge(venue,undo_key,signer,merge_key);
  assert (output->>'undone')::boolean and (output->>'restored_waiting')::int=2 and (output->>'restored_duplicates')::int=1,
    'wrong undo counts: '||output::text;
  assert output->'game_types'=before_board->'gameTypes', 'the undo answer must carry the restored board: '||output::text;
  assert (select jsonb_agg(to_jsonb(w) order by w.id) from commander_waitlist w where w.venue_id=venue)=before_rows, 'the undo did not restore every waiting entry';
  assert (select jsonb_agg(to_jsonb(g) order by g.id) from commander_games g where g.venue_id=venue)=before_games, 'the undo did not restore every game';
  assert (select jsonb_agg(to_jsonb(t) order by t.id) from commander_tables t where t.venue_id=venue)=before_tables, 'the undo did not restore every table';
  assert (select desk_customization from commander_venue_settings where venue_id=venue)=before_board, 'the undo did not restore the board';
  assert (select undone_at is not null from commander_waitlist_merge_undo where venue_id=venue and request_id=merge_key), 'the undo was not recorded';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_merge_undone' and staff_id=signer
    and metadata->>'merge_request_id'=merge_key::text)=1, 'the undo lost its signer';
  output := commander_waitlist_undo_merge(venue,undo_key,signer,merge_key);
  assert (output->>'replayed')::boolean, 'missing undo replay';
  begin
    perform commander_waitlist_undo_merge(venue,gen_random_uuid(),signer,merge_key);
    assert false, 'a merge was undone twice';
  exception when sqlstate 'P0409' then null; end;
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_merge_undone')=1, 'a second undo was recorded';
  assert coalesce(current_setting('commander.waitlist_relabel',true),'')<>'on', 'the undo left the name lock open';
  begin
    update commander_waitlist set game_type='pl' where id=on_plo;
    assert false, 'the name lock is off after an undo';
  exception when sqlstate 'P0409' then null; end;

  -- 7. Undo is refused once anything the merge touched has changed, and nothing is half restored.
  other_merge := gen_random_uuid();
  perform commander_waitlist_merge_games(venue,other_merge,signer,'PL','2/5/10','PL 2/5/10','PLO','2/5','PLO 2/5',null);
  update commander_waitlist set status='seated', seated_at=now() where id=legacy;
  begin
    perform commander_waitlist_undo_merge(venue,gen_random_uuid(),signer,other_merge);
    assert false, 'a merge was undone after a moved player was seated';
  exception when sqlstate 'P0409' then
    assert sqlerrm='The lists changed after the merge. It can no longer be undone.', sqlerrm;
  end;
  assert (select game_type='plo' from commander_waitlist where id=dup_drop), 'a refused undo moved a player';
  assert (select undone_at is null from commander_waitlist_merge_undo where venue_id=venue and request_id=other_merge), 'a refused undo was recorded';

  -- 8. Two running tables and a main game: names, tables and links all come back.
  select jsonb_agg(to_jsonb(g) order by g.id) into before_games from commander_games g where g.venue_id=venue;
  select jsonb_agg(to_jsonb(t) order by t.id) into before_tables from commander_tables t where t.venue_id=venue;
  select desk_customization into before_board from commander_venue_settings where venue_id=venue;
  other_merge := gen_random_uuid();
  output := commander_waitlist_merge_games(venue,other_merge,signer,'LIMIT','4/8','LIMIT 4/8','MIXED','4/8','MIXED 4/8',5);
  assert (select game_type='mixed' and is_must_move and parent_game_id=g5 from commander_games where id=g6), 'the second table did not join the main game';
  assert (select game_type='mixed' from commander_tables where id=t6), 'the second table kept its old name';
  -- A later change to the links belongs to whoever made it: the undo will not overwrite it.
  perform commander_waitlist_assign_main_game(venue,gen_random_uuid(),signer,'MIXED','4/8',6);
  begin
    perform commander_waitlist_undo_merge(venue,gen_random_uuid(),signer,other_merge);
    assert false, 'a merge was undone over a newer main game';
  exception when sqlstate 'P0409' then null; end;
  perform commander_waitlist_assign_main_game(venue,gen_random_uuid(),signer,'MIXED','4/8',5);
  perform commander_waitlist_undo_merge(venue,gen_random_uuid(),signer,other_merge);
  assert (select jsonb_agg(to_jsonb(g) order by g.id) from commander_games g where g.venue_id=venue)=before_games, 'the undo did not restore the games and their links';
  assert (select jsonb_agg(to_jsonb(t) order by t.id) from commander_tables t where t.venue_id=venue)=before_tables, 'the undo did not restore the tables';
  assert (select desk_customization from commander_venue_settings where venue_id=venue)=before_board, 'the undo did not restore the board';

  -- 9. Ten minutes.
  other_merge := gen_random_uuid();
  perform commander_waitlist_merge_games(venue,other_merge,signer,'LIMIT','4/8','LIMIT 4/8','MIXED','4/8','MIXED 4/8',null);
  update commander_waitlist_merge_undo set created_at=clock_timestamp()-interval '10 minutes 1 second' where venue_id=venue and request_id=other_merge;
  begin
    perform commander_waitlist_undo_merge(venue,gen_random_uuid(),signer,other_merge);
    assert false, 'a merge was undone after ten minutes';
  exception when sqlstate 'P0409' then
    assert sqlerrm='The time to undo this merge has passed.', sqlerrm;
  end;
  assert (select game_type='mixed' from commander_games where id=g6), 'an expired undo changed a game';
end $$;
rollback;
