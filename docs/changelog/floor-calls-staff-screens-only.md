# Floor Calls: staff screens only, Waiting List after 3 minutes

2027-01-02. Owner direction. Replaces the room-wide mount added on 2026-12-13
(`tables-floor-cleanup-and-global-floor-calls.md`).

| Screen | Floor call banner |
| --- | --- |
| Staff computers and Tournament Director tablets (`CommanderLayout`) | At once, until cleared |
| Waiting List TV | Only when nobody has answered for 3 minutes; gone once claimed, cleared or cancelled |
| Tournament clock and every other room TV | Never |
| Dealer tablets, table tablets, kiosk | Never (calling the floor from them is unchanged) |

- "Unanswered" is status `pending`. The server applies the 3 minutes
  (`UNANSWERED_AFTER_MS` in `pages/api/floor-calls.js`), so a TV with a wrong
  clock cannot show a call early, and every paired device read gets the same
  rule, so a screen still running an older build obeys it too.
- The Pit Boss Wallboard drops its floor call count, list, table badges and
  urgent sound on a TV. Staff who open it from a computer (`?preview=1`, now
  used by the Pit Tools links) still see them.
- The cashier exclusion is unchanged.

## The Club JAQK demo no longer calls the floor by itself

The demo keep-alive job (`clubJaqkDemoSecondaryModules.js`) kept two open floor
calls in Club JAQK (Table 2 chip fill, Table 5 ruling) and inserted them again
whenever fewer than two were open, so clearing them brought them back. It also
closed any open call, real ones included, after 18 minutes. Both are removed.
It now writes only already-resolved history for the demo reports.
