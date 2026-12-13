-- @live-proof: id_exception_approved_at on commander_members and atomic compliance writes in commander_enroll_member_with_payment (applied live 2026-12-13, version 20261213210450)
-- Atomic waiver & Supervisor ID-exception persistence inside commander_enroll_member_with_payment
-- plus composite cleanup indexes and CHECK constraints on public.commander_member_prefills.

SET LOCAL lock_timeout = '3s';

ALTER TABLE public.commander_members
  ADD COLUMN IF NOT EXISTS id_exception_approved_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_commander_member_prefills_venue_expires
  ON public.commander_member_prefills (venue_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_commander_member_prefills_venue_consumed
  ON public.commander_member_prefills (venue_id, consumed_at)
  WHERE consumed_at IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_member_prefills_code_format_chk'
      AND conrelid = 'public.commander_member_prefills'::regclass
  ) THEN
    ALTER TABLE public.commander_member_prefills
      ADD CONSTRAINT commander_member_prefills_code_format_chk
      CHECK (code ~ '^[A-HJ-NP-Z2-9]{6}$') NOT VALID;
    ALTER TABLE public.commander_member_prefills
      VALIDATE CONSTRAINT commander_member_prefills_code_format_chk;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_member_prefills_contact_nonempty_chk'
      AND conrelid = 'public.commander_member_prefills'::regclass
  ) THEN
    ALTER TABLE public.commander_member_prefills
      ADD CONSTRAINT commander_member_prefills_contact_nonempty_chk
      CHECK (length(trim(email)) > 0 AND length(trim(phone)) > 0) NOT VALID;
    ALTER TABLE public.commander_member_prefills
      VALIDATE CONSTRAINT commander_member_prefills_contact_nonempty_chk;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_member_prefills_expiry_window_chk'
      AND conrelid = 'public.commander_member_prefills'::regclass
  ) THEN
    ALTER TABLE public.commander_member_prefills
      ADD CONSTRAINT commander_member_prefills_expiry_window_chk
      CHECK (expires_at > created_at) NOT VALID;
    ALTER TABLE public.commander_member_prefills
      VALIDATE CONSTRAINT commander_member_prefills_expiry_window_chk;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.commander_enroll_member_with_payment(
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
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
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
BEGIN
  IF p_venue IS NULL OR p_member IS NULL OR p_plan IS NULL OR p_actor IS NULL OR p_operation IS NULL OR p_day IS NULL OR
     p_price IS NULL OR p_price <= 0 OR p_price > 1000000 OR p_price <> round(p_price, 2) OR
     nullif(trim(p_method), '') IS NULL OR nullif(trim(p_timezone), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Membership Enrollment Payment';
  END IF;

  v_first_name := nullif(trim(coalesce(p_member->>'first_name', '')), '');
  v_last_name := nullif(trim(coalesce(p_member->>'last_name', '')), '');
  v_member_number := nullif(trim(coalesce(p_member->>'member_number', '')), '');
  v_qr_code := nullif(trim(coalesce(p_member->>'qr_code', '')), '');
  v_email := nullif(trim(coalesce(p_member->>'email', '')), '');
  v_phone := nullif(trim(coalesce(p_member->>'phone', '')), '');
  v_user_id := nullif(trim(coalesce(p_member->>'user_id', '')), '')::uuid;

  IF v_first_name IS NULL OR v_last_name IS NULL OR v_member_number IS NULL OR v_qr_code IS NULL OR v_email IS NULL OR v_phone IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'First Name, Last Name, Email, And Phone Are Required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(sale_key, 0));

  SELECT * INTO tx FROM public.commander_cash_transactions WHERE venue_id = p_venue AND idempotency_key = sale_key;
  IF FOUND THEN
    SELECT * INTO link FROM public.commander_cashier_memberships WHERE transaction_id = tx.id;
    IF NOT FOUND OR link.plan_id IS DISTINCT FROM p_plan
       OR tx.amount IS DISTINCT FROM p_price OR tx.payment_method IS DISTINCT FROM p_method
       OR tx.processed_by IS DISTINCT FROM p_actor THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'The Purchase Key Belongs To Another Transaction';
    END IF;
    SELECT * INTO m FROM public.commander_members WHERE id = link.member_id AND venue_id = p_venue;
    v_phone_matches := FOUND AND (
      trim(coalesce(m.phone, '')) = v_phone
      OR (m.phone IS NULL AND public.fn_sms_number_is_suppressed(v_phone))
    );
    v_user_matches := FOUND AND (
      m.user_id IS NOT DISTINCT FROM v_user_id
      OR (m.user_id IS NULL AND v_user_id IS NOT NULL)
    );
    IF NOT FOUND
       OR lower(trim(coalesce(m.first_name, ''))) IS DISTINCT FROM lower(v_first_name)
       OR lower(trim(coalesce(m.last_name, ''))) IS DISTINCT FROM lower(v_last_name)
       OR lower(trim(coalesce(m.email, ''))) IS DISTINCT FROM lower(v_email)
       OR NOT v_phone_matches
       OR NOT v_user_matches THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'The Purchase Key Belongs To Another Transaction';
    END IF;
    RETURN jsonb_build_object(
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
  END IF;

  SELECT * INTO plan FROM public.commander_membership_plans WHERE venue_id = p_venue AND id = p_plan AND is_active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Membership Plan Is Unavailable At This Club';
  END IF;
  plan_tier := lower(trim(coalesce(plan.tier, '')));
  IF plan_tier IN ('standard', 'gold', 'platinum', 'vip') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Earned Status Tiers Cannot Be Purchased As A Plan';
  END IF;

  SELECT s.room_open INTO room_open FROM public.commander_venue_settings s WHERE s.venue_id = p_venue FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Cage Settings Unavailable';
  END IF;
  IF room_open IS NOT TRUE AND EXISTS(SELECT FROM public.commander_day_closes WHERE venue_id = p_venue AND close_date = p_day) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Business Day Is Closed';
  END IF;

  CASE
    WHEN plan_tier = 'daily' THEN price := plan.price_daily; days := 1;
    WHEN plan_tier = 'weekly' THEN price := plan.price_weekly; days := 7;
    WHEN plan_tier = 'monthly' THEN price := plan.price_monthly; days := 30;
    WHEN plan_tier = 'yearly' THEN price := plan.price_yearly; days := 365;
    WHEN plan.price_monthly IS NOT NULL THEN price := plan.price_monthly; days := 30;
    WHEN plan.price_yearly IS NOT NULL THEN price := plan.price_yearly; days := 365;
    WHEN plan.price_weekly IS NOT NULL THEN price := plan.price_weekly; days := 7;
    WHEN plan.price_daily IS NOT NULL THEN price := plan.price_daily; days := 1;
    ELSE price := NULL;
  END CASE;

  IF price IS NULL OR price <= 0 OR price IS DISTINCT FROM p_price OR nullif(plan_tier, '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Membership Price Changed Or Is Unavailable. Refresh Pricing.';
  END IF;

  expires := (timezone(p_timezone, now()) + make_interval(days => days)) AT TIME ZONE p_timezone;
  plan_name := coalesce(nullif(plan.name, ''), initcap(plan_tier));

  INSERT INTO public.commander_members (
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
    last_edited_at,
    waiver_signed_at,
    waiver_version,
    waiver_signer_name,
    id_exception_reason,
    id_exception_approved_by,
    id_exception_approved_at
  ) VALUES (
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
    CASE WHEN p_member ? 'address' AND jsonb_typeof(p_member->'address') = 'object' THEN p_member->'address' ELSE NULL END,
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
    now(),
    nullif(trim(coalesce(p_member->>'waiver_signed_at', '')), '')::timestamptz,
    nullif(trim(coalesce(p_member->>'waiver_version', '')), ''),
    nullif(trim(coalesce(p_member->>'waiver_signer_name', '')), ''),
    nullif(trim(coalesce(p_member->>'id_exception_reason', '')), ''),
    nullif(trim(coalesce(p_member->>'id_exception_approved_by', '')), '')::uuid,
    nullif(trim(coalesce(p_member->>'id_exception_approved_at', '')), '')::timestamptz
  )
  RETURNING * INTO m;

  INSERT INTO public.commander_cash_transactions (
    venue_id,
    player_name,
    type,
    amount,
    chip_count,
    payment_method,
    processed_by,
    notes,
    idempotency_key
  ) VALUES (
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
  RETURNING * INTO tx;

  INSERT INTO public.commander_cashier_memberships (
    transaction_id,
    member_id,
    plan_id,
    plan_name,
    before_tier,
    before_status,
    before_expires,
    sold_expires,
    revision
  ) VALUES (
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

  RETURN jsonb_build_object(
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
END $$;

REVOKE ALL ON FUNCTION public.commander_enroll_member_with_payment(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_enroll_member_with_payment(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text) TO service_role;
