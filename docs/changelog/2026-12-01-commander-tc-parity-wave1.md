# 2026-12-01 — Club Commander Table Captain Parity Wave 1 (Core Floor, Waitlist, Tables, Must-Move, Floor Calls & Dealers)

## Summary
Wave 1 resolves all audited P0 defects and delivers Table Captain 1:1+ operational upgrades across all 12 Core Floor, Waitlist, Tables, Must-Move, Floor Calls, Dealer Rotation, Dealers, Open Cash Game, Game Types, Table Assignments, and Poker Room pages and their supporting APIs.

## Key Source Fixes (P0)
- **Waitlist Desk & Seating (`pages/commander/waitlist/desk.js`, `pages/api/waitlist/**`)**:
  - `POST /api/waitlist/seat` and `/[id]/seat` now honor exact `table_number`/`table_id`, dual-check occupancy, upsert both `commander_seats` and `commander_table_seats`, recompute `commander_games.current_players`, and remove the waitlist entry only after seat assignment succeeds.
  - Normalized stakes (`$1/$3` vs `1/3`) across waitlist, must-move, and games endpoints; enforced fail-closed venue ownership across all waitlist mutations; replaced blocking `alert()`/`confirm()` with `ConfirmDialog` and non-destructive `no_show` expiration with Undo.
- **Must-Move (`pages/commander/must-move.js`, `pages/api/games/must-move-status.js`, `pages/api/games/[id]/must-move.js`)**:
  - Switched `commander_seats` write to `.upsert(..., { onConflict: 'game_id,seat_number' })`, fixing HTTP 500 collisions on pre-created empty seats while syncing `commander_table_seats` and active sessions.
  - Made `GET /api/games/must-move-status` strictly read-only so Unlink persists permanently instead of re-linking on the next fetch.
- **Tables, Single Table & Floor Map (`pages/commander/tables.js`, `pages/commander/table/[id].js`, `pages/commander/floor.js`, `pages/api/tables/**`)**:
  - Repaired `/commander/table/[id]` (`data.table` unwrap, `session_id` unseat, valid dealer tablet links, AbortSignal-safe sync/refresh, live Waitlist-to-Seat wiring).
  - Fixed `useCommanderSync` AbortSignal crash in `tables.js`, replaced N+1 session polling with `sessions-batch`, and rendered live oval seat timers.
- **Game Types, Open Game, Table Assignments & Poker Room (`pages/api/game-types.js`, `pages/api/table-assignments.js`, `pages/api/games/**`, `pages/commander/{game-types,open-game,table-assignments,poker-room}.js`)**:
  - Removed cross-venue `Cache-Control: public, s-maxage=300` (now `private, no-store`) and redundant Bearer-only check after `guardManager` on `game-types.js` so PIN-terminal managers work cleanly.
  - Added Game Type & Stakes selector on Table Assignments Cash Game mode; enabled Omaha Hi-Lo (`plo8`/`omaha8`/`o8`/`omaha_hi_lo`) and rollback protection on Open Game; prevented Poker Room auto-open from overriding manual Close Room.
- **Floor Calls, Dealer Rotation & Dealers (`pages/api/floor-calls.js`, `pages/api/floor-call.js`, `pages/api/dealers/**`, `pages/commander/{floor-calls,dealer-rotation,dealers}.js`)**:
  - Eliminated HTTP 500 crash in `POST /api/floor-calls` (removed invalid `.catch()` on Supabase v2 builder), resolved responder names, added retry deduplication, and enforced strict venue scoping.
  - Returned `table_id` and `commander_tables` in `GET /api/dealers/rotations`, fixed Assign targeting, ended displaced dealer rotation on `push`, fixed `dealers.js` Rotate Modal table list and `include_ended=1` history, and added venue scoping + PATCH allowlist in `pages/api/dealers/[id].js`.

## Table Captain 1:1+ Upgrades (P1)
- Lazy-loaded `AddPlayerModal` (multi-game signup, source badges) and `TableChangeDrawer` on Waitlist Desk while keeping First-Load JS strictly within budget.
- Lazy-loaded `SeatActionDrawer` (Move Seat, Add Time, Pause/Meal Break, Missed Blinds, Hold Seat, Seat From Waitlist, Confirmed Unseat) on Tables and Single Table views; `FloorTableActionSheet` and live per-seat dots/floor-call alerts/Snap-To-Grid on Floor Map.
- Dynamic `/api/commander/game-types` catalog, live waitlist interest counts, and Must-Move auto-link on Open Cash Game.
- One-tap Push String automation, down count & 30-min push-due badges, and game certification warnings on Dealer Rotation & Dealers; SLA escalation timers and CSV export on Floor Calls.

## Regression Protection
- `tests/unit/wave1-waitlist-mustmove.test.js`
- `tests/unit/wave1-tables-floor.test.js`
- `tests/unit/wave1-games-room.test.js`
- `tests/unit/wave1-floorcalls-dealers.test.js`
