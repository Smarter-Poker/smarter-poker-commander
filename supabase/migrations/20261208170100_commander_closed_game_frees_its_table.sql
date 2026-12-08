-- @live-proof: Measured on production 2026-12-08: 5 commander_tables (QA rooms 3705, 3706, 3708) still 'in_use' pointing at closed games, 5 closed games with no closed_at; no real room affected. TV table board in QA room 3708 showed the dead game.
-- 2026-12-08 Commander: a closed game always frees its table.
--
-- The close-game routes release the table themselves, but nothing in the
-- database held the rule, so any other writer could close a game and leave its
-- table "in use" pointing at it. Five QA tables were left that way by a direct
-- clean-up on 2026-12-07; the TV table board, waitlist board, floor map and
-- dealer rotation then showed a dead NLH 1/2 game with 9 open seats. The rule
-- now lives at the table: closing a game releases any table still pointing at
-- it, exactly as pages/api/games/[id].js teardownClosedGame does.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.commander_games_closed_frees_table()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE public.commander_tables t
     SET status = 'available',
         current_game_id = NULL,
         mode = 'inactive',
         table_purpose = NULL,
         game_type = NULL,
         stakes = NULL
   WHERE t.current_game_id = NEW.id;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS commander_games_closed_frees_table ON public.commander_games;
CREATE TRIGGER commander_games_closed_frees_table
  AFTER UPDATE OF status ON public.commander_games
  FOR EACH ROW
  WHEN (NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed')
  EXECUTE FUNCTION public.commander_games_closed_frees_table();

-- Release the tables already pointing at a closed game.
UPDATE public.commander_tables t
   SET status = 'available',
       current_game_id = NULL,
       mode = 'inactive',
       table_purpose = NULL,
       game_type = NULL,
       stakes = NULL
  FROM public.commander_games g
 WHERE t.current_game_id = g.id
   AND g.status = 'closed';

-- Games closed without a close time (the same direct clean-up) get one.
UPDATE public.commander_games
   SET closed_at = COALESCE(started_at, created_at)
 WHERE status = 'closed' AND closed_at IS NULL;

-- And a closed game always has a close time (Reports measure table hours from it).
ALTER TABLE public.commander_games
  DROP CONSTRAINT IF EXISTS commander_games_closed_has_closed_at;
ALTER TABLE public.commander_games
  ADD CONSTRAINT commander_games_closed_has_closed_at
  CHECK (status <> 'closed' OR closed_at IS NOT NULL) NOT VALID;
ALTER TABLE public.commander_games
  VALIDATE CONSTRAINT commander_games_closed_has_closed_at;

COMMIT;
