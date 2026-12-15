-- @live-proof: SELECT to_regclass('public.commander_league_board_snapshots') IS NOT NULL AND to_regclass('public.commander_league_sponsor_events') IS NOT NULL AND to_regclass('public.commander_league_notification_prefs') IS NOT NULL AND to_regclass('public.commander_league_roster_requests') IS NOT NULL AND to_regprocedure('public.commander_league_sponsor_roi(uuid)') IS NOT NULL
-- Phase 7: Normalized Postgres tables for League Board Snapshots, Sponsor Events,
-- Player Notification Preferences, and Team Captain Roster Requests + Sponsor ROI RPC.
-- Applied live to kuklfnapbkmacvwxktbh on 2026-12-15.

SET LOCAL lock_timeout = '5s';

-- 1. Persistent DB-backed league board snapshots (replaces volatile serverless RAM cache)
CREATE TABLE IF NOT EXISTS public.commander_league_board_snapshots (
  league_id uuid PRIMARY KEY REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  venue_id integer,
  etag text NOT NULL,
  board_json jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '5 minutes')
);

CREATE INDEX IF NOT EXISTS idx_league_board_snapshots_expires
  ON public.commander_league_board_snapshots (expires_at);

ALTER TABLE public.commander_league_board_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_league_board_snapshots FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_league_board_snapshots TO service_role;

-- 2. Append-only sponsor impression/click events (eliminates JSONB write contention)
CREATE TABLE IF NOT EXISTS public.commander_league_sponsor_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  venue_id integer,
  event_type text NOT NULL CHECK (event_type IN ('impression', 'click')),
  surface text NOT NULL CHECK (surface IN ('hub', 'embed', 'tv', 'pass', 'og')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_league_sponsor_events_league_created
  ON public.commander_league_sponsor_events (league_id, created_at DESC);

ALTER TABLE public.commander_league_sponsor_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_league_sponsor_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_league_sponsor_events TO service_role;

-- 3. Normalized player league notification preferences with quiet hours
CREATE TABLE IF NOT EXISTS public.commander_league_notification_prefs (
  league_id uuid NOT NULL REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  reminders_enabled boolean NOT NULL DEFAULT true,
  cutline_alerts_enabled boolean NOT NULL DEFAULT true,
  dispute_updates_enabled boolean NOT NULL DEFAULT true,
  quiet_hours_start text NOT NULL DEFAULT '22:00',
  quiet_hours_end text NOT NULL DEFAULT '08:00',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (league_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_league_notification_prefs_user
  ON public.commander_league_notification_prefs (user_id);

ALTER TABLE public.commander_league_notification_prefs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_league_notification_prefs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_league_notification_prefs TO service_role;

-- 4. Normalized team captain roster requests
CREATE TABLE IF NOT EXISTS public.commander_league_roster_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  venue_id integer,
  team_name text NOT NULL,
  captain_user_id uuid NOT NULL,
  captain_name text NOT NULL,
  request_type text NOT NULL CHECK (request_type IN ('add_player', 'substitute_player', 'remove_player')),
  target_player_name text NOT NULL,
  replacing_player_name text,
  notes text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note text,
  reviewed_by_staff text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_league_roster_requests_league_status
  ON public.commander_league_roster_requests (league_id, status, created_at DESC);

ALTER TABLE public.commander_league_roster_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_league_roster_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_league_roster_requests TO service_role;

-- 5. Fast aggregate RPC for sponsor ROI across surfaces
CREATE OR REPLACE FUNCTION public.commander_league_sponsor_roi(p_league_id uuid)
RETURNS TABLE (
  surface text,
  impressions bigint,
  clicks bigint,
  last_event_at timestamptz
)
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    e.surface,
    COUNT(*) FILTER (WHERE e.event_type = 'impression') AS impressions,
    COUNT(*) FILTER (WHERE e.event_type = 'click') AS clicks,
    MAX(e.created_at) AS last_event_at
  FROM public.commander_league_sponsor_events e
  WHERE e.league_id = p_league_id
  GROUP BY e.surface
  ORDER BY e.surface;
$$;

REVOKE ALL ON FUNCTION public.commander_league_sponsor_roi(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commander_league_sponsor_roi(uuid) TO service_role;
