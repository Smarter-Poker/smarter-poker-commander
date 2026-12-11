-- Proof for 20261211226000_commander_export_storage (run after the migration).
\set ON_ERROR_STOP on

-- The bucket is private, sized and typed.
do $$ begin
  assert (select public from storage.buckets where id = 'commander-exports') = false, 'bucket must be private';
  assert (select file_size_limit from storage.buckets where id = 'commander-exports') = 104857600, 'bucket size limit';
  assert (select allowed_mime_types from storage.buckets where id = 'commander-exports') = array['text/csv', 'application/json'], 'bucket mime types';
  assert (select permissive from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'commander_exports_private') = 'RESTRICTIVE', 'policy must be restrictive';
end $$;

-- The new columns exist; the job made before keeps its file and gets the defaults.
do $$ begin
  assert (select file_url from public.commander_export_jobs where id = '00000000-0000-4000-8000-000000000001') = 'data:text/csv;base64,YQ==', 'old payload untouched';
  assert (select storage_path is null and storage_purged_at is null and row_limit_reached = false from public.commander_export_jobs where id = '00000000-0000-4000-8000-000000000001'), 'defaults on the old job';
  assert exists (select 1 from pg_indexes where indexname = 'commander_export_jobs_storage_purge_idx'), 'purge index';
end $$;

-- An export object exists, and one in another bucket.
insert into storage.objects (bucket_id, name) values ('commander-exports', '42/00000000-0000-4000-8000-000000000002.csv');
insert into storage.objects (bucket_id, name) values ('club-logos', '42/logo.png');

-- authenticated and anon: cannot see, write, change or remove an export object,
-- although the broad permissive policy lets them do all of it in other buckets.
do $$
declare r text; n int;
begin
  foreach r in array array['authenticated', 'anon'] loop
    execute format('set local role %I', r);
    select count(*) into n from storage.objects where bucket_id = 'commander-exports';
    assert n = 0, r || ' must not see export objects';
    select count(*) into n from storage.objects where bucket_id = 'club-logos';
    assert n = 1, r || ' still sees other buckets';
    begin
      insert into storage.objects (bucket_id, name) values ('commander-exports', '42/x.csv');
      assert false, r || ' must not write export objects';
    exception when insufficient_privilege then null;
    end;
    begin
      update storage.objects set bucket_id = 'commander-exports' where bucket_id = 'club-logos';
      assert false, r || ' must not move an object into the export bucket';
    exception when insufficient_privilege then null;
    end;
    update storage.objects set name = name || '.x' where bucket_id = 'commander-exports';
    get diagnostics n = row_count;
    assert n = 0, r || ' must not change export objects';
    delete from storage.objects where bucket_id = 'commander-exports';
    get diagnostics n = row_count;
    assert n = 0, r || ' must not remove export objects';
    reset role;
  end loop;
end $$;

-- service_role (bypassrls, the only role Commander's routes use) reaches it.
do $$
declare n int;
begin
  set local role service_role;
  select count(*) into n from storage.objects where bucket_id = 'commander-exports';
  assert n = 1, 'service_role reads export objects';
  reset role;
end $$;

-- A pre-existing PUBLIC bucket of the same name is not silently trusted: the
-- migration leaves the row as it is (it never updates existing rows) and the
-- @live-proof predicate is false until it is fixed.
begin;
update storage.buckets set public = true where id = 'commander-exports';
select 'public-bucket-proof=' || (EXISTS (SELECT 1 FROM storage.buckets WHERE id='commander-exports' AND public=false))::text;
rollback;
