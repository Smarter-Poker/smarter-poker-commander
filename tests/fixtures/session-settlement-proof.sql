-- +1 Hr lands once per press, and a voided Time Billing payment gives back
-- everything the payment took, or nothing at all.
begin;
insert into commander_members (id,venue_id,member_number,time_balance_minutes,comp_balance,comp_lifetime_redeemed) values
  ('00000000-0000-4000-8000-0000000000a1',7,'M1',180,40,20), ('00000000-0000-4000-8000-0000000000a2',7,'M2',0,0,0);
insert into commander_venue_settings values (7,12);
insert into commander_table_sessions (id,venue_id,member_id,table_number,seat_number,time_allocated_minutes,amount_paid,rate_per_hour,status) values
  ('00000000-0000-4000-8000-0000000000b1',7,'00000000-0000-4000-8000-0000000000a1',1,1,60,0,12,'active'),
  ('00000000-0000-4000-8000-0000000000b2',7,'00000000-0000-4000-8000-0000000000a2',1,2,0,0,12,'active'),
  ('00000000-0000-4000-8000-0000000000b3',7,'00000000-0000-4000-8000-0000000000a1',1,3,0,51,12,'ended');
set local role service_role;
do $$
declare r jsonb; actor uuid := '00000000-0000-4000-8000-0000000000c1'; b1 uuid := '00000000-0000-4000-8000-0000000000b1'; b2 uuid := '00000000-0000-4000-8000-0000000000b2';
begin
  r := commander_add_session_time(7,b1,60,'00000000-0000-4000-8000-0000000000d1',true,actor,'Cage');
  assert (r->>'deducted')::boolean and not (r->>'replayed')::boolean, 'first press';
  r := commander_add_session_time(7,b1,60,'00000000-0000-4000-8000-0000000000d1',true,actor,'Cage');
  assert (r->>'replayed')::boolean and (r#>>'{session,time_added_minutes}')::int = 60, 'the retry repeats the first answer';
  begin
    perform commander_add_session_time(7,b1,120,'00000000-0000-4000-8000-0000000000d1',true,actor,'Cage'); assert false, 'reused id';
  exception when unique_violation then null; end;
  begin
    perform commander_add_session_time(7,b1,600,'00000000-0000-4000-8000-0000000000d2',true,actor,'Cage'); assert false, 'overdraw';
  exception when sqlstate 'P0001' then null; end;
  r := commander_add_session_time(7,b2,60,'00000000-0000-4000-8000-0000000000d3',false,actor,'Cage');
  assert not (r->>'deducted')::boolean, 'a player with no prepaid time only moves the limit';
  begin
    perform commander_add_session_time(8,b1,60,'00000000-0000-4000-8000-0000000000d4',true,actor,'Cage'); assert false, 'other room';
  exception when no_data_found then null; end;
  begin
    perform commander_add_session_time(7,'00000000-0000-4000-8000-0000000000b3',60,'00000000-0000-4000-8000-0000000000d5',true,actor,'Cage'); assert false, 'ended';
  exception when sqlstate '22023' then null; end;
end $$;
reset role;
do $$ begin
  assert (select time_balance_minutes from commander_members where member_number='M1') = 120, 'one deduction';
  assert (select count(*) from commander_session_time_adds) = 2, 'two adds on record';
end $$;

insert into commander_member_comp_log (id,venue_id,member_id,amount,type,comp_category,idempotency_key) values
  ('00000000-0000-4000-8000-0000000000e1',7,'00000000-0000-4000-8000-0000000000a1',-15,'redeem','free_time','tb_comp:00000000-0000-4000-8000-0000000000f1');
insert into commander_cash_transactions (id,venue_id,session_id,player_name,type,amount,payment_method,notes,idempotency_key) values
  ('00000000-0000-4000-8000-0000000000f1',7,'00000000-0000-4000-8000-0000000000b3','A','time_purchase',15,'comp','Time Billing Payment (COMP)','tb_pay:1'),
  ('00000000-0000-4000-8000-0000000000f2',7,'00000000-0000-4000-8000-0000000000b3','A','time_purchase',18,'other','[TIME_BALANCE] | Time Billing Payment (TIME BALANCE) 95 Minutes | [IDEM:x]','tb_pay:2'),
  ('00000000-0000-4000-8000-0000000000f3',7,'00000000-0000-4000-8000-0000000000b3','A','time_purchase',12,'other','[TIME_BALANCE] | Time Billing Payment (TIME BALANCE) | [IDEM:y]','tb_pay:3'),
  ('00000000-0000-4000-8000-0000000000f4',7,'00000000-0000-4000-8000-0000000000b3','A','time_purchase',6,'cash','Time Billing Payment (CASH)','tb_pay:4'),
  ('00000000-0000-4000-8000-0000000000f5',7,'00000000-0000-4000-8000-0000000000b3','A','time_purchase',9,'comp','Time Billing Payment (COMP)','tb_pay:5'),
  ('00000000-0000-4000-8000-0000000000f6',7,null,'A','buy_in',9,'cash',null,'cashier:7:x');
set local role service_role;
do $$
declare r jsonb; actor uuid := '00000000-0000-4000-8000-0000000000c1'; f text := '00000000-0000-4000-8000-0000000000f';
begin
  r := commander_void_session_payment(7,(f||1)::uuid,actor,'Boss','Wrong Player');
  assert (r->>'comp_restored')::numeric = 15 and (r->>'comp_balance')::numeric = 55 and (r->>'amount_paid')::numeric = 36, 'comp payment: '||r;
  r := commander_void_session_payment(7,(f||2)::uuid,actor,'Boss','Wrong Player');
  assert (r->>'minutes_returned')::int = 95 and (r->>'time_balance_minutes')::int = 215 and (r->>'amount_paid')::numeric = 18, 'named minutes: '||r;
  r := commander_void_session_payment(7,(f||3)::uuid,actor,'Boss','Wrong Player');
  assert (r->>'minutes_returned')::int = 60 and (r->>'time_balance_minutes')::int = 275, 'older row: '||r;
  r := commander_void_session_payment(7,(f||4)::uuid,actor,'Boss','Wrong Player');
  assert (r->>'amount_paid')::numeric = 0 and (r#>>'{transaction,voided_at}') is not null, 'cash payment: '||r;
  begin
    perform commander_void_session_payment(7,(f||1)::uuid,actor,'Boss','Again'); assert false, 'second void';
  exception when sqlstate 'P0409' then null; end;
  begin
    perform commander_void_session_payment(7,(f||5)::uuid,actor,'Boss','No Redemption'); assert false, 'comp not on record';
  exception when sqlstate '22023' then null; end;
  begin
    perform commander_void_session_payment(7,(f||6)::uuid,actor,'Boss','Not A Payment'); assert false, 'a buy-in';
  exception when sqlstate '22023' then null; end;
end $$;
reset role;
do $$ begin
  assert (select voided_at from commander_cash_transactions where idempotency_key='tb_pay:5') is null, 'a refused void changes nothing';
  assert (select comp_lifetime_redeemed from commander_members where member_number='M1') = 5, 'lifetime redeemed falls with the return';
  assert (select count(*) from commander_member_comp_log where type='void' and notes like 'VOID-REF:00000000-0000-4000-8000-0000000000e1%') = 1, 'one paired void';
end $$;
set local role authenticated;
do $$ begin
  perform commander_void_session_payment(7,'00000000-0000-4000-8000-0000000000f4',null,null,null); assert false, 'browser role';
exception when insufficient_privilege then null; end $$;
reset role;
rollback;
