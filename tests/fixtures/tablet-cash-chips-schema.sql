DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE TABLE public.commander_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, table_number integer,
  max_seats integer DEFAULT 9, mode text DEFAULT 'cash', table_purpose text, tournament_id uuid,
  UNIQUE(venue_id, table_number)
);
CREATE TABLE public.commander_table_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id bigint, table_number integer,
  seat_number integer, member_id uuid, player_name text, status text, started_at timestamptz,
  time_allocated_minutes integer, amount_paid numeric
);
CREATE TABLE public.commander_table_seats (
  venue_id bigint, table_number integer, seat_number integer, status text, member_id uuid,
  player_name text, seated_at timestamptz, away_status text, away_since timestamptz,
  PRIMARY KEY(venue_id, table_number, seat_number)
);
