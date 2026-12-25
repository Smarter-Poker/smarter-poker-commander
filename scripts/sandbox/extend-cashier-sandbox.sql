-- CASHIER SANDBOX EXTENSION (2026-12-18)
--
-- NOT a migration and never run by CI against production. Run once, by an
-- operator the owner authorized, on the cashier sandbox that
-- provision-cashier-sandbox.sql already made. It adds only what the wider
-- cashier probe needs and changes no env value. Idempotent: a re-run adds
-- nothing. A new sandbox does not need it: the same block is in
-- provision-cashier-sandbox.sql (a unit test keeps the two identical).
BEGIN;
SET LOCAL lock_timeout = '2s';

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

SELECT v.id AS venue_id, s.time_billing_rate, s.room_open,
  (SELECT count(*) FROM public.commander_membership_plans p WHERE p.venue_id = v.id AND p.is_active) AS active_plans,
  (SELECT count(*) FROM public.commander_dealer_rotations r WHERE r.venue_id = v.id AND r.ended_at IS NOT NULL) AS finished_rotations,
  (SELECT t.settings->>'cashier_probe_extended' FROM public.commander_tournaments t
    WHERE t.venue_id = v.id AND t.settings->>'cashier_probe' = 'true' ORDER BY t.id LIMIT 1) AS extended,
  (SELECT t.allows_rebuys AND t.rebuy_amount > 0 AND t.max_rebuys = 1 AND t.allows_addon AND t.addon_amount > 0 FROM public.commander_tournaments t
    WHERE t.venue_id = v.id AND t.settings->>'cashier_probe' = 'true' ORDER BY t.id LIMIT 1) AS charges_ready
FROM public.poker_venues v LEFT JOIN public.commander_venue_settings s ON s.venue_id = v.id
WHERE v.source = 'cashier_sandbox_probe';
COMMIT;
