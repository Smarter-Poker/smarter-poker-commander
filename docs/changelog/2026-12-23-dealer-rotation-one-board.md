# Dealer Rotation: one board, floor alerts, room-wide sync (2026-12-23)

Owner request: simplify Dealer Rotation, raise floor alerts for double downs and
pushes more than 10 minutes late, and sync to the TVs and table tablets.

## What changed

- One board: push clock and Push String, Floor Alerts, tables in push order, next in line, breaks.
- Fill Open Tables seats the next certified dealers after one confirmation. A table nobody in line is certified for stays open.
- Late Push: 10+ minutes over the down. Double Down: two full downs without a push. Both show on the page, in Needs Attention, on the TV dealer board and in red on the tablets.
- Down Length (20, 30, 40) is saved for the room at `desk_customization.dealer_rotation.down_minutes`.
- The push clock follows the longest down, as the TV already did.

## Causes found

- The wall TVs subscribed to `dealer_rotation` on `commander-tv-venue-<venue>`, but no dealer endpoint sent it, so they relied on their own refresh. All seven dealer write endpoints now send it and await it (2 second cap).
- The pit wallboard did not subscribe at all. It does now.
- The down length lived in each browser's localStorage, while the TVs and tablets used fixed minutes.

## Guards

`tests/unit/dealer-down-alerts.test.js`, `tests/unit/dealer-down-length-room-setting.test.js`, and the
dealer rotation board test in `tests/e2e/cobalt-dashboard.spec.ts`. No migration.
