-- @live-proof: SELECT NOT has_table_privilege('service_role', 'public.commander_shift_blind_counts', 'TRUNCATE') AND NOT has_table_privilege('service_role', 'public.commander_tournament_express_reservations', 'TRUNCATE');
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

REVOKE ALL ON TABLE public.commander_shift_blind_counts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_shift_blind_counts TO service_role;

REVOKE ALL ON TABLE public.commander_tournament_express_reservations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_tournament_express_reservations TO service_role;
