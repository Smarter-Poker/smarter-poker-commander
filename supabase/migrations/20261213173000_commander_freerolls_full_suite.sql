-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_freerolls' AND column_name = 'settings')
-- Club Commander Free Rolls Full Suite (2026-12-13)
-- Purely additive schema upgrade per explicit owner direction (2026-12-13):
--   1. Adds template tracking, explicit qualification window dates, and full
--      structured freeroll settings (points formulas, tiered starting stacks,
--      bonus chips, blind structure, payout curves, late-reg/alternate/no-show
--      rules, funding source, prize type, and linked tournament ID) on
--      public.commander_freerolls.
--   2. Expands qualification_type and qualification_period CHECK constraints
--      to support all live poker room freeroll qualification modes including
--      tournament/club points systems, hybrid hours+points, high-hand/splash
--      qualifiers, VIP tier invitationals, and new-player welcome freerolls.
--   3. Adds tier_label, starting_chips, bonus_chips, is_alternate, and
--      seat_priority columns on public.commander_freeroll_qualifications.
--   4. Updates public.commander_freeroll_mark_attendance so points-qualified
--      freerolls support full staff registration and check-in workflow.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.commander_freerolls
  ADD COLUMN IF NOT EXISTS template_id text,
  ADD COLUMN IF NOT EXISTS qualification_start timestamptz,
  ADD COLUMN IF NOT EXISTS qualification_end timestamptz,
  ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.commander_freerolls
  DROP CONSTRAINT IF EXISTS commander_freerolls_qualification_type_check;

ALTER TABLE public.commander_freerolls
  ADD CONSTRAINT commander_freerolls_qualification_type_check
  CHECK (qualification_type = ANY (ARRAY[
    'cash_hours'::text,
    'tournament_points'::text,
    'hybrid'::text,
    'high_hand'::text,
    'vip_tier'::text,
    'new_player'::text,
    'custom'::text,
    'open'::text
  ]));

ALTER TABLE public.commander_freerolls
  DROP CONSTRAINT IF EXISTS commander_freerolls_qualification_period_check;

ALTER TABLE public.commander_freerolls
  ADD CONSTRAINT commander_freerolls_qualification_period_check
  CHECK (qualification_period = ANY (ARRAY[
    'daily'::text,
    'weekly'::text,
    'biweekly'::text,
    'monthly'::text,
    'quarterly'::text,
    'season'::text,
    'custom'::text
  ]));

ALTER TABLE public.commander_freeroll_qualifications
  ADD COLUMN IF NOT EXISTS tier_label text,
  ADD COLUMN IF NOT EXISTS starting_chips integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bonus_chips integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_alternate boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS seat_priority integer;

CREATE OR REPLACE FUNCTION public.commander_freeroll_mark_attendance(
  p_venue_id integer, p_freeroll_id uuid, p_qualification_id uuid, p_action text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  event_row public.commander_freerolls%ROWTYPE;
  qualified boolean;
BEGIN
  SELECT * INTO event_row FROM public.commander_freerolls
  WHERE id = p_freeroll_id AND venue_id = p_venue_id FOR SHARE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  SELECT is_qualified INTO qualified FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id AND freeroll_id = p_freeroll_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF event_row.status IN ('cancelled', 'completed') OR qualified IS NOT TRUE THEN
    RETURN 'unavailable';
  END IF;
  IF p_action = 'register' THEN
    INSERT INTO public.commander_freeroll_attendance (qualification_id) VALUES (p_qualification_id)
    ON CONFLICT (qualification_id) DO NOTHING;
  ELSIF p_action = 'check_in' THEN
    UPDATE public.commander_freeroll_attendance
    SET checked_in_at = COALESCE(checked_in_at, clock_timestamp()) WHERE qualification_id = p_qualification_id;
    IF NOT FOUND THEN RETURN 'registration_required'; END IF;
  ELSE
    RETURN 'invalid_action';
  END IF;
  RETURN 'ok';
END
$$;
REVOKE ALL ON FUNCTION public.commander_freeroll_mark_attendance(integer,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_mark_attendance(integer,uuid,uuid,text) TO service_role;

COMMIT;
