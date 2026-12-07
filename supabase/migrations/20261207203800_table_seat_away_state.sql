-- Pause, Meal Break and Missed Blind for players seated from the waitlist desk
-- (QA wave 2, item A6, 2026-12-07).
--
-- The dealer tablet and the floor seat drawer send Pause / Meal Break / Missed
-- Blind to /api/commander/dealer/session-action. Those actions lived only on
-- commander_table_sessions (time-billing sessions). A player seated from the
-- waitlist desk holds commander_table_seats (and the game's commander_seats)
-- but has no time-billing session, so every one of those buttons answered
-- 404 "No Active Session" for them - most players in a rake room.
--
-- Creating a fake billing session for them would put an untimed player into
-- billing, expiry alerts and revenue reports, and many seat-release paths
-- (close game, must-move, table assignments) do not end sessions. The seat row
-- is the record those players already have, so the state goes there:
--   away_status    NULL (in play) | 'paused' | 'meal_break'
--   away_since     when the current away span started
--   missed_blinds  missed-blind count for the current occupant
-- status stays 'occupied' while a player is away, so open-seat counts, the
-- seat-taken checks and every other reader of status are unchanged.
--
-- Many paths empty a seat with a plain update of status/player_name only. A
-- BEFORE trigger clears the three columns whenever a seat stops being
-- occupied (or is handed to a different name), so the next player never
-- inherits the last player's missed blinds or break.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS, guarded constraint, CREATE OR REPLACE
-- function, DROP TRIGGER IF EXISTS before CREATE TRIGGER.

ALTER TABLE public.commander_table_seats ADD COLUMN IF NOT EXISTS away_status text;
ALTER TABLE public.commander_table_seats ADD COLUMN IF NOT EXISTS away_since timestamptz;
ALTER TABLE public.commander_table_seats ADD COLUMN IF NOT EXISTS missed_blinds integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commander_table_seats_away_status_check'
      AND conrelid = 'public.commander_table_seats'::regclass
  ) THEN
    ALTER TABLE public.commander_table_seats
      ADD CONSTRAINT commander_table_seats_away_status_check
      CHECK (away_status IS NULL OR away_status IN ('paused', 'meal_break'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fn_commander_table_seat_clears_away_state()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.status IS DISTINCT FROM 'occupied'
     OR (TG_OP = 'UPDATE' AND OLD.status = 'occupied'
         AND NEW.player_name IS DISTINCT FROM OLD.player_name) THEN
    NEW.away_status := NULL;
    NEW.away_since := NULL;
    NEW.missed_blinds := 0;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_commander_table_seat_clears_away_state ON public.commander_table_seats;
CREATE TRIGGER trg_commander_table_seat_clears_away_state
  BEFORE INSERT OR UPDATE ON public.commander_table_seats
  FOR EACH ROW EXECUTE FUNCTION public.fn_commander_table_seat_clears_away_state();

COMMENT ON COLUMN public.commander_table_seats.away_status IS
  'NULL in play, paused or meal_break. For players without a time-billing session (seated from the waitlist desk). QA wave 2 A6.';
COMMENT ON COLUMN public.commander_table_seats.missed_blinds IS
  'Missed-blind count of the current occupant; cleared when the seat is emptied. QA wave 2 A6.';
