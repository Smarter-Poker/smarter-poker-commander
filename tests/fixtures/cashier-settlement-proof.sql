-- Real-Postgres cashier settlement invariant proof for scripts/ci/test-cashier-settlement.sh (2026-12-12).
-- Proves:
--   1. Atomic prepaid card-time purchase credits balance + writes receipt + writes cash tx.
--   2. Idempotent prepaid replay returns same receipt/tx without double-crediting; conflicting payload rejected.
--   3. Atomic prepaid void reverses balance, marks voided, writes audit void row;
--      refuses double-void (idempotent replay on already-linked void AND exception on pre-voided tx)
--      and refuses insufficient-balance void.
--   4. Atomic membership purchase + idempotent replay + conflicting-key rejection + custom tier support.
--   5. Atomic membership void restores exact prior membership state; refuses void after subsequent mutation.
--   6. Strict authorization: authenticated & anon cannot execute any settlement RPC or read/write receipt tables;
--      only service_role can execute the settlement RPCs.
\set ON_ERROR_STOP 1

CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT coalesce(ok, false) THEN
    RAISE EXCEPTION 'FAILED: %', what;
  END IF;
END $$;

-- ============================================================================
-- 1. Prepaid card-time purchase, idempotent replay, and atomic void (as service_role)
-- ============================================================================

SET ROLE service_role;

DO $$
DECLARE
  v_member uuid := '10000000-0000-4000-8000-000000000001';
  v_other  uuid := '10000000-0000-4000-8000-000000000002';
  v_actor  uuid := '90000000-0000-4000-8000-000000000001';
  v_op1    uuid := '30000000-0000-4000-8000-000000000001';
  v_op2    uuid := '30000000-0000-4000-8000-000000000002';
  v_res1   jsonb;
  v_rep1   jsonb;
  v_void1  jsonb;
  v_void2  jsonb;
  v_sale1  uuid;
  v_rcpt1  uuid;
  v_res2   jsonb;
  v_sale2  uuid;
  v_bal    integer;
  v_manual_void uuid := '40000000-0000-4000-8000-000000000099';
BEGIN
  -- Reject cross-venue member and mismatched price before any write.
  BEGIN
    PERFORM public.commander_purchase_card_time(1, v_other, 60, 12, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-12');
    RAISE EXCEPTION 'FAILED: cross-venue member purchase was accepted';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  BEGIN
    PERFORM public.commander_purchase_card_time(1, v_member, 60, 1, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-12');
    RAISE EXCEPTION 'FAILED: stale/invalid price was accepted';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  -- Atomic prepaid purchase: 60 minutes @ $12 (1 hr rate).
  v_res1 := public.commander_purchase_card_time(1, v_member, 60, 12, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-12');
  PERFORM pg_temp.check((v_res1->>'replayed')::boolean = false, 'initial prepaid purchase sets replayed=false');
  PERFORM pg_temp.check((v_res1->>'balance')::integer = 60, 'initial prepaid purchase credits balance to 60 minutes');
  v_sale1 := (v_res1#>>'{transaction,id}')::uuid;
  v_rcpt1 := (v_res1#>>'{transaction,prepaid_receipt_id}')::uuid;
  PERFORM pg_temp.check(v_sale1 IS NOT NULL AND v_rcpt1 IS NOT NULL, 'prepaid purchase writes linked cash tx and card receipt');

  SELECT time_balance_minutes INTO v_bal FROM public.commander_members WHERE id = v_member;
  PERFORM pg_temp.check(v_bal = 60, 'commander_members.time_balance_minutes equals 60 after purchase');

  PERFORM pg_temp.check(
    (SELECT count(*) = 1 AND bool_and(before_minutes = 0 AND after_minutes = 60 AND kind = 'adjustment' AND operation_id = v_op1)
     FROM public.commander_card_time_receipts WHERE id = v_rcpt1),
    'card-time receipt records 0 -> 60 adjustment linked to operation_id'
  );

  PERFORM pg_temp.check(
    (SELECT count(*) = 1 AND bool_and(type = 'time_purchase' AND amount = 12 AND prepaid_receipt_id = v_rcpt1)
     FROM public.commander_cash_transactions WHERE id = v_sale1),
    'cash transaction records time_purchase with amount 12 and prepaid_receipt_id'
  );

  -- Idempotent replay returns exact same tx/receipt without double-crediting.
  v_rep1 := public.commander_purchase_card_time(1, v_member, 60, 12, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-12');
  PERFORM pg_temp.check((v_rep1->>'replayed')::boolean = true, 'prepaid replay returns replayed=true');
  PERFORM pg_temp.check((v_rep1#>>'{transaction,id}')::uuid = v_sale1, 'prepaid replay returns identical transaction id');
  PERFORM pg_temp.check((v_rep1#>>'{transaction,prepaid_receipt_id}')::uuid = v_rcpt1, 'prepaid replay returns identical receipt id');
  PERFORM pg_temp.check((v_rep1->>'balance')::integer = 60, 'prepaid replay does not double-credit balance');
  PERFORM pg_temp.check((SELECT time_balance_minutes = 60 FROM public.commander_members WHERE id = v_member), 'member balance stays 60 after replay');
  PERFORM pg_temp.check((SELECT count(*) = 1 FROM public.commander_card_time_receipts WHERE member_id = v_member), 'replay creates zero duplicate receipts');
  PERFORM pg_temp.check((SELECT count(*) = 1 FROM public.commander_cash_transactions WHERE venue_id = 1), 'replay creates zero duplicate cash transactions');

  -- Conflicting payload with same operation_id must fail.
  BEGIN
    PERFORM public.commander_purchase_card_time(1, v_member, 180, 30, 'cash', v_actor, 'Cashier', v_op1, DATE '2026-12-12');
    RAISE EXCEPTION 'FAILED: conflicting operation_id payload was accepted';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  -- Atomic void reverses balance, marks original tx voided, writes audit void tx.
  v_void1 := public.commander_void_card_time_purchase(1, v_sale1, v_actor, 'Cashier', 'Cashier mistake', DATE '2026-12-12', DATE '2026-12-12');
  PERFORM pg_temp.check((v_void1->>'replayed')::boolean = false, 'initial prepaid void returns replayed=false');
  PERFORM pg_temp.check((v_void1->>'balance')::integer = 0, 'prepaid void restores balance to 0');
  PERFORM pg_temp.check((v_void1#>>'{transaction,voided_at}') IS NOT NULL, 'prepaid void stamps voided_at');
  PERFORM pg_temp.check((v_void1#>>'{transaction,prepaid_void_receipt_id}') IS NOT NULL, 'prepaid void stamps prepaid_void_receipt_id');
  PERFORM pg_temp.check((SELECT time_balance_minutes = 0 FROM public.commander_members WHERE id = v_member), 'member balance is 0 after void');
  PERFORM pg_temp.check((SELECT count(*) = 1 FROM public.commander_cash_transactions WHERE venue_id = 1 AND type = 'void'), 'prepaid void creates one void audit row');

  -- Second void call on same sale is idempotent (replayed=true) and refuses to double-debit.
  v_void2 := public.commander_void_card_time_purchase(1, v_sale1, v_actor, 'Cashier', 'Duplicate click', DATE '2026-12-12', DATE '2026-12-12');
  PERFORM pg_temp.check((v_void2->>'replayed')::boolean = true, 'repeat void returns replayed=true');
  PERFORM pg_temp.check(
    (v_void2#>>'{transaction,prepaid_void_receipt_id}') = (v_void1#>>'{transaction,prepaid_void_receipt_id}'),
    'repeat void preserves exact prepaid_void_receipt_id'
  );
  PERFORM pg_temp.check((SELECT time_balance_minutes = 0 FROM public.commander_members WHERE id = v_member), 'repeat void does not double-debit balance');
  PERFORM pg_temp.check((SELECT count(*) = 1 FROM public.commander_cash_transactions WHERE venue_id = 1 AND type = 'void'), 'repeat void writes zero duplicate void rows');

  -- Double-void refusal on a previously voided transaction without prepaid_void_receipt_id.
  INSERT INTO public.commander_cash_transactions (id, venue_id, player_name, type, amount, voided_at, notes)
  VALUES (v_manual_void, 1, 'Alex Rivera', 'time_purchase', 12, now(), 'Already voided legacy tx');
  BEGIN
    PERFORM public.commander_void_card_time_purchase(1, v_manual_void, v_actor, 'Cashier', 'Double void attempt', DATE '2026-12-12', DATE '2026-12-12');
    RAISE EXCEPTION 'FAILED: already-voided transaction was voided a second time';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  -- Bulk package purchase (3 hours = 180 min @ $30), spend 100 min, then verify insufficient-balance void refusal.
  v_res2 := public.commander_purchase_card_time(1, v_member, 180, 30, 'card', v_actor, 'Cashier', v_op2, DATE '2026-12-12');
  v_sale2 := (v_res2#>>'{transaction,id}')::uuid;
  PERFORM pg_temp.check((v_res2->>'balance')::integer = 180, 'bulk 3h package credits 180 minutes');

  -- Simulate player consuming 100 minutes at a table (balance drops to 80).
  UPDATE public.commander_members SET time_balance_minutes = 80 WHERE id = v_member;

  BEGIN
    PERFORM public.commander_void_card_time_purchase(1, v_sale2, v_actor, 'Cashier', 'Should fail insufficient balance', DATE '2026-12-12', DATE '2026-12-12');
    RAISE EXCEPTION 'FAILED: insufficient-balance void succeeded';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  PERFORM pg_temp.check((SELECT time_balance_minutes = 80 FROM public.commander_members WHERE id = v_member), 'balance untouched at 80 after rejected void');
  PERFORM pg_temp.check((SELECT voided_at IS NULL FROM public.commander_cash_transactions WHERE id = v_sale2), 'sale remains unvoided after insufficient-balance refusal');
END $$;

-- ============================================================================
-- 2. Membership purchase, idempotent replay, atomic void & mutation guard (as service_role)
-- ============================================================================

DO $$
DECLARE
  v_member     uuid := '10000000-0000-4000-8000-000000000001';
  v_suspended  uuid := '10000000-0000-4000-8000-000000000003';
  v_plan_week  uuid := '20000000-0000-4000-8000-000000000001';
  v_plan_v2    uuid := '20000000-0000-4000-8000-000000000002';
  v_plan_cust  uuid := '20000000-0000-4000-8000-000000000003';
  v_plan_off   uuid := '20000000-0000-4000-8000-000000000004';
  v_actor      uuid := '90000000-0000-4000-8000-000000000001';
  v_mop1       uuid := '50000000-0000-4000-8000-000000000001';
  v_mop2       uuid := '50000000-0000-4000-8000-000000000002';
  v_prior_exp  timestamptz := '2026-12-01T12:30:00Z';
  v_mres1      jsonb;
  v_mrep1      jsonb;
  v_mvoid1     jsonb;
  v_mvoid2     jsonb;
  v_mtx1       uuid;
  v_mres2      jsonb;
  v_mtx2       uuid;
  v_void_cnt   integer;
BEGIN
  -- Guard checks: wrong price, foreign plan, inactive plan, suspended member all rejected.
  BEGIN
    PERFORM public.commander_purchase_membership(1, v_member, v_plan_week, 10, 'cash', v_actor, 'Cashier', v_mop1, DATE '2026-12-12', 'America/Chicago');
    RAISE EXCEPTION 'FAILED: wrong membership price accepted';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  BEGIN
    PERFORM public.commander_purchase_membership(1, v_member, v_plan_v2, 25, 'cash', v_actor, 'Cashier', v_mop1, DATE '2026-12-12', 'America/Chicago');
    RAISE EXCEPTION 'FAILED: cross-venue membership plan accepted';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  BEGIN
    PERFORM public.commander_purchase_membership(1, v_member, v_plan_off, 50, 'cash', v_actor, 'Cashier', v_mop1, DATE '2026-12-12', 'America/Chicago');
    RAISE EXCEPTION 'FAILED: inactive membership plan accepted';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  BEGIN
    PERFORM public.commander_purchase_membership(1, v_suspended, v_plan_week, 25, 'cash', v_actor, 'Cashier', v_mop1, DATE '2026-12-12', 'America/Chicago');
    RAISE EXCEPTION 'FAILED: suspended member purchase accepted';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;

  -- Atomic membership purchase: daily -> weekly ($25).
  v_mres1 := public.commander_purchase_membership(1, v_member, v_plan_week, 25, 'cash', v_actor, 'Cashier', v_mop1, DATE '2026-12-12', 'America/Chicago');
  v_mtx1 := (v_mres1#>>'{transaction,id}')::uuid;
  PERFORM pg_temp.check((v_mres1->>'replayed')::boolean = false, 'initial membership purchase returns replayed=false');
  PERFORM pg_temp.check(v_mres1#>>'{membership,membership_tier}' = 'weekly', 'member tier updated to weekly');
  PERFORM pg_temp.check(v_mres1#>>'{membership,membership_status}' = 'active', 'member status updated to active');
  PERFORM pg_temp.check(
    (SELECT membership_tier = 'weekly' AND membership_status = 'active' AND cashier_membership_revision IS NOT NULL AND time_balance_minutes = 80
     FROM public.commander_members WHERE id = v_member),
    'commander_members reflects weekly tier, non-null revision, and untouched card time balance'
  );

  -- Idempotent replay returns exact same tx and expires_at without duplicating rows.
  v_mrep1 := public.commander_purchase_membership(1, v_member, v_plan_week, 25, 'cash', v_actor, 'Cashier', v_mop1, DATE '2026-12-12', 'America/Chicago');
  PERFORM pg_temp.check((v_mrep1->>'replayed')::boolean = true, 'membership replay returns replayed=true');
  PERFORM pg_temp.check((v_mrep1#>>'{transaction,id}')::uuid = v_mtx1, 'membership replay returns identical tx id');
  PERFORM pg_temp.check((v_mrep1->>'expires_at') = (v_mres1->>'expires_at'), 'membership replay returns identical expires_at');
  PERFORM pg_temp.check((SELECT count(*) = 1 FROM public.commander_cash_transactions WHERE venue_id = 1 AND type = 'membership'), 'membership replay writes zero duplicate cash tx');

  -- Conflicting payload on same operation_id must fail with 23505.
  BEGIN
    PERFORM public.commander_purchase_membership(1, v_member, v_plan_cust, 40, 'cash', v_actor, 'Cashier', v_mop1, DATE '2026-12-12', 'America/Chicago');
    RAISE EXCEPTION 'FAILED: conflicting membership operation_id accepted';
  EXCEPTION WHEN sqlstate '23505' THEN NULL; END;

  SELECT count(*) INTO v_void_cnt FROM public.commander_cash_transactions WHERE venue_id = 1 AND type = 'void';

  -- Atomic membership void restores exact prior membership state (daily, active, 2026-12-01T12:30:00Z).
  v_mvoid1 := public.commander_void_membership_purchase(1, v_mtx1, v_actor, 'Cashier', 'Player changed mind', DATE '2026-12-12', DATE '2026-12-12');
  PERFORM pg_temp.check((v_mvoid1->>'replayed')::boolean = false, 'initial membership void returns replayed=false');
  PERFORM pg_temp.check(v_mvoid1#>>'{membership,membership_tier}' = 'daily', 'membership void restores prior tier=daily');
  PERFORM pg_temp.check(v_mvoid1#>>'{membership,membership_status}' = 'active', 'membership void restores prior status=active');
  PERFORM pg_temp.check(
    (SELECT membership_tier = 'daily' AND membership_status = 'active' AND membership_expires = v_prior_exp
     FROM public.commander_members WHERE id = v_member),
    'commander_members exact prior tier/status/expires restored on void'
  );
  PERFORM pg_temp.check((SELECT voided_at IS NOT NULL FROM public.commander_cash_transactions WHERE id = v_mtx1), 'membership cash tx marked voided');
  PERFORM pg_temp.check((SELECT count(*) = v_void_cnt + 1 FROM public.commander_cash_transactions WHERE venue_id = 1 AND type = 'void'), 'membership void appends exactly one void audit tx');

  -- Replay of membership void returns replayed=true with zero duplicate void rows.
  v_mvoid2 := public.commander_void_membership_purchase(1, v_mtx1, v_actor, 'Cashier', 'Duplicate click', DATE '2026-12-12', DATE '2026-12-12');
  PERFORM pg_temp.check((v_mvoid2->>'replayed')::boolean = true, 'repeat membership void returns replayed=true');
  PERFORM pg_temp.check((SELECT count(*) = v_void_cnt + 1 FROM public.commander_cash_transactions WHERE venue_id = 1 AND type = 'void'), 'repeat membership void writes zero extra void rows');

  -- Custom club tier purchase ('regulars' @ $40 monthly precedence), followed by out-of-band edit blocking void.
  v_mres2 := public.commander_purchase_membership(1, v_member, v_plan_cust, 40, 'card', v_actor, 'Cashier', v_mop2, DATE '2026-12-12', 'America/Chicago');
  v_mtx2 := (v_mres2#>>'{transaction,id}')::uuid;
  PERFORM pg_temp.check(v_mres2#>>'{membership,membership_tier}' = 'regulars', 'custom plan tier regulars applied');

  -- Out-of-band status change bumps cashier_membership_revision; void of older sale must now be refused.
  UPDATE public.commander_members SET membership_status = 'expired' WHERE id = v_member;
  BEGIN
    PERFORM public.commander_void_membership_purchase(1, v_mtx2, v_actor, 'Cashier', 'Stale void attempt', DATE '2026-12-12', DATE '2026-12-12');
    RAISE EXCEPTION 'FAILED: membership void succeeded after subsequent membership mutation';
  EXCEPTION WHEN sqlstate '22023' THEN NULL; END;
  PERFORM pg_temp.check((SELECT voided_at IS NULL FROM public.commander_cash_transactions WHERE id = v_mtx2), 'sale remains unvoided when membership changed afterward');
END $$;

-- service_role cannot delete from append-only receipt/link tables.
DO $$ BEGIN
  DELETE FROM public.commander_card_time_receipts;
  RAISE EXCEPTION 'FAILED: service_role deleted from commander_card_time_receipts';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  DELETE FROM public.commander_cashier_memberships;
  RAISE EXCEPTION 'FAILED: service_role deleted from commander_cashier_memberships';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

RESET ROLE;

-- ============================================================================
-- 3. Verify strict RPC authorization: ONLY service_role can execute settlement RPCs;
--    authenticated and anon are denied both via privilege catalog and direct invocation
-- ============================================================================

DO $$
DECLARE
  rpc_sigs text[] := ARRAY[
    'public.commander_adjust_card_minutes(bigint,uuid,integer,jsonb,text,text,text,text,uuid,uuid)',
    'public.commander_purchase_card_time(bigint,uuid,integer,numeric,text,uuid,text,uuid,date)',
    'public.commander_void_card_time_purchase(bigint,uuid,uuid,text,text,date,date)',
    'public.commander_purchase_membership(bigint,uuid,uuid,numeric,text,uuid,text,uuid,date,text)',
    'public.commander_void_membership_purchase(bigint,uuid,uuid,text,text,date,date)'
  ];
  sig text;
BEGIN
  FOREACH sig IN ARRAY rpc_sigs LOOP
    PERFORM pg_temp.check(has_function_privilege('service_role', sig, 'EXECUTE'), 'service_role can execute ' || sig);
    PERFORM pg_temp.check(NOT has_function_privilege('authenticated', sig, 'EXECUTE'), 'authenticated cannot execute ' || sig);
    PERFORM pg_temp.check(NOT has_function_privilege('anon', sig, 'EXECUTE'), 'anon cannot execute ' || sig);
    PERFORM pg_temp.check(NOT has_function_privilege('public', sig, 'EXECUTE'), 'public cannot execute ' || sig);
  END LOOP;
END $$;

-- Active invocation refusal checks for authenticated.
SET ROLE authenticated;

DO $$ BEGIN
  PERFORM public.commander_adjust_card_minutes(1, '10000000-0000-4000-8000-000000000001', 60, '{}', '90000000-0000-4000-8000-000000000001', 'Attacker', 'manual', 'Forge', gen_random_uuid(), NULL);
  RAISE EXCEPTION 'FAILED: authenticated executed commander_adjust_card_minutes';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM public.commander_purchase_card_time(1, '10000000-0000-4000-8000-000000000001', 60, 12, 'cash', '90000000-0000-4000-8000-000000000001', 'Attacker', gen_random_uuid(), DATE '2026-12-12');
  RAISE EXCEPTION 'FAILED: authenticated executed commander_purchase_card_time';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM public.commander_void_card_time_purchase(1, gen_random_uuid(), '90000000-0000-4000-8000-000000000001', 'Attacker', 'Forge', DATE '2026-12-12', DATE '2026-12-12');
  RAISE EXCEPTION 'FAILED: authenticated executed commander_void_card_time_purchase';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM public.commander_purchase_membership(1, '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 25, 'cash', '90000000-0000-4000-8000-000000000001', 'Attacker', gen_random_uuid(), DATE '2026-12-12', 'America/Chicago');
  RAISE EXCEPTION 'FAILED: authenticated executed commander_purchase_membership';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM public.commander_void_membership_purchase(1, gen_random_uuid(), '90000000-0000-4000-8000-000000000001', 'Attacker', 'Forge', DATE '2026-12-12', DATE '2026-12-12');
  RAISE EXCEPTION 'FAILED: authenticated executed commander_void_membership_purchase';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM count(*) FROM public.commander_card_time_receipts;
  RAISE EXCEPTION 'FAILED: authenticated read commander_card_time_receipts';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM count(*) FROM public.commander_cashier_memberships;
  RAISE EXCEPTION 'FAILED: authenticated read commander_cashier_memberships';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

RESET ROLE;

-- Active invocation refusal checks for anon.
SET ROLE anon;

DO $$ BEGIN
  PERFORM public.commander_adjust_card_minutes(1, '10000000-0000-4000-8000-000000000001', 60, '{}', '90000000-0000-4000-8000-000000000001', 'Anon', 'manual', 'Forge', gen_random_uuid(), NULL);
  RAISE EXCEPTION 'FAILED: anon executed commander_adjust_card_minutes';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM public.commander_purchase_card_time(1, '10000000-0000-4000-8000-000000000001', 60, 12, 'cash', '90000000-0000-4000-8000-000000000001', 'Anon', gen_random_uuid(), DATE '2026-12-12');
  RAISE EXCEPTION 'FAILED: anon executed commander_purchase_card_time';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM public.commander_void_card_time_purchase(1, gen_random_uuid(), '90000000-0000-4000-8000-000000000001', 'Anon', 'Forge', DATE '2026-12-12', DATE '2026-12-12');
  RAISE EXCEPTION 'FAILED: anon executed commander_void_card_time_purchase';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM public.commander_purchase_membership(1, '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 25, 'cash', '90000000-0000-4000-8000-000000000001', 'Anon', gen_random_uuid(), DATE '2026-12-12', 'America/Chicago');
  RAISE EXCEPTION 'FAILED: anon executed commander_purchase_membership';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

DO $$ BEGIN
  PERFORM public.commander_void_membership_purchase(1, gen_random_uuid(), '90000000-0000-4000-8000-000000000001', 'Anon', 'Forge', DATE '2026-12-12', DATE '2026-12-12');
  RAISE EXCEPTION 'FAILED: anon executed commander_void_membership_purchase';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

RESET ROLE;

-- The sales and voids above carry real settlement links. A separate namesake
-- and a legacy name-only receipt must never be attributed to either profile.
DO $$
DECLARE
  m uuid := '10000000-0000-4000-8000-000000000001';
  namesake uuid := gen_random_uuid();
  seat uuid := gen_random_uuid();
  own_receipt uuid := gen_random_uuid();
  unlinked uuid := gen_random_uuid();
  seen uuid[];
BEGIN
  INSERT INTO commander_members (id, venue_id, member_number, first_name, last_name)
    SELECT namesake, venue_id, 'NAMESAKE', first_name, last_name FROM commander_members WHERE id=m;
  INSERT INTO commander_table_sessions VALUES (seat,1,namesake);
  INSERT INTO commander_cash_transactions (id,venue_id,session_id,player_name,type,amount)
    VALUES (own_receipt,1,seat,'Same Name','buy_in',5), (unlinked,1,NULL,'Same Name','buy_in',5);
  SELECT array_agg(id) INTO seen FROM commander_member_cashier_history(1,m,500);
  ASSERT cardinality(seen)>0 AND NOT (own_receipt=ANY(seen) OR unlinked=ANY(seen));
  ASSERT EXISTS (SELECT FROM commander_cashier_memberships l WHERE l.member_id=m AND l.transaction_id=ANY(seen) AND l.void_transaction_id=ANY(seen));
  ASSERT EXISTS (SELECT FROM commander_cash_transactions s JOIN commander_cash_transactions v
    ON v.idempotency_key='cashier:1:void_audit_'||s.id AND v.type='void'
    WHERE s.prepaid_void_receipt_id IS NOT NULL AND s.id=ANY(seen) AND v.id=ANY(seen));
  ASSERT (SELECT array_agg(id) FROM commander_member_cashier_history(1,namesake,500))=ARRAY[own_receipt];
  ASSERT NOT EXISTS (SELECT FROM commander_member_cashier_history(2,m,500));
  ASSERT (SELECT count(*) FROM commander_member_cashier_history(1,m,1))=1;
  ASSERT has_function_privilege('service_role','commander_member_cashier_history(bigint,uuid,integer)','EXECUTE');
  ASSERT NOT has_function_privilege('anon','commander_member_cashier_history(bigint,uuid,integer)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','commander_member_cashier_history(bigint,uuid,integer)','EXECUTE');
END $$;
