# Cashier: live tournaments first, and a registration window that only registers

Owner request, 2026-12-24: live tournaments at the top of the Cashier with
Register, Rebuy and Cash Out; a Register key after a card is scanned; a
Tournament Registration window with nothing else in it; no unneeded or misplaced
keys.

## What changed

- **Live Tournaments board** above Scan Player Card: every event in play, starting
  on the room's business day, or finished with a prize still owed. Each shows only
  what it can do now. Nothing live, no board. A failed read says so.
- **Scanned player**: one Register key per open live event, Rebuy / Add-On where
  they are already in. No Register key while their entries could not be checked.
  The station scan default is now Show The Player (was: open Tournament
  Registration). A preference saved on a station is kept.
- **Tournament Registration** lists live events only. Gone: Past Start, Rapid Reg,
  the Auto-Print toggle (the room's Auto-Print Seat Ticket setting decides), time
  and comp balances, Full Registration, Open Tournament Controls. Payment methods
  show once there is somebody to charge. After an entry: Next Player, Print Seat
  Ticket, Done.
- **Rebuy Or Add-On** opened from the board also lists the event's players, so a
  walk-up with no card can rebuy or re-enter.
- **Cash Out** from the board opens on that event. The Tournament Cash Out list no
  longer offers events that have not started.
- **Removed keys**: Seat In Cash Game (Tables and the Waitlist Desk seat players),
  Print Card and Switch Player on the player strip (Print New Card in More Cashier
  Tools, and the scan key, do the same), Cashier Drawers in More Cashier Tools
  (the Drawers key on the cage drawer opens it).

## Defects found and fixed on the way

- A rebuy or add-on made a new idempotency key on every press, so pressing again
  after a lost answer could charge twice. One key is kept until the server answers.
- `/player-entries?open=1` left out paused events, so a player in one looked
  unregistered.
- The window offered registration for running events whose late registration was over.

## Where the rule lives

`src/lib/commander/liveTournaments.js`, answered by
`GET /api/commander/tournaments/live-today`. An event left open from an earlier day
is never live. Registration for a later day is the Tournament Director's register page.

Known limit, unchanged: the rebuy and add-on database functions always record cash.
The window says so.
