-- @live-proof: (EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='commander_tables_leaving_play_frees_dealer' AND tgrelid=to_regclass('public.commander_tables') AND tgenabled='O') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='commander_dealers_deactivated_ends_down' AND tgrelid=to_regclass('public.commander_dealers') AND tgenabled='O') AND NOT has_function_privilege('authenticated','public.commander_table_leaves_play_frees_dealer()','EXECUTE') AND NOT has_function_privilege('anon','public.commander_dealer_deactivated_ends_down()','EXECUTE'))
-- A table can leave play more than twenty ways (close game, break table, end
-- game on a tablet, tournament release, final table, maintenance, room close).
-- None of them ended the dealer's down, so the dealer stayed "dealing" at a
-- table with no game: never in line again, and hours kept adding up. Two rooms
-- had a dealer stuck that way for 15 days (found 2026-12-23).
-- The rule now lives on the table row, so every present and future path obeys
-- it in the same transaction. The same holds for a dealer who is deactivated.
-- Lock order matches commander_floor_push: table, dealers, rotations.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.commander_table_leaves_play_frees_dealer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  freed uuid[];
BEGIN
  SELECT array_agg(DISTINCT r.dealer_id) INTO freed FROM commander_dealer_rotations r
    WHERE r.venue_id = NEW.venue_id AND r.ended_at IS NULL
      AND (r.table_id = NEW.id OR (r.table_id IS NULL AND r.table_number = NEW.table_number));
  IF freed IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM id FROM commander_dealers WHERE venue_id = NEW.venue_id AND id = ANY(freed) ORDER BY id FOR UPDATE;
  UPDATE commander_dealer_rotations r SET ended_at = clock_timestamp()
    WHERE r.venue_id = NEW.venue_id AND r.ended_at IS NULL
      AND (r.table_id = NEW.id OR (r.table_id IS NULL AND r.table_number = NEW.table_number));
  UPDATE commander_dealers d SET current_status = 'available', break_started_at = NULL
    WHERE d.venue_id = NEW.venue_id AND d.id = ANY(freed) AND d.current_status = 'dealing'
      AND NOT EXISTS (SELECT 1 FROM commander_dealer_rotations r
        WHERE r.venue_id = NEW.venue_id AND r.dealer_id = d.id AND r.ended_at IS NULL);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.commander_dealer_deactivated_ends_down()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE commander_dealer_rotations SET ended_at = clock_timestamp()
    WHERE venue_id = NEW.venue_id AND dealer_id = NEW.id AND ended_at IS NULL;
  IF NEW.current_status IN ('dealing', 'on_break') THEN
    NEW.current_status := 'off_duty';
    NEW.break_started_at := NULL;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.commander_table_leaves_play_frees_dealer() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commander_dealer_deactivated_ends_down() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS commander_tables_leaving_play_frees_dealer ON public.commander_tables;
CREATE TRIGGER commander_tables_leaving_play_frees_dealer
  AFTER UPDATE OF status ON public.commander_tables FOR EACH ROW
  WHEN (OLD.status IN ('in_use', 'reserved') AND NEW.status IN ('available', 'maintenance'))
  EXECUTE FUNCTION public.commander_table_leaves_play_frees_dealer();

DROP TRIGGER IF EXISTS commander_dealers_deactivated_ends_down ON public.commander_dealers;
CREATE TRIGGER commander_dealers_deactivated_ends_down
  BEFORE UPDATE OF is_active ON public.commander_dealers FOR EACH ROW
  WHEN (OLD.is_active IS DISTINCT FROM false AND NEW.is_active IS FALSE)
  EXECUTE FUNCTION public.commander_dealer_deactivated_ends_down();
COMMIT;
