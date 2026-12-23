-- Production column shapes (read 2026-12-23) for the tables a room visit touches,
-- plus the three trigger functions as they stood before the repair.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE TABLE commander_player_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid, player_name text,
  check_in_at timestamptz DEFAULT now(), check_out_at timestamptz, status text DEFAULT 'active' CHECK (status IN ('active','completed','abandoned')),
  total_time_minutes integer, games_played integer DEFAULT 0, total_buyin integer DEFAULT 0, comps_earned integer DEFAULT 0, notes text,
  metadata jsonb DEFAULT '{}', created_at timestamptz DEFAULT now());
CREATE TABLE commander_player_stats (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid, first_visit date, last_visit date,
  total_visits integer DEFAULT 0, total_hours numeric DEFAULT 0, avg_session_hours numeric DEFAULT 0, longest_session_hours numeric DEFAULT 0,
  total_buyin integer DEFAULT 0, total_cashout integer DEFAULT 0, updated_at timestamptz DEFAULT now(), UNIQUE (venue_id, player_id));
CREATE TABLE commander_members (id uuid PRIMARY KEY, venue_id bigint, user_id uuid, comp_balance numeric DEFAULT 0);
CREATE TABLE commander_table_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id bigint, member_id uuid, table_number integer, seat_number integer,
  status text CHECK (status IN ('active','ended','expired','removed','paused','meal_break')), started_at timestamptz, ended_at timestamptz);
CREATE TABLE commander_table_seats (venue_id bigint, table_number integer, seat_number integer, status text, member_id uuid, seated_at timestamptz DEFAULT now(),
  PRIMARY KEY (venue_id, table_number, seat_number));
CREATE TABLE commander_games (id uuid PRIMARY KEY, venue_id integer, status text);
CREATE TABLE commander_seats (game_id uuid, seat_number integer, player_id uuid, status text, seated_at timestamptz DEFAULT now());
CREATE TABLE commander_waitlist (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid, status text, created_at timestamptz DEFAULT now());
CREATE TABLE commander_tournaments (id uuid PRIMARY KEY, venue_id integer, status text, actual_start timestamptz DEFAULT now());
CREATE TABLE commander_tournament_entries (tournament_id uuid, player_id uuid, status text);
CREATE TABLE commander_comp_balances (venue_id integer, player_id uuid, current_balance numeric);
CREATE TABLE commander_member_comp_log (member_id uuid, amount numeric);

CREATE FUNCTION calculate_session_duration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.check_out_at IS NOT NULL AND OLD.check_out_at IS NULL THEN
    NEW.total_time_minutes := EXTRACT(EPOCH FROM (NEW.check_out_at - NEW.check_in_at)) / 60;
    NEW.status := 'completed';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION auto_calculate_session_comps() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'completed' AND NEW.player_id IS NOT NULL AND (OLD.status IS NULL OR OLD.status != 'completed') THEN
    PERFORM calculate_session_comps(NEW.id);
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION update_player_stats_from_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RETURN NEW; END $$;
CREATE TRIGGER session_duration_trigger BEFORE UPDATE ON commander_player_sessions FOR EACH ROW EXECUTE FUNCTION calculate_session_duration();
CREATE TRIGGER session_comps_trigger AFTER UPDATE ON commander_player_sessions FOR EACH ROW
  WHEN (NEW.status = 'completed' AND NEW.player_id IS NOT NULL) EXECUTE FUNCTION auto_calculate_session_comps();
CREATE TRIGGER player_stats_session_trigger AFTER UPDATE ON commander_player_sessions FOR EACH ROW
  WHEN (NEW.status = 'completed' AND NEW.player_id IS NOT NULL) EXECUTE FUNCTION update_player_stats_from_session();

-- Four linked members of room 1 (member aa..N, account 10..N).
INSERT INTO commander_members (id, venue_id, user_id)
  SELECT ('aaaaaaaa-0000-4000-8000-00000000000' || n)::uuid, 1, ('10000000-0000-4000-8000-00000000000' || n)::uuid FROM generate_series(1, 9) n;
