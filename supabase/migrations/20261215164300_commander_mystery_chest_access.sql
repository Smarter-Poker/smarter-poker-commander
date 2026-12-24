-- @live-proof: has_table_privilege('service_role','public.commander_mystery_chest_draws','SELECT') and has_table_privilege('service_role','public.commander_mystery_chest_draws','INSERT') and has_table_privilege('service_role','public.commander_mystery_chest_draws','UPDATE') and not has_table_privilege('service_role','public.commander_mystery_chest_draws','DELETE,TRUNCATE,REFERENCES,TRIGGER')
-- Also narrow service_role on databases that ran the initial create with
-- implicit grants. Only the guarded restore trigger may remove a ticket.
BEGIN;
SET LOCAL lock_timeout = '4s';
REVOKE ALL ON public.commander_mystery_chest_draws FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.commander_mystery_chest_draws TO service_role;
COMMIT;
