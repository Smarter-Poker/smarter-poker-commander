-- Base schema fixture for scripts/ci/test-cashier-settlement.sh (2026-12-12).
-- Matches the exact pre-migration production table shapes expected by:
--   - 20261211001000_commander_card_time_receipts.sql
--   - 20261211004000_commander_prepaid_cash_settlement.sql
--   - 20261211010000_commander_membership_cash_settlement.sql
\set ON_ERROR_STOP 1

CREATE TABLE public.commander_members (
  id uuid PRIMARY KEY,
  venue_id integer NOT NULL,
  member_number text,
  first_name text NOT NULL DEFAULT 'Test',
  last_name text NOT NULL DEFAULT 'Player',
  time_balance_minutes integer NOT NULL DEFAULT 0,
  membership_tier text NOT NULL DEFAULT 'daily',
  membership_status text NOT NULL DEFAULT 'active',
  membership_expires timestamptz,
  last_edited_by_staff_id uuid,
  last_edited_by text,
  last_edited_at timestamptz,
  updated_at timestamptz DEFAULT now(),
  notes text,
  CONSTRAINT chk_membership_tier CHECK (membership_tier IN ('standard','gold','platinum','vip','daily','weekly','monthly','yearly'))
);

CREATE TABLE public.commander_venue_settings (
  venue_id bigint PRIMARY KEY,
  room_open boolean DEFAULT true,
  time_billing_rate numeric,
  bulk_time_packages jsonb DEFAULT '[]'::jsonb
);

CREATE TABLE public.commander_day_closes (
  venue_id bigint NOT NULL,
  close_date date NOT NULL
);

CREATE TABLE public.commander_cash_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id bigint NOT NULL,
  session_id uuid,
  player_name text NOT NULL,
  type text NOT NULL,
  amount numeric(10,2) NOT NULL,
  chip_count numeric,
  payment_method text,
  processed_by uuid,
  notes text,
  idempotency_key text UNIQUE,
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.commander_membership_plans (
  id uuid PRIMARY KEY,
  venue_id integer NOT NULL,
  name text NOT NULL,
  tier text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  price_daily numeric,
  price_weekly numeric,
  price_monthly numeric,
  price_yearly numeric
);

GRANT ALL ON public.commander_members,
             public.commander_venue_settings,
             public.commander_day_closes,
             public.commander_cash_transactions,
             public.commander_membership_plans
  TO service_role;

-- Seed two venues (venue 1 and venue 2), members, pricing settings, and plans.
INSERT INTO public.commander_venue_settings (venue_id, room_open, time_billing_rate, bulk_time_packages)
VALUES
  (1, true, 12, '[{"hours": 3, "price": 30}, {"hours": 10, "price": 90}]'::jsonb),
  (2, true, 15, '[]'::jsonb);

INSERT INTO public.commander_members (
  id, venue_id, member_number, first_name, last_name,
  time_balance_minutes, membership_tier, membership_status, membership_expires
)
VALUES
  ('10000000-0000-4000-8000-000000000001', 1, 'CARD-1001', 'Alex', 'Rivera', 0, 'daily', 'active', '2026-12-01T12:30:00Z'),
  ('10000000-0000-4000-8000-000000000002', 2, 'CARD-2001', 'Morgan', 'Vance', 0, 'daily', 'active', '2026-12-01T12:30:00Z'),
  ('10000000-0000-4000-8000-000000000003', 1, 'CARD-1003', 'Casey', 'Suspended', 0, 'daily', 'suspended', '2026-12-01T12:30:00Z');

INSERT INTO public.commander_membership_plans (
  id, venue_id, name, tier, is_active, price_daily, price_weekly, price_monthly, price_yearly
)
VALUES
  ('20000000-0000-4000-8000-000000000001', 1, 'Week Pass', 'weekly', true, NULL, 25, NULL, NULL),
  ('20000000-0000-4000-8000-000000000002', 2, 'Venue 2 Weekly', 'weekly', true, NULL, 25, NULL, NULL),
  ('20000000-0000-4000-8000-000000000003', 1, 'Regulars Club', 'regulars', true, NULL, 10, 40, NULL),
  ('20000000-0000-4000-8000-000000000004', 1, 'Inactive Promo', 'monthly', false, NULL, NULL, 50, NULL);

CREATE TABLE public.commander_table_sessions (
  id uuid PRIMARY KEY, venue_id bigint NOT NULL, member_id uuid
);
