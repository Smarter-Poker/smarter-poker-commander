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
 *
 * 2026-12-20 (RATELIMIT-ONE-COUNTER-PER-CAP-1): the vendored bridgeRequest
 * rate-limits with the VENDOR limiter, which it imports by relative path, so
 * a `limit` handed to it was counted outside Commander's limiter
 * (src/lib/apiRateLimit.js: signed staff-session counter, bounded store).
 * bridgeRequest here counts the request on Commander's limiter itself, at the
 * same point the vendored one would (after the method check, before auth),
 * and never passes `limit` on, so the vendor limiter is not run. LIMITS is
 * Commander's own. This file is the ONE entry in VENDOR_LIMITER_STRIPPED in
 * scripts/check-vendor-drift.mjs (CHECK E); the law test
 * tests/unit/rateLimitOneCounterPerCap.law.test.js proves the vendor limiter
 * stays uncalled.
 */
import { bridgeRequest as sharedBridgeRequest, mapRpcError, getUserScopedClient } from '@smarter-poker/commander-shared/lib/home-games/rpcBridge';
import { requireServiceRoleKey } from '../commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../apiRateLimit';

export async function bridgeRequest(req, res, options = {}) {
  requireServiceRoleKey('home-games/rpcBridge');
  const { limit, ...rest } = options || {};
  const method = rest.method === undefined ? 'POST' : rest.method;
  const allowed = Array.isArray(method) ? method : [method];
  // A wrong method is answered 405 by the shared bridge and is not counted,
  // exactly as before.
  if (limit && allowed.includes(req.method) && !applyRateLimit(req, res, limit)) {
    return { ok: false, status: 429, body: null, _alreadyResponded: true };
  }
  return sharedBridgeRequest(req, res, rest);
}

export { mapRpcError, LIMITS, getUserScopedClient };
export default { bridgeRequest, mapRpcError, LIMITS, getUserScopedClient };
