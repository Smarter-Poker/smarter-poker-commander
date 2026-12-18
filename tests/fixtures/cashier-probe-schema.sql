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
  ADD COLUMN test_batch text, ADD COLUMN user_id uuid;
ALTER TABLE public.commander_venue_settings
  ADD COLUMN desk_customization jsonb DEFAULT '{}', ADD COLUMN sms_notifications_enabled boolean,
  ADD COLUMN push_notifications_enabled boolean, ADD COLUMN hard_stop_enabled boolean;
ALTER TABLE public.commander_day_closes ADD COLUMN id uuid DEFAULT gen_random_uuid();
ALTER TABLE public.commander_membership_plans
  ALTER COLUMN id SET DEFAULT gen_random_uuid(), ADD COLUMN guest_passes_per_month integer DEFAULT 0;
ALTER TABLE public.commander_table_sessions ADD COLUMN table_number integer, ADD COLUMN status text;
ALTER TABLE public.commander_cash_transactions
  ADD COLUMN table_number integer, ADD COLUMN seat_number integer, ADD COLUMN tournament_id uuid,
  ADD CONSTRAINT commander_cash_transactions_type_check
    CHECK (type IN ('buy_in','cash_out','add_on','time_purchase','membership','void')),
  ADD CONSTRAINT commander_cash_transactions_payment_method_check
    CHECK (payment_method IN ('cash','card','credit','comp','chips','transfer','marker','other'));

CREATE TABLE public.commander_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer REFERENCES public.poker_venues, table_number integer NOT NULL,
  table_name text, max_seats integer, status text CHECK (status IN ('available','in_use','reserved','maintenance')), mode text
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
  status text, settings jsonb
);
CREATE TABLE public.commander_tournament_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid REFERENCES public.commander_tournaments,
  status text, metadata jsonb
);
CREATE TABLE public.commander_staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer REFERENCES public.poker_venues, role text,
  display_name text, is_active boolean, user_id uuid, linked_user_id uuid, permissions jsonb, pin_updated_at timestamptz
);
CREATE TABLE public.commander_games (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer);
CREATE TABLE public.commander_subscriptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer);
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
REVOKE ALL ON public.commander_card_time_receipts, public.commander_cashier_memberships FROM service_role;
GRANT SELECT ON public.commander_card_time_receipts TO service_role;
