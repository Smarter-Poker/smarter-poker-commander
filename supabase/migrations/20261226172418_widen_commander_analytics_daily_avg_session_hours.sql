-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_analytics_daily' AND column_name = 'avg_session_hours' AND numeric_precision = 10 AND numeric_scale = 2)
-- Widen commander_analytics_daily.avg_session_hours from numeric(4,2) (max 99.99)
-- to numeric(10,2), matching total_play_hours, table_hours, nlhe_hours, plo_hours,
-- and other_hours. Eliminates 22003 numeric field overflow when rolling up days
-- with long or unclosed sessions.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.commander_analytics_daily
  ALTER COLUMN avg_session_hours TYPE numeric(10, 2);
