-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_tax_events' AND column_name='tin_status') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_tax_events' AND column_name='tin_status_at') AND NOT has_table_privilege('anon','public.commander_tax_events','SELECT') AND NOT has_table_privilege('authenticated','public.commander_tax_events','SELECT')
--
-- Whether a W-2G winner furnished a taxpayer ID (2026-12-11).
--
-- Backup withholding (24%) applies when a reportable winner does not furnish
-- a TIN. Commander had nowhere to record that, so staff switched withholding
-- on by hand. Each tax event now records what happened at the window:
--   tin_status  'on_file'  the winner furnished a TIN (the number itself is
--                          written on the paper W-2G / W-9; Commander never
--                          stores it)
--               'refused'  the winner did not furnish one: backup withholding
--               NULL       not recorded yet: the W-2G cannot be generated
-- with who recorded it and when.
--
-- Also: anon and authenticated held a SELECT grant on this table. Row-level
-- security already limits it to the service role, so nothing was readable;
-- the grant is revoked so the table no longer depends on one layer alone.
BEGIN;
set local lock_timeout = '2s';

alter table public.commander_tax_events
  add column if not exists tin_status text check (tin_status in ('on_file', 'refused')),
  add column if not exists tin_status_at timestamptz,
  add column if not exists tin_status_by uuid;

revoke select on public.commander_tax_events from anon, authenticated;

COMMIT;
