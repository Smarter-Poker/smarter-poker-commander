-- Fixture schema for scripts/ci/test-accounting-connections.sh: poker_venues
-- (bigint id, as production) and Supabase's default privileges, which grant
-- anon, authenticated and service_role every privilege on a new public table.
-- The migration must take those grants away itself. No production data.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
create table public.poker_venues (id bigint primary key, name text);
insert into public.poker_venues (id, name) values (7, 'Club Seven'), (9, 'Club Nine');
