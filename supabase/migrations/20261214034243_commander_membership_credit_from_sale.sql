-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_cashier_memberships' AND column_name='term_start') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_cashier_memberships' AND column_name='term_days') AND position('term_days' in pg_get_functiondef(to_regprocedure('public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text,text,boolean)'))) > 0 AND position('commander_membership_plan_term(last_plan)' in pg_get_functiondef(to_regprocedure('public.commander_membership_price(bigint,uuid,uuid,text,text,boolean,boolean)'))) = 0 AND position('membership_hold:' in pg_get_functiondef(to_regprocedure('public.commander_membership_hold_start(bigint,uuid,integer,text,uuid,text,uuid)'))) > 0 AND has_function_privilege('service_role',to_regprocedure('public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text,text,boolean)'),'EXECUTE') AND NOT has_function_privilege('service_role',to_regprocedure('public.commander_membership_price(bigint,uuid,uuid,text,text,boolean,boolean)'),'EXECUTE')
-- Membership lifecycle follow-up (2026-12-14), from the independent review of #617.
--
-- 1. The plan-change credit now reads the term from the sale itself. Each
--    sale records term_start and term_days; the unused share is
--    (sold_expires - max(now, term_start)) / term, capped at what was paid.
--    Before this, the term came from the previous plan's CURRENT settings, so
--    a manager editing that plan's prices (for example adding a monthly price
--    to a yearly-only custom tier) could turn a 30-day remainder into a full
--    credit. Legacy sales with no recorded term use sold_expires - sale time,
--    which is the term they were sold with (purchases before 20261214033649
--    always started at the sale).
-- 2. Hold and guest pass replays take a per-operation advisory lock, so two
--    copies of one request return a clean replay instead of a key conflict.
-- 3. When two active plans share a tier, a guest pass uses the smaller allowance.

begin;
set local lock_timeout = '5s';

alter table public.commander_cashier_memberships
  add column if not exists term_start timestamptz,
  add column if not exists term_days integer check (term_days is null or term_days > 0);

create or replace function public.commander_membership_price(
  p_venue bigint, p_member uuid, p_plan uuid, p_promo_code text, p_timezone text, p_lock boolean, p_with_credit boolean)
returns jsonb
language plpgsql
set search_path to 'pg_catalog', 'public'
as $function$
declare
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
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
  term_start timestamptz;
  term_s numeric;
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
    -- The sale that set the current expiry, if it is still standing. Its term
    -- comes from the sale itself (term_start/term_days recorded at purchase),
    -- never from the plan's current settings, which a manager can edit.
    select tx.amount, coalesce(l.term_start, tx.created_at), l.term_days into paid, term_start, last_days
      from public.commander_cashier_memberships l
      join public.commander_cash_transactions tx on tx.id=l.transaction_id
     where l.member_id=p_member and tx.venue_id=p_venue and tx.voided_at is null
       and l.void_transaction_id is null and l.sold_expires=m.membership_expires
     order by tx.created_at desc limit 1;
    if found and paid > 0 then
      term_s := coalesce(last_days*86400.0, extract(epoch from (m.membership_expires - term_start)));
      if term_s > 0 then
        remaining_s := least(term_s, extract(epoch from (m.membership_expires - greatest(now(), term_start))));
        credit := round(paid * greatest(0, remaining_s) / term_s, 2);
        credit := least(credit, paid, list_price);
        kind := 'upgrade';
      end if;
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

create or replace function public.commander_purchase_membership(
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
     list_price,upgrade_credit,promo_code_id,promo_discount,sale_kind,term_start,term_days)
  values (tx.id,p_member,p_plan,plan_name,m.membership_tier,m.membership_status,m.membership_expires,expires,revision,
     (q->>'list_price')::numeric,(q->>'upgrade_credit')::numeric,(q->>'promo_code_id')::uuid,(q->>'promo_discount')::numeric,q->>'kind',
     (q->>'starts_at')::timestamptz,(q->>'term_days')::integer);
  if q->>'promo_code_id' is not null then
    insert into public.commander_membership_promo_redemptions(promo_code_id,venue_id,member_id,transaction_id,discount)
      values ((q->>'promo_code_id')::uuid,p_venue,p_member,tx.id,(q->>'promo_discount')::numeric);
  end if;
  return jsonb_build_object('transaction',to_jsonb(tx),'member_id',p_member,'plan_name',plan_name,'expires_at',expires,
    'membership',jsonb_build_object('membership_tier',plan.tier,'membership_status','active','membership_expires',expires),
    'list_price',(q->>'list_price')::numeric,'upgrade_credit',(q->>'upgrade_credit')::numeric,
    'promo_discount',(q->>'promo_discount')::numeric,'sale_kind',q->>'kind','replayed',false);
end $function$;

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
  perform pg_advisory_xact_lock(hashtextextended('membership_hold:'||p_operation,0));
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
  perform pg_advisory_xact_lock(hashtextextended('guest_pass:'||p_operation,0));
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
  -- Two active plans on one tier: the smaller allowance applies.
  select * into plan from public.commander_membership_plans where venue_id=p_venue and lower(tier)=lower(m.membership_tier) and is_active
   order by coalesce(guest_passes_per_month,0) asc, id limit 1;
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

revoke all on function public.commander_membership_price(bigint,uuid,uuid,text,text,boolean,boolean) from public, anon, authenticated, service_role;
revoke all on function public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text,text,boolean) from public, anon, authenticated;
revoke all on function public.commander_membership_hold_start(bigint,uuid,integer,text,uuid,text,uuid) from public, anon, authenticated;
revoke all on function public.commander_guest_pass_redeem(bigint,uuid,text,uuid,text,uuid,text) from public, anon, authenticated;
grant execute on function public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text,text,boolean) to service_role;
grant execute on function public.commander_membership_hold_start(bigint,uuid,integer,text,uuid,text,uuid) to service_role;
grant execute on function public.commander_guest_pass_redeem(bigint,uuid,text,uuid,text,uuid,text) to service_role;

commit;
