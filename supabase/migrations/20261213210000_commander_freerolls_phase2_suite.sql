-- @live-proof: EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_freeroll_templates') AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_freeroll_snapshots')
-- Club Commander Free Rolls Phase 2 Master Suite (2026-12-13)
-- Purely additive schema upgrade covering Phases 2A-2D:
--   1. commander_freeroll_templates: saved venue custom freeroll templates.
--   2. commander_freeroll_snapshots: immutable append-only qualification freeze
--      snapshots for dispute verification.
--   3. Additive columns on commander_freerolls (is_public, frozen_at,
--      rsvp_sent_at, parent_series_id) and commander_freeroll_qualifications
--      (rsvp_status, rsvp_at, early_bird_awarded, dealer_addon_paid,
--      dealer_addon_amount, points_redeemed, points_refunded, double_qual_count,
--      raffle_tickets, audit_flag, override_reason, seeded_entry_id,
--      seat_draw_table, seat_draw_seat).
--   4. Atomic FOR UPDATE points redemption/refund RPC
--      public.commander_freeroll_redeem_points (SECURITY INVOKER, search_path='').

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.commander_freeroll_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  name text NOT NULL,
  badge text,
  tagline text,
  qualification_type text NOT NULL DEFAULT 'cash_hours',
  qualification_period text NOT NULL DEFAULT 'weekly',
  qualification_threshold numeric DEFAULT 0,
  prize_pool numeric DEFAULT 0,
  max_qualifiers integer,
  defaults jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_freeroll_templates_venue
  ON public.commander_freeroll_templates (venue_id, created_at DESC);

ALTER TABLE public.commander_freeroll_templates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_freeroll_templates FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_freeroll_templates TO service_role;

CREATE TABLE IF NOT EXISTS public.commander_freeroll_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  freeroll_id uuid NOT NULL REFERENCES public.commander_freerolls(id) ON DELETE CASCADE,
  venue_id integer NOT NULL REFERENCES public.poker_venues(id) ON DELETE CASCADE,
  frozen_by uuid,
  frozen_by_name text,
  reason text,
  qualified_count integer NOT NULL DEFAULT 0,
  alternate_count integer NOT NULL DEFAULT 0,
  total_tracked integer NOT NULL DEFAULT 0,
  roster_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  rules_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_freeroll_snapshots_freeroll
  ON public.commander_freeroll_snapshots (freeroll_id, created_at DESC);

ALTER TABLE public.commander_freeroll_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_freeroll_snapshots FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.commander_freeroll_snapshots TO service_role;

ALTER TABLE public.commander_freerolls
  ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS frozen_at timestamptz,
  ADD COLUMN IF NOT EXISTS rsvp_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS parent_series_id uuid;

ALTER TABLE public.commander_freeroll_qualifications
  ADD COLUMN IF NOT EXISTS rsvp_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS rsvp_at timestamptz,
  ADD COLUMN IF NOT EXISTS early_bird_awarded boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dealer_addon_paid boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dealer_addon_amount numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS points_redeemed integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS points_refunded boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS double_qual_count integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS raffle_tickets integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS audit_flag text,
  ADD COLUMN IF NOT EXISTS override_reason text,
  ADD COLUMN IF NOT EXISTS seeded_entry_id uuid,
  ADD COLUMN IF NOT EXISTS seat_draw_table integer,
  ADD COLUMN IF NOT EXISTS seat_draw_seat integer;

ALTER TABLE public.commander_freeroll_qualifications
  DROP CONSTRAINT IF EXISTS commander_freeroll_qualifications_rsvp_status_check;

ALTER TABLE public.commander_freeroll_qualifications
  ADD CONSTRAINT commander_freeroll_qualifications_rsvp_status_check
  CHECK (rsvp_status = ANY (ARRAY['pending'::text, 'confirmed'::text, 'declined'::text, 'no_show'::text]));

CREATE OR REPLACE FUNCTION public.commander_freeroll_redeem_points(
  p_venue_id integer,
  p_freeroll_id uuid,
  p_qualification_id uuid,
  p_cost integer,
  p_mode text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  event_row public.commander_freerolls%ROWTYPE;
  qual_row public.commander_freeroll_qualifications%ROWTYPE;
BEGIN
  IF p_cost IS NULL OR p_cost < 0 THEN
    RETURN 'invalid_cost';
  END IF;

  SELECT * INTO event_row
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id AND venue_id = p_venue_id
  FOR SHARE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;

  SELECT * INTO qual_row
  FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id AND freeroll_id = p_freeroll_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;

  IF p_mode = 'redeem' THEN
    IF event_row.status IN ('cancelled', 'completed') THEN
      RETURN 'unavailable';
    END IF;
    IF qual_row.points_redeemed > 0 AND qual_row.points_refunded IS FALSE THEN
      RETURN 'already_redeemed';
    END IF;
    IF COALESCE(qual_row.points_earned, 0) < p_cost THEN
      RETURN 'insufficient_points';
    END IF;
    UPDATE public.commander_freeroll_qualifications
    SET points_earned = COALESCE(points_earned, 0) - p_cost,
        points_redeemed = p_cost,
        points_refunded = false,
        is_qualified = true,
        qualified_at = COALESCE(qualified_at, clock_timestamp()),
        updated_at = clock_timestamp()
    WHERE id = p_qualification_id;
    RETURN 'ok';
  ELSIF p_mode = 'refund' THEN
    IF COALESCE(qual_row.points_redeemed, 0) <= 0 OR qual_row.points_refunded IS TRUE THEN
      RETURN 'nothing_to_refund';
    END IF;
    UPDATE public.commander_freeroll_qualifications
    SET points_earned = COALESCE(points_earned, 0) + qual_row.points_redeemed,
        points_refunded = true,
        updated_at = clock_timestamp()
    WHERE id = p_qualification_id;
    RETURN 'ok';
  ELSE
    RETURN 'invalid_mode';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.commander_freeroll_redeem_points(integer,uuid,uuid,integer,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_redeem_points(integer,uuid,uuid,integer,text) TO service_role;

COMMIT;
