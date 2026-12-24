-- @live-proof: NOT has_table_privilege('service_role', 'public.commander_cashier_drawers', 'DELETE') AND NOT has_table_privilege('service_role', 'public.commander_cashier_drawer_moves', 'UPDATE') AND NOT has_table_privilege('service_role', 'public.commander_cashier_drawer_moves', 'DELETE') AND has_table_privilege('service_role', 'public.commander_cashier_drawer_moves', 'INSERT')
-- Supabase grants every new public table to service_role in full. 20261218191243
-- granted what is needed without taking the rest away, so the server could delete
-- a drawer or rewrite a bank move. Moves are added only; a drawer is never deleted.
BEGIN;
SET LOCAL lock_timeout = '2s';
REVOKE ALL ON public.commander_cashier_drawers, public.commander_cashier_drawer_moves FROM service_role;
GRANT SELECT, INSERT, UPDATE ON public.commander_cashier_drawers TO service_role;
GRANT SELECT, INSERT ON public.commander_cashier_drawer_moves TO service_role;
COMMIT;
