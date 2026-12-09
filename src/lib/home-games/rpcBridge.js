/**
 * Home-games RPC bridge (shim over the vendored commander-shared module).
 *
 * 2026-12-09 (security wave 5): the vendored bridgeRequest verifies the
 * caller's token with a client built from
 * `SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY`. With the
 * service key missing it now throws ServiceRoleKeyMissingError instead.
 * getUserScopedClient (the caller's own token on the anon key, so auth.uid()
 * resolves inside the RPC) is unchanged: that is not a fallback.
 * Upstream fix:
 * docs/upstream-patches/2026-12-09-commander-shared-no-anon-fallback.patch.
 */
import { bridgeRequest as sharedBridgeRequest, mapRpcError, LIMITS, getUserScopedClient } from '@smarter-poker/commander-shared/lib/home-games/rpcBridge';
import { requireServiceRoleKey } from '../commander/serviceRoleKey';

export async function bridgeRequest(req, res, options) {
  requireServiceRoleKey('home-games/rpcBridge');
  return sharedBridgeRequest(req, res, options);
}

export { mapRpcError, LIMITS, getUserScopedClient };
export default { bridgeRequest, mapRpcError, LIMITS, getUserScopedClient };
