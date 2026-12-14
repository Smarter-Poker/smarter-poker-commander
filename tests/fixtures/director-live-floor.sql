create role anon;
create role authenticated;
create role service_role bypassrls;
create table public.commander_tournaments(id uuid primary key,venue_id integer,name text,tournament_type text,status text,
  current_level integer default 0,current_day integer default 1,players_remaining integer default 6,paying_places integer default 3,blind_structure jsonb,settings jsonb,updated_at timestamptz,bounty_amount integer,buyin_amount integer,buyin_fee integer default 20,rebuy_amount integer);
create table public.commander_tournament_entries(id uuid primary key default gen_random_uuid(),tournament_id uuid,player_name text,
  player_id uuid, payment_method text, registration_method text, cancelled_at timestamptz, notes text,
  table_number int,seat_number int,current_chips int check(current_chips < 100000000),status text,rebuy_count int default 0,payout_amount numeric,payout_position integer,payout_status text,paid_at timestamptz,
  eliminated_by uuid references public.commander_tournament_entries(id),bounty_winnings numeric default 0,metadata jsonb);
create unique index seats on commander_tournament_entries(tournament_id,table_number,seat_number) where status in ('seated','active','registered');
create table public.commander_tables(venue_id int,tournament_id uuid,table_number int,max_seats int,mode text,table_purpose text,game_type text,
  stakes text,status text,assigned_at timestamptz,assigned_by uuid);
create table public.poker_venues(id int,name text,logo_url text);
create table public.commander_print_jobs(id uuid primary key default gen_random_uuid(),venue_id integer,tournament_id uuid,job_type text,status text,
  title text,payload jsonb,receipt_count integer,source text,table_number int);
create table public.commander_cash_transactions(venue_id int,tournament_id uuid,type text,amount numeric,notes text,idempotency_key text,voided_at timestamptz);
grant all on all tables in schema public to service_role;
\ir ../../supabase/migrations/20261213195930_commander_director_live_floor.sql
insert into public.poker_venues values(7,'Fixture Room',null);
insert into public.commander_tournaments(id,venue_id,name,tournament_type,status,bounty_amount,buyin_amount,settings,updated_at)
  values('00000000-0000-4000-8000-000000000111',7,'Sunday','mystery_bounty','running',25,100,'{"mystery_bounty":{"enabled":true}}','2026-01-01');
insert into public.commander_tables(venue_id,tournament_id,table_number,max_seats,mode)
  select 7,id,n,case when n=1 then 5 else 4 end,'tournament' from commander_tournaments cross join generate_series(1,2) n;
insert into public.commander_tournament_entries(tournament_id,player_name,table_number,seat_number,status,current_chips)
  select id,'P'||n,1+(n-1)/3,1+(n-1)%3,'active',10000 from commander_tournaments cross join generate_series(1,6) n;
insert into public.commander_cash_transactions(venue_id,tournament_id,type,amount,notes)
  select 7,tournament_id,'buy_in',120,'Tournament: Sunday (ID: '||id::text||')' from commander_tournament_entries;
alter table commander_print_jobs owner to service_role;
set role service_role;
do $$
declare event uuid:='00000000-0000-4000-8000-000000000111'; w uuid; draw uuid; first_pick jsonb; sealed jsonb; result jsonb;
  config jsonb:='{"enabled":true,"tiers":[{"id":"a","amount":10,"total_count":1},{"id":"b","amount":20,"total_count":1},{"id":"c","amount":30,"total_count":1}]}';
begin
  assert not has_function_privilege('anon','commander_consolidate_tables(uuid,int,int)','execute');
  assert not has_table_privilege('authenticated','commander_chest_draws','select');
  begin
    insert into commander_tournament_entries(tournament_id,status,metadata) values(event,'seated','{"registration_source":"freeroll_qualifier"}');
    raise exception 'paid event accepted a freeroll seed' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Paid tournament%'; end;
  begin
    update commander_tournaments set buyin_amount=0 where id=event;
    insert into commander_tournament_entries(tournament_id,status,metadata) values(event,'seated','{"registration_source":"freeroll_qualifier"}');
    raise exception 'fee-only event accepted a freeroll seed' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Paid tournament%'; end;
  begin
    update commander_tournaments set buyin_amount=0,buyin_fee=0 where id=event;
    insert into commander_tournament_entries(tournament_id,status,metadata) values(event,'seated','{"registration_source":"freeroll_qualifier"}');
    assert found;
    raise exception 'rollback free event fixture' using errcode='ZX001';
  exception when sqlstate 'ZX001' then null; end;
  begin
    insert into commander_tournaments(id,venue_id,tournament_type,status,buyin_amount,buyin_fee)
      values('00000000-0000-4000-8000-000000000112',7,'satellite','running',10,0);
    update commander_tournaments set buyin_amount=0,buyin_fee=1,status='registration',tournament_type='freezeout' where id=event;
    begin
      insert into commander_tournament_entries(tournament_id,status,metadata) values(event,'registered',
        '{"source_satellite_id":"00000000-0000-4000-8000-000000000112","satellite_seat_awarded":true}');
      raise exception 'fee-only satellite target accepted' using errcode='23514';
    exception when raise_exception then assert sqlerrm like 'Redeem the satellite%'; end;
    update commander_tournaments set buyin_fee=0 where id=event;
    insert into commander_tournament_entries(tournament_id,status,metadata) values(event,'registered',
      '{"source_satellite_id":"00000000-0000-4000-8000-000000000112","satellite_seat_awarded":true}');
    assert found;
    raise exception 'rollback satellite checks' using errcode='ZX001';
  exception when sqlstate 'ZX001' then null; end;
  begin
    update commander_tournaments set status='scheduled',buyin_amount=0,buyin_fee=1 where id=event;
    begin
      insert into commander_tournament_entries(tournament_id,status,metadata) values(event,'seated','{"league_qualifier_of":"league"}');
      raise exception 'league qualifier bypassed fee' using errcode='23514';
    exception when raise_exception then assert sqlerrm like 'Paid tournament%'; end;
    update commander_tournaments set buyin_fee=0 where id=event;
    insert into commander_tournament_entries(tournament_id,status,metadata) values(event,'seated','{"league_qualifier_of":"league"}');
    assert found;
    raise exception 'rollback league seed' using errcode='ZX001';
  exception when sqlstate 'ZX001' then null; end;
  declare
    league uuid:=gen_random_uuid(); seat uuid; replacement uuid;
    alt jsonb:='{"player_name":"Next Qualifier","chips":5000,"rank":7,"points":4}';
  begin
    assert not has_function_privilege('authenticated','commander_league_no_show(uuid,int,uuid,uuid,jsonb)','execute');
    update commander_tournaments set status='registration',buyin_amount=0,buyin_fee=0,
      settings=jsonb_build_object('league_championship_of',league) where id=event;
    insert into commander_tournament_entries(tournament_id,status,table_number,seat_number,payment_method,metadata)
      values(event,'seated',3,1,'comp',jsonb_build_object('league_qualifier_of',league)) returning id into seat;
    assert commander_league_no_show(event,8,league,seat,alt) is null;
    assert commander_league_no_show(event,7,gen_random_uuid(),seat,alt) is null;
    update commander_tournaments set buyin_fee=1 where id=event;
    assert commander_league_no_show(event,7,league,seat,alt) is null;
    update commander_tournaments set buyin_fee=0,status='running' where id=event;
    assert commander_league_no_show(event,7,league,seat,alt) is null;
    update commander_tournaments set status='registration' where id=event;
    begin
      -- Force an insertion failure after the cancellation.
      perform commander_league_no_show(event,7,league,seat,alt || '{"chips":100000000}'::jsonb);
      raise exception 'expected the alternate insert to fail';
    exception when check_violation then null; end;
    assert (select status='seated' and cancelled_at is null from commander_tournament_entries where id=seat);
    result:=commander_league_no_show(event,7,league,seat,alt);
    assert (result->>'cancelled')::uuid=seat;
    replacement:=(result#>>'{alternate,id}')::uuid;
    assert exists(select 1 from commander_tournament_entries where id=replacement and table_number=3 and seat_number=1
      and metadata->>'alternate_for'=seat::text and current_chips=5000 and status='seated' and payment_method='comp');
    assert commander_league_no_show(event,7,league,seat,alt) is null;
    assert commander_league_no_show(event,7,league,replacement,alt) is null;
    assert commander_league_no_show(event,7,league,replacement,null)->>'cancelled'=replacement::text;
    raise exception 'rollback alternate fixture' using errcode='ZX001';
  exception when sqlstate 'ZX001' then null; end;
  assert commander_consolidate_tables(event,7) is null;
  select id into w from commander_tournament_entries where player_name='P1';
  assert (select not (settings ? 'mystery_bounty') from commander_tournaments);
  update commander_tournaments set settings=jsonb_build_object('mystery_bounty',config);
  assert (select not (settings ? 'mystery_bounty') from commander_tournaments);
  update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P3';
  assert not exists(select from commander_chest_draws);
  update commander_tournament_entries set status='active',eliminated_by=null where player_name='P3';
  perform commander_chest_action(event,7,null,'configure','TD',null,config,'2026-01-01');
  begin
    update commander_tournaments set settings=settings||'{"mystery_bounty_activation_mode":"day2"}';
    update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P2';
    assert not exists(select from commander_chest_draws);
    update commander_tournament_entries set status='active' where player_name='P2';
    update commander_tournaments set current_day=2;
    update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P2';
    assert exists(select from commander_chest_draws);
    update commander_tournament_entries set status='active' where player_name='P2';
    update commander_tournaments set settings=settings||'{"mystery_bounty_activation_mode":"itm"}';
    update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P2';
    assert not exists(select from commander_chest_draws);
    update commander_tournament_entries set status='active' where player_name='P2';
    update commander_tournaments set players_remaining=paying_places;
    update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P2';
    assert exists(select from commander_chest_draws);
    raise exception 'rollback gate tests' using errcode='ZX001';
  exception when sqlstate 'ZX001' then null; end;
  update commander_tournaments set settings='{"mystery_bounty":{"tiers":[]},"theme":"navy"}';
  assert (select settings->'mystery_bounty'=config and settings->>'theme'='navy' from commander_tournaments);
  begin
    update commander_tournaments set tournament_type='bounty';
    update commander_tournaments set tournament_type='mystery_bounty';
    raise exception 'registered event converted' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Choose mystery%'; end;
  update commander_tournaments set status='registration';
  update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P3';
  assert not exists(select from commander_chest_draws);
  update commander_tournament_entries set status='active',eliminated_by=null where player_name='P3';
  update commander_tournaments set status='running';
  perform commander_chest_action(event,7,null,'configure','TD',null,config||'{"active_from_level":2}',(select updated_at from commander_tournaments));
  update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P3';
  assert not exists(select from commander_chest_draws);
  update commander_tournament_entries set status='active',eliminated_by=null where player_name='P3';
  update commander_tournaments set current_level=1;
  -- A paid field must not subsidize an unpaid kiosk reservation.
  update commander_tournament_entries set status='registered',metadata='{"payment_pending_at_cage":true}' where player_name='P3';
  begin
    update commander_tournament_entries set status='active',metadata='{}' where player_name='P3';
    raise exception 'stale verification activated reservation' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Complete payment%'; end;
  begin
    update commander_tournament_entries set status='seated' where player_name='P3';
    raise exception 'reservation took a seat' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Complete payment%'; end;
  begin
    update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P3';
    raise exception 'unpaid loser created a prize' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Complete payment%'; end;
  update commander_tournament_entries set metadata=null where player_name='P3';
  update commander_tournament_entries set status='active' where player_name='P3';
  update commander_tournament_entries set metadata='{"payment_pending_at_cage":true}' where id=w;
  begin
    update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P2';
    raise exception 'unpaid winner created a prize' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Select the winning%'; end;
  update commander_tournament_entries set metadata=null where id=w;
  assert not exists(select from commander_chest_draws);
  begin
    update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P5';
    raise exception 'foreign seat accepted' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Select the winning%'; end;
  begin
    perform commander_chest_action(event,7,null,'configure','TD',null,config,'2025-01-01');
    raise exception 'stale configuration accepted' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Refresh%'; end;
  update commander_tournament_entries set status='eliminated',eliminated_by=w,seat_number=null,table_number=null where player_name='P2';
  select id into strict draw from commander_chest_draws;
  begin
    perform commander_chest_action(event,7,null,'lock_vault','TD',null,null,'2025-01-01');
    raise exception 'stale vault lock accepted' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Refresh%'; end;
  result:=commander_chest_action(event,7,null,'lock_vault','TD',null,null,(select updated_at from commander_tournaments));
  assert (result->>'locked')::boolean;
  begin
    perform commander_chest_action(event,7,draw,'open','TD');
    raise exception 'opened while locked' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Unlock the vault%'; end;
  assert exists(select 1 from commander_chest_draws where id=draw and opened_at is null);
  result:=commander_chest_action(event,7,null,'unlock_vault','TD',null,null,(select updated_at from commander_tournaments));
  assert not (result->>'locked')::boolean;
  begin
    update commander_tournament_entries set paid_at=now() where id=w;
    raise exception 'premature cash out' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Finish pending%'; end;
  update commander_tournament_entries set metadata='{"payment_pending_at_cage":true}' where player_name='P3';
  update commander_cash_transactions set voided_at=now() where notes in
    (select 'Tournament: Sunday (ID: '||id::text||')' from commander_tournament_entries where player_name in ('P4','P5','P6'));
  insert into commander_cash_transactions(venue_id,tournament_id,type,amount,notes)
    select 7,tournament_id,'buy_in',120,'Tournament Add-on: Sunday (ID: '||id::text||')' from commander_tournament_entries where player_name='P4';
  begin
    perform commander_chest_action(event,7,draw,'open','TD');
    raise exception 'pending or voided funds were counted' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Prize pool exceeds%'; end;
  update commander_cash_transactions set voided_at=null;
  update commander_tournament_entries set metadata=null where player_name='P3';
  update commander_tournaments set bounty_amount=1;
  begin
    perform commander_chest_action(event,7,draw,'open','TD');
    raise exception 'overspent' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Prize pool exceeds%'; end;
  update commander_tournaments set bounty_amount=25;
  perform commander_chest_action(event,7,draw,'open','TD');
  select choices into sealed from commander_chest_draws where id=draw;
  begin
    perform commander_chest_action(event,7,null,'lock_vault','TD',null,null,(select updated_at from commander_tournaments));
    raise exception 'lock interrupted a live draw' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Finish the live draw%'; end;
  begin
    update commander_cash_transactions set voided_at=now() where notes like '%'||w::text||')';
    perform commander_chest_action(event,7,draw,'pick','TD',3);
    raise exception 'voided winner received a prize' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Confirm both buy-ins%'; end;
  begin
    update commander_tournament_entries set metadata='{"payment_pending_at_cage":true}' where player_name='P2';
    perform commander_chest_action(event,7,draw,'pick','TD',3);
    raise exception 'pending loser funded an award' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Confirm both buy-ins%'; end;
  assert not exists(select from commander_print_jobs);
  assert (select picked is null from commander_chest_draws where id=draw);
  assert jsonb_array_length(sealed)=3 and sealed @> '[0,1,2]';
  perform commander_chest_action(event,7,draw,'open','TD');
  assert (select choices=sealed from commander_chest_draws where id=draw);
  begin
    alter table commander_print_jobs add constraint printer_down check(false);
    perform commander_chest_action(event,7,draw,'pick','TD',3);
    raise exception 'printer fault ignored';
  exception when check_violation then null; end;
  assert (select bounty_winnings=0 from commander_tournament_entries where id=w);
  assert (select picked is null from commander_chest_draws where id=draw);
  first_pick:=commander_chest_action(event,7,draw,'pick','TD',3);
  assert (commander_chest_action(event,7,draw,'pick','TD',3)->>'replayed')::boolean;
  assert (select bounty_winnings=(first_pick#>>'{draw,amount_usd}')::numeric from commander_tournament_entries where id=w);
  assert (select count(*)=1 from commander_print_jobs where job_type='custom' and payload#>>'{receipts,0,title}'='MYSTERY BOUNTY');
  assert (select choices->2=first_pick#>'{draw,amount_usd}' from commander_chest_draws where id=draw);
  assert commander_consolidate_tables(event,8) is null;
  result:=commander_consolidate_tables(event,7,1);
  assert result->>'break_table'='2' and result->>'players_moved'='3';
  assert (select count(distinct seat_number)=5 from commander_tournament_entries where table_number=1);
  assert (select count(*)=1 from commander_print_jobs where receipt_count=3);
  assert commander_consolidate_tables(event,7) is null;
end $$;
-- The next request carries stale settings and must not refill any envelope.
select set_config('commander.chest_write','',true);
update commander_tournaments set settings='{"clock_state":{"on_break":true}}';
do $$
declare event uuid:='00000000-0000-4000-8000-000000000111'; w uuid; draw uuid; n integer;
begin
  select id into w from commander_tournament_entries where player_name='P1';
  for n in 3..4 loop
    update commander_chest_draws set revealed_at=now()-interval '1 minute';
    update commander_tournament_entries set status='eliminated',eliminated_by=w,seat_number=null,table_number=null where player_name='P'||n;
    select id into strict draw from commander_chest_draws where picked is null;
    if n=4 then
      update commander_tournament_entries set status='eliminated',eliminated_by=w where player_name='P6';
      assert (select count(*)=1 from commander_chest_draws where picked is null);
    end if;
    perform commander_chest_action(event,7,draw,'open','TD');
    assert (select jsonb_array_length(choices)=5-n from commander_chest_draws where id=draw);
    perform commander_chest_action(event,7,draw,'pick','TD',3);
  end loop;
  update commander_tournament_entries set status='eliminated',eliminated_by=w,seat_number=null,table_number=null where player_name='P5';
  assert (select count(*)=3 from commander_chest_draws);
  begin
    insert into commander_cash_transactions(venue_id,tournament_id,type,idempotency_key)
      values(7,event,'cash_out','tournament-payout:'||w::text||':2');
    update commander_tournament_entries set payout_amount=500 where id=w;
    raise exception 'repeat payment overwritten' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Reconcile the settled%'; end;
  update commander_tournament_entries set paid_at=now() where id=w;
  begin
    update commander_tournament_entries set payout_amount=500 where id=w;
    raise exception 'settled amount overwritten' using errcode='23514';
  exception when raise_exception then assert sqlerrm like 'Reconcile the settled%'; end;
  assert (select bounty_winnings=60 from commander_tournament_entries where id=w);
  assert (select count(*)=3 from commander_print_jobs where job_type='custom');
end $$;
