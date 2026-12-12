-- Pre-migration production-shape fixture for scripts/ci/test-r5-rg-rls-and-indexes.sh (2026-12-12).
-- Seeds the auth.uid() shim, all 17 indexed Commander tables, commander_spending_limits,
-- commander_members, commander_membership_plans, the pre-fix FOR ALL RG policies & grants
-- (which allowed self-excluded players to DELETE/UPDATE their own exclusions/limits), and
-- the SECURITY DEFINER trigger function commander_bump_membership_revision() with excessive
-- EXECUTE grants.
\set ON_ERROR_STOP 1

CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

-- 1. commander_system_log
CREATE TABLE public.commander_system_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  action text NOT NULL,
  details jsonb,
  performed_by uuid,
  performed_by_name text,
  created_at timestamptz DEFAULT now()
);

-- 2. commander_table_sessions
CREATE TABLE public.commander_table_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  table_number integer NOT NULL,
  seat_number integer NOT NULL,
  status text NOT NULL DEFAULT 'active',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. commander_dealer_rotations
CREATE TABLE public.commander_dealer_rotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  dealer_id uuid,
  table_id uuid,
  started_at timestamptz DEFAULT now(),
  ended_at timestamptz
);

-- 4. commander_cash_transactions
CREATE TABLE public.commander_cash_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  tournament_id uuid,
  player_name text NOT NULL,
  type text NOT NULL,
  amount numeric(10,2) NOT NULL,
  created_at timestamptz DEFAULT now()
);

-- 5. commander_promotions
CREATE TABLE public.commander_promotions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  name text NOT NULL,
  promotion_type text NOT NULL,
  is_active boolean DEFAULT true,
  status text DEFAULT 'active',
  created_at timestamptz DEFAULT now()
);

-- 6. commander_incidents
CREATE TABLE public.commander_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  incident_type text NOT NULL,
  description text NOT NULL,
  created_at timestamptz DEFAULT now()
);

-- 7. commander_comp_redemptions
CREATE TABLE public.commander_comp_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  player_id uuid,
  comp_amount numeric NOT NULL,
  redemption_type text NOT NULL,
  created_at timestamptz DEFAULT now()
);

-- 8. commander_promotion_awards
CREATE TABLE public.commander_promotion_awards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  promotion_id uuid,
  award_type text NOT NULL,
  prize_value numeric NOT NULL,
  created_at timestamptz DEFAULT now()
);

-- 9. commander_dealers
CREATE TABLE public.commander_dealers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  name text NOT NULL,
  is_active boolean DEFAULT true,
  created_at timestamptz DEFAULT now()
);

-- 10. commander_time_sessions
CREATE TABLE public.commander_time_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  status text,
  started_at timestamptz DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz DEFAULT now()
);

-- 11. commander_export_jobs
CREATE TABLE public.commander_export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  export_type text NOT NULL,
  status text DEFAULT 'pending',
  created_at timestamptz DEFAULT now()
);

-- 12. commander_tax_events
CREATE TABLE public.commander_tax_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  player_id uuid,
  event_type text NOT NULL,
  gross_amount numeric NOT NULL,
  event_date date,
  created_at timestamptz DEFAULT now()
);

-- 13. commander_waitlist_history
CREATE TABLE public.commander_waitlist_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  player_id uuid,
  game_type text,
  stakes text,
  created_at timestamptz DEFAULT now()
);

-- 14. commander_player_reputation
CREATE TABLE public.commander_player_reputation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  player_id uuid NOT NULL,
  member_id uuid,
  reviewer_id uuid NOT NULL,
  reviewer_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 15. commander_self_exclusions (pre-fix vulnerable RLS + grants)
CREATE TABLE public.commander_self_exclusions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  player_id uuid,
  member_id uuid,
  exclusion_type text NOT NULL,
  exclusion_status text DEFAULT 'active',
  scope text NOT NULL DEFAULT 'venue',
  reason text,
  duration_days integer,
  expires_at timestamptz,
  lifted_at timestamptz,
  lifted_by uuid,
  acknowledged boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);

ALTER TABLE public.commander_self_exclusions ENABLE ROW LEVEL SECURITY;
CREATE POLICY exclusions_player
  ON public.commander_self_exclusions
  FOR ALL
  TO authenticated
  USING (player_id = auth.uid())
  WITH CHECK (player_id = auth.uid());
GRANT ALL ON public.commander_self_exclusions TO anon, authenticated, service_role;

-- 16. commander_comp_transactions
CREATE TABLE public.commander_comp_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  player_id uuid,
  amount numeric NOT NULL,
  transaction_type text NOT NULL,
  created_at timestamptz DEFAULT now()
);

-- 17. commander_high_hands
CREATE TABLE public.commander_high_hands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  hand_rank text NOT NULL,
  player_name text,
  created_at timestamptz DEFAULT now()
);

-- 18. commander_spending_limits (pre-fix vulnerable RLS + grants)
CREATE TABLE public.commander_spending_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid,
  member_id uuid,
  enabled boolean DEFAULT true,
  daily_limit numeric,
  weekly_limit numeric,
  monthly_limit numeric,
  session_limit numeric,
  loss_limit numeric,
  time_limit_hours numeric,
  session_duration_limit integer,
  alerts_enabled boolean DEFAULT true,
  cooling_off_enabled boolean DEFAULT false,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE public.commander_spending_limits ENABLE ROW LEVEL SECURITY;
CREATE POLICY limits_player
  ON public.commander_spending_limits
  FOR ALL
  TO authenticated
  USING (player_id = auth.uid())
  WITH CHECK (player_id = auth.uid());
GRANT ALL ON public.commander_spending_limits TO anon, authenticated, service_role;

-- 19. commander_members + commander_membership_plans + commander_bump_membership_revision()
CREATE TABLE public.commander_membership_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  tier text NOT NULL
);

CREATE TABLE public.commander_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL,
  membership_tier text NOT NULL DEFAULT 'standard',
  membership_status text NOT NULL DEFAULT 'active',
  membership_expires timestamptz,
  cashier_membership_revision uuid
);
GRANT ALL ON public.commander_members TO service_role;

CREATE FUNCTION public.commander_bump_membership_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF tg_op = 'INSERT' OR (new.membership_tier, new.venue_id) IS DISTINCT FROM (old.membership_tier, old.venue_id) THEN
    IF new.membership_tier NOT IN ('standard','gold','platinum','vip','daily','weekly','monthly','yearly')
      AND NOT EXISTS (SELECT 1 FROM public.commander_membership_plans WHERE venue_id = new.venue_id AND tier = new.membership_tier) THEN
      RAISE EXCEPTION USING errcode = '23514', message = 'Membership Tier Is Not Configured For This Club';
    END IF;
  END IF;
  IF tg_op = 'INSERT' THEN
    new.cashier_membership_revision := NULL;
  ELSIF (new.venue_id, new.membership_tier, new.membership_status, new.membership_expires) IS DISTINCT FROM
        (old.venue_id, old.membership_tier, old.membership_status, old.membership_expires) THEN
    new.cashier_membership_revision := gen_random_uuid();
  ELSE
    new.cashier_membership_revision := old.cashier_membership_revision;
  END IF;
  RETURN new;
END $$;

CREATE TRIGGER commander_membership_revision
  BEFORE INSERT OR UPDATE OF venue_id, membership_tier, membership_status, membership_expires, cashier_membership_revision
  ON public.commander_members
  FOR EACH ROW EXECUTE FUNCTION public.commander_bump_membership_revision();

-- Explicitly reproduce pre-fix Security Advisor WARN state (PUBLIC + authenticated + anon EXECUTE).
GRANT EXECUTE ON FUNCTION public.commander_bump_membership_revision() TO PUBLIC, anon, authenticated;

-- Seed test players, RG records, and a member row.
INSERT INTO public.commander_self_exclusions (id, venue_id, player_id, exclusion_type, exclusion_status, scope, reason, expires_at)
VALUES
  ('aaaa0001-0000-4000-8000-000000000001', 71, '11111111-1111-4111-8111-111111111111', 'self', 'active', 'venue', 'Player A permanent exclusion', now() + interval '365 days'),
  ('aaaa0009-0000-4000-8000-000000000009', 71, '11111111-1111-4111-8111-111111111111', 'cooling_off', 'active', 'venue', 'Pre-migration exploit probe row', now() + interval '30 days'),
  ('aaaa0002-0000-4000-8000-000000000002', 71, '22222222-2222-4222-8222-222222222222', 'self', 'active', 'network', 'Player B network exclusion', now() + interval '365 days');

INSERT INTO public.commander_spending_limits (id, player_id, enabled, daily_limit, weekly_limit, monthly_limit)
VALUES
  ('bbbb0001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', true, 500, 1500, 3000),
  ('bbbb0002-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', true, 1000, 2500, 5000);

INSERT INTO public.commander_members (id, venue_id, membership_tier, membership_status)
VALUES ('cccc0001-0000-4000-8000-000000000001', 71, 'daily', 'active');
