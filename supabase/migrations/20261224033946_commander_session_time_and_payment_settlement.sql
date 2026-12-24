-- @live-proof: (to_regclass('public.commander_session_time_adds') IS NOT NULL AND to_regprocedure('public.commander_add_session_time(bigint,uuid,integer,uuid,boolean,uuid,text)') IS NOT NULL AND to_regprocedure('public.commander_void_session_payment(bigint,uuid,uuid,text,text)') IS NOT NULL AND has_function_privilege('service_role','public.commander_add_session_time(bigint,uuid,integer,uuid,boolean,uuid,text)','EXECUTE') AND has_function_privilege('service_role','public.commander_void_session_payment(bigint,uuid,uuid,text,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_add_session_time(bigint,uuid,integer,uuid,boolean,uuid,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_add_session_time(bigint,uuid,integer,uuid,boolean,uuid,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_void_session_payment(bigint,uuid,uuid,text,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_void_session_payment(bigint,uuid,uuid,text,text)','EXECUTE') AND NOT has_table_privilege('anon','public.commander_session_time_adds','SELECT') AND NOT has_table_privilege('authenticated','public.commander_session_time_adds','SELECT') AND NOT has_table_privilege('service_role','public.commander_session_time_adds','INSERT'))
-- +1 Hr on the Time Billing page took the member's minutes and moved the
-- session clock in two calls with no name for the press, so a retry after a
-- lost answer did both again. commander_add_session_time does both in one
-- transaction under the press's own operation id: a repeat gets the first
-- answer back. commander_session_time_adds keeps that id, and whether the
-- minutes came off a card (a pay-as-you-go player with no prepaid time only
-- moves the time limit, so those minutes are not prepaid when the session ends).
--
-- Voiding a Time Billing payment in the cashier marked the ledger row and
-- nothing else. commander_void_session_payment voids the row, takes the amount
-- off the session, and gives back the comp dollars or the prepaid minutes the
-- payment took, all or nothing.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create table if not exists public.commander_session_time_adds (
  operation_id uuid primary key,
  venue_id bigint not null,
  session_id uuid not null,
  minutes integer not null check (minutes between 1 and 1440),
  deducted boolean not null,
  added_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists idx_commander_session_time_adds_session on public.commander_session_time_adds (session_id);
alter table public.commander_session_time_adds enable row level security;
revoke all on public.commander_session_time_adds from public, anon, authenticated, service_role;
grant select on public.commander_session_time_adds to service_role;

create or replace function public.commander_add_session_time(
  p_venue bigint, p_session uuid, p_minutes integer, p_operation uuid, p_deduct boolean, p_actor uuid, p_actor_name text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  s public.commander_table_sessions%rowtype;
  prior public.commander_session_time_adds%rowtype;
  balance integer;
  take boolean := false;
begin
  if p_operation is null or p_minutes is null or p_minutes not between 1 and 1440 then
    raise exception using errcode='22023',message='Invalid Session Time';
  end if;
  select * into s from public.commander_table_sessions where id=p_session and venue_id=p_venue for update;
  if not found then raise exception using errcode='P0002',message='Session Not Found'; end if;
  select * into prior from public.commander_session_time_adds where operation_id=p_operation;
  if found then
    if prior.session_id is distinct from p_session or prior.minutes is distinct from p_minutes then
      raise exception using errcode='23505',message='Operation already used';
    end if;
    return jsonb_build_object('session',to_jsonb(s),'deducted',prior.deducted,'replayed',true);
  end if;
  if s.status not in ('active','paused','meal_break') then
    raise exception using errcode='22023',message='Session Is Not Active';
  end if;
  if s.member_id is not null then
    select coalesce(time_balance_minutes,0) into balance from public.commander_members
      where id=s.member_id and venue_id=p_venue for update;
    if not found then raise exception using errcode='P0002',message='Member Not Found'; end if;
    take := coalesce(p_deduct,false) or coalesce(s.time_allocated_minutes,0) > 0 or balance > 0;
    if take and balance < p_minutes then
      raise exception using errcode='P0001',message='Insufficient Prepaid Time Balance';
    end if;
  end if;
  if take then
    perform public.commander_adjust_card_minutes(p_venue,s.member_id,-p_minutes,'{}',p_actor::text,p_actor_name,
      'adjustment','Time Added To Session '||left(p_session::text,8),p_operation,null);
  end if;
  update public.commander_table_sessions
    set time_added_minutes=coalesce(time_added_minutes,0)+p_minutes, updated_at=now()
    where id=p_session returning * into s;
  insert into public.commander_session_time_adds (operation_id,venue_id,session_id,minutes,deducted,added_by)
    values (p_operation,p_venue,p_session,p_minutes,take,p_actor);
  return jsonb_build_object('session',to_jsonb(s),'deducted',take,'replayed',false);
end $$;

create or replace function public.commander_void_session_payment(
  p_venue bigint, p_tx uuid, p_actor uuid, p_actor_name text, p_reason text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  tx public.commander_cash_transactions%rowtype;
  s public.commander_table_sessions%rowtype;
  redeemed public.commander_member_comp_log%rowtype;
  comp_balance numeric;
  time_balance integer;
  minutes integer := 0;
  comp_back numeric := 0;
  rate numeric;
begin
  if p_actor is null or nullif(trim(p_reason),'') is null then
    raise exception using errcode='22023',message='Enter A Reason For The Void Or Refund';
  end if;
  select * into tx from public.commander_cash_transactions where id=p_tx and venue_id=p_venue for update;
  if not found or tx.type <> 'time_purchase' or tx.session_id is null or tx.idempotency_key not like 'tb_pay:%' or tx.idempotency_key is null then
    raise exception using errcode='22023',message='This Transaction Is Not A Time Billing Payment';
  end if;
  if tx.voided_at is not null then
    raise exception using errcode='P0409',message='Transaction Already Voided';
  end if;
  select * into s from public.commander_table_sessions where id=tx.session_id and venue_id=p_venue for update;
  if not found then raise exception using errcode='22023',message='The Session For This Payment Was Not Found'; end if;

  if tx.payment_method = 'comp' then
    select * into redeemed from public.commander_member_comp_log where idempotency_key='tb_comp:'||tx.id and venue_id=p_venue;
    if not found then
      raise exception using errcode='22023',message='The Comp Redemption For This Payment Was Not Found. Return The Comp On The Comps Page';
    end if;
    -- A redemption already returned on the Comps page is not returned twice.
    if not exists (select from public.commander_member_comp_log where idempotency_key='void:'||redeemed.id) then
      comp_back := abs(redeemed.amount);
      perform public.commander_txn_award_comp(
        p_member_id := redeemed.member_id, p_venue_id := p_venue::integer, p_log_amount := comp_back, p_comp_delta := comp_back,
        p_redeemed_delta := -comp_back, p_type := 'void', p_reason := 'Void Of Time Billing Payment '||left(tx.id::text,8),
        p_authorized_by := p_actor_name, p_processed_by := p_actor, p_comp_category := redeemed.comp_category,
        p_notes := 'VOID-REF:'||redeemed.id||' | '||p_reason, p_idempotency_key := 'void:'||redeemed.id);
    end if;
  elsif tx.notes like '[TIME_BALANCE]%' then
    if s.member_id is null then raise exception using errcode='22023',message='The Member For This Payment Was Not Found'; end if;
    -- The payment names the minutes it took. A row from before 2026-12-23 does
    -- not, so they are worked out the way the payment worked them out.
    minutes := (regexp_match(tx.notes,'^\[TIME_BALANCE\] \| Time Billing Payment \(TIME BALANCE\) ([0-9]{1,7}) Minutes'))[1]::integer;
    if minutes is null then
      rate := s.rate_per_hour;
      if coalesce(rate,0) <= 0 then
        select v.time_billing_rate into rate from public.commander_venue_settings v where v.venue_id=p_venue;
      end if;
      if coalesce(rate,0) <= 0 then
        raise exception using errcode='22023',message='The Hourly Rate For This Payment Was Not Found';
      end if;
      minutes := greatest(1,ceil(tx.amount/rate*60))::integer;
    end if;
    perform public.commander_adjust_card_minutes(p_venue,s.member_id,minutes,'{}',p_actor::text,p_actor_name,
      'adjustment','Void Of Time Billing Payment '||tx.id,gen_random_uuid(),null);
  end if;

  update public.commander_table_sessions
    set amount_paid=greatest(0,round(coalesce(amount_paid,0)-tx.amount,2)), updated_at=now()
    where id=s.id returning * into s;
  update public.commander_cash_transactions set voided_at=now(), voided_by=p_actor, void_reason=p_reason
    where id=tx.id returning * into tx;
  select m.comp_balance, m.time_balance_minutes into comp_balance, time_balance
    from public.commander_members m where m.id=coalesce(redeemed.member_id,s.member_id);
  return jsonb_build_object('transaction',to_jsonb(tx),'member_id',coalesce(redeemed.member_id,s.member_id),
    'comp_restored',comp_back,'comp_balance',comp_balance,'minutes_returned',minutes,'time_balance_minutes',time_balance,
    'amount_paid',s.amount_paid);
end $$;

revoke all on function public.commander_add_session_time(bigint,uuid,integer,uuid,boolean,uuid,text) from public, anon, authenticated;
revoke all on function public.commander_void_session_payment(bigint,uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.commander_add_session_time(bigint,uuid,integer,uuid,boolean,uuid,text) to service_role;
grant execute on function public.commander_void_session_payment(bigint,uuid,uuid,text,text) to service_role;
commit;
