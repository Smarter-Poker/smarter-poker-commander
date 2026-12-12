-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_self_exclusions'::regclass) AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_spending_limits'::regclass) AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='commander_self_exclusions' AND policyname='exclusions_player') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='commander_self_exclusions' AND policyname='exclusions_player_select' AND cmd='SELECT') AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='commander_spending_limits' AND policyname='limits_player') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='commander_spending_limits' AND policyname='limits_player_select' AND cmd='SELECT') AND NOT has_table_privilege('anon','public.commander_self_exclusions','SELECT') AND NOT has_table_privilege('anon','public.commander_self_exclusions','INSERT') AND NOT has_table_privilege('anon','public.commander_self_exclusions','UPDATE') AND NOT has_table_privilege('anon','public.commander_self_exclusions','DELETE') AND has_table_privilege('authenticated','public.commander_self_exclusions','SELECT') AND NOT has_table_privilege('authenticated','public.commander_self_exclusions','INSERT') AND NOT has_table_privilege('authenticated','public.commander_self_exclusions','UPDATE') AND NOT has_table_privilege('authenticated','public.commander_self_exclusions','DELETE') AND NOT has_table_privilege('authenticated','public.commander_self_exclusions','TRUNCATE') AND NOT has_table_privilege('anon','public.commander_spending_limits','SELECT') AND NOT has_table_privilege('anon','public.commander_spending_limits','INSERT') AND NOT has_table_privilege('anon','public.commander_spending_limits','UPDATE') AND NOT has_table_privilege('anon','public.commander_spending_limits','DELETE') AND has_table_privilege('authenticated','public.commander_spending_limits','SELECT') AND NOT has_table_privilege('authenticated','public.commander_spending_limits','INSERT') AND NOT has_table_privilege('authenticated','public.commander_spending_limits','UPDATE') AND NOT has_table_privilege('authenticated','public.commander_spending_limits','DELETE') AND NOT has_table_privilege('authenticated','public.commander_spending_limits','TRUNCATE') AND to_regprocedure('public.commander_bump_membership_revision()') IS NOT NULL AND NOT has_function_privilege('authenticated',to_regprocedure('public.commander_bump_membership_revision()'),'EXECUTE') AND NOT has_function_privilege('anon',to_regprocedure('public.commander_bump_membership_revision()'),'EXECUTE') AND (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexname IN ('idx_commander_system_log_venue_created','idx_commander_system_log_created_desc','idx_commander_table_sessions_venue_started','idx_commander_table_sessions_venue_status','idx_commander_dealer_rotations_venue_started','idx_commander_cash_transactions_venue_created','idx_commander_cash_transactions_tournament','idx_commander_promotions_venue_active_status','idx_commander_incidents_venue_created','idx_commander_comp_redemptions_venue_created','idx_commander_promotion_awards_venue_created','idx_commander_dealers_venue_active','idx_commander_time_sessions_venue_started','idx_commander_time_sessions_venue_status','idx_commander_export_jobs_venue_created','idx_commander_tax_events_venue_event_date','idx_commander_waitlist_history_venue_created','idx_commander_player_reputation_venue_member','idx_commander_player_reputation_venue_created','idx_commander_self_exclusions_player_id','idx_commander_self_exclusions_venue_expires','idx_commander_comp_transactions_venue_created','idx_commander_high_hands_venue_created')) = 23
--
-- Club Commander R5 Database Security Hardening & High-Scan Composite Indexes (2026-12-12)
--
-- 1. P0 Responsible Gaming RLS Bypass Fix:
--    Previously, `exclusions_player` on `public.commander_self_exclusions` and
--    `limits_player` on `public.commander_spending_limits` were FOR ALL policies
--    with INSERT/UPDATE/DELETE table grants held by `authenticated` and `anon`,
--    letting a self-excluded player DELETE or UPDATE their own exclusion or
--    spending limits directly via PostgREST.
--    All legitimate writes go through audited server API routes (service_role).
--    Replace both policies with SELECT-only policies scoped to `(SELECT auth.uid())`,
--    revoke all privileges from PUBLIC and anon, and revoke write privileges
--    from authenticated while retaining SELECT for own-row reads.
--
-- 2. Security Advisor WARN Fix:
--    `public.commander_bump_membership_revision()` is a SECURITY DEFINER trigger
--    function that does not need EXECUTE granted to PUBLIC, anon, or authenticated.
--    Revoke EXECUTE cleanly inside an idempotent DO block.
--
-- 3. High-Scan Production Composite Indexes:
--    Purely additive `CREATE INDEX IF NOT EXISTS` statements covering the 17
--    highest sequential-scan Commander tables in production.
--
-- Strictly additive / hardening DDL: zero dropped or renamed columns, zero new tables.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ============================================================================
-- 1. P0 Responsible Gaming RLS Hardening
-- ============================================================================

ALTER TABLE public.commander_self_exclusions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS exclusions_player ON public.commander_self_exclusions;
DROP POLICY IF EXISTS exclusions_player_select ON public.commander_self_exclusions;
CREATE POLICY exclusions_player_select
  ON public.commander_self_exclusions
  FOR SELECT
  TO authenticated
  USING (player_id = (SELECT auth.uid()));

REVOKE ALL ON public.commander_self_exclusions FROM PUBLIC;
REVOKE ALL ON public.commander_self_exclusions FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.commander_self_exclusions FROM authenticated;
GRANT SELECT ON public.commander_self_exclusions TO authenticated;

ALTER TABLE public.commander_spending_limits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS limits_player ON public.commander_spending_limits;
DROP POLICY IF EXISTS limits_player_select ON public.commander_spending_limits;
CREATE POLICY limits_player_select
  ON public.commander_spending_limits
  FOR SELECT
  TO authenticated
  USING (player_id = (SELECT auth.uid()));

REVOKE ALL ON public.commander_spending_limits FROM PUBLIC;
REVOKE ALL ON public.commander_spending_limits FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.commander_spending_limits FROM authenticated;
GRANT SELECT ON public.commander_spending_limits TO authenticated;

-- ============================================================================
-- 2. Security Advisor WARN Fix: Trigger Function EXECUTE Revocation
-- ============================================================================

DO $$
BEGIN
  IF to_regprocedure('public.commander_bump_membership_revision()') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.commander_bump_membership_revision() FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

-- ============================================================================
-- 3. High-Scan Production Composite Indexes (23 indexes across 17 tables)
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_commander_system_log_venue_created
  ON public.commander_system_log (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_system_log_created_desc
  ON public.commander_system_log (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_table_sessions_venue_started
  ON public.commander_table_sessions (venue_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_table_sessions_venue_status
  ON public.commander_table_sessions (venue_id, status);

CREATE INDEX IF NOT EXISTS idx_commander_dealer_rotations_venue_started
  ON public.commander_dealer_rotations (venue_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_cash_transactions_venue_created
  ON public.commander_cash_transactions (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_cash_transactions_tournament
  ON public.commander_cash_transactions (tournament_id)
  WHERE tournament_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_commander_promotions_venue_active_status
  ON public.commander_promotions (venue_id, is_active, status);

CREATE INDEX IF NOT EXISTS idx_commander_incidents_venue_created
  ON public.commander_incidents (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_comp_redemptions_venue_created
  ON public.commander_comp_redemptions (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_promotion_awards_venue_created
  ON public.commander_promotion_awards (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_dealers_venue_active
  ON public.commander_dealers (venue_id, is_active);

CREATE INDEX IF NOT EXISTS idx_commander_time_sessions_venue_started
  ON public.commander_time_sessions (venue_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_time_sessions_venue_status
  ON public.commander_time_sessions (venue_id, status);

CREATE INDEX IF NOT EXISTS idx_commander_export_jobs_venue_created
  ON public.commander_export_jobs (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_tax_events_venue_event_date
  ON public.commander_tax_events (venue_id, event_date DESC);

CREATE INDEX IF NOT EXISTS idx_commander_waitlist_history_venue_created
  ON public.commander_waitlist_history (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_player_reputation_venue_member
  ON public.commander_player_reputation (venue_id, member_id);

CREATE INDEX IF NOT EXISTS idx_commander_player_reputation_venue_created
  ON public.commander_player_reputation (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_self_exclusions_player_id
  ON public.commander_self_exclusions (player_id);

CREATE INDEX IF NOT EXISTS idx_commander_self_exclusions_venue_expires
  ON public.commander_self_exclusions (venue_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_commander_comp_transactions_venue_created
  ON public.commander_comp_transactions (venue_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_commander_high_hands_venue_created
  ON public.commander_high_hands (venue_id, created_at DESC);

COMMIT;
