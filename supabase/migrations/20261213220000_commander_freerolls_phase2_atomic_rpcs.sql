-- @live-proof: applied and read-back verified on Supabase project kuklfnapbkmacvwxktbh (2026-12-13)
-- Club Commander Free Rolls Phase 2 Security Hardening — Atomic FOR UPDATE RPCs
--
-- 1. Hardens public.commander_freeroll_redeem_points (rejects p_cost <= 0 on redeem, revokes qualification on refund unless manually_added)
-- 2. Adds public.commander_freeroll_award_bonus (atomic FOR UPDATE increment of bonus_chips for dealer_addon & early_bird — eliminates TOCTOU lost updates)
-- 3. Adds public.commander_freeroll_seed_entry (atomic FOR UPDATE freeroll-to-tournament seeding into commander_tournament_entries with registration_method='app' — eliminates duplicate seeding races)

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1. Hardened Atomic Points Redemption & Refund RPC
CREATE OR REPLACE FUNCTION public.commander_freeroll_redeem_points(
  p_venue_id INTEGER,
  p_freeroll_id UUID,
  p_qualification_id UUID,
  p_cost INTEGER,
  p_mode TEXT DEFAULT 'redeem'
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_status TEXT;
  v_row RECORD;
BEGIN
  IF p_mode NOT IN ('redeem', 'refund') THEN
    RETURN 'invalid_mode';
  END IF;

  IF p_mode = 'redeem' AND (p_cost IS NULL OR p_cost <= 0 OR p_cost > 10000000) THEN
    RETURN 'invalid_cost';
  END IF;

  IF p_mode = 'refund' AND (p_cost IS NOT NULL AND (p_cost < 0 OR p_cost > 10000000)) THEN
    RETURN 'invalid_cost';
  END IF;

  SELECT status INTO v_status
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_status IN ('cancelled', 'completed') THEN
    RETURN 'unavailable';
  END IF;

  SELECT id, points_earned, points_redeemed, points_refunded, manually_added
  INTO v_row
  FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id
    AND freeroll_id = p_freeroll_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF p_mode = 'redeem' THEN
    IF COALESCE(v_row.points_redeemed, 0) > 0 AND NOT COALESCE(v_row.points_refunded, FALSE) THEN
      RETURN 'already_redeemed';
    END IF;
    IF COALESCE(v_row.points_earned, 0) < p_cost THEN
      RETURN 'insufficient_points';
    END IF;

    UPDATE public.commander_freeroll_qualifications
    SET points_earned = COALESCE(points_earned, 0) - p_cost,
        points_redeemed = p_cost,
        points_refunded = FALSE,
        is_qualified = TRUE,
        qualified_at = COALESCE(qualified_at, NOW()),
        updated_at = NOW()
    WHERE id = p_qualification_id;

    RETURN 'ok';
  ELSE
    IF COALESCE(v_row.points_redeemed, 0) <= 0 OR COALESCE(v_row.points_refunded, FALSE) THEN
      RETURN 'nothing_to_refund';
    END IF;

    UPDATE public.commander_freeroll_qualifications
    SET points_earned = COALESCE(points_earned, 0) + v_row.points_redeemed,
        points_refunded = TRUE,
        is_qualified = CASE WHEN COALESCE(manually_added, FALSE) THEN TRUE ELSE FALSE END,
        qualified_at = CASE WHEN COALESCE(manually_added, FALSE) THEN qualified_at ELSE NULL END,
        updated_at = NOW()
    WHERE id = p_qualification_id;

    RETURN 'ok';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.commander_freeroll_redeem_points(INTEGER, UUID, UUID, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_redeem_points(INTEGER, UUID, UUID, INTEGER, TEXT) TO service_role;

-- 2. Atomic Bonus Chip Award RPC (Dealer Add-On / Early Bird)
CREATE OR REPLACE FUNCTION public.commander_freeroll_award_bonus(
  p_venue_id INTEGER,
  p_freeroll_id UUID,
  p_qualification_id UUID,
  p_kind TEXT,
  p_chips INTEGER,
  p_amount NUMERIC DEFAULT 0
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_status TEXT;
  v_row RECORD;
BEGIN
  IF p_kind NOT IN ('dealer_addon', 'early_bird') THEN
    RETURN 'invalid_kind';
  END IF;

  IF p_chips IS NULL OR p_chips < 0 OR p_chips > 10000000 THEN
    RETURN 'invalid_amount';
  END IF;

  IF p_amount IS NULL OR p_amount < 0 OR p_amount > 100000 THEN
    RETURN 'invalid_amount';
  END IF;

  SELECT status INTO v_status
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_status IN ('cancelled', 'completed') THEN
    RETURN 'unavailable';
  END IF;

  SELECT id, dealer_addon_paid, early_bird_awarded
  INTO v_row
  FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id
    AND freeroll_id = p_freeroll_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF p_kind = 'dealer_addon' THEN
    IF COALESCE(v_row.dealer_addon_paid, FALSE) THEN
      RETURN 'already_awarded';
    END IF;

    UPDATE public.commander_freeroll_qualifications
    SET dealer_addon_paid = TRUE,
        dealer_addon_amount = ROUND(p_amount::numeric, 2),
        bonus_chips = COALESCE(bonus_chips, 0) + p_chips,
        updated_at = NOW()
    WHERE id = p_qualification_id;

    RETURN 'ok';
  ELSE
    IF COALESCE(v_row.early_bird_awarded, FALSE) THEN
      RETURN 'already_awarded';
    END IF;

    UPDATE public.commander_freeroll_qualifications
    SET early_bird_awarded = TRUE,
        bonus_chips = COALESCE(bonus_chips, 0) + p_chips,
        updated_at = NOW()
    WHERE id = p_qualification_id;

    RETURN 'ok';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.commander_freeroll_award_bonus(INTEGER, UUID, UUID, TEXT, INTEGER, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_award_bonus(INTEGER, UUID, UUID, TEXT, INTEGER, NUMERIC) TO service_role;

-- 3. Atomic Freeroll-to-Tournament Seeding RPC
CREATE OR REPLACE FUNCTION public.commander_freeroll_seed_entry(
  p_venue_id INTEGER,
  p_freeroll_id UUID,
  p_qualification_id UUID,
  p_tournament_id UUID,
  p_default_chips INTEGER DEFAULT 15000
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_fr_status TEXT;
  v_t_venue INTEGER;
  v_qual RECORD;
  v_existing_entry UUID;
  v_starting INTEGER;
  v_bonus INTEGER;
  v_total INTEGER;
  v_entry_id UUID;
BEGIN
  IF p_default_chips IS NULL OR p_default_chips < 0 OR p_default_chips > 10000000 THEN
    RETURN 'invalid_chips';
  END IF;

  SELECT status INTO v_fr_status
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_fr_status IN ('cancelled') THEN
    RETURN 'unavailable';
  END IF;

  SELECT venue_id INTO v_t_venue
  FROM public.commander_tournaments
  WHERE id = p_tournament_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN 'tournament_not_found';
  END IF;

  SELECT id, player_id, player_name, starting_chips, bonus_chips, tier_label,
         dealer_addon_paid, seat_draw_table, seat_draw_seat, seeded_entry_id
  INTO v_qual
  FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id
    AND freeroll_id = p_freeroll_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_qual.seeded_entry_id IS NOT NULL THEN
    RETURN 'already_seeded';
  END IF;

  SELECT id INTO v_existing_entry
  FROM public.commander_tournament_entries
  WHERE tournament_id = p_tournament_id
    AND metadata->>'qualification_id' = p_qualification_id::text
  LIMIT 1;

  IF v_existing_entry IS NOT NULL THEN
    UPDATE public.commander_freeroll_qualifications
    SET seeded_entry_id = v_existing_entry,
        updated_at = NOW()
    WHERE id = p_qualification_id;
    RETURN 'already_seeded';
  END IF;

  v_starting := GREATEST(0, COALESCE(NULLIF(v_qual.starting_chips, 0), p_default_chips));
  v_bonus := GREATEST(0, COALESCE(v_qual.bonus_chips, 0));
  v_total := v_starting + v_bonus;

  INSERT INTO public.commander_tournament_entries (
    tournament_id,
    player_id,
    player_name,
    current_chips,
    status,
    registration_method,
    registered_at,
    addon_taken,
    total_invested,
    table_number,
    seat_number,
    metadata
  ) VALUES (
    p_tournament_id,
    v_qual.player_id,
    COALESCE(NULLIF(BTRIM(v_qual.player_name), ''), 'Freeroll Qualifier'),
    v_total,
    'seated',
    'app',
    NOW(),
    COALESCE(v_qual.dealer_addon_paid, FALSE),
    0,
    v_qual.seat_draw_table,
    v_qual.seat_draw_seat,
    jsonb_build_object(
      'freeroll_id', p_freeroll_id,
      'qualification_id', p_qualification_id,
      'registration_source', 'freeroll_qualifier',
      'tier_label', v_qual.tier_label,
      'starting_chips', v_starting,
      'bonus_chips', v_bonus
    )
  )
  RETURNING id INTO v_entry_id;

  UPDATE public.commander_freeroll_qualifications
  SET seeded_entry_id = v_entry_id,
      updated_at = NOW()
  WHERE id = p_qualification_id;

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.commander_freeroll_seed_entry(INTEGER, UUID, UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_seed_entry(INTEGER, UUID, UUID, UUID, INTEGER) TO service_role;

COMMIT;
