-- A time-billing session payment also uses type=time_purchase. Only a prepaid
-- card purchase links to a card receipt. Keep ordinary payments and the existing
-- reconciliation model intact.
alter table public.commander_cash_transactions
  add column prepaid_receipt_id uuid unique references public.commander_card_time_receipts(id),
  add column prepaid_void_receipt_id uuid unique references public.commander_card_time_receipts(id);

create function public.commander_purchase_card_time(
  p_venue bigint,p_member uuid,p_minutes integer,p_price numeric,p_method text,
  p_actor uuid,p_actor_name text,p_operation uuid,p_day date
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  s public.commander_venue_settings%rowtype;
  m public.commander_members%rowtype;
  tx public.commander_cash_transactions%rowtype;
  receipt public.commander_card_time_receipts%rowtype;
  card jsonb;
  sale_key text := 'cashier:' || p_venue || ':prepaid_' || p_operation;
  packages jsonb;
  bulk_available boolean;
  bulk_matches boolean;
begin
  if p_operation is null or p_actor is null or p_day is null or p_minutes is null or p_price is null or
     p_minutes not between 1 and 100000 or p_price <= 0 or p_price > 1000000 or p_price <> round(p_price,2)
     or nullif(trim(p_method),'') is null then
    raise exception using errcode='22023',message='Invalid prepaid purchase';
  end if;
  -- Same operation and member writers must serialize before any side effect.
  perform pg_advisory_xact_lock(hashtextextended(sale_key,0));
  select * into m from public.commander_members where venue_id=p_venue and id=p_member for update;
  if not found then raise exception using errcode='22023',message='Member card not found at this club'; end if;
  select * into tx from public.commander_cash_transactions where venue_id=p_venue and idempotency_key=sale_key;
  if found then
    select * into receipt from public.commander_card_time_receipts where id=tx.prepaid_receipt_id;
    if receipt.member_id is distinct from p_member or receipt.after_minutes-receipt.before_minutes is distinct from p_minutes
       or tx.amount is distinct from p_price or tx.payment_method is distinct from p_method or tx.processed_by is distinct from p_actor then
      raise exception using errcode='22023',message='The purchase key belongs to another transaction';
    end if;
    return jsonb_build_object('transaction',to_jsonb(tx),'balance',m.time_balance_minutes,'replayed',true);
  end if;
  select * into s from public.commander_venue_settings where venue_id=p_venue for share;
  if not found then raise exception using errcode='22023',message='Time billing settings unavailable'; end if;
  if s.room_open is not true and exists(select from public.commander_day_closes where venue_id=p_venue and close_date=p_day) then
    raise exception using errcode='22023',message='Business day is closed';
  end if;
  packages := case when jsonb_typeof(s.bulk_time_packages::jsonb)='array' then s.bulk_time_packages::jsonb else '[]'::jsonb end;
  select count(*)>0, coalesce(bool_or(round(hours*60)=p_minutes and price=p_price),false)
    into bulk_available,bulk_matches
    from jsonb_to_recordset(packages) as pkg(hours numeric,price numeric) where hours>0 and price>0;
  if not bulk_matches and not (coalesce(s.time_billing_rate,0)>0 and round((s.time_billing_rate*p_minutes/60)::numeric,2)=p_price
       and (p_minutes=60 or (not bulk_available and p_minutes in (120,180,240,300,1200)))) then
    raise exception using errcode='22023',message='Time package or price changed; refresh pricing';
  end if;
  if exists(select from public.commander_card_time_receipts where operation_id=p_operation) then
    raise exception using errcode='22023',message='Purchase key already belongs to a card adjustment';
  end if;
  card := public.commander_adjust_card_minutes(p_venue,p_member,p_minutes,'{}',p_actor::text,p_actor_name,
    'adjustment','Cashier Time Purchase',p_operation,null);
  insert into public.commander_cash_transactions
    (venue_id,player_name,type,amount,chip_count,payment_method,processed_by,notes,idempotency_key,prepaid_receipt_id)
  values (p_venue,trim(concat_ws(' ',m.first_name,m.last_name)),'time_purchase',p_price,p_price,p_method,p_actor,
    format('Time Purchase: %s minutes [MEMBER:%s]',p_minutes,p_member),sale_key,(card#>>'{receipt,id}')::uuid)
  returning * into tx;
  return jsonb_build_object('transaction',to_jsonb(tx),'balance',(card#>>'{member,time_balance_minutes}')::integer,'replayed',false);
end $$;

create function public.commander_void_card_time_purchase(
  p_venue bigint,p_sale uuid,p_actor uuid,p_actor_name text,p_reason text,p_today date,p_original_day date
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  tx public.commander_cash_transactions%rowtype;
  receipt public.commander_card_time_receipts%rowtype;
  matched text[];
  member uuid;
  minutes integer;
  card jsonb;
  room_open boolean;
begin
  select * into tx from public.commander_cash_transactions where id=p_sale and venue_id=p_venue for update;
  if not found or tx.type <> 'time_purchase' or tx.session_id is not null then
    raise exception using errcode='22023',message='Prepaid card sale not found at this club';
  end if;
  if p_actor is null or p_today is null or p_original_day is null then raise exception using errcode='22023',message='Invalid void request'; end if;
  if tx.prepaid_void_receipt_id is not null then
    select * into strict receipt from public.commander_card_time_receipts where id=tx.prepaid_void_receipt_id;
    return jsonb_build_object('transaction',to_jsonb(tx),'member_id',receipt.member_id,
      'balance',(select time_balance_minutes from public.commander_members where venue_id=p_venue and id=receipt.member_id),'replayed',true);
  end if;
  if tx.voided_at is not null then raise exception using errcode='22023',message='Transaction already voided'; end if;
  if tx.prepaid_receipt_id is not null then
    select * into strict receipt from public.commander_card_time_receipts where id=tx.prepaid_receipt_id and venue_id=p_venue;
    member := receipt.member_id;
    minutes := receipt.after_minutes-receipt.before_minutes;
  else
    -- Legacy cashier clients credited the card before writing this numbered
    -- sale. No debit by player name, phone, or nearest matching cash amount.
    matched := regexp_match(tx.notes,'^Time Purchase: ([0-9]{1,6}) minutes [(].*[)] \[MEMBER:([0-9a-fA-F-]{36})\]$');
    if matched is null or tx.idempotency_key not like 'cashier:'||p_venue||':cashier_time%' or tx.idempotency_key is null then
      raise exception using errcode='22023',message='Original receipt has no verified member card link';
    end if;
    minutes := matched[1]::integer;
    member := matched[2]::uuid;
  end if;
  if minutes not between 1 and 100000 then raise exception using errcode='22023',message='Invalid minutes on original receipt'; end if;
  select s.room_open into room_open from public.commander_venue_settings s where venue_id=p_venue for share;
  if not found then raise exception using errcode='22023',message='Cage settings unavailable'; end if;
  if exists(select from public.commander_day_closes where venue_id=p_venue and
    ((close_date=p_today and room_open is not true) or (close_date=p_original_day and (p_original_day<>p_today or room_open is not true)))) then
    raise exception using errcode='22023',message='Business day is closed';
  end if;
  card := public.commander_adjust_card_minutes(p_venue,member,-minutes,'{}',p_actor::text,p_actor_name,'adjustment',
    format('Void Of Cashier Transaction %s',tx.id),gen_random_uuid(),null);
  update public.commander_cash_transactions set voided_at=now(),voided_by=p_actor,void_reason=p_reason,
    prepaid_void_receipt_id=(card#>>'{receipt,id}')::uuid where id=tx.id returning * into tx;
  insert into public.commander_cash_transactions
    (venue_id,player_name,type,amount,chip_count,payment_method,processed_by,notes,idempotency_key)
  values (p_venue,tx.player_name,'void',tx.amount,tx.amount,tx.payment_method,p_actor,
    format('VOID - TX #%s: %s',tx.id,tx.notes),'cashier:'||p_venue||':void_audit_'||tx.id);
  return jsonb_build_object('transaction',to_jsonb(tx),'member_id',member,'balance',(card#>>'{member,time_balance_minutes}')::integer,'replayed',false);
end $$;
revoke all on function public.commander_purchase_card_time(bigint,uuid,integer,numeric,text,uuid,text,uuid,date) from public,anon,authenticated;
grant execute on function public.commander_purchase_card_time(bigint,uuid,integer,numeric,text,uuid,text,uuid,date) to service_role;
revoke all on function public.commander_void_card_time_purchase(bigint,uuid,uuid,text,text,date,date) from public,anon,authenticated;
grant execute on function public.commander_void_card_time_purchase(bigint,uuid,uuid,text,text,date,date) to service_role;
