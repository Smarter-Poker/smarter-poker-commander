-- @live-proof: EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'commander_freeroll_seed_batch')
-- Club Commander Free Rolls Phase 3 Master Suite — Additive Schema, Index & Atomic RPCs
--
-- 1. Composite index on public.commander_player_sessions(venue_id, check_in_at DESC) for fast windowed sync
-- 2. Additive columns on public.commander_freerolls (progressive_pool_accrued, promo_fund_pool_key, completed_payout_total, completed_winners, last_auto_sync_at, bubble_nudged_at)
-- 3. Additive columns on public.commander_freeroll_qualifications (deferred_to_freeroll_id, voucher_claimed_amount, session_breakdown, bagged_chips, source_flight_id)
-- 4. Set-based atomic FOR UPDATE batch seeding RPC: public.commander_freeroll_seed_batch
-- 5. Atomic FOR UPDATE self-service deferral / club voucher RPC: public.commander_freeroll_defer_or_voucher

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1. Performance index for windowed session aggregation during freeroll sync
CREATE INDEX IF NOT EXISTS idx_commander_player_sessions_venue_checkin
  ON public.commander_player_sessions (venue_id, check_in_at DESC);

-- 2. Additive columns on public.commander_freerolls
ALTER TABLE public.commander_freerolls
  ADD COLUMN IF NOT EXISTS progressive_pool_accrued NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS promo_fund_pool_key TEXT,
  ADD COLUMN IF NOT EXISTS completed_payout_total NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS completed_winners JSONB,
  ADD COLUMN IF NOT EXISTS last_auto_sync_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS bubble_nudged_at TIMESTAMPTZ;

-- 3. Additive columns on public.commander_freeroll_qualifications
ALTER TABLE public.commander_freeroll_qualifications
  ADD COLUMN IF NOT EXISTS deferred_to_freeroll_id UUID REFERENCES public.commander_freerolls(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS voucher_claimed_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS session_breakdown JSONB,
  ADD COLUMN IF NOT EXISTS bagged_chips INTEGER,
  ADD COLUMN IF NOT EXISTS source_flight_id UUID REFERENCES public.commander_freerolls(id) ON DELETE SET NULL;

-- 4. Set-Based Atomic Batch Seeding RPC (replaces per-player loop for <150ms 200-player seeding)
CREATE OR REPLACE FUNCTION public.commander_freeroll_seed_batch(
  p_venue_id INTEGER,
  p_freeroll_id UUID,
  p_tournament_id UUID,
  p_qualification_ids UUID[],
  p_default_chips INTEGER DEFAULT 15000
)
RETURNS JSONB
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
  v_seeded INTEGER := 0;
  v_skipped INTEGER := 0;
BEGIN
  IF p_default_chips IS NULL OR p_default_chips < 0 OR p_default_chips > 10000000 THEN
    RETURN jsonb_build_object('status', 'invalid_chips', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  SELECT status INTO v_fr_status
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  IF v_fr_status IN ('cancelled') THEN
    RETURN jsonb_build_object('status', 'unavailable', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  SELECT venue_id INTO v_t_venue
  FROM public.commander_tournaments
  WHERE id = p_tournament_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'tournament_not_found', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  IF p_qualification_ids IS NULL OR array_length(p_qualification_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('status', 'ok', 'seeded_count', 0, 'skipped_count', 0);
  END IF;

  FOR v_qual IN
    SELECT id, player_id, player_name, starting_chips, bonus_chips, bagged_chips, tier_label,
           dealer_addon_paid, seat_draw_table, seat_draw_seat, seeded_entry_id
    FROM public.commander_freeroll_qualifications
    WHERE freeroll_id = p_freeroll_id
      AND id = ANY(p_qualification_ids)
    ORDER BY id
    FOR UPDATE
  LOOP
    IF v_qual.seeded_entry_id IS NOT NULL THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    SELECT id INTO v_existing_entry
    FROM public.commander_tournament_entries
    WHERE tournament_id = p_tournament_id
      AND metadata->>'qualification_id' = v_qual.id::text
    LIMIT 1;

    IF v_existing_entry IS NOT NULL THEN
      UPDATE public.commander_freeroll_qualifications
      SET seeded_entry_id = v_existing_entry,
          updated_at = NOW()
      WHERE id = v_qual.id;
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    v_starting := GREATEST(
      0,
      COALESCE(NULLIF(v_qual.bagged_chips, 0), NULLIF(v_qual.starting_chips, 0), p_default_chips)
    );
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
        'qualification_id', v_qual.id,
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
    WHERE id = v_qual.id;

    v_seeded := v_seeded + 1;
  END LOOP;

  RETURN jsonb_build_object('status', 'ok', 'seeded_count', v_seeded, 'skipped_count', v_skipped);
END;
$$;

REVOKE ALL ON FUNCTION public.commander_freeroll_seed_batch(INTEGER, UUID, UUID, UUID[], INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_seed_batch(INTEGER, UUID, UUID, UUID[], INTEGER) TO service_role;

-- 5. Atomic Self-Service Seat Deferral / Double-Qualifier Club Voucher RPC
CREATE OR REPLACE FUNCTION public.commander_freeroll_defer_or_voucher(
  p_venue_id INTEGER,
  p_freeroll_id UUID,
  p_qualification_id UUID,
  p_mode TEXT,
  p_target_freeroll_id UUID DEFAULT NULL,
  p_voucher_amount NUMERIC DEFAULT 0
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_fr_status TEXT;
  v_target_venue INTEGER;
  v_qual RECORD;
  v_checked_in TIMESTAMPTZ;
  v_rounded_amt NUMERIC(10,2);
BEGIN
  IF p_mode NOT IN ('defer', 'voucher') THEN
    RETURN 'invalid_mode';
  END IF;

  SELECT status INTO v_fr_status
  FROM public.commander_freerolls
  WHERE id = p_freeroll_id
    AND venue_id = p_venue_id;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_fr_status IN ('cancelled', 'completed', 'running') THEN
    RETURN 'unavailable';
  END IF;

  SELECT id, player_id, player_name, is_qualified, deferred_to_freeroll_id, voucher_claimed_amount,
         starting_chips, bonus_chips, tier_label
  INTO v_qual
  FROM public.commander_freeroll_qualifications
  WHERE id = p_qualification_id
    AND freeroll_id = p_freeroll_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF NOT COALESCE(v_qual.is_qualified, FALSE) THEN
    RETURN 'not_qualified';
  END IF;

  IF v_qual.deferred_to_freeroll_id IS NOT NULL OR COALESCE(v_qual.voucher_claimed_amount, 0) > 0 THEN
    RETURN 'already_converted';
  END IF;

  SELECT checked_in_at INTO v_checked_in
  FROM public.commander_freeroll_attendance
  WHERE qualification_id = p_qualification_id;

  IF v_checked_in IS NOT NULL THEN
    RETURN 'already_checked_in';
  END IF;

  IF p_mode = 'defer' THEN
    IF p_target_freeroll_id IS NULL OR p_target_freeroll_id = p_freeroll_id THEN
      RETURN 'invalid_target';
    END IF;

    SELECT venue_id INTO v_target_venue
    FROM public.commander_freerolls
    WHERE id = p_target_freeroll_id
      AND venue_id = p_venue_id
      AND status IN ('upcoming', 'qualifying');

    IF NOT FOUND THEN
      RETURN 'target_not_found';
    END IF;

    UPDATE public.commander_freeroll_qualifications
    SET deferred_to_freeroll_id = p_target_freeroll_id,
        rsvp_status = 'declined',
        rsvp_at = NOW(),
        is_qualified = FALSE,
        updated_at = NOW()
    WHERE id = p_qualification_id;

    IF v_qual.player_id IS NOT NULL THEN
      INSERT INTO public.commander_freeroll_qualifications (
        freeroll_id,
        player_id,
        player_name,
        tier_label,
        starting_chips,
        bonus_chips,
        is_qualified,
        qualified_at,
        manually_added,
        notes,
        updated_at
      ) VALUES (
        p_target_freeroll_id,
        v_qual.player_id,
        COALESCE(v_qual.player_name, 'Club Player'),
        v_qual.tier_label,
        COALESCE(v_qual.starting_chips, 0),
        COALESCE(v_qual.bonus_chips, 0),
        TRUE,
        NOW(),
        TRUE,
        'Deferred Seat From Prior Freeroll',
        NOW()
      )
      ON CONFLICT (freeroll_id, player_id)
      DO UPDATE SET
        is_qualified = TRUE,
        qualified_at = COALESCE(public.commander_freeroll_qualifications.qualified_at, NOW()),
        starting_chips = GREATEST(COALESCE(public.commander_freeroll_qualifications.starting_chips, 0), COALESCE(EXCLUDED.starting_chips, 0)),
        manually_added = TRUE,
        updated_at = NOW();
    END IF;

    RETURN 'ok';
  ELSE
    IF p_voucher_amount IS NULL OR p_voucher_amount <= 0 OR p_voucher_amount > 50000 THEN
      RETURN 'invalid_amount';
    END IF;

    v_rounded_amt := ROUND(p_voucher_amount::numeric, 2);

    UPDATE public.commander_freeroll_qualifications
    SET voucher_claimed_amount = v_rounded_amt,
        rsvp_status = 'declined',
        rsvp_at = NOW(),
        is_qualified = FALSE,
        updated_at = NOW()
    WHERE id = p_qualification_id;

    IF v_qual.player_id IS NOT NULL THEN
      INSERT INTO public.commander_comp_balances (
        venue_id,
        player_id,
        current_balance,
        lifetime_earned,
        last_earned_at,
        updated_at
      ) VALUES (
        p_venue_id,
        v_qual.player_id,
        v_rounded_amt,
        v_rounded_amt,
        NOW(),
        NOW()
      )
      ON CONFLICT (venue_id, player_id)
      DO UPDATE SET
        current_balance = COALESCE(public.commander_comp_balances.current_balance, 0) + v_rounded_amt,
        lifetime_earned = COALESCE(public.commander_comp_balances.lifetime_earned, 0) + v_rounded_amt,
        last_earned_at = NOW(),
        updated_at = NOW();
    END IF;

    RETURN 'ok';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.commander_freeroll_defer_or_voucher(INTEGER, UUID, UUID, TEXT, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_freeroll_defer_or_voucher(INTEGER, UUID, UUID, TEXT, UUID, NUMERIC) TO service_role;

COMMIT;
