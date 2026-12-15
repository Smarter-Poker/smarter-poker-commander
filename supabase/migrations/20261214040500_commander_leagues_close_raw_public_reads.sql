-- @live-proof: NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name IN ('commander_league_standings', 'commander_leagues') AND grantee IN ('anon', 'authenticated') AND privilege_type = 'SELECT')
-- ═══════════════════════════════════════════════════════════════════════
-- 20261214040500_commander_leagues_close_raw_public_reads.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        2 (RLS / grants)
-- AUTHOR:      leagues hardening, 2026-12-13
-- AFFECTS:     RLS policies and anon/authenticated grants on
--              commander_leagues and commander_league_standings
-- IRREVERSIBLE: no (rollback below)
--
-- WHY:
--   Both tables were readable by anyone holding the public (anon) key, row
--   policy USING (true) on standings and "public status" on leagues. That
--   raw read bypasses every privacy rule the league API applies:
--     - standings rows carry player_id (account ids), member_id and
--       earnings for every player, including practice leagues and leagues
--       whose owner turned Public Standings off;
--     - commander_leagues.scoring_system carries player_aliases (merges of
--       account and member ids) and moved_out.
--   The only client readers were two smarter.poker realtime subscriptions,
--   replaced by polling the API in the same release. Every supported read
--   goes through the Commander API with the service role, which these
--   changes do not touch.
--
-- HOW:
--   - drop the two public read policies;
--   - revoke SELECT on both tables from anon and authenticated.
--   RLS stays enabled, so with no policy and no grant the public key reads
--   nothing. service_role (the API) is unaffected.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS standings_public ON public.commander_league_standings;
DROP POLICY IF EXISTS leagues_public ON public.commander_leagues;

REVOKE SELECT ON public.commander_league_standings FROM anon, authenticated;
REVOKE SELECT ON public.commander_leagues FROM anon, authenticated;

-- Post-apply assertions: no public grant and no public policy remain.
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM information_schema.role_table_grants
   WHERE table_schema = 'public'
     AND table_name IN ('commander_league_standings', 'commander_leagues')
     AND grantee IN ('anon', 'authenticated') AND privilege_type = 'SELECT';
  IF n <> 0 THEN RAISE EXCEPTION 'public SELECT grant still present on commander_leagues (%)', n; END IF;
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename IN ('commander_league_standings', 'commander_leagues')
     AND policyname IN ('standings_public', 'leagues_public');
  IF n <> 0 THEN RAISE EXCEPTION 'public league read policy still present (%)', n; END IF;
END $$;

COMMIT;

-- ROLLBACK (copy-paste):
-- BEGIN;
-- GRANT SELECT ON public.commander_league_standings TO anon, authenticated;
-- GRANT SELECT ON public.commander_leagues TO anon, authenticated;
-- CREATE POLICY standings_public ON public.commander_league_standings FOR SELECT USING (true);
-- CREATE POLICY leagues_public ON public.commander_leagues FOR SELECT
--   USING (status = ANY (ARRAY['upcoming'::text, 'active'::text, 'completed'::text]));
-- COMMIT;
