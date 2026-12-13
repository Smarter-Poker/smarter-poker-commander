# Commander PIN, Card Time, Reports, Lockouts, And Canary Upgrade

Date: 2026-12-13

## Summary

Integrates the full post-incident Commander hardening and workflow upgrade suite:

1. **Unified Touch + Keyboard `StaffPinModal` And 5-Minute Role-Aware PIN Cache:**
   - Added `src/components/commander/shared/StaffPinModal.jsx` (registered `SatinDialog` id `staff-pin-verify`) supporting both touch keypad and hardware keyboard entry, preserving digits with a Try Again button on 5xx errors, and enforcing role checks before invoking actions.
   - Added `src/lib/commander/staffPinCache.js` for venue-scoped, server-signed (`sig`), role-checked 5-minute PIN session reuse.
   - Wired `StaffPinModal` and `staffPinCache` into `pages/commander/members/[id].js` and aligned `admin` role parity across `pages/commander/close-day.js`, `pages/commander/displays/tables.js`, and `src/components/commander/comps/tabs/compsShared.js`.
   - Fixed owner `display_name` attribution in `pages/api/my-commander-accounts.js` and `pages/api/check-subscription.js`, plus strict UUID guarding on `actorStaffId` in `pages/api/members/[id].js`.

2. **Member Card Time UX, Manager-Gated Deduct Time, Idempotency, Slip Printing, And Live Sync:**
   - Added manager-gated `manual_deduct` support in `pages/api/members/[id].js` with idempotent replay flagging (`replayed: true`) and seated table `broadcastTableSync`.
   - Upgraded `pages/commander/members/[id].js` with Add Time / Deduct Time mode toggle, quick presets above `Reason (Optional)`, `sessionStorage`-persisted `card_operation_id`, instant balance and history updates, `Old -> New` balance delta toasts, thermal/iframe slip printing (`src/lib/commander/cardTimeSlip.js`), wallet pass `loyalty-sync` refresh, and a collapsible Satin `Card Time History` with inline manager reversal.

3. **Venue-Wide Manual Time Adjustments Report & Active PIN Lockout Controls:**
   - Added `pages/api/reports/card-time-adjustments.js` and `src/components/commander/reports/CardTimeAdjustmentsSection.jsx`, wired into `pages/commander/reports/daily-summary.js` and `pages/commander/reports/index.js` with staff breakdown and formula-safe CSV export.
   - Added `pages/api/staff/pin-lockouts.js` (Owner/Manager/Admin read and clear of active `commander_rate_limits` rows) and `src/components/commander/staff/PinLockoutBanner.jsx` on `pages/commander/staff.js`.

4. **Critical-API 5xx Canary Checks, Playwright E2E, And Upstream Vendor Sync:**
   - Extended `src/lib/probe/loginBridgeProbe.mjs` with `runCriticalApiCanaryChecks` covering `/staff/verify-pin`, `/cashier/prepaid`, and `/members/[id]` for zero-5xx verification.
   - Added `tests/e2e/member-card-time.spec.ts` and registered it in `scripts/ci/browser-specs.txt`.
   - Synced 7 non-diverged upstream `vendor/commander-shared` files including client-side Next.js routing in `MemberDetailPanel.jsx` and `ScanMemberModal.jsx`.
