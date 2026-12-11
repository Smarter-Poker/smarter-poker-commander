-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_floor_calls' AND column_name='urgent_alert_stage' AND data_type='smallint' AND is_nullable='NO' AND column_default='0') AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.commander_floor_calls'::regclass AND conname='commander_floor_calls_urgent_alert_stage_check' AND contype='c' AND convalidated)
BEGIN;
set local lock_timeout = '2s';

-- The last phone alert stage sent for an urgent floor call nobody claimed:
-- 0 none, 1 floor staff on shift (60 seconds), 2 managers and owners
-- (3 minutes). The sender moves it with one conditional UPDATE
-- (urgent_alert_stage < stage RETURNING) before it sends, so two runs at the
-- same moment cannot both send a stage. A constant default is a catalog-only
-- change: existing rows are not rewritten.
alter table public.commander_floor_calls
  add column if not exists urgent_alert_stage smallint not null default 0;

-- Two-phase check (N-1 compatibility law): NOT VALID takes no scan under the
-- exclusive lock; VALIDATE then scans under a SHARE UPDATE EXCLUSIVE lock that
-- lets serving reads and writes continue.
alter table public.commander_floor_calls
  drop constraint if exists commander_floor_calls_urgent_alert_stage_check;
alter table public.commander_floor_calls
  add constraint commander_floor_calls_urgent_alert_stage_check check (urgent_alert_stage between 0 and 2) not valid;
alter table public.commander_floor_calls
  validate constraint commander_floor_calls_urgent_alert_stage_check;

-- No index: the table holds 29 rows in production (2026-12-11) and the sweep
-- reads only urgent pending calls from the last 30 minutes. A non-concurrent
-- index build on this existing table is refused by the migration hygiene law.

-- No new grant: the column is read and written only by the service role
-- (pages/api/internal/floor-call-alerts.js), under the table's existing grants.
COMMIT;
