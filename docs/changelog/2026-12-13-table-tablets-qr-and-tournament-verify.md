# Table Tablets QR Scan-In, Cage-To-Tablet Auto-Seating, And Dealer Seat Verification

Date: 2026-12-13

## Summary

- **Cage-To-Tablet Tournament Auto-Seating & Dealer Verification**:
  - `POST /api/commander/tournaments/[id]/register` now auto-seats entrants whenever tournament tables are assigned (including pre-start `'scheduled'` and `'registration'` windows as well as `'running'`), creating auto-seated entries with `status = 'seated'` and `metadata.verified_at = null` (pending dealer verification).
  - Added `POST /api/commander/tournaments/[id]/entries/[entryId]/verify` to atomically transition `'registered'` / `'seated'` entries to `'active'` and stamp `metadata.verified_at`.
  - Updated `GET /api/commander/tournaments/[id]/floor-view` and `GET /api/commander/dealer/tablet-data` to return seated entries across `'registered'`, `'seated'`, and `'active'` with explicit `{ entry_id, status, verified, verified_at, pending_verification }` metadata.
- **Dealer QR Scan-In (Cash & Tournament)**:
  - Unified `POST /api/commander/dealer/player-scan-in` for both Cash and Tournament table tablets: scanning a player's member QR card at an open tournament seat registers, seats, and marks them `'active'` (verified) with starting chips in a single scan, while cash scan-ins seat and start their active time session.
  - Enabled open-seat QR scan-in (`TabletQrSeatModal`) and one-tap dealer seat verification directly on `/commander/tablet/[tableNumber]`, `/commander/dealer/[tableNumber]`, and `/commander/table-tablets`.
- **Cage Cashier & Tournament Director UI Fixes**:
  - **Fixed P0 Cashier Seat Display Toast Bug (`CashierSeatAndTournamentModal.jsx`)**: Reads assigned table/seat from `d.seat_assignment ?? d.entry ?? d`, displays crisp confirmation (`Registered For <Tournament> — Table <T>, Seat <S> (Sent To Table Tablet For Dealer Verification)`), and broadcasts `'tournaments'`, `'tables'`, and `'members'`.
  - **Upgraded TD Registration (`pages/commander/td/[tournamentId]/register.js`)**: Broadcasts both `'tournaments'` and `'tables'` on registration and cash-waitlist conversion, and surfaces an `"Auto-Added To Table <T>, Seat <S> — Awaiting Dealer Verification"` status pill and toast.
  - **Upgraded TD Players & Tables (`pages/commander/td/[tournamentId]/players.js` & `tables.js`)**: Stopped erasing `'seated'` into `'active'`, preserved `raw_status`, `verified`, and `pending_verification`, added `#SMARTERDESIGN`-compliant **Pending Verify** / **Verified** badges, added one-tap **Verify Seat** in the TD player action sheet, and added per-table pending verification counts and seat highlights on the TD Table Map.
  - **Staff & Manager Training Guides**: Documented **Dealer QR Scan-In (Cash & Tournament)** and **Cage-To-Tablet Tournament Verification** in `pages/commander/docs/staff-guide.js` and `pages/commander/docs/manager-guide.js`.
- **Table Tablets Fleet Reliability Fixes**:
  - Stabilized `TableDirectiveModal` against the 1-second live countdown tick so typed directive messages are never cleared mid-edit.
  - Fixed cross-table tournament player moves on `/commander/table-tablets` to pass `expected_seat: { table, seat }` for optimistic concurrency safety and added tournament seat verification to the player action menu.

## Regression Coverage

- Added end-to-end Playwright suite `tests/e2e/table-tablet-qr-and-verify.spec.ts` (registered in `scripts/ci/browser-specs.txt`) covering:
  1. Cage registration -> Tournament table tablet auto-add -> Dealer one-tap verify across `/commander/tablet/4` and `/commander/dealer/4`.
  2. Dealer QR scan-in on a tournament table (`/commander/tablet/4`) registering, seating, and activating a player with starting chips.
  3. Dealer QR scan-in on a cash table (`/commander/tablet/2`) seating a player with an active cash session.
  4. Table Tablets fleet console (`/commander/table-tablets`) 1-second tick stability on `TableDirectiveModal`, unverified player `Verify` menu action, and cross-table move `expected_seat: { table, seat }` payload verification.
  5. TD Players (`/commander/td/[tournamentId]/players`) and TD Tables (`/commander/td/[tournamentId]/tables`) **Pending Verify** indicators and one-tap **Verify Seat** transition.
