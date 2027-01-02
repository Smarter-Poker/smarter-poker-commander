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
