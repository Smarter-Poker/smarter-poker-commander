-- 2026-12-07 Commander: Daily Analytics keeps the money it calculates
--
-- QA wave 2, item O-4. pages/api/analytics/daily.js calculates time revenue,
-- membership revenue, tournament fees, cash in / out, net drop, waitlist and
-- incident counts, but commander_analytics_daily had none of those columns.
-- The upsert hit 42703 / PGRST204, fell back to the core columns, and the
-- report showed Time Revenue $0 for every day. Adding the columns lets the
-- full row persist; Recalculate on the screen fills any past day again.
-- Money columns are numeric (cents kept); counts are integer. No data changed.

ALTER TABLE public.commander_analytics_daily
  ADD COLUMN IF NOT EXISTS time_revenue numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS membership_revenue numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tournament_fees numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cash_in numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cash_out numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_drop numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS waitlist_entries integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS waitlist_seated integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS waitlist_no_shows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS incidents_count integer NOT NULL DEFAULT 0;
