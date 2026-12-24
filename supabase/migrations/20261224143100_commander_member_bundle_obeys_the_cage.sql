-- @live-proof: (SELECT strpos(pg_get_functiondef(p.oid), 'commander_member_cash_tag') > 0 AND strpos(pg_get_functiondef(p.oid), 'commander_self_exclusions') > 0 AND strpos(pg_get_functiondef(p.oid), '''judged''') > 0 AND p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.commander_enroll_member_bundle(bigint,jsonb,uuid,numeric,text,uuid,text,uuid,date,text,jsonb)')) AND has_function_privilege('service_role','public.commander_enroll_member_bundle(bigint,jsonb,uuid,numeric,text,uuid,text,uuid,date,text,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.commander_enroll_member_bundle(bigint,jsonb,uuid,numeric,text,uuid,text,uuid,date,text,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.commander_enroll_member_bundle(bigint,jsonb,uuid,numeric,text,uuid,text,uuid,date,text,jsonb)','EXECUTE')
-- The membership bundle obeys today's cage rules (2026-12-24).
--
-- commander_enroll_member_bundle was installed on 2026-12-14, before the cage
-- learned most of its rules, and no screen has ever called it. Replaced here,
-- before the first sale, so that in one transaction it also:
--   - takes a paused event, and refuses when the clock moved after late
--     registration was judged;
--   - refuses while alternates wait;
--   - ties the buy-in row to the new member and gives it the buy-in's own key;
--   - refuses cash on an expired ID, and a banned, suspended or self-excluded
--     person;
--   - says so when a repeated sale was cancelled in between.
-- The cashier's drawer is set by the table's own trigger on every row.
-- Signature, security and grants are unchanged. No row is touched.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.commander_enroll_member_bundle(
  p_venue bigint,
  p_member jsonb,
  p_plan uuid,
  p_price numeric,
  p_method text,
  p_actor uuid,
  p_actor_name text,
  p_operation uuid,
  p_day date,
  p_timezone text,
  p_addon jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_kind text;
  v_bundle_key text;
  v_buyin_key text;
  v_addon_price numeric;
  v_minutes integer;
  v_tournament_id uuid;
  v_enroll jsonb;
  v_addon jsonb;
  v_member jsonb;
  v_member_id uuid;
  v_enroll_replayed boolean;
  v_addon_replayed boolean;
  v_player_name text;
  v_total numeric;
  v_live integer;
  v_staff uuid;
  v_user_id uuid;
  v_phone text;
  v_tag text;
  t public.commander_tournaments%rowtype;
  e public.commander_tournament_entries%rowtype;
  tx public.commander_cash_transactions%rowtype;
BEGIN
  IF p_venue IS NULL OR p_operation IS NULL OR p_actor IS NULL OR p_addon IS NULL
     OR jsonb_typeof(p_addon) <> 'object' OR nullif(trim(coalesce(p_method, '')), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Bundle Checkout';
  END IF;
  v_kind := lower(trim(coalesce(p_addon->>'kind', '')));
  IF v_kind NOT IN ('seat_time', 'tournament') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Bundle Checkout';
  END IF;
  IF lower(trim(coalesce(p_member->>'comp_membership', ''))) IN ('true', '1', 't') OR lower(trim(p_method)) = 'comp' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A Comp Membership Cannot Be Bundled';
  END IF;
  IF coalesce(p_addon->>'price', '') !~ '^[0-9]{1,7}(\.[0-9]{1,2})?$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Bundle Checkout';
  END IF;
  v_addon_price := (p_addon->>'price')::numeric;
  IF v_addon_price <= 0 OR v_addon_price > 1000000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Bundle Checkout';
  END IF;

  v_bundle_key := 'cashier:' || p_venue || ':bundle_' || p_operation;
  -- The one key a buy-in row has, whoever writes it (tournamentRefunds.js reads it).
  v_buyin_key := 'tournament_register:' || p_operation;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_bundle_key, 0));

  -- 1. Membership: the existing paid enrollment, unchanged.
  v_enroll := public.commander_enroll_member_with_payment(
    p_venue, p_member, p_plan, p_price, p_method, p_actor, p_actor_name, p_operation, p_day, p_timezone
  );
  v_enroll_replayed := coalesce((v_enroll->>'replayed')::boolean, false);
  v_member_id := (v_enroll->>'member_id')::uuid;
  v_member := v_enroll->'member';
  v_player_name := trim(concat_ws(' ', v_member->>'first_name', v_member->>'last_name'));

  -- A repeat of a sale that is already recorded is answered below, not judged again.
  IF NOT v_enroll_replayed THEN
    -- Expired-ID stop (expiredIdStop.js): the enrollment PIN approved the
    -- member, not Title 31 cash on an expired ID. The Cashier takes that cash
    -- with its own recorded manager override.
    IF lower(trim(p_method)) = 'cash'
       AND (v_member->>'id_expiry')::date < timezone(p_timezone, now())::date THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'This ID Is Expired. Sell The Membership Alone, Then Take The Rest At The Cashier.';
    END IF;

    -- Banned, suspended or self-excluded under any card that is this person:
    -- same account anywhere, or same email or phone at this club.
    v_user_id := nullif(v_member->>'user_id', '')::uuid;
    v_phone := right(regexp_replace(coalesce(p_member->>'phone', ''), '\D', '', 'g'), 10);
    IF EXISTS (
      WITH person AS (
        SELECT m.id, m.user_id, m.venue_id, m.membership_status FROM public.commander_members m
          WHERE m.user_id = v_user_id AND m.id <> v_member_id
        UNION
        SELECT m.id, m.user_id, m.venue_id, m.membership_status FROM public.commander_members m
          WHERE m.venue_id = p_venue AND m.id <> v_member_id
            AND (lower(trim(m.email)) = lower(trim(v_member->>'email'))
              OR (length(v_phone) = 10 AND right(regexp_replace(coalesce(m.phone, ''), '\D', '', 'g'), 10) = v_phone))
      ), ids AS (
        SELECT v_user_id AS id UNION SELECT p.id FROM person p UNION SELECT p.user_id FROM person p
      )
      SELECT 1 FROM person p
        WHERE p.venue_id = p_venue AND p.membership_status IN ('banned', 'suspended', 'self_excluded')
      UNION ALL
      SELECT 1 FROM public.commander_self_exclusions x JOIN ids ON ids.id IN (x.player_id, x.member_id)
        WHERE x.lifted_at IS NULL
          AND lower(coalesce(x.exclusion_status, 'active')) NOT IN ('lifted', 'expired', 'cancelled')
          AND (x.expires_at IS NULL OR x.expires_at > now())
          AND (lower(trim(coalesce(x.scope, ''))) IN ('network', 'global', 'all') OR x.venue_id = p_venue)
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Cannot Enroll A Banned, Suspended, Or Self-Excluded Player';
    END IF;
  END IF;

  IF v_kind = 'seat_time' THEN
    IF coalesce(p_addon->>'minutes', '') !~ '^[0-9]{1,6}$' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Bundle Checkout';
    END IF;
    v_minutes := (p_addon->>'minutes')::integer;
    -- 2a. First seat time: the existing prepaid card-time sale, unchanged.
    v_addon := public.commander_purchase_card_time(
      p_venue, v_member_id, v_minutes, v_addon_price, p_method, p_actor, p_actor_name, p_operation, p_day
    );
    v_addon_replayed := coalesce((v_addon->>'replayed')::boolean, false);
    v_addon := v_addon || jsonb_build_object('kind', 'seat_time', 'minutes', v_minutes, 'price', v_addon_price);
  ELSE
    IF coalesce(p_addon->>'tournament_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Bundle Checkout';
    END IF;
    v_tournament_id := (p_addon->>'tournament_id')::uuid;

    SELECT * INTO e FROM public.commander_tournament_entries WHERE id = p_operation;
    IF FOUND THEN
      -- 2b (replay). The entry and its cash row must be this bundle's.
      SELECT * INTO tx FROM public.commander_cash_transactions
        WHERE venue_id = p_venue AND idempotency_key = v_buyin_key;
      IF NOT FOUND OR e.tournament_id IS DISTINCT FROM v_tournament_id
         OR (e.metadata->>'member_id') IS DISTINCT FROM v_member_id::text
         OR tx.tournament_id IS DISTINCT FROM v_tournament_id OR tx.type IS DISTINCT FROM 'buy_in'
         OR tx.amount IS DISTINCT FROM v_addon_price OR tx.payment_method IS DISTINCT FROM p_method
         OR tx.processed_by IS DISTINCT FROM p_actor THEN
        RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'The Purchase Key Belongs To Another Transaction';
      END IF;
      IF e.status = 'cancelled' OR tx.voided_at IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'This Registration Was Cancelled After It Was Sold';
      END IF;
      SELECT * INTO t FROM public.commander_tournaments WHERE id = v_tournament_id;
      v_addon_replayed := true;
    ELSE
      IF EXISTS (SELECT 1 FROM public.commander_cash_transactions WHERE idempotency_key = v_buyin_key) THEN
        RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'The Purchase Key Belongs To Another Transaction';
      END IF;
      -- 2b. Open tournament entry. registerPlayerForTournament has run every
      -- cage gate. The facts are checked again here under the tournament lock.
      SELECT * INTO t FROM public.commander_tournaments WHERE id = v_tournament_id FOR UPDATE;
      IF NOT FOUND OR t.venue_id IS NULL OR t.venue_id::bigint <> p_venue THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tournament Not Found At This Club';
      END IF;
      IF t.status NOT IN ('scheduled', 'registration', 'running', 'paused')
         OR (t.status IN ('running', 'paused') AND t.late_reg_open IS FALSE) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Registration Is Closed';
      END IF;
      -- The playing level decides late registration, and registrationWindow.js is
      -- the one reader of the blind structure. The caller names the clock it
      -- judged; if that moved before this lock, nothing is sold.
      IF jsonb_build_object('status', t.status, 'current_level', t.current_level,
           'late_registration_levels', t.late_registration_levels, 'late_reg_open', t.late_reg_open)
         IS DISTINCT FROM p_addon->'judged' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The Tournament Just Changed. Check It And Try Again.';
      END IF;
      v_total := coalesce(t.buyin_amount, 0) + coalesce(t.buyin_fee, 0);
      IF v_total <= 0 OR v_total IS DISTINCT FROM v_addon_price THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tournament Buy-In Changed. Refresh Pricing.';
      END IF;
      IF t.max_entries IS NOT NULL THEN
        SELECT count(*) INTO v_live FROM public.commander_tournament_entries
          WHERE tournament_id = t.id AND status IN ('registered', 'seated', 'active', 'bagged');
        IF v_live >= t.max_entries THEN
          RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tournament Is Full';
        END IF;
      END IF;
      -- A new buy-in never passes a player who is already waiting.
      IF EXISTS (SELECT 1 FROM public.commander_tournament_entries WHERE tournament_id = t.id AND status = 'alternate') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Alternates Are Waiting For Seats';
      END IF;
      SELECT s.id INTO v_staff FROM public.commander_staff s WHERE s.id = p_actor;

      INSERT INTO public.commander_tournament_entries (
        id, tournament_id, player_id, player_name, player_phone, registration_method,
        status, cashier_staff_id, payment_method, metadata
      ) VALUES (
        p_operation,
        t.id,
        nullif(v_member->>'user_id', '')::uuid,
        nullif(v_player_name, ''),
        nullif(trim(coalesce(v_member->>'phone', '')), ''),
        'app',
        'registered',
        v_staff,
        p_method,
        jsonb_build_object(
          'cage_registered_at', now(),
          'member_id', v_member_id,
          'bundle_operation', p_operation
        )
      )
      RETURNING * INTO e;

      -- The member tag goes first: readers anchor on the closing "(ID: <entry>)".
      v_tag := public.commander_member_cash_tag(p_venue::integer, v_member_id::text, e.player_id);
      IF coalesce(v_tag, '') = '' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The Buy-In Could Not Be Tied To The New Member';
      END IF;

      INSERT INTO public.commander_cash_transactions (
        venue_id, tournament_id, player_name, type, amount, payment_method, processed_by, notes, idempotency_key
      ) VALUES (
        t.venue_id,
        t.id,
        coalesce(nullif(v_player_name, ''), 'Unknown Player'),
        'buy_in',
        v_total,
        p_method,
        p_actor,
        v_tag || ' ' || format('Tournament: %s (Buy-In: $%s, Fee: $%s) (ID: %s)',
          coalesce(nullif(t.name, ''), 'Tournament'), coalesce(t.buyin_amount, 0), coalesce(t.buyin_fee, 0), e.id),
        v_buyin_key
      )
      RETURNING * INTO tx;
      v_addon_replayed := false;
    END IF;
    v_addon := jsonb_build_object(
      'kind', 'tournament',
      'price', v_addon_price,
      'entry', to_jsonb(e),
      'transaction', to_jsonb(tx),
      'tournament', jsonb_build_object(
        'id', t.id, 'name', t.name, 'buyin_amount', t.buyin_amount, 'buyin_fee', t.buyin_fee,
        'starting_chips', t.starting_chips, 'scheduled_start', t.scheduled_start, 'flight_label', t.flight_label
      ),
      'replayed', v_addon_replayed
    );
  END IF;

  IF v_enroll_replayed IS DISTINCT FROM v_addon_replayed THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'The Purchase Key Belongs To Another Transaction';
  END IF;

  RETURN v_enroll || jsonb_build_object('bundle', true, 'addon', v_addon, 'replayed', v_enroll_replayed);
END $$;

REVOKE ALL ON FUNCTION public.commander_enroll_member_bundle(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_enroll_member_bundle(bigint, jsonb, uuid, numeric, text, uuid, text, uuid, date, text, jsonb) TO service_role;
COMMIT;
