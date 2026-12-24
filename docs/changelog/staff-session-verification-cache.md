# Staff Session Verification Coalescing and Bounded Short-TTL Cache

## Summary

Eliminates redundant per-request `commander_staff` and `commander_subscriptions` database round-trips (`69,920` calls/day at `106.5ms` average) during concurrent dashboard page loads and polling while preserving synchronous cryptographic HMAC verification, synchronous session TTL enforcement, defensive object immutability, and immediate mutation invalidation.

## Root Cause

During the local auth rewrites (`e8ddb801ef` on 2026-07-26 and `20d32ec6ea` on 2026-08-19), `verifyStaffSession` and `requireStaff` in `src/lib/commander/auth.js` verified HMAC signatures synchronously and then queried `commander_staff` (and `commander_subscriptions` fallback for owners) unconditionally on every request with no in-flight Promise coalescing and no short-TTL positive verification cache. Even after `_platformSessionAlive` was added for `fn_ca_player_session_live` in `b11e79d889` (`#279`), every Commander dashboard load firing 6-12 parallel API requests with the same signed `x-staff-session` header hit PostgREST 6-12 times concurrently.

## Permanent Source Fix and Hardening

1. **Synchronous HMAC and TTL Gate Before Any Cache or DB Work (`src/lib/commander/auth.js`)**
   - `verifySessionSignature(sessionData)` and `PIN_SESSION_TTL_MS` / `OWNER_SESSION_TTL_MS` checks execute synchronously at the start of `verifyStaffSession` before `platformSessionVerdict`, before cache reads, and before any database query. Forged, unsigned, tampered, or expired tokens never touch cache or Supabase.
   - Concurrent `platformSessionVerdict` checks for the same `user_id|sid` also coalesce in flight.

2. **Bounded 512-Entry LRU Positive Cache (15s TTL) and In-Flight Promise Coalescer (`src/lib/commander/auth.js`)**
   - Added `STAFF_VERIFY_CACHE_TTL_MS = 15_000` and `STAFF_VERIFY_CACHE_MAX_ENTRIES = 512` covering `verifyStaffSession` Path 1 (PIN session by `id`), Path 2 (owner/user session by `user_id + venue_id + role`, including `commander_subscriptions` fallback), and `requireStaff` (`user.id + venueId`).
   - Per-token claims (`pin_updated_at` vs `session_ts`/override issuance, `receipt_auth`, owner `display_name`, and `allowedRoles` in `requireStaff`) are evaluated per request on both cached and fresh lookups.
   - Returned `staff` objects and nested `permissions`/`profiles` are defensively cloned (`structuredClone` with fallback) so route-level mutations cannot poison concurrent or subsequent cached reads.
   - Transient database errors and negative (`INVALID_STAFF` / `NO_VENUE`) lookups are never cached.

3. **Immediate Mutation Invalidation Across Staff and Subscription Writers**
   - Exported `invalidateCommanderStaffCache({ staffId, userId, venueId })` and `clearCommanderStaffCacheForTests()` from `src/lib/commander/auth.js`, with monotonic invalidation sequence tracking so pre-invalidation in-flight reads can never repopulate stale entries.
   - Wired `invalidateCommanderStaffCache` into `pages/api/staff/index.js`, `pages/api/staff/[id].js`, `pages/api/staff/change-pin.js`, `pages/api/admin/owner-staff-pin.js`, `pages/api/create-subscription.js`, `src/lib/commander/billingState.js`, `pages/api/internal/billing-event.js`, and `pages/api/webhooks/stripe/events.js`.
   - Pinned behavior and static route coverage in `tests/unit/staffSessionVerificationCache.law.test.js`.
