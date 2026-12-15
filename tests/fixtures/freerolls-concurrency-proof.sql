-- Free Rolls Phase 2/3/4 Real PostgreSQL Concurrency, Window-Math & Invariant Proof
-- Proves:
--   a) commander_freeroll_seed_batch idempotency (seeds once, 2nd call skips all, 0 duplicate entries)
--   b) commander_freeroll_award_bonus atomic additive bonus chips (dealer_addon +5000 + early_bird +2000 = 7000; re-calls return 'already_awarded')
--   c) commander_freeroll_redeem_points cost validation, deduction/qualification, double-redeem block, and refund/revocation
--   d) commander_freeroll_defer_or_voucher atomic comp voucher credit & seat deferral + double-conversion rejection
--   e) commander_freeroll_aggregate_sessions accurately clamps a session crossing qualification_start AND credits an open (check_out_at IS NULL) session up to p_as_of
--   f) Role privilege boundaries: anon & authenticated cannot execute any Phase 2/3/4 RPCs or read service-role-bounded tables

INSERT INTO public.poker_venues (id, name) VALUES (101, 'Concurrency Proof Poker Room');

INSERT INTO public.commander_freerolls (id, venue_id, name, status, qualification_type, prize_pool)
VALUES
  ('10000000-0000-4000-8000-000000000001', 101, 'Monthly Loyalty Free Roll', 'qualifying', 'cash_hours', 5000),
  ('10000000-0000-4000-8000-000000000002', 101, 'Next Month Loyalty Free Roll', 'upcoming', 'cash_hours', 5000);

INSERT INTO public.commander_tournaments (id, venue_id, name, status, max_entries, settings)
VALUES
  ('20000000-0000-4000-8000-000000000001', 101, 'Monthly Loyalty Free Roll Final', 'scheduled', 90, '{}'::jsonb),
  ('20000000-0000-4000-8000-000000000002', 101, 'Parallel Podium Autoseat Final', 'registration', 18, '{"assigned_tables":[1,2,3]}'::jsonb);

INSERT INTO public.commander_freeroll_qualifications (
  id, freeroll_id, player_id, player_name, hours_logged, points_earned,
  tier_label, starting_chips, bonus_chips, is_qualified, manually_added,
  seat_draw_table, seat_draw_seat
) VALUES
  -- Seed batch qualifiers (q1, q2)
  ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
   '40000000-0000-4000-8000-000000000001', 'Alex Mercer', 35, 0, 'Gold', 20000, 0, true, false, 1, 1),
  ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001',
   '40000000-0000-4000-8000-000000000002', 'Jordan Kim', 24, 0, 'Silver', 15000, 0, true, false, 1, 2),
  -- Points redemption qualifier (q3)
  ('30000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001',
   '40000000-0000-4000-8000-000000000003', 'Casey Rivera', 5, 800, NULL, 15000, 0, false, false, NULL, NULL),
  -- Voucher conversion qualifier (q4)
  ('30000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000001',
   '40000000-0000-4000-8000-000000000004', 'Morgan Patel', 22, 0, 'Silver', 15000, 1000, true, false, NULL, NULL),
  -- Seat deferral qualifier (q5)
  ('30000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000001',
   '40000000-0000-4000-8000-000000000005', 'Taylor Brooks', 30, 0, 'Gold', 25000, 2000, true, false, NULL, NULL);

-- Seed 12 unseated qualifiers for the multi-process parallel podium autoseat stress proof
INSERT INTO public.commander_freeroll_qualifications (
  id, freeroll_id, player_id, player_name, hours_logged, points_earned,
  tier_label, starting_chips, bonus_chips, is_qualified, manually_added
)
SELECT
  ('31000000-0000-4000-8000-0000000000' || LPAD(gs::text, 2, '0'))::uuid,
  '10000000-0000-4000-8000-000000000001',
  ('41000000-0000-4000-8000-0000000000' || LPAD(gs::text, 2, '0'))::uuid,
  'Parallel Qualifier ' || gs,
  20 + gs,
  0,
  'Gold',
  20000,
  1000,
  true,
  false
FROM generate_series(1, 12) AS gs;

-- Seed cash sessions for commander_freeroll_aggregate_sessions window-clamping & open-session proof
INSERT INTO public.commander_player_sessions (
  id, venue_id, player_id, player_name, check_in_at, check_out_at, total_time_minutes, status, metadata
) VALUES
  -- Pre-window session (must be completely excluded)
  ('50000000-0000-4000-8000-000000000001', 101, '40000000-0000-4000-8000-000000000001', 'Alex Mercer',
   '2026-12-09T10:00:00Z', '2026-12-09T14:00:00Z', 240, 'completed', '{"table_number":2,"stakes":"1/3"}'::jsonb),
  -- Boundary-crossing session: starts 2h before qualification_start (12:00Z) and ends 2.5h (150m) after
  ('50000000-0000-4000-8000-000000000002', 101, '40000000-0000-4000-8000-000000000001', 'Alex Mercer',
   '2026-12-10T10:00:00Z', '2026-12-10T14:30:00Z', NULL, 'completed',
   '{"total_paused_minutes":18,"table_number":4,"stakes":"2/5"}'::jsonb),
  -- Currently open seated session (check_out_at IS NULL): checked in 105m before p_as_of (15:30Z)
  ('50000000-0000-4000-8000-000000000003', 101, '40000000-0000-4000-8000-000000000002', 'Jordan Kim',
   '2026-12-14T13:45:00Z', NULL, NULL, 'active',
   '{"total_paused_minutes":0,"table_number":7,"stakes":"1/3"}'::jsonb),
  -- Cancelled open session (must be excluded)
  ('50000000-0000-4000-8000-000000000004', 101, '40000000-0000-4000-8000-000000000002', 'Jordan Kim',
   '2026-12-14T13:00:00Z', NULL, NULL, 'cancelled', '{}'::jsonb);

-- Run functional proofs as service_role (the only role permitted to execute these RPCs)
SET ROLE service_role;

DO $$
DECLARE
  v_fr1 CONSTANT uuid := '10000000-0000-4000-8000-000000000001';
  v_fr2 CONSTANT uuid := '10000000-0000-4000-8000-000000000002';
  v_t1  CONSTANT uuid := '20000000-0000-4000-8000-000000000001';
  v_q1  CONSTANT uuid := '30000000-0000-4000-8000-000000000001';
  v_q2  CONSTANT uuid := '30000000-0000-4000-8000-000000000002';
  v_q3  CONSTANT uuid := '30000000-0000-4000-8000-000000000003';
  v_q4  CONSTANT uuid := '30000000-0000-4000-8000-000000000004';
  v_q5  CONSTANT uuid := '30000000-0000-4000-8000-000000000005';
  v_p4  CONSTANT uuid := '40000000-0000-4000-8000-000000000004';
  v_p5  CONSTANT uuid := '40000000-0000-4000-8000-000000000005';
  v_s_cross CONSTANT uuid := '50000000-0000-4000-8000-000000000002';
  v_s_open  CONSTANT uuid := '50000000-0000-4000-8000-000000000003';
  v_res_json jsonb;
  v_res_text text;
  v_cnt integer;
  v_bonus integer;
  v_pts integer;
  v_qual boolean;
  v_bal numeric;
  v_target_chips integer;
  v_agg_row record;
BEGIN
  -- (b) Atomic bonus chip awards on q1 BEFORE batch seed so seeded chips include bonus
  v_res_text := public.commander_freeroll_award_bonus(101, v_fr1, v_q1, 'dealer_addon', 5000, 20);
  IF v_res_text <> 'ok' THEN
    RAISE EXCEPTION 'Expected ok for dealer_addon, got %', v_res_text;
  END IF;

  v_res_text := public.commander_freeroll_award_bonus(101, v_fr1, v_q1, 'early_bird', 2000, 0);
  IF v_res_text <> 'ok' THEN
    RAISE EXCEPTION 'Expected ok for early_bird, got %', v_res_text;
  END IF;

  SELECT bonus_chips INTO v_bonus FROM public.commander_freeroll_qualifications WHERE id = v_q1;
  IF v_bonus <> 7000 THEN
    RAISE EXCEPTION 'Expected combined bonus_chips = 7000, got %', v_bonus;
  END IF;

  -- Duplicate bonus calls must return 'already_awarded' and never double-add
  v_res_text := public.commander_freeroll_award_bonus(101, v_fr1, v_q1, 'dealer_addon', 5000, 20);
  IF v_res_text <> 'already_awarded' THEN
    RAISE EXCEPTION 'Expected already_awarded on duplicate dealer_addon, got %', v_res_text;
  END IF;

  v_res_text := public.commander_freeroll_award_bonus(101, v_fr1, v_q1, 'early_bird', 2000, 0);
  IF v_res_text <> 'already_awarded' THEN
    RAISE EXCEPTION 'Expected already_awarded on duplicate early_bird, got %', v_res_text;
  END IF;

  SELECT bonus_chips INTO v_bonus FROM public.commander_freeroll_qualifications WHERE id = v_q1;
  IF v_bonus <> 7000 THEN
    RAISE EXCEPTION 'Bonus chips mutated after duplicate calls: got %', v_bonus;
  END IF;

  -- (a) Set-based atomic batch seeding idempotency
  v_res_json := public.commander_freeroll_seed_batch(101, v_fr1, v_t1, ARRAY[v_q1, v_q2], 15000);
  IF v_res_json->>'status' <> 'ok'
     OR (v_res_json->>'seeded_count')::int <> 2
     OR (v_res_json->>'skipped_count')::int <> 0 THEN
    RAISE EXCEPTION 'Unexpected first seed_batch result: %', v_res_json;
  END IF;

  SELECT count(*) INTO v_cnt FROM public.commander_tournament_entries WHERE tournament_id = v_t1;
  IF v_cnt <> 2 THEN
    RAISE EXCEPTION 'Expected 2 tournament entries after first seed_batch, got %', v_cnt;
  END IF;

  -- Verify q1 seeded stack = 20000 starting + 7000 bonus = 27000
  SELECT current_chips INTO v_target_chips
  FROM public.commander_tournament_entries
  WHERE tournament_id = v_t1 AND metadata->>'qualification_id' = v_q1::text;
  IF v_target_chips <> 27000 THEN
    RAISE EXCEPTION 'Expected q1 seeded chips 27000, got %', v_target_chips;
  END IF;

  -- Second call must skip all rows and insert 0 duplicate entries
  v_res_json := public.commander_freeroll_seed_batch(101, v_fr1, v_t1, ARRAY[v_q1, v_q2], 15000);
  IF v_res_json->>'status' <> 'ok'
     OR (v_res_json->>'seeded_count')::int <> 0
     OR (v_res_json->>'skipped_count')::int <> 2 THEN
    RAISE EXCEPTION 'Unexpected second seed_batch result: %', v_res_json;
  END IF;

  SELECT count(*) INTO v_cnt FROM public.commander_tournament_entries WHERE tournament_id = v_t1;
  IF v_cnt <> 2 THEN
    RAISE EXCEPTION 'Duplicate entries inserted on repeat seed_batch: got %', v_cnt;
  END IF;

  -- (c) Points redemption & refund invariants on q3
  v_res_text := public.commander_freeroll_redeem_points(101, v_fr1, v_q3, 0, 'redeem');
  IF v_res_text <> 'invalid_cost' THEN
    RAISE EXCEPTION 'Expected invalid_cost for p_cost=0, got %', v_res_text;
  END IF;

  v_res_text := public.commander_freeroll_redeem_points(101, v_fr1, v_q3, 500, 'redeem');
  IF v_res_text <> 'ok' THEN
    RAISE EXCEPTION 'Expected ok for points redeem, got %', v_res_text;
  END IF;

  SELECT points_earned, is_qualified INTO v_pts, v_qual
  FROM public.commander_freeroll_qualifications WHERE id = v_q3;
  IF v_pts <> 300 OR v_qual IS NOT TRUE THEN
    RAISE EXCEPTION 'After redeem expected points=300 and is_qualified=true, got %, %', v_pts, v_qual;
  END IF;

  v_res_text := public.commander_freeroll_redeem_points(101, v_fr1, v_q3, 500, 'redeem');
  IF v_res_text <> 'already_redeemed' THEN
    RAISE EXCEPTION 'Expected already_redeemed on double redeem, got %', v_res_text;
  END IF;

  v_res_text := public.commander_freeroll_redeem_points(101, v_fr1, v_q3, 0, 'refund');
  IF v_res_text <> 'ok' THEN
    RAISE EXCEPTION 'Expected ok for points refund, got %', v_res_text;
  END IF;

  SELECT points_earned, is_qualified INTO v_pts, v_qual
  FROM public.commander_freeroll_qualifications WHERE id = v_q3;
  IF v_pts <> 800 OR v_qual IS NOT FALSE THEN
    RAISE EXCEPTION 'After refund expected points=800 and is_qualified=false, got %, %', v_pts, v_qual;
  END IF;

  -- (d1) Voucher conversion on q4 -> credits commander_comp_balances and blocks repeat conversion
  v_res_text := public.commander_freeroll_defer_or_voucher(101, v_fr1, v_q4, 'voucher', NULL, 150);
  IF v_res_text <> 'ok' THEN
    RAISE EXCEPTION 'Expected ok for voucher conversion, got %', v_res_text;
  END IF;

  SELECT current_balance INTO v_bal
  FROM public.commander_comp_balances
  WHERE venue_id = 101 AND player_id = v_p4;
  IF v_bal <> 150 THEN
    RAISE EXCEPTION 'Expected comp balance 150 after voucher, got %', v_bal;
  END IF;

  -- Immediate repeat call is rejected because seat is no longer qualified
  v_res_text := public.commander_freeroll_defer_or_voucher(101, v_fr1, v_q4, 'voucher', NULL, 150);
  IF v_res_text <> 'not_qualified' THEN
    RAISE EXCEPTION 'Expected not_qualified on immediate repeat voucher, got %', v_res_text;
  END IF;

  -- Even if a sync re-flags is_qualified=true, already_converted blocks double-credit
  UPDATE public.commander_freeroll_qualifications SET is_qualified = true WHERE id = v_q4;
  v_res_text := public.commander_freeroll_defer_or_voucher(101, v_fr1, v_q4, 'voucher', NULL, 150);
  IF v_res_text <> 'already_converted' THEN
    RAISE EXCEPTION 'Expected already_converted when re-converting voucher row, got %', v_res_text;
  END IF;

  SELECT current_balance INTO v_bal
  FROM public.commander_comp_balances
  WHERE venue_id = 101 AND player_id = v_p4;
  IF v_bal <> 150 THEN
    RAISE EXCEPTION 'Comp balance mutated after blocked repeat voucher: got %', v_bal;
  END IF;

  -- (d2) Seat deferral on q5 -> creates qualified seat in v_fr2 and blocks repeat deferral
  v_res_text := public.commander_freeroll_defer_or_voucher(101, v_fr1, v_q5, 'defer', v_fr2, 0);
  IF v_res_text <> 'ok' THEN
    RAISE EXCEPTION 'Expected ok for seat deferral, got %', v_res_text;
  END IF;

  SELECT is_qualified, starting_chips INTO v_qual, v_target_chips
  FROM public.commander_freeroll_qualifications
  WHERE freeroll_id = v_fr2 AND player_id = v_p5;
  IF v_qual IS NOT TRUE OR v_target_chips <> 25000 THEN
    RAISE EXCEPTION 'Expected deferred seat in target freeroll with 25000 chips, got %, %', v_qual, v_target_chips;
  END IF;

  UPDATE public.commander_freeroll_qualifications SET is_qualified = true WHERE id = v_q5;
  v_res_text := public.commander_freeroll_defer_or_voucher(101, v_fr1, v_q5, 'defer', v_fr2, 0);
  IF v_res_text <> 'already_converted' THEN
    RAISE EXCEPTION 'Expected already_converted on repeat deferral, got %', v_res_text;
  END IF;

  -- (e) Phase 4: commander_freeroll_aggregate_sessions window clamping & open-session accrual up to p_as_of
  SELECT COUNT(*) INTO v_cnt
  FROM public.commander_freeroll_aggregate_sessions(
    ARRAY[101],
    '2026-12-10T12:00:00Z'::timestamptz,
    '2026-12-15T12:00:00Z'::timestamptz,
    '2026-12-14T15:30:00Z'::timestamptz
  );
  IF v_cnt <> 2 THEN
    RAISE EXCEPTION 'Expected exactly 2 aggregated sessions (pre-window & cancelled excluded), got %', v_cnt;
  END IF;

  SELECT * INTO v_agg_row
  FROM public.commander_freeroll_aggregate_sessions(
    ARRAY[101],
    '2026-12-10T12:00:00Z'::timestamptz,
    '2026-12-15T12:00:00Z'::timestamptz,
    '2026-12-14T15:30:00Z'::timestamptz
  )
  WHERE session_id = v_s_cross;

  IF v_agg_row.clamped_minutes <> 150.00
     OR v_agg_row.paused_minutes <> 10.00
     OR v_agg_row.is_open_session IS NOT FALSE
     OR v_agg_row.table_number <> 4
     OR v_agg_row.stakes <> '2/5' THEN
    RAISE EXCEPTION 'Boundary-crossing session clamp mismatch: %', v_agg_row;
  END IF;

  SELECT * INTO v_agg_row
  FROM public.commander_freeroll_aggregate_sessions(
    ARRAY[101],
    '2026-12-10T12:00:00Z'::timestamptz,
    '2026-12-15T12:00:00Z'::timestamptz,
    '2026-12-14T15:30:00Z'::timestamptz
  )
  WHERE session_id = v_s_open;

  IF v_agg_row.clamped_minutes <> 105.00
     OR v_agg_row.is_open_session IS NOT TRUE
     OR v_agg_row.table_number <> 7 THEN
    RAISE EXCEPTION 'Open session accrual up to p_as_of mismatch: %', v_agg_row;
  END IF;
END
$$;

RESET ROLE;

-- (f) Privilege boundaries: anon and authenticated cannot execute any of the 6 RPCs
--     or read service-role-bounded freeroll tables.
DO $$
DECLARE
  v_role text;
  v_fn text;
  v_tbl text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_fn IN ARRAY ARRAY[
      'public.commander_freeroll_seed_batch(integer, uuid, uuid, uuid[], integer)',
      'public.commander_freeroll_award_bonus(integer, uuid, uuid, text, integer, numeric)',
      'public.commander_freeroll_redeem_points(integer, uuid, uuid, integer, text)',
      'public.commander_freeroll_defer_or_voucher(integer, uuid, uuid, text, uuid, numeric)',
      'public.commander_freeroll_aggregate_sessions(integer[], timestamptz, timestamptz, timestamptz)',
      'public.commander_freeroll_podium_autoseat(integer, uuid, uuid, uuid, integer, integer)'
    ] LOOP
      IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN
        RAISE EXCEPTION 'Role % must NOT have EXECUTE on %', v_role, v_fn;
      END IF;
    END LOOP;

    FOREACH v_tbl IN ARRAY ARRAY[
      'public.commander_freeroll_templates',
      'public.commander_freeroll_snapshots',
      'public.commander_freeroll_hour_disputes',
      'public.commander_freeroll_rsvp_nonces',
      'public.commander_freeroll_club_templates'
    ] LOOP
      IF has_table_privilege(v_role, v_tbl, 'SELECT') THEN
        RAISE EXCEPTION 'Role % must NOT have SELECT on %', v_role, v_tbl;
      END IF;
    END LOOP;
  END LOOP;
END
$$;
