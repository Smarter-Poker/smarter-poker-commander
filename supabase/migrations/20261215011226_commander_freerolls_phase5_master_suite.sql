-- @live-proof: to_regprocedure('public.commander_freeroll_record_sponsor_metric(uuid,text)') IS NOT NULL AND has_function_privilege('service_role','public.commander_freeroll_record_sponsor_metric(uuid,text)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_freeroll_record_sponsor_metric(uuid,text)','EXECUTE')
-- Club Commander Free Rolls Phase 5 Master Suite — Additive Schema & Sponsor Metrics RPC
--
-- 1. Additive columns on `public.commander_freerolls`:
--    - `feeder_target_freeroll_id` (step-up / feeder ladder target freeroll)
--    - `sponsor_impressions` & `sponsor_clicks` (aggregate privacy-safe sponsor ROI counters)
--    - `alternate_call_state` (active 5-minute Alternate Call-Up countdown state)
--    - `winner_recap_payload` (automated post-event winner spotlight & club page recap)
-- 2. Additive columns on `public.commander_freeroll_qualifications`:
--    - `referred_by_player_id` & `referral_bonus_chips` (Bring-a-Friend referral attribution)
--    - `streak_weeks` & `ironman_bonus_chips` (consecutive-week Ironman streak rewards)
--    - `advanced_to_freeroll_id` (feeder ladder advancement record)
-- 3. Atomic `SECURITY INVOKER` RPC: `public.commander_freeroll_record_sponsor_metric(uuid, text)`

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1. Additive columns on public.commander_freerolls
ALTER TABLE public.commander_freerolls
  ADD COLUMN IF NOT EXISTS feeder_target_freeroll_id UUID REFERENCES public.commander_freerolls(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sponsor_impressions INTEGER NOT NULL DEFAULT 0 CHECK (sponsor_impressions >= 0),
  ADD COLUMN IF NOT EXISTS sponsor_clicks INTEGER NOT NULL DEFAULT 0 CHECK (sponsor_clicks >= 0),
  ADD COLUMN IF NOT EXISTS alternate_call_state JSONB,
  ADD COLUMN IF NOT EXISTS winner_recap_payload JSONB;

-- 2. Additive columns on public.commander_freeroll_qualifications
ALTER TABLE public.commander_freeroll_qualifications
  ADD COLUMN IF NOT EXISTS referred_by_player_id UUID,
  ADD COLUMN IF NOT EXISTS referral_bonus_chips INTEGER NOT NULL DEFAULT 0 CHECK (referral_bonus_chips >= 0),
  ADD COLUMN IF NOT EXISTS streak_weeks INTEGER NOT NULL DEFAULT 0 CHECK (streak_weeks >= 0),
  ADD COLUMN IF NOT EXISTS ironman_bonus_chips INTEGER NOT NULL DEFAULT 0 CHECK (ironman_bonus_chips >= 0),
  ADD COLUMN IF NOT EXISTS advanced_to_freeroll_id UUID REFERENCES public.commander_freerolls(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_commander_freeroll_qualifications_referred_by
  ON public.commander_freeroll_qualifications (freeroll_id, referred_by_player_id)
  WHERE referred_by_player_id IS NOT NULL;

-- 3. Atomic Privacy-Safe Sponsor Impression / Click Counter RPC
CREATE OR REPLACE FUNCTION public.commander_freeroll_record_sponsor_metric(
  p_freeroll_id UUID,
  p_metric TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_impressions INTEGER;
  v_clicks INTEGER;
BEGIN
  IF p_freeroll_id IS NULL OR p_metric NOT IN ('impression', 'click') THEN
    RETURN jsonb_build_object('status', 'invalid_metric');
  END IF;

  IF p_metric = 'impression' THEN
    UPDATE public.commander_freerolls
    SET sponsor_impressions = COALESCE(sponsor_impressions, 0) + 1
    WHERE id = p_freeroll_id
      AND COALESCE(is_public, FALSE) = TRUE
      AND COALESCE(status, 'upcoming') <> 'cancelled'
    RETURNING sponsor_impressions, sponsor_clicks
    INTO v_impressions, v_clicks;
  ELSE
    UPDATE public.commander_freerolls
    SET sponsor_clicks = COALESCE(sponsor_clicks, 0) + 1
    WHERE id = p_freeroll_id
      AND COALESCE(is_public, FALSE) = TRUE
      AND COALESCE(status, 'upcoming') <> 'cancelled'
    RETURNING sponsor_impressions, sponsor_clicks
    INTO v_impressions, v_clicks;
  END IF;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  RETURN jsonb_build_object(
    'status', 'ok',
    'sponsor_impressions', v_impressions,
    'sponsor_clicks', v_clicks
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commander_freeroll_record_sponsor_metric(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_record_sponsor_metric(UUID, TEXT) TO service_role;

COMMIT;
