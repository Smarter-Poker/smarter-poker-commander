-- @live-proof: EXISTS (SELECT 1 FROM storage.buckets WHERE id='commander-exports' AND public=false) AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='commander_exports_private' AND permissive='RESTRICTIVE') AND (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_export_jobs' AND column_name IN ('storage_path','storage_purged_at','row_limit_reached'))=3
--
-- Export files move out of the database into private Storage (2026-12-11).
--
-- A finished export used to be kept as a base64 data: URL in
-- commander_export_jobs.file_url: player names, emails and cash figures in a
-- text column every backup and every `select *` carried. New jobs write the
-- file to the private bucket `commander-exports` at <venue_id>/<job_id>.<ext>
-- and keep only that object path in storage_path; file_url stays null.
-- Jobs made before this keep their file_url and still download until they
-- expire (the hourly commander_purge_expired_exports clears those).
--
-- The bucket is private and nobody but the service role reaches it: a
-- RESTRICTIVE policy on storage.objects refuses every anon and authenticated
-- read or write of the bucket's objects whatever permissive policy exists
-- (the same shape as operator_export_artifacts_private). The Commander
-- download route reads the object with the service role after its manager
-- and venue checks.
--
-- storage_purged_at records when the expired object was removed by
-- POST /api/internal/purge-expired-export-files (direct deletes from
-- storage.objects are refused by Storage, so removal goes through the
-- Storage API). row_limit_reached marks an export that stopped at the
-- 250,000-row ceiling, so the Exports page can say so.
--
-- Adds only: no existing row is changed.
BEGIN;
set local lock_timeout = '2s';

alter table public.commander_export_jobs
  add column if not exists storage_path text,
  add column if not exists storage_purged_at timestamptz,
  add column if not exists row_limit_reached boolean not null default false;

comment on column public.commander_export_jobs.storage_path is
  'Object path of the export file in the private commander-exports bucket: <venue_id>/<job_id>.<csv|json>. Null for jobs stored in file_url before 2026-12-11.';
comment on column public.commander_export_jobs.storage_purged_at is
  'When the expired export object was removed from Storage.';
comment on column public.commander_export_jobs.row_limit_reached is
  'True when the export stopped at the 250,000-row ceiling.';

create index if not exists commander_export_jobs_storage_purge_idx
  on public.commander_export_jobs (expires_at)
  where storage_path is not null and storage_purged_at is null;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('commander-exports', 'commander-exports', false, 104857600, array['text/csv', 'application/json'])
on conflict (id) do nothing;

drop policy if exists commander_exports_private on storage.objects;
create policy commander_exports_private on storage.objects
  as restrictive
  for all
  to anon, authenticated
  using (bucket_id <> 'commander-exports')
  with check (bucket_id <> 'commander-exports');

COMMIT;
