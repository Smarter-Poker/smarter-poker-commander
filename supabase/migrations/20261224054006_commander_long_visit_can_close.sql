-- @live-proof: (SELECT count(*) = 2 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_player_stats' AND column_name IN ('avg_session_hours','longest_session_hours') AND numeric_precision = 10 AND numeric_scale = 2)
-- A visit's hours go into three columns when it closes. total_hours holds 10
-- digits; the average and the longest visit held only 4, so 99.99 was the most
-- they could say. Visits could not close before 2026-12-24, so some have been
-- open for days: closing one refused every later close for that player with
-- "numeric field overflow". Both now hold what total_hours holds. No value changes.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
ALTER TABLE public.commander_player_stats
  ALTER COLUMN avg_session_hours TYPE numeric(10,2),
  ALTER COLUMN longest_session_hours TYPE numeric(10,2);
COMMIT;
