-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='public.commander_seat_open_calls'::regclass) AND (SELECT bool_and(has_table_privilege('service_role','public.commander_seat_open_calls',p)) FROM unnest(ARRAY['SELECT','INSERT','UPDATE']) p) AND NOT has_table_privilege('service_role','public.commander_seat_open_calls','DELETE') AND NOT has_table_privilege('service_role','public.commander_seat_open_calls','TRUNCATE,REFERENCES,TRIGGER') AND NOT has_table_privilege('anon','public.commander_seat_open_calls','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND NOT has_table_privilege('authenticated','public.commander_seat_open_calls','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
BEGIN;
SET LOCAL lock_timeout = '2s';
-- Preserve installed migration bytes while removing inherited service defaults.
REVOKE ALL ON public.commander_seat_open_calls FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.commander_seat_open_calls TO service_role;
COMMIT;
