-- @live-proof: (to_regprocedure('public.auto_calculate_session_comps()') IS NULL AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='session_comps_trigger') AND (SELECT count(*)=2 FROM pg_trigger WHERE tgname IN ('commander_seat_clock_end_closes_visit','commander_seat_emptied_closes_visit') AND tgenabled='O') AND to_regclass('public.uq_commander_player_sessions_open_visit') IS NOT NULL AND position('OLD.status' in pg_get_functiondef('public.update_player_stats_from_session()'::regprocedure))>0 AND NOT has_function_privilege('authenticated','public.commander_close_finished_visit(integer,uuid,text,timestamptz)','EXECUTE'))
-- No Commander checkout could ever complete (found 2026-12-22).
--
-- WHY. 20260125 (phase 5 comps) created calculate_session_comps(uuid) and the
-- trigger session_comps_trigger, whose function calls it when a visit is
-- completed. 20260513134044 (drop_zombie_functions) dropped the calculation as
-- unused. PostgreSQL does not record calls made inside a PL/pgSQL body, so the
-- drop succeeded and the trigger kept calling a function that was gone: every
-- checkout ended in 42883 and was rolled back.
--
-- WHY THE STEP IS REMOVED, NOT RESTORED. Since 2026-12-11 a player's comps are
-- paid when the seat clock stops (compRateEarning.js, one idempotency key per
-- seat session, ledger commander_member_comp_log). Paying again at checkout,
-- on the older commander_comp_balances ledger, would pay the same hours twice.
--
-- The same path had three more faults that a completed checkout would have hit:
--   * the visit statistics counted a whole visit again on every later edit;
--   * a visit marked abandoned was rewritten to completed;
--   * nothing closed a visit when the player left. No screen calls checkout, so
--     visits stayed open for good, the next check-in was refused, and an open
--     visit goes on earning freeroll hours. A visit now closes itself, in the
--     same transaction, when the player's last seat in the room ends.
-- A failure while closing a visit is logged and never undoes the seat stop:
-- that is the money step, and a bookkeeping step undoing it is this very bug.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DROP TRIGGER IF EXISTS session_comps_trigger ON public.commander_player_sessions;
DROP FUNCTION IF EXISTS public.auto_calculate_session_comps();
-- The question nobody asked in May: does anything still call what was dropped?
DO $$
DECLARE
  callers text;
BEGIN
  SELECT string_agg(oid::regprocedure::text, ', ') INTO callers FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND prosrc ~* '\m(auto_calculate_session_comps|calculate_session_comps)\s*\(';
  IF callers IS NOT NULL THEN
    RAISE EXCEPTION 'dropped session comps functions are still called by: %', callers;
  END IF;
END $$;

-- One open visit per player per room. Every reader already assumes it
-- (.maybeSingle()), and two rows would make each of them fail.
CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_player_sessions_open_visit
  ON public.commander_player_sessions (venue_id, player_id)
  WHERE check_out_at IS NULL AND player_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.calculate_session_duration()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, extensions AS $$
BEGIN
  IF NEW.check_out_at IS NOT NULL AND OLD.check_out_at IS NULL THEN
    NEW.total_time_minutes := GREATEST(0, EXTRACT(EPOCH FROM (NEW.check_out_at - NEW.check_in_at)) / 60);
    IF NEW.status IS DISTINCT FROM 'abandoned' THEN
      NEW.status := 'completed';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- A visit counts once, when it completes. A later correction to a completed
-- visit moves the totals by the difference only.
CREATE OR REPLACE FUNCTION public.update_player_stats_from_session()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, extensions AS $$
DECLARE
  counted boolean := OLD.status IS NOT DISTINCT FROM 'completed' AND OLD.total_time_minutes IS NOT NULL;
  visit_hours numeric(8,2);
  hours_change numeric(8,2);
  buyin_change integer;
BEGIN
  IF NEW.status <> 'completed' OR NEW.total_time_minutes IS NULL THEN
    RETURN NEW;
  END IF;
  visit_hours := NEW.total_time_minutes / 60.0;
  hours_change := visit_hours - CASE WHEN counted THEN round(OLD.total_time_minutes / 60.0, 2) ELSE 0 END;
  buyin_change := COALESCE(NEW.total_buyin, 0) - CASE WHEN counted THEN COALESCE(OLD.total_buyin, 0) ELSE 0 END;
  IF counted AND hours_change = 0 AND buyin_change = 0 THEN
    RETURN NEW;
  END IF;
  INSERT INTO commander_player_stats AS s (
    venue_id, player_id, first_visit, last_visit, total_visits, total_hours,
    avg_session_hours, longest_session_hours, total_buyin, total_cashout
  )
  VALUES (NEW.venue_id, NEW.player_id, CURRENT_DATE, CURRENT_DATE, 1, visit_hours,
    visit_hours, visit_hours, COALESCE(NEW.total_buyin, 0), 0)
  ON CONFLICT (venue_id, player_id) DO UPDATE SET
    last_visit = CASE WHEN counted THEN s.last_visit ELSE CURRENT_DATE END,
    total_visits = COALESCE(s.total_visits, 0) + CASE WHEN counted THEN 0 ELSE 1 END,
    total_hours = COALESCE(s.total_hours, 0) + hours_change,
    total_buyin = COALESCE(s.total_buyin, 0) + buyin_change,
    avg_session_hours = (COALESCE(s.total_hours, 0) + hours_change)
      / GREATEST(1, COALESCE(s.total_visits, 0) + CASE WHEN counted THEN 0 ELSE 1 END),
    longest_session_hours = GREATEST(COALESCE(s.longest_session_hours, 0), visit_hours),
    updated_at = now();
  RETURN NEW;
END $$;

-- Closes the player's open visit in this room when nothing keeps them there: no
-- running seat clock, no seat, no waitlist place, no seat in a live tournament.
-- The visit ends when the last seat clock ended. A visit with no seat clock ends
-- now if the player was seated from the desk today, and otherwise counts no time.
-- p_day_start closes a visit left over from an earlier business day: only what
-- began before that moment can hold it open, not today's new seat.
-- Returns the closed visit, or NULL when they are still in the room.
CREATE OR REPLACE FUNCTION public.commander_close_finished_visit(p_venue integer, p_player uuid, p_reason text, p_day_start timestamptz DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  visit commander_player_sessions%rowtype;
  cards uuid[];
  last_stop timestamptz;
BEGIN
  SELECT * INTO visit FROM commander_player_sessions
    WHERE venue_id = p_venue AND player_id = p_player AND check_out_at IS NULL
      AND (p_day_start IS NULL OR check_in_at < p_day_start)
    FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT array_agg(id) INTO cards FROM commander_members WHERE venue_id = p_venue AND user_id = p_player;
  IF EXISTS (SELECT 1 FROM commander_table_sessions t WHERE t.venue_id = p_venue AND t.member_id = ANY(cards)
        AND t.status IN ('active', 'paused', 'meal_break') AND (p_day_start IS NULL OR t.started_at < p_day_start))
    OR EXISTS (SELECT 1 FROM commander_table_seats t WHERE t.venue_id = p_venue AND t.member_id = ANY(cards)
        AND t.status IS DISTINCT FROM 'empty' AND (p_day_start IS NULL OR t.seated_at < p_day_start))
    OR EXISTS (SELECT 1 FROM commander_seats s JOIN commander_games g ON g.id = s.game_id
        WHERE g.venue_id = p_venue AND g.status IN ('waiting', 'running', 'breaking')
          AND s.player_id = p_player AND s.status IN ('occupied', 'away') AND (p_day_start IS NULL OR s.seated_at < p_day_start))
    OR EXISTS (SELECT 1 FROM commander_waitlist w WHERE w.venue_id = p_venue AND w.player_id = p_player
        AND w.status IN ('waiting', 'called') AND (p_day_start IS NULL OR w.created_at < p_day_start))
    OR EXISTS (SELECT 1 FROM commander_tournament_entries e JOIN commander_tournaments t ON t.id = e.tournament_id
        WHERE t.venue_id = p_venue AND t.status IN ('running', 'paused', 'final_table')
          AND e.player_id = p_player AND e.status IN ('seated', 'active')
          AND (p_day_start IS NULL OR t.actual_start < p_day_start))
  THEN
    RETURN NULL;
  END IF;
  SELECT max(t.ended_at) INTO last_stop FROM commander_table_sessions t
    WHERE t.venue_id = p_venue AND t.member_id = ANY(cards) AND t.ended_at >= visit.check_in_at
      AND (p_day_start IS NULL OR t.started_at < p_day_start);
  UPDATE commander_player_sessions SET
      check_out_at = COALESCE(last_stop, CASE WHEN COALESCE(visit.games_played, 0) > 0 AND p_day_start IS NULL
        AND visit.check_in_at > now() - interval '24 hours' THEN now() ELSE visit.check_in_at END),
      metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('close_reason', p_reason)
    WHERE id = visit.id;
  RETURN visit.id;
END $$;

CREATE OR REPLACE FUNCTION public.commander_last_seat_closes_visit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  player uuid;
BEGIN
  SELECT user_id INTO player FROM commander_members WHERE id = OLD.member_id;
  IF player IS NOT NULL THEN
    PERFORM commander_close_finished_visit(OLD.venue_id::integer, player, 'left_last_seat');
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'commander_last_seat_closes_visit: visit left open for member % in room %: % (%)',
    OLD.member_id, OLD.venue_id, SQLERRM, SQLSTATE;
  RETURN NULL;
END $$;

-- Every open visit of a room, when its day is closed.
CREATE OR REPLACE FUNCTION public.commander_close_finished_visits(p_venue integer, p_opened_before timestamptz DEFAULT now())
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(commander_close_finished_visit(p_venue, v.player_id, 'close_day'))::integer
  FROM (SELECT player_id FROM commander_player_sessions
    WHERE venue_id = p_venue AND check_out_at IS NULL AND player_id IS NOT NULL
      AND check_in_at <= p_opened_before
    ORDER BY id) v
$$;

REVOKE ALL ON FUNCTION public.commander_close_finished_visit(integer, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commander_close_finished_visits(integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commander_last_seat_closes_visit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_close_finished_visit(integer, uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.commander_close_finished_visits(integer, timestamptz) TO service_role;

-- Deferred to commit: a move ends one seat and starts the next in the same
-- transaction, and a player who only changed seats has not left.
DROP TRIGGER IF EXISTS commander_seat_clock_end_closes_visit ON public.commander_table_sessions;
CREATE CONSTRAINT TRIGGER commander_seat_clock_end_closes_visit
  AFTER UPDATE OF status ON public.commander_table_sessions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.member_id IS NOT NULL AND OLD.status IN ('active', 'paused', 'meal_break')
    AND NEW.status NOT IN ('active', 'paused', 'meal_break'))
  EXECUTE FUNCTION public.commander_last_seat_closes_visit();

DROP TRIGGER IF EXISTS commander_seat_emptied_closes_visit ON public.commander_table_seats;
CREATE CONSTRAINT TRIGGER commander_seat_emptied_closes_visit
  AFTER UPDATE OF member_id ON public.commander_table_seats
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.member_id IS NOT NULL AND OLD.member_id IS DISTINCT FROM NEW.member_id)
  EXECUTE FUNCTION public.commander_last_seat_closes_visit();
COMMIT;
