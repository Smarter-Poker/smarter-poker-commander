-- Adds what the cashier probe touches to tests/fixtures/cashier-settlement-schema.sql
-- and its migrations (scripts/ci/test-cashier-probe.sh). The type and method
-- CHECKs are production's (scripts/ci/commander-check-constraints.json): a chip
-- fill or table credit must take the route's constraint-safe path here too.
\set ON_ERROR_STOP 1
CREATE TABLE public.poker_venues (
  id serial PRIMARY KEY, name text NOT NULL, city text, state text, country text, timezone text, venue_type text,
  is_active boolean, is_claimed boolean, is_suppressed boolean, commander_enabled boolean, commander_tier text,
  commander_activated_at timestamptz, source text
);
-- Venues 1 and 2 of the settlement fixture are real rooms.
INSERT INTO public.poker_venues (name, state, is_active) VALUES ('Club One', 'TX', true), ('Club Two', 'TX', true);

ALTER TABLE public.commander_members
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ADD COLUMN qr_code text, ADD COLUMN member_type text, ADD COLUMN membership_active boolean,
  ADD COLUMN membership_expires_at timestamptz, ADD COLUMN comp_balance numeric DEFAULT 0,
  ADD COLUMN test_batch text, ADD COLUMN user_id uuid,
  -- Read by the expired-ID stop on every Title 31 cash write (production: text, date).
  ADD COLUMN id_type text, ADD COLUMN id_expiry date;
ALTER TABLE public.commander_venue_settings
  ADD COLUMN desk_customization jsonb DEFAULT '{}', ADD COLUMN club_logo_url text, ADD COLUMN sms_notifications_enabled boolean,
  ADD COLUMN push_notifications_enabled boolean, ADD COLUMN hard_stop_enabled boolean,
  ADD COLUMN updated_at timestamptz, ADD COLUMN updated_by uuid;
ALTER TABLE public.commander_day_closes ADD COLUMN id uuid DEFAULT gen_random_uuid(), ADD COLUMN totals jsonb;
ALTER TABLE public.commander_membership_plans
  ALTER COLUMN id SET DEFAULT gen_random_uuid(), ADD COLUMN guest_passes_per_month integer DEFAULT 0;
ALTER TABLE public.commander_table_sessions ADD COLUMN table_number integer, ADD COLUMN status text;
ALTER TABLE public.commander_cash_transactions
  ALTER COLUMN venue_id TYPE integer, -- as in production; the drawer functions take an integer
  ADD COLUMN table_number integer, ADD COLUMN seat_number integer, ADD COLUMN tournament_id uuid,
  ADD CONSTRAINT commander_cash_transactions_type_check
    CHECK (type IN ('buy_in','cash_out','add_on','time_purchase','membership','void')),
  ADD CONSTRAINT commander_cash_transactions_payment_method_check
    CHECK (payment_method IN ('cash','card','credit','comp','chips','transfer','marker','other'));

CREATE TABLE public.commander_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer REFERENCES public.poker_venues, table_number integer NOT NULL,
  tournament_id uuid, table_name text, max_seats integer, status text CHECK (status IN ('available','in_use','reserved','maintenance')), mode text
);
CREATE TABLE public.commander_dealers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer REFERENCES public.poker_venues, name text NOT NULL,
  employee_id text, is_active boolean, current_status text
);
CREATE TABLE public.commander_dealer_rotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer REFERENCES public.poker_venues,
  dealer_id uuid REFERENCES public.commander_dealers, dealer_name text, table_id uuid REFERENCES public.commander_tables,
  table_number integer, started_at timestamptz DEFAULT now(), ended_at timestamptz
);
CREATE TABLE public.commander_tournaments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer REFERENCES public.poker_venues, name text,
  tournament_type text, buyin_amount numeric, buyin_fee numeric, starting_chips integer, scheduled_start timestamptz,
  status text, settings jsonb, parent_tournament_id uuid, rebuy_amount numeric, addon_amount numeric, bounty_amount numeric,
  guaranteed_pool numeric, actual_prizepool numeric, payout_structure jsonb, paying_places integer, final_payouts jsonb,
  leaderboard_id uuid, actual_start timestamptz, ended_at timestamptz,
  -- What the rebuy and add-on routes read (cashierProbeCharges.mjs, 2026-12-22).
  allows_rebuys boolean DEFAULT false, rebuy_chips integer, max_rebuys integer, rebuy_end_level integer,
  current_level integer DEFAULT 0, blind_structure jsonb, allows_addon boolean DEFAULT false, addon_chips integer,
  addon_at_break integer, day_end_chip_counts jsonb
);
-- The add-on's receipt for the room printer (2026-12-24), as production has it.
CREATE TABLE public.commander_print_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer NOT NULL, tournament_id uuid,
  job_type text NOT NULL CHECK (job_type IN ('seat_change','table_break','buyin','rebuy','addon','payout','chip_race','custom')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','printing','printed','voided')), title text,
  payload jsonb NOT NULL DEFAULT '{}', receipt_count integer NOT NULL DEFAULT 0, source text, table_number integer, created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(), claimed_at timestamptz, printed_at timestamptz, printed_by uuid, reprint_of uuid, error text
);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, display_name text);
-- The columns and the payout_status CHECK the payout and pay routes use, as in production.
CREATE TABLE public.commander_tournament_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid REFERENCES public.commander_tournaments,
  status text, metadata jsonb, player_id uuid REFERENCES public.profiles, player_name text, finish_position integer,
  rebuy_count integer DEFAULT 0, addon_taken boolean DEFAULT false, total_invested numeric, bounty_winnings numeric NOT NULL DEFAULT 0,
  payout_amount numeric, payout_position integer, payout_status text CHECK (payout_status IN ('paid','unpaid','voided')),
  paid_at timestamptz, paid_by uuid,
  -- What commander_txn_tournament_rebuy / _addon and commander_adopt_live_entry write.
  current_chips integer, table_number integer, seat_number integer, eliminated_at timestamptz, eliminated_by uuid, registered_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_member_comp_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, type text, amount numeric, created_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, staff_id uuid, user_id uuid, actor_type text, action text,
  action_category text, target_type text, target_id text, metadata jsonb, chain_seq bigint, entry_hash text,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer REFERENCES public.poker_venues, role text,
  display_name text, is_active boolean, user_id uuid, linked_user_id uuid, permissions jsonb, pin_updated_at timestamptz
);
CREATE TABLE public.commander_games (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer);
CREATE TABLE public.commander_subscriptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer);
CREATE TABLE public.commander_self_exclusions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid,
  member_id uuid,
  venue_id integer,
  exclusion_type text NOT NULL DEFAULT 'self_exclusion',
  exclusion_status text DEFAULT 'active',
  scope text NOT NULL DEFAULT 'venue',
  reason text,
  duration_days integer,
  expires_at timestamptz,
  lifted_at timestamptz,
  lifted_by uuid,
  acknowledged boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_spending_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id uuid,
  member_id uuid,
  daily_limit numeric,
  weekly_limit numeric,
  monthly_limit numeric,
  session_limit numeric,
  loss_limit numeric,
  session_duration_limit integer,
  time_limit_hours numeric,
  enabled boolean DEFAULT true,
  alerts_enabled boolean DEFAULT true,
  cooling_off_enabled boolean DEFAULT false,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_floor_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues,
  table_number integer NOT NULL DEFAULT 0,
  reason text NOT NULL,
  description text,
  priority text DEFAULT 'normal',
  status text DEFAULT 'pending',
  called_by text,
  responded_by uuid,
  responded_at timestamptz,
  resolved_at timestamptz,
  resolution text,
  urgent_alert_stage smallint NOT NULL DEFAULT 0,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_player_boxes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer NOT NULL REFERENCES public.poker_venues,
  member_id uuid,
  box_number text NOT NULL,
  holder_name text NOT NULL,
  deposit_balance_cents bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  opened_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, box_number)
);
CREATE TABLE public.commander_activity_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  table_number integer,
  member_id uuid,
  actor_id uuid,
  actor_name text,
  event_type text NOT NULL,
  message text NOT NULL,
  detail text,
  metadata jsonb,
  created_at timestamptz DEFAULT now()
);
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
REVOKE ALL ON public.commander_card_time_receipts, public.commander_cashier_memberships FROM service_role;
GRANT SELECT ON public.commander_card_time_receipts TO service_role;

-- public.fn_commander_record_tournament_payouts is installed by Club Arena
-- migration 20261210071238, which is not in this repository. This stand-in has
-- its documented semantics (docs/changelog/2026-12-10-desk-and-payout-writes-
-- use-the-atomic-functions.md; tests/unit/helpers/cmdRpcHarness.js recordPayouts):
-- under one lock, refuse a rise above the ceiling, else write all rows or none.
CREATE FUNCTION public.fn_commander_record_tournament_payouts(p_tournament_id uuid, p_rows jsonb, p_ceiling numeric)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_before numeric; v_after numeric; v_out jsonb;
BEGIN
  PERFORM 1 FROM public.commander_tournaments t WHERE t.id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE NOT EXISTS (SELECT 1 FROM public.commander_tournament_entries e
      WHERE e.tournament_id = p_tournament_id AND e.id::text = r->>'entry_id')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'entry_not_in_tournament');
  END IF;
  SELECT coalesce(sum(CASE WHEN e.status <> 'cancelled' THEN coalesce(e.payout_amount, 0) ELSE 0 END), 0),
         coalesce(sum(coalesce((r.value->>'payout_amount')::numeric, CASE WHEN e.status <> 'cancelled' THEN coalesce(e.payout_amount, 0) ELSE 0 END)), 0)
    INTO v_before, v_after
    FROM public.commander_tournament_entries e
    LEFT JOIN jsonb_array_elements(p_rows) r ON r.value->>'entry_id' = e.id::text
   WHERE e.tournament_id = p_tournament_id;
  IF v_after > v_before + 0.01 AND v_after > p_ceiling + 0.01 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'payouts_exceed_prize_pool', 'recorded_total', v_after, 'ceiling', p_ceiling);
  END IF;
  WITH w AS (
    UPDATE public.commander_tournament_entries e SET
      payout_amount = (r.value->>'payout_amount')::numeric,
      payout_position = CASE WHEN r.value ? 'payout_position' THEN (r.value->>'payout_position')::integer ELSE e.payout_position END,
      finish_position = CASE WHEN r.value ? 'finish_position' THEN (r.value->>'finish_position')::integer ELSE e.finish_position END,
      status = coalesce(r.value->>'status', e.status)
     FROM jsonb_array_elements(p_rows) r
    WHERE e.tournament_id = p_tournament_id AND r.value->>'entry_id' = e.id::text RETURNING e.*)
  SELECT jsonb_agg(to_jsonb(w)) INTO v_out FROM w;
  RETURN jsonb_build_object('ok', true, 'recorded_before', v_before, 'recorded_total', v_after, 'entries', v_out);
END;
$function$;
