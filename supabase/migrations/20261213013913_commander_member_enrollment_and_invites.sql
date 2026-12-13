-- @live-proof: EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='commander_member_invites') AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_member_invites'::regclass) AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='commander_enroll_member_with_payment')
--
-- Atomic paid member enrollment + Smarter.Poker member signup invites (2026-12-13).
-- Adds only: no existing row or function is altered, and no FK lock is taken on public.profiles.
BEGIN;
set local lock_timeout = '2s';

create table if not exists public.commander_member_invites (
  id uuid primary key default gen_random_uuid(),
  venue_id integer not null references public.poker_venues(id) on delete cascade,
  member_id uuid not null references public.commander_members(id) on delete cascade,
  email text not null,
  token_hash text not null unique,
  invited_by_staff_id uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days'),
  claimed_at timestamptz,
  claimed_by_user_id uuid
);

create index if not exists idx_commander_member_invites_member_id
  on public.commander_member_invites (member_id);

create index if not exists idx_commander_member_invites_open_email
  on public.commander_member_invites (lower(email))
  where claimed_at is null;

alter table public.commander_member_invites enable row level security;
revoke all on public.commander_member_invites from public, anon, authenticated, service_role;
grant select, insert, update on public.commander_member_invites to service_role;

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
  sale_key text := 'cashier:' || p_venue || ':membership_' || p_operation;
  price numeric;
  days integer;
  expires timestamptz;
  plan_name text;
  room_open boolean;
  v_first_name text;
  v_last_name text;
  v_member_number text;
  v_qr_code text;
  v_email text;
  v_phone text;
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
  if lower(coalesce(plan.tier, '')) in ('standard', 'gold', 'platinum', 'vip') then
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
    when plan.tier = 'daily' then price := plan.price_daily; days := 1;
    when plan.tier = 'weekly' then price := plan.price_weekly; days := 7;
    when plan.tier = 'monthly' then price := plan.price_monthly; days := 30;
    when plan.tier = 'yearly' then price := plan.price_yearly; days := 365;
    when plan.price_monthly is not null then price := plan.price_monthly; days := 30;
    when plan.price_yearly is not null then price := plan.price_yearly; days := 365;
    when plan.price_weekly is not null then price := plan.price_weekly; days := 7;
    when plan.price_daily is not null then price := plan.price_daily; days := 1;
    else price := null;
  end case;

  if price is null or price <= 0 or price is distinct from p_price or nullif(trim(plan.tier), '') is null then
    raise exception using errcode = '22023', message = 'Membership Price Changed Or Is Unavailable. Refresh Pricing.';
  end if;

  expires := (timezone(p_timezone, now()) + make_interval(days => days)) at time zone p_timezone;
  plan_name := coalesce(nullif(plan.name, ''), initcap(plan.tier));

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
    plan.tier,
    'active',
    expires,
    true,
    expires,
    nullif(trim(coalesce(p_member->>'notes', '')), ''),
    coalesce(nullif(trim(coalesce(p_member->>'member_type', '')), ''), 'player'),
    nullif(trim(coalesce(p_member->>'user_id', '')), '')::uuid,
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
      'membership_tier', plan.tier,
      'membership_status', 'active',
      'membership_expires', expires
    ),
    'replayed', false
  );
end $$;

revoke all on function public.commander_enroll_member_with_payment(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text) from public, anon, authenticated;
grant execute on function public.commander_enroll_member_with_payment(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text) to service_role;

COMMIT;
