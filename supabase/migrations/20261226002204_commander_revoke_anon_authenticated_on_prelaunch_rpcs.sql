-- @live-proof: SELECT NOT has_function_privilege('anon', 'public.commander_void_membership_gift_pass(bigint, uuid, uuid, text, text)', 'EXECUTE')
-- Explicit anon & authenticated EXECUTE revocation on pre-launch SECURITY DEFINER RPCs (2026-12-26)
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

REVOKE ALL ON FUNCTION public.commander_is_member_excluded_or_erased(bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_is_member_excluded_or_erased(bigint, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.commander_void_membership_gift_pass(bigint, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_void_membership_gift_pass(bigint, uuid, uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.commander_apply_knockout_bounty(uuid, uuid, uuid, numeric, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_apply_knockout_bounty(uuid, uuid, uuid, numeric, numeric, numeric, numeric) TO service_role;

REVOKE ALL ON FUNCTION public.commander_reverse_knockout_bounty(uuid, uuid, uuid, numeric, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_reverse_knockout_bounty(uuid, uuid, uuid, numeric, numeric, numeric, numeric) TO service_role;

REVOKE ALL ON FUNCTION public.commander_kiosk_register_tournament(uuid, bigint, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_kiosk_register_tournament(uuid, bigint, uuid, uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.commander_verify_venue_ledger_invariants(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_verify_venue_ledger_invariants(bigint) TO service_role;

NOTIFY pgrst, 'reload schema';
