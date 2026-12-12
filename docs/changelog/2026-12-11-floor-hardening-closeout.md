# Tables & Floor Close-Out Audit, Wiring & Hardening (2026-12-11)

Follow-up hardening pass across the Tables & Floor screens, floor records/reports, urgent-call phone alerts, earned rewards / membership billing periods, Title Case enforcement, and the production floor sandbox probe.

## Root Causes Fixed

- **Floor Shift Report & Table Timeline (`pages/api/reports/floor-shift.js`, `pages/api/tables/timeline.js`, `src/lib/commander/floorRecords.js`, `FloorShiftReport.jsx`, `TableHistoryPanel.jsx`)**:
  - `floor-shift.js` and `timeline.js` omitted `resolved_at` from the `commander_floor_calls` query, so Time To Resolve always reported `"Not Recorded"` despite the database trigger. Added `resolved_at`, `call_resolved` timeline events, and `actor_id` resolution on must-move transfers.
  - Added a 24-hour rotation lookback + `windowStart` filter in `floor-shift.js` / `dealerPushStats` so the first dealer push of a shift is measured accurately.
  - Fixed `mustMoveFillStats` (`continue` instead of `break` on already-matched seats), DST fall-back shift calculation in `resolveReportWindow`, and malformed time rejection.
  - Kept the loaded shift report visible when a refresh fails and wired `useCommanderSync` for the `floor` tab in `staff-activity.js`.
- **Closeout Checklist & Close Day (`pages/api/floor/closeout-checklist.js`, `pages/commander/close-day.js`)**:
  - Filtered paired tablets against the venue's current `device_credential_version` and TTL so revoked/unpaired tablets do not show online.
  - Fixed `/commander/waitlist` 404 link -> `/commander/waitlist/desk`, deep-linked open floor calls with `?callId=`, and guarded `submitClose()` and Step 3 `Enter` against blocking items.
- **Urgent Call Phone Alerts & Settings (`pages/commander/settings.js`, `src/lib/commander/floorCallAlerts.js`, `pages/api/internal/floor-call-alerts.js`, `pages/api/notifications/push-subscribe.js`, `FloorPhoneAlerts.jsx`)**:
  - Hydrated `urgent_call_phone_alerts` in `settings.js` so the toggle reflects saved state across reloads.
  - Filtered non-UUID `staff_id` values before querying `commander_staff`, checked deactivated owners and active subscriptions, enforced Floor Calls role access on Stage 1 and `push-subscribe`, returned HTTP 500 on staff-sweep error, and added Commander SW host guidance + reachable iOS install hint.
- **Role Access & Shared Sync (`vendor/commander-shared`, synced from `Smarter-Poker/commander-shared#136`)**:
  - Added `admin` role to `roleAccess.js` (`COMP_ROLES`, `DEFAULT_PERMISSIONS`, `ROLE_ROUTE_ACCESS`) and capitalized `' (Current)'` in `AccountSwitcher.jsx`.
- **Floor Resilience, Assignments, Must-Move, Dealer Rotation & Rewards**:
  - Added `/commander/open-game` to `useClubSwitchFollow.js`, fixed `CommanderPowerHost.jsx` Undo `setBannerToast` object payloads, preserved last good data on refresh errors across `DashboardPulseBar`, `PushStringPanel`, `must-move`, `table-assignments`, `open-game`, and `table-tablets`.
  - Hardened bulk cash `table-assignments` conflict reporting + `tournament_id` requirement, `must-move-decline` 409 / session cleanup on `cash_out`, `must-move-status` physical seat checks + partial-retry reporting, `dealers/rotation` business-day boundary (`businessDayStartISO`), and `dealers/push-string` UUID validation.
  - Wired earned VIP play rewards into `compRateEarning.js`, tightened `REWARD_PLAN` guard in `venueRewards.js`, and mapped `daily/weekly/monthly/yearly` + earned rewards on self check-in.
  - Fixed remaining Title Case UI strings + 44px touch targets across floor screens and hardened `scripts/title-case-scan.mjs`.
- **Production Floor Sandbox Probe (`src/lib/probe/floorSandboxWorkflow.mjs`, `tests/e2e/floor-sandbox.spec.ts`)**:
  - Verified `resolved_at`, `floor/attention`, `tables/timeline`, `reports/floor-shift`, and `floor/closeout-checklist` during each sandbox run, recovered claimed calls + stuck tables in `restoreBaseline`, and moved `finally` teardown onto Playwright's out-of-page `APIRequestContext`.
