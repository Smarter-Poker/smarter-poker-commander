-- Base schema + authoritative RPC fixture for scripts/ci/test-comps-and-promotions.sh.
-- Mirrors live PostgreSQL 17 tables, live CHECK constraints, unique indexes,
-- entry_investment_trigger, trg_commander_table_displays_touch, and all 9
-- hardened/atomic comp, promotion, and display telemetry RPCs:
--   1. public.issue_manual_comp
--   2. public.redeem_comps
--   3. public.commander_adjust_member_balances
--   4. public.commander_txn_award_comp
--   5. public.fn_commander_comp_totals
--   6. public.fn_commander_comp_liability_aging
--   7. public.fn_commander_jackpot_ledger_mutate
--   8. public.fn_commander_promo_payout_atomic
--   9. public.fn_commander_display_heartbeat_telemetry
\set ON_ERROR_STOP 1

CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE auth.users (
  id uuid PRIMARY KEY,
  email text,
  is_sso_user boolean NOT NULL DEFAULT false,
  is_anonymous boolean NOT NULL DEFAULT false
);

CREATE TABLE public.poker_venues (
  id integer PRIMARY KEY,
  name text NOT NULL,
  city text,
  state text,
  is_active boolean NOT NULL DEFAULT true,
  is_suppressed boolean NOT NULL DEFAULT false,
  is_sandbox boolean NOT NULL DEFAULT false,
  data_quality text
);

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id),
  email text,
  username text
);

CREATE TABLE public.commander_staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  user_id uuid REFERENCES public.profiles(id),
  display_name text,
  role text NOT NULL DEFAULT 'manager',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_staff_role_check CHECK (
    role IN ('owner', 'manager', 'dualrate', 'floor', 'brush', 'cashier', 'dealer', 'security')
  )
);

CREATE TABLE public.commander_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  user_id uuid REFERENCES public.profiles(id),
  member_number text,
  first_name text NOT NULL DEFAULT '',
  last_name text NOT NULL DEFAULT '',
  email text,
  phone text,
  membership_tier text NOT NULL DEFAULT 'standard',
  membership_status text NOT NULL DEFAULT 'active',
  comp_balance numeric(12,2) NOT NULL DEFAULT 0,
  comp_lifetime_earned numeric(12,2) NOT NULL DEFAULT 0,
  comp_lifetime_redeemed numeric(12,2) NOT NULL DEFAULT 0,
  time_balance_minutes integer NOT NULL DEFAULT 0,
  last_visit timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_members_membership_tier_check CHECK (
    membership_tier IN ('standard', 'gold', 'platinum', 'vip', 'daily', 'weekly', 'monthly', 'yearly')
  ),
  CONSTRAINT commander_members_membership_status_check CHECK (
    membership_status IN ('active', 'suspended', 'expired', 'banned')
  )
);

CREATE TABLE public.commander_member_comp_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  member_id uuid NOT NULL REFERENCES public.commander_members(id),
  amount numeric(12,2) NOT NULL DEFAULT 0,
  type text NOT NULL DEFAULT 'award',
  reason text,
  authorized_by text,
  authorized_pin boolean NOT NULL DEFAULT false,
  processed_by uuid,
  balance_after numeric(12,2) NOT NULL DEFAULT 0,
  comp_category text,
  notes text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_commander_member_comp_log_idempotency_key
  ON public.commander_member_comp_log (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_commander_member_comp_log_venue_created
  ON public.commander_member_comp_log (venue_id, created_at DESC);

CREATE INDEX idx_commander_member_comp_log_venue_member_created
  ON public.commander_member_comp_log (venue_id, member_id, created_at DESC);

CREATE TABLE public.commander_comp_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  player_id uuid NOT NULL REFERENCES public.profiles(id),
  current_balance numeric(12,2) NOT NULL DEFAULT 0,
  lifetime_earned numeric(12,2) NOT NULL DEFAULT 0,
  lifetime_redeemed numeric(12,2) NOT NULL DEFAULT 0,
  lifetime_expired numeric(12,2) NOT NULL DEFAULT 0,
  lifetime_adjusted numeric(12,2) NOT NULL DEFAULT 0,
  is_frozen boolean NOT NULL DEFAULT false,
  last_earned_at timestamptz,
  last_redeemed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, player_id)
);

CREATE TABLE public.commander_comp_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  player_id uuid NOT NULL REFERENCES public.profiles(id),
  balance_id uuid REFERENCES public.commander_comp_balances(id),
  transaction_type text NOT NULL,
  amount numeric(12,2) NOT NULL,
  balance_before numeric(12,2) NOT NULL DEFAULT 0,
  balance_after numeric(12,2) NOT NULL DEFAULT 0,
  source_type text,
  approved_by uuid,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_comp_transactions_transaction_type_check CHECK (
    transaction_type IN ('earn', 'redeem', 'adjust', 'expire', 'transfer', 'bonus')
  )
);

CREATE TABLE public.commander_comp_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid REFERENCES public.commander_comp_transactions(id),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  player_id uuid NOT NULL REFERENCES public.profiles(id),
  redemption_type text NOT NULL,
  comp_amount numeric(12,2) NOT NULL,
  cash_value numeric(12,2) NOT NULL,
  description text,
  processed_by uuid,
  processed_at timestamptz,
  status text NOT NULL DEFAULT 'completed',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_comp_redemptions_status_check CHECK (
    status IN ('pending', 'approved', 'completed', 'denied', 'voided')
  ),
  CONSTRAINT commander_comp_redemptions_redemption_type_check CHECK (
    redemption_type IN ('food', 'merchandise', 'tournament', 'cash', 'hotel', 'other')
  )
);

CREATE TABLE public.commander_jackpot_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  pool_key text NOT NULL,
  entry_type text NOT NULL,
  amount_cents bigint NOT NULL,
  balance_after_cents bigint NOT NULL,
  notes text,
  created_by text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_commander_jackpot_ledger_idempotency_key UNIQUE (idempotency_key)
);

CREATE TABLE public.commander_cash_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  player_name text NOT NULL,
  table_number integer,
  type text NOT NULL,
  amount numeric(12,2) NOT NULL,
  payment_method text,
  processed_by uuid,
  notes text,
  idempotency_key text,
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_cash_transactions_type_check CHECK (
    type IN ('buy_in', 'cash_out', 'add_on', 'time_purchase', 'membership', 'void')
  ),
  CONSTRAINT commander_cash_transactions_payment_method_check CHECK (
    payment_method IS NULL OR payment_method IN ('cash', 'card', 'credit', 'comp', 'chips', 'transfer', 'marker', 'other')
  )
);

CREATE UNIQUE INDEX idx_commander_cash_transactions_idempotency_key
  ON public.commander_cash_transactions (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE public.commander_promotions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  name text NOT NULL,
  promotion_type text NOT NULL DEFAULT 'high_hand',
  prize_type text NOT NULL DEFAULT 'cash',
  prize_value numeric(12,2) DEFAULT 0,
  total_awarded integer NOT NULL DEFAULT 0,
  total_value_awarded numeric(12,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_promotions_prize_type_check CHECK (
    prize_type IN ('cash', 'chips', 'freeroll', 'merchandise', 'points', 'other')
  ),
  CONSTRAINT commander_promotions_promotion_type_check CHECK (
    promotion_type IN ('high_hand', 'bad_beat', 'splash_pot', 'happy_hour', 'new_player', 'referral', 'loyalty', 'tournament_bonus', 'cash_back', 'drawing', 'other')
  ),
  CONSTRAINT commander_promotions_status_check CHECK (
    status IN ('draft', 'scheduled', 'active', 'paused', 'completed', 'cancelled')
  )
);

CREATE TABLE public.commander_high_hands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  promotion_id uuid REFERENCES public.commander_promotions(id),
  player_id uuid REFERENCES public.profiles(id),
  player_name text NOT NULL DEFAULT '',
  hand_rank text,
  table_number integer,
  prize_amount numeric(12,2) NOT NULL DEFAULT 0,
  verified boolean NOT NULL DEFAULT false,
  verified_by uuid,
  verified_at timestamptz,
  status text NOT NULL DEFAULT 'pending',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_high_hands_status_check CHECK (
    status IN ('pending', 'verified', 'rejected', 'paid')
  )
);

CREATE TABLE public.commander_promotion_awards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  promotion_id uuid NOT NULL REFERENCES public.commander_promotions(id),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  player_id uuid REFERENCES public.profiles(id),
  player_name text NOT NULL DEFAULT '',
  award_type text NOT NULL DEFAULT 'promotion',
  prize_value numeric(12,2) NOT NULL DEFAULT 0,
  prize_description text,
  game_details jsonb,
  status text NOT NULL DEFAULT 'pending',
  approved_by uuid REFERENCES public.commander_staff(id),
  approved_at timestamptz,
  paid_at timestamptz,
  notes text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_promotion_awards_status_check CHECK (
    status IN ('pending', 'approved', 'paid', 'void')
  )
);

CREATE TABLE public.commander_tax_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  player_id uuid REFERENCES public.profiles(id),
  tournament_id uuid,
  entry_id uuid,
  event_type text NOT NULL,
  event_date date NOT NULL,
  gross_amount numeric(12,2) NOT NULL,
  buy_in numeric(12,2) NOT NULL DEFAULT 0,
  net_amount numeric(12,2) NOT NULL,
  tin_status text,
  tin_status_at timestamptz,
  tin_status_by uuid,
  withholding_required boolean NOT NULL DEFAULT false,
  withholding_rate numeric(5,4),
  withholding_amount numeric(12,2),
  w2g_generated boolean NOT NULL DEFAULT false,
  w2g_document_url text,
  player_acknowledged boolean NOT NULL DEFAULT false,
  acknowledged_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_tax_events_tin_status_check CHECK (
    tin_status IS NULL OR tin_status IN ('on_file', 'refused')
  )
);

CREATE TABLE public.commander_table_displays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  device_id text NOT NULL,
  device_name text,
  device_type text,
  display_mode text,
  table_id uuid,
  clock_tournament_id uuid,
  rotation_screens text[],
  rotation_interval integer,
  is_online boolean NOT NULL DEFAULT false,
  last_heartbeat timestamptz,
  reported_screen text,
  reported_tournament_id uuid,
  reported_at timestamptz,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, device_id)
);

CREATE OR REPLACE FUNCTION public.fn_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := GREATEST(
      now(),
      COALESCE(OLD.updated_at + interval '1 microsecond', now()),
      COALESCE(NEW.updated_at, now())
    );
  ELSE
    NEW.updated_at := COALESCE(NEW.updated_at, now());
  END IF;
  RETURN NEW;
END $fn$;

REVOKE ALL ON FUNCTION public.fn_touch_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_touch_updated_at() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_commander_table_displays_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_new_cfg jsonb;
  v_old_cfg jsonb;
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    NEW.updated_at := COALESCE(NEW.updated_at, now());
    RETURN NEW;
  END IF;

  v_new_cfg := CASE
    WHEN jsonb_typeof(COALESCE(NEW.config, '{}'::jsonb)) = 'object'
      THEN COALESCE(NEW.config, '{}'::jsonb) - 'telemetry'
    ELSE COALESCE(NEW.config, '{}'::jsonb)
  END;

  v_old_cfg := CASE
    WHEN jsonb_typeof(COALESCE(OLD.config, '{}'::jsonb)) = 'object'
      THEN COALESCE(OLD.config, '{}'::jsonb) - 'telemetry'
    ELSE COALESCE(OLD.config, '{}'::jsonb)
  END;

  IF v_new_cfg IS NOT DISTINCT FROM v_old_cfg
     AND NEW.display_mode IS NOT DISTINCT FROM OLD.display_mode
     AND NEW.device_name IS NOT DISTINCT FROM OLD.device_name
     AND NEW.device_type IS NOT DISTINCT FROM OLD.device_type
     AND NEW.table_id IS NOT DISTINCT FROM OLD.table_id
     AND NEW.rotation_interval IS NOT DISTINCT FROM OLD.rotation_interval
     AND NEW.rotation_screens IS NOT DISTINCT FROM OLD.rotation_screens
     AND NEW.clock_tournament_id IS NOT DISTINCT FROM OLD.clock_tournament_id
     AND NEW.venue_id IS NOT DISTINCT FROM OLD.venue_id
     AND NEW.device_id IS NOT DISTINCT FROM OLD.device_id THEN
    NEW.updated_at := OLD.updated_at;
  ELSE
    NEW.updated_at := GREATEST(
      now(),
      COALESCE(OLD.updated_at + interval '1 microsecond', now()),
      COALESCE(NEW.updated_at, now())
    );
  END IF;

  RETURN NEW;
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_table_displays_touch_updated_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_table_displays_touch_updated_at() TO service_role;

CREATE TRIGGER trg_commander_table_displays_touch
  BEFORE UPDATE ON public.commander_table_displays
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_commander_table_displays_touch_updated_at();

CREATE TABLE public.commander_print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  job_type text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  title text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  receipt_count integer NOT NULL DEFAULT 1,
  source text,
  table_number integer,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_print_jobs_job_type_check CHECK (
    job_type IN ('seat_change', 'table_break', 'buyin', 'rebuy', 'addon', 'payout', 'chip_race', 'custom')
  ),
  CONSTRAINT commander_print_jobs_status_check CHECK (
    status IN ('queued', 'printing', 'printed', 'voided')
  )
);

CREATE TABLE public.commander_tournaments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  name text NOT NULL,
  buyin_amount numeric(12,2) NOT NULL DEFAULT 0,
  buyin_fee numeric(12,2) NOT NULL DEFAULT 0,
  rebuy_amount numeric(12,2) NOT NULL DEFAULT 0,
  addon_amount numeric(12,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'registration',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.commander_tournament_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES public.commander_tournaments(id),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id),
  player_id uuid REFERENCES public.profiles(id),
  player_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'registered',
  rebuy_count integer NOT NULL DEFAULT 0,
  addon_taken boolean NOT NULL DEFAULT false,
  total_invested numeric(12,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.fn_calculate_entry_investment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $trg$
DECLARE
  v_t public.commander_tournaments;
BEGIN
  SELECT * INTO v_t
    FROM public.commander_tournaments
   WHERE id = NEW.tournament_id;

  IF FOUND THEN
    NEW.total_invested := round(
      COALESCE(v_t.buyin_amount, 0)
      + COALESCE(v_t.buyin_fee, 0)
      + GREATEST(COALESCE(NEW.rebuy_count, 0), 0) * COALESCE(v_t.rebuy_amount, 0)
      + CASE WHEN COALESCE(NEW.addon_taken, false) THEN COALESCE(v_t.addon_amount, 0) ELSE 0 END,
      2
    );
  END IF;
  RETURN NEW;
END $trg$;

CREATE TRIGGER entry_investment_trigger
  BEFORE INSERT OR UPDATE ON public.commander_tournament_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_calculate_entry_investment();

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA auth TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA auth TO service_role;

-- ============================================================================
-- RPC 1: public.issue_manual_comp
-- ============================================================================
CREATE OR REPLACE FUNCTION public.issue_manual_comp(
  p_venue_id integer,
  p_player_id uuid,
  p_amount numeric,
  p_description text,
  p_staff_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_balance public.commander_comp_balances%ROWTYPE;
  v_before numeric := 0;
  v_after numeric := 0;
  v_txn_id uuid;
BEGIN
  IF p_venue_id IS NULL OR p_player_id IS NULL THEN
    RAISE EXCEPTION 'Venue ID and player ID are required'
      USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount = 0 THEN
    RAISE EXCEPTION 'Amount must be non-zero';
  END IF;

  SELECT * INTO v_balance
    FROM public.commander_comp_balances
   WHERE venue_id = p_venue_id AND player_id = p_player_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_balance.is_frozen THEN
      RAISE EXCEPTION 'Player comp balance is frozen';
    END IF;
    v_before := COALESCE(v_balance.current_balance, 0);
    v_after := v_before + p_amount;
    IF v_after < 0 THEN
      RAISE EXCEPTION 'Insufficient comp balance for adjustment';
    END IF;
    UPDATE public.commander_comp_balances
       SET current_balance = v_after,
           lifetime_earned = COALESCE(lifetime_earned, 0) + GREATEST(p_amount, 0::numeric),
           lifetime_adjusted = COALESCE(lifetime_adjusted, 0) + LEAST(p_amount, 0::numeric),
           last_earned_at = CASE WHEN p_amount > 0 THEN now() ELSE last_earned_at END,
           updated_at = now()
     WHERE id = v_balance.id;
  ELSE
    IF p_amount < 0 THEN
      RAISE EXCEPTION 'Insufficient comp balance for adjustment';
    END IF;
    v_before := 0;
    v_after := p_amount;
    INSERT INTO public.commander_comp_balances
      (venue_id, player_id, current_balance, lifetime_earned, last_earned_at, updated_at)
    VALUES
      (p_venue_id, p_player_id, p_amount, p_amount, now(), now())
    RETURNING * INTO v_balance;
  END IF;

  INSERT INTO public.commander_comp_transactions
    (venue_id, player_id, balance_id, transaction_type, amount, balance_before, balance_after,
     source_type, approved_by, description, created_at)
  VALUES
    (p_venue_id, p_player_id, v_balance.id,
     CASE WHEN p_amount >= 0 THEN 'bonus' ELSE 'adjust' END,
     p_amount, v_before, v_after, 'manual', p_staff_id, p_description, now())
  RETURNING id INTO v_txn_id;

  RETURN v_txn_id;
END $fn$;

REVOKE ALL ON FUNCTION public.issue_manual_comp(integer, uuid, numeric, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_manual_comp(integer, uuid, numeric, text, uuid)
  TO service_role;

-- ============================================================================
-- RPC 2: public.redeem_comps
-- ============================================================================
CREATE OR REPLACE FUNCTION public.redeem_comps(
  p_venue_id integer,
  p_player_id uuid,
  p_amount numeric,
  p_redemption_type text,
  p_description text,
  p_staff_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_balance public.commander_comp_balances%ROWTYPE;
  v_before numeric;
  v_after numeric;
  v_txn_id uuid;
  v_redemption_id uuid;
BEGIN
  IF p_venue_id IS NULL OR p_player_id IS NULL THEN
    RAISE EXCEPTION 'Venue ID and player ID are required'
      USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be positive';
  END IF;

  SELECT * INTO v_balance
    FROM public.commander_comp_balances
   WHERE venue_id = p_venue_id AND player_id = p_player_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Insufficient comp balance';
  END IF;
  IF v_balance.is_frozen THEN
    RAISE EXCEPTION 'Player comp balance is frozen';
  END IF;
  v_before := COALESCE(v_balance.current_balance, 0);
  IF v_before < p_amount THEN
    RAISE EXCEPTION 'Insufficient comp balance (available: %)', v_before;
  END IF;
  v_after := v_before - p_amount;

  UPDATE public.commander_comp_balances
     SET current_balance = v_after,
         lifetime_redeemed = COALESCE(lifetime_redeemed, 0) + p_amount,
         last_redeemed_at = now(),
         updated_at = now()
   WHERE id = v_balance.id;

  INSERT INTO public.commander_comp_transactions
    (venue_id, player_id, balance_id, transaction_type, amount, balance_before, balance_after,
     source_type, approved_by, description, created_at)
  VALUES
    (p_venue_id, p_player_id, v_balance.id, 'redeem', -p_amount, v_before, v_after,
     'redemption', p_staff_id, p_description, now())
  RETURNING id INTO v_txn_id;

  INSERT INTO public.commander_comp_redemptions
    (transaction_id, venue_id, player_id, redemption_type, comp_amount, cash_value,
     description, processed_by, processed_at, status, created_at)
  VALUES
    (v_txn_id, p_venue_id, p_player_id, p_redemption_type, p_amount, p_amount,
     p_description, p_staff_id, now(), 'completed', now())
  RETURNING id INTO v_redemption_id;

  RETURN v_redemption_id;
END $fn$;

REVOKE ALL ON FUNCTION public.redeem_comps(integer, uuid, numeric, text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_comps(integer, uuid, numeric, text, text, uuid)
  TO service_role;

-- ============================================================================
-- RPC 3: public.commander_adjust_member_balances
-- ============================================================================
CREATE OR REPLACE FUNCTION public.commander_adjust_member_balances(
  p_member_id uuid,
  p_comp_delta numeric DEFAULT 0,
  p_time_delta integer DEFAULT 0,
  p_earned_delta numeric DEFAULT 0,
  p_redeemed_delta numeric DEFAULT 0
)
RETURNS public.commander_members
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_row public.commander_members;
BEGIN
  IF p_member_id IS NULL THEN
    RAISE EXCEPTION 'commander_adjust_member_balances: p_member_id is required'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.commander_members m
     SET comp_balance           = round(COALESCE(m.comp_balance, 0) + COALESCE(p_comp_delta, 0), 2),
         comp_lifetime_earned   = GREATEST(0::numeric, round(COALESCE(m.comp_lifetime_earned, 0) + COALESCE(p_earned_delta, 0), 2)),
         comp_lifetime_redeemed = GREATEST(0::numeric, round(COALESCE(m.comp_lifetime_redeemed, 0) + COALESCE(p_redeemed_delta, 0), 2)),
         time_balance_minutes   = COALESCE(m.time_balance_minutes, 0) + COALESCE(p_time_delta, 0),
         updated_at             = now()
   WHERE m.id = p_member_id
  RETURNING m.* INTO v_row;

  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'commander_adjust_member_balances: member % not found', p_member_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_row.comp_balance < 0 THEN
    RAISE EXCEPTION 'commander_adjust_member_balances: comp balance for member % would go negative (delta %, balance before %)',
      p_member_id, COALESCE(p_comp_delta, 0), v_row.comp_balance - COALESCE(p_comp_delta, 0)
      USING ERRCODE = 'P0001';
  END IF;

  IF v_row.time_balance_minutes < 0 THEN
    RAISE EXCEPTION 'commander_adjust_member_balances: prepaid minutes for member % would go negative (delta %, balance before %)',
      p_member_id, COALESCE(p_time_delta, 0), v_row.time_balance_minutes - COALESCE(p_time_delta, 0)
      USING ERRCODE = 'P0001';
  END IF;

  RETURN v_row;
END $fn$;

REVOKE ALL ON FUNCTION public.commander_adjust_member_balances(uuid, numeric, integer, numeric, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_adjust_member_balances(uuid, numeric, integer, numeric, numeric)
  TO service_role;

-- ============================================================================
-- RPC 4: public.commander_txn_award_comp
-- ============================================================================
CREATE OR REPLACE FUNCTION public.commander_txn_award_comp(
  p_member_id uuid,
  p_venue_id integer,
  p_log_amount numeric,
  p_comp_delta numeric DEFAULT 0,
  p_time_delta integer DEFAULT 0,
  p_earned_delta numeric DEFAULT 0,
  p_redeemed_delta numeric DEFAULT 0,
  p_type text DEFAULT 'award'::text,
  p_reason text DEFAULT NULL::text,
  p_authorized_by text DEFAULT NULL::text,
  p_authorized_pin boolean DEFAULT false,
  p_processed_by uuid DEFAULT NULL::uuid,
  p_comp_category text DEFAULT NULL::text,
  p_notes text DEFAULT NULL::text,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_member public.commander_members;
  v_txn    public.commander_member_comp_log;
BEGIN
  IF p_member_id IS NULL OR p_venue_id IS NULL THEN
    RAISE EXCEPTION 'commander_txn_award_comp: p_member_id and p_venue_id are required'
      USING ERRCODE = '22023';
  END IF;

  BEGIN
    INSERT INTO public.commander_member_comp_log
      (venue_id, member_id, amount, type, reason, authorized_by, authorized_pin,
       processed_by, balance_after, comp_category, notes, idempotency_key)
    VALUES
      (p_venue_id, p_member_id, COALESCE(p_log_amount, 0), COALESCE(p_type, 'award'), p_reason,
       p_authorized_by, COALESCE(p_authorized_pin, false), p_processed_by,
       0, p_comp_category, p_notes, p_idempotency_key)
    RETURNING * INTO v_txn;
  EXCEPTION WHEN unique_violation THEN
    IF p_idempotency_key IS NULL THEN
      RAISE;
    END IF;
    SELECT * INTO v_txn
      FROM public.commander_member_comp_log
     WHERE idempotency_key = p_idempotency_key;
    IF v_txn.id IS NULL THEN
      RAISE;
    END IF;
    IF v_txn.venue_id IS DISTINCT FROM p_venue_id
       OR v_txn.member_id IS DISTINCT FROM p_member_id
       OR v_txn.type IS DISTINCT FROM COALESCE(p_type, 'award')
       OR abs(COALESCE(v_txn.amount, 0)) IS DISTINCT FROM abs(COALESCE(p_log_amount, 0))
       OR COALESCE(v_txn.comp_category, '') IS DISTINCT FROM COALESCE(p_comp_category, '') THEN
      RAISE EXCEPTION 'commander_txn_award_comp: idempotency_key conflict'
        USING ERRCODE = '23505';
    END IF;
    SELECT * INTO v_member
      FROM public.commander_members
     WHERE id = p_member_id;
    RETURN jsonb_build_object(
      'replayed', true,
      'member', to_jsonb(v_member),
      'transaction', to_jsonb(v_txn)
    );
  END;

  v_member := public.commander_adjust_member_balances(
    p_member_id, p_comp_delta, p_time_delta, p_earned_delta, p_redeemed_delta
  );

  UPDATE public.commander_member_comp_log l
     SET balance_after = v_member.comp_balance
   WHERE l.id = v_txn.id
  RETURNING l.* INTO v_txn;

  RETURN jsonb_build_object(
    'replayed', false,
    'member', to_jsonb(v_member),
    'transaction', to_jsonb(v_txn)
  );
END $fn$;

REVOKE ALL ON FUNCTION public.commander_txn_award_comp(uuid, integer, numeric, numeric, integer, numeric, numeric, text, text, text, boolean, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_txn_award_comp(uuid, integer, numeric, numeric, integer, numeric, numeric, text, text, text, boolean, uuid, text, text, text)
  TO service_role;

-- ============================================================================
-- RPC 5: public.fn_commander_comp_totals
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_commander_comp_totals(p_venue_id integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_all_time_awarded numeric := 0;
  v_all_time_redeemed numeric := 0;
  v_all_time_expired numeric := 0;
  v_award_count bigint := 0;
  v_total_voided numeric := 0;
  v_log_count bigint := 0;
  v_tx_awarded numeric := 0;
  v_tx_redeemed numeric := 0;
  v_tx_expired numeric := 0;
  v_tx_adjusted numeric := 0;
  v_tx_table_count bigint := 0;
  v_active_balance_sum numeric := 0;
  v_members_with_balance bigint := 0;
  v_member_lifetime_earned_sum numeric := 0;
  v_member_lifetime_redeemed_sum numeric := 0;
  v_balance_table_sum numeric := 0;
  v_lifetime_earned_sum numeric := 0;
  v_lifetime_redeemed_sum numeric := 0;
  v_lifetime_expired_sum numeric := 0;
  v_lifetime_adjusted_sum numeric := 0;
BEGIN
  WITH voided_ids AS (
    SELECT DISTINCT substring(v.notes FROM '^VOID-REF:([^[:space:]|]+)') AS voided_id
    FROM public.commander_member_comp_log v
    WHERE v.venue_id = p_venue_id
      AND v.type = 'void'
      AND v.notes IS NOT NULL
      AND v.notes LIKE 'VOID-REF:%'
  )
  SELECT
    COALESCE(SUM(CASE
      WHEN l.type IS DISTINCT FROM 'void'
        AND vi.voided_id IS NULL
        AND l.type IS DISTINCT FROM 'redeem'
        AND l.type IS DISTINCT FROM 'expired'
      THEN ABS(COALESCE(l.amount, 0))
      ELSE 0
    END), 0),
    COALESCE(SUM(CASE
      WHEN l.type = 'redeem' AND vi.voided_id IS NULL
      THEN ABS(COALESCE(l.amount, 0))
      ELSE 0
    END), 0),
    COALESCE(SUM(CASE
      WHEN l.type = 'expired' AND vi.voided_id IS NULL
      THEN ABS(COALESCE(l.amount, 0))
      ELSE 0
    END), 0),
    COUNT(*) FILTER (
      WHERE l.type IS DISTINCT FROM 'void'
        AND vi.voided_id IS NULL
        AND l.type IS DISTINCT FROM 'redeem'
        AND l.type IS DISTINCT FROM 'expired'
    )::bigint,
    COALESCE(SUM(CASE WHEN l.type = 'void' THEN ABS(COALESCE(l.amount, 0)) ELSE 0 END), 0),
    COUNT(*)::bigint
  INTO
    v_all_time_awarded,
    v_all_time_redeemed,
    v_all_time_expired,
    v_award_count,
    v_total_voided,
    v_log_count
  FROM public.commander_member_comp_log l
  LEFT JOIN voided_ids vi
    ON vi.voided_id = l.id::text
  WHERE l.venue_id = p_venue_id;

  SELECT
    COALESCE(SUM(CASE WHEN t.transaction_type IN ('earn', 'bonus', 'award', 'manual', 'manual_award') AND t.amount > 0 THEN t.amount ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN t.transaction_type IN ('redeem', 'redemption', 'deduct') THEN ABS(t.amount) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN t.transaction_type IN ('expire', 'expired') THEN ABS(t.amount) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN t.transaction_type IN ('adjust', 'adjustment') THEN t.amount ELSE 0 END), 0),
    COUNT(*)::bigint
  INTO
    v_tx_awarded,
    v_tx_redeemed,
    v_tx_expired,
    v_tx_adjusted,
    v_tx_table_count
  FROM public.commander_comp_transactions t
  WHERE t.venue_id = p_venue_id;

  SELECT
    COALESCE(SUM(GREATEST(COALESCE(m.comp_balance, 0), 0)), 0),
    COUNT(*) FILTER (WHERE COALESCE(m.comp_balance, 0) > 0)::bigint,
    COALESCE(SUM(COALESCE(m.comp_lifetime_earned, 0)), 0),
    COALESCE(SUM(COALESCE(m.comp_lifetime_redeemed, 0)), 0)
  INTO
    v_active_balance_sum,
    v_members_with_balance,
    v_member_lifetime_earned_sum,
    v_member_lifetime_redeemed_sum
  FROM public.commander_members m
  WHERE m.venue_id = p_venue_id;

  SELECT
    COALESCE(SUM(GREATEST(COALESCE(b.current_balance, 0), 0)), 0),
    COALESCE(SUM(COALESCE(b.lifetime_earned, 0)), 0),
    COALESCE(SUM(COALESCE(b.lifetime_redeemed, 0)), 0),
    COALESCE(SUM(COALESCE(b.lifetime_expired, 0)), 0),
    COALESCE(SUM(COALESCE(b.lifetime_adjusted, 0)), 0)
  INTO
    v_balance_table_sum,
    v_lifetime_earned_sum,
    v_lifetime_redeemed_sum,
    v_lifetime_expired_sum,
    v_lifetime_adjusted_sum
  FROM public.commander_comp_balances b
  WHERE b.venue_id = p_venue_id;

  RETURN jsonb_build_object(
    'venue_id', p_venue_id,
    'all_time_awarded', v_all_time_awarded,
    'all_time_redeemed', v_all_time_redeemed,
    'all_time_expired', v_all_time_expired,
    'tx_count', v_award_count,
    'active_balance_sum', v_active_balance_sum,
    'total_awarded', v_all_time_awarded,
    'total_redeemed', v_all_time_redeemed,
    'total_expired', v_all_time_expired,
    'total_voided', v_total_voided,
    'log_count', v_log_count,
    'tx_awarded', v_tx_awarded,
    'tx_redeemed', v_tx_redeemed,
    'tx_expired', v_tx_expired,
    'tx_adjusted', v_tx_adjusted,
    'tx_table_count', v_tx_table_count,
    'active_member_balance_sum', v_active_balance_sum,
    'members_with_balance', v_members_with_balance,
    'member_lifetime_earned_sum', v_member_lifetime_earned_sum,
    'member_lifetime_redeemed_sum', v_member_lifetime_redeemed_sum,
    'balance_table_sum', v_balance_table_sum,
    'lifetime_earned_sum', v_lifetime_earned_sum,
    'lifetime_redeemed_sum', v_lifetime_redeemed_sum,
    'lifetime_expired_sum', v_lifetime_expired_sum,
    'lifetime_adjusted_sum', v_lifetime_adjusted_sum
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_comp_totals(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_comp_totals(integer) TO service_role;

-- ============================================================================
-- 6. public.fn_commander_comp_liability_aging (verbatim from 20261213064537)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_commander_comp_liability_aging(
  p_venue_id integer,
  p_expiry_days integer DEFAULT 0,
  p_warning_days integer DEFAULT 14,
  p_now timestamptz DEFAULT now(),
  p_member_limit integer DEFAULT 100,
  p_member_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $fn$
DECLARE
  v_expiry_days integer;
  v_warning_days integer;
  v_now timestamptz;
  v_limit integer;
  v_offset integer;
  v_result jsonb;
BEGIN
  IF p_venue_id IS NULL THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging: p_venue_id is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_expiry_days IS NOT NULL AND p_expiry_days < 0 THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging: p_expiry_days must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  IF p_warning_days IS NOT NULL AND p_warning_days < 0 THEN
    RAISE EXCEPTION 'fn_commander_comp_liability_aging: p_warning_days must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  v_expiry_days := COALESCE(p_expiry_days, 0);
  v_warning_days := COALESCE(p_warning_days, 14);
  v_now := COALESCE(p_now, now());
  v_limit := LEAST(GREATEST(COALESCE(p_member_limit, 100), 0), 500);
  v_offset := GREATEST(COALESCE(p_member_offset, 0), 0);

  WITH last_logs AS (
    SELECT
      l.member_id,
      MAX(l.created_at) AS last_log_at
    FROM public.commander_member_comp_log l
    WHERE l.venue_id = p_venue_id
      AND COALESCE(l.type, '') NOT IN ('void', 'expired')
      AND l.created_at IS NOT NULL
    GROUP BY l.member_id
  ),
  base AS (
    SELECT
      m.id,
      m.user_id,
      COALESCE(m.first_name, '') AS first_name,
      COALESCE(m.last_name, '') AS last_name,
      COALESCE(
        NULLIF(btrim(COALESCE(m.first_name, '') || ' ' || COALESCE(m.last_name, '')), ''),
        'Member'
      ) AS member_name,
      NULLIF(m.member_number, '') AS member_number,
      NULLIF(m.email, '') AS email,
      NULLIF(m.phone, '') AS phone,
      round(COALESCE(m.comp_balance, 0), 2) AS comp_balance,
      COALESCE(GREATEST(m.last_visit, ll.last_log_at), m.created_at) AS last_activity_at
    FROM public.commander_members m
    LEFT JOIN last_logs ll
      ON ll.member_id = m.id
    WHERE m.venue_id = p_venue_id
      AND COALESCE(m.comp_balance, 0) > 0
      AND round(COALESCE(m.comp_balance, 0), 2) > 0
  ),
  aged AS (
    SELECT
      b.id,
      b.user_id,
      b.first_name,
      b.last_name,
      b.member_name,
      b.member_number,
      b.email,
      b.phone,
      b.comp_balance,
      b.last_activity_at,
      CASE
        WHEN b.last_activity_at IS NOT NULL THEN
          GREATEST(0, floor(extract(epoch FROM (v_now - b.last_activity_at)) / 86400.0)::integer)
        ELSE 0
      END AS inactive_days
    FROM base b
  ),
  classified AS (
    SELECT
      a.id,
      a.user_id,
      a.first_name,
      a.last_name,
      a.member_name,
      a.member_number,
      a.email,
      a.phone,
      a.comp_balance,
      a.last_activity_at,
      a.inactive_days,
      CASE
        WHEN v_expiry_days > 0 AND a.last_activity_at IS NOT NULL THEN
          GREATEST(0, v_expiry_days - a.inactive_days)
        ELSE NULL::integer
      END AS days_until_expiry,
      (
        v_expiry_days > 0
        AND a.last_activity_at IS NOT NULL
        AND (v_expiry_days - a.inactive_days) <= 0
      ) AS eligible_for_expiry,
      (
        v_expiry_days > 0
        AND a.last_activity_at IS NOT NULL
        AND (v_expiry_days - a.inactive_days) > 0
        AND (v_expiry_days - a.inactive_days) <= v_warning_days
      ) AS expiring_soon,
      CASE
        WHEN v_expiry_days > 0 AND a.last_activity_at IS NOT NULL AND (v_expiry_days - a.inactive_days) <= 0 THEN
          'eligible_for_expiry'
        WHEN v_expiry_days > 0 AND a.last_activity_at IS NOT NULL AND (v_expiry_days - a.inactive_days) <= v_warning_days THEN
          'expiring_soon'
        ELSE 'active'
      END AS status
    FROM aged a
  ),
  summary AS (
    SELECT
      round(COALESCE(SUM(c.comp_balance), 0), 2) AS total_liability,
      COUNT(*)::integer AS active_member_count,
      COUNT(*) FILTER (WHERE c.expiring_soon)::integer AS expiring_soon_count,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.expiring_soon), 0), 2) AS expiring_soon_amount,
      COUNT(*) FILTER (WHERE c.eligible_for_expiry)::integer AS eligible_expiry_count,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.eligible_for_expiry), 0), 2) AS eligible_expiry_amount,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.inactive_days < 30), 0), 2) AS under_30,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.inactive_days >= 30 AND c.inactive_days < 90), 0), 2) AS days_30_89,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.inactive_days >= 90 AND c.inactive_days < 180), 0), 2) AS days_90_179,
      round(COALESCE(SUM(c.comp_balance) FILTER (WHERE c.inactive_days >= 180), 0), 2) AS days_180_plus
    FROM classified c
  ),
  expiring_top AS (
    SELECT
      jsonb_build_object(
        'id', c.id,
        'user_id', c.user_id,
        'first_name', c.first_name,
        'last_name', c.last_name,
        'member_name', c.member_name,
        'member_number', c.member_number,
        'email', c.email,
        'phone', c.phone,
        'comp_balance', c.comp_balance,
        'last_activity_at', CASE
          WHEN c.last_activity_at IS NOT NULL THEN
            to_char(c.last_activity_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          ELSE NULL
        END,
        'inactive_days', c.inactive_days,
        'days_until_expiry', c.days_until_expiry,
        'status', c.status,
        'eligible_for_expiry', c.eligible_for_expiry,
        'expiring_soon', c.expiring_soon
      ) AS item,
      COALESCE(c.days_until_expiry, 9999) AS sort_days,
      c.comp_balance AS sort_balance,
      c.id AS sort_id
    FROM classified c
    WHERE c.expiring_soon
    ORDER BY COALESCE(c.days_until_expiry, 9999) ASC, c.comp_balance DESC, c.id ASC
    LIMIT v_limit OFFSET v_offset
  ),
  eligible_top AS (
    SELECT
      jsonb_build_object(
        'id', c.id,
        'user_id', c.user_id,
        'first_name', c.first_name,
        'last_name', c.last_name,
        'member_name', c.member_name,
        'member_number', c.member_number,
        'email', c.email,
        'phone', c.phone,
        'comp_balance', c.comp_balance,
        'last_activity_at', CASE
          WHEN c.last_activity_at IS NOT NULL THEN
            to_char(c.last_activity_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          ELSE NULL
        END,
        'inactive_days', c.inactive_days,
        'days_until_expiry', c.days_until_expiry,
        'status', c.status,
        'eligible_for_expiry', c.eligible_for_expiry,
        'expiring_soon', c.expiring_soon
      ) AS item,
      c.comp_balance AS sort_balance,
      c.inactive_days AS sort_inactive,
      c.id AS sort_id
    FROM classified c
    WHERE c.eligible_for_expiry
    ORDER BY c.comp_balance DESC, c.inactive_days DESC, c.id ASC
    LIMIT v_limit OFFSET v_offset
  )
  SELECT jsonb_build_object(
    'policy', jsonb_build_object(
      'comp_expiry_days', v_expiry_days,
      'comp_expiry_warning_days', v_warning_days
    ),
    'total_liability', s.total_liability,
    'active_member_count', s.active_member_count,
    'expiring_soon_count', s.expiring_soon_count,
    'expiring_soon_amount', s.expiring_soon_amount,
    'eligible_expiry_count', s.eligible_expiry_count,
    'eligible_expiry_amount', s.eligible_expiry_amount,
    'aging_buckets', jsonb_build_object(
      'under_30', s.under_30,
      'days_30_89', s.days_30_89,
      'days_90_179', s.days_90_179,
      'days_180_plus', s.days_180_plus
    ),
    'expiring_soon_members', COALESCE(
      (SELECT jsonb_agg(et.item ORDER BY et.sort_days ASC, et.sort_balance DESC, et.sort_id ASC) FROM expiring_top et),
      '[]'::jsonb
    ),
    'eligible_members', COALESCE(
      (SELECT jsonb_agg(el.item ORDER BY el.sort_balance DESC, el.sort_inactive DESC, el.sort_id ASC) FROM eligible_top el),
      '[]'::jsonb
    ),
    'truncated_expiring_roster', (s.expiring_soon_count::bigint > (v_offset::bigint + v_limit::bigint)),
    'truncated_eligible_roster', (s.eligible_expiry_count::bigint > (v_offset::bigint + v_limit::bigint)),
    'truncated', (
      s.expiring_soon_count::bigint > (v_offset::bigint + v_limit::bigint)
      OR s.eligible_expiry_count::bigint > (v_offset::bigint + v_limit::bigint)
    ),
    'truncated_members', (
      s.expiring_soon_count::bigint > (v_offset::bigint + v_limit::bigint)
      OR s.eligible_expiry_count::bigint > (v_offset::bigint + v_limit::bigint)
    ),
    'truncated_logs', false,
    'member_limit', v_limit,
    'member_offset', v_offset,
    'source', 'rpc'
  )
  INTO v_result
  FROM summary s;

  RETURN v_result;
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer, integer)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_comp_liability_aging(integer, integer, integer, timestamptz, integer, integer) IS
  'Law-10.5 service-role-only STABLE SECURITY INVOKER RPC computing venue comp liability aging buckets, totals, and offset-paginated expiring-soon and eligible-for-expiry rosters with accurate truncation indicators.';

-- ============================================================================
-- 7. public.fn_commander_jackpot_ledger_mutate (verbatim from 20261213064537)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_commander_jackpot_ledger_mutate(
  p_venue_id integer,
  p_pool_key text,
  p_entry_type text,
  p_amount_cents bigint,
  p_notes text DEFAULT NULL,
  p_created_by text DEFAULT NULL,
  p_backup_pool_key text DEFAULT NULL,
  p_seed_amount_cents bigint DEFAULT 0,
  p_cage_player_name text DEFAULT NULL,
  p_cage_processed_by uuid DEFAULT NULL,
  p_cage_idempotency_key text DEFAULT NULL,
  p_tax_player_id uuid DEFAULT NULL,
  p_tax_event_date date DEFAULT NULL,
  p_tax_threshold numeric DEFAULT 600,
  p_tax_notes text DEFAULT NULL,
  p_now timestamptz DEFAULT now(),
  p_tax_event_type text DEFAULT 'bad_beat_jackpot',
  p_auto_drain_backup boolean DEFAULT false,
  p_target_pool_key text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $fn$
DECLARE
  c_no_tin_note CONSTANT text :=
    'Net Of Buy-In Under IRS W-2G Rules. Record At The Window Whether The Winner Furnished A Taxpayer ID. If It Is Refused, 24% Backup Withholding Applies To The Full Winnings. The W-2G Cannot Be Generated Until This Is Recorded.';
  v_pool_key text;
  v_entry_type text;
  v_notes text;
  v_created_by text;
  v_backup_pool_key text;
  v_effective_backup_key text := NULL;
  v_target_pool text := NULL;
  v_cage_idem text;
  v_transfer_idem text;
  v_ledger_idem text;
  v_tax_notes text;
  v_tax_source_tag text := NULL;
  v_tax_event_type text;
  v_auto_drain boolean;
  v_now timestamptz;
  v_write_now timestamptz;
  v_pool_last_at timestamptz := NULL;
  v_backup_last_at timestamptz := NULL;
  v_target_last_at timestamptz := NULL;
  v_lock_pool_a text;
  v_lock_pool_b text;
  v_seed_cents bigint;
  v_tax_threshold numeric;
  v_tax_event_date date;
  v_current_balance_cents bigint := 0;
  v_after_primary_cents bigint := 0;
  v_pool_balance_cents bigint := 0;
  v_target_balance_cents bigint := 0;
  v_after_target_cents bigint := 0;
  v_backup_balance_cents bigint := NULL;
  v_backup_transfer_cents bigint := 0;
  v_house_topup_cents bigint := 0;
  v_amount_dollars numeric := 0;
  v_entry public.commander_jackpot_ledger;
  v_existing_entry public.commander_jackpot_ledger;
  v_target_entry public.commander_jackpot_ledger;
  v_transfer_out_id uuid := NULL;
  v_seed_in_id uuid := NULL;
  v_house_topup_id uuid := NULL;
  v_backup_auto_seed jsonb := NULL;
  v_cage_tx_id uuid := NULL;
  v_cage_existing_venue_id integer := NULL;
  v_cage_existing_type text := NULL;
  v_cage_existing_amount numeric := NULL;
  v_cage_recorded boolean := false;
  v_tax_event_id uuid := NULL;
  v_record_tag text;
  v_prior_tin_status text := NULL;
  v_tin_status text := NULL;
  v_tin_status_at timestamptz := NULL;
  v_withholding_required boolean := false;
  v_withholding_rate numeric := NULL;
  v_withholding_amount numeric := NULL;
  v_final_tax_notes text := NULL;
  v_in_collision_id uuid := NULL;
BEGIN
  SET LOCAL lock_timeout = '2s';
  SET LOCAL statement_timeout = '8s';

  IF p_venue_id IS NULL THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_venue_id is required'
      USING ERRCODE = '22023';
  END IF;

  v_pool_key := btrim(COALESCE(p_pool_key, ''));
  IF v_pool_key = '' THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_pool_key is required'
      USING ERRCODE = '22023';
  END IF;

  v_entry_type := lower(btrim(COALESCE(p_entry_type, '')));
  IF v_entry_type NOT IN ('drop', 'payout', 'seed_in', 'adjustment', 'transfer') THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: invalid p_entry_type %',
      COALESCE(p_entry_type, '<null>')
      USING ERRCODE = '22023';
  END IF;

  IF p_amount_cents IS NULL THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_amount_cents is required'
      USING ERRCODE = '22023';
  END IF;

  IF v_entry_type IN ('drop', 'payout', 'seed_in', 'transfer') AND p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_amount_cents must be positive for %',
      v_entry_type
      USING ERRCODE = '22023';
  END IF;

  IF v_entry_type = 'adjustment' AND p_amount_cents = 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_amount_cents must be non-zero for adjustment'
      USING ERRCODE = '22023';
  END IF;

  v_seed_cents := COALESCE(p_seed_amount_cents, 0);
  IF v_seed_cents < 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_seed_amount_cents must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  v_tax_threshold := COALESCE(p_tax_threshold, 600);
  IF v_tax_threshold < 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_tax_threshold must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  v_tax_event_type := lower(COALESCE(NULLIF(btrim(COALESCE(p_tax_event_type, '')), ''), 'bad_beat_jackpot'));
  IF v_tax_event_type NOT IN ('high_hand', 'bad_beat_jackpot', 'cash_jackpot', 'promotion', 'tournament_win', 'other') THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: invalid p_tax_event_type %',
      COALESCE(p_tax_event_type, '<null>')
      USING ERRCODE = '22023';
  END IF;

  v_notes := NULLIF(btrim(COALESCE(p_notes, '')), '');
  v_created_by := NULLIF(btrim(COALESCE(p_created_by, '')), '');
  v_backup_pool_key := NULLIF(btrim(COALESCE(p_backup_pool_key, '')), '');
  v_target_pool := NULLIF(btrim(COALESCE(p_target_pool_key, '')), '');
  v_cage_idem := NULLIF(btrim(COALESCE(p_cage_idempotency_key, '')), '');
  v_transfer_idem := COALESCE(NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''), v_cage_idem);
  v_tax_notes := NULLIF(btrim(COALESCE(p_tax_notes, '')), '');
  v_auto_drain := COALESCE(p_auto_drain_backup, false);
  v_now := COALESCE(p_now, now());

  IF v_entry_type = 'transfer' THEN
    IF v_target_pool IS NULL OR v_target_pool = v_pool_key THEN
      RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: valid distinct p_target_pool_key is required for transfer'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_entry_type = 'payout' THEN
    IF v_seed_cents > 0 AND v_backup_pool_key IS NOT NULL AND v_backup_pool_key = v_pool_key THEN
      RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: p_backup_pool_key must differ from p_pool_key'
        USING ERRCODE = '22023';
    END IF;
    IF v_backup_pool_key IS NOT NULL THEN
      v_effective_backup_key := v_backup_pool_key;
    ELSIF v_auto_drain AND v_pool_key = 'primary_bbj' THEN
      v_effective_backup_key := 'backup_bbj';
    END IF;
    IF v_effective_backup_key IS NOT NULL AND v_effective_backup_key = v_pool_key THEN
      RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: backup pool key must differ from p_pool_key'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Strict total-order advisory lock hierarchy: venue lock first, then
  -- canonical ordered per-pool locks to eliminate deadlocks across concurrent
  -- payouts, auto-drains, and cross-pool transfers.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text, 0)
  );

  IF v_entry_type = 'transfer' THEN
    v_lock_pool_a := LEAST(v_pool_key, v_target_pool);
    v_lock_pool_b := GREATEST(v_pool_key, v_target_pool);
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_lock_pool_a, 0)
    );
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_lock_pool_b, 0)
    );

    IF v_transfer_idem IS NOT NULL THEN
      SELECT l.*
        INTO v_entry
        FROM public.commander_jackpot_ledger l
       WHERE l.idempotency_key = v_transfer_idem
       LIMIT 1;

      IF FOUND THEN
        SELECT l.*
          INTO v_target_entry
          FROM public.commander_jackpot_ledger l
         WHERE l.idempotency_key = v_transfer_idem || ':in'
           AND l.venue_id = p_venue_id
         LIMIT 1;

        IF v_entry.venue_id IS DISTINCT FROM p_venue_id
           OR v_entry.pool_key IS DISTINCT FROM v_pool_key
           OR v_entry.entry_type IS DISTINCT FROM 'adjustment'
           OR v_entry.amount_cents IS DISTINCT FROM (-p_amount_cents)
           OR v_target_entry.id IS NULL
           OR v_target_entry.entry_type IS DISTINCT FROM 'seed_in'
           OR v_target_entry.pool_key IS DISTINCT FROM v_target_pool
           OR v_target_entry.amount_cents IS DISTINCT FROM p_amount_cents THEN
          RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict'
            USING ERRCODE = '23505';
        END IF;

        RETURN jsonb_build_object(
          'entry', to_jsonb(v_entry),
          'target_entry', to_jsonb(v_target_entry),
          'balance_after_cents', v_entry.balance_after_cents,
          'target_balance_after_cents', v_target_entry.balance_after_cents,
          'pool_balance_cents', v_entry.balance_after_cents,
          'target_pool_balance_cents', v_target_entry.balance_after_cents,
          'replayed', true,
          'backup_auto_seed', NULL,
          'cage_recorded', false,
          'cage_tx_id', NULL,
          'tax_event_id', NULL,
          'backup_balance_cents', NULL
        );
      END IF;

      SELECT l.id
        INTO v_in_collision_id
        FROM public.commander_jackpot_ledger l
       WHERE l.idempotency_key = v_transfer_idem || ':in'
       LIMIT 1;
      IF v_in_collision_id IS NOT NULL THEN
        RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict'
          USING ERRCODE = '23505';
      END IF;
    END IF;

    SELECT l.balance_after_cents, l.created_at
      INTO v_current_balance_cents, v_pool_last_at
      FROM public.commander_jackpot_ledger l
     WHERE l.venue_id = p_venue_id
       AND l.pool_key = v_pool_key
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 1;
    v_current_balance_cents := COALESCE(v_current_balance_cents, 0);

    IF v_current_balance_cents < p_amount_cents THEN
      RAISE EXCEPTION 'Insufficient Pool Balance'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT l.balance_after_cents, l.created_at
      INTO v_target_balance_cents, v_target_last_at
      FROM public.commander_jackpot_ledger l
     WHERE l.venue_id = p_venue_id
       AND l.pool_key = v_target_pool
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 1;
    v_target_balance_cents := COALESCE(v_target_balance_cents, 0);

    v_write_now := GREATEST(
      v_now,
      COALESCE(v_pool_last_at + interval '1 millisecond', v_now),
      COALESCE(v_target_last_at + interval '1 millisecond', v_now)
    );

    v_after_primary_cents := v_current_balance_cents - p_amount_cents;
    v_after_target_cents := v_target_balance_cents + p_amount_cents;

    INSERT INTO public.commander_jackpot_ledger
      (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at, idempotency_key)
    VALUES
      (p_venue_id,
       v_pool_key,
       'adjustment',
       -p_amount_cents,
       v_after_primary_cents,
       '[TRANSFER_TO:' || v_target_pool || '] ' || COALESCE(v_notes, 'Transfer'),
       v_created_by,
       v_write_now,
       v_transfer_idem)
    RETURNING * INTO v_entry;

    INSERT INTO public.commander_jackpot_ledger
      (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at, idempotency_key)
    VALUES
      (p_venue_id,
       v_target_pool,
       'seed_in',
       p_amount_cents,
       v_after_target_cents,
       '[TRANSFER_FROM:' || v_pool_key || '] ' || COALESCE(v_notes, 'Transfer'),
       v_created_by,
       v_write_now,
       CASE WHEN v_transfer_idem IS NOT NULL THEN v_transfer_idem || ':in' ELSE NULL END)
    RETURNING * INTO v_target_entry;

    RETURN jsonb_build_object(
      'entry', to_jsonb(v_entry),
      'target_entry', to_jsonb(v_target_entry),
      'balance_after_cents', v_after_primary_cents,
      'target_balance_after_cents', v_after_target_cents,
      'pool_balance_cents', v_after_primary_cents,
      'target_pool_balance_cents', v_after_target_cents,
      'replayed', false,
      'backup_auto_seed', NULL,
      'cage_recorded', false,
      'cage_tx_id', NULL,
      'tax_event_id', NULL,
      'backup_balance_cents', NULL
    );
  END IF;

  IF v_effective_backup_key IS NOT NULL THEN
    v_lock_pool_a := LEAST(v_pool_key, v_effective_backup_key);
    v_lock_pool_b := GREATEST(v_pool_key, v_effective_backup_key);
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_lock_pool_a, 0)
    );
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_lock_pool_b, 0)
    );
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('commander_jackpot_ledger:' || p_venue_id::text || ':' || v_pool_key, 0)
    );
  END IF;

  -- Enforce idempotency across ALL non-transfer mutations (including payout
  -- retries using p_cage_idempotency_key) before reading/mutating pool balances.
  v_ledger_idem := COALESCE(
    NULLIF(btrim(COALESCE(p_idempotency_key, '')), ''),
    CASE WHEN v_entry_type = 'payout' THEN v_cage_idem ELSE NULL END
  );

  IF v_ledger_idem IS NOT NULL THEN
    SELECT l.*
      INTO v_existing_entry
      FROM public.commander_jackpot_ledger l
     WHERE l.idempotency_key = v_ledger_idem
     LIMIT 1;

    IF FOUND THEN
      IF v_existing_entry.venue_id IS DISTINCT FROM p_venue_id
         OR v_existing_entry.pool_key IS DISTINCT FROM v_pool_key
         OR v_existing_entry.entry_type IS DISTINCT FROM v_entry_type
         OR v_existing_entry.amount_cents IS DISTINCT FROM p_amount_cents THEN
        RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict'
          USING ERRCODE = '23505';
      END IF;

      IF v_entry_type = 'payout' AND v_cage_idem IS NOT NULL THEN
        SELECT ct.id
          INTO v_cage_tx_id
          FROM public.commander_cash_transactions ct
         WHERE ct.idempotency_key = v_cage_idem
           AND ct.venue_id = p_venue_id
         LIMIT 1;
        v_cage_recorded := (v_cage_tx_id IS NOT NULL);
      END IF;

      IF v_entry_type = 'payout' AND p_tax_player_id IS NOT NULL THEN
        SELECT te.id
          INTO v_tax_event_id
          FROM public.commander_tax_events te
         WHERE te.venue_id = p_venue_id
           AND position('[RECORD_ID:' || v_existing_entry.id::text || ']' IN COALESCE(te.notes, '')) > 0
         ORDER BY te.created_at DESC
         LIMIT 1;
      END IF;

      SELECT l.balance_after_cents
        INTO v_pool_balance_cents
        FROM public.commander_jackpot_ledger l
       WHERE l.venue_id = p_venue_id
         AND l.pool_key = v_pool_key
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT 1;
      v_pool_balance_cents := COALESCE(v_pool_balance_cents, v_existing_entry.balance_after_cents);

      IF v_effective_backup_key IS NOT NULL THEN
        SELECT l.balance_after_cents
          INTO v_backup_balance_cents
          FROM public.commander_jackpot_ledger l
         WHERE l.venue_id = p_venue_id
           AND l.pool_key = v_effective_backup_key
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT 1;
      END IF;

      RETURN jsonb_build_object(
        'entry', to_jsonb(v_existing_entry),
        'backup_auto_seed', NULL,
        'cage_recorded', v_cage_recorded,
        'cage_tx_id', v_cage_tx_id,
        'tax_event_id', v_tax_event_id,
        'pool_balance_cents', v_pool_balance_cents,
        'balance_after_cents', v_existing_entry.balance_after_cents,
        'backup_balance_cents', v_backup_balance_cents,
        'replayed', true
      );
    END IF;
  END IF;

  SELECT l.balance_after_cents, l.created_at
    INTO v_current_balance_cents, v_pool_last_at
    FROM public.commander_jackpot_ledger l
   WHERE l.venue_id = p_venue_id
     AND l.pool_key = v_pool_key
   ORDER BY l.created_at DESC, l.id DESC
   LIMIT 1;
  v_current_balance_cents := COALESCE(v_current_balance_cents, 0);

  IF v_effective_backup_key IS NOT NULL THEN
    SELECT l.balance_after_cents, l.created_at
      INTO v_backup_balance_cents, v_backup_last_at
      FROM public.commander_jackpot_ledger l
     WHERE l.venue_id = p_venue_id
       AND l.pool_key = v_effective_backup_key
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 1;
    v_backup_balance_cents := GREATEST(0::bigint, COALESCE(v_backup_balance_cents, 0));
  END IF;

  -- Guarantee strictly monotonic ledger timestamps under the venue lock so
  -- lock-wait inversion or +2ms auto-seed entries never mask a later mutation.
  v_write_now := GREATEST(
    v_now,
    COALESCE(v_pool_last_at + interval '1 millisecond', v_now),
    COALESCE(v_backup_last_at + interval '1 millisecond', v_now)
  );

  IF v_entry_type = 'payout' THEN
    v_after_primary_cents := v_current_balance_cents - p_amount_cents;
  ELSE
    v_after_primary_cents := v_current_balance_cents + p_amount_cents;
  END IF;

  IF v_after_primary_cents < 0 THEN
    RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: resulting balance cannot be negative for pool % (current %, change %)',
      v_pool_key, v_current_balance_cents, p_amount_cents
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.commander_jackpot_ledger
    (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at, idempotency_key)
  VALUES
    (p_venue_id, v_pool_key, v_entry_type, p_amount_cents, v_after_primary_cents,
     v_notes, v_created_by, v_write_now, v_ledger_idem)
  RETURNING * INTO v_entry;

  v_pool_balance_cents := v_after_primary_cents;

  IF v_entry_type = 'payout' THEN
    v_amount_dollars := round(p_amount_cents / 100.0, 2);

    IF v_seed_cents > 0 THEN
      IF v_effective_backup_key IS NOT NULL THEN
        v_backup_transfer_cents := LEAST(v_seed_cents, COALESCE(v_backup_balance_cents, 0));
      ELSE
        v_backup_transfer_cents := 0;
      END IF;

      IF v_backup_transfer_cents > 0 THEN
        v_backup_balance_cents := v_backup_balance_cents - v_backup_transfer_cents;
        v_pool_balance_cents := v_pool_balance_cents + v_backup_transfer_cents;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_effective_backup_key, 'transfer_out', v_backup_transfer_cents, v_backup_balance_cents,
           'Auto-Seed Transfer Out To ' || v_pool_key, v_created_by, v_write_now + interval '1 millisecond')
        RETURNING id INTO v_transfer_out_id;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_pool_key, 'seed_in', v_backup_transfer_cents, v_pool_balance_cents,
           'Auto-Seeded From ' || v_effective_backup_key, v_created_by, v_write_now + interval '1 millisecond')
        RETURNING id INTO v_seed_in_id;
      END IF;

      v_house_topup_cents := v_seed_cents - v_backup_transfer_cents;
      IF v_house_topup_cents > 0 THEN
        v_pool_balance_cents := v_pool_balance_cents + v_house_topup_cents;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_pool_key, 'seed_in', v_house_topup_cents, v_pool_balance_cents,
           CASE
             WHEN v_effective_backup_key IS NOT NULL THEN
               'House Top-Up Seed After Backup (' || v_effective_backup_key || ')'
             ELSE 'House Seed In'
           END,
           v_created_by, v_write_now + interval '2 milliseconds')
        RETURNING id INTO v_house_topup_id;
      END IF;

      v_backup_auto_seed := jsonb_build_object(
        'seeded', (v_backup_transfer_cents > 0 OR v_house_topup_cents > 0),
        'requested_seed_cents', v_seed_cents,
        'backup_pool_key', v_effective_backup_key,
        'main_pool_key', v_pool_key,
        'backup_transfer_cents', v_backup_transfer_cents,
        'house_topup_cents', v_house_topup_cents,
        'transfer_amount', round(v_backup_transfer_cents / 100.0, 2),
        'house_topup_amount', round(v_house_topup_cents / 100.0, 2),
        'backup_balance_cents', v_backup_balance_cents,
        'backup_seed_balance_after_cents', v_backup_balance_cents,
        'main_balance_cents', v_pool_balance_cents,
        'main_balance_after_cents', v_pool_balance_cents,
        'backup_balance_after', CASE
          WHEN v_backup_balance_cents IS NOT NULL THEN round(v_backup_balance_cents / 100.0, 2)
          ELSE NULL
        END,
        'backup_seed_balance_after', CASE
          WHEN v_backup_balance_cents IS NOT NULL THEN round(v_backup_balance_cents / 100.0, 2)
          ELSE NULL
        END,
        'main_balance_after', round(v_pool_balance_cents / 100.0, 2),
        'transfer_out_entry_id', v_transfer_out_id,
        'seed_in_entry_id', v_seed_in_id,
        'house_topup_entry_id', v_house_topup_id
      );
    ELSIF v_auto_drain AND v_after_primary_cents = 0 AND v_effective_backup_key IS NOT NULL THEN
      v_backup_transfer_cents := GREATEST(0::bigint, COALESCE(v_backup_balance_cents, 0));
      v_house_topup_cents := 0;
      v_house_topup_id := NULL;

      IF v_backup_transfer_cents > 0 THEN
        v_backup_balance_cents := v_backup_balance_cents - v_backup_transfer_cents;
        v_pool_balance_cents := v_pool_balance_cents + v_backup_transfer_cents;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_effective_backup_key, 'transfer_out', v_backup_transfer_cents, v_backup_balance_cents,
           'Auto-Seed Transfer Out To ' || v_pool_key, v_created_by, v_write_now + interval '1 millisecond')
        RETURNING id INTO v_transfer_out_id;

        INSERT INTO public.commander_jackpot_ledger
          (venue_id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at)
        VALUES
          (p_venue_id, v_pool_key, 'seed_in', v_backup_transfer_cents, v_pool_balance_cents,
           'Auto-Seeded From ' || v_effective_backup_key, v_created_by, v_write_now + interval '1 millisecond')
        RETURNING id INTO v_seed_in_id;
      END IF;

      v_backup_auto_seed := jsonb_build_object(
        'seeded', (v_backup_transfer_cents > 0),
        'requested_seed_cents', v_backup_transfer_cents,
        'backup_pool_key', v_effective_backup_key,
        'main_pool_key', v_pool_key,
        'backup_transfer_cents', v_backup_transfer_cents,
        'house_topup_cents', 0::bigint,
        'transfer_amount', round(v_backup_transfer_cents / 100.0, 2),
        'house_topup_amount', 0::numeric,
        'backup_balance_cents', v_backup_balance_cents,
        'backup_seed_balance_after_cents', v_backup_balance_cents,
        'main_balance_cents', v_pool_balance_cents,
        'main_balance_after_cents', v_pool_balance_cents,
        'backup_balance_after', round(COALESCE(v_backup_balance_cents, 0) / 100.0, 2),
        'backup_seed_balance_after', round(COALESCE(v_backup_balance_cents, 0) / 100.0, 2),
        'main_balance_after', round(v_pool_balance_cents / 100.0, 2),
        'transfer_out_entry_id', v_transfer_out_id,
        'seed_in_entry_id', v_seed_in_id,
        'house_topup_entry_id', NULL
      );
    END IF;

    IF v_cage_idem IS NOT NULL THEN
      INSERT INTO public.commander_cash_transactions
        (venue_id, player_name, type, amount, payment_method, processed_by, notes, idempotency_key, created_at)
      VALUES
        (p_venue_id,
         left(COALESCE(NULLIF(btrim(COALESCE(p_cage_player_name, '')), ''), 'Jackpot Winner'), 120),
         'cash_out',
         v_amount_dollars,
         'cash',
         p_cage_processed_by,
         left('[PROMO PAYOUT] ' || COALESCE(v_notes, v_pool_key), 500),
         v_cage_idem,
         v_now)
      ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
      RETURNING id INTO v_cage_tx_id;

      IF v_cage_tx_id IS NULL THEN
        SELECT ct.id, ct.venue_id, ct.type, ct.amount
          INTO v_cage_tx_id, v_cage_existing_venue_id, v_cage_existing_type, v_cage_existing_amount
          FROM public.commander_cash_transactions ct
         WHERE ct.idempotency_key = v_cage_idem
         LIMIT 1;

        IF v_cage_tx_id IS NULL
           OR v_cage_existing_venue_id IS DISTINCT FROM p_venue_id
           OR v_cage_existing_type IS DISTINCT FROM 'cash_out'
           OR round(COALESCE(v_cage_existing_amount, 0), 2) IS DISTINCT FROM v_amount_dollars THEN
          RAISE EXCEPTION 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict'
            USING ERRCODE = '23505';
        END IF;
      END IF;
      v_cage_recorded := (v_cage_tx_id IS NOT NULL);
    END IF;

    IF p_tax_player_id IS NOT NULL AND (p_amount_cents / 100.0) >= v_tax_threshold THEN
      v_tax_event_date := COALESCE(p_tax_event_date, (v_now AT TIME ZONE 'UTC')::date);
      v_record_tag := '[RECORD_ID:' || v_entry.id::text || ']';
      v_tax_source_tag := substring(COALESCE(v_tax_notes, '') FROM '(\[Source:[^\]]+\])');

      SELECT te.id
        INTO v_tax_event_id
        FROM public.commander_tax_events te
       WHERE te.venue_id = p_venue_id
         AND te.player_id = p_tax_player_id
         AND te.event_type = v_tax_event_type
         AND te.event_date = v_tax_event_date
         AND (
           position(v_record_tag IN COALESCE(te.notes, '')) > 0
           OR (v_tax_source_tag IS NOT NULL AND position(v_tax_source_tag IN COALESCE(te.notes, '')) > 0)
         )
       ORDER BY te.created_at DESC
       LIMIT 1;

      IF v_tax_event_id IS NULL THEN
        SELECT te.tin_status
          INTO v_prior_tin_status
          FROM public.commander_tax_events te
         WHERE te.venue_id = p_venue_id
           AND te.player_id = p_tax_player_id
           AND te.tin_status IS NOT NULL
         ORDER BY COALESCE(te.tin_status_at, te.created_at) DESC, te.created_at DESC, te.id DESC
         LIMIT 1;

        IF v_prior_tin_status = 'refused' THEN
          v_tin_status := 'refused';
          v_tin_status_at := v_now;
          v_withholding_required := true;
          v_withholding_rate := 0.24;
          v_withholding_amount := round(v_amount_dollars * 0.24, 2);
        ELSIF v_prior_tin_status = 'on_file' THEN
          v_tin_status := 'on_file';
          v_tin_status_at := v_now;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        ELSE
          v_tin_status := NULL;
          v_tin_status_at := NULL;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        END IF;

        v_final_tax_notes := NULLIF(btrim(concat_ws(
          ' ',
          v_tax_notes,
          CASE
            WHEN v_tax_notes IS NULL OR position(v_record_tag IN v_tax_notes) = 0 THEN v_record_tag
            ELSE NULL
          END,
          CASE
            WHEN v_tin_status IS NULL AND (v_tax_notes IS NULL OR position(c_no_tin_note IN v_tax_notes) = 0) THEN c_no_tin_note
            ELSE NULL
          END
        )), '');

        INSERT INTO public.commander_tax_events
          (venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount,
           tin_status, tin_status_at, withholding_required, withholding_rate, withholding_amount,
           w2g_generated, notes, created_at)
        VALUES
          (p_venue_id, p_tax_player_id, v_tax_event_type, v_tax_event_date, v_amount_dollars, 0, v_amount_dollars,
           v_tin_status, v_tin_status_at, v_withholding_required, v_withholding_rate, v_withholding_amount,
           false, v_final_tax_notes, v_now)
        RETURNING id INTO v_tax_event_id;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'entry', to_jsonb(v_entry),
    'backup_auto_seed', v_backup_auto_seed,
    'cage_recorded', v_cage_recorded,
    'cage_tx_id', v_cage_tx_id,
    'tax_event_id', v_tax_event_id,
    'pool_balance_cents', v_pool_balance_cents,
    'balance_after_cents', v_pool_balance_cents,
    'backup_balance_cents', v_backup_balance_cents,
    'replayed', false
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz, text, boolean, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz, text, boolean, text, text)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_jackpot_ledger_mutate(integer, text, text, bigint, text, text, text, bigint, text, uuid, text, uuid, date, numeric, text, timestamptz, text, boolean, text, text) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic jackpot pool ledger mutation RPC. Enforces canonical lock ordering, validates W-2G event_type and TIN withholding carryover, supports zero-topup backup auto-drain, and executes atomic idempotent pool-to-pool transfers.';

-- ============================================================================
-- 8. public.fn_commander_promo_payout_atomic (verbatim from 20261213064537)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_commander_promo_payout_atomic(
  p_venue_id integer,
  p_source_kind text,
  p_record_id uuid,
  p_action text,
  p_prize_amount numeric DEFAULT NULL,
  p_player_name text DEFAULT NULL,
  p_player_id uuid DEFAULT NULL,
  p_table_number integer DEFAULT NULL,
  p_promotion_id uuid DEFAULT NULL,
  p_staff_id uuid DEFAULT NULL,
  p_staff_name text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_metadata jsonb DEFAULT NULL,
  p_cage_idempotency_key text DEFAULT NULL,
  p_tax_event_type text DEFAULT NULL,
  p_tax_event_date date DEFAULT NULL,
  p_tax_threshold numeric DEFAULT 600,
  p_print_payload jsonb DEFAULT NULL,
  p_now timestamptz DEFAULT now(),
  p_linked_promotion_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $fn$
DECLARE
  c_no_tin_note CONSTANT text :=
    'Net Of Buy-In Under IRS W-2G Rules. Record At The Window Whether The Winner Furnished A Taxpayer ID. If It Is Refused, 24% Backup Withholding Applies To The Full Winnings. The W-2G Cannot Be Generated Until This Is Recorded.';
  v_source_kind text;
  v_action text;
  v_now timestamptz;
  v_now_iso text;
  v_cage_idem text;
  v_effective_cage_idem text;
  v_tax_threshold numeric;
  v_tax_event_date date;
  v_tax_type text;
  v_tax_notes text;
  v_record_tag text;
  v_source_tag text;
  v_linked_record_tag text := NULL;
  v_linked_source_tag text := NULL;
  v_amount numeric := 0;
  v_player_id uuid := NULL;
  v_player_name text := 'Winner';
  v_table_number integer := NULL;
  v_cage_label text := 'Promotion Payout';
  v_hh public.commander_high_hands;
  v_award public.commander_promotion_awards;
  v_linked_award public.commander_promotion_awards;
  v_linked_award_id uuid := NULL;
  v_linked_award_voided_count integer := 0;
  v_linked_hh_id uuid := NULL;
  v_linked_hh_text text := NULL;
  v_linked_hh_voided boolean := false;
  v_probe_award_type text := NULL;
  v_probe_meta jsonb := NULL;
  v_probe_notes text := NULL;
  v_record jsonb := NULL;
  v_cage_tx_id uuid := NULL;
  v_cage_existing_venue_id integer := NULL;
  v_cage_existing_type text := NULL;
  v_cage_existing_amount numeric := NULL;
  v_tax_event_id uuid := NULL;
  v_prior_tin_status text := NULL;
  v_tin_status text := NULL;
  v_tin_status_at timestamptz := NULL;
  v_withholding_required boolean := false;
  v_withholding_rate numeric := NULL;
  v_withholding_amount numeric := NULL;
  v_tax_deleted integer := 0;
  v_tax_annotated integer := 0;
  v_tax_voided_count integer := 0;
  v_print_job_id uuid := NULL;
  v_meta_patch jsonb;
  v_linked_promo_exists boolean := false;
BEGIN
  SET LOCAL lock_timeout = '2s';
  SET LOCAL statement_timeout = '8s';

  IF p_venue_id IS NULL OR p_record_id IS NULL THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_venue_id and p_record_id are required'
      USING ERRCODE = '22023';
  END IF;

  v_source_kind := lower(btrim(COALESCE(p_source_kind, '')));
  IF v_source_kind NOT IN ('high_hand', 'award') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: invalid p_source_kind %',
      COALESCE(p_source_kind, '<null>')
      USING ERRCODE = '22023';
  END IF;

  v_action := lower(btrim(COALESCE(p_action, '')));
  IF v_action NOT IN ('pay', 'void') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: invalid p_action %',
      COALESCE(p_action, '<null>')
      USING ERRCODE = '22023';
  END IF;

  IF p_prize_amount IS NOT NULL AND p_prize_amount < 0 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_prize_amount must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  v_tax_threshold := COALESCE(p_tax_threshold, 600);
  IF v_tax_threshold < 0 THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_tax_threshold must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  IF p_metadata IS NOT NULL AND jsonb_typeof(p_metadata) <> 'object' THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_metadata must be a JSON object'
      USING ERRCODE = '22023';
  END IF;

  v_tax_type := lower(COALESCE(
    NULLIF(btrim(COALESCE(p_tax_event_type, '')), ''),
    CASE WHEN v_source_kind = 'high_hand' THEN 'high_hand' ELSE 'promotion' END
  ));
  IF v_tax_type NOT IN ('high_hand', 'bad_beat_jackpot', 'cash_jackpot', 'promotion', 'tournament_win', 'other') THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: invalid p_tax_event_type %',
      COALESCE(p_tax_event_type, '<null>')
      USING ERRCODE = '22023';
  END IF;

  IF p_promotion_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.commander_promotions p
     WHERE p.id = p_promotion_id
       AND p.venue_id = p_venue_id
  ) THEN
    RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion_id % does not belong to venue %',
      p_promotion_id, p_venue_id
      USING ERRCODE = '22023';
  END IF;

  v_now := COALESCE(p_now, now());
  v_now_iso := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_cage_idem := NULLIF(btrim(COALESCE(p_cage_idempotency_key, '')), '');
  v_record_tag := '[RECORD_ID:' || p_record_id::text || ']';
  v_source_tag := CASE
    WHEN v_source_kind = 'high_hand' THEN '[Source: high-hand:' || p_record_id::text || ']'
    ELSE '[Source: award:' || p_record_id::text || ']'
  END;

  IF v_source_kind = 'high_hand' THEN
    -- Canonical per-high-hand advisory lock shared with linked award void path
    -- so concurrent high-hand void and linked award void cannot AB-BA deadlock.
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('cmd_hh_award_link:' || p_venue_id::text || ':' || p_record_id::text, 0)
    );

    SELECT *
      INTO v_hh
      FROM public.commander_high_hands h
     WHERE h.id = p_record_id
       AND h.venue_id = p_venue_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'fn_commander_promo_payout_atomic: high hand % not found for venue %',
        p_record_id, p_venue_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_action = 'pay' THEN
      IF v_hh.status = 'paid' OR COALESCE(v_hh.notes, '') LIKE '%[PAID%' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: high hand % is already paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;
      IF v_hh.status = 'rejected' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: rejected high hand % cannot be paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      IF p_linked_promotion_id IS NOT NULL THEN
        SELECT EXISTS (
          SELECT 1
            FROM public.commander_promotions p
           WHERE p.id = p_linked_promotion_id
             AND p.venue_id = p_venue_id
        ) INTO v_linked_promo_exists;

        IF NOT v_linked_promo_exists THEN
          RAISE EXCEPTION 'fn_commander_promo_payout_atomic: p_linked_promotion_id % not found for venue %',
            p_linked_promotion_id, p_venue_id
            USING ERRCODE = '22023';
        END IF;
      END IF;

      v_amount := round(COALESCE(p_prize_amount, v_hh.prize_amount, 0), 2);
      v_player_name := COALESCE(
        NULLIF(btrim(COALESCE(p_player_name, '')), ''),
        NULLIF(btrim(COALESCE(v_hh.player_name, '')), ''),
        'High Hand Winner'
      );
      v_table_number := COALESCE(p_table_number, v_hh.table_number);
      v_cage_label := 'High Hand' || CASE
        WHEN v_table_number IS NOT NULL AND v_table_number > 0 THEN ' Table ' || v_table_number::text
        ELSE ''
      END;

      UPDATE public.commander_high_hands h
         SET status       = 'paid',
             verified     = true,
             verified_by  = COALESCE(h.verified_by, p_staff_id),
             verified_at  = COALESCE(h.verified_at, v_now),
             prize_amount = v_amount,
             promotion_id = COALESCE(p_promotion_id, p_linked_promotion_id, h.promotion_id),
             player_name  = COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), h.player_name),
             player_id    = COALESCE(p_player_id, h.player_id),
             table_number = v_table_number,
             notes        = COALESCE(p_notes, h.notes),
             updated_at   = v_now
       WHERE h.id = p_record_id
         AND h.venue_id = p_venue_id
      RETURNING h.* INTO v_hh;

      v_player_id := v_hh.player_id;
      v_record := to_jsonb(v_hh);

      IF p_linked_promotion_id IS NOT NULL THEN
        SELECT a.*
          INTO v_linked_award
          FROM public.commander_promotion_awards a
         WHERE a.venue_id = p_venue_id
           AND a.promotion_id = p_linked_promotion_id
           AND a.status IS DISTINCT FROM 'void'
           AND (
             a.metadata->>'high_hand_id' = p_record_id::text
             OR a.notes = 'High Hand ID ' || p_record_id::text
           )
         ORDER BY a.created_at DESC
         LIMIT 1
         FOR UPDATE;

        IF FOUND THEN
          IF v_linked_award.status IS DISTINCT FROM 'paid' THEN
            UPDATE public.commander_promotion_awards a
               SET status      = 'paid',
                   prize_value = v_amount,
                   player_id   = COALESCE(v_player_id, a.player_id),
                   player_name = COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), a.player_name),
                   approved_by = COALESCE(a.approved_by, p_staff_id),
                   approved_at = COALESCE(a.approved_at, v_now),
                   paid_at     = COALESCE(a.paid_at, v_now),
                   metadata    = COALESCE(a.metadata, '{}'::jsonb) || COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('high_hand_id', p_record_id)
             WHERE a.id = v_linked_award.id
               AND a.venue_id = p_venue_id
            RETURNING a.* INTO v_linked_award;
          END IF;
        ELSE
          INSERT INTO public.commander_promotion_awards
            (venue_id, promotion_id, player_id, player_name, award_type, prize_value,
             prize_description, status, approved_by, approved_at, paid_at, notes, metadata)
          VALUES
            (p_venue_id,
             p_linked_promotion_id,
             v_player_id,
             COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), NULLIF(btrim(COALESCE(v_hh.player_name, '')), ''), 'Player'),
             'high_hand',
             v_amount,
             COALESCE(NULLIF(btrim(COALESCE(v_hh.hand_rank, '')), ''), 'High Hand Winner'),
             'paid',
             p_staff_id,
             v_now,
             v_now,
             'High Hand ID ' || p_record_id::text,
             COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('high_hand_id', p_record_id))
          RETURNING * INTO v_linked_award;
        END IF;

        v_linked_award_id := v_linked_award.id;
      END IF;
    ELSE
      IF v_hh.status = 'rejected' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: high hand % is already rejected',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE public.commander_high_hands h
         SET status      = 'rejected',
             verified    = false,
             verified_at = NULL,
             verified_by = NULL,
             notes       = COALESCE(p_notes, h.notes),
             updated_at  = v_now
       WHERE h.id = p_record_id
         AND h.venue_id = p_venue_id
      RETURNING h.* INTO v_hh;

      -- Symmetric cascade: void any venue-scoped linked high-hand promotion awards.
      UPDATE public.commander_promotion_awards a
         SET status   = 'void',
             metadata = COALESCE(a.metadata, '{}'::jsonb) || jsonb_build_object(
               'updated_by', p_staff_id,
               'updated_at', v_now_iso,
               'voided_via_high_hand', p_record_id
             )
       WHERE a.venue_id = p_venue_id
         AND a.award_type = 'high_hand'
         AND a.status IS DISTINCT FROM 'void'
         AND (
           a.metadata->>'high_hand_id' = p_record_id::text
           OR a.notes = 'High Hand ID ' || p_record_id::text
         );
      GET DIAGNOSTICS v_linked_award_voided_count = ROW_COUNT;

      v_record := to_jsonb(v_hh);
    END IF;
  ELSE
    -- Acquire canonical per-high-hand advisory lock BEFORE row-locking the
    -- award when voiding a high-hand award, matching the high_hand void lock order.
    IF v_action = 'void' THEN
      SELECT a.award_type, a.metadata, a.notes
        INTO v_probe_award_type, v_probe_meta, v_probe_notes
        FROM public.commander_promotion_awards a
       WHERE a.id = p_record_id
         AND a.venue_id = p_venue_id;

      IF FOUND AND v_probe_award_type = 'high_hand' THEN
        v_linked_hh_text := NULLIF(btrim(COALESCE(v_probe_meta->>'high_hand_id', '')), '');
        IF v_linked_hh_text IS NOT NULL
           AND v_linked_hh_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
          v_linked_hh_id := v_linked_hh_text::uuid;
        ELSE
          v_linked_hh_text := substring(
            COALESCE(v_probe_notes, '')
            FROM 'High Hand ID ([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'
          );
          IF v_linked_hh_text IS NOT NULL THEN
            v_linked_hh_id := v_linked_hh_text::uuid;
          END IF;
        END IF;

        IF v_linked_hh_id IS NOT NULL THEN
          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended('cmd_hh_award_link:' || p_venue_id::text || ':' || v_linked_hh_id::text, 0)
          );
        END IF;
      END IF;
      v_linked_hh_id := NULL;
      v_linked_hh_text := NULL;
    END IF;

    SELECT *
      INTO v_award
      FROM public.commander_promotion_awards a
     WHERE a.id = p_record_id
       AND a.venue_id = p_venue_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % not found for venue %',
        p_record_id, p_venue_id
        USING ERRCODE = 'P0002';
    END IF;

    v_meta_patch := COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'updated_by', p_staff_id,
      'updated_at', v_now_iso
    );
    IF NULLIF(btrim(COALESCE(p_staff_name, '')), '') IS NOT NULL THEN
      v_meta_patch := v_meta_patch || jsonb_build_object('updated_by_name', btrim(p_staff_name));
    END IF;

    IF v_action = 'pay' THEN
      IF v_award.status = 'paid' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % is already paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;
      IF v_award.status = 'void' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: void promotion award % cannot be paid',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      v_amount := round(COALESCE(p_prize_amount, v_award.prize_value, 0), 2);
      v_player_name := COALESCE(
        NULLIF(btrim(COALESCE(p_player_name, '')), ''),
        NULLIF(btrim(COALESCE(v_award.player_name, '')), ''),
        'Promotion Winner'
      );
      v_table_number := p_table_number;
      v_cage_label := COALESCE(
        NULLIF(btrim(COALESCE(v_award.prize_description, '')), ''),
        'Promotion Payout'
      );

      UPDATE public.commander_promotion_awards a
         SET status      = 'paid',
             prize_value = CASE
               WHEN p_prize_amount IS NOT NULL THEN round(p_prize_amount, 2)
               ELSE a.prize_value
             END,
             approved_by = COALESCE(a.approved_by, p_staff_id),
             approved_at = COALESCE(a.approved_at, v_now),
             paid_at     = v_now,
             player_name = COALESCE(NULLIF(btrim(COALESCE(p_player_name, '')), ''), a.player_name),
             player_id   = COALESCE(p_player_id, a.player_id),
             notes       = COALESCE(p_notes, a.notes),
             metadata    = COALESCE(a.metadata, '{}'::jsonb) || v_meta_patch
       WHERE a.id = p_record_id
         AND a.venue_id = p_venue_id
      RETURNING a.* INTO v_award;

      v_amount := round(v_award.prize_value, 2);
      v_player_id := v_award.player_id;
      v_record := to_jsonb(v_award);
    ELSE
      IF v_award.status = 'void' THEN
        RAISE EXCEPTION 'fn_commander_promo_payout_atomic: promotion award % is already void',
          p_record_id
          USING ERRCODE = 'P0001';
      END IF;

      -- Extract any linked high hand ID BEFORE updating a.notes so a staff void
      -- reason in p_notes never obscures a legacy notes-only High Hand ID link.
      IF v_award.award_type = 'high_hand' THEN
        v_linked_hh_text := NULLIF(btrim(COALESCE(v_award.metadata->>'high_hand_id', '')), '');
        IF v_linked_hh_text IS NOT NULL
           AND v_linked_hh_text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
          v_linked_hh_id := v_linked_hh_text::uuid;
        ELSE
          v_linked_hh_text := substring(
            COALESCE(v_award.notes, '')
            FROM 'High Hand ID ([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'
          );
          IF v_linked_hh_text IS NOT NULL THEN
            v_linked_hh_id := v_linked_hh_text::uuid;
          END IF;
        END IF;

        IF v_linked_hh_id IS NOT NULL THEN
          v_linked_record_tag := '[RECORD_ID:' || v_linked_hh_id::text || ']';
          v_linked_source_tag := '[Source: high-hand:' || v_linked_hh_id::text || ']';
          v_meta_patch := v_meta_patch || jsonb_build_object('high_hand_id', v_linked_hh_id);
        END IF;
      END IF;

      UPDATE public.commander_promotion_awards a
         SET status   = 'void',
             notes    = COALESCE(p_notes, a.notes),
             metadata = COALESCE(a.metadata, '{}'::jsonb) || v_meta_patch
       WHERE a.id = p_record_id
         AND a.venue_id = p_venue_id
      RETURNING a.* INTO v_award;

      v_record := to_jsonb(v_award);
    END IF;
  END IF;

  IF v_action = 'pay' THEN
    IF v_amount > 0 AND v_cage_idem IS NOT NULL THEN
      INSERT INTO public.commander_cash_transactions
        (venue_id, player_name, table_number, type, amount, payment_method, processed_by, notes, idempotency_key, created_at)
      VALUES
        (p_venue_id,
         left(v_player_name, 120),
         CASE WHEN v_table_number IS NOT NULL AND v_table_number > 0 THEN v_table_number ELSE NULL END,
         'cash_out',
         v_amount,
         'cash',
         p_staff_id,
         left('[PROMO PAYOUT] ' || v_cage_label, 500),
         v_cage_idem,
         v_now)
      ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
      RETURNING id INTO v_cage_tx_id;

      IF v_cage_tx_id IS NULL THEN
        SELECT ct.id, ct.venue_id, ct.type, ct.amount
          INTO v_cage_tx_id, v_cage_existing_venue_id, v_cage_existing_type, v_cage_existing_amount
          FROM public.commander_cash_transactions ct
         WHERE ct.idempotency_key = v_cage_idem
         LIMIT 1;

        IF v_cage_tx_id IS NULL
           OR v_cage_existing_venue_id IS DISTINCT FROM p_venue_id
           OR v_cage_existing_type IS DISTINCT FROM 'cash_out'
           OR round(COALESCE(v_cage_existing_amount, 0), 2) IS DISTINCT FROM v_amount THEN
          RAISE EXCEPTION 'fn_commander_promo_payout_atomic: idempotency_key conflict'
            USING ERRCODE = '23505';
        END IF;
      END IF;
    END IF;

    IF v_player_id IS NOT NULL AND v_amount >= v_tax_threshold THEN
      v_tax_event_date := COALESCE(p_tax_event_date, (v_now AT TIME ZONE 'UTC')::date);

      SELECT te.id
        INTO v_tax_event_id
        FROM public.commander_tax_events te
       WHERE te.venue_id = p_venue_id
         AND (
           position(v_record_tag IN COALESCE(te.notes, '')) > 0
           OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
         )
       ORDER BY te.created_at DESC
       LIMIT 1;

      IF v_tax_event_id IS NULL THEN
        SELECT te.tin_status
          INTO v_prior_tin_status
          FROM public.commander_tax_events te
         WHERE te.venue_id = p_venue_id
           AND te.player_id = v_player_id
           AND te.tin_status IS NOT NULL
         ORDER BY COALESCE(te.tin_status_at, te.created_at) DESC, te.created_at DESC, te.id DESC
         LIMIT 1;

        IF v_prior_tin_status = 'refused' THEN
          v_tin_status := 'refused';
          v_tin_status_at := v_now;
          v_withholding_required := true;
          v_withholding_rate := 0.24;
          v_withholding_amount := round(v_amount * 0.24, 2);
        ELSIF v_prior_tin_status = 'on_file' THEN
          v_tin_status := 'on_file';
          v_tin_status_at := v_now;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        ELSE
          v_tin_status := NULL;
          v_tin_status_at := NULL;
          v_withholding_required := false;
          v_withholding_rate := NULL;
          v_withholding_amount := NULL;
        END IF;

        v_tax_notes := btrim(
          concat_ws(
            ' ',
            CASE WHEN v_player_name <> '' THEN '[Player: ' || v_player_name || ']' ELSE NULL END,
            v_source_tag,
            v_record_tag,
            NULLIF(btrim(COALESCE(p_notes, '')), ''),
            CASE
              WHEN v_tin_status IS NULL AND position(c_no_tin_note IN COALESCE(p_notes, '')) = 0 THEN c_no_tin_note
              ELSE NULL
            END
          )
        );

        INSERT INTO public.commander_tax_events
          (venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount,
           tin_status, tin_status_at, withholding_required, withholding_rate, withholding_amount,
           w2g_generated, notes, created_at)
        VALUES
          (p_venue_id, v_player_id, v_tax_type, v_tax_event_date, v_amount, 0, v_amount,
           v_tin_status, v_tin_status_at, v_withholding_required, v_withholding_rate, v_withholding_amount,
           false, v_tax_notes, v_now)
        RETURNING id INTO v_tax_event_id;
      END IF;
    END IF;

    IF p_print_payload IS NOT NULL THEN
      INSERT INTO public.commander_print_jobs
        (venue_id, job_type, status, title, payload, receipt_count, source, table_number, created_by, created_at)
      VALUES
        (p_venue_id,
         'payout',
         'queued',
         COALESCE(
           NULLIF(btrim(COALESCE(p_print_payload->>'title', '')), ''),
           CASE WHEN v_source_kind = 'high_hand' THEN 'High Hand Payout: ' ELSE 'Promotion Payout: ' END || v_player_name
         ),
         p_print_payload,
         CASE
           WHEN jsonb_typeof(p_print_payload->'receipts') = 'array' THEN
             GREATEST(1, jsonb_array_length(p_print_payload->'receipts'))
           ELSE 1
         END,
         COALESCE(NULLIF(btrim(COALESCE(p_print_payload->>'source', '')), ''), 'promotions_payout'),
         CASE WHEN v_table_number IS NOT NULL AND v_table_number > 0 THEN v_table_number ELSE NULL END,
         p_staff_id,
         v_now)
      RETURNING id INTO v_print_job_id;
    END IF;
  ELSE
    v_effective_cage_idem := COALESCE(
      v_cage_idem,
      CASE
        WHEN v_source_kind = 'high_hand' THEN 'promo-payout:high-hand:' || p_record_id::text
        ELSE 'promo-payout:award:' || p_record_id::text
      END
    );

    WITH voided_cage AS (
      UPDATE public.commander_cash_transactions ct
         SET voided_at   = v_now,
             voided_by   = p_staff_id,
             void_reason = COALESCE(
               NULLIF(btrim(COALESCE(p_notes, '')), ''),
               CASE WHEN v_source_kind = 'high_hand' THEN 'High Hand Voided' ELSE 'Promotion Award Voided' END
             )
       WHERE ct.venue_id = p_venue_id
         AND (
           ct.idempotency_key = v_effective_cage_idem
           OR (v_linked_hh_id IS NOT NULL AND ct.idempotency_key = 'promo-payout:high-hand:' || v_linked_hh_id::text)
         )
         AND ct.voided_at IS NULL
      RETURNING ct.id
    )
    SELECT vc.id
      INTO v_cage_tx_id
      FROM voided_cage vc
     ORDER BY vc.id ASC
     LIMIT 1;

    DELETE FROM public.commander_tax_events te
     WHERE te.venue_id = p_venue_id
       AND COALESCE(te.w2g_generated, false) = false
       AND (
         position(v_record_tag IN COALESCE(te.notes, '')) > 0
         OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
         OR (v_linked_record_tag IS NOT NULL AND position(v_linked_record_tag IN COALESCE(te.notes, '')) > 0)
         OR (v_linked_source_tag IS NOT NULL AND position(v_linked_source_tag IN COALESCE(te.notes, '')) > 0)
       );
    GET DIAGNOSTICS v_tax_deleted = ROW_COUNT;

    UPDATE public.commander_tax_events te
       SET notes = btrim(COALESCE(te.notes, '')) || ' [VOIDED]'
     WHERE te.venue_id = p_venue_id
       AND te.w2g_generated = true
       AND (
         position(v_record_tag IN COALESCE(te.notes, '')) > 0
         OR position(v_source_tag IN COALESCE(te.notes, '')) > 0
         OR (v_linked_record_tag IS NOT NULL AND position(v_linked_record_tag IN COALESCE(te.notes, '')) > 0)
         OR (v_linked_source_tag IS NOT NULL AND position(v_linked_source_tag IN COALESCE(te.notes, '')) > 0)
       )
       AND position('[VOIDED]' IN COALESCE(te.notes, '')) = 0;
    GET DIAGNOSTICS v_tax_annotated = ROW_COUNT;

    v_tax_voided_count := v_tax_deleted + v_tax_annotated;

    IF v_linked_hh_id IS NOT NULL THEN
      UPDATE public.commander_high_hands h
         SET status      = 'rejected',
             verified    = false,
             verified_at = NULL,
             verified_by = NULL,
             updated_at  = v_now
       WHERE h.id = v_linked_hh_id
         AND h.venue_id = p_venue_id
         AND h.status IS DISTINCT FROM 'rejected';
      v_linked_hh_voided := FOUND;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'record', v_record,
    'cage_tx_id', v_cage_tx_id,
    'tax_event_id', v_tax_event_id,
    'tax_voided_count', v_tax_voided_count,
    'print_job_id', v_print_job_id,
    'linked_award_id', v_linked_award_id,
    'linked_award', CASE WHEN v_linked_award_id IS NOT NULL THEN to_jsonb(v_linked_award) ELSE NULL END,
    'linked_award_voided_count', v_linked_award_voided_count,
    'linked_high_hand_id', v_linked_hh_id,
    'linked_high_hand_voided', v_linked_hh_voided
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz, uuid)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_promo_payout_atomic(integer, text, uuid, text, numeric, text, uuid, integer, uuid, uuid, text, text, jsonb, text, text, date, numeric, jsonb, timestamptz, uuid) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic high-hand and promotion award pay/void RPC. Preserves exact-cent prize values, enforces TIN backup withholding carryover, atomically creates linked high-hand awards, and cascade-voids linked high hands, cage payouts, and W-2G records.';

-- ============================================================================
-- 9. public.fn_commander_display_heartbeat_telemetry (verbatim from 20261213064537)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_commander_display_heartbeat_telemetry(
  p_venue_id integer,
  p_device_id text,
  p_telemetry jsonb DEFAULT '{}'::jsonb,
  p_reported_screen text DEFAULT NULL,
  p_reported_tournament_id uuid DEFAULT NULL,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $fn$
DECLARE
  v_device_id text;
  v_telemetry jsonb;
  v_reported_screen text;
  v_now timestamptz;
  v_row public.commander_table_displays;
BEGIN
  SET LOCAL lock_timeout = '2s';
  SET LOCAL statement_timeout = '8s';

  IF p_venue_id IS NULL OR p_venue_id <= 0 THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry: p_venue_id must be a positive integer'
      USING ERRCODE = '22023';
  END IF;

  v_device_id := btrim(COALESCE(p_device_id, ''));
  IF v_device_id = '' THEN
    RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry: p_device_id is required'
      USING ERRCODE = '22023';
  END IF;

  v_telemetry := CASE
    WHEN p_telemetry IS NOT NULL AND jsonb_typeof(p_telemetry) = 'object' THEN p_telemetry
    ELSE '{}'::jsonb
  END;
  v_reported_screen := NULLIF(btrim(COALESCE(p_reported_screen, '')), '');
  v_now := COALESCE(p_now, now());

  IF v_reported_screen IS NOT NULL AND p_reported_tournament_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.commander_tournaments t
       WHERE t.id = p_reported_tournament_id
         AND t.venue_id = p_venue_id
    ) THEN
      RAISE EXCEPTION 'fn_commander_display_heartbeat_telemetry: reported_tournament_id % does not belong to venue %',
        p_reported_tournament_id, p_venue_id
        USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.commander_table_displays d
     SET is_online = true,
         last_heartbeat = v_now,
         config = jsonb_set(
           CASE
             WHEN d.config IS NOT NULL AND jsonb_typeof(d.config) = 'object' THEN d.config
             ELSE '{}'::jsonb
           END,
           '{telemetry}',
           v_telemetry,
           true
         ),
         reported_screen = CASE
           WHEN v_reported_screen IS NOT NULL THEN v_reported_screen
           ELSE d.reported_screen
         END,
         reported_tournament_id = CASE
           WHEN v_reported_screen IS NOT NULL THEN p_reported_tournament_id
           ELSE d.reported_tournament_id
         END,
         reported_at = CASE
           WHEN v_reported_screen IS NOT NULL THEN v_now
           ELSE d.reported_at
         END
   WHERE d.venue_id = p_venue_id
     AND d.device_id = v_device_id
  RETURNING d.* INTO v_row;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'id', v_row.id,
    'device_id', v_row.device_id,
    'venue_id', v_row.venue_id,
    'display_mode', v_row.display_mode,
    'is_online', v_row.is_online,
    'last_heartbeat', v_row.last_heartbeat,
    'updated_at', v_row.updated_at,
    'reported_screen', v_row.reported_screen,
    'reported_tournament_id', v_row.reported_tournament_id,
    'reported_at', v_row.reported_at,
    'reload_requested_at', v_row.config->>'reload_requested_at',
    'config', v_row.config
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_commander_display_heartbeat_telemetry(integer, text, jsonb, text, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_display_heartbeat_telemetry(integer, text, jsonb, text, uuid, timestamptz)
  TO service_role;

COMMENT ON FUNCTION public.fn_commander_display_heartbeat_telemetry(integer, text, jsonb, text, uuid, timestamptz) IS
  'Law-10.5 service-role-only SECURITY INVOKER atomic display heartbeat and telemetry merge RPC. Updates only telemetry and observation columns without clobbering staff config keys or bumping CAS updated_at.';
