-- @live-proof: (SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_staff' AND column_name = 'duress_pin_hash') AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_duress_alerts') AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_chip_inventory_ledger') AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_financial_holds') AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_stream_hand_buffer') AND NOT has_table_privilege('anon', 'public.commander_duress_alerts', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.commander_duress_alerts', 'SELECT'))
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. Additive columns on commander_staff (duress PIN, training certification, payroll rates)
ALTER TABLE public.commander_staff
  ADD COLUMN IF NOT EXISTS duress_pin_hash text,
  ADD COLUMN IF NOT EXISTS training_only boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS training_certified_at timestamptz,
  ADD COLUMN IF NOT EXISTS hourly_rate_cents integer,
  ADD COLUMN IF NOT EXISTS dual_rate_floor_cents integer;

-- 2. Additive columns on commander_venue_settings (jurisdiction, rathole, shorthanded, audit anchor, LAN print bridge)
ALTER TABLE public.commander_venue_settings
  ADD COLUMN IF NOT EXISTS jurisdiction_preset text NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS rathole_hours integer NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS shorthanded_max_seats integer NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS shorthanded_rate_discount_pct integer NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS shorthanded_comp_multiplier numeric(5,2) NOT NULL DEFAULT 2.00,
  ADD COLUMN IF NOT EXISTS audit_anchor_email text,
  ADD COLUMN IF NOT EXISTS lan_print_bridge_secret_hash text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'commander_venue_settings_jurisdiction_preset_chk'
  ) THEN
    ALTER TABLE public.commander_venue_settings
      ADD CONSTRAINT commander_venue_settings_jurisdiction_preset_chk
      CHECK (jurisdiction_preset IN ('standard', 'texas_social_club', 'california_cardroom', 'charity_poker', 'title31_casino'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'commander_venue_settings_rathole_hours_chk'
  ) THEN
    ALTER TABLE public.commander_venue_settings
      ADD CONSTRAINT commander_venue_settings_rathole_hours_chk
      CHECK (rathole_hours >= 0 AND rathole_hours <= 48);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'commander_venue_settings_shorthanded_chk'
  ) THEN
    ALTER TABLE public.commander_venue_settings
      ADD CONSTRAINT commander_venue_settings_shorthanded_chk
      CHECK (
        shorthanded_max_seats >= 2 AND shorthanded_max_seats <= 7
        AND shorthanded_rate_discount_pct >= 0 AND shorthanded_rate_discount_pct <= 100
        AND shorthanded_comp_multiplier >= 1.00 AND shorthanded_comp_multiplier <= 10.00
      );
  END IF;
END $$;

-- 3. Additive encrypted TIN & e-Signature columns on commander_tax_events (zero plaintext TIN column)
ALTER TABLE public.commander_tax_events
  ADD COLUMN IF NOT EXISTS member_id uuid REFERENCES public.commander_members(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS tin_last4 text,
  ADD COLUMN IF NOT EXISTS tin_hmac_sha256 text,
  ADD COLUMN IF NOT EXISTS tin_ciphertext_v1 text,
  ADD COLUMN IF NOT EXISTS signature_sha256 text,
  ADD COLUMN IF NOT EXISTS signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS dual_custody_staff_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'commander_tax_events_tin_format_chk'
  ) THEN
    ALTER TABLE public.commander_tax_events
      ADD CONSTRAINT commander_tax_events_tin_format_chk
      CHECK (
        (tin_last4 IS NULL OR tin_last4 ~ '^[0-9]{4}$')
        AND (tin_ciphertext_v1 IS NULL OR tin_ciphertext_v1 LIKE 'v1:%')
      );
  END IF;
END $$;

-- 4. Cold archive table for >90-day commander_audit_logs (P2-07)
CREATE TABLE IF NOT EXISTS public.commander_audit_logs_archive (
  LIKE public.commander_audit_logs INCLUDING DEFAULTS,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS idx_commander_audit_logs_archive_venue_created
  ON public.commander_audit_logs_archive (venue_id, created_at DESC);
ALTER TABLE public.commander_audit_logs_archive ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_audit_logs_archive FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_audit_logs_archive TO service_role;

-- 5. Silent Cage & Front-Desk Duress Alerts (P2-08)
CREATE TABLE IF NOT EXISTS public.commander_duress_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  staff_id uuid REFERENCES public.commander_staff(id) ON DELETE SET NULL,
  staff_name text,
  surface text NOT NULL DEFAULT 'cashier',
  station_id text,
  ip_address text,
  surveillance_bookmark_id uuid,
  acknowledged_by uuid,
  acknowledged_at timestamptz,
  resolution_notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commander_duress_alerts_venue_open
  ON public.commander_duress_alerts (venue_id, created_at DESC)
  WHERE acknowledged_at IS NULL;
ALTER TABLE public.commander_duress_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_duress_alerts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_duress_alerts TO service_role;

-- 6. Denomination-Level Physical Chip Inventory & Street-Float Ledger (P2-09)
CREATE TABLE IF NOT EXISTS public.commander_chip_inventory_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  location_type text NOT NULL CHECK (location_type IN ('vault', 'drawer', 'table_tray', 'street_float', 'retired')),
  location_ref text NOT NULL DEFAULT 'main',
  denomination_cents integer NOT NULL CHECK (denomination_cents > 0),
  delta_count integer NOT NULL,
  balance_after integer,
  event_type text NOT NULL,
  actor_staff_id uuid,
  dual_custody_staff_id uuid,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commander_chip_inventory_venue_loc_denom
  ON public.commander_chip_inventory_ledger (venue_id, location_type, denomination_cents, created_at DESC);
ALTER TABLE public.commander_chip_inventory_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_chip_inventory_ledger FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_chip_inventory_ledger TO service_role;

-- 7. Delinquent Marker, NSF / Returned-ACH & Chargeback Cage Holds (P2-10)
CREATE TABLE IF NOT EXISTS public.commander_financial_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  member_id uuid REFERENCES public.commander_members(id) ON DELETE CASCADE,
  player_id uuid,
  hold_type text NOT NULL CHECK (hold_type IN ('overdue_marker', 'nsf_return', 'chargeback', 'disputed_settlement')),
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'settled', 'offset_at_cage', 'waived_dual_custody')),
  source_ref text,
  reason text NOT NULL,
  created_by_staff_id uuid,
  resolved_by_staff_id uuid,
  dual_custody_staff_id uuid,
  resolution_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_commander_financial_holds_active_member
  ON public.commander_financial_holds (venue_id, member_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_commander_financial_holds_active_player
  ON public.commander_financial_holds (venue_id, player_id)
  WHERE status = 'active';
ALTER TABLE public.commander_financial_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_financial_holds FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_financial_holds TO service_role;

-- 8. Server-Enforced RFID Hole-Card Broadcast Time-Lock Buffer (P2-11)
CREATE TABLE IF NOT EXISTS public.commander_stream_hand_buffer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  table_id uuid NOT NULL REFERENCES public.commander_tables(id) ON DELETE CASCADE,
  hand_number bigint NOT NULL,
  hole_cards jsonb NOT NULL DEFAULT '[]'::jsonb,
  board_cards jsonb NOT NULL DEFAULT '[]'::jsonb,
  pot_amount numeric NOT NULL DEFAULT 0,
  action_summary jsonb NOT NULL DEFAULT '[]'::jsonb,
  delay_minutes integer NOT NULL DEFAULT 15 CHECK (delay_minutes >= 15 AND delay_minutes <= 120),
  hand_completed_at timestamptz NOT NULL,
  release_not_before timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commander_stream_hand_min_15m_delay CHECK (release_not_before >= hand_completed_at + interval '15 minutes'),
  UNIQUE (venue_id, table_id, hand_number)
);
CREATE INDEX IF NOT EXISTS idx_commander_stream_hand_buffer_release
  ON public.commander_stream_hand_buffer (venue_id, table_id, release_not_before DESC);
ALTER TABLE public.commander_stream_hand_buffer ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_stream_hand_buffer FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_stream_hand_buffer TO service_role;

-- 9. House Rathole Locks (P2-12)
CREATE TABLE IF NOT EXISTS public.commander_rathole_locks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  member_id uuid REFERENCES public.commander_members(id) ON DELETE CASCADE,
  player_id uuid,
  game_type text NOT NULL,
  stakes text NOT NULL,
  cashout_amount numeric NOT NULL CHECK (cashout_amount > 0),
  min_return_buyin numeric NOT NULL CHECK (min_return_buyin > 0),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commander_rathole_locks_lookup
  ON public.commander_rathole_locks (venue_id, game_type, stakes, expires_at DESC);
ALTER TABLE public.commander_rathole_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_rathole_locks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_rathole_locks TO service_role;

-- 10. Staff Flight-Simulator Certification Drills (P2-19)
CREATE TABLE IF NOT EXISTS public.commander_staff_training_drills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES public.commander_staff(id) ON DELETE CASCADE,
  role text NOT NULL,
  scenario_code text NOT NULL,
  passed boolean NOT NULL,
  score integer NOT NULL CHECK (score >= 0 AND score <= 100),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  completed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commander_staff_training_drills_staff
  ON public.commander_staff_training_drills (venue_id, staff_id, completed_at DESC);
ALTER TABLE public.commander_staff_training_drills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_staff_training_drills FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_staff_training_drills TO service_role;

-- 11. Tournament Dinner-Break Pre-Orders (P2-23)
CREATE TABLE IF NOT EXISTS public.commander_dinner_preorders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  tournament_id uuid NOT NULL REFERENCES public.commander_tournaments(id) ON DELETE CASCADE,
  member_id uuid REFERENCES public.commander_members(id) ON DELETE SET NULL,
  player_id uuid,
  player_name text,
  table_number integer,
  seat_number integer,
  pickup_wave integer NOT NULL DEFAULT 1 CHECK (pickup_wave >= 1 AND pickup_wave <= 10),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  payment_method text NOT NULL DEFAULT 'comps' CHECK (payment_method IN ('comps', 'prepaid', 'cash_at_counter')),
  amount_cents integer NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  status text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'preparing', 'ready', 'picked_up', 'cancelled')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commander_dinner_preorders_mtt_wave
  ON public.commander_dinner_preorders (venue_id, tournament_id, pickup_wave, status);
ALTER TABLE public.commander_dinner_preorders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_dinner_preorders FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_dinner_preorders TO service_role;

-- 12. Single-Venue Logical Disaster-Recovery Snapshots (P2-18)
CREATE TABLE IF NOT EXISTS public.commander_venue_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  label text NOT NULL,
  created_by_staff_id uuid,
  row_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  snapshot_payload jsonb NOT NULL,
  payload_sha256 text NOT NULL,
  restored_at timestamptz,
  restored_by_staff_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_commander_venue_snapshots_venue_created
  ON public.commander_venue_snapshots (venue_id, created_at DESC);
ALTER TABLE public.commander_venue_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_venue_snapshots FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_venue_snapshots TO service_role;
COMMIT;
