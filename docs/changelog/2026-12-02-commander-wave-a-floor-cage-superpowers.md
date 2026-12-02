# 2026-12-02 — Commander Wave A: Floor, Desk, Dealer & Cage Superpowers

## Summary

Wave A delivers high-impact operational upgrades across the Waitlist Desk, Floor Map, Dealer Rotation, Time Billing, and Cashier Cage without introducing any unapplied database migrations or exceeding First-Load JS page budgets.

## Floor, Waitlist & Dealer Upgrades

- **Room PA Voice Announcer (`src/lib/commander/paAnnouncer.js`)**: Web Speech API voice paging with `localStorage` opt-in persistence (`commander_pa_enabled`), seat-call chime pre-roll via `soundEngine.playSeatCall()`, overlap cancellation, and safe SSR/no-TTS fallback.
- **Waitlist Priority Reorder (`pages/api/waitlist/reorder.js`) & Desk Power Panel (`src/components/commander/waitlist/DeskPowerPanel.jsx`)**: Staff-authenticated, venue-scoped queue reordering (`up`, `down`, `top`) and lazy-loaded desk power tools integrated into `pages/commander/waitlist/desk.js`.
- **Floor Map Heatmap Layers (`src/components/commander/floor/FloorHeatmapBar.jsx`)**: Lazy-loaded toolbar and deterministic `getTableHeatmapStyle` helper for `pages/commander/floor.js` across 5 live layers (`normal`, `open_seats`, `low_time`, `floor_calls`, `utilization`).
- **Dealer Push String Automation (`pages/api/dealers/push-string.js`, `src/components/commander/dealers/PushStringPanel.jsx`)**: Venue-scoped atomic dealer string rotation advancing every active table in sequence with automatic break rotation and activity logging, lazy-loaded into `pages/commander/dealer-rotation.js`.

## Cage, Compliance & Time-Billing Upgrades

- **Auto-Comp Accrual On Seat-Time Stop (`pages/api/time-billing/sessions/[id]/stop.js`)**:
  - Preserves all existing pause/meal-break subtraction, rate fallback, and venue scoping (`denyCrossVenue`).
  - Automatically accrues hourly comps from `commander_venue_settings.auto_comp_rate` upon session completion with 100% idempotency (`[AUTO-COMP:<session_id>]` guard) and non-blocking error handling, returning `auto_comp_awarded` in the response payload.
- **Title 31 Compliance Ledger (`pages/api/cashier/title31.js`)**:
  - Venue-timezone-aware business-day cash aggregation (`fetchVenueTimeZone` + `businessDayRange`) classifying players across Watch ($\ge \$2{,}000$), MTL ($\ge \$3{,}000$), and CTR ($\ge \$10{,}000$) thresholds while excluding voids, chip fills, table credits, and non-cash tenders.
- **Player Safety Boxes / Front-Money Chip Vault (`pages/api/cashier/player-boxes.js`)**:
  - Persists player vault custody inside `commander_venue_settings.desk_customization.tc_config.player_boxes` (zero unapplied migrations).
  - Supports `deposit`, `withdraw` (with strict `0.01..500000` numeric bounds and `Insufficient Box Balance` overdraft protection), and `close`, recording immutable per-box custody history and `commander_activity_log` audit entries.
- **Extended Venue Settings (`pages/api/settings.js`)**:
  - Added `dual_custody_threshold` (validated `0..100000`, default `500`) and `player_boxes` to `EXTENDED_CONFIG_KEYS` and hydrated settings output.
- **Cage Tools & Title 31 Drawer (`src/components/commander/cashier/CageComplianceDrawer.jsx` & `pages/commander/cashier.js`)**:
  - Lazy-loaded via `next/dynamic(..., { ssr: false })` from a compact `"Cage Tools & Title 31"` action button with live CTR/MTL alert badge.
  - Includes Title 31 live alerts + 1-click CSV export (`downloadCsv`), Interactive Denomination Counter (`$1`–`$5,000` chips + cash bills + expected bank variance), and Player Chip Vault custody workflows with printable custody receipts (`openPrintReport`).
  - Enforces Dual-Custody Manager/Owner PIN co-sign whenever a Void, Table Chip Fill, or Table Chip Credit exceeds `dualCustodyThreshold`.

## Verification

- Added comprehensive Vitest suite `tests/unit/wave-a-floor-cage-superpowers.test.js` covering PA announcer, heatmap modes, denomination & Title 31 helpers, Title 31 / Player Vault / Auto-Comp API handlers, API security contracts, and lazy-loading invariants.
