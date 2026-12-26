-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.commander_tables'::regclass AND tgname='commander_release_tournament_down' AND tgenabled='O' AND tgfoid='public.commander_release_tournament_down()'::regprocedure)
-- Manual and automatic breaks share the table release transaction. Never end a cash down.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.commander_release_tournament_down()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  stopped timestamptz := clock_timestamp();
BEGIN
  UPDATE public.commander_dealer_rotations AS r
     SET ended_at = stopped,
         duration_minutes = greatest(0, floor(extract(epoch FROM (stopped - r.started_at)) / 60)::integer)
   WHERE r.venue_id = OLD.venue_id AND r.table_id = OLD.id
     AND r.ended_at IS NULL AND r.game_id IS NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.commander_release_tournament_down() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_release_tournament_down() TO service_role;
CREATE TRIGGER commander_release_tournament_down
AFTER UPDATE OF tournament_id ON public.commander_tables
FOR EACH ROW WHEN (OLD.tournament_id IS NOT NULL AND NEW.tournament_id IS NULL
  AND OLD.mode = 'tournament' AND NEW.mode = 'inactive' AND NEW.current_game_id IS NULL)
EXECUTE FUNCTION public.commander_release_tournament_down();
COMMIT;
