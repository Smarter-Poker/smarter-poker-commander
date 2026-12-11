-- Scratch fixture for scripts/ci/test-export-storage.sh: the production
-- shapes the export storage migration touches. storage.buckets and
-- storage.objects carry the columns the migration and its proof use, with
-- RLS on and a broad permissive policy standing in for the many permissive
-- policies production has on storage.objects, so the proof shows the
-- restrictive policy wins over them. commander_export_jobs is the production
-- column set before the migration.
create schema storage;
create table storage.buckets (
  id text primary key,
  name text not null unique,
  owner uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  public boolean default false,
  avif_autodetection boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  owner_id text
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text,
  owner uuid,
  owner_id text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  metadata jsonb,
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
alter table storage.buckets enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
create policy fixture_broad_objects on storage.objects for all to anon, authenticated using (true) with check (true);
create policy fixture_broad_buckets on storage.buckets for select to anon, authenticated using (true);

insert into storage.buckets (id, name, public) values ('club-logos', 'club-logos', true);

create table public.commander_export_jobs (
  id uuid primary key default gen_random_uuid(),
  venue_id integer,
  requested_by uuid,
  export_type text not null,
  date_from date,
  date_to date,
  filters jsonb,
  format text,
  status text,
  progress integer,
  file_url text,
  file_size integer,
  row_count integer,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz default now()
);
grant all on public.commander_export_jobs to service_role;

insert into public.commander_export_jobs (id, venue_id, export_type, format, status, file_url, row_count, expires_at)
values ('00000000-0000-4000-8000-000000000001', 42, 'players', 'csv', 'completed', 'data:text/csv;base64,YQ==', 1, now() + interval '7 days');
