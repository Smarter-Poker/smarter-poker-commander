-- @live-proof: SELECT to_regclass('public.commander_fincen_sar_cases') IS NOT NULL AND to_regclass('public.commander_physical_safe_lockers') IS NOT NULL AND to_regclass('public.commander_abandoned_chip_bags') IS NOT NULL AND to_regclass('public.commander_counterfeit_alerts') IS NOT NULL AND to_regclass('public.commander_rathole_locks') IS NOT NULL AND to_regclass('public.commander_tournament_staking_splits') IS NOT NULL
-- Club Commander Phase 3 AML/SAR Isolation, Physical Custody, Live Pit Automation, Broadcast, Yield & SQL Rollups (2026-12-27)
-- Purely additive forward migration (zero destructive DDL, ASCII-only hyphens, strict service_role grants).

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. Venue settings for rathole locks, third-man-walking timers, bomb-pot cadence, yield pricing, corporate events & default locale (#11, #12, #17, #18, #19, #24)
ALTER TABLE public.commander_venue_settings
  ADD COLUMN IF NOT EXISTS rathole_lock_minutes integer NOT NULL DEFAULT 120,
  ADD COLUMN IF NOT EXISTS third_man_walking_meal_minutes integer NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS third_man_walking_limit_minutes integer NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS bomb_pot_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS yield_pricing_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS corporate_event_mode jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS default_player_locale text NOT NULL DEFAULT 'en';

-- 2. Member preferred language for kiosk, waiver, World Hub & Two-Way SMS (#19)
ALTER TABLE public.commander_members
  ADD COLUMN IF NOT EXISTS preferred_locale text NOT NULL DEFAULT 'en';

-- 3. Apple PassKit webServiceURL & Google Wallet Live Pass Push Registrations (#2)
CREATE TABLE IF NOT EXISTS public.commander_wallet_pass_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  member_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('apple', 'google')),
  device_library_identifier text NOT NULL,
  pass_type_identifier text NOT NULL,
  serial_number text NOT NULL,
  push_token text NOT NULL,
  auth_token_hash text NOT NULL,
  last_pushed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_wallet_reg_device_pass
  ON public.commander_wallet_pass_registrations (platform, device_library_identifier, pass_type_identifier, serial_number);

CREATE INDEX IF NOT EXISTS idx_commander_wallet_reg_member
  ON public.commander_wallet_pass_registrations (venue_id, member_id);

ALTER TABLE public.commander_wallet_pass_registrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_wallet_pass_registrations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_wallet_pass_registrations TO service_role;

-- 4. Confidential FinCEN SAR (Form 111) 30-Day Case Vault ("No-Tipping-Off" Owner/Compliance Isolation) & OFAC Screening (#23)
CREATE TABLE IF NOT EXISTS public.commander_fincen_sar_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  case_number text NOT NULL,
  member_id uuid,
  player_id uuid,
  subject_name text NOT NULL,
  activity_category text NOT NULL CHECK (activity_category IN (
    'structuring',
    'chip_dumping',
    'counterfeit_currency',
    'identity_fraud',
    'minimal_play_cashout',
    'third_party_funding',
    'ofac_match',
    'other_suspicious'
  )),
  suspicious_amount_cents bigint NOT NULL DEFAULT 0 CHECK (suspicious_amount_cents >= 0),
  detected_at timestamptz NOT NULL DEFAULT now(),
  filing_due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'investigating' CHECK (status IN ('investigating', 'ready_to_file', 'filed', 'closed_no_sar')),
  bsa_tracking_id text,
  filed_at timestamptz,
  ofac_screening_result jsonb NOT NULL DEFAULT '{}'::jsonb,
  nvr_bookmark_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  narrative text NOT NULL DEFAULT '',
  created_by_staff_id uuid NOT NULL,
  created_by_name text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_sar_cases_venue_num
  ON public.commander_fincen_sar_cases (venue_id, case_number);

CREATE INDEX IF NOT EXISTS idx_commander_sar_cases_venue_due
  ON public.commander_fincen_sar_cases (venue_id, status, filing_due_at ASC);

ALTER TABLE public.commander_fincen_sar_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_fincen_sar_cases FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_fincen_sar_cases TO service_role;

-- 5. Physical Numbered Safe-Deposit / Chip Lockers & Dual-Key Access Log (#5)
CREATE TABLE IF NOT EXISTS public.commander_physical_safe_lockers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  locker_number text NOT NULL,
  tier_size text NOT NULL DEFAULT 'standard' CHECK (tier_size IN ('standard', 'large', 'vip_vault')),
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'assigned', 'delinquent_hold', 'dormant_review', 'maintenance')),
  member_id uuid,
  player_id uuid,
  member_name text,
  authorized_deputy_name text,
  monthly_rate_cents bigint NOT NULL DEFAULT 0 CHECK (monthly_rate_cents >= 0),
  next_billing_date date,
  last_accessed_at timestamptz,
  assigned_at timestamptz,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_safe_lockers_venue_num
  ON public.commander_physical_safe_lockers (venue_id, locker_number);

CREATE INDEX IF NOT EXISTS idx_commander_safe_lockers_member
  ON public.commander_physical_safe_lockers (venue_id, member_id)
  WHERE member_id IS NOT NULL;

ALTER TABLE public.commander_physical_safe_lockers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_physical_safe_lockers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_physical_safe_lockers TO service_role;

CREATE TABLE IF NOT EXISTS public.commander_safe_locker_access_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  locker_id uuid NOT NULL REFERENCES public.commander_physical_safe_lockers(id) ON DELETE CASCADE,
  venue_id bigint NOT NULL,
  member_id uuid,
  access_type text NOT NULL CHECK (access_type IN ('assign', 'open_dual_key', 'rental_charge', 'hold', 'release')),
  patron_verified_method text NOT NULL DEFAULT 'qr_and_id',
  staff_id uuid NOT NULL,
  staff_name text NOT NULL,
  witness_staff_id uuid,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_safe_locker_log_locker
  ON public.commander_safe_locker_access_log (locker_id, created_at DESC);

ALTER TABLE public.commander_safe_locker_access_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_safe_locker_access_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_safe_locker_access_log TO service_role;

-- 6. Abandoned Table-Chip Seal-Bag & Lost-Property Custody Registry (#25)
CREATE TABLE IF NOT EXISTS public.commander_abandoned_chip_bags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  seal_bag_number text NOT NULL,
  item_type text NOT NULL DEFAULT 'abandoned_chips' CHECK (item_type IN ('abandoned_chips', 'left_property', 'mixed_chips_and_property')),
  table_number integer,
  seat_number integer,
  member_id uuid,
  player_id uuid,
  patron_name text,
  amount_cents bigint NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  denomination_breakdown jsonb NOT NULL DEFAULT '{}'::jsonb,
  property_description text,
  photo_proof_url text,
  status text NOT NULL DEFAULT 'sealed_in_vault' CHECK (status IN ('sealed_in_vault', 'claimed_by_patron', 'escheated_expired', 'voided')),
  sealed_by_staff_id uuid NOT NULL,
  sealed_by_name text NOT NULL,
  witness_staff_id uuid NOT NULL,
  witness_name text NOT NULL,
  dormant_after timestamptz NOT NULL,
  claimed_at timestamptz,
  claimed_id_verified_by uuid,
  claim_notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_abandoned_bags_venue_seal
  ON public.commander_abandoned_chip_bags (venue_id, seal_bag_number);

CREATE INDEX IF NOT EXISTS idx_commander_abandoned_bags_venue_status
  ON public.commander_abandoned_chip_bags (venue_id, status, created_at DESC);

ALTER TABLE public.commander_abandoned_chip_bags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_abandoned_chip_bags FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_abandoned_chip_bags TO service_role;

-- 7. Cage Counterfeit Bill Serial-Prefix Alert & Sister-Club Broadcast (#26)
CREATE TABLE IF NOT EXISTS public.commander_counterfeit_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  denomination_dollars integer NOT NULL CHECK (denomination_dollars IN (1, 2, 5, 10, 20, 50, 100)),
  serial_number text NOT NULL,
  serial_prefix text NOT NULL,
  series_year text,
  detection_method text NOT NULL DEFAULT 'bill_counter_mg_uv' CHECK (detection_method IN ('bill_counter_mg_uv', 'cashier_pen_uv', 'law_enforcement_bulletin', 'sister_club_alert')),
  cage_window text,
  member_id uuid,
  suspect_description text,
  nvr_bookmark_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  reported_by_staff_id uuid NOT NULL,
  reported_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_counterfeit_venue_active
  ON public.commander_counterfeit_alerts (venue_id, is_active, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_counterfeit_serial_prefix
  ON public.commander_counterfeit_alerts (serial_prefix, denomination_dollars)
  WHERE is_active = true;

ALTER TABLE public.commander_counterfeit_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_counterfeit_alerts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_counterfeit_alerts TO service_role;

-- 8. Automated 2-Hour Rathole Departure Stack Locks (#11)
CREATE TABLE IF NOT EXISTS public.commander_rathole_locks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  member_id uuid,
  player_id uuid,
  player_name text NOT NULL,
  game_type text NOT NULL,
  stakes text NOT NULL,
  departing_stack_cents bigint NOT NULL CHECK (departing_stack_cents > 0),
  table_number integer,
  departed_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  override_by_staff_id uuid,
  override_reason text,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_rathole_venue_exp
  ON public.commander_rathole_locks (venue_id, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_rathole_member_exp
  ON public.commander_rathole_locks (venue_id, member_id, expires_at DESC)
  WHERE member_id IS NOT NULL;

ALTER TABLE public.commander_rathole_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_rathole_locks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_rathole_locks TO service_role;

-- 9. Cash-Game "Third-Man-Walking" & Absent-Seat Pick-Up Timer Engine (#24)
CREATE TABLE IF NOT EXISTS public.commander_table_absent_timers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  table_number integer NOT NULL,
  seat_number integer NOT NULL,
  member_id uuid,
  player_id uuid,
  player_name text NOT NULL,
  absence_rank integer NOT NULL DEFAULT 1 CHECK (absence_rank >= 1),
  is_third_man_walking boolean NOT NULL DEFAULT false,
  allowed_minutes integer NOT NULL CHECK (allowed_minutes BETWEEN 3 AND 180),
  started_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'away' CHECK (status IN ('away', 'returned', 'picked_up')),
  resolved_at timestamptz,
  seal_bag_id uuid,
  created_by_staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_absent_timers_table_status
  ON public.commander_table_absent_timers (venue_id, table_number, status, due_at ASC);

ALTER TABLE public.commander_table_absent_timers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_table_absent_timers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_table_absent_timers TO service_role;

-- 10. Commercial VIP & Streamed Feature-Table Curated Lineups (#15)
CREATE TABLE IF NOT EXISTS public.commander_feature_lineups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  title text NOT NULL,
  table_number integer,
  game_type text NOT NULL,
  stakes text NOT NULL,
  min_buyin_cents bigint NOT NULL DEFAULT 0 CHECK (min_buyin_cents >= 0),
  min_hours_commitment numeric NOT NULL DEFAULT 4 CHECK (min_hours_commitment >= 0),
  scheduled_start timestamptz NOT NULL,
  stream_delay_minutes integer NOT NULL DEFAULT 15,
  status text NOT NULL DEFAULT 'curating' CHECK (status IN ('curating', 'locked', 'live', 'completed', 'cancelled')),
  roster jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_feature_lineups_venue_start
  ON public.commander_feature_lineups (venue_id, status, scheduled_start DESC);

ALTER TABLE public.commander_feature_lineups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_feature_lineups FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_feature_lineups TO service_role;

-- 11. Verified Tournament Staking / Action-Selling & Cage/Form 5754 Split Ledger (#16)
CREATE TABLE IF NOT EXISTS public.commander_tournament_staking_splits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  tournament_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  seller_member_id uuid,
  seller_player_id uuid,
  seller_name text NOT NULL,
  backer_member_id uuid,
  backer_player_id uuid,
  backer_name text NOT NULL,
  backer_tin_last4 text,
  share_bps integer NOT NULL CHECK (share_bps BETWEEN 1 AND 10000),
  markup numeric NOT NULL DEFAULT 1.0 CHECK (markup >= 0.5 AND markup <= 3.0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked', 'settled', 'cancelled')),
  locked_at timestamptz,
  payout_share_cents bigint,
  withholding_cents bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_staking_splits_entry
  ON public.commander_tournament_staking_splits (tournament_id, entry_id, status);

ALTER TABLE public.commander_tournament_staking_splits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_tournament_staking_splits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_tournament_staking_splits TO service_role;

-- 12. Live Tournament Media Blog, Public Chip Counts & Branded Winner Social Cards (#7)
CREATE TABLE IF NOT EXISTS public.commander_tournament_media_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  tournament_id uuid NOT NULL,
  update_type text NOT NULL DEFAULT 'hand_update' CHECK (update_type IN (
    'hand_update',
    'chip_leader',
    'elimination',
    'level_change',
    'final_table',
    'winner',
    'rfid_feature_hand'
  )),
  headline text NOT NULL,
  body_markdown text NOT NULL DEFAULT '',
  table_number integer,
  chip_counts jsonb NOT NULL DEFAULT '[]'::jsonb,
  share_card_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_published boolean NOT NULL DEFAULT true,
  author_name text NOT NULL DEFAULT 'Tournament Media',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_tourney_media_event
  ON public.commander_tournament_media_updates (tournament_id, is_published, created_at DESC);

ALTER TABLE public.commander_tournament_media_updates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_tournament_media_updates FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_tournament_media_updates TO service_role;

-- 13. Local LAN Contingency Edge Relay Signed Replay Journal (#20)
CREATE TABLE IF NOT EXISTS public.commander_lan_relay_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  batch_id text NOT NULL,
  relay_node_id text NOT NULL,
  outage_started_at timestamptz NOT NULL,
  replayed_at timestamptz NOT NULL DEFAULT now(),
  event_count integer NOT NULL CHECK (event_count >= 0),
  applied_count integer NOT NULL DEFAULT 0,
  conflict_count integer NOT NULL DEFAULT 0,
  manifest_sha256 text NOT NULL,
  events_digest jsonb NOT NULL DEFAULT '[]'::jsonb,
  replayed_by_staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_commander_lan_relay_venue_batch
  ON public.commander_lan_relay_batches (venue_id, batch_id);

ALTER TABLE public.commander_lan_relay_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_lan_relay_batches FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_lan_relay_batches TO service_role;

-- 14. Keyset cursor pagination covering index & zero-truncation SQL rollup RPCs (#9)
CREATE INDEX IF NOT EXISTS idx_commander_cash_tx_venue_cursor
  ON public.commander_cash_transactions (venue_id, created_at DESC, id DESC);

CREATE OR REPLACE FUNCTION public.commander_player_annual_tax_rollup(
  p_player_id uuid,
  p_year integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_start timestamptz;
  v_end timestamptz;
  v_cash_buyin_cents bigint := 0;
  v_cash_out_cents bigint := 0;
  v_cash_tx_count bigint := 0;
  v_tourney_buyin_cents bigint := 0;
  v_tourney_payout_cents bigint := 0;
  v_tourney_count bigint := 0;
  v_w2g_gross_cents bigint := 0;
  v_w2g_withheld_cents bigint := 0;
  v_w2g_count bigint := 0;
BEGIN
  IF p_player_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PLAYER_ID';
  END IF;
  IF p_year IS NULL OR p_year < 2020 OR p_year > 2100 THEN
    RAISE EXCEPTION 'INVALID_TAX_YEAR';
  END IF;

  v_start := make_timestamptz(p_year, 1, 1, 0, 0, 0, 'UTC');
  v_end := make_timestamptz(p_year + 1, 1, 1, 0, 0, 0, 'UTC');

  SELECT
    coalesce(sum(CASE WHEN ct.type IN ('buy_in', 'rebuy', 'add_on', 'deposit') THEN round(coalesce(ct.amount, 0) * 100)::bigint ELSE 0 END), 0),
    coalesce(sum(CASE WHEN ct.type IN ('cash_out', 'payout', 'withdrawal') THEN round(coalesce(ct.amount, 0) * 100)::bigint ELSE 0 END), 0),
    count(*)
    INTO v_cash_buyin_cents, v_cash_out_cents, v_cash_tx_count
    FROM public.commander_cash_transactions ct
    JOIN public.commander_table_sessions ts ON ts.id = ct.session_id
    JOIN public.commander_members m ON m.id = ts.member_id
   WHERE m.user_id = p_player_id
     AND ct.voided_at IS NULL
     AND ct.created_at >= v_start
     AND ct.created_at < v_end;

  SELECT
    coalesce(sum(round(coalesce(te.total_invested, 0) * 100)::bigint), 0),
    coalesce(sum(round((coalesce(te.payout_amount, 0) + coalesce(te.bounty_winnings, 0)) * 100)::bigint), 0),
    count(*)
    INTO v_tourney_buyin_cents, v_tourney_payout_cents, v_tourney_count
    FROM public.commander_tournament_entries te
   WHERE te.player_id = p_player_id
     AND te.cancelled_at IS NULL
     AND coalesce(te.registered_at, te.created_at) >= v_start
     AND coalesce(te.registered_at, te.created_at) < v_end;

  SELECT
    coalesce(sum(round(coalesce(tx.gross_amount, 0) * 100)::bigint), 0),
    coalesce(sum(round(coalesce(tx.withholding_amount, 0) * 100)::bigint), 0),
    count(*)
    INTO v_w2g_gross_cents, v_w2g_withheld_cents, v_w2g_count
    FROM public.commander_tax_events tx
   WHERE tx.player_id = p_player_id
     AND tx.created_at >= v_start
     AND tx.created_at < v_end;

  RETURN jsonb_build_object(
    'player_id', p_player_id,
    'year', p_year,
    'cash_buyin_cents', v_cash_buyin_cents,
    'cash_out_cents', v_cash_out_cents,
    'cash_net_cents', (v_cash_out_cents - v_cash_buyin_cents),
    'cash_tx_count', v_cash_tx_count,
    'tournament_buyin_cents', v_tourney_buyin_cents,
    'tournament_payout_cents', v_tourney_payout_cents,
    'tournament_net_cents', (v_tourney_payout_cents - v_tourney_buyin_cents),
    'tournament_entry_count', v_tourney_count,
    'combined_net_cents', ((v_cash_out_cents - v_cash_buyin_cents) + (v_tourney_payout_cents - v_tourney_buyin_cents)),
    'w2g_gross_cents', v_w2g_gross_cents,
    'w2g_withheld_cents', v_w2g_withheld_cents,
    'w2g_event_count', v_w2g_count,
    'truncated', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commander_player_annual_tax_rollup(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_player_annual_tax_rollup(uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.commander_venue_financial_period_rollup(
  p_venue_id bigint,
  p_since timestamptz,
  p_until timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cash_in_cents bigint := 0;
  v_cash_out_cents bigint := 0;
  v_void_cents bigint := 0;
  v_void_count bigint := 0;
  v_tx_count bigint := 0;
  v_time_charge_cents bigint := 0;
  v_toke_settled_cents bigint := 0;
BEGIN
  IF p_venue_id IS NULL OR p_venue_id <= 0 THEN
    RAISE EXCEPTION 'INVALID_VENUE_ID';
  END IF;

  SELECT
    coalesce(sum(CASE WHEN ct.voided_at IS NULL AND ct.type IN ('buy_in', 'rebuy', 'add_on', 'deposit') THEN round(coalesce(ct.amount, 0) * 100)::bigint ELSE 0 END), 0),
    coalesce(sum(CASE WHEN ct.voided_at IS NULL AND ct.type IN ('cash_out', 'payout', 'withdrawal') THEN round(coalesce(ct.amount, 0) * 100)::bigint ELSE 0 END), 0),
    coalesce(sum(CASE WHEN ct.voided_at IS NOT NULL THEN round(coalesce(ct.amount, 0) * 100)::bigint ELSE 0 END), 0),
    coalesce(sum(CASE WHEN ct.voided_at IS NOT NULL THEN 1 ELSE 0 END), 0),
    count(*)
    INTO v_cash_in_cents, v_cash_out_cents, v_void_cents, v_void_count, v_tx_count
    FROM public.commander_cash_transactions ct
   WHERE ct.venue_id = p_venue_id
     AND ct.created_at >= p_since
     AND ct.created_at <= p_until;

  SELECT
    coalesce(sum(round(coalesce(ts.total_charge, 0) * 100)::bigint), 0)
    INTO v_time_charge_cents
    FROM public.commander_table_sessions ts
   WHERE ts.venue_id = p_venue_id
     AND ts.created_at >= p_since
     AND ts.created_at <= p_until;

  SELECT
    coalesce(sum(coalesce(dt.gross_amount_cents, 0)), 0)
    INTO v_toke_settled_cents
    FROM public.commander_dealer_toke_settlements dt
   WHERE dt.venue_id = p_venue_id
     AND dt.created_at >= p_since
     AND dt.created_at <= p_until;

  RETURN jsonb_build_object(
    'venue_id', p_venue_id,
    'since', p_since,
    'until', p_until,
    'cash_in_cents', v_cash_in_cents,
    'cash_out_cents', v_cash_out_cents,
    'net_cage_flow_cents', (v_cash_in_cents - v_cash_out_cents),
    'void_cents', v_void_cents,
    'void_count', v_void_count,
    'transaction_count', v_tx_count,
    'time_charge_cents', v_time_charge_cents,
    'toke_settled_cents', v_toke_settled_cents,
    'truncated', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commander_venue_financial_period_rollup(bigint, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_venue_financial_period_rollup(bigint, timestamptz, timestamptz) TO service_role;
