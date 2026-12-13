# Table Tablets Wave 4 Closed-Loop Operations, Concurrency Hardening, And 12-Hour Soak

Date: 2026-12-13

## Summary

Wave 4 upgrades Club Commander's mounted table tablets, dealer tablets, fleet console, cashier handoffs, and production sandbox probe into a complete closed-loop floor operations platform.

### 1. Tournament APIs & Atomic Table Operations
- **Batch Table Roster Verification (`POST /api/commander/tournaments/[id]/tables/[tableNumber]/verify-batch`)**: Verifies all present seats and marks no-show seats as `Blinded Off` (`absent_marked`) in one idempotent request with `X-Idempotency-Key` support.
- **Incoming Move Arrival Verification & Move Orders (`move-player.js`, `verify.js`)**: Cross-table player moves record structured `incoming_move` metadata so source tables display live Move-Order Banners and destination tables display `Incoming Move` arrival badges with one-tap `Verify` (unless staff explicitly passes `auto_verify: true`).
- **In-Seat Rebuy / Add-On Runner Tickets & Bounty Knockouts (`runner-request.js`, `eliminate.js`)**: Tournament seats can dispatch `rebuy_runner` / `addon_runner` tickets and track `bounties_collected` during eliminations.
- **Staff-PIN Table Audit Drawer Feed (`GET /api/commander/tables/[id]/audit-drawer`)**: Returns the latest 25 table-scoped events (timestamp, kind, summary, actor) gated by a verified staff session.
- **Free-Roll `$0` Walk-Up Policy (`player-scan-in.js`, `settings`)**: Respects the venue's `allow_freeroll_tablet_walkup_reg` setting while continuing to enforce strict venue isolation, seat collision (`409 SEAT_OCCUPIED`), and self-exclusion checks.

### 2. Floor Operations & Tablet Data Feed Extensions
- **Unified `tablet-data` Feed (`pages/api/dealer/tablet-data.js`)**: Returns sanitized `tablet_ops`, `high_hand_ticker`, `outgoing_move_orders`, `runner_requests`, `incoming_holds` (waitlist / must-move seat holds with expiry state), and `next_tournament` with zero PII leakage on unpaired/public reads.
- **Fleet Pairing QR Wall Sheet, Heartbeat Telemetry & Power Modes (`pages/api/dealer/device-token.js`)**: Added `fleet_pairing_sheet` (15-minute bulk pairing tokens), `heartbeat` telemetry ingestion (`battery_pct`, `battery_charging`, `wake_lock`, `camera_permission`, `sync_mode`), and `fleet_power_mode` (`dim` / `wake`).

### 3. Mounted Table Tablet & Dealer Tablet UI Upgrades
- **Unified `Sit Player` Scanner & Rapid-Seat Mode (`TabletSeatScanModal.jsx`)**: Consolidated `Sit Player` / `Scan QR` into a single QR camera + Web NFC + USB wedge + manual entry modal with `Rapid Seat: Auto-Next Seat` persistence across consecutive open seats.
- **Batch Roster Verification Modal (`TabletBatchVerifyModal.jsx`)**: 44px touch checkboxes, individual `Verify` / `Mark Absent` toggles, `Verify All Present` CTA, and automatic offline queuing on transient network errors.
- **Offline Verification Queue & Connection Sync Strip (`tabletOfflineQueue.js`, `TabletStatusStrip.jsx`)**: Scoped `localStorage` queue carrying stable UUID `X-Idempotency-Key` headers with automatic FIFO flush on reconnect, `Live` / `Polling` / `Offline - N Queued` status pill, cash `High Hand` ticker pill, and instant `EN / ES` language toggle.
- **Break Chip Count Keypad (`DealerChipCountModal.jsx`)**: Seat 1 -> Seat 9 break stepper with touch keypad (`0-9`, `.`, `K`, `000`, `Clear`, `Save & Next`) and live Table Total Chips vs Expected Table Average readout.
- **Staff-PIN Table Audit Drawer (`TabletAuditDrawer.jsx`), Dealer Badge Push-In Handoff Strip, Move-Order Banners, Waitlist/Must-Move Hold Actions (`Arrived` / `Release`), and Instant Remote Revoke Wipe**.

### 4. Fleet Console, Cashier & Print Upgrades
- **Printable Pairing QR Wall Sheet Modal (`FleetPairingQrSheetModal.jsx`)**: Bulk table selection, offline SVG QR tiles, live 15-minute expiry countdown, and dedicated `@media print` wall-sheet layout.
- **Fleet Telemetry Badges (`TabletFleetPanels.jsx`)**: Per-table Battery %, Low-Battery alert badges, Sync Mode (`Live` / `Polling` / `Offline`), and Camera status indicators.
- **Move Slips & Cashier/TD Alignment (`receiptTemplates.js`, `CashierSeatAndTournamentModal.jsx`, TD Players/Tables/Register)**.

### 5. Production Sandbox Probe, 12-Hour Soak, Concurrency E2E, Guides & Spanish i18n
- **Extended Floor Sandbox Probe (`src/lib/probe/floorSandboxWorkflow.mjs`)**: Added the zero-money `tablet_qr_and_verify` probe phase verifying `GET /api/commander/dealer/tablet-data` (including zero PII leakage on staff and public views), sandbox member QR scan-in onto Table 1 Seat 1 (with Texas zero-balance `NO_TIME` safety so `timed_sessions` remains strictly `0`), live `tablet-data` readback, and guaranteed `finally`-wrapped `player-unseat` teardown. Proven with unit tests in `tests/unit/floorSandbox.test.js` and `tests/unit/helpers/floorSandboxRoom.js`.
- **12-Hour Simulated Tablet Soak (`tests/e2e/tablet-soak.spec.ts`)**: Mirrors `tests/e2e/tv-soak.spec.ts` across 48 simulated 15-minute steps on both `/commander/tablet/1` (6 seated cash players + timers + High Hand ticker) and `/commander/dealer/1` (tournament table), exercising offline/online pulses and periodic seat modal cycles while asserting zero `pageerror`s and bounded intervals, DOM nodes, and JS heap.
- **Wave 4 Closed-Loop & Two-Device Concurrency E2E (`tests/e2e/table-tablets-wave4-workflows.spec.ts`)**: Deterministic multi-context Playwright suite covering Cage vs Dealer Seat 3 collision (`409 SEAT_OCCUPIED`), Move-Order Banner & Incoming Move verify, Batch Verify Roster & dual-operator idempotent Verify, Offline Verify Queue auto-flush, Unified Sit Player + Rapid Seat + EN/ES + High Hand + Remote Revoke Wipe, Break Chip Count keypad (`25.5 + K -> 25,500`), and Fleet Pairing QR Wall Sheet + Telemetry badges. Registered both specs in `scripts/ci/browser-specs.txt`.
- **Updated Staff Guide, Manager Guide & Spanish Translations**: Updated `pages/commander/docs/staff-guide.js`, `pages/commander/docs/manager-guide.js`, and `src/lib/commander/i18n/staff-es.json`.
