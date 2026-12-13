-- End-to-end PostgreSQL 17 proof suite for Club Commander Comps & Promotions.
-- Verifies all 9 RPCs, all live CHECK constraints, Law 10.5 least-privilege
-- grants (42501 for anon/authenticated), idempotency 23505 conflicts, lifetime
-- clamping vs P0001 negative refusals, atomic jackpot backup auto-seed/drain +
-- native atomic transfer + cage + W-2G TIN withholding, atomic high-hand &
-- award pay/void + exact cents + linked-award cascade void, paginated aging
-- past 500 members, heartbeat telemetry merge without CAS updated_at bump,
-- and entry_investment_trigger.
\set ON_ERROR_STOP 1

DO $proof$
DECLARE
  v_venue_id integer := 42;
  v_other_venue_id integer := 99;
  v_pag_venue_id integer := 4205;
  v_player_a uuid := '11111111-1111-4111-8111-111111111111';
  v_player_b uuid := '22222222-2222-4222-8222-222222222222';
  v_player_refused uuid := '21212121-2121-4121-8121-212121212121';
  v_staff_id uuid := '33333333-3333-4333-8333-333333333333';
  v_member_a uuid := '44444444-4444-4444-8444-444444444444';
  v_member_soon uuid := '55555555-5555-4555-8555-555555555555';
  v_member_old uuid := '66666666-6666-4666-8666-666666666666';
  v_member_zero uuid := '77777777-7777-4777-8777-777777777777';
  v_promo_id uuid := '88888888-8888-4888-8888-888888888888';
  v_other_promo_id uuid := '89898989-8989-4898-8989-898989898989';
  v_hh_id uuid := '99999999-9999-4999-8999-999999999999';
  v_hh_linked_id uuid := '98989898-9898-4989-8989-989898989898';
  v_hh_refused_id uuid := '97979797-9797-4979-8979-979797979797';
  v_hh_sym_id uuid := '96969696-9696-4969-8969-969696969696';
  v_award_draft_id uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  v_award_gen_id uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  v_tourney_id uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  v_other_tourney_id uuid := 'cdcdcdcd-cdcd-4cdc-8dcd-cdcdcdcdcdcd';
  v_now timestamptz := '2026-12-13T12:00:00Z'::timestamptz;

  v_txn_id uuid;
  v_red_id uuid;
  v_tx_type text;
  v_bal numeric;
  v_member public.commander_members;
  v_res jsonb;
  v_res2 jsonb;
  v_caught boolean;
  v_entry_invested numeric;
  v_voided_at timestamptz;
  v_tax_count integer;
  v_tax_notes text;
  v_tax_row public.commander_tax_events;
  v_print_job_type text;
  v_print_status text;
  v_award_log_id uuid;
  v_linked_award_id uuid;
  v_hh_status text;
  v_orig_updated_at timestamptz;
  v_after_hb_updated_at timestamptz;
  v_after_cfg_updated_at timestamptz;
  v_fn_sig text;
  v_bad_grants integer;
  v_bad_meta integer;
  v_overlap_count integer;
  v_constraint_count integer;
  v_linked_award_status text;
  v_linked_award_voided_via text;
  v_ledger_count_before integer;
  v_ledger_count_after integer;
BEGIN
  -- Seed base venues, users, profiles, staff, members, promotion, high hand, awards, tournament.
  INSERT INTO public.poker_venues (id, name, city, state)
  VALUES
    (v_venue_id, 'Proof Club', 'Austin', 'TX'),
    (v_other_venue_id, 'Other Club', 'Dallas', 'TX'),
    (v_pag_venue_id, 'Pagination Proof Club', 'Houston', 'TX');

  INSERT INTO auth.users (id, email)
  VALUES
    (v_player_a, 'playera@example.test'),
    (v_player_b, 'playerb@example.test'),
    (v_player_refused, 'refused@example.test');

  INSERT INTO public.profiles (id, email, username)
  VALUES
    (v_player_a, 'playera@example.test', 'playera'),
    (v_player_b, 'playerb@example.test', 'playerb'),
    (v_player_refused, 'refused@example.test', 'refused');

  INSERT INTO public.commander_staff (id, venue_id, display_name, role)
  VALUES (v_staff_id, v_venue_id, 'Proof Manager', 'manager');

  INSERT INTO public.commander_members
    (id, venue_id, user_id, member_number, first_name, last_name, comp_balance,
     comp_lifetime_earned, comp_lifetime_redeemed, time_balance_minutes, last_visit, created_at)
  VALUES
    (v_member_a, v_venue_id, v_player_a, 'M-001', 'Alice', 'Active', 25.00, 0.00, 0.00, 60, v_now - interval '10 days', v_now - interval '200 days'),
    (v_member_soon, v_venue_id, v_player_b, 'M-002', 'Sam', 'Soon', 40.00, 40.00, 0.00, 0, v_now - interval '100 days', v_now - interval '200 days'),
    (v_member_old, v_venue_id, NULL, 'M-003', 'Owen', 'Old', 100.00, 100.00, 0.00, 0, v_now - interval '195 days', v_now - interval '250 days'),
    (v_member_zero, v_venue_id, NULL, 'M-004', 'Zed', 'Zero', 0.00, 0.00, 0.00, 0, v_now - interval '200 days', v_now - interval '250 days');

  -- ==========================================================================
  -- 1. Metadata & Law 10.5 Privilege Boundary (42501 for anon / authenticated)
  -- ==========================================================================
  SELECT count(*) INTO v_bad_meta
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN (
       'issue_manual_comp', 'redeem_comps', 'commander_adjust_member_balances',
       'commander_txn_award_comp', 'fn_commander_comp_totals',
       'fn_commander_comp_liability_aging', 'fn_commander_jackpot_ledger_mutate',
       'fn_commander_promo_payout_atomic', 'fn_commander_display_heartbeat_telemetry',
       'fn_touch_updated_at', 'fn_commander_table_displays_touch_updated_at'
     )
     AND (p.prosecdef IS DISTINCT FROM false
          OR NOT ('search_path=pg_catalog, public' = ANY (COALESCE(p.proconfig, ARRAY[]::text[]))));
  IF v_bad_meta <> 0 THEN
    RAISE EXCEPTION 'Proof 1 failed: % functions missing SECURITY INVOKER or search_path pin', v_bad_meta;
  END IF;

  SELECT count(*) INTO v_bad_grants
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN (
       'issue_manual_comp', 'redeem_comps', 'commander_adjust_member_balances',
       'commander_txn_award_comp', 'fn_commander_comp_totals',
       'fn_commander_comp_liability_aging', 'fn_commander_jackpot_ledger_mutate',
       'fn_commander_promo_payout_atomic', 'fn_commander_display_heartbeat_telemetry',
       'fn_touch_updated_at', 'fn_commander_table_displays_touch_updated_at'
     )
     AND (has_function_privilege('anon', p.oid, 'EXECUTE')
          OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
          OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'));
  IF v_bad_grants <> 0 THEN
    RAISE EXCEPTION 'Proof 1 failed: % functions violated Law 10.5 EXECUTE grants', v_bad_grants;
  END IF;

  SELECT count(*) INTO v_constraint_count
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname = 'commander_jackpot_ledger'
     AND con.conname = 'uq_commander_jackpot_ledger_idempotency_key'
     AND con.contype = 'u';
  IF v_constraint_count <> 1 THEN
    RAISE EXCEPTION 'Proof 1 failed: expected uq_commander_jackpot_ledger_idempotency_key UNIQUE constraint, found %', v_constraint_count;
  END IF;

  -- Direct runtime 42501 refusal checks as anon and authenticated on every RPC.
  FOREACH v_fn_sig IN ARRAY ARRAY[
    'SELECT public.issue_manual_comp(42, ''11111111-1111-4111-8111-111111111111'', 10, ''x'', NULL)',
    'SELECT public.redeem_comps(42, ''11111111-1111-4111-8111-111111111111'', 10, ''food'', ''x'', NULL)',
    'SELECT public.commander_adjust_member_balances(''44444444-4444-4444-8444-444444444444'', 1, 0, 1, 0)',
    'SELECT public.commander_txn_award_comp(''44444444-4444-4444-8444-444444444444'', 42, 1, 1)',
    'SELECT public.fn_commander_comp_totals(42)',
    'SELECT public.fn_commander_comp_liability_aging(42, 90, 14)',
    'SELECT public.fn_commander_jackpot_ledger_mutate(42, ''primary_bbj'', ''drop'', 100)',
    'SELECT public.fn_commander_promo_payout_atomic(42, ''high_hand'', ''99999999-9999-4999-8999-999999999999'', ''pay'')',
    'SELECT public.fn_commander_display_heartbeat_telemetry(42, ''tv-proof-1'')'
  ] LOOP
    SET LOCAL ROLE anon;
    v_caught := false;
    BEGIN
      EXECUTE v_fn_sig;
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLSTATE = '42501' THEN v_caught := true; END IF;
    END;
    RESET ROLE;
    IF NOT v_caught THEN
      RAISE EXCEPTION 'Proof 1 failed: anon was not refused with 42501 for %', v_fn_sig;
    END IF;

    SET LOCAL ROLE authenticated;
    v_caught := false;
    BEGIN
      EXECUTE v_fn_sig;
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLSTATE = '42501' THEN v_caught := true; END IF;
    END;
    RESET ROLE;
    IF NOT v_caught THEN
      RAISE EXCEPTION 'Proof 1 failed: authenticated was not refused with 42501 for %', v_fn_sig;
    END IF;
  END LOOP;

  -- Run all remaining proofs as service_role (matching production PostgREST calls).
  SET LOCAL ROLE service_role;

  -- ==========================================================================
  -- 2. CHECK-valid comp transaction types (issue_manual_comp & redeem_comps)
  -- ==========================================================================
  v_txn_id := public.issue_manual_comp(v_venue_id, v_player_a, 50.00, 'Manual bonus', v_staff_id);
  SELECT transaction_type INTO v_tx_type FROM public.commander_comp_transactions WHERE id = v_txn_id;
  IF v_tx_type IS DISTINCT FROM 'bonus' THEN
    RAISE EXCEPTION 'Proof 2 failed: expected bonus, got %', v_tx_type;
  END IF;

  v_txn_id := public.issue_manual_comp(v_venue_id, v_player_a, -10.00, 'Manual adjust', v_staff_id);
  SELECT transaction_type INTO v_tx_type FROM public.commander_comp_transactions WHERE id = v_txn_id;
  IF v_tx_type IS DISTINCT FROM 'adjust' THEN
    RAISE EXCEPTION 'Proof 2 failed: expected adjust, got %', v_tx_type;
  END IF;

  v_red_id := public.redeem_comps(v_venue_id, v_player_a, 15.00, 'food', 'Lunch comp', v_staff_id);
  SELECT t.transaction_type, b.current_balance
    INTO v_tx_type, v_bal
    FROM public.commander_comp_redemptions r
    JOIN public.commander_comp_transactions t ON t.id = r.transaction_id
    JOIN public.commander_comp_balances b ON b.id = t.balance_id
   WHERE r.id = v_red_id;
  IF v_tx_type IS DISTINCT FROM 'redeem' OR v_bal IS DISTINCT FROM 25.00 THEN
    RAISE EXCEPTION 'Proof 2 failed: expected redeem & balance 25.00, got % / %', v_tx_type, v_bal;
  END IF;

  -- Verify live CHECK rejects retired legacy type 'manual'.
  v_caught := false;
  BEGIN
    INSERT INTO public.commander_comp_transactions (venue_id, player_id, transaction_type, amount)
    VALUES (v_venue_id, v_player_a, 'manual', 5.00);
  EXCEPTION WHEN check_violation THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 2 failed: CHECK constraint must reject transaction_type manual';
  END IF;

  -- ==========================================================================
  -- 3. commander_txn_award_comp replay vs 23505 idempotency conflict
  -- ==========================================================================
  v_res := public.commander_txn_award_comp(
    v_member_a, v_venue_id, 20.00, 20.00, 0, 20.00, 0,
    'award', 'Table Comp', 'Manager', false, v_staff_id, 'food', 'Initial award', 'idem-proof-award-1'
  );
  IF (v_res->>'replayed') IS DISTINCT FROM 'false'
     OR (v_res->'member'->>'comp_balance')::numeric IS DISTINCT FROM 45.00 THEN
    RAISE EXCEPTION 'Proof 3 failed: initial award mismatch %', v_res;
  END IF;
  v_award_log_id := (v_res->'transaction'->>'id')::uuid;

  -- Exact retry replays cleanly with replayed = true and unchanged balance.
  v_res2 := public.commander_txn_award_comp(
    v_member_a, v_venue_id, 20.00, 20.00, 0, 20.00, 0,
    'award', 'Table Comp', 'Manager', false, v_staff_id, 'food', 'Initial award', 'idem-proof-award-1'
  );
  IF (v_res2->>'replayed') IS DISTINCT FROM 'true'
     OR (v_res2->'member'->>'comp_balance')::numeric IS DISTINCT FROM 45.00 THEN
    RAISE EXCEPTION 'Proof 3 failed: exact replay mismatch %', v_res2;
  END IF;

  -- Mismatched amount on same idempotency_key raises 23505.
  v_caught := false;
  BEGIN
    PERFORM public.commander_txn_award_comp(
      v_member_a, v_venue_id, 99.00, 99.00, 0, 99.00, 0,
      'award', 'Tampered', 'Manager', false, v_staff_id, 'food', 'Tampered', 'idem-proof-award-1'
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLSTATE = '23505' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 3 failed: mismatched amount on same idempotency_key must raise 23505';
  END IF;

  -- Mismatched category on same idempotency_key raises 23505.
  v_caught := false;
  BEGIN
    PERFORM public.commander_txn_award_comp(
      v_member_a, v_venue_id, 20.00, 20.00, 0, 20.00, 0,
      'award', 'Tampered', 'Manager', false, v_staff_id, 'cash', 'Tampered', 'idem-proof-award-1'
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLSTATE = '23505' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 3 failed: mismatched category on same idempotency_key must raise 23505';
  END IF;

  -- Mismatched member on same idempotency_key raises 23505.
  v_caught := false;
  BEGIN
    PERFORM public.commander_txn_award_comp(
      v_member_soon, v_venue_id, 20.00, 20.00, 0, 20.00, 0,
      'award', 'Tampered', 'Manager', false, v_staff_id, 'food', 'Tampered', 'idem-proof-award-1'
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLSTATE = '23505' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 3 failed: mismatched member on same idempotency_key must raise 23505';
  END IF;

  -- ==========================================================================
  -- 4. commander_adjust_member_balances: lifetime clamping vs P0001 refusals
  -- ==========================================================================
  -- Clamps comp_lifetime_earned / comp_lifetime_redeemed to 0 on negative deltas.
  v_member := public.commander_adjust_member_balances(v_member_a, -5.00, 0, -999.00, -50.00);
  IF v_member.comp_balance IS DISTINCT FROM 40.00
     OR v_member.comp_lifetime_earned IS DISTINCT FROM 0.00
     OR v_member.comp_lifetime_redeemed IS DISTINCT FROM 0.00 THEN
    RAISE EXCEPTION 'Proof 4 failed: lifetime clamping mismatch %, %, %',
      v_member.comp_balance, v_member.comp_lifetime_earned, v_member.comp_lifetime_redeemed;
  END IF;

  -- Refuses negative spendable comp_balance with P0001.
  v_caught := false;
  BEGIN
    PERFORM public.commander_adjust_member_balances(v_member_a, -500.00, 0, 0, 0);
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 4 failed: negative comp_balance must raise P0001';
  END IF;

  -- Refuses negative time_balance_minutes with P0001.
  v_caught := false;
  BEGIN
    PERFORM public.commander_adjust_member_balances(v_member_a, 0, -120, 0, 0);
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 4 failed: negative time_balance_minutes must raise P0001';
  END IF;

  -- ==========================================================================
  -- 5. fn_commander_comp_totals with VOID-REF exclusion
  -- ==========================================================================
  -- Void the earlier $20 award using VOID-REF:<id>, and add a valid $10 award + $5 redeem.
  INSERT INTO public.commander_member_comp_log
    (venue_id, member_id, amount, type, notes, created_at)
  VALUES
    (v_venue_id, v_member_a, -20.00, 'void', 'VOID-REF:' || v_award_log_id::text || ' | reversed', v_now - interval '2 days'),
    (v_venue_id, v_member_soon, 10.00, 'award', 'Valid award', v_now - interval '80 days'),
    (v_venue_id, v_member_old, -5.00, 'void', 'Ignored void log', v_now - interval '2 days'),
    (v_venue_id, v_member_old, -5.00, 'expired', 'Ignored expired log', v_now - interval '1 day');

  v_res := public.fn_commander_comp_totals(v_venue_id);
  -- Awarded excludes the voided $20 award, leaving only the $10 award; expired = $5.
  IF (v_res->>'all_time_awarded')::numeric IS DISTINCT FROM 10.00
     OR (v_res->>'all_time_expired')::numeric IS DISTINCT FROM 5.00
     OR (v_res->>'tx_count')::bigint IS DISTINCT FROM 1
     OR (v_res->>'active_balance_sum')::numeric IS DISTINCT FROM 180.00 THEN
    RAISE EXCEPTION 'Proof 5 failed: fn_commander_comp_totals mismatch %', v_res;
  END IF;

  -- ==========================================================================
  -- 6. fn_commander_comp_liability_aging 1-query parity
  -- ==========================================================================
  -- v_member_a: $40, last_visit 10d ago (<30d, active)
  -- v_member_soon: $40, last_log 80d ago (30-89d, 10d left <= 14 -> expiring_soon)
  -- v_member_old: $100, last_visit 195d ago (void/expired logs ignored -> 180+, eligible_for_expiry)
  -- v_member_zero: $0 (excluded)
  v_res := public.fn_commander_comp_liability_aging(v_venue_id, 90, 14, v_now, 100);
  IF (v_res->>'source') IS DISTINCT FROM 'rpc'
     OR (v_res->>'truncated') IS DISTINCT FROM 'false'
     OR (v_res->>'active_member_count')::integer IS DISTINCT FROM 3
     OR (v_res->>'total_liability')::numeric IS DISTINCT FROM 180.00
     OR (v_res->>'expiring_soon_count')::integer IS DISTINCT FROM 1
     OR (v_res->>'expiring_soon_amount')::numeric IS DISTINCT FROM 40.00
     OR (v_res->>'eligible_expiry_count')::integer IS DISTINCT FROM 1
     OR (v_res->>'eligible_expiry_amount')::numeric IS DISTINCT FROM 100.00
     OR (v_res->'aging_buckets'->>'under_30')::numeric IS DISTINCT FROM 40.00
     OR (v_res->'aging_buckets'->>'days_30_89')::numeric IS DISTINCT FROM 40.00
     OR (v_res->'aging_buckets'->>'days_90_179')::numeric IS DISTINCT FROM 0
     OR (v_res->'aging_buckets'->>'days_180_plus')::numeric IS DISTINCT FROM 100.00 THEN
    RAISE EXCEPTION 'Proof 6 failed: fn_commander_comp_liability_aging mismatch %', v_res;
  END IF;

  -- ==========================================================================
  -- 7. fn_commander_jackpot_ledger_mutate atomic backup auto-seed + cage + W-2G
  -- ==========================================================================
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'drop', 100000, 'Drop main', 'Manager',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now - interval '2 minutes'
  );
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'backup_bbj', 'drop', 30000, 'Drop backup', 'Manager',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now - interval '1 minute'
  );

  v_res := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'payout', 100000, 'BBJ Hit', 'Manager',
    'backup_bbj', 50000, 'Alice Active', v_staff_id, 'promo-payout:pool-payout:proof-1',
    v_player_a, DATE '2026-12-13', 600, '[Source: pool-payout:proof-1]', v_now
  );
  IF (v_res->>'pool_balance_cents')::bigint IS DISTINCT FROM 50000
     OR (v_res->>'backup_balance_cents')::bigint IS DISTINCT FROM 0
     OR (v_res->>'cage_recorded') IS DISTINCT FROM 'true'
     OR (v_res->>'cage_tx_id') IS NULL
     OR (v_res->>'tax_event_id') IS NULL
     OR (v_res->'backup_auto_seed'->>'backup_transfer_cents')::bigint IS DISTINCT FROM 30000
     OR (v_res->'backup_auto_seed'->>'house_topup_cents')::bigint IS DISTINCT FROM 20000 THEN
    RAISE EXCEPTION 'Proof 7 failed: jackpot payout/auto-seed mismatch %', v_res;
  END IF;

  -- Over-payout refuses with P0001.
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'payout', 999999, 'Overdraft', 'Manager',
      NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '1 minute'
    );
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 7 failed: jackpot over-payout must raise P0001';
  END IF;

  -- Monotonic timestamp guarantee: passing an earlier p_now still advances
  -- created_at strictly past the +2ms auto-seed row so later reads see the new balance.
  v_res2 := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'drop', 10000, 'Out-of-order clock drop', 'Manager',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now - interval '10 seconds'
  );
  IF (v_res2->>'pool_balance_cents')::bigint IS DISTINCT FROM 60000
     OR ((v_res2->'entry'->>'created_at')::timestamptz <= v_now + interval '2 milliseconds') THEN
    RAISE EXCEPTION 'Proof 7 failed: monotonic v_write_now check mismatch %', v_res2;
  END IF;

  -- Cross-venue / mismatched-amount cage idempotency_key conflict raises 23505.
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'payout', 10000, 'Forged amount reuse', 'Manager',
      NULL, 0, 'Alice Active', v_staff_id, 'promo-payout:pool-payout:proof-1',
      NULL, NULL, 600, NULL, v_now + interval '5 seconds'
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLSTATE = '23505' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 7 failed: mismatched-amount cage idempotency_key must raise 23505';
  END IF;

  -- Cross-venue reuse of the same cage idempotency_key raises 23505.
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_other_venue_id, 'primary_bbj', 'drop', 100000, 'Other venue drop', 'Manager',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now
  );
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_other_venue_id, 'primary_bbj', 'payout', 100000, 'Cross-venue key reuse', 'Manager',
      NULL, 0, 'Alice Active', v_staff_id, 'promo-payout:pool-payout:proof-1',
      NULL, NULL, 600, NULL, v_now + interval '6 seconds'
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLSTATE = '23505' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 7 failed: cross-venue cage idempotency_key must raise 23505';
  END IF;

  -- ==========================================================================
  -- 8. fn_commander_promo_payout_atomic (high_hand + award pay/void + W-2G)
  -- ==========================================================================
  INSERT INTO public.commander_promotions (id, venue_id, name, promotion_type, prize_type, status)
  VALUES (v_promo_id, v_venue_id, 'Hourly High Hand', 'high_hand', 'cash', 'active');

  INSERT INTO public.commander_high_hands
    (id, venue_id, promotion_id, player_id, player_name, hand_rank, table_number, prize_amount, verified, verified_at, status, notes)
  VALUES
    (v_hh_id, v_venue_id, v_promo_id, v_player_a, 'Alice Active', '8', 5, 1000.00, true, v_now - interval '5 minutes', 'verified', 'Quad Aces');

  -- Pass p_player_id => NULL to prove W-2G still drafts using existing row's player_id.
  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'high_hand', v_hh_id, 'pay', 1000.00, 'Alice Active', NULL, 5, v_promo_id,
    v_staff_id, 'Manager', 'Quad Aces [PAID $1000]', '{"dual_custody":true}'::jsonb,
    'promo-payout:high-hand:' || v_hh_id::text, 'high_hand', DATE '2026-12-13', 600,
    '{"title":"High Hand Payout: Alice Active ($1,000)","source":"promotions_payout","receipts":[{"amount":1000}]}'::jsonb,
    v_now
  );
  IF (v_res->'record'->>'status') IS DISTINCT FROM 'paid'
     OR (v_res->>'cage_tx_id') IS NULL
     OR (v_res->>'tax_event_id') IS NULL
     OR (v_res->>'print_job_id') IS NULL THEN
    RAISE EXCEPTION 'Proof 8 failed: high_hand pay (p_player_id => NULL) mismatch %', v_res;
  END IF;

  SELECT job_type, status INTO v_print_job_type, v_print_status
    FROM public.commander_print_jobs WHERE id = (v_res->>'print_job_id')::uuid;
  IF v_print_job_type IS DISTINCT FROM 'payout' OR v_print_status IS DISTINCT FROM 'queued' THEN
    RAISE EXCEPTION 'Proof 8 failed: print job CHECK values mismatch % / %', v_print_job_type, v_print_status;
  END IF;

  -- Double-pay refuses with P0001.
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_promo_payout_atomic(
      v_venue_id, 'high_hand', v_hh_id, 'pay', 1000.00, 'Alice Active', v_player_a, 5, v_promo_id,
      v_staff_id, 'Manager', 'Dup', NULL, 'promo-payout:high-hand:' || v_hh_id::text,
      'high_hand', DATE '2026-12-13', 600, NULL, v_now + interval '1 second'
    );
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 8 failed: double high_hand pay must raise P0001';
  END IF;

  -- High hand void transitions to rejected, voids cage row, deletes ungenerated W-2G.
  v_res2 := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'high_hand', v_hh_id, 'void', NULL, NULL, NULL, NULL, NULL,
    v_staff_id, 'Manager', 'Incorrect hand', NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '2 seconds'
  );
  SELECT voided_at INTO v_voided_at
    FROM public.commander_cash_transactions WHERE id = (v_res->>'cage_tx_id')::uuid;
  SELECT count(*) INTO v_tax_count
    FROM public.commander_tax_events WHERE id = (v_res->>'tax_event_id')::uuid;
  IF (v_res2->'record'->>'status') IS DISTINCT FROM 'rejected'
     OR (v_res2->>'tax_voided_count')::integer IS DISTINCT FROM 1
     OR v_voided_at IS NULL
     OR v_tax_count <> 0 THEN
    RAISE EXCEPTION 'Proof 8 failed: high_hand void cleanup mismatch %, voided_at %, tax_count %',
      v_res2, v_voided_at, v_tax_count;
  END IF;

  -- Promotion award pay + void (both ungenerated W-2G deletion and generated W-2G [VOIDED] annotation).
  INSERT INTO public.commander_promotion_awards
    (id, promotion_id, venue_id, player_id, player_name, award_type, prize_value, prize_description, status)
  VALUES
    (v_award_draft_id, v_promo_id, v_venue_id, v_player_a, 'Alice Active', 'drawing', 800, 'Cash Drawing', 'approved'),
    (v_award_gen_id, v_promo_id, v_venue_id, v_player_b, 'Sam Soon', 'drawing', 1200, 'Grand Drawing', 'pending');

  -- Fractional award prize_amount ($800.60) preserves exact decimal cents across award, cage, and W-2G.
  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'award', v_award_draft_id, 'pay', 800.60, 'Alice Active', NULL, NULL, v_promo_id,
    v_staff_id, 'Manager', 'Paid drawing', '{"tier":"gold"}'::jsonb,
    'promo-payout:award:' || v_award_draft_id::text, 'promotion', DATE '2026-12-13', 600,
    '{"title":"Drawing Payout","source":"promotions_payout","receipts":[{"amount":800.60}]}'::jsonb, v_now
  );
  SELECT amount INTO v_bal FROM public.commander_cash_transactions WHERE id = (v_res->>'cage_tx_id')::uuid;
  IF (v_res->'record'->>'prize_value')::numeric IS DISTINCT FROM 800.60
     OR v_bal IS DISTINCT FROM 800.60
     OR (v_res->>'tax_event_id') IS NULL THEN
    RAISE EXCEPTION 'Proof 8 failed: exact cents award / p_player_id NULL mismatch %, cage %', v_res, v_bal;
  END IF;

  -- Non-object p_metadata refused with 22023.
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_promo_payout_atomic(
      v_venue_id, 'award', v_award_gen_id, 'pay', 1200, 'Sam Soon', v_player_b, NULL, v_promo_id,
      v_staff_id, 'Manager', 'Bad meta', '["not-an-object"]'::jsonb,
      'promo-payout:award:' || v_award_gen_id::text, 'promotion', DATE '2026-12-13', 600, NULL, v_now
    );
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLSTATE = '22023' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 8 failed: non-object p_metadata must raise 22023';
  END IF;

  -- Reusing an existing cage idempotency_key with mismatched amount raises 23505.
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_promo_payout_atomic(
      v_venue_id, 'award', v_award_gen_id, 'pay', 1200, 'Sam Soon', v_player_b, NULL, v_promo_id,
      v_staff_id, 'Manager', 'Key collision', NULL,
      'promo-payout:award:' || v_award_draft_id::text, 'promotion', DATE '2026-12-13', 600, NULL, v_now
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLSTATE = '23505' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 8 failed: colliding cage idempotency_key must raise 23505';
  END IF;
  v_res2 := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'award', v_award_draft_id, 'void', NULL, NULL, NULL, NULL, NULL,
    v_staff_id, 'Manager', 'Voided drawing', NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '3 seconds'
  );
  IF (v_res2->'record'->>'status') IS DISTINCT FROM 'void'
     OR (v_res2->>'tax_voided_count')::integer IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Proof 8 failed: draft award void mismatch %', v_res2;
  END IF;

  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'award', v_award_gen_id, 'pay', 1200, 'Sam Soon', v_player_b, NULL, v_promo_id,
    v_staff_id, 'Manager', 'Paid grand', NULL,
    'promo-payout:award:' || v_award_gen_id::text, 'promotion', DATE '2026-12-13', 600, NULL, v_now
  );
  UPDATE public.commander_tax_events SET w2g_generated = true WHERE id = (v_res->>'tax_event_id')::uuid;
  v_res2 := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'award', v_award_gen_id, 'void', NULL, NULL, NULL, NULL, NULL,
    v_staff_id, 'Manager', 'Post-W2G void', NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '4 seconds'
  );
  SELECT notes INTO v_tax_notes FROM public.commander_tax_events WHERE id = (v_res->>'tax_event_id')::uuid;
  IF (v_res2->>'tax_voided_count')::integer IS DISTINCT FROM 1
     OR position('[VOIDED]' IN COALESCE(v_tax_notes, '')) = 0 THEN
    RAISE EXCEPTION 'Proof 8 failed: generated W-2G [VOIDED] annotation mismatch %, notes %', v_res2, v_tax_notes;
  END IF;

  -- Missing award raises P0002.
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_promo_payout_atomic(
      v_other_venue_id, 'award', v_award_gen_id, 'void', NULL, NULL, NULL, NULL, NULL,
      v_staff_id, 'Manager', NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now
    );
  EXCEPTION WHEN no_data_found THEN
    IF SQLSTATE = 'P0002' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 8 failed: cross-venue / missing award must raise P0002';
  END IF;

  -- ==========================================================================
  -- 9. entry_investment_trigger populates total_invested on insert & update
  -- ==========================================================================
  INSERT INTO public.commander_tournaments (id, venue_id, name, buyin_amount, buyin_fee, rebuy_amount, addon_amount)
  VALUES (v_tourney_id, v_venue_id, 'Daily Deepstack', 175.00, 25.00, 100.00, 50.00);

  INSERT INTO public.commander_tournament_entries
    (tournament_id, venue_id, player_id, player_name, status, rebuy_count, addon_taken, total_invested)
  VALUES
    (v_tourney_id, v_venue_id, v_player_a, 'Alice Active', 'registered', 1, true, 0)
  RETURNING total_invested INTO v_entry_invested;

  -- 175 + 25 + 1*100 + 50 = 350.00
  IF v_entry_invested IS DISTINCT FROM 350.00 THEN
    RAISE EXCEPTION 'Proof 9 failed: entry_investment_trigger expected 350.00, got %', v_entry_invested;
  END IF;

  -- ==========================================================================
  -- 10. Phase 5: High Hand fractional $250.50 pay -> atomic linked award ->
  --     void linked award -> cage voided, W-2G deleted, high hand rejected
  -- ==========================================================================
  INSERT INTO public.commander_high_hands
    (id, venue_id, promotion_id, player_id, player_name, hand_rank, table_number, prize_amount, verified, verified_at, status, notes)
  VALUES
    (v_hh_linked_id, v_venue_id, v_promo_id, v_player_a, 'Alice Active', 'Straight Flush', 3, 250.50, true, v_now - interval '2 minutes', 'verified', 'Straight Flush');

  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'high_hand', v_hh_linked_id, 'pay', 250.50, 'Alice Active', v_player_a, 3, v_promo_id,
    v_staff_id, 'Proof Manager', 'Straight Flush [PAID $250.50]', '{"dual_custody":false}'::jsonb,
    'promo-payout:high-hand:' || v_hh_linked_id::text, 'high_hand', DATE '2026-12-13', 200,
    NULL, v_now, v_promo_id
  );
  v_linked_award_id := (v_res->>'linked_award_id')::uuid;
  IF v_linked_award_id IS NULL
     OR (v_res->'linked_award'->>'prize_value')::numeric IS DISTINCT FROM 250.50
     OR (v_res->'linked_award'->'metadata'->>'high_hand_id') IS DISTINCT FROM v_hh_linked_id::text
     OR (v_res->>'cage_tx_id') IS NULL
     OR (v_res->>'tax_event_id') IS NULL THEN
    RAISE EXCEPTION 'Proof 10 failed: linked high-hand fractional pay mismatch %', v_res;
  END IF;

  v_res2 := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'award', v_linked_award_id, 'void', NULL, NULL, NULL, NULL, v_promo_id,
    v_staff_id, 'Proof Manager', 'Voided linked HH award', NULL,
    'promo-payout:award:' || v_linked_award_id::text, NULL, NULL, 600, NULL, v_now + interval '5 seconds', NULL
  );
  SELECT voided_at INTO v_voided_at
    FROM public.commander_cash_transactions
   WHERE idempotency_key = 'promo-payout:high-hand:' || v_hh_linked_id::text;
  SELECT count(*) INTO v_tax_count
    FROM public.commander_tax_events
   WHERE id = (v_res->>'tax_event_id')::uuid;
  SELECT status INTO v_hh_status
    FROM public.commander_high_hands
   WHERE id = v_hh_linked_id;
  IF (v_res2->>'linked_high_hand_id')::uuid IS DISTINCT FROM v_hh_linked_id
     OR (v_res2->>'linked_high_hand_voided') IS DISTINCT FROM 'true'
     OR (v_res2->>'tax_voided_count')::integer IS DISTINCT FROM 1
     OR v_voided_at IS NULL
     OR v_tax_count <> 0
     OR v_hh_status IS DISTINCT FROM 'rejected' THEN
    RAISE EXCEPTION 'Proof 10 failed: linked award void cascade mismatch %, voided_at %, tax_count %, hh_status %',
      v_res2, v_voided_at, v_tax_count, v_hh_status;
  END IF;

  -- ==========================================================================
  -- 11. Phase 5: Prior tin_status='refused' -> 24% backup withholding in BOTH
  --     RPCs + valid jackpot event_type='bad_beat_jackpot' (never 'jackpot')
  -- ==========================================================================
  INSERT INTO public.commander_tax_events
    (venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount,
     tin_status, tin_status_at, withholding_required, withholding_rate, withholding_amount, w2g_generated, created_at)
  VALUES
    (v_venue_id, v_player_refused, 'high_hand', DATE '2026-12-01', 1000.00, 0, 1000.00,
     'refused', v_now - interval '10 days', true, 0.24, 240.00, true, v_now - interval '10 days');

  -- 11a. fn_commander_promo_payout_atomic carries over refused TIN -> 24% withholding
  INSERT INTO public.commander_high_hands
    (id, venue_id, promotion_id, player_id, player_name, hand_rank, table_number, prize_amount, verified, verified_at, status, notes)
  VALUES
    (v_hh_refused_id, v_venue_id, v_promo_id, v_player_refused, 'Refused Player', 'Royal Flush', 1, 1000.00, true, v_now, 'verified', 'Royal');

  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'high_hand', v_hh_refused_id, 'pay', 1000.00, 'Refused Player', v_player_refused, 1, v_promo_id,
    v_staff_id, 'Proof Manager', 'Royal [PAID]', NULL, 'promo-payout:high-hand:' || v_hh_refused_id::text,
    'high_hand', DATE '2026-12-13', 600, NULL, v_now + interval '10 seconds', NULL
  );
  SELECT * INTO v_tax_row FROM public.commander_tax_events WHERE id = (v_res->>'tax_event_id')::uuid;
  IF v_tax_row.tin_status IS DISTINCT FROM 'refused'
     OR v_tax_row.withholding_required IS DISTINCT FROM true
     OR v_tax_row.withholding_rate IS DISTINCT FROM 0.24
     OR v_tax_row.withholding_amount IS DISTINCT FROM 240.00 THEN
    RAISE EXCEPTION 'Proof 11a failed: promo_payout_atomic TIN refusal withholding mismatch %', to_jsonb(v_tax_row);
  END IF;

  -- 11b. fn_commander_jackpot_ledger_mutate carries over refused TIN + event_type='bad_beat_jackpot' + [RECORD_ID:...]
  v_res := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'payout', 60000, 'Refused BBJ Hit', 'Proof Manager',
    NULL, 0, 'Refused Player', v_staff_id, 'promo-payout:pool-payout:42:refused-1',
    v_player_refused, DATE '2026-12-13', 600, '[Source: pool-payout:42:refused-1]', v_now + interval '15 seconds',
    'bad_beat_jackpot', false, NULL, NULL
  );
  SELECT * INTO v_tax_row FROM public.commander_tax_events WHERE id = (v_res->>'tax_event_id')::uuid;
  IF v_tax_row.event_type IS DISTINCT FROM 'bad_beat_jackpot'
     OR v_tax_row.tin_status IS DISTINCT FROM 'refused'
     OR v_tax_row.withholding_required IS DISTINCT FROM true
     OR v_tax_row.withholding_rate IS DISTINCT FROM 0.24
     OR v_tax_row.withholding_amount IS DISTINCT FROM 144.00
     OR position('[RECORD_ID:' || (v_res->'entry'->>'id') || ']' IN COALESCE(v_tax_row.notes, '')) = 0
     OR position('[Source: pool-payout:42:refused-1]' IN COALESCE(v_tax_row.notes, '')) = 0 THEN
    RAISE EXCEPTION 'Proof 11b failed: jackpot_ledger_mutate W-2G TIN/event_type/tag mismatch %', to_jsonb(v_tax_row);
  END IF;

  -- Reject legacy invalid 'jackpot' tax_event_type with 22023.
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'drop', 1000, 'Bad tax type', 'Proof Manager',
      NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '16 seconds',
      'jackpot', false, NULL, NULL
    );
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLSTATE = '22023' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 11b failed: event_type jackpot must raise 22023';
  END IF;

  -- ==========================================================================
  -- 12. Phase 5: Auto-drain backup (p_auto_drain_backup=true) with partial/empty
  --     backup produces ZERO phantom house top-up
  -- ==========================================================================
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'drop', 50000, 'Main reload', 'Proof Manager',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '20 seconds'
  );
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'backup_bbj', 'drop', 12000, 'Partial backup', 'Proof Manager',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '21 seconds'
  );
  v_res := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'payout', 50000, 'Drain main', 'Proof Manager',
    'backup_bbj', NULL, 'Alice Active', v_staff_id, 'promo-payout:pool-payout:42:autodrain-1',
    NULL, DATE '2026-12-13', 600, NULL, v_now + interval '22 seconds',
    'bad_beat_jackpot', true, NULL, NULL
  );
  IF (v_res->>'pool_balance_cents')::bigint IS DISTINCT FROM 12000
     OR (v_res->>'backup_balance_cents')::bigint IS DISTINCT FROM 0
     OR (v_res->'backup_auto_seed'->>'backup_transfer_cents')::bigint IS DISTINCT FROM 12000
     OR (v_res->'backup_auto_seed'->>'house_topup_cents')::bigint IS DISTINCT FROM 0
     OR (v_res->'backup_auto_seed'->>'house_topup_entry_id') IS NOT NULL
     OR (v_res->'backup_auto_seed'->>'backup_seed_balance_after_cents')::bigint IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Proof 12 failed: auto-drain partial backup mismatch %', v_res;
  END IF;

  -- Now backup is EMPTY (0): auto-drain again must yield seeded=false, house_topup_cents=0!
  v_res2 := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'payout', 12000, 'Drain empty backup', 'Proof Manager',
    'backup_bbj', NULL, 'Alice Active', v_staff_id, 'promo-payout:pool-payout:42:autodrain-2',
    NULL, DATE '2026-12-13', 600, NULL, v_now + interval '23 seconds',
    'bad_beat_jackpot', true, NULL, NULL
  );
  IF (v_res2->>'pool_balance_cents')::bigint IS DISTINCT FROM 0
     OR (v_res2->'backup_auto_seed'->>'seeded') IS DISTINCT FROM 'false'
     OR (v_res2->'backup_auto_seed'->>'house_topup_cents')::bigint IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Proof 12 failed: auto-drain empty backup created phantom house money %', v_res2;
  END IF;

  -- ==========================================================================
  -- 13. Phase 5: Native atomic transfer + idempotency + overdraft rollback
  -- ==========================================================================
  PERFORM public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'drop', 40000, 'Transfer seed', 'Proof Manager',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '30 seconds'
  );
  v_res := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'transfer', 15000, 'Fund HH', 'Proof Manager',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '31 seconds',
    'bad_beat_jackpot', false, 'high_hand_pool', 'proof-xfer-key-1'
  );
  IF (v_res->>'replayed') IS DISTINCT FROM 'false'
     OR (v_res->>'balance_after_cents')::bigint IS DISTINCT FROM 25000
     OR (v_res->>'target_balance_after_cents')::bigint IS DISTINCT FROM 15000 THEN
    RAISE EXCEPTION 'Proof 13 failed: atomic transfer mismatch %', v_res;
  END IF;

  -- Exact retry replays without moving money twice.
  v_res2 := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'transfer', 15000, 'Fund HH', 'Proof Manager',
    NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '32 seconds',
    'bad_beat_jackpot', false, 'high_hand_pool', 'proof-xfer-key-1'
  );
  IF (v_res2->>'replayed') IS DISTINCT FROM 'true'
     OR (v_res2->>'balance_after_cents')::bigint IS DISTINCT FROM 25000 THEN
    RAISE EXCEPTION 'Proof 13 failed: transfer replay mismatch %', v_res2;
  END IF;

  -- Overdraft transfer raises P0001 and leaves both pools untouched.
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'transfer', 999999, 'Overdraft xfer', 'Proof Manager',
      NULL, 0, NULL, NULL, NULL, NULL, NULL, 600, NULL, v_now + interval '33 seconds',
      'bad_beat_jackpot', false, 'high_hand_pool', NULL
    );
  EXCEPTION WHEN raise_exception THEN
    IF SQLSTATE = 'P0001' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 13 failed: transfer overdraft must raise P0001';
  END IF;

  -- ==========================================================================
  -- 14. Phase 5: fn_commander_comp_liability_aging p_member_offset > 500
  -- ==========================================================================
  INSERT INTO public.commander_members
    (venue_id, member_number, first_name, last_name, comp_balance, last_visit, created_at)
  SELECT
    v_pag_venue_id,
    'PAG-' || lpad(gs::text, 4, '0'),
    'Player',
    gs::text,
    10.00 + (gs % 5),
    v_now - interval '82 days',
    v_now - interval '200 days'
  FROM generate_series(1, 505) gs;

  v_res := public.fn_commander_comp_liability_aging(v_pag_venue_id, 90, 14, v_now, 500, 0);
  v_res2 := public.fn_commander_comp_liability_aging(v_pag_venue_id, 90, 14, v_now, 500, 500);
  SELECT count(*) INTO v_overlap_count
    FROM (
      SELECT jsonb_array_elements(v_res->'expiring_soon_members')->>'id' AS id
      INTERSECT
      SELECT jsonb_array_elements(v_res2->'expiring_soon_members')->>'id' AS id
    ) overlap;

  IF (v_res->>'expiring_soon_count')::integer IS DISTINCT FROM 505
     OR jsonb_array_length(v_res->'expiring_soon_members') IS DISTINCT FROM 500
     OR (v_res->>'truncated_expiring_roster') IS DISTINCT FROM 'true'
     OR (v_res->>'truncated') IS DISTINCT FROM 'true'
     OR (v_res->>'member_offset')::integer IS DISTINCT FROM 0
     OR jsonb_array_length(v_res2->'expiring_soon_members') IS DISTINCT FROM 5
     OR (v_res2->>'truncated_expiring_roster') IS DISTINCT FROM 'false'
     OR (v_res2->>'truncated') IS DISTINCT FROM 'false'
     OR (v_res2->>'member_offset')::integer IS DISTINCT FROM 500
     OR v_overlap_count <> 0 THEN
    RAISE EXCEPTION 'Proof 14 failed: offset pagination >500 mismatch (p1_len=%, p2_len=%, overlap=%, p1_trunc=%, p2_trunc=%)',
      jsonb_array_length(v_res->'expiring_soon_members'),
      jsonb_array_length(v_res2->'expiring_soon_members'),
      v_overlap_count,
      v_res->>'truncated_expiring_roster',
      v_res2->>'truncated_expiring_roster';
  END IF;

  -- ==========================================================================
  -- 15. Phase 5: fn_commander_display_heartbeat_telemetry merges telemetry
  --     WITHOUT clobbering staff config OR bumping updated_at; real config edit
  --     strictly advances updated_at even inside the same millisecond
  -- ==========================================================================
  INSERT INTO public.commander_table_displays
    (venue_id, device_id, device_name, device_type, display_mode, is_online, config, updated_at)
  VALUES
    (v_venue_id, 'tv-proof-1', 'Main Wall TV', 'tv', 'waitlist', false,
     jsonb_build_object(
       'tv_schedule', jsonb_build_object('enabled', true, 'slots', jsonb_build_array('waitlist')),
       'audio_profile', jsonb_build_object('volume', 80),
       'reload_requested_at', '2026-12-13T11:30:00Z'
     ),
     v_now)
  RETURNING updated_at INTO v_orig_updated_at;

  v_res := public.fn_commander_display_heartbeat_telemetry(
    v_venue_id,
    'tv-proof-1',
    jsonb_build_object('is_fullscreen', true, 'wake_lock', 'screen+video', 'is_fire_tv', true, 'audio_unlocked', true),
    'waitlist',
    NULL,
    v_now + interval '45 seconds'
  );
  v_after_hb_updated_at := (v_res->>'updated_at')::timestamptz;

  IF (v_res->>'found') IS DISTINCT FROM 'true'
     OR (v_res->>'is_online') IS DISTINCT FROM 'true'
     OR (v_res->>'reported_screen') IS DISTINCT FROM 'waitlist'
     OR (v_res->>'reload_requested_at') IS DISTINCT FROM '2026-12-13T11:30:00Z'
     OR (v_res->'config'->'tv_schedule'->>'enabled') IS DISTINCT FROM 'true'
     OR (v_res->'config'->'audio_profile'->>'volume')::integer IS DISTINCT FROM 80
     OR (v_res->'config'->'telemetry'->>'is_fire_tv') IS DISTINCT FROM 'true'
     OR v_after_hb_updated_at IS DISTINCT FROM v_orig_updated_at THEN
    RAISE EXCEPTION 'Proof 15 failed: heartbeat telemetry merge/updated_at mismatch % (orig=%)', v_res, v_orig_updated_at;
  END IF;

  -- Unregistered device returns found=false cleanly.
  v_res2 := public.fn_commander_display_heartbeat_telemetry(v_venue_id, 'tv-unregistered-999', '{}'::jsonb, NULL, NULL, v_now);
  IF (v_res2->>'found') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Proof 15 failed: unregistered device must return found=false, got %', v_res2;
  END IF;

  -- Real staff config edit strictly increases updated_at even when updated_at is unchanged/same millisecond.
  UPDATE public.commander_table_displays
     SET display_mode = 'rotation',
         updated_at = v_orig_updated_at
   WHERE venue_id = v_venue_id
     AND device_id = 'tv-proof-1'
  RETURNING updated_at INTO v_after_cfg_updated_at;

  IF v_after_cfg_updated_at IS NULL OR v_after_cfg_updated_at <= v_orig_updated_at THEN
    RAISE EXCEPTION 'Proof 15 failed: real config edit must strictly advance updated_at (orig=%, after=%)',
      v_orig_updated_at, v_after_cfg_updated_at;
  END IF;

  -- ==========================================================================
  -- 16. Phase 5 Security Hardening: Cross-venue p_reported_tournament_id
  --     rejected with 22023 in fn_commander_display_heartbeat_telemetry
  -- ==========================================================================
  INSERT INTO public.commander_tournaments (id, venue_id, name, buyin_amount, buyin_fee, rebuy_amount, addon_amount)
  VALUES (v_other_tourney_id, v_other_venue_id, 'Other Venue Daily', 100.00, 20.00, 0, 0);

  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_display_heartbeat_telemetry(
      v_venue_id, 'tv-proof-1', '{}'::jsonb, 'clock', v_other_tourney_id, v_now + interval '50 seconds'
    );
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLSTATE = '22023' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 16 failed: cross-venue p_reported_tournament_id must raise 22023';
  END IF;

  -- Same-venue tournament_id succeeds and updates reported_tournament_id without bumping updated_at.
  v_res := public.fn_commander_display_heartbeat_telemetry(
    v_venue_id, 'tv-proof-1', jsonb_build_object('clock_tick', true), 'clock', v_tourney_id, v_now + interval '51 seconds'
  );
  IF (v_res->>'found') IS DISTINCT FROM 'true'
     OR (v_res->>'reported_screen') IS DISTINCT FROM 'clock'
     OR (v_res->>'reported_tournament_id')::uuid IS DISTINCT FROM v_tourney_id
     OR (v_res->>'updated_at')::timestamptz IS DISTINCT FROM v_after_cfg_updated_at THEN
    RAISE EXCEPTION 'Proof 16 failed: same-venue reported_tournament_id heartbeat mismatch %', v_res;
  END IF;

  -- ==========================================================================
  -- 17. Phase 5 Security Hardening: Cross-venue p_promotion_id rejected with
  --     22023 in fn_commander_promo_payout_atomic
  -- ==========================================================================
  INSERT INTO public.commander_promotions (id, venue_id, name, promotion_type, prize_type, status)
  VALUES (v_other_promo_id, v_other_venue_id, 'Other Club Promo', 'high_hand', 'cash', 'active');

  INSERT INTO public.commander_high_hands
    (id, venue_id, promotion_id, player_id, player_name, hand_rank, table_number, prize_amount, verified, verified_at, status, notes)
  VALUES
    (v_hh_sym_id, v_venue_id, v_promo_id, v_player_a, 'Alice Active', 'Four Kings', 4, 700.25, true, v_now + interval '1 minute', 'verified', 'Four Kings');

  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_promo_payout_atomic(
      v_venue_id, 'high_hand', v_hh_sym_id, 'pay', 700.25, 'Alice Active', v_player_a, 4, v_other_promo_id,
      v_staff_id, 'Proof Manager', 'Cross-venue promo pay', NULL,
      'promo-payout:high-hand:' || v_hh_sym_id::text, 'high_hand', DATE '2026-12-13', 600,
      NULL, v_now + interval '61 seconds', NULL
    );
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLSTATE = '22023' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 17 failed: cross-venue p_promotion_id must raise 22023';
  END IF;

  -- ==========================================================================
  -- 18. Phase 5 Security Hardening: Jackpot payout retry with p_idempotency_key
  --     returns replayed=true with ZERO double-debit; mismatch raises 23505
  -- ==========================================================================
  SELECT count(*) INTO v_ledger_count_before
    FROM public.commander_jackpot_ledger
   WHERE venue_id = v_venue_id
     AND pool_key = 'primary_bbj';

  v_res := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'payout', 10000, 'Idempotent Payout', 'Proof Manager',
    NULL, 0, 'Alice Active', v_staff_id, 'promo-payout:pool-payout:42:idem-payout-1',
    v_player_a, DATE '2026-12-13', 600, '[Source: pool-payout:42:idem-payout-1]', v_now + interval '70 seconds',
    'bad_beat_jackpot', false, NULL, 'proof-payout-idem-key-1'
  );
  IF (v_res->>'replayed') IS DISTINCT FROM 'false'
     OR (v_res->>'pool_balance_cents')::bigint IS DISTINCT FROM 15000
     OR (v_res->>'cage_tx_id') IS NULL THEN
    RAISE EXCEPTION 'Proof 18 failed: initial idempotent payout mismatch %', v_res;
  END IF;

  -- Retry exact same payout with same p_idempotency_key -> replayed=true, zero double-debit.
  v_res2 := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'payout', 10000, 'Idempotent Payout Retry', 'Proof Manager',
    NULL, 0, 'Alice Active', v_staff_id, 'promo-payout:pool-payout:42:idem-payout-1',
    v_player_a, DATE '2026-12-13', 600, '[Source: pool-payout:42:idem-payout-1]', v_now + interval '71 seconds',
    'bad_beat_jackpot', false, NULL, 'proof-payout-idem-key-1'
  );
  SELECT count(*) INTO v_ledger_count_after
    FROM public.commander_jackpot_ledger
   WHERE venue_id = v_venue_id
     AND pool_key = 'primary_bbj';

  IF (v_res2->>'replayed') IS DISTINCT FROM 'true'
     OR (v_res2->'entry'->>'id') IS DISTINCT FROM (v_res->'entry'->>'id')
     OR (v_res2->>'pool_balance_cents')::bigint IS DISTINCT FROM 15000
     OR (v_res2->>'cage_tx_id') IS DISTINCT FROM (v_res->>'cage_tx_id')
     OR v_ledger_count_after <> v_ledger_count_before + 1 THEN
    RAISE EXCEPTION 'Proof 18 failed: payout retry double-debited or mismatched (res2=%, before=%, after=%)',
      v_res2, v_ledger_count_before, v_ledger_count_after;
  END IF;

  -- Mismatched amount on same p_idempotency_key raises 23505 before touching pool balance.
  v_caught := false;
  BEGIN
    PERFORM public.fn_commander_jackpot_ledger_mutate(
      v_venue_id, 'primary_bbj', 'payout', 5000, 'Tampered payout retry', 'Proof Manager',
      NULL, 0, 'Alice Active', v_staff_id, 'promo-payout:pool-payout:42:idem-payout-1',
      v_player_a, DATE '2026-12-13', 600, NULL, v_now + interval '72 seconds',
      'bad_beat_jackpot', false, NULL, 'proof-payout-idem-key-1'
    );
  EXCEPTION WHEN unique_violation THEN
    IF SQLSTATE = '23505' THEN v_caught := true; END IF;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'Proof 18 failed: mismatched amount on same p_idempotency_key must raise 23505';
  END IF;

  -- Payout retry using ONLY p_cage_idempotency_key (p_idempotency_key => NULL) also replays with zero double-debit.
  v_res2 := public.fn_commander_jackpot_ledger_mutate(
    v_venue_id, 'primary_bbj', 'payout', 100000, 'BBJ Hit Cage-Key Retry', 'Manager',
    'backup_bbj', 50000, 'Alice Active', v_staff_id, 'promo-payout:pool-payout:proof-1',
    v_player_a, DATE '2026-12-13', 600, '[Source: pool-payout:proof-1]', v_now + interval '73 seconds',
    'bad_beat_jackpot', false, NULL, NULL
  );
  SELECT count(*) INTO v_ledger_count_after
    FROM public.commander_jackpot_ledger
   WHERE venue_id = v_venue_id
     AND pool_key = 'primary_bbj';
  IF (v_res2->>'replayed') IS DISTINCT FROM 'true'
     OR (v_res2->>'pool_balance_cents')::bigint IS DISTINCT FROM 15000
     OR v_ledger_count_after <> v_ledger_count_before + 1 THEN
    RAISE EXCEPTION 'Proof 18 failed: cage-key-only payout retry double-debited or mismatched (res2=%, before=%, after=%)',
      v_res2, v_ledger_count_before, v_ledger_count_after;
  END IF;

  -- ==========================================================================
  -- 19. Phase 5 Security Hardening: Symmetric high_hand void cascades to
  --     linked promotion award, cage payout, and ungenerated W-2G
  -- ==========================================================================
  v_res := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'high_hand', v_hh_sym_id, 'pay', 700.25, 'Alice Active', v_player_a, 4, v_promo_id,
    v_staff_id, 'Proof Manager', 'Four Kings [PAID $700.25]', '{"dual_custody":false}'::jsonb,
    'promo-payout:high-hand:' || v_hh_sym_id::text, 'high_hand', DATE '2026-12-13', 600,
    NULL, v_now + interval '80 seconds', v_promo_id
  );
  v_linked_award_id := (v_res->>'linked_award_id')::uuid;
  IF v_linked_award_id IS NULL
     OR (v_res->>'cage_tx_id') IS NULL
     OR (v_res->>'tax_event_id') IS NULL THEN
    RAISE EXCEPTION 'Proof 19 failed: setup high_hand pay with linked award mismatch %', v_res;
  END IF;

  v_res2 := public.fn_commander_promo_payout_atomic(
    v_venue_id, 'high_hand', v_hh_sym_id, 'void', NULL, NULL, NULL, NULL, NULL,
    v_staff_id, 'Proof Manager', 'Symmetric HH void', NULL,
    'promo-payout:high-hand:' || v_hh_sym_id::text, NULL, NULL, 600,
    NULL, v_now + interval '81 seconds', NULL
  );

  SELECT status, metadata->>'voided_via_high_hand'
    INTO v_linked_award_status, v_linked_award_voided_via
    FROM public.commander_promotion_awards
   WHERE id = v_linked_award_id;
  SELECT voided_at INTO v_voided_at
    FROM public.commander_cash_transactions
   WHERE id = (v_res->>'cage_tx_id')::uuid;
  SELECT count(*) INTO v_tax_count
    FROM public.commander_tax_events
   WHERE id = (v_res->>'tax_event_id')::uuid;

  IF (v_res2->'record'->>'status') IS DISTINCT FROM 'rejected'
     OR (v_res2->>'linked_award_voided_count')::integer IS DISTINCT FROM 1
     OR (v_res2->>'tax_voided_count')::integer IS DISTINCT FROM 1
     OR v_linked_award_status IS DISTINCT FROM 'void'
     OR v_linked_award_voided_via IS DISTINCT FROM v_hh_sym_id::text
     OR v_voided_at IS NULL
     OR v_tax_count <> 0 THEN
    RAISE EXCEPTION 'Proof 19 failed: symmetric high_hand void cascade mismatch (res2=%, award_status=%, voided_via=%, voided_at=%, tax_count=%)',
      v_res2, v_linked_award_status, v_linked_award_voided_via, v_voided_at, v_tax_count;
  END IF;

  RESET ROLE;
END $proof$;
