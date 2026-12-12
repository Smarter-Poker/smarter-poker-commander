# Club Commander Tables & Floor Wave 3 Upgrades (2026-12-12)

## Summary
Completes all 20 Wave 3 reliability, hardware, and live-floor workflow upgrades across Club Commander Tables & Floor and its atomic PostgreSQL RPC layer:

1. **Physical Tablet Client Telemetry, Ping, Revocation & Wake Lock**:
   - `pages/commander/tablet/[tableNumber].js` and `pages/commander/dealer/[tableNumber].js` report battery/charging via `navigator.getBattery()` into `pages/api/dealer/tablet-data.js` heartbeats, react to `ping_requested_at` with an unmistakable flashing **Identify This Tablet** alert, and surface a clean **This Tablet Was Revoked Or Reassigned** re-pair recovery screen without clobbering fresh credentials on delayed 401s.
   - `pages/commander/dealer/[tableNumber].js` adds visibility-aware `navigator.wakeLock` and a persistent Offline/Reconnected queue banner.
2. **Silent Floor-to-Table Directives with Dealer Acknowledge**:
   - New `pages/api/floor/directives.js` (CAS-persisted in `desk_customization.floor_directives`), lazy `TableDirectiveModal.jsx` sender with quick presets & ack tracker on `table-tablets.js`, and live banner + one-tap **Got It** ack on both standalone tablet screens.
3. **Atomic PostgreSQL RPCs for Dealer Swap, Undo Push & Table-Change Seat Transfer**:
   - New migration `supabase/migrations/20261212160626_commander_floor_wave3_atomic_rpcs.sql` (`commander_floor_swap_dealers`, `commander_floor_undo_push`, `commander_floor_table_change_seat`) with PG17 fault-rollback, idempotency, DB-timestamp 5-minute undo enforcement, deterministic lock ordering (`tables -> games` and `tables -> dealers -> rotations`), and 2-connection race proofs in `scripts/ci/test-floor-operations.sh`.
   - Wired into `pages/api/dealers/swap.js`, `pages/api/dealers/undo-push.js`, `pages/api/floor/table-changes.js`, and lazy `TableChangeTransferModal.jsx` on `pages/commander/must-move.js`.
4. **Pre-Push Dealer Certification & Break-Fairness Guardrails**:
   - New `src/lib/commander/dealerPushPreview.js` and lazy `DealerRotationModals.jsx` showing per-dealer Downs Today & Since Break pills, pre-push certification mismatch warnings, and one-tap **Swap To Certified Dealer**.
5. **Overdue Seat-Hold/Meal-Break Alerts, Runner Dispatch/SLA, Loud-Room Cues & Pit Boss Wallboard TV Integration**:
   - New `pages/api/floor/seat-hold-action.js`, `src/lib/commander/floorUrgentAlertCue.js`, per-room alert thresholds in `Settings`, inline **Extend 15 Min** / **Pick Up Seat** actions in `FloorAttention.jsx`, per-runner workload & assignment in `call-fill-status.js` / `floor-calls.js`, and `useTvScreen` + density switcher + loud-room urgent flash on `/commander/displays/floor-wallboard` linked from TV Displays, Floor Map, and Tables.
6. **Floor Map Zones/Landmarks/Align, Seat-to-Waitlist Bridge, Open-Game Waitlist Blast, Offline Pit Sheet, Floor Audit & Quick Jump Bar**:
   - Landmarks, Named Pit Zones, and multi-select align/distribute in `FloorMapEditPanels.jsx` + `pages/api/floor/presets.js`; inline open-seat waitlist call/seat + cash table balance recommendations in `SeatWaitlistBridgeModal.jsx`; waitlist-prefill + auto-notify toggle in `open-game.js`; offline-cached printable Pit Sheet in `pitSheetSnapshot.js`; room-wide CSV-exportable `pages/api/floor/audit.js` + `FloorAuditPanel.jsx`; shared `⌘K`/`Ctrl+K`/`/` `FloorQuickJumpBar.jsx` and `useFloorWriteRecovery` across all floor consoles.
7. **Automated Field Coverage & Guides**:
   - Extended `tests/e2e/floor-field-resilience.spec.ts`, live hourly `Floor Sandbox Probe` (`floorSandboxWorkflow.mjs`), `Staff Training Guide`, `Manager Admin Guide`, and `staff-es.json`.

## First Load JS Budget Adjustment
- `/commander/tables` (`199.5 -> 201.0 kB`, limit `211.05 kB`): measured `209.75 kB` after integrating concurrent `main` PRs `#434`/`#436`/`#439` (`+1.11 kB` shared `CommanderLayout`/webpack runtime growth over pre-merge `208.64 kB`), while Wave 3 Tables components remain lazy-loaded behind `TablesWave3OpsDeck`.
- `/commander/cashier` (`203.3 -> 204.8 kB`, limit `215.04 kB`): untouched by Wave 3; measured `213.75 kB` after `#436` Star TSP100III cashier additions and shared webpack chunk map growth (`+1.27 kB` over pre-merge `212.48 kB`).
- `/commander/tablet/[tableNumber]` stays `3.69 kB` below its tightened `197.93 kB` limit (`194.23 kB`) via lazy `TabletWave3Overlays` and idle-warmed offline write helpers.

