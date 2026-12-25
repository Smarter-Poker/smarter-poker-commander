-- @live-proof: (SELECT bool_and(has_table_privilege('service_role', t, 'SELECT,INSERT,UPDATE,DELETE') AND NOT has_table_privilege('service_role', t, 'TRUNCATE') AND NOT has_table_privilege('service_role', t, 'TRIGGER') AND NOT has_table_privilege('service_role', t, 'REFERENCES') AND NOT has_table_privilege('anon', t, 'SELECT') AND NOT has_table_privilege('authenticated', t, 'SELECT')) FROM unnest(array['public.commander_print_stations','public.commander_table_cash_received']) t)
-- The two tables of 20261225014850 kept what the database grants the service role
-- by default (TRUNCATE, TRIGGER, REFERENCES). The server only reads and writes rows.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
REVOKE ALL ON TABLE public.commander_print_stations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_print_stations TO service_role;
REVOKE ALL ON TABLE public.commander_table_cash_received FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_table_cash_received TO service_role;
COMMIT;
