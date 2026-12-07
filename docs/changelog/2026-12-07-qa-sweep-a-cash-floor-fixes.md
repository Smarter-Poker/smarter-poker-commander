# QA sweep A (cash-game floor) fixes - 2026-12-07

Found on the live site in the hidden QA room while running the Table Captain
cash-floor workflows end to end.

- Waitlist PATCH `no_show` / `cancelled` answered 500 (status CHECK). The desk's
  call-timeout sweep hid the player locally while every TV and public feed kept
  showing them as called. Now stored as `passed` / `removed`.
- Removing a waitlist name deleted the row; desk Undo re-added the player at the
  back with a new join time. Remove is now a soft remove, Undo restores the same
  row, and a new desk History drawer restores names from the last 24 hours.
- Game-Start Radar suggested opening a list that already had a running game,
  with the game-type total as its count.
- Public embed feed and venue snapshot reported every seat open for players
  seated from the desk (only time-billing sessions were counted).
- Move / Table Change answered 404 for every desk-seated player (no session):
  seat-only move fallback in `dealer/session-action`.
- Floor Calls never showed tablet Food / Drink requests: `services` GET matched
  `status=a,b,c` as one value.
- Announcement broadcasts to players failed on every row (`announcement` is not
  an allowed notification_type): stored as `custom`.
- Player status page showed the wait estimated at join time; now re-estimated
  from the live place in line.
- QR Code Download PNG was refused by CSP connect-src; drawn via canvas instead.
