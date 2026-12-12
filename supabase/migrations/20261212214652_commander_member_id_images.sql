-- @live-proof: EXISTS (SELECT 1 FROM storage.buckets WHERE id='commander-member-ids' AND public=false) AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='commander_member_ids_private' AND permissive='RESTRICTIVE') AND (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_members' AND column_name IN ('id_front_storage_path','id_back_storage_path','id_images_captured_at'))=3
--
-- Private club database storage for member ID front/back photographs (2026-12-12).
--
-- ID images captured during member registration or profile update are never
-- saved on the client device (no camera roll, no browser storage, no download).
-- They are written exclusively to the private `commander-member-ids` bucket at
-- <venue_id>/<member_id>/<front|back>-<uuid>.<jpg|png|webp> using the service
-- role after guardStaff + denyCrossVenue + CASHIER_VIEW_ROLES verification.
-- A RESTRICTIVE policy on storage.objects blocks anon and authenticated
-- unconditionally regardless of permissive policies on other buckets.
-- Adds only: no existing row is changed.
BEGIN;
set local lock_timeout = '2s';

alter table public.commander_members
  add column if not exists id_front_storage_path text,
  add column if not exists id_back_storage_path text,
  add column if not exists id_images_captured_at timestamptz;

comment on column public.commander_members.id_front_storage_path is
  'Private Storage object path for the front of the member ID in bucket commander-member-ids: <venue_id>/<member_id>/front-<uuid>.<jpg|png|webp>. Never stored on the client device.';
comment on column public.commander_members.id_back_storage_path is
  'Private Storage object path for the back of the member ID in bucket commander-member-ids: <venue_id>/<member_id>/back-<uuid>.<jpg|png|webp>. Never stored on the client device.';
comment on column public.commander_members.id_images_captured_at is
  'Timestamp when the member ID front/back images were last stored in the private club database bucket.';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('commander-member-ids', 'commander-member-ids', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists commander_member_ids_private on storage.objects;
create policy commander_member_ids_private on storage.objects
  as restrictive
  for all
  to anon, authenticated
  using (bucket_id <> 'commander-member-ids')
  with check (bucket_id <> 'commander-member-ids');

COMMIT;
