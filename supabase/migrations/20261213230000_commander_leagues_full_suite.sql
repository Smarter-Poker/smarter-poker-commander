-- @live-proof: EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_league_adjustments')
-- Club Commander Poker Leagues Full Suite (Phase 2, 2026-12-13)
-- Purely additive schema upgrade:
--   1. commander_league_adjustments: audited manual bonuses, penalties,
--      early-bird overrides, offline events, and mid-season CSV imports that
--      persist across standings recalculations.
--   2. commander_league_event_overrides: per-event include/exclude flags and
--      Major / Double-Points multipliers (1.5x / 2x).
--   3. commander_league_memberships: season dues tracking, opt-in enrollment,
--      and team/squad assignments.
--   4. commander_league_templates: saved custom venue league templates.
--   5. commander_league_audit_log: immutable audit trail & Hall of Fame snapshots.
--   6. Additive analytics/scoring columns on commander_league_event_results
--      and commander_league_standings.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.commander_league_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  venue_id integer NOT NULL,
  player_key text NOT NULL,
  player_id uuid,
  member_id uuid,
  player_name text,
  adjustment_type text NOT NULL DEFAULT 'bonus',
  points_delta integer NOT NULL DEFAULT 0,
  events_delta integer NOT NULL DEFAULT 0,
  wins_delta integer NOT NULL DEFAULT 0,
  cashes_delta integer NOT NULL DEFAULT 0,
  earnings_delta numeric NOT NULL DEFAULT 0,
  knockouts_delta integer NOT NULL DEFAULT 0,
  reason text NOT NULL,
  staff_id uuid,
  staff_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_league_adjustments_league
  ON public.commander_league_adjustments (league_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_commander_league_adjustments_player
  ON public.commander_league_adjustments (league_id, player_key);

ALTER TABLE public.commander_league_adjustments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_league_adjustments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_league_adjustments TO service_role;

CREATE TABLE IF NOT EXISTS public.commander_league_event_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  tournament_id uuid NOT NULL,
  venue_id integer NOT NULL,
  excluded boolean NOT NULL DEFAULT false,
  points_multiplier numeric NOT NULL DEFAULT 1,
  label text,
  notes text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_league_event_overrides_once
  ON public.commander_league_event_overrides (league_id, tournament_id);

ALTER TABLE public.commander_league_event_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_league_event_overrides FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_league_event_overrides TO service_role;

CREATE TABLE IF NOT EXISTS public.commander_league_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  venue_id integer NOT NULL,
  player_key text NOT NULL,
  player_id uuid,
  member_id uuid,
  player_name text,
  dues_paid boolean NOT NULL DEFAULT false,
  dues_amount numeric NOT NULL DEFAULT 0,
  dues_paid_at timestamptz,
  dues_receipt_ref text,
  team_name text,
  enrolled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_league_memberships_once
  ON public.commander_league_memberships (league_id, player_key);
CREATE INDEX IF NOT EXISTS idx_commander_league_memberships_league
  ON public.commander_league_memberships (league_id);

ALTER TABLE public.commander_league_memberships ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_league_memberships FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_league_memberships TO service_role;

CREATE TABLE IF NOT EXISTS public.commander_league_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  name text NOT NULL,
  description text,
  season text,
  prize_pool numeric,
  scoring_system jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_league_templates_venue
  ON public.commander_league_templates (venue_id, created_at DESC);

ALTER TABLE public.commander_league_templates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_league_templates FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_league_templates TO service_role;

CREATE TABLE IF NOT EXISTS public.commander_league_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  venue_id integer NOT NULL,
  action text NOT NULL,
  actor_id uuid,
  actor_name text,
  summary text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_commander_league_audit_log_league
  ON public.commander_league_audit_log (league_id, created_at DESC);

ALTER TABLE public.commander_league_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_league_audit_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_league_audit_log TO service_role;

ALTER TABLE public.commander_league_event_results
  ADD COLUMN IF NOT EXISTS knockouts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS early_bird boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS event_date date,
  ADD COLUMN IF NOT EXISTS multiplier numeric NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS withheld_amount numeric NOT NULL DEFAULT 0;

ALTER TABLE public.commander_league_standings
  ADD COLUMN IF NOT EXISTS knockouts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS final_tables integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS previous_rank integer,
  ADD COLUMN IF NOT EXISTS best_finish integer,
  ADD COLUMN IF NOT EXISTS team_name text;

COMMIT;
