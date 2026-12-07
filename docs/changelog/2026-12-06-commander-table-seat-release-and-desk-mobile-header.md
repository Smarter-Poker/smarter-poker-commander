# Seats stay free after Close Day; Waitlist Desk header fits a phone

Found during the screen-by-screen review of the hidden test room.

## Seats refused as taken the morning after

The floor keeps two records of a seat: one per game (`commander_seats`) and one
per physical table (`commander_table_seats`). Seating a player checks both.
Close Day, session checkout and the Must-Move "Cash Out" decline emptied only
the first. The day after a Close Day, four seats on reopened tables answered
"Seat Taken" for players who had left the night before.

- New `src/lib/commander/tableSeatMirror.js` is the one place the table-side
  release lives.
- Close Day now empties every table seat of the venue.
- Session checkout and Must-Move Cash Out release the matching table seat.
  Cash Out also clears the player from the game seat (it left the name on an
  "empty" seat).
- `tests/unit/tableSeatMirror.law.test.js` fails the build if a route empties a
  game seat without releasing the table seat.

## Waitlist Desk on a phone

At 390px the room name and "Poker Waiting List" title overlapped and pushed the
page 310px wider than the screen. The top bar now wraps and the title scales.

## The Club Page reminder no longer covers working screens

The full-screen "Create Your Club Page" dialog opened on Cashier, the Floor Map
and every other screen, for every role, every day until dismissed. It is now
offered only on the dashboard, only to owner, manager and admin, and "Remind Me
Later" holds for seven days. The menu link to create the page is unchanged.
Vendor file `CommanderLayout.jsx` (already tracked as differing from upstream;
the divergence note says to carry this upstream in the reconcile).
`tests/unit/clubPageReminder.law.test.js` pins it.
