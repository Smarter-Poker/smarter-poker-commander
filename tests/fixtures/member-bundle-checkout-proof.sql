-- Proof for commander_enroll_member_bundle (scripts/ci/test-member-bundle-checkout.sh).
\set ON_ERROR_STOP 1

CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF;
END $$;

CREATE FUNCTION pg_temp.member(tag text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'first_name', 'Bundle', 'last_name', initcap(tag), 'email', tag || '@example.com',
    'phone', '+1555000' || lpad((abs(hashtext(tag)) % 10000)::text, 4, '0'),
    'member_number', 'B-' || tag, 'qr_code', 'CMD-1-' || tag,
    'waiver_signed_at', '2026-12-13T12:00:00Z', 'waiver_version', 'v2', 'waiver_signer_name', 'Bundle ' || initcap(tag)
  )
$$;

CREATE FUNCTION pg_temp.bundle(tag text, op uuid, addon jsonb, price numeric DEFAULT 120, method text DEFAULT 'cash') RETURNS jsonb
LANGUAGE sql AS $$
  SELECT public.commander_enroll_member_bundle(
    1, pg_temp.member(tag), '20000000-0000-4000-8000-000000000005', price, method,
    '90000000-0000-4000-8000-000000000001', 'Cage One', op, DATE '2026-12-13', 'America/Chicago', addon)
$$;

CREATE FUNCTION pg_temp.drawer(keys text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('type', type, 'amount', amount, 'chip_count', chip_count,
    'method', payment_method, 'by', processed_by, 'session', session_id, 'voided', voided_at IS NOT NULL,
    'has_prepaid_receipt', prepaid_receipt_id IS NOT NULL) ORDER BY type, amount), '[]'::jsonb)
  FROM public.commander_cash_transactions WHERE idempotency_key = ANY (keys)
$$;

-- 1. Membership + first seat time, one call, one transaction.
DO $$
DECLARE
  op uuid := 'a0000000-0000-4000-8000-000000000001';
  r jsonb; r2 jsonb; mid uuid; sep uuid := 'a0000000-0000-4000-8000-000000000002'; sep_member uuid;
  s jsonb;
BEGIN
  r := pg_temp.bundle('seat', op, '{"kind":"seat_time","minutes":180,"price":30}');
  mid := (r->>'member_id')::uuid;
  PERFORM pg_temp.check((r->>'replayed')::boolean = false, 'seat bundle first call is not a replay');
  PERFORM pg_temp.check((r->>'bundle')::boolean, 'bundle flag returned');
  PERFORM pg_temp.check((r#>>'{addon,kind}') = 'seat_time', 'seat addon kind');
  PERFORM pg_temp.check((r#>>'{addon,balance}')::int = 180, 'seat addon balance 180');
  PERFORM pg_temp.check((SELECT time_balance_minutes FROM commander_members WHERE id = mid) = 180, 'member card holds 180 minutes');
  PERFORM pg_temp.check((SELECT count(*) FROM commander_cash_transactions WHERE idempotency_key IN
    ('cashier:1:enroll_' || op, 'cashier:1:prepaid_' || op)) = 2, 'exactly two ledger rows for the bundle');
  PERFORM pg_temp.check((SELECT count(*) FROM commander_cashier_memberships l JOIN commander_cash_transactions t ON t.id = l.transaction_id
    WHERE t.idempotency_key = 'cashier:1:enroll_' || op AND l.member_id = mid) = 1, 'membership link row written');
  PERFORM pg_temp.check((SELECT count(*) FROM commander_card_time_receipts WHERE operation_id = op AND member_id = mid) = 1, 'card time receipt written');

  -- Retry with the same operation: everything replays, nothing is added.
  r2 := pg_temp.bundle('seat', op, '{"kind":"seat_time","minutes":180,"price":30}');
  PERFORM pg_temp.check((r2->>'replayed')::boolean AND (r2#>>'{addon,replayed}')::boolean, 'seat bundle retry replays both parts');
  PERFORM pg_temp.check((r2->>'member_id')::uuid = mid, 'retry returns the same member');
  PERFORM pg_temp.check((SELECT count(*) FROM commander_cash_transactions WHERE idempotency_key LIKE '%' || op::text) = 2, 'retry added no ledger rows');
  PERFORM pg_temp.check((SELECT time_balance_minutes FROM commander_members WHERE id = mid) = 180, 'retry added no minutes');

  -- Retry that changes the add-on under the same key is refused.
  BEGIN
    PERFORM pg_temp.bundle('seat', op, '{"kind":"seat_time","minutes":600,"price":90}');
    RAISE EXCEPTION 'FAILED: changed seat add-on under the same key was accepted';
  EXCEPTION WHEN SQLSTATE '22023' OR SQLSTATE '23505' THEN NULL; END;

  -- Reconciliation: the same sale made as two separate purchases.
  s := public.commander_enroll_member_with_payment(1, pg_temp.member('separate'), '20000000-0000-4000-8000-000000000005', 120, 'cash',
    '90000000-0000-4000-8000-000000000001', 'Cage One', sep, DATE '2026-12-13', 'America/Chicago');
  sep_member := (s->>'member_id')::uuid;
  PERFORM public.commander_purchase_card_time(1, sep_member, 180, 30, 'cash', '90000000-0000-4000-8000-000000000001', 'Cage One', sep, DATE '2026-12-13');
  PERFORM pg_temp.check(
    pg_temp.drawer(ARRAY['cashier:1:enroll_' || op, 'cashier:1:prepaid_' || op]) =
    pg_temp.drawer(ARRAY['cashier:1:enroll_' || sep, 'cashier:1:prepaid_' || sep]),
    'bundle drawer rows match the two separate purchases');
  PERFORM pg_temp.check(
    (SELECT sum(amount) FROM commander_cash_transactions WHERE idempotency_key IN ('cashier:1:enroll_' || op, 'cashier:1:prepaid_' || op)) = 150,
    'bundle reconciles to 150');
END $$;

-- 2. A failure in the seat part rolls the membership back.
DO $$
DECLARE op uuid := 'a0000000-0000-4000-8000-000000000003';
BEGIN
  BEGIN
    PERFORM pg_temp.bundle('badseat', op, '{"kind":"seat_time","minutes":180,"price":31}');
    RAISE EXCEPTION 'FAILED: wrong seat-time price was accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM commander_members WHERE email = 'badseat@example.com'), 'no member left behind after seat failure');
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM commander_cash_transactions WHERE idempotency_key LIKE '%' || op::text), 'no ledger rows after seat failure');
END $$;

-- 3. Membership + open tournament entry.
DO $$
DECLARE
  op uuid := 'a0000000-0000-4000-8000-000000000004';
  r jsonb; r2 jsonb; mid uuid; e commander_tournament_entries%rowtype; tx commander_cash_transactions%rowtype;
BEGIN
  r := pg_temp.bundle('event', op, '{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-000000000001","price":120}', 120, 'card');
  mid := (r->>'member_id')::uuid;
  SELECT * INTO e FROM commander_tournament_entries WHERE id = op;
  PERFORM pg_temp.check(FOUND AND e.tournament_id = '30000000-0000-4000-8000-000000000001', 'entry written under the operation id');
  PERFORM pg_temp.check(e.status = 'registered' AND e.registration_method = 'app' AND e.payment_method = 'card', 'entry status, method');
  PERFORM pg_temp.check(e.metadata->>'member_id' = mid::text AND e.metadata ? 'cage_registered_at', 'entry carries the member card');
  PERFORM pg_temp.check(e.total_invested = 120, 'entry total_invested from trigger');
  PERFORM pg_temp.check(e.cashier_staff_id = '90000000-0000-4000-8000-000000000001', 'entry cashier attribution');
  SELECT * INTO tx FROM commander_cash_transactions WHERE idempotency_key = 'cashier:1:bundle_buyin_' || op;
  PERFORM pg_temp.check(FOUND AND tx.type = 'buy_in' AND tx.amount = 120 AND tx.payment_method = 'card'
    AND tx.tournament_id = e.tournament_id AND tx.processed_by = '90000000-0000-4000-8000-000000000001', 'buy-in cash row');
  PERFORM pg_temp.check(tx.notes = 'Tournament: Nightly Deep Stack (Buy-In: $100, Fee: $20) (ID: ' || op || ')', 'buy-in note matches the cage format: ' || tx.notes);
  PERFORM pg_temp.check((SELECT current_entries FROM commander_tournaments WHERE id = e.tournament_id) = 1, 'tournament entry count updated');
  PERFORM pg_temp.check((SELECT sum(amount) FROM commander_cash_transactions WHERE idempotency_key IN
    ('cashier:1:enroll_' || op, 'cashier:1:bundle_buyin_' || op)) = 240, 'tournament bundle reconciles to 240');

  r2 := pg_temp.bundle('event', op, '{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-000000000001","price":120}', 120, 'card');
  PERFORM pg_temp.check((r2->>'replayed')::boolean AND (r2#>>'{addon,replayed}')::boolean, 'tournament retry replays both parts');
  PERFORM pg_temp.check((SELECT count(*) FROM commander_tournament_entries WHERE tournament_id = '30000000-0000-4000-8000-000000000001') = 1, 'retry added no entry');
  PERFORM pg_temp.check((SELECT count(*) FROM commander_cash_transactions WHERE idempotency_key LIKE '%' || op::text) = 2, 'retry added no ledger rows');

  BEGIN
    PERFORM pg_temp.bundle('event', op, '{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-000000000004","price":60}', 120, 'card');
    RAISE EXCEPTION 'FAILED: same key for a different tournament was accepted';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL; END;
END $$;

-- 4. A failure in the tournament part rolls the membership back.
DO $$
DECLARE
  cases jsonb := '[
    {"tag":"closed","addon":{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-000000000002","price":120}},
    {"tag":"otherclub","addon":{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-000000000003","price":120}},
    {"tag":"wrongprice","addon":{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-000000000001","price":100}},
    {"tag":"missing","addon":{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-0000000000ff","price":120}},
    {"tag":"badkind","addon":{"kind":"dinner","price":10}},
    {"tag":"badprice","addon":{"kind":"seat_time","minutes":60,"price":"12.345"}}
  ]';
  c jsonb; op uuid;
BEGIN
  FOR c IN SELECT * FROM jsonb_array_elements(cases) LOOP
    op := gen_random_uuid();
    BEGIN
      PERFORM pg_temp.bundle(c->>'tag', op, c->'addon');
      RAISE EXCEPTION 'FAILED: % was accepted', c->>'tag';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
    PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM commander_members WHERE email = (c->>'tag') || '@example.com'), 'no member after ' || (c->>'tag'));
    PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM commander_cash_transactions WHERE idempotency_key LIKE '%' || op::text), 'no ledger rows after ' || (c->>'tag'));
  END LOOP;

  -- Last seat: the first buyer gets it, the second bundle is refused whole.
  PERFORM pg_temp.bundle('lastseat', gen_random_uuid(), '{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-000000000004","price":60}');
  op := gen_random_uuid();
  BEGIN
    PERFORM pg_temp.bundle('toolate', op, '{"kind":"tournament","tournament_id":"30000000-0000-4000-8000-000000000004","price":60}');
    RAISE EXCEPTION 'FAILED: full tournament accepted a bundle';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
  PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM commander_members WHERE email = 'toolate@example.com'), 'no member after full tournament');

  -- A comp membership cannot be bundled.
  BEGIN
    PERFORM public.commander_enroll_member_bundle(1, pg_temp.member('comp') || '{"comp_membership":true,"comp_reason":"x","comp_approved_by":"90000000-0000-4000-8000-000000000001"}',
      '20000000-0000-4000-8000-000000000005', 0, 'comp', '90000000-0000-4000-8000-000000000001', 'Cage One', gen_random_uuid(),
      DATE '2026-12-13', 'America/Chicago', '{"kind":"seat_time","minutes":180,"price":30}');
    RAISE EXCEPTION 'FAILED: comp bundle accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;

  -- A key already used by a plain enrollment cannot be replayed as a bundle (no second charge).
  op := gen_random_uuid();
  PERFORM public.commander_enroll_member_with_payment(1, pg_temp.member('plain'), '20000000-0000-4000-8000-000000000005', 120, 'cash',
    '90000000-0000-4000-8000-000000000001', 'Cage One', op, DATE '2026-12-13', 'America/Chicago');
  BEGIN
    PERFORM pg_temp.bundle('plain', op, '{"kind":"seat_time","minutes":180,"price":30}');
    RAISE EXCEPTION 'FAILED: plain enrollment key replayed as a bundle';
  EXCEPTION WHEN SQLSTATE '23505' THEN NULL; END;
  PERFORM pg_temp.check((SELECT count(*) FROM commander_cash_transactions WHERE idempotency_key LIKE '%' || op::text) = 1, 'plain enrollment keeps one ledger row');
END $$;

-- 5. Grants, definer, search_path, and the live-proof predicate.
DO $$
DECLARE f oid := to_regprocedure('public.commander_enroll_member_bundle(bigint,jsonb,uuid,numeric,text,uuid,text,uuid,date,text,jsonb)');
BEGIN
  PERFORM pg_temp.check(f IS NOT NULL, 'function installed');
  PERFORM pg_temp.check((SELECT prosecdef FROM pg_proc WHERE oid = f), 'SECURITY DEFINER');
  PERFORM pg_temp.check((SELECT proconfig FROM pg_proc WHERE oid = f) = ARRAY['search_path=pg_catalog, public'], 'explicit search_path');
  PERFORM pg_temp.check(NOT has_function_privilege('anon', f, 'EXECUTE'), 'anon cannot execute');
  PERFORM pg_temp.check(NOT has_function_privilege('authenticated', f, 'EXECUTE'), 'authenticated cannot execute');
  PERFORM pg_temp.check(NOT has_function_privilege('public', f, 'EXECUTE'), 'public cannot execute');
  PERFORM pg_temp.check(has_function_privilege('service_role', f, 'EXECUTE'), 'service_role can execute');
END $$;

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', r);
    BEGIN
      PERFORM public.commander_enroll_member_bundle(1, '{}'::jsonb, gen_random_uuid(), 1, 'cash', gen_random_uuid(), r, gen_random_uuid(),
        DATE '2026-12-13', 'America/Chicago', '{"kind":"seat_time","minutes":60,"price":12}');
      RAISE EXCEPTION 'FAILED: % executed commander_enroll_member_bundle', r;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    RESET ROLE;
  END LOOP;
END $$;
