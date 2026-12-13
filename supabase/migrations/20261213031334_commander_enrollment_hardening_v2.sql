-- @live-proof: EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='commander_find_profile_by_email') AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='commander_void_membership_purchase' AND pg_get_functiondef(p.oid) LIKE '%membership_active =%')
--
-- Hardens paid member enrollment & Smarter.Poker account auto-linking (2026-12-13):
--   1. Adds service_role-only commander_find_profile_by_email(text) checking both
--      public.profiles.email AND auth.users.email (excluding AI horses) so ~40% of
--      existing Smarter.Poker users whose profiles.email is NULL still auto-link.
--   2. Hardens commander_enroll_member_with_payment case-insensitive plan.tier and
--      idempotent replay across suppressed phones and post-attempt-1 signups.
--   3. Hardens commander_void_membership_purchase to also reset membership_active
--      and membership_expires_at when voiding an enrollment receipt.
BEGIN;
set local lock_timeout = '2s';

create or replace function public.commander_find_profile_by_email(
  p_email text
) returns table (
  id uuid,
  username text,
  display_name text,
  full_name text,
  first_name text,
  last_name text,
  avatar_url text,
  birthday date,
  birth_year integer
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_email text := lower(nullif(trim(coalesce(p_email, '')), ''));
begin
  if v_email is null then
    return;
  end if;

  return query
  select p.id, p.username, p.display_name, p.full_name, p.first_name, p.last_name,
         p.avatar_url, p.birthday, p.birth_year
  from public.profiles p
  where lower(trim(coalesce(p.email, ''))) = v_email
    and coalesce(p.is_horse, false) = false
  order by p.created_at asc nulls last
  limit 1;

  if found then
    return;
  end if;

  return query
  select p.id, p.username, p.display_name, p.full_name, p.first_name, p.last_name,
         p.avatar_url, p.birthday, p.birth_year
  from auth.users u
  join public.profiles p on p.id = u.id
  where lower(trim(coalesce(u.email, ''))) = v_email
    and coalesce(p.is_horse, false) = false
  order by u.created_at asc nulls last
  limit 1;
end $$;

revoke all on function public.commander_find_profile_by_email(text) from public, anon, authenticated;
grant execute on function public.commander_find_profile_by_email(text) to service_role;

create or replace function public.commander_enroll_member_with_payment(
  p_venue bigint,
  p_member jsonb,
  p_plan uuid,
  p_price numeric,
  p_method text,
  p_actor uuid,
  p_actor_name text,
  p_operation uuid,
  p_day date,
  p_timezone text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  m public.commander_members%rowtype;
  plan public.commander_membership_plans%rowtype;
  tx public.commander_cash_transactions%rowtype;
  link public.commander_cashier_memberships%rowtype;
  sale_key text := 'cashier:' || p_venue || ':enroll_' || p_operation;
  price numeric;
  days integer;
  expires timestamptz;
  plan_name text;
  plan_tier text;
  room_open boolean;
  v_first_name text;
  v_last_name text;
  v_member_number text;
  v_qr_code text;
  v_email text;
  v_phone text;
  v_user_id uuid;
  v_phone_matches boolean;
  v_user_matches boolean;
begin
  if p_venue is null or p_member is null or p_plan is null or p_actor is null or p_operation is null or p_day is null or
     p_price is null or p_price <= 0 or p_price > 1000000 or p_price <> round(p_price, 2) or
     nullif(trim(p_method), '') is null or nullif(trim(p_timezone), '') is null then
    raise exception using errcode = '22023', message = 'Invalid Membership Enrollment Payment';
  end if;

  v_first_name := nullif(trim(coalesce(p_member->>'first_name', '')), '');
  v_last_name := nullif(trim(coalesce(p_member->>'last_name', '')), '');
  v_member_number := nullif(trim(coalesce(p_member->>'member_number', '')), '');
  v_qr_code := nullif(trim(coalesce(p_member->>'qr_code', '')), '');
  v_email := nullif(trim(coalesce(p_member->>'email', '')), '');
  v_phone := nullif(trim(coalesce(p_member->>'phone', '')), '');
  v_user_id := nullif(trim(coalesce(p_member->>'user_id', '')), '')::uuid;

  if v_first_name is null or v_last_name is null or v_member_number is null or v_qr_code is null or v_email is null or v_phone is null then
    raise exception using errcode = '22023', message = 'First Name, Last Name, Email, And Phone Are Required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(sale_key, 0));

  select * into tx from public.commander_cash_transactions where venue_id = p_venue and idempotency_key = sale_key;
  if found then
    select * into link from public.commander_cashier_memberships where transaction_id = tx.id;
    if not found or link.plan_id is distinct from p_plan
       or tx.amount is distinct from p_price or tx.payment_method is distinct from p_method
       or tx.processed_by is distinct from p_actor then
      raise exception using errcode = '23505', message = 'The Purchase Key Belongs To Another Transaction';
    end if;
    select * into m from public.commander_members where id = link.member_id and venue_id = p_venue;
    v_phone_matches := found and (
      trim(coalesce(m.phone, '')) = v_phone
      or (m.phone is null and public.fn_sms_number_is_suppressed(v_phone))
    );
    v_user_matches := found and (
      m.user_id is not distinct from v_user_id
      or (m.user_id is null and v_user_id is not null)
    );
    if not found
       or lower(trim(coalesce(m.first_name, ''))) is distinct from lower(v_first_name)
       or lower(trim(coalesce(m.last_name, ''))) is distinct from lower(v_last_name)
       or lower(trim(coalesce(m.email, ''))) is distinct from lower(v_email)
       or not v_phone_matches
       or not v_user_matches then
      raise exception using errcode = '23505', message = 'The Purchase Key Belongs To Another Transaction';
    end if;
    return jsonb_build_object(
      'member', to_jsonb(m),
      'transaction', to_jsonb(tx),
      'member_id', m.id,
      'plan_name', link.plan_name,
      'expires_at', link.sold_expires,
      'membership', jsonb_build_object(
        'membership_tier', m.membership_tier,
        'membership_status', m.membership_status,
        'membership_expires', m.membership_expires
      ),
      'replayed', true
    );
  end if;

  select * into plan from public.commander_membership_plans where venue_id = p_venue and id = p_plan and is_active for share;
  if not found then
    raise exception using errcode = '22023', message = 'Membership Plan Is Unavailable At This Club';
  end if;
  plan_tier := lower(trim(coalesce(plan.tier, '')));
  if plan_tier in ('standard', 'gold', 'platinum', 'vip') then
    raise exception using errcode = '22023', message = 'Earned Status Tiers Cannot Be Purchased As A Plan';
  end if;

  select s.room_open into room_open from public.commander_venue_settings s where s.venue_id = p_venue for share;
  if not found then
    raise exception using errcode = '22023', message = 'Cage Settings Unavailable';
  end if;
  if room_open is not true and exists(select from public.commander_day_closes where venue_id = p_venue and close_date = p_day) then
    raise exception using errcode = '22023', message = 'Business Day Is Closed';
  end if;

  case
    when plan_tier = 'daily' then price := plan.price_daily; days := 1;
    when plan_tier = 'weekly' then price := plan.price_weekly; days := 7;
    when plan_tier = 'monthly' then price := plan.price_monthly; days := 30;
    when plan_tier = 'yearly' then price := plan.price_yearly; days := 365;
    when plan.price_monthly is not null then price := plan.price_monthly; days := 30;
    when plan.price_yearly is not null then price := plan.price_yearly; days := 365;
    when plan.price_weekly is not null then price := plan.price_weekly; days := 7;
    when plan.price_daily is not null then price := plan.price_daily; days := 1;
    else price := null;
  end case;

  if price is null or price <= 0 or price is distinct from p_price or nullif(plan_tier, '') is null then
    raise exception using errcode = '22023', message = 'Membership Price Changed Or Is Unavailable. Refresh Pricing.';
  end if;

  expires := (timezone(p_timezone, now()) + make_interval(days => days)) at time zone p_timezone;
  plan_name := coalesce(nullif(plan.name, ''), initcap(plan_tier));

  insert into public.commander_members (
    venue_id,
    member_number,
    qr_code,
    first_name,
    last_name,
    email,
    phone,
    date_of_birth,
    id_type,
    id_number,
    id_state,
    id_expiry,
    photo_url,
    address,
    membership_tier,
    membership_status,
    membership_expires,
    membership_active,
    membership_expires_at,
    notes,
    member_type,
    user_id,
    created_by,
    last_edited_by,
    last_edited_by_staff_id,
    last_edited_at
  ) values (
    p_venue::integer,
    v_member_number,
    v_qr_code,
    v_first_name,
    v_last_name,
    v_email,
    v_phone,
    nullif(trim(coalesce(p_member->>'date_of_birth', '')), '')::date,
    coalesce(nullif(trim(coalesce(p_member->>'id_type', '')), ''), 'drivers_license'),
    nullif(trim(coalesce(p_member->>'id_number', '')), ''),
    nullif(trim(coalesce(p_member->>'id_state', '')), ''),
    nullif(trim(coalesce(p_member->>'id_expiry', '')), '')::date,
    nullif(trim(coalesce(p_member->>'photo_url', '')), ''),
    case when p_member ? 'address' and jsonb_typeof(p_member->'address') = 'object' then p_member->'address' else null end,
    plan_tier,
    'active',
    expires,
    true,
    expires,
    nullif(trim(coalesce(p_member->>'notes', '')), ''),
    coalesce(nullif(trim(coalesce(p_member->>'member_type', '')), ''), 'player'),
    v_user_id,
    nullif(trim(coalesce(p_member->>'created_by', '')), '')::uuid,
    nullif(trim(coalesce(p_actor_name, '')), ''),
    p_actor,
    now()
  )
  returning * into m;

  insert into public.commander_cash_transactions (
    venue_id,
    player_name,
    type,
    amount,
    chip_count,
    payment_method,
    processed_by,
    notes,
    idempotency_key
  ) values (
    p_venue,
    trim(concat_ws(' ', m.first_name, m.last_name)),
    'membership',
    p_price,
    p_price,
    p_method,
    p_actor,
    format('Membership: %s (Expires %s) [MEMBER:%s]', plan_name, timezone(p_timezone, expires)::date, m.id),
    sale_key
  )
  returning * into tx;

  insert into public.commander_cashier_memberships (
    transaction_id,
    member_id,
    plan_id,
    plan_name,
    before_tier,
    before_status,
    before_expires,
    sold_expires,
    revision
  ) values (
    tx.id,
    m.id,
    p_plan,
    plan_name,
    'standard',
    'expired',
    null,
    expires,
    m.cashier_membership_revision
  );

  return jsonb_build_object(
    'member', to_jsonb(m),
    'transaction', to_jsonb(tx),
    'member_id', m.id,
    'plan_name', plan_name,
    'expires_at', expires,
    'membership', jsonb_build_object(
      'membership_tier', plan_tier,
      'membership_status', 'active',
      'membership_expires', expires
    ),
    'replayed', false
  );
end $$;

revoke all on function public.commander_enroll_member_with_payment(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text) from public, anon, authenticated;
grant execute on function public.commander_enroll_member_with_payment(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text) to service_role;

create or replace function public.commander_void_membership_purchase(
  p_venue bigint,
  p_sale uuid,
  p_actor uuid,
  p_actor_name text,
  p_reason text,
  p_today date,
  p_original_day date
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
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
  end if;
  return jsonb_build_object('transaction',to_jsonb(tx),'member_id',link.member_id,
    'membership',jsonb_build_object('membership_tier',m.membership_tier,'membership_status',m.membership_status,
    'membership_expires',m.membership_expires),'replayed',replayed);
end $$;

revoke all on function public.commander_void_membership_purchase(bigint, uuid, uuid, text, text, date, date) from public, anon, authenticated;
grant execute on function public.commander_void_membership_purchase(bigint, uuid, uuid, text, text, date, date) to service_role;

COMMIT;
