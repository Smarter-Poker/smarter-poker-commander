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
--     can sign in as it; the probe signs its own in-process session for it.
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

SELECT v.id AS "CASHIER_PROBE_VENUE_ID",
  (SELECT m.id FROM public.commander_members m WHERE m.venue_id = v.id AND m.member_number = 'CSBX-1') AS "CASHIER_PROBE_MEMBER_ID",
  (SELECT t.id FROM public.commander_tournaments t WHERE t.venue_id = v.id AND t.settings->>'cashier_probe' = 'true' ORDER BY t.id LIMIT 1) AS "CASHIER_PROBE_TOURNAMENT_ID",
  (SELECT s.id FROM public.commander_staff s WHERE s.venue_id = v.id AND s.display_name = 'Cashier Probe' ORDER BY s.id LIMIT 1) AS "CASHIER_PROBE_STAFF_ID",
  v.is_sandbox, v.is_active, v.is_suppressed
FROM public.poker_venues v WHERE v.source = 'cashier_sandbox_probe';
COMMIT;
