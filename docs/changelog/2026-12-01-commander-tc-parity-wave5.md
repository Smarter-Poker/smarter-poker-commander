# 2026-12-01 — Club Commander Table Captain Parity Wave 5 (Dashboard, Staff, Ops, Close Day, Reports, Analytics, Exports, Settings, Admin, Auth & Docs)

## Summary
Wave 5 completes the Club Commander end-to-end Table Captain 1:1+ parity overhaul & P0 bug eradication across all 38 remaining Dashboard, Staff, Time Clock, Schedule, Shift Handoff, Incidents, Room Presets, Close Day, Reports Hub + 9 Sub-Reports, Analytics, Activity, Churn Prediction, Exports, Settings, System Info, Auth/Login/Register/Onboarding, Admin Portal, PWA/Downloads/Install, and Docs screens and APIs.

## Key Source Fixes (P0)
- **Dashboard, Staff, Time Clock & Schedule (`pages/commander/{dashboard,staff,time-clock,schedule}.js`, `pages/api/{staff,time-clock,schedule}/**`)**:
  - Fixed Dashboard Upgrade Modal minimum-tier resolution and Free While In Beta pricing; deduplicated feature links; fixed venue-timezone Hard Stop countdown.
  - Fixed bcrypt `pin_hash` Edit Staff blocker so profile/role/permission updates save without forcing a new PIN; redacted `pin_code`/`pin_hash` before audit logging; enabled PIN-terminal managers on `generate-claim.js`; added `?include_inactive=true` & Reactivate; HTML-escaped `printQRBadge`.
  - Fixed dead Camera QR scanner on `time-clock.js` (mount `<video>` before attaching `srcObject`, eliminated stale `[]` closure & webcam leaks, kept overnight shifts visible past midnight).
  - Removed hardcoded mock `'Club JAQK Demo Staff'` fallback in `schedule.js`, removed public CDN caching (`private, no-store`) & added `denyCrossVenue` on `schedule/shifts.js`, added PATCH shift editing, and lazy-initialized Twilio in `schedule/broadcast.js`.
- **Shift Handoff, Incidents, Room Presets & Close Day (`pages/commander/{shift-handoff,incidents,room-presets,close-day}.js`, `pages/api/{shift-handoff,incidents,room-presets,close-day}*`)**:
  - Fixed `close-day.js` `forceCloseAll()` (replaced 405 PUT / invalid `'closed'` status with atomic server-side close resetting open tables to `'available'`, closing sessions/waitlist, and setting `room_open = false`), enforced Manager/Owner PIN on Step 3, and fixed PIN-terminal revenue fetch.
  - Opened `room-presets.js` to `floor`/`dualrate` matching `roleAccess.js`, removed Bearer-only token guard on Hard Stop / Auto-Comp Save, fixed canonical lowercase `game_type` + `current_game_id` + venue-timezone tournament times.
  - Returned `reported_by_name` and `table_number` in `GET /api/incidents`, searched `players_involved`, fixed PIN auth on `incidents/[id].js`, and fixed `shift-handoff.js` error visibility, PIN staff ID handling, and duplicate Acknowledge guard.
- **Reports Hub, All 9 Sub-Reports, Analytics, Activity, Churn & Exports (`pages/commander/reports/*`, `{analytics,activity,churn-prediction,exports}.js`, `pages/api/{reports,analytics,activity,ai/churn-prediction,exports,tax/w2g}*`)**:
  - Unified PIN-compatible `guardStaff`/`guardManager` + `denyCrossVenue` + `Cache-Control: private, no-store` across all report/analytics/export APIs.
  - Fixed `table-utilization.js` HTTP 500 (`started_at` instead of nonexistent `created_at`), 9x seat-hour inflation, and venue-TZ peak hours; fixed `waitlist-metrics.js` column names (`player_phone`, `last_called_at`) and silent error discarding; fixed `player-activity.js` missing `venue_id` & real columns (`last_visit`, `total_visits`, `membership_tier`); scoped `tournament-results.js` by `venue_id`.
  - Added venue-scoped `GET /api/reports/audit-logs` outside Admin PIN middleware for `staff-activity.js`; included `time_purchase` & `membership` and excluded voids in `daily-summary.js` / `reports/summary.js`.
  - Fixed `churn-prediction.js` AbortSignal sync crash, cross-venue leak, and in-place sort mutation; migrated `activity.js` to `commanderFetch` + live `GET /api/activity`; fixed Hendon Mob sorting/truncation/prizepool/walk-ins and added streaming `GET /api/exports/[id]/download`.
- **Settings, System Info, Auth, Admin Portal, PWA & Docs (`pages/commander/{settings,system-info,downloads,install,login,register,onboarding,index}.js`, `admin/*`, `docs/*`, `pages/api/{settings,system-info,check-subscription,create-subscription,leads,onboarding/request,admin/**}`)**:
  - Locked down `/api/admin/*` & `pin-setup.js` against cross-tenant venue-manager privilege escalation, removed mass-assignment in `admin/venues/[id]/settings.js`, enforced `owner`-only `security_gate_enabled` in `pages/api/settings.js`, and enforced auth on `pages/api/system-info.js`.
  - Wired Forgot Password modal & visible Remember Me on `login.js`, fixed non-owner `commander_staff` resolution in `check-subscription.js`, fixed bricked `?tier=home_game` signup & dead Apply Promo button on `register.js`, fixed dead `/terms` links, fixed `admin/pilots.js` TX/NV state codes, wired all 4 `AuditLogViewer` filters, aggregated real `admin/venues` KPIs, created `public/manifest.json`, and updated Docs routes & layout accuracy.

## Table Captain 1:1+ Upgrades (P1)
- Lazy-loaded Dashboard Live Room Pulse Bar + `'/'` Quick-Jump search; Time Clock 4-digit PIN Keypad punch mode + Break tracking + Payroll CSV; Schedule Copy Previous Week + Coverage Gap footer; Close Day full Z-Report with cash count variance + 14-day history; Incidents member/table pickers & Ban/Exclusion bridge; Shift Handoff cage count & PIN counter-signature; Room Presets Capture Live Floor.
- Shared `src/lib/commander/reportExport.js` (formula-safe CSV + HTML-escaped Print) across all 10 report pages, 7x24 venue-TZ utilization heatmap, actionable Win-Back outreach on Churn Prediction, full W-2G acknowledgment/EIN/1096 CSV on Tax Compliance, and streaming downloads on Exports.
- Comprehensive Venue Settings (operating hours, IANA timezone/rollover, Hard-Stop, Test SMS, Kiosk Exit PIN, per-game comp/time rates), System Diagnostics Console (commit SHA, Realtime RTT probe, display fleet heartbeats, diagnostics JSON copy), Staff Quick-PIN Login modal, PWA one-tap install + Per-Station QR Launcher, and searchable Operations Docs.

## Regression Protection
- `tests/unit/wave5-dashboard-staff.test.js`
- `tests/unit/wave5-ops-closeday.test.js`
- `tests/unit/wave5-reports.test.js`
- `tests/unit/wave5-analytics-exports.test.js`
- `tests/unit/wave5-settings-admin-auth.test.js`
