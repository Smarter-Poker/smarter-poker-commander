-- Isolated production-shaped tables for the seeding adoption functions; no production connection.
CREATE TABLE public.commander_freerolls (id uuid PRIMARY KEY, venue_id integer NOT NULL, status text NOT NULL DEFAULT 'qualifying', settings jsonb NOT NULL DEFAULT '{}');
CREATE TABLE public.commander_freeroll_qualifications (
  id uuid PRIMARY KEY, freeroll_id uuid NOT NULL REFERENCES public.commander_freerolls, player_id uuid, player_name text,
  starting_chips integer DEFAULT 0, bonus_chips integer DEFAULT 0, bagged_chips integer, tier_label text,
  dealer_addon_paid boolean DEFAULT false, seat_draw_table integer, seat_draw_seat integer, seeded_entry_id uuid,
  is_qualified boolean DEFAULT true, is_alternate boolean DEFAULT false, seat_priority integer, updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_tournaments (id uuid PRIMARY KEY, venue_id integer NOT NULL, status text DEFAULT 'scheduled', max_entries integer, settings jsonb NOT NULL DEFAULT '{}');
CREATE TABLE public.commander_tournament_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid REFERENCES public.commander_tournaments,
  player_id uuid, player_name text, current_chips integer, status text NOT NULL, registration_method text,
  registered_at timestamptz, addon_taken boolean DEFAULT false, total_invested numeric DEFAULT 0,
  table_number integer, seat_number integer, payment_method text, cancelled_at timestamptz, notes text, metadata jsonb DEFAULT '{}'
);
CREATE UNIQUE INDEX uq_commander_entries_live_seat ON public.commander_tournament_entries (tournament_id, table_number, seat_number)
  WHERE status IN ('registered', 'seated', 'active') AND table_number IS NOT NULL AND seat_number IS NOT NULL;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO service_role;

INSERT INTO public.commander_freerolls (id, venue_id) VALUES ('f0000000-0000-4000-8000-000000000001', 1);
INSERT INTO public.commander_tournaments (id, venue_id) VALUES ('70000000-0000-4000-8000-000000000001', 1);
-- Players: P1 registered (waiting), P2 already playing, P3 not entered.
INSERT INTO public.commander_tournament_entries (id, tournament_id, player_id, player_name, current_chips, status, table_number, seat_number) VALUES
  ('e0000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'P1', 10000, 'registered', NULL, NULL),
  ('e0000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'P2', 23456, 'active', 4, 7);
INSERT INTO public.commander_freeroll_qualifications (id, freeroll_id, player_id, player_name, starting_chips, bonus_chips, seat_draw_table, seat_draw_seat) VALUES
  ('90000000-0000-4000-8000-000000000001', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'P1', 20000, 5000, 2, 3),
  ('90000000-0000-4000-8000-000000000002', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'P2', 20000, 0, 1, 1),
  ('90000000-0000-4000-8000-000000000003', 'f0000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000003', 'P3', 20000, 0, 1, 2);
