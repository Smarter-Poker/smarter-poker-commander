-- CASHIER SANDBOX PROVISIONING (2026-12-18)
--
-- NOT a migration and never run by CI. Run once against production by an
-- operator the owner authorized. It gives the hourly cashier probe
-- (/api/internal/cashier-probe) a room of its own: the floor sandbox refuses
-- money and tournaments, and a venue with history can never become a sandbox.
--
-- Idempotent: a re-run finds the venue by its marker and adds what is missing.
-- It creates, in one transaction:
--   - one venue, is_sandbox, hidden from every directory (inactive, suppressed,
--     unclaimed), no subscription and no Stripe ids;
--   - one member card with no player account, no phone, no time, no comps;
--   - one tournament that never starts (2099), buy-in 10 + 1;
--   - one commander_staff row, role manager, with NO account and NO PIN. Nobody
--     can sign in as it; the probe signs its own in-process session for it;
--   - what the cage operations need: a settings row with a time rate, one
--     membership plan, table 1, one inactive dealer with a finished rotation.
--     An existing sandbox gets these from extend-cashier-sandbox.sql.
-- It prints the four values the Commander Vercel project needs. They are row
-- ids, not secrets.
BEGIN;
SET LOCAL lock_timeout = '2s';

INSERT INTO public.poker_venues (name, city, state, country, venue_type, is_active, is_claimed, is_suppressed,
    commander_enabled, commander_tier, commander_activated_at, source, is_sandbox)
SELECT 'Commander Cashier Sandbox (Never A Real Room)', '', '', 'US', 'poker_room', false, false, true,
    true, 'club', now(), 'cashier_sandbox_probe', true
WHERE NOT EXISTS (SELECT 1 FROM public.poker_venues WHERE source = 'cashier_sandbox_probe');

INSERT INTO public.commander_members (venue_id, member_number, qr_code, first_name, last_name, member_type,
    membership_tier, membership_status, membership_active, time_balance_minutes, comp_balance, test_batch, notes)
SELECT v.id, 'CSBX-1', 'SANDBOX-CASHIER-1', 'Cashier', 'Probe', 'player', 'standard', 'active', true, 0, 0,
    'cashier-sandbox', 'Cashier probe card. Not a real person; holds no time or comps.'
FROM public.poker_venues v
WHERE v.source = 'cashier_sandbox_probe' AND v.is_sandbox
  AND NOT EXISTS (SELECT 1 FROM public.commander_members m WHERE m.venue_id = v.id AND m.member_number = 'CSBX-1');

INSERT INTO public.commander_tournaments (venue_id, name, tournament_type, buyin_amount, buyin_fee, starting_chips, scheduled_start, status, settings)
SELECT v.id, 'Cashier Probe Event (Never Starts)', 'freezeout', 10, 1, 1000, '2099-01-01T00:00:00Z', 'registration', '{"cashier_probe": true}'::jsonb
FROM public.poker_venues v
WHERE v.source = 'cashier_sandbox_probe' AND v.is_sandbox
  AND NOT EXISTS (SELECT 1 FROM public.commander_tournaments t WHERE t.venue_id = v.id AND t.settings->>'cashier_probe' = 'true');

INSERT INTO public.commander_staff (venue_id, role, display_name, is_active)
SELECT v.id, 'manager', 'Cashier Probe', true
FROM public.poker_venues v
WHERE v.source = 'cashier_sandbox_probe' AND v.is_sandbox
  AND NOT EXISTS (SELECT 1 FROM public.commander_staff s WHERE s.venue_id = v.id AND s.display_name = 'Cashier Probe');

-- What the cage operations of the probe need (2026-12-18): a settings row
-- with a time rate (Add Time, membership), a membership plan, and one finished
-- dealer rotation at table 1 (a table credit names the dealer before it). The
-- tournament marker is set last, in the same transaction: from then on the
-- probe treats a missing one of these as a failure, not as a skipped step.
-- The room stays closed and sends no texts or pushes; the dealer is inactive.
DO $extend$
DECLARE
  v_id integer;
  v_table uuid;
  v_dealer uuid;
BEGIN
  SELECT id INTO v_id FROM public.poker_venues WHERE source = 'cashier_sandbox_probe' AND is_sandbox;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'The cashier sandbox venue does not exist. Run provision-cashier-sandbox.sql instead.';
  END IF;

  INSERT INTO public.commander_venue_settings (venue_id, room_open, time_billing_rate,
      sms_notifications_enabled, push_notifications_enabled, hard_stop_enabled)
  SELECT v_id, false, 10, false, false, false
  WHERE NOT EXISTS (SELECT 1 FROM public.commander_venue_settings s WHERE s.venue_id = v_id);
  UPDATE public.commander_venue_settings SET time_billing_rate = 10
  WHERE venue_id = v_id AND NOT coalesce(time_billing_rate, 0) > 0;

  INSERT INTO public.commander_membership_plans (venue_id, name, tier, price_weekly, is_active)
  SELECT v_id, 'Cashier Probe Membership', 'weekly', 10, true
  WHERE NOT EXISTS (SELECT 1 FROM public.commander_membership_plans p
    WHERE p.venue_id = v_id AND p.name = 'Cashier Probe Membership');

  SELECT id INTO v_table FROM public.commander_tables WHERE venue_id = v_id AND table_number = 1;
  IF v_table IS NULL THEN
    INSERT INTO public.commander_tables (venue_id, table_number, table_name, max_seats, status, mode, is_sandbox)
    VALUES (v_id, 1, 'Cashier Probe Table', 9, 'available', 'inactive', true) RETURNING id INTO v_table;
  END IF;

  SELECT id INTO v_dealer FROM public.commander_dealers WHERE venue_id = v_id AND employee_id = 'CSBX-D1';
  IF v_dealer IS NULL THEN
    INSERT INTO public.commander_dealers (venue_id, name, employee_id, is_active, current_status, is_sandbox)
    VALUES (v_id, 'Cashier Probe Dealer', 'CSBX-D1', false, 'available', true) RETURNING id INTO v_dealer;
  END IF;

  INSERT INTO public.commander_dealer_rotations (venue_id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at)
  SELECT v_id, v_dealer, 'Cashier Probe Dealer', v_table, 1, '2026-12-18T00:00:00Z', '2026-12-18T00:30:00Z'
  WHERE NOT EXISTS (SELECT 1 FROM public.commander_dealer_rotations r
    WHERE r.venue_id = v_id AND r.table_number = 1 AND r.ended_at IS NOT NULL);

  -- 2026-12-22: the probe takes one paid rebuy and one paid add-on and
  -- retries each (the 12-17 replay regression). max_rebuys = 1 so a retry
  -- that is not recognised as a replay is refused, which is the failure the
  -- check exists to see; no rebuy window so the event never closes it.
  UPDATE public.commander_tournaments
  SET settings = coalesce(settings, '{}'::jsonb) || '{"cashier_probe_extended": true}'::jsonb,
      allows_rebuys = true, rebuy_amount = 10, rebuy_chips = 10000, max_rebuys = 1, rebuy_end_level = NULL,
      allows_addon = true, addon_amount = 5, addon_chips = 5000
  WHERE venue_id = v_id AND settings->>'cashier_probe' = 'true';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The cashier probe tournament does not exist. Run provision-cashier-sandbox.sql instead.';
  END IF;

  -- 2026-12-24: two tables of its own for the probe tournament, so the paid
  -- rebuy has a seat to find. Table 1 stays out of it: the table credit uses it.
  INSERT INTO public.commander_tables (venue_id, table_number, table_name, max_seats, status, mode, is_sandbox, tournament_id)
  SELECT v_id, n, 'Cashier Probe Tournament ' || n, 9, 'in_use', 'tournament', true, t.id
  FROM public.commander_tournaments t, unnest(array[2, 3]) n
  WHERE t.venue_id = v_id AND t.settings->>'cashier_probe' = 'true'
    AND NOT EXISTS (SELECT 1 FROM public.commander_tables x WHERE x.venue_id = v_id AND x.table_number = n);
END $extend$;

SELECT v.id AS "CASHIER_PROBE_VENUE_ID",
  (SELECT m.id FROM public.commander_members m WHERE m.venue_id = v.id AND m.member_number = 'CSBX-1') AS "CASHIER_PROBE_MEMBER_ID",
  (SELECT t.id FROM public.commander_tournaments t WHERE t.venue_id = v.id AND t.settings->>'cashier_probe' = 'true' ORDER BY t.id LIMIT 1) AS "CASHIER_PROBE_TOURNAMENT_ID",
  (SELECT s.id FROM public.commander_staff s WHERE s.venue_id = v.id AND s.display_name = 'Cashier Probe' ORDER BY s.id LIMIT 1) AS "CASHIER_PROBE_STAFF_ID",
  v.is_sandbox, v.is_active, v.is_suppressed
FROM public.poker_venues v WHERE v.source = 'cashier_sandbox_probe';
COMMIT;
