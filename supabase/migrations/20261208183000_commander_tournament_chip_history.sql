-- @live-proof: Measured on production 2026-12-08: commander_tournament_entries keeps only current_chips and last_chip_count_at, so a chip count overwrites the one before it and no event has any chip history to graph.
-- 2026-12-08 Commander: chip-count Playback.
--
-- Every change to an entry's stack is kept as one row, written by the
-- database in the same statement that changes the stack, so no screen or route
-- can forget to record it and no job has to rebuild it afterwards. The public
-- event page and the TD Chips screen draw the history from this table
-- (/api/commander/tournaments/[id]/chip-history).
--
-- No foreign key: a history log that referenced the entries table would lock
-- it on every write (CLAUDE.md section 2, rule 7). An orphan row is harmless;
-- the read joins nothing it cannot find.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.commander_tournament_chip_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tournament_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  chips integer NOT NULL,
  level_index integer,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS commander_tournament_chip_history_event_time
  ON public.commander_tournament_chip_history (tournament_id, recorded_at);

-- Read only through the service-role API, which applies the same public
-- aliasing as the entries list.
ALTER TABLE public.commander_tournament_chip_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_tournament_chip_history FROM PUBLIC, anon, authenticated, service_role;
-- The API reads; only the SECURITY DEFINER trigger below writes.
GRANT SELECT ON public.commander_tournament_chip_history TO service_role;

CREATE OR REPLACE FUNCTION public.commander_tournament_entries_record_chips()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.current_chips IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.current_chips IS NOT DISTINCT FROM NEW.current_chips THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.commander_tournament_chip_history (tournament_id, entry_id, chips, level_index, recorded_at)
  SELECT NEW.tournament_id, NEW.id, NEW.current_chips, t.current_level, now()
  FROM public.commander_tournaments t
  WHERE t.id = NEW.tournament_id;
  RETURN NEW;
END;
$function$;

-- A trigger function only; nobody calls it directly.
REVOKE EXECUTE ON FUNCTION public.commander_tournament_entries_record_chips() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS commander_tournament_entries_record_chips ON public.commander_tournament_entries;
CREATE TRIGGER commander_tournament_entries_record_chips
  AFTER INSERT OR UPDATE OF current_chips ON public.commander_tournament_entries
  FOR EACH ROW EXECUTE FUNCTION public.commander_tournament_entries_record_chips();

-- Every live event starts its history at the stacks it holds now.
INSERT INTO public.commander_tournament_chip_history (tournament_id, entry_id, chips, level_index, recorded_at)
SELECT e.tournament_id, e.id, e.current_chips, t.current_level, COALESCE(e.last_chip_count_at, now())
FROM public.commander_tournament_entries e
JOIN public.commander_tournaments t ON t.id = e.tournament_id
WHERE e.current_chips IS NOT NULL
  AND t.status IN ('scheduled', 'registration', 'running', 'paused', 'final_table')
  AND NOT EXISTS (SELECT 1 FROM public.commander_tournament_chip_history h WHERE h.entry_id = e.id);

COMMIT;
