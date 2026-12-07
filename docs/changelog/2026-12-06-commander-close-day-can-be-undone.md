# A Close Day pressed by mistake can be undone

Restore drill finding: force-closing the room closes every game, frees every
table, empties every seat and clears the waitlist, and "Reopen Room" only
flipped the room back to open. Nothing came back.

- The room is photographed just before it is closed (one
  `commander_system_log` row, action `close_day_snapshot`).
- After an owner reopens the room, the Close Day screen offers "Restore The
  Room": games, tables, seats and waitlist as they stood. Available for twelve
  hours, once per close. A table reused since the close is left alone.
- Time-billing sessions are not restored: closing them refunds and bills, and
  reopening would move money twice. Those players are restarted at the table.
- Also fixed: Close Day left games on break open (it filtered on a status the
  games table never had).

`src/lib/commander/roomSnapshot.js`, `tests/unit/roomSnapshot.test.js`.
