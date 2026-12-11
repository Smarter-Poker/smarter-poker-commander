-- The production shape of commander_floor_calls before 20261211200000 (from
-- scripts/ci/commander-schema-manifest.json), for the isolated proof only.
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create table public.commander_floor_calls (
  id uuid primary key default gen_random_uuid(),
  venue_id integer not null,
  table_number integer not null,
  reason text not null,
  description text,
  priority text default 'normal',
  status text default 'pending',
  called_by text,
  responded_by text,
  responded_at timestamptz,
  resolution text,
  created_at timestamptz default now()
);
insert into public.commander_floor_calls (venue_id, table_number, reason, priority, status, created_at)
values (1, 7, 'floor', 'urgent', 'pending', now() - interval '2 minutes'),
       (1, 3, 'brush', 'normal', 'pending', now() - interval '5 minutes');
