-- The close fixture supplies the real shared settings, staff and audit shapes;
-- these fields belong to table creation and room-specific capacity.
alter table commander_venue_settings add column if not exists max_tables integer;
alter table commander_venue_settings add column if not exists default_seats_per_table integer;
alter table commander_tables add column if not exists table_name text;
alter table commander_tables add column if not exists features jsonb;
alter table commander_tables alter column id set default gen_random_uuid();

begin;
do $$
declare
  venue integer := 7864;
  signer uuid := gen_random_uuid();
  request_id uuid := gen_random_uuid();
  table_request uuid := gen_random_uuid();
  step uuid := gen_random_uuid();
  output jsonb;
begin
  insert into poker_venues(id,commander_enabled) values(venue,true);
  insert into commander_staff(id,venue_id,role,is_active,display_name) values(signer,venue,'manager',true,'Evening Lead');
  insert into commander_venue_settings(venue_id,desk_customization,default_seats_per_table,max_tables)
    values(venue,'{"gameTypes":["HORSE 5/10"],"other_setting":true}',8,1);
  output := commander_waitlist_open_game(venue,request_id,signer,'BIG O','Spread Limit','BIG O::Spread Limit',null,step);
  assert output->'game_types'='["HORSE 5/10","BIG O::Spread Limit"]'::jsonb, 'existing games must survive addition';
  assert output->>'signed_by'=signer::text, 'wrong operation signer';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_game_opened' and staff_id=signer and actor_name='Evening Lead')=1, 'opening lost its signer';
  output := commander_waitlist_open_game(venue,request_id,signer,'BIG O','Spread Limit','BIG O::Spread Limit',null,step);
  assert (output->>'replayed')::boolean, 'missing replay';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_game_opened')=1, 'duplicate attribution';
  begin
    perform commander_waitlist_open_game(venue,request_id,signer,'PLO','4/8','PLO 4/8',null,step);
    assert false, 'different request intent accepted';
  exception when sqlstate 'P0409' then null; end;
  output := commander_waitlist_open_game(venue,table_request,signer,'NLH','1/2','NLH 1/2',12,gen_random_uuid());
  assert (select count(*) from commander_tables where venue_id=venue and table_number=12 and max_seats=8 and current_game_id=(output->>'game_id')::uuid)=1, 'physical table setup not linked';
  assert (select count(*) from commander_seats where game_id=(output->>'game_id')::uuid)=8, 'room seat default ignored';
  begin
    perform commander_waitlist_open_game(venue,gen_random_uuid(),signer,'PLO','4/8','PLO 4/8',12,gen_random_uuid());
    assert false, 'already running on another game';
  exception when sqlstate 'P0409' then null; end;
  begin
    perform commander_waitlist_open_game(venue,gen_random_uuid(),signer,'PLO','4/8','PLO 4/8',13,gen_random_uuid());
    assert false, 'room table limit ignored';
  exception when sqlstate 'P0409' then null; end;
  assert (select desk_customization->'gameTypes' from commander_venue_settings where venue_id=venue) @> '["NLH 1/2"]', 'accepted list open missing';
  assert not ((select desk_customization->'gameTypes' from commander_venue_settings where venue_id=venue) ? 'PLO 4/8'), 'failed table start partially changed list';
  assert (select desk_customization->>'other_setting' from commander_venue_settings where venue_id=venue)='true', 'unrelated setting lost';
  assert (select count(*) from commander_audit_logs where venue_id=venue and action='waitlist_game_opened')=2, 'failed opening left an audit or an accepted opening lacks one';
end $$;
rollback;
