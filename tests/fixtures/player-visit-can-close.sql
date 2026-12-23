-- The live shape on 2026-12-23: columns, triggers and functions as installed.
CREATE TABLE public.commander_player_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid, player_name text,
  check_in_at timestamptz DEFAULT now(), check_out_at timestamptz,
  status text DEFAULT 'active' CHECK (status IN ('active','completed','abandoned')),
  total_time_minutes integer, games_played integer DEFAULT 0, total_buyin integer DEFAULT 0,
  comps_earned integer DEFAULT 0, notes text, metadata jsonb DEFAULT '{}', created_at timestamptz DEFAULT now());
CREATE TABLE public.commander_player_stats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid, first_visit date, last_visit date,
  total_visits integer DEFAULT 0, total_hours numeric(10,2) DEFAULT 0, avg_session_hours numeric(4,2),
  longest_session_hours numeric(4,2), total_buyin integer DEFAULT 0, total_cashout integer DEFAULT 0,
  updated_at timestamptz, UNIQUE (venue_id, player_id));
CREATE FUNCTION public.calculate_session_duration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.check_out_at IS NOT NULL AND OLD.check_out_at IS NULL THEN
    NEW.total_time_minutes := EXTRACT(EPOCH FROM (NEW.check_out_at - NEW.check_in_at)) / 60;
    NEW.status := 'completed';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION public.auto_calculate_session_comps() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'completed' AND NEW.player_id IS NOT NULL AND (OLD.status IS NULL OR OLD.status != 'completed') THEN
    PERFORM calculate_session_comps(NEW.id);
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION public.update_player_stats_from_session() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE session_hours DECIMAL(6,2);
BEGIN
  IF NEW.status != 'completed' OR NEW.total_time_minutes IS NULL THEN RETURN NEW; END IF;
  session_hours := NEW.total_time_minutes / 60.0;
  INSERT INTO commander_player_stats (venue_id, player_id, first_visit, last_visit, total_visits, total_hours, total_buyin, total_cashout)
    VALUES (NEW.venue_id, NEW.player_id, CURRENT_DATE, CURRENT_DATE, 1, session_hours, COALESCE(NEW.total_buyin, 0), 0)
  ON CONFLICT (venue_id, player_id) DO UPDATE SET last_visit = CURRENT_DATE,
    total_visits = commander_player_stats.total_visits + 1,
    total_hours = commander_player_stats.total_hours + session_hours,
    total_buyin = commander_player_stats.total_buyin + COALESCE(NEW.total_buyin, 0),
    avg_session_hours = (commander_player_stats.total_hours + session_hours) / (commander_player_stats.total_visits + 1),
    longest_session_hours = GREATEST(commander_player_stats.longest_session_hours, session_hours), updated_at = now();
  RETURN NEW;
END $$;
CREATE TRIGGER session_duration_trigger BEFORE UPDATE ON public.commander_player_sessions
  FOR EACH ROW EXECUTE FUNCTION calculate_session_duration();
CREATE TRIGGER session_comps_trigger AFTER UPDATE ON public.commander_player_sessions
  FOR EACH ROW WHEN (NEW.status = 'completed' AND NEW.player_id IS NOT NULL) EXECUTE FUNCTION auto_calculate_session_comps();
CREATE TRIGGER player_stats_session_trigger AFTER UPDATE ON public.commander_player_sessions
  FOR EACH ROW WHEN (NEW.status = 'completed' AND NEW.player_id IS NOT NULL) EXECUTE FUNCTION update_player_stats_from_session();
INSERT INTO public.commander_player_sessions (id, venue_id, player_id, check_in_at)
  VALUES ('aaaaaaaa-0000-4000-8000-000000000001', 1, '11111111-0000-4000-8000-000000000001', now() - interval '3 hours');
