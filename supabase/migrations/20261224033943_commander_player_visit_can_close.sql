-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'session_comps_trigger' AND tgrelid = 'public.commander_player_sessions'::regclass) AND to_regprocedure('public.auto_calculate_session_comps()') IS NULL AND (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = 'player_stats_session_trigger' AND tgrelid = 'public.commander_player_sessions'::regclass) LIKE '%old.status IS DISTINCT FROM%'
-- Closing a player's visit has never worked for a linked player. The trigger
-- session_comps_trigger calls calculate_session_comps(uuid), which does not
-- exist, so every update that completed a commander_player_sessions row was
-- refused and rolled back: 46 rows, none of them closed.
--
-- The trigger is removed rather than given a function to call. Play comps are
-- awarded by the app from the table clock (commander_txn_award_comp, one key
-- per session), and a second award here would pay the same hours twice.
--
-- The stats trigger fired on every later edit of a completed visit too (a
-- note, a corrected buy-in), each one adding another visit and the same hours
-- again. It now counts a visit once, when it becomes completed.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DROP TRIGGER IF EXISTS session_comps_trigger ON public.commander_player_sessions;
DROP FUNCTION IF EXISTS public.auto_calculate_session_comps();

DROP TRIGGER IF EXISTS player_stats_session_trigger ON public.commander_player_sessions;
CREATE TRIGGER player_stats_session_trigger
  AFTER UPDATE ON public.commander_player_sessions
  FOR EACH ROW
  WHEN (NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' AND NEW.player_id IS NOT NULL)
  EXECUTE FUNCTION public.update_player_stats_from_session();
COMMIT;
