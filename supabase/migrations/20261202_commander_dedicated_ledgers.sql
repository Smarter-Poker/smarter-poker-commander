-- 2026-12-02 Commander Dedicated Ledger & Operational Tables
-- Additive, idempotent migration providing first-class indexed SQL tables for
-- Wave A/C/D features (player boxes, jackpot ledger, satellite tickets, and
-- display takeovers) so venues promoting off JSONB settings gain relational
-- indexing and strict row-level security without breaking compatibility.
--
-- Security posture:
--   Every table enables Row Level Security and explicitly revokes all default
--   privileges from PUBLIC, anon, authenticated, and service_role before
--   granting explicit service_role access (required by
--   scripts/ci/check-explicit-table-access.mjs).

--------------------------------------------------------------------------------
-- 1. public.commander_player_boxes
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.commander_player_boxes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  member_id uuid,
  box_number text NOT NULL,
  holder_name text NOT NULL,
  deposit_balance_cents bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  opened_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, box_number)
);

CREATE INDEX IF NOT EXISTS idx_commander_player_boxes_venue_status
  ON public.commander_player_boxes (venue_id, status);

CREATE INDEX IF NOT EXISTS idx_commander_player_boxes_member_id
  ON public.commander_player_boxes (member_id)
  WHERE member_id IS NOT NULL;

ALTER TABLE public.commander_player_boxes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_player_boxes FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON TABLE public.commander_player_boxes TO service_role;

COMMENT ON TABLE public.commander_player_boxes IS
  'Dedicated safe-deposit player box registry and deposit ledger per venue.';

--------------------------------------------------------------------------------
-- 2. public.commander_jackpot_ledger
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.commander_jackpot_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  pool_key text NOT NULL,
  entry_type text NOT NULL,
  amount_cents bigint NOT NULL,
  balance_after_cents bigint NOT NULL,
  notes text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_jackpot_ledger_venue_pool_created
  ON public.commander_jackpot_ledger (venue_id, pool_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_jackpot_ledger_venue_created
  ON public.commander_jackpot_ledger (venue_id, created_at DESC);

ALTER TABLE public.commander_jackpot_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_jackpot_ledger FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON TABLE public.commander_jackpot_ledger TO service_role;

COMMENT ON TABLE public.commander_jackpot_ledger IS
  'Append-oriented jackpot pool ledger recording drops, payouts, and adjustments per venue.';

--------------------------------------------------------------------------------
-- 3. public.commander_satellite_tickets
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.commander_satellite_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  source_tournament_id uuid,
  target_tournament_id uuid,
  member_id uuid,
  holder_name text NOT NULL,
  ticket_value_cents bigint NOT NULL,
  status text NOT NULL DEFAULT 'issued',
  issued_at timestamptz NOT NULL DEFAULT now(),
  redeemed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_commander_satellite_tickets_venue_status
  ON public.commander_satellite_tickets (venue_id, status, issued_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_satellite_tickets_target_tournament
  ON public.commander_satellite_tickets (target_tournament_id)
  WHERE target_tournament_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_commander_satellite_tickets_member_id
  ON public.commander_satellite_tickets (member_id)
  WHERE member_id IS NOT NULL;

ALTER TABLE public.commander_satellite_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_satellite_tickets FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON TABLE public.commander_satellite_tickets TO service_role;

COMMENT ON TABLE public.commander_satellite_tickets IS
  'Satellite tournament seat tickets issued and redeemed per venue.';

--------------------------------------------------------------------------------
-- 4. public.commander_display_takeovers
--------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.commander_display_takeovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  title text NOT NULL,
  message text NOT NULL,
  priority text NOT NULL DEFAULT 'normal',
  expires_at timestamptz NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_display_takeovers_venue_expires
  ON public.commander_display_takeovers (venue_id, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_display_takeovers_venue_created
  ON public.commander_display_takeovers (venue_id, created_at DESC);

ALTER TABLE public.commander_display_takeovers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_display_takeovers FROM PUBLIC, anon, authenticated, service_role;
GRANT ALL ON TABLE public.commander_display_takeovers TO service_role;

COMMENT ON TABLE public.commander_display_takeovers IS
  'Timed full-screen display takeover announcements for venue TV boards.';
