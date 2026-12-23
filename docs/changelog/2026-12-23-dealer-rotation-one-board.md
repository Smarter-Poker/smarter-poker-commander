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

## Audit pass (same day)

| Defect | Why it happened | Fix | What keeps it out |
| --- | --- | --- | --- |
| A dealer stayed dealing after the table closed (two rooms, 15 days) | 20+ paths release a table and none owned the dealer | Database triggers on the table and dealer rows | PostgreSQL proof that must fail without the migration |
| Nine more endpoints changed dealers without telling TVs or tablets | Each endpoint had to remember | All send and await one shared sync | A law that scans every API file for dealer writes |
| The first version of the new board hid a dealer on a closed table | It listed active tables only | Floor alert with Release Dealer | Law and browser test |
| Staff screens on a second device waited for a poll | No Commander table is in the Realtime publication | They listen to the same room signal, loaded after first paint | Hook test |
| Dealers page, pit wallboard and dealer tablet used typed 25, 30 or 35 minutes | No shared rule existed | All use the saved Down Length | A law that refuses typed thresholds |
| A fair push left the replaced dealer dealing with no table | Status was never reset | Back in line | Source plus sync law |
| Late Push and Double Down had no Spanish, and this page was outside the Spanish check | Not in the covered list | Translated and added to the list | Spanish coverage law |

The migration `20261223070500` installs through the protected applier, outside the
23:45 to 04:15 Chicago schema freeze. The application does not depend on it.

## Guards

`tests/unit/dealer-down-alerts.test.js`, `tests/unit/dealer-down-length-room-setting.test.js`,
`tests/unit/dealer-rotation-everywhere.law.test.js`, and the
dealer rotation board test in `tests/e2e/cobalt-dashboard.spec.ts`.

## Dashboard first load

CI's page-weight budget stopped this change: `/commander/dashboard` was 0.01 kB
over. Main was already within 0.01 kB of the limit, so the extra lazy chunk here
was enough. The limit is unchanged. The Hard Stop countdown, which only charity
rooms use, now loads with the dashboard's live panel, and the dealer listener
loads after first paint. `dashboard-first-load.law.test.js` pins it.

## Dealer break tables (integrates #845)

The board carries #845's break tables: one Break Tables row beside Down Length
turns a table's mark on or off, marked rows show Dealer Break with the minutes,
the panel names who the next push sends to break, and On Break shows Back In.
Marking a table now reaches the TVs too, and each part of a string cut at a
break table is announced to the tablets and TVs before the reply goes out.
