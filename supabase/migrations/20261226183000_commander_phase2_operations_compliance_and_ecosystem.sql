-- @live-proof: SELECT to_regclass('public.commander_dealer_toke_settlements') IS NOT NULL AND to_regclass('public.commander_staff_webauthn_credentials') IS NOT NULL AND to_regclass('public.commander_surveillance_bookmarks') IS NOT NULL AND to_regclass('public.commander_service_menu_items') IS NOT NULL AND to_regclass('public.commander_game_interest_pools') IS NOT NULL
-- Club Commander Phase 2 Operations, Legal Compliance, Escrow, KDS, WebAuthn & Ecosystem Schema (2026-12-26)
-- Purely additive forward migration (zero destructive DDL, ASCII-only hyphens, strict service_role grants).

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. Billing grace clock & hold tracking on commander_subscriptions (#4)
ALTER TABLE public.commander_subscriptions
  ADD COLUMN IF NOT EXISTS past_due_since timestamptz,
  ADD COLUMN IF NOT EXISTS billing_hold_reason text;

-- 2. Jurisdiction locks, RFID stream ingest, NVR mapping, WebPush failover, geofence & Club Arena bridge (#3, #5, #12, #20, #24, #25, #27)
ALTER TABLE public.commander_venue_settings
  ADD COLUMN IF NOT EXISTS texas_compliance_mode boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS charity_max_buyin numeric,
  ADD COLUMN IF NOT EXISTS rfid_ingest_key_hash text,
  ADD COLUMN IF NOT EXISTS rfid_delay_minutes integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS rfid_last_heartbeat_at timestamptz,
  ADD COLUMN IF NOT EXISTS nvr_camera_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS webpush_first_failover_seconds integer NOT NULL DEFAULT 45,
  ADD COLUMN IF NOT EXISTS geofence_lat double precision,
  ADD COLUMN IF NOT EXISTS geofence_lng double precision,
  ADD COLUMN IF NOT EXISTS geofence_radius_meters integer NOT NULL DEFAULT 250,
  ADD COLUMN IF NOT EXISTS linked_club_arena_club_id uuid;

-- 3. Member waiver version tracking & Stripe chargeback/refund hold (#3, #4)
ALTER TABLE public.commander_members
  ADD COLUMN IF NOT EXISTS signed_waiver_version text,
  ADD COLUMN IF NOT EXISTS signed_waiver_at timestamptz,
  ADD COLUMN IF NOT EXISTS payment_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payment_hold_reason text;

-- 4. Promo & Bad-Beat Jackpot Trust Escrow Ledger extensions (#14)
ALTER TABLE public.commander_jackpot_ledger
  ADD COLUMN IF NOT EXISTS reference_id text,
  ADD COLUMN IF NOT EXISTS business_date date;

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_jackpot_ledger_venue_ref
  ON public.commander_jackpot_ledger (venue_id, pool_key, reference_id)
  WHERE reference_id IS NOT NULL AND trim(reference_id) <> '';

-- 5. Shift handoff two-person separation-of-duties & escrow snapshot columns (#16)
ALTER TABLE public.commander_shift_handoffs
  ADD COLUMN IF NOT EXISTS promo_escrow_balance_cents bigint,
  ADD COLUMN IF NOT EXISTS countersign_method text;

-- 6. Waitlist actionable WebPush -> SMS failover & geofenced arrival check-in columns (#24, #25)
ALTER TABLE public.commander_waitlist
  ADD COLUMN IF NOT EXISTS webpush_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS webpush_ack_at timestamptz,
  ADD COLUMN IF NOT EXISTS webpush_action text,
  ADD COLUMN IF NOT EXISTS sms_failover_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS sms_failover_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS arrival_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS arrival_method text;

-- 7. Nightly Dealer Toke / Tip-Out Pool Settlement & IRS Form 4070 Ledger (#13)
CREATE TABLE IF NOT EXISTS public.commander_dealer_toke_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  business_date date NOT NULL,
  settlement_type text NOT NULL CHECK (settlement_type IN ('cash_chip_tipout', 'tournament_toke_pool')),
  tournament_id uuid,
  dealer_id uuid,
  staff_id uuid,
  dealer_name text NOT NULL,
  downs_dealt numeric NOT NULL DEFAULT 0 CHECK (downs_dealt >= 0),
  gross_amount_cents bigint NOT NULL CHECK (gross_amount_cents >= 0),
  declared_tips_cents bigint NOT NULL DEFAULT 0 CHECK (declared_tips_cents >= 0),
  payment_method text NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'payroll', 'chip_exchange')),
  cash_transaction_id uuid,
  idempotency_key text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  processed_by uuid,
  processed_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_dealer_toke_idemp
  ON public.commander_dealer_toke_settlements (venue_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND trim(idempotency_key) <> '';

CREATE INDEX IF NOT EXISTS idx_commander_dealer_toke_venue_date
  ON public.commander_dealer_toke_settlements (venue_id, business_date DESC, created_at DESC);

ALTER TABLE public.commander_dealer_toke_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_dealer_toke_settlements FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_dealer_toke_settlements TO service_role;

-- 8. Staff FIDO2 / WebAuthn Passkeys & Single-Use Challenges (#18)
CREATE TABLE IF NOT EXISTS public.commander_staff_webauthn_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  staff_id uuid NOT NULL,
  credential_id text NOT NULL,
  public_key_spki text NOT NULL,
  algorithm text NOT NULL DEFAULT 'ES256' CHECK (algorithm IN ('ES256', 'RS256')),
  sign_count bigint NOT NULL DEFAULT 0 CHECK (sign_count >= 0),
  transports text[] NOT NULL DEFAULT ARRAY[]::text[],
  device_label text NOT NULL DEFAULT 'Supervisor Passkey',
  is_active boolean NOT NULL DEFAULT true,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_webauthn_cred_id
  ON public.commander_staff_webauthn_credentials (credential_id);

CREATE INDEX IF NOT EXISTS idx_commander_webauthn_venue_staff
  ON public.commander_staff_webauthn_credentials (venue_id, staff_id)
  WHERE is_active = true;

ALTER TABLE public.commander_staff_webauthn_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_staff_webauthn_credentials FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_staff_webauthn_credentials TO service_role;

CREATE TABLE IF NOT EXISTS public.commander_webauthn_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge text NOT NULL UNIQUE,
  venue_id bigint NOT NULL,
  staff_id uuid,
  purpose text NOT NULL CHECK (purpose IN ('register', 'override', 'cage_second_factor', 'shift_handoff')),
  action_scope text,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_webauthn_challenges_exp
  ON public.commander_webauthn_challenges (venue_id, expires_at DESC);

ALTER TABLE public.commander_webauthn_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_webauthn_challenges FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_webauthn_challenges TO service_role;

-- 9. Surveillance DVR / NVR NTP Timecode Bookmarks (#20)
CREATE TABLE IF NOT EXISTS public.commander_surveillance_bookmarks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  table_number integer,
  cage_window text,
  camera_channel text NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('hand_dispute', 'large_cash_count', 'security_incident', 'payout_verification', 'chip_fill_custody', 'manual_tag')),
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  reference_id text,
  event_utc timestamptz NOT NULL DEFAULT now(),
  client_ntp_offset_ms integer NOT NULL DEFAULT 0,
  vms_provider text NOT NULL DEFAULT 'generic',
  clip_jump_url text,
  notes text,
  created_by_staff_id uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_surveillance_venue_time
  ON public.commander_surveillance_bookmarks (venue_id, event_utc DESC);

ALTER TABLE public.commander_surveillance_bookmarks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_surveillance_bookmarks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_surveillance_bookmarks TO service_role;

-- 10. Structured In-Seat F&B Menu Items & KDS / Comp-First Tab Settlement (#23)
CREATE TABLE IF NOT EXISTS public.commander_service_menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  category text NOT NULL DEFAULT 'Beverages' CHECK (category IN ('Beverages', 'Food', 'Snacks', 'Bar', 'Merchandise', 'Table Supplies')),
  name text NOT NULL,
  description text,
  price_cents bigint NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  comp_eligible boolean NOT NULL DEFAULT true,
  is_available boolean NOT NULL DEFAULT true,
  prep_minutes integer NOT NULL DEFAULT 5 CHECK (prep_minutes >= 0),
  sort_order integer NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_service_menu_venue_avail
  ON public.commander_service_menu_items (venue_id, is_available, category, sort_order);

ALTER TABLE public.commander_service_menu_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_service_menu_items FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_service_menu_items TO service_role;

ALTER TABLE public.commander_service_requests
  ADD COLUMN IF NOT EXISTS menu_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS subtotal_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS comp_deducted_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cash_due_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS kds_status text NOT NULL DEFAULT 'queued',
  ADD COLUMN IF NOT EXISTS prep_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS settled_at timestamptz,
  ADD COLUMN IF NOT EXISTS settled_by uuid;

-- 11. Smart Game-Starter Player Interest Pools & Seat Commitments (#26)
CREATE TABLE IF NOT EXISTS public.commander_game_interest_pools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  game_type text NOT NULL,
  stakes text NOT NULL,
  title text,
  target_players integer NOT NULL DEFAULT 8 CHECK (target_players BETWEEN 2 AND 30),
  scheduled_for timestamptz,
  hold_window_minutes integer NOT NULL DEFAULT 15 CHECK (hold_window_minutes BETWEEN 5 AND 120),
  status text NOT NULL DEFAULT 'gathering' CHECK (status IN ('gathering', 'launching', 'launched', 'expired', 'cancelled')),
  launch_blast_sent_at timestamptz,
  lock_expires_at timestamptz,
  launched_game_id uuid,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_interest_pools_venue_status
  ON public.commander_game_interest_pools (venue_id, status, created_at DESC);

ALTER TABLE public.commander_game_interest_pools ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_game_interest_pools FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_game_interest_pools TO service_role;

CREATE TABLE IF NOT EXISTS public.commander_game_interest_commitments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_id uuid NOT NULL REFERENCES public.commander_game_interest_pools(id) ON DELETE CASCADE,
  venue_id bigint NOT NULL,
  player_id uuid,
  member_id uuid,
  player_name text NOT NULL,
  player_phone text,
  status text NOT NULL DEFAULT 'interested' CHECK (status IN ('interested', 'seat_locked', 'seated', 'withdrawn', 'expired')),
  locked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_interest_commit_player
  ON public.commander_game_interest_commitments (pool_id, player_id)
  WHERE player_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_interest_commit_member
  ON public.commander_game_interest_commitments (pool_id, member_id)
  WHERE member_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_commander_interest_commit_pool
  ON public.commander_game_interest_commitments (pool_id, status, created_at ASC);

ALTER TABLE public.commander_game_interest_commitments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_game_interest_commitments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_game_interest_commitments TO service_role;

-- 12. Atomic Promo & Bad-Beat Jackpot Trust Escrow Ledger Append RPC (#14)
CREATE OR REPLACE FUNCTION public.commander_append_jackpot_escrow_entry(
  p_venue_id integer,
  p_pool_key text,
  p_entry_type text,
  p_amount_cents bigint,
  p_reference_id text DEFAULT NULL,
  p_business_date date DEFAULT CURRENT_DATE,
  p_notes text DEFAULT NULL,
  p_created_by text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pool text := coalesce(nullif(trim(p_pool_key), ''), 'main_jackpot');
  v_type text := lower(trim(coalesce(p_entry_type, '')));
  v_prev_balance bigint := 0;
  v_delta bigint := 0;
  v_next_balance bigint := 0;
  v_existing record;
  v_inserted record;
BEGIN
  IF p_venue_id IS NULL OR p_venue_id <= 0 THEN
    RAISE EXCEPTION 'INVALID_VENUE_ID';
  END IF;
  IF v_type NOT IN ('drop', 'seed', 'payout', 'adjustment_credit', 'adjustment_debit') THEN
    RAISE EXCEPTION 'INVALID_ESCROW_ENTRY_TYPE';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'AMOUNT_CENTS_MUST_BE_POSITIVE';
  END IF;

  -- Serialize per (venue_id, pool_key) so concurrent drops and payouts never drift
  PERFORM pg_advisory_xact_lock(p_venue_id, hashtext(v_pool));

  IF p_reference_id IS NOT NULL AND trim(p_reference_id) <> '' THEN
    SELECT id, balance_after_cents, amount_cents, entry_type, created_at
      INTO v_existing
      FROM public.commander_jackpot_ledger
     WHERE venue_id = p_venue_id
       AND pool_key = v_pool
       AND reference_id = trim(p_reference_id)
     LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'replayed', true,
        'id', v_existing.id,
        'pool_key', v_pool,
        'entry_type', v_existing.entry_type,
        'amount_cents', v_existing.amount_cents,
        'balance_after_cents', v_existing.balance_after_cents,
        'created_at', v_existing.created_at
      );
    END IF;
  END IF;

  SELECT coalesce(balance_after_cents, 0)
    INTO v_prev_balance
    FROM public.commander_jackpot_ledger
   WHERE venue_id = p_venue_id
     AND pool_key = v_pool
   ORDER BY created_at DESC, id DESC
   LIMIT 1;

  IF NOT FOUND THEN
    v_prev_balance := 0;
  END IF;

  IF v_type IN ('drop', 'seed', 'adjustment_credit') THEN
    v_delta := p_amount_cents;
  ELSE
    v_delta := -p_amount_cents;
  END IF;

  v_next_balance := v_prev_balance + v_delta;
  IF v_next_balance < 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_PROMO_ESCROW_BALANCE';
  END IF;

  INSERT INTO public.commander_jackpot_ledger (
    venue_id,
    pool_key,
    entry_type,
    amount_cents,
    balance_after_cents,
    reference_id,
    business_date,
    notes,
    created_by
  )
  VALUES (
    p_venue_id,
    v_pool,
    v_type,
    p_amount_cents,
    v_next_balance,
    nullif(trim(coalesce(p_reference_id, '')), ''),
    coalesce(p_business_date, CURRENT_DATE),
    p_notes,
    p_created_by
  )
  RETURNING id, balance_after_cents, created_at
  INTO v_inserted;

  RETURN jsonb_build_object(
    'replayed', false,
    'id', v_inserted.id,
    'pool_key', v_pool,
    'entry_type', v_type,
    'amount_cents', p_amount_cents,
    'previous_balance_cents', v_prev_balance,
    'balance_after_cents', v_inserted.balance_after_cents,
    'created_at', v_inserted.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commander_append_jackpot_escrow_entry(integer, text, text, bigint, text, date, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_append_jackpot_escrow_entry(integer, text, text, bigint, text, date, text, text) TO service_role;

-- 13. Atomic Comp-First In-Seat F&B Tab Settlement RPC (#23)
CREATE OR REPLACE FUNCTION public.commander_settle_service_tab_comp_first(
  p_request_id uuid,
  p_venue_id bigint,
  p_member_id uuid DEFAULT NULL,
  p_use_comps boolean DEFAULT true,
  p_processed_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req record;
  v_member record;
  v_subtotal_cents bigint := 0;
  v_comp_elig_cents bigint := 0;
  v_avail_comp_cents bigint := 0;
  v_deduct_cents bigint := 0;
  v_cash_due_cents bigint := 0;
  v_item jsonb;
BEGIN
  SELECT *
    INTO v_req
    FROM public.commander_service_requests
   WHERE id = p_request_id
     AND venue_id = p_venue_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SERVICE_REQUEST_NOT_FOUND';
  END IF;

  IF v_req.settled_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'already_settled', true,
      'request_id', v_req.id,
      'subtotal_cents', v_req.subtotal_cents,
      'comp_deducted_cents', v_req.comp_deducted_cents,
      'cash_due_cents', v_req.cash_due_cents,
      'settled_at', v_req.settled_at
    );
  END IF;

  v_subtotal_cents := greatest(0, coalesce(v_req.subtotal_cents, 0));
  IF jsonb_typeof(v_req.menu_items) = 'array' AND jsonb_array_length(v_req.menu_items) > 0 THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_req.menu_items)
    LOOP
      IF coalesce((v_item->>'comp_eligible')::boolean, true) THEN
        v_comp_elig_cents := v_comp_elig_cents + greatest(
          0,
          coalesce((v_item->>'price_cents')::bigint, 0) * greatest(1, coalesce((v_item->>'qty')::bigint, 1))
        );
      END IF;
    END LOOP;
  ELSE
    v_comp_elig_cents := v_subtotal_cents;
  END IF;

  IF p_use_comps AND p_member_id IS NOT NULL AND v_comp_elig_cents > 0 THEN
    SELECT id, comp_balance, membership_status, notes
      INTO v_member
      FROM public.commander_members
     WHERE id = p_member_id
       AND venue_id = p_venue_id
     FOR UPDATE;

    IF FOUND AND coalesce(v_member.membership_status, 'active') NOT IN ('banned', 'suspended', 'self_excluded')
       AND coalesce(v_member.notes, '') NOT LIKE '%[SELF_EXCLUSION%'
       AND coalesce(v_member.notes, '') NOT LIKE '%[LAWFUL-ERASURE-TOMBSTONE%' THEN
      v_avail_comp_cents := greatest(0, floor(coalesce(v_member.comp_balance, 0) * 100)::bigint);
      v_deduct_cents := least(v_avail_comp_cents, least(v_subtotal_cents, v_comp_elig_cents));
      IF v_deduct_cents > 0 THEN
        UPDATE public.commander_members
           SET comp_balance = round((greatest(0, coalesce(comp_balance, 0) * 100 - v_deduct_cents)) / 100.0, 2),
               updated_at = now()
         WHERE id = v_member.id;
      END IF;
    END IF;
  END IF;

  v_cash_due_cents := greatest(0, v_subtotal_cents - v_deduct_cents);

  UPDATE public.commander_service_requests
     SET comp_deducted_cents = v_deduct_cents,
         cash_due_cents = v_cash_due_cents,
         settled_at = now(),
         settled_by = p_processed_by,
         kds_status = CASE WHEN kds_status IN ('queued', 'prepping') THEN 'delivered' ELSE kds_status END
   WHERE id = v_req.id;

  RETURN jsonb_build_object(
    'already_settled', false,
    'request_id', v_req.id,
    'subtotal_cents', v_subtotal_cents,
    'comp_deducted_cents', v_deduct_cents,
    'cash_due_cents', v_cash_due_cents,
    'settled_at', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commander_settle_service_tab_comp_first(uuid, bigint, uuid, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_settle_service_tab_comp_first(uuid, bigint, uuid, boolean, uuid) TO service_role;
