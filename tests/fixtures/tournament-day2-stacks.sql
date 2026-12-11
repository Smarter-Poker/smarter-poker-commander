-- Apply to a fresh local database. These rows are independent of club data.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role'::text $$;
CREATE TABLE public.commander_tournaments(id uuid PRIMARY KEY, venue_id integer, status text,
  settings jsonb, current_level integer, actual_start timestamptz, ended_at timestamptz, updated_at timestamptz);
CREATE TABLE public.commander_tournament_entries(id uuid PRIMARY KEY, tournament_id uuid REFERENCES public.commander_tournaments,
  status text, current_chips integer, metadata jsonb, table_number integer, seat_number integer);
INSERT INTO public.commander_tournaments VALUES ('00000000-0000-4000-8000-000000000001',118,'registration','{}');
INSERT INTO public.commander_tournament_entries VALUES
 ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001','seated',17000,'{"bags":1}',4,8),
 ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001','seated',13000,'{"bags":1}',4,4);
\ir ../../supabase/migrations/20261211012500_commander_merge_day2_stacks.sql
CREATE FUNCTION pg_temp.check_stack_merge() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  e uuid := '00000000-0000-4000-8000-000000000001';
  one jsonb := '{"id":"00000000-0000-4000-8000-000000000010","chips":20000,"previous_chips":17000,"previous_metadata":{"bags":1},"metadata":{"bags":2}}';
  bad jsonb := '{"id":"00000000-0000-4000-8000-000000000011","chips":16000,"previous_chips":15000,"previous_metadata":{"bags":1},"metadata":{"bags":2}}';
BEGIN
  ASSERT NOT has_function_privilege('authenticated','public.commander_merge_day2_stacks(uuid,integer,jsonb)','EXECUTE');
  ASSERT has_function_privilege('service_role','public.commander_merge_day2_stacks(uuid,integer,jsonb)','EXECUTE');
  BEGIN
    PERFORM public.commander_merge_day2_stacks(e,119,jsonb_build_array(one));
    RAISE EXCEPTION 'accepted wrong club';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  BEGIN
    PERFORM public.commander_merge_day2_stacks(e,118,jsonb_build_array(one,bad));
    RAISE EXCEPTION 'accepted a stale bag receipt';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  ASSERT (SELECT current_chips=17000 FROM public.commander_tournament_entries WHERE id=(one->>'id')::uuid);
  ASSERT public.commander_merge_day2_stacks(e,118,jsonb_build_array(one))=1;
  BEGIN
    PERFORM public.commander_merge_day2_stacks(e,118,jsonb_build_array(one));
    RAISE EXCEPTION 'replayed a bag';
  EXCEPTION WHEN serialization_failure THEN NULL; END;
  ASSERT (SELECT current_chips=20000 AND table_number=4 AND seat_number=8 FROM public.commander_tournament_entries WHERE id=(one->>'id')::uuid);
END
$$;
SELECT pg_temp.check_stack_merge();
