-- Widen commander_analytics_daily.avg_session_hours from numeric(4,2) (max 99.99)
-- to numeric(10,2), matching total_play_hours, table_hours, nlhe_hours, plo_hours,
-- and other_hours. Eliminates 22003 numeric field overflow when rolling up days
-- with long or unclosed sessions.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.commander_analytics_daily
  ALTER COLUMN avg_session_hours TYPE numeric(10, 2);
