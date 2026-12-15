-- @live-proof: to_regclass('public.commander_membership_holds') IS NOT NULL AND to_regclass('public.commander_membership_promo_codes') IS NOT NULL AND to_regclass('public.commander_membership_promo_redemptions') IS NOT NULL AND to_regclass('public.commander_guest_pass_uses') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_membership_holds'::regclass) AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_membership_promo_codes'::regclass) AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_membership_promo_redemptions'::regclass) AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_guest_pass_uses'::regclass) AND NOT has_table_privilege('anon','public.commander_membership_promo_codes','SELECT') AND NOT has_table_privilege('authenticated','public.commander_membership_holds','SELECT') AND to_regprocedure('public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text,text,boolean)') IS NOT NULL AND to_regprocedure('public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text)') IS NULL AND has_function_privilege('service_role',to_regprocedure('public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text,text,boolean)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text,text,boolean)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_membership_quote(bigint,uuid,uuid,text,text)'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_membership_quote(bigint,uuid,uuid,text,text)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_membership_hold_start(bigint,uuid,integer,text,uuid,text,uuid)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_membership_hold_end(bigint,uuid,uuid,text)'),'EXECUTE') AND has_function_privilege('service_role',to_regprocedure('public.commander_guest_pass_redeem(bigint,uuid,text,uuid,text,uuid,text)'),'EXECUTE') AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_guest_pass_redeem(bigint,uuid,text,uuid,text,uuid,text)'),'EXECUTE') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_cashier_memberships' AND column_name='upgrade_credit')
-- Club Commander Phase 3 / Phase 2: membership lifecycle (2026-12-14).
--
-- 1. Renewing the same plan early keeps the days left: the new term starts at
--    the current expiry, not now.
-- 2. Changing plans while a paid term is running credits the unused part of
--    that term against the new plan. The credit is the amount actually paid on
--    the sale that set the current expiry, times the unused share of that
--    sale's own term, so a grandfathered or discounted price is credited at
--    what the player paid and older stacked days are never double credited.
-- 3. Membership promo codes (percent off, amount off, fixed price), optional
--    plan restriction, first-purchase-only, total cap, per-member cap and a
--    date window. A redemption is tied to its receipt and released by a void.
-- 4. Membership freeze / vacation hold: pushes the expiry out by the held
--    days with an audit row; ending early takes the unused days back.
--    At most 90 held days in any trailing 365 days.
-- 5. Guest passes: a paid plan's guest_passes_per_month, counted per calendar
--    month in the club's time zone, redeemed once per operation id.
--
-- The quote and the purchase share one pricing function, so the cashier sees
-- exactly the price the database will accept. Additive except for the
-- purchase RPC, which gains trailing p_promo_code and p_apply_credit (defaults null/false): existing
-- named-argument callers are unchanged. The upgrade credit applies only
-- when the caller passes p_apply_credit (the desk that shows the quote), so a
-- desk still on the old screen keeps selling plan changes at list price.

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------- tables

create table if not exists public.commander_membership_holds (
  id uuid primary key default gen_random_uuid(),
  venue_id bigint not null,
  member_id uuid not null,
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  days integer not null check (days between 1 and 90),
  reason text not null default '' check (char_length(reason) <= 200),
  expires_before timestamptz not null,
  expires_after timestamptz not null,
  created_by uuid not null,
  created_by_name text not null default '',
  operation_id uuid not null unique,
  ended_early_at timestamptz,
  ended_by uuid,
  days_returned integer check (days_returned is null or days_returned >= 0),
  created_at timestamptz not null default now()
);
create index if not exists idx_commander_membership_holds_member
  on public.commander_membership_holds (venue_id, member_id, ends_at desc);

create table if not exists public.commander_membership_promo_codes (
  id uuid primary key default gen_random_uuid(),
  venue_id bigint not null,
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9-]{2,23}$'),
  label text not null default '' check (char_length(label) <= 80),
  kind text not null check (kind in ('percent','amount','price')),
  value numeric not null check (value >= 0 and value <= 1000000 and value = round(value,2)),
  plan_id uuid,
  first_purchase_only boolean not null default false,
  max_redemptions integer check (max_redemptions is null or max_redemptions > 0),
  per_member_limit integer not null default 1 check (per_member_limit > 0),
  starts_at timestamptz,
  ends_at timestamptz,
  is_active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint commander_membership_promo_percent_range check (kind <> 'percent' or (value > 0 and value <= 100)),
  constraint commander_membership_promo_window check (starts_at is null or ends_at is null or ends_at > starts_at),
  unique (venue_id, code)
);

create table if not exists public.commander_membership_promo_redemptions (
  id uuid primary key default gen_random_uuid(),
  promo_code_id uuid not null references public.commander_membership_promo_codes(id),
  venue_id bigint not null,
  member_id uuid not null,
  transaction_id uuid not null unique,
  discount numeric not null check (discount >= 0),
  voided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_commander_membership_promo_redemptions_code
  on public.commander_membership_promo_redemptions (promo_code_id) where voided_at is null;

create table if not exists public.commander_guest_pass_uses (
  id uuid primary key default gen_random_uuid(),
  venue_id bigint not null,
  member_id uuid not null,
  guest_name text not null check (char_length(guest_name) between 1 and 80),
  plan_tier text not null,
  month_key text not null,
  used_by uuid not null,
  used_by_name text not null default '',
  operation_id uuid not null unique,
  voided_at timestamptz,
  used_at timestamptz not null default now()
);
create index if not exists idx_commander_guest_pass_uses_member_month
  on public.commander_guest_pass_uses (venue_id, member_id, month_key) where voided_at is null;

alter table public.commander_cashier_memberships
  add column if not exists list_price numeric,
  add column if not exists upgrade_credit numeric not null default 0,
  add column if not exists promo_code_id uuid,
  add column if not exists promo_discount numeric not null default 0,
  add column if not exists sale_kind text;

alter table public.commander_membership_holds enable row level security;
alter table public.commander_membership_promo_codes enable row level security;
alter table public.commander_membership_promo_redemptions enable row level security;
alter table public.commander_guest_pass_uses enable row level security;
revoke all on public.commander_membership_holds, public.commander_membership_promo_codes,
  public.commander_membership_promo_redemptions, public.commander_guest_pass_uses
  from public, anon, authenticated, service_role;
grant select, insert, update on public.commander_membership_holds, public.commander_membership_promo_codes,
  public.commander_membership_promo_redemptions, public.commander_guest_pass_uses to service_role;

-- ---------------------------------------------------------------- pricing

create or replace function public.commander_membership_plan_term(p_plan public.commander_membership_plans)
returns table(price numeric, days integer)
language sql immutable
set search_path to 'pg_catalog', 'public'
as $$
  select
    case
      when p_plan.tier='daily' then p_plan.price_daily
      when p_plan.tier='weekly' then p_plan.price_weekly
      when p_plan.tier='monthly' then p_plan.price_monthly
      when p_plan.tier='yearly' then p_plan.price_yearly
      when p_plan.price_monthly is not null then p_plan.price_monthly
      when p_plan.price_yearly is not null then p_plan.price_yearly
      when p_plan.price_weekly is not null then p_plan.price_weekly
      else p_plan.price_daily
    end,
    case
      when p_plan.tier='daily' then 1
      when p_plan.tier='weekly' then 7
      when p_plan.tier='monthly' then 30
      when p_plan.tier='yearly' then 365
      when p_plan.price_monthly is not null then 30
      when p_plan.price_yearly is not null then 365
      when p_plan.price_weekly is not null then 7
      else 1
    end
$$;

-- One pricing authority for quote and purchase. p_lock takes the promo row
-- FOR UPDATE so the redemption cap cannot be raced. Not SECURITY DEFINER and
-- not granted to anyone: only the definer quote and purchase functions call it.
create or replace function public.commander_membership_price(
  p_venue bigint, p_member uuid, p_plan uuid, p_promo_code text, p_timezone text, p_lock boolean, p_with_credit boolean)
returns jsonb
language plpgsql
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  last_plan public.commander_membership_plans%rowtype;
  promo public.commander_membership_promo_codes%rowtype;
  list_price numeric;
  term_days integer;
  last_days integer;
  kind text := 'new';
  starts timestamptz := now();
  expires timestamptz;
  credit numeric := 0;
  discount numeric := 0;
  final numeric;
  paid numeric;
  sold_at timestamptz;
  last_plan_id uuid;
  remaining_s numeric;
  v_code text := upper(nullif(trim(coalesce(p_promo_code,'')),''));
  used integer;
  used_by_member integer;
  v_active boolean;
begin
  if p_member is null or p_plan is null or nullif(trim(coalesce(p_timezone,'')),'') is null then
    raise exception using errcode='22023',message='Invalid Membership Quote';
  end if;
  select * into m from public.commander_members where id=p_member and venue_id=p_venue;
  if not found then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  select * into plan from public.commander_membership_plans where venue_id=p_venue and id=p_plan and is_active;
  if not found then raise exception using errcode='22023',message='Membership Plan Is Unavailable At This Club'; end if;
  select t.price, t.days into list_price, term_days from public.commander_membership_plan_term(plan) t;
  if list_price is null or nullif(trim(plan.tier),'') is null then
    raise exception using errcode='22023',message='Membership Price Changed Or Is Unavailable. Refresh Pricing.';
  end if;

  v_active := m.membership_status='active' and m.membership_expires is not null and m.membership_expires > now()
    and nullif(trim(coalesce(m.membership_tier,'')),'') is not null;

  if v_active and lower(m.membership_tier)=lower(plan.tier) then
    kind := 'renewal';
    starts := m.membership_expires;
  elsif v_active and p_with_credit then
    kind := 'change';
    -- The sale that set the current expiry, if it is still standing.
    select tx.amount, tx.created_at, l.plan_id into paid, sold_at, last_plan_id
      from public.commander_cashier_memberships l
      join public.commander_cash_transactions tx on tx.id=l.transaction_id
     where l.member_id=p_member and tx.venue_id=p_venue and tx.voided_at is null
       and l.void_transaction_id is null and l.sold_expires=m.membership_expires
     order by tx.created_at desc limit 1;
    if found and paid > 0 then
      select * into last_plan from public.commander_membership_plans where id=last_plan_id and venue_id=p_venue;
      if found then
        select t.days into last_days from public.commander_membership_plan_term(last_plan) t;
      end if;
      last_days := coalesce(last_days, greatest(1, ceil(extract(epoch from (m.membership_expires - sold_at))/86400)::integer));
      remaining_s := least(extract(epoch from (m.membership_expires - now())), last_days*86400.0);
      credit := round(paid * greatest(0, remaining_s) / (last_days*86400.0), 2);
      credit := least(credit, list_price);
      kind := 'upgrade';
    end if;
  end if;
  expires := (timezone(p_timezone, starts) + make_interval(days=>term_days)) at time zone p_timezone;

  if v_code is not null then
    if p_lock then
      select * into promo from public.commander_membership_promo_codes
        where venue_id=p_venue and commander_membership_promo_codes.code=v_code for update;
    else
      select * into promo from public.commander_membership_promo_codes
        where venue_id=p_venue and commander_membership_promo_codes.code=v_code;
    end if;
    if not found or not promo.is_active then
      raise exception using errcode='22023',message='Promo Code Not Found';
    end if;
    if (promo.starts_at is not null and now() < promo.starts_at) or (promo.ends_at is not null and now() >= promo.ends_at) then
      raise exception using errcode='22023',message='Promo Code Is Not Active Right Now';
    end if;
    if promo.plan_id is not null and promo.plan_id <> p_plan then
      raise exception using errcode='22023',message='Promo Code Does Not Apply To This Plan';
    end if;
    if promo.first_purchase_only and exists(
      select 1 from public.commander_cashier_memberships l
        join public.commander_cash_transactions tx on tx.id=l.transaction_id
       where l.member_id=p_member and tx.venue_id=p_venue and tx.voided_at is null) then
      raise exception using errcode='22023',message='Promo Code Is For A First Membership Only';
    end if;
    select count(*), count(*) filter (where member_id=p_member) into used, used_by_member
      from public.commander_membership_promo_redemptions where promo_code_id=promo.id and voided_at is null;
    if promo.max_redemptions is not null and used >= promo.max_redemptions then
      raise exception using errcode='22023',message='Promo Code Has Been Fully Redeemed';
    end if;
    if used_by_member >= promo.per_member_limit then
      raise exception using errcode='22023',message='This Member Already Used This Promo Code';
    end if;
    discount := case promo.kind
      when 'percent' then round(list_price * promo.value / 100, 2)
      when 'amount' then least(promo.value, list_price)
      else greatest(0, list_price - promo.value) end;
  end if;

  final := greatest(0, round(list_price - discount - credit, 2));
  -- A discount never stacks past the price: credit absorbs what is left.
  credit := least(credit, greatest(0, list_price - discount));

  return jsonb_build_object(
    'kind', kind, 'plan_id', plan.id, 'plan_name', coalesce(nullif(plan.name,''), initcap(plan.tier)),
    'tier', plan.tier, 'term_days', term_days, 'list_price', list_price,
    'upgrade_credit', credit, 'promo_discount', discount, 'final_price', final,
    'promo_code_id', case when v_code is null then null else promo.id end,
    'promo_code', case when v_code is null then null else promo.code end,
    'promo_label', case when v_code is null then null else nullif(promo.label,'') end,
    'starts_at', starts, 'expires_at', expires,
    'current_tier', m.membership_tier, 'current_expires', m.membership_expires);
end $function$;

create or replace function public.commander_membership_quote(
  p_venue bigint, p_member uuid, p_plan uuid, p_promo_code text, p_timezone text)
returns jsonb
language sql
security definer
set search_path to 'pg_catalog', 'public'
as $$ select public.commander_membership_price(p_venue, p_member, p_plan, p_promo_code, p_timezone, false, true) $$;

-- ---------------------------------------------------------------- purchase

drop function if exists public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text);

create function public.commander_purchase_membership(
  p_venue bigint, p_member uuid, p_plan uuid, p_price numeric, p_method text, p_actor uuid,
  p_actor_name text, p_operation uuid, p_day date, p_timezone text, p_promo_code text default null,
  p_apply_credit boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  tx public.commander_cash_transactions%rowtype;
  link public.commander_cashier_memberships%rowtype;
  sale_key text := 'cashier:' || p_venue || ':membership_' || p_operation;
  q jsonb;
  expires timestamptz;
  plan_name text;
  room_open boolean;
  revision uuid;
  note text;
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
      'membership_expires',m.membership_expires),
      'list_price',link.list_price,'upgrade_credit',link.upgrade_credit,'promo_discount',link.promo_discount,
      'sale_kind',link.sale_kind,'replayed',true);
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

  q := public.commander_membership_price(p_venue, p_member, p_plan, p_promo_code, p_timezone, true, coalesce(p_apply_credit,false));
  if (q->>'final_price')::numeric is distinct from p_price then
    raise exception using errcode='22023',message='Membership Price Changed Or Is Unavailable. Refresh Pricing.';
  end if;
  expires := (q->>'expires_at')::timestamptz;
  plan_name := q->>'plan_name';
  note := format('Membership: %s (Expires %s)', plan_name, timezone(p_timezone,expires)::date);
  if q->>'kind' = 'renewal' then note := note || ' Early Renewal'; end if;
  if (q->>'upgrade_credit')::numeric > 0 then note := note || format(' Credit %s', q->>'upgrade_credit'); end if;
  if q->>'promo_code' is not null then note := note || format(' Promo %s -%s', q->>'promo_code', q->>'promo_discount'); end if;

  update public.commander_members set membership_tier=plan.tier,membership_status='active',membership_expires=expires,
    updated_at=now(),last_edited_at=now(),last_edited_by=p_actor_name,last_edited_by_staff_id=p_actor
    where id=p_member and venue_id=p_venue returning cashier_membership_revision into revision;
  insert into public.commander_cash_transactions
    (venue_id,player_name,type,amount,chip_count,payment_method,processed_by,notes,idempotency_key)
  values (p_venue,trim(concat_ws(' ',m.first_name,m.last_name)),'membership',p_price,p_price,p_method,p_actor,
    note || format(' [MEMBER:%s]',p_member),sale_key)
  returning * into tx;
  insert into public.commander_cashier_memberships
    (transaction_id,member_id,plan_id,plan_name,before_tier,before_status,before_expires,sold_expires,revision,
     list_price,upgrade_credit,promo_code_id,promo_discount,sale_kind)
  values (tx.id,p_member,p_plan,plan_name,m.membership_tier,m.membership_status,m.membership_expires,expires,revision,
     (q->>'list_price')::numeric,(q->>'upgrade_credit')::numeric,(q->>'promo_code_id')::uuid,(q->>'promo_discount')::numeric,q->>'kind');
  if q->>'promo_code_id' is not null then
    insert into public.commander_membership_promo_redemptions(promo_code_id,venue_id,member_id,transaction_id,discount)
      values ((q->>'promo_code_id')::uuid,p_venue,p_member,tx.id,(q->>'promo_discount')::numeric);
  end if;
  return jsonb_build_object('transaction',to_jsonb(tx),'member_id',p_member,'plan_name',plan_name,'expires_at',expires,
    'membership',jsonb_build_object('membership_tier',plan.tier,'membership_status','active','membership_expires',expires),
    'list_price',(q->>'list_price')::numeric,'upgrade_credit',(q->>'upgrade_credit')::numeric,
    'promo_discount',(q->>'promo_discount')::numeric,'sale_kind',q->>'kind','replayed',false);
end $function$;

-- ---------------------------------------------------------------- void releases the promo

create or replace function public.commander_void_membership_purchase(p_venue bigint, p_sale uuid, p_actor uuid, p_actor_name text, p_reason text, p_today date, p_original_day date)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public'
as $function$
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
    update public.commander_members
       set membership_tier = link.before_tier,
           membership_status = link.before_status,
           membership_expires = link.before_expires,
           membership_active = (link.before_status = 'active' and (link.before_expires is null or link.before_expires > now())),
           membership_expires_at = link.before_expires,
           updated_at = now(),
           last_edited_at = now(),
           last_edited_by = p_actor_name,
           last_edited_by_staff_id = p_actor
     where id = link.member_id and venue_id = p_venue
     returning * into m;
    update public.commander_cash_transactions set voided_at=now(),voided_by=p_actor,void_reason=p_reason
      where id=p_sale and venue_id=p_venue returning * into tx;
    insert into public.commander_cash_transactions
      (venue_id,player_name,type,amount,chip_count,payment_method,processed_by,notes,idempotency_key)
      values (p_venue,tx.player_name,'void',tx.amount,tx.amount,tx.payment_method,p_actor,
        format('VOID - TX #%s: %s',tx.id,tx.notes),'cashier:'||p_venue||':void_audit_'||tx.id)
      returning id into reversal;
    update public.commander_cashier_memberships set void_transaction_id=reversal where transaction_id=p_sale;
    update public.commander_membership_promo_redemptions set voided_at=now()
      where transaction_id=p_sale and voided_at is null;
  end if;
  return jsonb_build_object('transaction',to_jsonb(tx),'member_id',link.member_id,
    'membership',jsonb_build_object('membership_tier',m.membership_tier,'membership_status',m.membership_status,
    'membership_expires',m.membership_expires),'replayed',replayed);
end $function$;

-- ---------------------------------------------------------------- holds

create or replace function public.commander_membership_hold_start(
  p_venue bigint, p_member uuid, p_days integer, p_reason text, p_actor uuid, p_actor_name text, p_operation uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  h public.commander_membership_holds%rowtype;
  held integer;
  new_expires timestamptz;
begin
  if p_member is null or p_actor is null or p_operation is null or p_days is null or p_days < 1 or p_days > 90 then
    raise exception using errcode='22023',message='Hold Must Be 1 To 90 Days';
  end if;
  select * into h from public.commander_membership_holds where operation_id=p_operation;
  if found then
    if h.member_id <> p_member or h.venue_id <> p_venue or h.days <> p_days then
      raise exception using errcode='23505',message='The Hold Key Belongs To Another Request';
    end if;
    return jsonb_build_object('hold',to_jsonb(h),'membership_expires',h.expires_after,'replayed',true);
  end if;
  select * into m from public.commander_members where id=p_member and venue_id=p_venue for update;
  if not found then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  if m.membership_status <> 'active' or m.membership_expires is null or m.membership_expires <= now() then
    raise exception using errcode='22023',message='Only An Active Membership Can Be Put On Hold';
  end if;
  if exists(select 1 from public.commander_membership_holds where venue_id=p_venue and member_id=p_member
            and ended_early_at is null and ends_at > now()) then
    raise exception using errcode='22023',message='This Membership Is Already On Hold';
  end if;
  select coalesce(sum(days - coalesce(days_returned,0)),0) into held from public.commander_membership_holds
   where venue_id=p_venue and member_id=p_member and created_at > now() - interval '365 days';
  if held + p_days > 90 then
    raise exception using errcode='22023',message=format('Hold Limit Reached: %s Of 90 Days Used This Year', held);
  end if;
  new_expires := m.membership_expires + make_interval(days=>p_days);
  update public.commander_members set membership_expires=new_expires, updated_at=now(), last_edited_at=now(),
    last_edited_by=p_actor_name, last_edited_by_staff_id=p_actor
   where id=p_member and venue_id=p_venue;
  insert into public.commander_membership_holds(venue_id,member_id,starts_at,ends_at,days,reason,expires_before,expires_after,
      created_by,created_by_name,operation_id)
    values (p_venue,p_member,now(),now()+make_interval(days=>p_days),p_days,left(coalesce(trim(p_reason),''),200),
      m.membership_expires,new_expires,p_actor,coalesce(p_actor_name,''),p_operation)
    returning * into h;
  return jsonb_build_object('hold',to_jsonb(h),'membership_expires',new_expires,'replayed',false);
end $function$;

create or replace function public.commander_membership_hold_end(
  p_venue bigint, p_member uuid, p_actor uuid, p_actor_name text)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  h public.commander_membership_holds%rowtype;
  back integer;
  new_expires timestamptz;
begin
  if p_member is null or p_actor is null then
    raise exception using errcode='22023',message='Invalid Hold Request';
  end if;
  select * into m from public.commander_members where id=p_member and venue_id=p_venue for update;
  if not found then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  select * into h from public.commander_membership_holds where venue_id=p_venue and member_id=p_member
     and ended_early_at is null and ends_at > now() order by ends_at desc limit 1 for update;
  if not found then raise exception using errcode='22023',message='This Membership Is Not On Hold'; end if;
  back := floor(extract(epoch from (h.ends_at - now()))/86400)::integer;
  new_expires := greatest(now(), m.membership_expires - make_interval(days=>back));
  update public.commander_members set membership_expires=new_expires, updated_at=now(), last_edited_at=now(),
    last_edited_by=p_actor_name, last_edited_by_staff_id=p_actor
   where id=p_member and venue_id=p_venue;
  update public.commander_membership_holds set ended_early_at=now(), ended_by=p_actor, days_returned=back
   where id=h.id returning * into h;
  return jsonb_build_object('hold',to_jsonb(h),'membership_expires',new_expires,'days_returned',back);
end $function$;

-- ---------------------------------------------------------------- guest passes

create or replace function public.commander_guest_pass_redeem(
  p_venue bigint, p_member uuid, p_guest_name text, p_actor uuid, p_actor_name text, p_operation uuid, p_timezone text)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  u public.commander_guest_pass_uses%rowtype;
  month text;
  used integer;
  guest text := left(regexp_replace(trim(coalesce(p_guest_name,'')),'\s+',' ','g'),80);
begin
  if p_member is null or p_actor is null or p_operation is null or guest = '' or nullif(trim(coalesce(p_timezone,'')),'') is null then
    raise exception using errcode='22023',message='Enter The Guest Name';
  end if;
  select * into u from public.commander_guest_pass_uses where operation_id=p_operation;
  if found then
    if u.member_id <> p_member or u.venue_id <> p_venue then
      raise exception using errcode='23505',message='The Guest Pass Key Belongs To Another Request';
    end if;
    return jsonb_build_object('use',to_jsonb(u),'replayed',true);
  end if;
  select * into m from public.commander_members where id=p_member and venue_id=p_venue for update;
  if not found then raise exception using errcode='22023',message='Member Card Not Found At This Club'; end if;
  if m.membership_status <> 'active' or m.membership_expires is null or m.membership_expires <= now() then
    raise exception using errcode='22023',message='Guest Passes Need An Active Membership';
  end if;
  select * into plan from public.commander_membership_plans where venue_id=p_venue and lower(tier)=lower(m.membership_tier) and is_active;
  if not found or coalesce(plan.guest_passes_per_month,0) <= 0 then
    raise exception using errcode='22023',message='This Membership Has No Guest Passes';
  end if;
  month := to_char(timezone(p_timezone, now()), 'YYYY-MM');
  select count(*) into used from public.commander_guest_pass_uses
   where venue_id=p_venue and member_id=p_member and month_key=month and voided_at is null;
  if used >= plan.guest_passes_per_month then
    raise exception using errcode='22023',message='All Guest Passes For This Month Are Used';
  end if;
  insert into public.commander_guest_pass_uses(venue_id,member_id,guest_name,plan_tier,month_key,used_by,used_by_name,operation_id)
    values (p_venue,p_member,guest,plan.tier,month,p_actor,coalesce(p_actor_name,''),p_operation) returning * into u;
  return jsonb_build_object('use',to_jsonb(u),'remaining',plan.guest_passes_per_month-used-1,
    'allowance',plan.guest_passes_per_month,'replayed',false);
end $function$;

-- ---------------------------------------------------------------- privileges

revoke all on function public.commander_membership_plan_term(public.commander_membership_plans) from public, anon, authenticated;
revoke all on function public.commander_membership_price(bigint,uuid,uuid,text,text,boolean,boolean) from public, anon, authenticated, service_role;
revoke all on function public.commander_membership_quote(bigint,uuid,uuid,text,text) from public, anon, authenticated;
revoke all on function public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text,text,boolean) from public, anon, authenticated;
revoke all on function public.commander_void_membership_purchase(bigint,uuid,uuid,text,text,date,date) from public, anon, authenticated;
revoke all on function public.commander_membership_hold_start(bigint,uuid,integer,text,uuid,text,uuid) from public, anon, authenticated;
revoke all on function public.commander_membership_hold_end(bigint,uuid,uuid,text) from public, anon, authenticated;
revoke all on function public.commander_guest_pass_redeem(bigint,uuid,text,uuid,text,uuid,text) from public, anon, authenticated;
grant execute on function public.commander_membership_quote(bigint,uuid,uuid,text,text) to service_role;
grant execute on function public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text,text,boolean) to service_role;
grant execute on function public.commander_void_membership_purchase(bigint,uuid,uuid,text,text,date,date) to service_role;
grant execute on function public.commander_membership_hold_start(bigint,uuid,integer,text,uuid,text,uuid) to service_role;
grant execute on function public.commander_membership_hold_end(bigint,uuid,uuid,text) to service_role;
grant execute on function public.commander_guest_pass_redeem(bigint,uuid,text,uuid,text,uuid,text) to service_role;

commit;
