# 2026-12-14 — Tournament Phase 1: safety fixes and per-room tool switches

## Fixed
- **Live clock could be rolled back by Wave 3 actions.** `table_break_ready`, `fleet_shot_clock_activate` and `fleet_time_bank_grant` wrote the whole settings object they had read (live clock state included), so a tablet's "table ready" or a time-bank grant could erase another table's check, another grant or the clock's own progress. They now change only their own keys through a compare-and-set patch that re-derives the change from the fresh row. `apply_heads_up_halve` and `broadcast_preset_announcement`, which move the clock, write only the version they read and answer 409 if it changed.
- **Keep-apart pairs could erase other settings.** TD Tables sent the whole settings object; it now sends `settings_patch: { keep_apart_groups }` (new targeted save on `PUT /api/commander/tournaments/[id]`).
- **Day 2 merge preview** uses the same player statuses as the merge itself.

## Guards
- `react-hooks/rules-of-hooks` is now a blocking lint rule (0 hits repo-wide). It would have caught the Wave 3 TD Control Center / TD Tables crash.
- `check-vendor-drift.mjs` CHECK D: a `src/` twin of a shared file must be a re-export shim unless listed in `scripts/ci/vendor-local-overrides.json` (catches the Wave 3 copy-instead-of-shim mistake). `routeGate.js` was a byte-identical copy and is a shim again.

## New: Tournament Tools switches
Tournament Settings → Tournament Tools lets owners and managers switch off any of nine Wave 3 tools for their room in seconds (finish time, late-reg stack in BB, final-table rollback / heads-up halving, all-tables-ready gate, room-wide shot clock, PA presets, keep-apart, color-up race-off, floor-vs-cage radar). Every tool is on by default. Switched-off tools disappear from the TD screens, dealer tablets, TV clock, public page and stream overlay, and the server refuses their actions (`403 TOOL_OFF`). Stored as `desk_customization.tournament_tools` through `fn_commander_desk_patch`; no migration.

## Environment
- Playwright Chromium headless shell 1217 installed in the SSD shared browser cache so browser tests run locally again.
