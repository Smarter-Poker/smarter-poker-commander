-- @live-proof: (SELECT count(*) = 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_freeroll_qualifications' AND column_name = 'rollover_hours' AND is_nullable = 'NO')
-- Excess hours carried into the next freeroll were written into hours_logged,
-- which every sync replaces with the hours played, so they were lost once the
-- player sat down. They now have their own column and the sync adds them.
-- Additive. No event has carried hours yet, so there is nothing to backfill.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
ALTER TABLE public.commander_freeroll_qualifications
  ADD COLUMN IF NOT EXISTS rollover_hours numeric NOT NULL DEFAULT 0 CHECK (rollover_hours >= 0);
COMMIT;
