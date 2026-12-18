-- Isolated production-shaped tables for the member-tag functions; no production connection.
CREATE TABLE public.commander_members (
  id uuid PRIMARY KEY, venue_id integer NOT NULL, user_id uuid, membership_status text DEFAULT 'active'
);
CREATE TABLE public.commander_tournaments (
  id uuid PRIMARY KEY, venue_id integer NOT NULL, name text, status text NOT NULL,
  buyin_amount integer, buyin_fee integer, late_reg_open boolean
);
CREATE TABLE public.commander_tournament_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid REFERENCES public.commander_tournaments,
  player_id uuid, player_name text, player_phone text, registration_method text, status text NOT NULL,
  cashier_staff_id uuid, payment_method text, current_chips integer, metadata jsonb DEFAULT '{}',
  cancelled_at timestamptz, notes text, rebuy_count integer DEFAULT 0, addon_taken boolean DEFAULT false
);
CREATE TABLE public.commander_cash_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, tournament_id uuid, player_name text,
  table_number integer, type text, amount numeric(10,2), payment_method text, processed_by uuid, notes text,
  idempotency_key text UNIQUE, created_at timestamptz DEFAULT now()
);
-- The promotion payout body declares variables of these row types; its own
-- behaviour is proven in test-comps-and-promotions.sh.
CREATE TABLE public.commander_high_hands (id uuid PRIMARY KEY);
CREATE TABLE public.commander_promotion_awards (id uuid PRIMARY KEY);
GRANT SELECT, INSERT, UPDATE ON public.commander_members, public.commander_tournaments,
  public.commander_tournament_entries, public.commander_cash_transactions TO service_role;

-- Venue 1: member A (no account), member B (account U1), two members on account U2.
-- Venue 2: member C.
INSERT INTO public.commander_members (id, venue_id, user_id) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 1, NULL),
  ('aaaaaaaa-0000-4000-8000-000000000002', 1, '11111111-0000-4000-8000-000000000001'),
  ('aaaaaaaa-0000-4000-8000-000000000003', 1, '11111111-0000-4000-8000-000000000002'),
  ('aaaaaaaa-0000-4000-8000-000000000004', 1, '11111111-0000-4000-8000-000000000002'),
  ('cccccccc-0000-4000-8000-000000000001', 2, NULL);
INSERT INTO public.commander_tournaments VALUES
  ('22222222-0000-4000-8000-000000000001', 1, 'Nightly', 'running', 100, 20, true);
INSERT INTO public.commander_tournament_entries (id, tournament_id, player_id, player_name, status, metadata) VALUES
  ('33333333-0000-4000-8000-000000000001', '22222222-0000-4000-8000-000000000001', NULL, 'Ann', 'active', '{"member_id":"aaaaaaaa-0000-4000-8000-000000000001"}'),
  ('33333333-0000-4000-8000-000000000002', '22222222-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', 'Bob', 'active', '{}'),
  ('33333333-0000-4000-8000-000000000003', '22222222-0000-4000-8000-000000000001', NULL, 'Cy', 'active', '{"member_id":"cccccccc-0000-4000-8000-000000000001"}'),
  ('33333333-0000-4000-8000-000000000004', '22222222-0000-4000-8000-000000000001', NULL, 'Walk Up', 'active', '{}');
