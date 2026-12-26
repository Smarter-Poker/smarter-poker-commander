-- @live-proof: (SELECT NOT EXISTS (SELECT 1 FROM public.fn_policy_function_grant_gaps() g WHERE g.table_name = 'commander_freerolls') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'commander_freerolls' AND policyname = 'commander_freerolls_public_read' AND roles = '{anon}') AND NOT has_function_privilege('anon', 'public.fn_user_is_active_staff_at_venue(integer)', 'EXECUTE'))
-- Installed version 20261226002738 gave commander_freerolls one read policy for
-- anon and authenticated: is_public OR fn_user_is_active_staff_at_venue(venue_id).
-- anon may not execute that function (revoked on purpose, 20260520000001), and
-- PostgreSQL checks the privilege whatever is_public says, so every signed-out
-- read of the table ended "permission denied for function".
-- A signed-out visitor is never staff: anon gets its own policy that calls no
-- function. The function stays closed to anon.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

ALTER POLICY commander_freerolls_read ON public.commander_freerolls TO authenticated;

DROP POLICY IF EXISTS commander_freerolls_public_read ON public.commander_freerolls;
CREATE POLICY commander_freerolls_public_read
  ON public.commander_freerolls
  FOR SELECT
  TO anon
  USING (is_public = true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.fn_policy_function_grant_gaps() g WHERE g.table_name = 'commander_freerolls') THEN
    RAISE EXCEPTION 'commander_freerolls still has a policy its own role cannot run';
  END IF;
END $$;
COMMIT;
