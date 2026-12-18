-- Promotion payout cash rows carry the winner's venue member (2026-12-18).
-- Runs after comps-and-promotions-proof.sql against the same schema, with
-- supabase/migrations/20261218024235_commander_cash_rows_carry_member.sql applied.
DO $$
DECLARE
  v_venue integer := 42;
  v_staff uuid := '33333333-3333-4333-8333-333333333333';
  v_promo uuid := 'eeeeeeee-0000-4000-8000-000000000001';
  v_member uuid := 'eeeeeeee-0000-4000-8000-000000000011';
  v_linked uuid := 'eeeeeeee-0000-4000-8000-000000000012';
  v_account uuid := 'eeeeeeee-0000-4000-8000-000000000021';
  v_res jsonb;
  v_notes text;
BEGIN
  INSERT INTO auth.users (id) VALUES (v_account);
  INSERT INTO public.profiles (id) VALUES (v_account);
  INSERT INTO public.commander_members (id, venue_id, user_id) VALUES (v_member, v_venue, NULL), (v_linked, v_venue, v_account);
  INSERT INTO public.commander_promotions (id, venue_id, name, promotion_type, prize_type, status)
  VALUES (v_promo, v_venue, 'Drawing', 'drawing', 'cash', 'active');
  INSERT INTO public.commander_promotion_awards (id, promotion_id, venue_id, player_id, player_name, award_type, prize_value, status)
  VALUES ('eeeeeeee-0000-4000-8000-000000000031', v_promo, v_venue, NULL, 'Mia Member', 'drawing', 100, 'approved'),
         ('eeeeeeee-0000-4000-8000-000000000032', v_promo, v_venue, v_account, 'Lee Linked', 'drawing', 100, 'approved'),
         ('eeeeeeee-0000-4000-8000-000000000033', v_promo, v_venue, NULL, 'Wes Walkup', 'drawing', 100, 'approved'),
         ('eeeeeeee-0000-4000-8000-000000000034', v_promo, v_venue, NULL, 'Oto Othervenue', 'drawing', 100, 'approved'),
         ('eeeeeeee-0000-4000-8000-000000000035', v_promo, v_venue, NULL, repeat('L', 700), 'drawing', 100, 'approved');

  -- 1. The member id given in the payout metadata.
  v_res := public.fn_commander_promo_payout_atomic(v_venue, 'award', 'eeeeeeee-0000-4000-8000-000000000031', 'pay', 100,
    'Mia Member', NULL, NULL, v_promo, v_staff, 'Manager', 'Paid', jsonb_build_object('member_id', v_member),
    'promo-payout:award:tag-1', 'promotion', DATE '2026-12-18', 600, NULL, now());
  SELECT notes INTO v_notes FROM public.commander_cash_transactions WHERE id = (v_res->>'cage_tx_id')::uuid;
  IF v_notes NOT LIKE '[PROMO PAYOUT] %' OR right(v_notes, 46) <> ' [MEMBER:' || v_member || ']' THEN
    RAISE EXCEPTION 'member tag proof 1 failed: %', v_notes;
  END IF;

  -- 2. No member id: the single member on the winner's account.
  v_res := public.fn_commander_promo_payout_atomic(v_venue, 'award', 'eeeeeeee-0000-4000-8000-000000000032', 'pay', 100,
    'Lee Linked', NULL, NULL, v_promo, v_staff, 'Manager', 'Paid', NULL,
    'promo-payout:award:tag-2', 'promotion', DATE '2026-12-18', 600, NULL, now());
  SELECT notes INTO v_notes FROM public.commander_cash_transactions WHERE id = (v_res->>'cage_tx_id')::uuid;
  IF right(v_notes, 46) <> ' [MEMBER:' || v_linked || ']' THEN
    RAISE EXCEPTION 'member tag proof 2 failed: %', v_notes;
  END IF;

  -- 3. Neither: no tag, the note is unchanged.
  v_res := public.fn_commander_promo_payout_atomic(v_venue, 'award', 'eeeeeeee-0000-4000-8000-000000000033', 'pay', 100,
    'Wes Walkup', NULL, NULL, v_promo, v_staff, 'Manager', 'Paid', NULL,
    'promo-payout:award:tag-3', 'promotion', DATE '2026-12-18', 600, NULL, now());
  SELECT notes INTO v_notes FROM public.commander_cash_transactions WHERE id = (v_res->>'cage_tx_id')::uuid;
  IF v_notes LIKE '%[MEMBER:%' OR v_notes NOT LIKE '[PROMO PAYOUT] %' THEN
    RAISE EXCEPTION 'member tag proof 3 failed: %', v_notes;
  END IF;

  -- 4. A member id from another venue (or not a member at all) is never written.
  v_res := public.fn_commander_promo_payout_atomic(v_venue, 'award', 'eeeeeeee-0000-4000-8000-000000000034', 'pay', 100,
    'Oto Othervenue', NULL, NULL, v_promo, v_staff, 'Manager', 'Paid', '{"member_id":"eeeeeeee-0000-4000-8000-0000000000ff"}'::jsonb,
    'promo-payout:award:tag-4', 'promotion', DATE '2026-12-18', 600, NULL, now());
  SELECT notes INTO v_notes FROM public.commander_cash_transactions WHERE id = (v_res->>'cage_tx_id')::uuid;
  IF v_notes LIKE '%[MEMBER:%' THEN
    RAISE EXCEPTION 'member tag proof 4 failed: %', v_notes;
  END IF;

  -- 5. A label past the 500-character note limit still ends with the whole tag.
  v_res := public.fn_commander_promo_payout_atomic(v_venue, 'award', 'eeeeeeee-0000-4000-8000-000000000035', 'pay', 100,
    repeat('L', 700), NULL, NULL, v_promo, v_staff, 'Manager', repeat('N', 700), jsonb_build_object('member_id', v_member),
    'promo-payout:award:tag-5', 'promotion', DATE '2026-12-18', 600, NULL, now());
  SELECT notes INTO v_notes FROM public.commander_cash_transactions WHERE id = (v_res->>'cage_tx_id')::uuid;
  IF length(v_notes) > 500 OR right(v_notes, 46) <> ' [MEMBER:' || v_member || ']' THEN
    RAISE EXCEPTION 'member tag proof 5 failed: length % ending %', length(v_notes), right(v_notes, 60);
  END IF;
END $$;
