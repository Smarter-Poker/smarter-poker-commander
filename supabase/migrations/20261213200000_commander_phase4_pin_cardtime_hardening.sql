-- @live-proof: (EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_staff' AND column_name='pin_updated_at') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_venue_settings' AND column_name='manual_time_manager_threshold_minutes') AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='commander_card_time_receipts' AND indexname='idx_commander_card_time_receipts_venue_kind_created') AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='commander_card_time_receipts' AND indexname='idx_commander_card_time_receipts_venue_created') AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='commander_rate_limits' AND indexname='idx_commander_rate_limits_active_blocks') AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='commander_table_sessions' AND indexname='idx_commander_table_sessions_venue_member_live') AND to_regprocedure('public.commander_prune_expired_rate_limits(integer,integer)') IS NOT NULL AND has_function_privilege('service_role','public.commander_prune_expired_rate_limits(integer,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_prune_expired_rate_limits(integer,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_prune_expired_rate_limits(integer,integer)','EXECUTE'))
--
-- Phase 4 PIN Security, Card Time Threshold & Rate-Limit Hardening (2026-12-13):
--   1. Adds commander_staff.pin_updated_at for immediate server-side revocation
--      of PIN and override sessions minted before a PIN reset or rotation.
--   2. Adds commander_venue_settings.manual_time_manager_threshold_minutes
--      (default 240, range 15..14400) for configurable large manual time thresholds.
--   3. Adds measured composite/partial indexes for card-time receipt queries,
--      active PIN lockout lookups, and live member table session lookups.
--   4. Adds bounded SECURITY DEFINER RPC commander_prune_expired_rate_limits
--      restricted exclusively to service_role.
BEGIN;
SET LOCAL lock_timeout = '2s';

-- 1. Staff PIN rotation timestamp for immediate session revocation
ALTER TABLE public.commander_staff
  ADD COLUMN IF NOT EXISTS pin_updated_at timestamptz;

-- 2. Venue manual time manager approval threshold (15 min to 10 days, default 4 hours)
ALTER TABLE public.commander_venue_settings
  ADD COLUMN IF NOT EXISTS manual_time_manager_threshold_minutes integer NOT NULL DEFAULT 240
  CHECK (manual_time_manager_threshold_minutes >= 15 AND manual_time_manager_threshold_minutes <= 14400);

-- 3. Performance indexes measured on live Commander workloads
CREATE INDEX IF NOT EXISTS idx_commander_card_time_receipts_venue_kind_created
  ON public.commander_card_time_receipts (venue_id, kind, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_commander_card_time_receipts_venue_created
  ON public.commander_card_time_receipts (venue_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_commander_rate_limits_active_blocks
  ON public.commander_rate_limits (endpoint, blocked_until DESC)
  WHERE is_blocked = true;

CREATE INDEX IF NOT EXISTS idx_commander_table_sessions_venue_member_live
  ON public.commander_table_sessions (venue_id, member_id)
  INCLUDE (table_number)
  WHERE status IN ('active', 'paused', 'meal_break');

-- 4. Bounded expired rate-limit pruner RPC (service_role only)
CREATE OR REPLACE FUNCTION public.commander_prune_expired_rate_limits(
  p_older_than_hours integer DEFAULT 24,
  p_batch_limit integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_hours integer := LEAST(GREATEST(COALESCE(p_older_than_hours, 24), 1), 720);
  v_limit integer := LEAST(GREATEST(COALESCE(p_batch_limit, 500), 1), 2000);
  v_deleted integer := 0;
BEGIN
  WITH doomed AS (
    SELECT id
    FROM public.commander_rate_limits
    WHERE (is_blocked = false OR blocked_until IS NULL OR blocked_until < now())
      AND (
        COALESCE(last_request_at, window_start) IS NULL
        OR COALESCE(last_request_at, window_start) < now() - make_interval(hours => v_hours)
      )
    ORDER BY last_request_at ASC NULLS FIRST
    LIMIT v_limit
  ),
  removed AS (
    DELETE FROM public.commander_rate_limits rl
    USING doomed
    WHERE rl.id = doomed.id
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_deleted FROM removed;

  RETURN COALESCE(v_deleted, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.commander_prune_expired_rate_limits(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_prune_expired_rate_limits(integer, integer) TO service_role;

COMMIT;
