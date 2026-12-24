-- Clean-room additions for scripts/ci/test-member-bundle-checkout.sh (2026-12-13).
-- Applied after tests/fixtures/cashier-settlement-schema.sql and the card-time /
-- membership settlement migrations. Tournament tables carry the live
-- production CHECK constraints, unique indexes and triggers that a cage
-- buy-in touches (copied from project kuklfnapbkmacvwxktbh on 2026-12-13).
\set ON_ERROR_STOP 1

CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY, email text, username text, display_name text, full_name text,
  first_name text, last_name text, avatar_url text, birthday date, birth_year integer,
  is_horse boolean DEFAULT false, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.poker_venues (id integer PRIMARY KEY, name text, commander_enabled boolean DEFAULT true);
INSERT INTO public.poker_venues (id, name) VALUES (1, 'Club One'), (2, 'Club Two') ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.commander_members
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS qr_code text,
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS date_of_birth date,
  ADD COLUMN IF NOT EXISTS id_type text,
  ADD COLUMN IF NOT EXISTS id_number text,
  ADD COLUMN IF NOT EXISTS id_state text,
  ADD COLUMN IF NOT EXISTS id_expiry date,
  ADD COLUMN IF NOT EXISTS photo_url text,
  ADD COLUMN IF NOT EXISTS address jsonb,
  ADD COLUMN IF NOT EXISTS membership_active boolean DEFAULT true,
  ADD COLUMN IF NOT EXISTS membership_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS member_type text DEFAULT 'player',
  ADD COLUMN IF NOT EXISTS user_id uuid,
  ADD COLUMN IF NOT EXISTS created_by uuid;
ALTER TABLE public.commander_venue_settings
  ADD COLUMN IF NOT EXISTS desk_customization jsonb DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

CREATE OR REPLACE FUNCTION public.fn_sms_number_is_suppressed(p_phone text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$ SELECT coalesce(trim(p_phone), '') = '+15550009999' $$;

CREATE TABLE public.commander_staff (id uuid PRIMARY KEY, venue_id integer, display_name text);
INSERT INTO public.commander_staff (id, venue_id, display_name)
VALUES ('90000000-0000-4000-8000-000000000001', 1, 'Cage One');

CREATE TABLE public.commander_tournaments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id integer,
  name text NOT NULL,
  tournament_type text NOT NULL DEFAULT 'freezeout',
  buyin_amount integer NOT NULL,
  buyin_fee integer DEFAULT 0,
  starting_chips integer NOT NULL DEFAULT 20000,
  scheduled_start timestamptz NOT NULL DEFAULT now(),
  max_entries integer,
  status text DEFAULT 'scheduled',
  current_entries integer DEFAULT 0,
  players_remaining integer DEFAULT 0,
  total_chips_in_play integer DEFAULT 0,
  average_stack integer DEFAULT 0,
  rebuy_amount integer,
  addon_amount integer,
  late_reg_open boolean DEFAULT false,
  late_registration_levels integer,
  current_level integer DEFAULT 0,
  flight_label text,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.commander_tournament_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid REFERENCES public.commander_tournaments(id) ON DELETE CASCADE,
  player_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  player_name text,
  player_phone text,
  registered_at timestamptz DEFAULT now(),
  registration_method text DEFAULT 'app'
    CONSTRAINT commander_tournament_entries_registration_method_check
    CHECK (registration_method = ANY (ARRAY['app','walk_in','online','transfer'])),
  table_number integer,
  seat_number integer,
  status text DEFAULT 'registered'
    CONSTRAINT commander_tournament_entries_status_check
    CHECK (status = ANY (ARRAY['registered','seated','active','eliminated','winner','bagged','alternate','cashed','cancelled'])),
  current_chips integer,
  rebuy_count integer DEFAULT 0,
  addon_taken boolean DEFAULT false,
  total_invested integer,
  metadata jsonb DEFAULT '{}'::jsonb,
  notes text,
  cancelled_at timestamptz,
  created_at timestamptz DEFAULT now(),
  cashier_staff_id uuid REFERENCES public.commander_staff(id) ON DELETE SET NULL,
  payment_method text CONSTRAINT commander_tournament_entries_payment_method_chk
    CHECK (payment_method IS NULL OR payment_method = ANY (ARRAY['cash','card','credit','comp','chips','transfer','marker','other'])),
  is_reentry boolean NOT NULL DEFAULT false,
  reentry_of uuid REFERENCES public.commander_tournament_entries(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX uq_commander_entries_live_seat ON public.commander_tournament_entries (tournament_id, table_number, seat_number)
  WHERE status = ANY (ARRAY['registered','seated','active']) AND table_number IS NOT NULL AND seat_number IS NOT NULL;

-- integer in production; the shared fixture still has bigint.
ALTER TABLE public.commander_cash_transactions
  ALTER COLUMN venue_id TYPE integer,
  ADD COLUMN tournament_id uuid REFERENCES public.commander_tournaments(id) ON DELETE SET NULL,
  ADD CONSTRAINT commander_cash_transactions_type_check
    CHECK (type = ANY (ARRAY['buy_in','cash_out','add_on','time_purchase','membership','void'])),
  ADD CONSTRAINT commander_cash_transactions_payment_method_chk
    CHECK (payment_method IS NULL OR payment_method = ANY (ARRAY['cash','card','credit','comp','chips','transfer','marker','other']));

CREATE FUNCTION public.calculate_entry_investment() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE tournament_record RECORD;
BEGIN
  SELECT buyin_amount, buyin_fee, rebuy_amount, addon_amount INTO tournament_record FROM commander_tournaments WHERE id = NEW.tournament_id;
  NEW.total_invested := tournament_record.buyin_amount + COALESCE(tournament_record.buyin_fee, 0) + (NEW.rebuy_count * COALESCE(tournament_record.rebuy_amount, 0)) + (CASE WHEN NEW.addon_taken THEN COALESCE(tournament_record.addon_amount, 0) ELSE 0 END);
  RETURN NEW;
END $$;
CREATE TRIGGER entry_investment_trigger BEFORE INSERT OR UPDATE ON public.commander_tournament_entries
  FOR EACH ROW EXECUTE FUNCTION public.calculate_entry_investment();

CREATE FUNCTION public.update_tournament_stats() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE commander_tournaments SET
    current_entries = (SELECT COUNT(*) FROM commander_tournament_entries WHERE tournament_id = COALESCE(NEW.tournament_id, OLD.tournament_id) AND status != 'cancelled'),
    players_remaining = (SELECT COUNT(*) FROM commander_tournament_entries WHERE tournament_id = COALESCE(NEW.tournament_id, OLD.tournament_id) AND status IN ('registered','seated','active','bagged')),
    updated_at = now()
  WHERE id = COALESCE(NEW.tournament_id, OLD.tournament_id);
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER tournament_stats_trigger AFTER INSERT OR DELETE OR UPDATE ON public.commander_tournament_entries
  FOR EACH ROW EXECUTE FUNCTION public.update_tournament_stats();

CREATE TABLE public.commander_self_exclusions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid, member_id uuid,
  exclusion_type text NOT NULL DEFAULT 'self_exclusion', exclusion_status text DEFAULT 'active',
  scope text NOT NULL DEFAULT 'venue', reason text, expires_at timestamptz, lifted_at timestamptz
);
-- Row types named by the member-tag migration; their behaviour is proven elsewhere.
CREATE TABLE public.commander_high_hands (id uuid PRIMARY KEY);
CREATE TABLE public.commander_promotion_awards (id uuid PRIMARY KEY);

GRANT ALL ON public.poker_venues, public.commander_staff, public.commander_tournaments, public.commander_tournament_entries TO service_role;

INSERT INTO public.commander_membership_plans (id, venue_id, name, tier, is_active, price_daily, price_weekly, price_monthly, price_yearly)
VALUES ('20000000-0000-4000-8000-000000000005', 1, 'Annual Pass', 'yearly', true, NULL, NULL, NULL, 120);

INSERT INTO public.commander_tournaments (id, venue_id, name, buyin_amount, buyin_fee, status, max_entries)
VALUES
  ('30000000-0000-4000-8000-000000000001', 1, 'Nightly Deep Stack', 100, 20, 'registration', 50),
  ('30000000-0000-4000-8000-000000000002', 1, 'Closed Event', 100, 20, 'completed', NULL),
  ('30000000-0000-4000-8000-000000000003', 2, 'Other Club Event', 100, 20, 'registration', NULL),
  ('30000000-0000-4000-8000-000000000004', 1, 'One Seat Left', 60, 0, 'registration', 1),
  ('30000000-0000-4000-8000-000000000005', 1, 'Paused For Dinner', 100, 20, 'paused', NULL);
