-- 2026-12-07 Commander: the time clock can store a break and an edit reason
--
-- QA wave 2, items O-2 / D-5. commander_time_clock had only clock_in,
-- clock_out and hours_worked, so Start Break answered 501 ("Breaks Cannot Be
-- Recorded Yet") and a manager's timecard edit lost its reason.
-- pages/api/time-clock.js already reads and writes these three columns; it
-- falls back to the 501 only while they are missing.
--   break_start   - when the current break began (NULL when not on break)
--   break_minutes - break minutes taken this shift, deducted from hours_worked
--   notes         - free text, including the manager's edit reason
--
-- No data is changed. Idempotent.

ALTER TABLE public.commander_time_clock ADD COLUMN IF NOT EXISTS break_start timestamptz;
ALTER TABLE public.commander_time_clock ADD COLUMN IF NOT EXISTS break_minutes integer NOT NULL DEFAULT 0;
ALTER TABLE public.commander_time_clock ADD COLUMN IF NOT EXISTS notes text;

DO $chk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commander_time_clock_break_minutes_nonneg') THEN
    ALTER TABLE public.commander_time_clock
      ADD CONSTRAINT commander_time_clock_break_minutes_nonneg CHECK (break_minutes >= 0);
  END IF;
END $chk$;
