-- A cashier membership has one member change and one cash receipt, or neither.
alter table public.commander_members
  add column cashier_membership_revision uuid,
  drop constraint chk_membership_tier,
  add constraint chk_membership_tier check (membership_tier ~ '^[a-z0-9_-]{1,40}$');
create function public.commander_bump_membership_revision() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if tg_op='INSERT' or (new.membership_tier,new.venue_id) is distinct from (old.membership_tier,old.venue_id) then
    if new.membership_tier not in ('standard','gold','platinum','vip','daily','weekly','monthly','yearly')
      and not exists(select from public.commander_membership_plans where venue_id=new.venue_id and tier=new.membership_tier) then
      raise exception using errcode='23514',message='Membership Tier Is Not Configured For This Club';
    end if;
  end if;
  if tg_op='INSERT' then
    new.cashier_membership_revision := null;
  elsif (new.venue_id,new.membership_tier,new.membership_status,new.membership_expires) is distinct from
     (old.venue_id,old.membership_tier,old.membership_status,old.membership_expires) then
    new.cashier_membership_revision := gen_random_uuid();
  else
    new.cashier_membership_revision := old.cashier_membership_revision;
  end if;
  return new;
end $$;
create trigger commander_membership_revision before insert or update of venue_id,membership_tier,membership_status,membership_expires,cashier_membership_revision
  on public.commander_members for each row execute function public.commander_bump_membership_revision();

create table public.commander_cashier_memberships (
  transaction_id uuid primary key references public.commander_cash_transactions(id),
  member_id uuid not null,
  plan_id uuid not null,
  plan_name text not null,
  before_tier text,
  before_status text,
  before_expires timestamptz,
  sold_expires timestamptz not null,
  revision uuid,
  void_transaction_id uuid unique references public.commander_cash_transactions(id)
);
alter table public.commander_cashier_memberships enable row level security;
revoke all on public.commander_cashier_memberships from public,anon,authenticated,service_role;

create function public.commander_purchase_membership(
  p_venue bigint,p_member uuid,p_plan uuid,p_price numeric,p_method text,
  p_actor uuid,p_actor_name text,p_operation uuid,p_day date,p_timezone text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  tx public.commander_cash_transactions%rowtype;
  link public.commander_cashier_memberships%rowtype;
  sale_key text := 'cashier:' || p_venue || ':membership_' || p_operation;
  price numeric;
  days integer;
  expires timestamptz;
  plan_name text;
  room_open boolean;
  revision uuid;
begin
  if p_member is null or p_plan is null or p_actor is null or p_operation is null or p_day is null or
     p_price is null or p_price < 0 or p_price > 1000000 or p_price <> round(p_price,2) or
     nullif(trim(p_method),'') is null or nullif(trim(p_timezone),'') is null then
    raise exception using errcode='22023',message='Invalid Membership Purchase';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(sale_key,0));
  select * into tx from public.commander_cash_transactions where venue_id=p_venue and idempotency_key=sale_key;
  if found then
    select * into link from public.commander_cashier_memberships where transaction_id=tx.id;
    if link.member_id is distinct from p_member or link.plan_id is distinct from p_plan
       or tx.amount is distinct from p_price or tx.payment_method is distinct from p_method
       or tx.processed_by is distinct from p_actor then
      raise exception using errcode='23505',message='The Purchase Key Belongs To Another Transaction';
    end if;
    select * into m from public.commander_members where id=p_member and venue_id=p_venue;
    return jsonb_build_object('transaction',to_jsonb(tx),'member_id',p_member,'plan_name',link.plan_name,'expires_at',link.sold_expires,
      'membership',jsonb_build_object('membership_tier',m.membership_tier,'membership_status',m.membership_status,
      'membership_expires',m.membership_expires),'replayed',true);
  end if;
  select * into m from public.commander_members where id=p_member and venue_id=p_venue for update;
  if not found then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  if m.membership_status in ('suspended','banned') then
    raise exception using errcode='22023',message='This Member Card Is Restricted';
  end if;
  select * into plan from public.commander_membership_plans where venue_id=p_venue and id=p_plan and is_active for share;
  if not found then raise exception using errcode='22023',message='Membership Plan Is Unavailable At This Club'; end if;
  select s.room_open into room_open from public.commander_venue_settings s where s.venue_id=p_venue for share;
  if not found then raise exception using errcode='22023',message='Cage Settings Unavailable'; end if;
  if room_open is not true and exists(select from public.commander_day_closes where venue_id=p_venue and close_date=p_day) then
    raise exception using errcode='22023',message='Business Day Is Closed';
  end if;

  -- Match the displayed plan's pricing precedence and term, including custom tiers.
  case
    when plan.tier='daily' then price:=plan.price_daily; days:=1;
    when plan.tier='weekly' then price:=plan.price_weekly; days:=7;
    when plan.tier='monthly' then price:=plan.price_monthly; days:=30;
    when plan.tier='yearly' then price:=plan.price_yearly; days:=365;
    when plan.price_monthly is not null then price:=plan.price_monthly; days:=30;
    when plan.price_yearly is not null then price:=plan.price_yearly; days:=365;
    when plan.price_weekly is not null then price:=plan.price_weekly; days:=7;
    when plan.price_daily is not null then price:=plan.price_daily; days:=1;
    else price:=null;
  end case;
  if price is distinct from p_price or nullif(trim(plan.tier),'') is null then
    raise exception using errcode='22023',message='Membership Price Changed Or Is Unavailable. Refresh Pricing.';
  end if;
  expires := (timezone(p_timezone,now()) + make_interval(days=>days)) at time zone p_timezone;
  plan_name := coalesce(nullif(plan.name,''),initcap(plan.tier));
  update public.commander_members set membership_tier=plan.tier,membership_status='active',membership_expires=expires,
    updated_at=now(),last_edited_at=now(),last_edited_by=p_actor_name,last_edited_by_staff_id=p_actor
    where id=p_member and venue_id=p_venue returning cashier_membership_revision into revision;
  insert into public.commander_cash_transactions
    (venue_id,player_name,type,amount,chip_count,payment_method,processed_by,notes,idempotency_key)
  values (p_venue,trim(concat_ws(' ',m.first_name,m.last_name)),'membership',p_price,p_price,p_method,p_actor,
    format('Membership: %s (Expires %s) [MEMBER:%s]',plan_name,timezone(p_timezone,expires)::date,p_member),sale_key)
  returning * into tx;
  insert into public.commander_cashier_memberships
    (transaction_id,member_id,plan_id,plan_name,before_tier,before_status,before_expires,sold_expires,revision)
  values (tx.id,p_member,p_plan,plan_name,m.membership_tier,m.membership_status,m.membership_expires,expires,revision);
  return jsonb_build_object('transaction',to_jsonb(tx),'member_id',p_member,'plan_name',plan_name,'expires_at',expires,
    'membership',jsonb_build_object('membership_tier',plan.tier,'membership_status','active','membership_expires',expires),'replayed',false);
end $$;

create function public.commander_void_membership_purchase(
  p_venue bigint,p_sale uuid,p_actor uuid,p_actor_name text,p_reason text,p_today date,p_original_day date
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  tx public.commander_cash_transactions%rowtype;
  m public.commander_members%rowtype;
  link public.commander_cashier_memberships%rowtype;
  reversal uuid;
  room_open boolean;
  replayed boolean;
begin
  if p_actor is null or p_today is null or p_original_day is null then
    raise exception using errcode='22023',message='Invalid Membership Void Request';
  end if;
  select * into tx from public.commander_cash_transactions where id=p_sale and venue_id=p_venue and type='membership' for update;
  if not found then raise exception using errcode='22023',message='Membership Sale Not Found At This Club'; end if;
  select * into link from public.commander_cashier_memberships where transaction_id=p_sale;
  if not found then
    raise exception using errcode='22023',message='The Original Receipt Has No Verified Prior Membership State. No Refund Was Posted.';
  end if;
  select * into m from public.commander_members where id=link.member_id and venue_id=p_venue for update;
  replayed := link.void_transaction_id is not null;
  if not replayed then
    if tx.voided_at is not null then raise exception using errcode='22023',message='Transaction Already Voided'; end if;
    if m.id is null or m.cashier_membership_revision is distinct from link.revision then
      raise exception using errcode='22023',message='The Membership Changed After This Sale. No Refund Was Posted.';
    end if;
    select s.room_open into room_open from public.commander_venue_settings s where s.venue_id=p_venue for share;
    if not found then raise exception using errcode='22023',message='Cage Settings Unavailable'; end if;
    if exists(select from public.commander_day_closes where venue_id=p_venue and
      ((close_date=p_today and room_open is not true) or (close_date=p_original_day and (p_original_day<>p_today or room_open is not true)))) then
      raise exception using errcode='22023',message='Business Day Is Closed';
    end if;
    update public.commander_members set membership_tier=link.before_tier,membership_status=link.before_status,
      membership_expires=link.before_expires,updated_at=now(),last_edited_at=now(),
      last_edited_by=p_actor_name,last_edited_by_staff_id=p_actor
      where id=link.member_id and venue_id=p_venue returning * into m;
    update public.commander_cash_transactions set voided_at=now(),voided_by=p_actor,void_reason=p_reason
      where id=p_sale and venue_id=p_venue returning * into tx;
    insert into public.commander_cash_transactions
      (venue_id,player_name,type,amount,chip_count,payment_method,processed_by,notes,idempotency_key)
      values (p_venue,tx.player_name,'void',tx.amount,tx.amount,tx.payment_method,p_actor,
        format('VOID - TX #%s: %s',tx.id,tx.notes),'cashier:'||p_venue||':void_audit_'||tx.id)
      returning id into reversal;
    update public.commander_cashier_memberships set void_transaction_id=reversal where transaction_id=p_sale;
  end if;
  return jsonb_build_object('transaction',to_jsonb(tx),'member_id',link.member_id,
    'membership',jsonb_build_object('membership_tier',m.membership_tier,'membership_status',m.membership_status,
    'membership_expires',m.membership_expires),'replayed',replayed);
end $$;
revoke all on function public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text) from public,anon,authenticated;
grant execute on function public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text) to service_role;
revoke all on function public.commander_void_membership_purchase(bigint,uuid,uuid,text,text,date,date) from public,anon,authenticated;
grant execute on function public.commander_void_membership_purchase(bigint,uuid,uuid,text,text,date,date) to service_role;
