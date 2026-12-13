# Card Time Optional Reason And Verify-PIN 500 Fix (2026-12-13)

## Cause
1. `pages/api/staff/verify-pin.js` chained `.maybeSingle().catch(() => ({ data: null, error: null }))` on a Supabase Postgrest query builder (`PostgrestFilterBuilder`). Postgrest builders are `PromiseLike` objects implementing only `.then()` (no `.catch()` or `.finally()`), so every valid Staff PIN verification threw `TypeError` and returned HTTP 500 `Internal Server Error` across all 15 PIN-protected screens.
2. `tests/unit/helpers/memoryDb.js` (and `cmdcHarness.js`, `cmdgHarness.js`, `w2cHarness.js`) returned native `Promise`s from `.maybeSingle()` and `.rpc()`, masking the `.catch()` crash during unit tests.
3. `pages/commander/members/[id].js` and `pages/api/members/[id].js` rejected manual Add Time (and card adjustment reversals) when `card_reason` was left blank, even though `commander_adjust_card_minutes` only requires a non-empty receipt label.
4. Similar bugs found during audit:
   - `vendor/commander-shared/src/lib/gates/premiumFeatureGate.js` (and upstream `commander-shared`) contained four direct `.rpc(...).catch(...)` / `.upsert(...).catch(...)` calls on Supabase builders.
   - `pages/commander/members/[id].js` hardcoded `['floor', 'manager', 'dualrate', 'owner', 'cashier']` in its PIN modal instead of `hasRole(verifiedStaff, CASHIER_VIEW_ROLES)` (rejecting `admin` and `gm`), and called `crypto.randomUUID()` without a fallback.
   - `vendor/commander-shared/src/components/commander/members/MemberDetailPanel.jsx` (and upstream `commander-shared`) did not forward `x-staff-override` / `override_staff_session` after PIN verification and omitted `admin`, `gm`, and `cashier`.

## Repair And Protection
- Replaced `.maybeSingle().catch(...)` in `pages/api/staff/verify-pin.js` with `.maybeSingle().then((r) => r, () => ({ data: null, error: null }))`.
- Made `card_reason` optional in `pages/commander/members/[id].js` (Add Time and Reversal) and `pages/api/members/[id].js`, supplying default receipt reasons (`Manual time addition` / `Card adjustment reversal`) while preserving idempotency (`card_operation_id`), manager-only reversal gating, and single-purpose update isolation.
- Aligned PIN modal role checks in `pages/commander/members/[id].js` with `CASHIER_VIEW_ROLES` and added a UUIDv4 fallback for `generateOperationUuid()`.
- Fixed upstream `Smarter-Poker/commander-shared#169` (`premiumFeatureGate.js` and `MemberDetailPanel.jsx`), synced both files via `scripts/sync-vendor-from-upstream.sh`, and removed the reconciled `lib/gates/premiumFeatureGate.js` entry from `scripts/ci/vendor-upstream-divergence.json`.
- Hardened `tests/unit/helpers/{memoryDb,cmdcHarness,cmdgHarness,w2cHarness}.js` to return strict thenable-only `PromiseLike` objects from `maybeSingle()` and `rpc()`.
- Added permanent regression tests `tests/unit/noSupabaseBuilderCatch.law.test.js` and `tests/unit/cardTimeAndVerifyPin.test.js`.
