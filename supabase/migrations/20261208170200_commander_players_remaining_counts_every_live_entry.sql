-- @live-proof: Measured on production 2026-12-08: QA tournament 2bc56962 running with 6 'registered' entries had players_remaining 0; the lobby TV read "Players: 0 / 6".
-- 2026-12-08 Commander: one definition of "players remaining".
--
-- update_tournament_stats() counted only 'seated' and 'active' entries, the TD
-- floor view counted 'active', 'seated', 'bagged', and elimination, the clock
-- and registration counted 'registered', 'seated', 'active', 'bagged'. A
-- running event whose players were registered but not yet seated showed
-- "Players: 0 / 6" on the lobby TV, and bagged Day 1 stacks vanished from the
-- chip total overnight. Every live entry is now one list, the same one as
-- src/lib/commander/tournamentEntryStatus.js LIVE_ENTRY_STATUSES.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.update_tournament_stats()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  UPDATE commander_tournaments
  SET
    current_entries = (
      SELECT COUNT(*) FROM commander_tournament_entries
      WHERE tournament_id = COALESCE(NEW.tournament_id, OLD.tournament_id)
      AND status != 'cancelled'
    ),
    players_remaining = (
      SELECT COUNT(*) FROM commander_tournament_entries
      WHERE tournament_id = COALESCE(NEW.tournament_id, OLD.tournament_id)
      AND status IN ('registered', 'seated', 'active', 'bagged')
    ),
    total_chips_in_play = (
      SELECT COALESCE(SUM(current_chips), 0) FROM commander_tournament_entries
      WHERE tournament_id = COALESCE(NEW.tournament_id, OLD.tournament_id)
      AND status IN ('registered', 'seated', 'active', 'bagged')
    ),
    updated_at = now()
  WHERE id = COALESCE(NEW.tournament_id, OLD.tournament_id);

  UPDATE commander_tournaments
  SET average_stack = CASE
    WHEN players_remaining > 0 THEN total_chips_in_play / players_remaining
    ELSE 0
  END
  WHERE id = COALESCE(NEW.tournament_id, OLD.tournament_id);

  RETURN COALESCE(NEW, OLD);
END;
$function$;

-- Recount the events still in play. Finished events keep the numbers they
-- finished with.
WITH live AS (
  SELECT e.tournament_id,
         COUNT(*) AS remaining,
         COALESCE(SUM(e.current_chips), 0) AS chips
    FROM public.commander_tournament_entries e
    JOIN public.commander_tournaments t ON t.id = e.tournament_id
   WHERE t.status IN ('scheduled', 'registration', 'running', 'paused', 'final_table')
     AND e.status IN ('registered', 'seated', 'active', 'bagged')
   GROUP BY e.tournament_id
)
UPDATE public.commander_tournaments t
   SET players_remaining = live.remaining,
       total_chips_in_play = live.chips,
       average_stack = CASE WHEN live.remaining > 0 THEN live.chips / live.remaining ELSE 0 END
  FROM live
 WHERE t.id = live.tournament_id;

COMMIT;
