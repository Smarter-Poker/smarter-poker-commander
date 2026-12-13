# 2026-12-13 Tournament Clock Pause Controls

Added visible, director-gated Pause Clock / Resume Clock controls across every tournament clock and Tournament Director surface:

- **Tournament Clocks (`/commander/displays?filter=clock`)**: Added a direct `Pause Clock` / `Resume Clock` / `Start Clock` `SatinButton` on every active tournament card, posting to `POST /api/commander/tournaments/[id]/clock`, updating the board, and broadcasting `tournaments` sync.
- **Live Clock Display (`/commander/tournaments/[id]/clock-display`)**: Added inline director-only `Pause Clock` / `Resume Clock` and `Controls` buttons in `ClockDisplayHeader` (suppressed on paired TVs with `device_id`, public unauthenticated screens, and `preview=1` iframes).
- **Tournament Director Control Center (`/commander/td/[tournamentId]`)**: Added `Pause Clock` / `Resume Clock` directly in Floor Controls and in the Live Clock Bar alongside `Open Clock` and `Announce Blinds`, plus a `PAUSED` badge when paused.
- **Tournament Director Clock Control (`/commander/td/[tournamentId]/clock`)**: Fixed dark-on-dark Pause icon contrast, added explicit `Pause` / `Resume` / `Start` button labels, and added a `Clock Paused` banner with one-tap `Resume Clock`.
- **Clock API (`pages/api/tournaments/[id]/clock.js`)**: Allowed pausing `hand_for_hand` tournaments and guaranteed a non-null `levelStartedAt` fallback on pause.
