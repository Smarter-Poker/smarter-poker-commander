# 2026-12-02 — Club Commander Wave F: Comprehensive Tournament Suite & Clock Overhaul

## Summary
Wave F modernizes the entire Club Commander tournament lifecycle end-to-end — from industry-standard 12-template Big Blind Ante (BBA) structure authoring to server-drift-corrected multi-TV clocks, rapid USB/keyboard registration, TDA Rule 27 odd-chip racing, live ICM/Chip-Chop deal calculation, chip reconciliation variance tracking, post-tournament closeout checklists, and permanent regression law coverage.

## What Changed

### 1. Vendored Tournament Templates & Structure Authoring (`vendor/commander-shared`)
- **`tournamentTemplates.js`**: Expanded to 12 industry-standard BBA structures (Daily Deepstack, Nightly Turbo, Weekend Major, Bounty Hunter, Rebuy Madness, Satellite Qualifier, Progressive Knockout, Mystery Bounty, Hyper-Turbo Shootout, PLO Deepstack, Multi-Day Monster Stack, and Club Freeroll Qualifier), each with >= 20 monotonic play levels, `ante === big_blind`, >= 2 scheduled color-up breaks, and `#SMARTERDESIGN` colors. Added pure helpers `applyBigBlindAnte`, `extendBlindStructure`, `scaleBlindDurations`, and `analyzeBlindStructure`.
- **`BlindStructureEditor.jsx`**: Added live Structure Analytics Bar (Starting BB, Late-Reg close time/BB, Est. Runtime, BBA status), 1-tap **Apply BBA**, **+5 Levels Auto-Extend**, bulk **Duration Scaler**, and per-break **Color-Up Denomination** selectors.
- **`CreateTournamentModal.jsx`**: Wired category filter pills (`TEMPLATE_CATEGORIES`), all 12 templates, Mystery Bounty / PLO / Freeroll / PKO formats, and live structure analytics preview.

### 2. Tournament Clock API & Core TD Console
- **`pages/api/tournaments/[id]/clock.js`**:
  - Exported pure helpers `isBigBlindAnte(row)` and `findNextColorUp(structure, currentIndex, remainingSeconds)`.
  - Added `server_now`, `server_now_ms`, `is_bba`, and `next_color_up` to GET and POST responses.
  - Upgraded `action: 'set_level'` with 0-based `level_index` clamping and added `action: 'adjust_time'` accepting integer `delta_seconds` clamped to `[-3600, +3600]` while preserving all 9 `CARRIED_CLOCK_FIELDS`, `commander_clock_write`, `guardWriteStaff`, `denyCrossVenue`, and `checkAndExecuteAutoBreak`.
- **`pages/commander/td/[tournamentId]/clock.js`**: Added server-clock drift correction (`server_now_ms`), persisted Voice PA announcements via `paAnnouncer.js`, `±1 Min` / `±5 Min` quick time adjusters (`adjust_time`), Jump To Level (`set_level` with `level_index`), and live BBA / Next Color-Up badges.
- **`pages/commander/td/[tournamentId]/index.js`**: Replaced raw `json.data` reads with `apiData(json)`, synced live countdown clock with `/clock`, and added BBA badge, Next Color-Up callout, and 1-tap **Announce Blinds** PA trigger.
- **`pages/commander/td/[tournamentId]/players.js`**: Eliminated all raw `json.data` / `res.data` reads in favor of `apiData()`, hardened chip validation and elimination/restore error handling, and aligned palette/contrast to `#SMARTERDESIGN`.
- **`pages/commander/td/[tournamentId]/register.js`**: Hardened fatal `<LoadError>` rendering, added rapid keyboard & USB barcode/QR scan registration (`/api/commander/members/scan`) with auto-refocus and member restriction guards, fixed `isLateRegClosed` across `paused`/`final_table`/`hand_for_hand` states, and removed off-palette colors.

### 3. TD Operations Pages (Tables, Color-Up, Payouts, Chips, Dealers, Reports, Results)
- **`pages/commander/td/[tournamentId]/tables.js`**: Replaced all raw `json.data` reads with `apiData(json)`, wired `<LoadError>`, and added per-table **Before -> After Player Count Delta** badges in Balance Moves preview.
- **`pages/commander/td/[tournamentId]/color-up.js`**: Switched to `apiData(json)` and added a built-in **TDA Rule 27 Odd-Chip Race Calculator** with denomination presets, By Count / By Value toggle, exact `Math.ceil` award math, and **Copy Race Instructions**.
- **`pages/commander/td/[tournamentId]/payouts.js`**: Added a collapsible **ICM & Chip-Chop Deal Calculator** wired to `calculateICM`, `calculateChipChop`, and `formatPrize` (with 100% Pool Verified cent reconciliation and official modal handoff), plus a dedicated **Prize Pool Vs Bounty Pool Separation** card for Bounty/PKO/Mystery Bounty events.
- **`pages/commander/td/[tournamentId]/chips.js`**: Switched to `apiData(json)` and added total chips-in-play reconciliation (`entries * starting_chips + rebuys * rebuy_chips + addons * addon_chips`) with a live **Chip Audit Variance** pill (`Balanced` / `+X` / `-X`).
- **`pages/commander/td/[tournamentId]/dealers.js` & `reports.js`**: Hardened all API reads with `apiData(json)` and Title Case formatting.
- **`pages/commander/td/[tournamentId]/results.js`**: Added a persistent **Post-Tournament Closeout Checklist** tracking **Entries Reconciled**, **Prize Pool Paid**, **Chip Count Verified**, and **Hendon Mob Exported**.

### 4. TV Displays, Settings, Controls & Public Pages
- **`pages/commander/tournaments/[id]/clock-display.js`**: Fixed `lateRegCloseDate` to count non-break play levels (returning `null` for `lateRegLevels <= 0`), added half-RTT `computeServerDrift` synchronization (`server_now_ms`), upgraded **BBA** (`formatAnteLabel`) and **Next Color-Up** (`resolveNextColorUp`) readouts, and added optional **Voice PA** via `paAnnouncer.js`.
- **`pages/commander/tournaments/[id]/structure-display.js`**: Added header/row **BBA** badges, prominent **Late Reg Cutoff** divider banner, and formatted Color-Up chip tags.
- **`pages/commander/tournaments/[id]/settings.js` & `pages/commander/tournament-settings.js`**: Unified blind editing on `<BlindStructureEditor>` with `startingChips` / `lateRegLevels` analytics and upgraded **Save As Venue Template** (`POST /api/commander/tournaments/templates`) with inline feedback.
- **`pages/commander/tournaments/index.js`, `public.js`, `clock-setup.js`, `tournament-controls.js`, `tournament-maintenance.js`, `tournament-leaderboards.js`, `seating-display.js`, `leagues.js`**: Added BBA & Starting BB badges, public `<LoadError>` + `server_now_ms` drift compensation, `voice_announcements` preset toggle, persisted `clock_state` live countdown support, Title Case status normalization, `#SMARTERDESIGN` palette cleanup, and `apiData(json)` safety.

### 5. Permanent Law & Unit Test Suite
- **`tests/unit/wave-f-tournament-overhaul.law.test.js`**: 23 Vitest unit & architectural law tests across 5 suites pinning all 12 templates, structure utilities, vendored editor/modal parity, `clock.js` API behavior and `CARRIED_CLOCK_FIELDS`, `clock-display.js` `lateRegCloseDate` / drift / BBA / color-up helpers, and zero-regression invariants across all 23 tournament and TD pages.
