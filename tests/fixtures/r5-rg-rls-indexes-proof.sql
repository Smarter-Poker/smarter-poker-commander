-- Post-migration invariant proof for scripts/ci/test-r5-rg-rls-and-indexes.sh (2026-12-12).
\set ON_ERROR_STOP 1

CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT coalesce(ok, false) THEN
    RAISE EXCEPTION 'FAILED: %', what;
  END IF;
END $$;

-- ============================================================================
-- 1. Verify policy replacement metadata on both RG tables
-- ============================================================================

SELECT pg_temp.check(
  NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'commander_self_exclusions' AND policyname = 'exclusions_player'
  ),
  'legacy FOR ALL policy exclusions_player was dropped'
);

SELECT pg_temp.check(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'commander_self_exclusions'
      AND policyname = 'exclusions_player_select'
      AND cmd = 'SELECT'
      AND roles = ARRAY['authenticated']::name[]
  ),
  'exclusions_player_select exists as SELECT-only for authenticated'
);

SELECT pg_temp.check(
  NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'commander_spending_limits' AND policyname = 'limits_player'
  ),
  'legacy FOR ALL policy limits_player was dropped'
);

SELECT pg_temp.check(
  EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'commander_spending_limits'
      AND policyname = 'limits_player_select'
      AND cmd = 'SELECT'
      AND roles = ARRAY['authenticated']::name[]
  ),
  'limits_player_select exists as SELECT-only for authenticated'
);

-- ============================================================================
-- 2. Verify authenticated role: own-row SELECT works, cross-player hidden,
--    INSERT / UPDATE / DELETE all denied with insufficient_privilege (42501)
-- ============================================================================

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);

SELECT pg_temp.check(
  (SELECT count(*) = 1 AND bool_and(player_id = '11111111-1111-4111-8111-111111111111'::uuid)
   FROM public.commander_self_exclusions),
  'authenticated Player A sees only their own self-exclusion row and not Player B'
);

SELECT pg_temp.check(
  (SELECT count(*) = 1 AND bool_and(player_id = '11111111-1111-4111-8111-111111111111'::uuid AND daily_limit = 500)
   FROM public.commander_spending_limits),
  'authenticated Player A sees only their own spending-limits row and not Player B'
);

-- Switch JWT sub to Player B and confirm isolation in both directions.
SELECT set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);

SELECT pg_temp.check(
  (SELECT count(*) = 1 AND bool_and(id = 'aaaa0002-0000-4000-8000-000000000002'::uuid)
   FROM public.commander_self_exclusions),
  'authenticated Player B sees only their own self-exclusion row'
);

SELECT pg_temp.check(
  (SELECT count(*) = 1 AND bool_and(id = 'bbbb0002-0000-4000-8000-000000000002'::uuid)
   FROM public.commander_spending_limits),
  'authenticated Player B sees only their own spending-limits row'
);

-- Switch back to Player A and prove every write verb is rejected.
SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);

DO $$ BEGIN
  INSERT INTO public.commander_self_exclusions (venue_id, player_id, exclusion_type, scope)
  VALUES (71, '11111111-1111-4111-8111-111111111111', 'self', 'venue');
  RAISE EXCEPTION 'FAILED: authenticated inserted into commander_self_exclusions';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  UPDATE public.commander_self_exclusions
  SET exclusion_status = 'lifted', lifted_at = now()
  WHERE id = 'aaaa0001-0000-4000-8000-000000000001';
  RAISE EXCEPTION 'FAILED: authenticated updated commander_self_exclusions';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  DELETE FROM public.commander_self_exclusions
  WHERE id = 'aaaa0001-0000-4000-8000-000000000001';
  RAISE EXCEPTION 'FAILED: authenticated deleted from commander_self_exclusions';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  INSERT INTO public.commander_spending_limits (player_id, daily_limit)
  VALUES ('11111111-1111-4111-8111-111111111111', 999999);
  RAISE EXCEPTION 'FAILED: authenticated inserted into commander_spending_limits';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  UPDATE public.commander_spending_limits
  SET daily_limit = 999999, enabled = false
  WHERE id = 'bbbb0001-0000-4000-8000-000000000001';
  RAISE EXCEPTION 'FAILED: authenticated updated commander_spending_limits';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  DELETE FROM public.commander_spending_limits
  WHERE id = 'bbbb0001-0000-4000-8000-000000000001';
  RAISE EXCEPTION 'FAILED: authenticated deleted from commander_spending_limits';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

RESET ROLE;

-- ============================================================================
-- 3. Verify anon role has zero access (SELECT / INSERT / UPDATE / DELETE denied)
-- ============================================================================

SET ROLE anon;

DO $$ BEGIN
  PERFORM count(*) FROM public.commander_self_exclusions;
  RAISE EXCEPTION 'FAILED: anon selected from commander_self_exclusions';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  INSERT INTO public.commander_self_exclusions (venue_id, player_id, exclusion_type, scope)
  VALUES (71, '11111111-1111-4111-8111-111111111111', 'self', 'venue');
  RAISE EXCEPTION 'FAILED: anon inserted into commander_self_exclusions';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  UPDATE public.commander_self_exclusions SET exclusion_status = 'lifted';
  RAISE EXCEPTION 'FAILED: anon updated commander_self_exclusions';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  DELETE FROM public.commander_self_exclusions;
  RAISE EXCEPTION 'FAILED: anon deleted from commander_self_exclusions';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM count(*) FROM public.commander_spending_limits;
  RAISE EXCEPTION 'FAILED: anon selected from commander_spending_limits';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  INSERT INTO public.commander_spending_limits (player_id, daily_limit)
  VALUES ('11111111-1111-4111-8111-111111111111', 999999);
  RAISE EXCEPTION 'FAILED: anon inserted into commander_spending_limits';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  UPDATE public.commander_spending_limits SET enabled = false;
  RAISE EXCEPTION 'FAILED: anon updated commander_spending_limits';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  DELETE FROM public.commander_spending_limits;
  RAISE EXCEPTION 'FAILED: anon deleted from commander_spending_limits';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

RESET ROLE;

-- ============================================================================
-- 4. Verify service_role retains full audited server write access and
--    trigger function commander_bump_membership_revision() works with EXECUTE revoked
-- ============================================================================

SELECT pg_temp.check(
  NOT has_function_privilege('public', 'public.commander_bump_membership_revision()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.commander_bump_membership_revision()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.commander_bump_membership_revision()', 'EXECUTE'),
  'PUBLIC, anon, and authenticated do not have EXECUTE on commander_bump_membership_revision()'
);

SET ROLE service_role;

SELECT pg_temp.check(
  (SELECT count(*) = 2 FROM public.commander_self_exclusions),
  'service_role reads both player exclusions intact'
);

SELECT pg_temp.check(
  (SELECT count(*) = 2 FROM public.commander_spending_limits),
  'service_role reads both player spending limits intact'
);

UPDATE public.commander_spending_limits
SET daily_limit = 400
WHERE id = 'bbbb0001-0000-4000-8000-000000000001';

SELECT pg_temp.check(
  (SELECT daily_limit = 400 FROM public.commander_spending_limits WHERE id = 'bbbb0001-0000-4000-8000-000000000001'),
  'service_role updates commander_spending_limits via audited API path'
);

UPDATE public.commander_members
SET membership_tier = 'weekly'
WHERE id = 'cccc0001-0000-4000-8000-000000000001';

SELECT pg_temp.check(
  (SELECT membership_tier = 'weekly' AND cashier_membership_revision IS NOT NULL
   FROM public.commander_members WHERE id = 'cccc0001-0000-4000-8000-000000000001'),
  'commander_membership_revision trigger still fires after EXECUTE revocation'
);

RESET ROLE;

-- ============================================================================
-- 5. Verify all 23 composite/partial indexes exist in pg_indexes
-- ============================================================================

DO $$
DECLARE
  expected_indexes text[] := ARRAY[
    'idx_commander_system_log_venue_created',
    'idx_commander_system_log_created_desc',
    'idx_commander_table_sessions_venue_started',
    'idx_commander_table_sessions_venue_status',
    'idx_commander_dealer_rotations_venue_started',
    'idx_commander_cash_transactions_venue_created',
    'idx_commander_cash_transactions_tournament',
    'idx_commander_promotions_venue_active_status',
    'idx_commander_incidents_venue_created',
    'idx_commander_comp_redemptions_venue_created',
    'idx_commander_promotion_awards_venue_created',
    'idx_commander_dealers_venue_active',
    'idx_commander_time_sessions_venue_started',
    'idx_commander_time_sessions_venue_status',
    'idx_commander_export_jobs_venue_created',
    'idx_commander_tax_events_venue_event_date',
    'idx_commander_waitlist_history_venue_created',
    'idx_commander_player_reputation_venue_member',
    'idx_commander_player_reputation_venue_created',
    'idx_commander_self_exclusions_player_id',
    'idx_commander_self_exclusions_venue_expires',
    'idx_commander_comp_transactions_venue_created',
    'idx_commander_high_hands_venue_created'
  ];
  idx text;
  found_count integer;
BEGIN
  FOREACH idx IN ARRAY expected_indexes LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = idx
    ) THEN
      RAISE EXCEPTION 'FAILED: missing expected index %', idx;
    END IF;
  END LOOP;

  SELECT count(*) INTO found_count
  FROM pg_indexes
  WHERE schemaname = 'public' AND indexname = ANY(expected_indexes);

  IF found_count <> 23 THEN
    RAISE EXCEPTION 'FAILED: expected 23 indexes, found %', found_count;
  END IF;
END $$;

SELECT pg_temp.check(
  EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'idx_commander_cash_transactions_tournament'
      AND indexdef ILIKE '%WHERE (tournament_id IS NOT NULL)%'
  ),
  'idx_commander_cash_transactions_tournament preserves partial WHERE predicate'
);
