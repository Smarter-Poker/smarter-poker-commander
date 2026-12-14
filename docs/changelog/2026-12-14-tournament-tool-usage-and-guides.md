# 2026-12-14 - Tournament tool usage and how-to guides (Phase 5)

Tournament Settings > Tournament Tools now shows owners and managers, beside
each on/off switch, how often their room used that tool in the last 30 days.
It also has a short "How To Use" guide for every tool, in English and Spanish.

## How usage is counted (`src/lib/commander/toolUsage.js`)
- **Tools that do something** are recorded by the server only when the action
  succeeds:
  - the room-wide shot clock and time banks;
  - final-table rollback and heads-up halving;
  - the all-tables-ready restart gate;
  - floor announcement presets;
  - keep-apart seating (a seat draw that applied keep-apart groups).
- **Tools that show something** are recorded when a TD screen shows them, at
  most once per tool, per device, per day (`src/hooks/useToolShown.js`):
  - projected finish time;
  - late-reg stack;
  - the color-up race-off helper;
  - the floor-vs-cage radar.
- **Storage** works like screen usage: `commander_system_log` rows (`tool_use` /
  `tool_seen`) holding the tool key and the staff role. There is no player data
  and no staff identity. A failed record never changes the action's answer.
- **Reading the counts:** `GET /api/commander/usage` (owners and managers) now
  also returns `tools`.

## Guides
Each tool's three steps live in `TOURNAMENT_TOOLS[].guide`
(`src/lib/commander/tournamentToolSwitches.js`). The Spanish is in `staff-es.json`.
