-- 2026-12-07 Commander: every export the Exports screen offers can be queued
--
-- QA wave 2, item O-3. pages/api/exports/index.js offers eleven export types
-- (EXPORT_ORDER_COLUMNS), but the CHECK on commander_export_jobs.export_type
-- knew only the first nine, so Cashier Ledger, Member Roster, Waitlist
-- History and Tax / W-2G failed with 23514 and the screen answered 500.
-- The constraint is replaced with one that lists every type the code offers
-- (plus the two older values already allowed). No data is changed.

ALTER TABLE public.commander_export_jobs
  DROP CONSTRAINT IF EXISTS commander_export_jobs_export_type_check;
ALTER TABLE public.commander_export_jobs
  ADD CONSTRAINT commander_export_jobs_export_type_check CHECK (export_type = ANY (ARRAY[
    'players', 'sessions', 'waitlist', 'tournaments', 'analytics', 'promotions',
    'comps', 'audit_logs', 'full_backup',
    'cashier_ledger', 'member_roster', 'waitlist_history', 'tax_w2g'
  ]::text[]));
