# Clock-in takes badge then PIN; dealer break tables (2026-12-22)

Owner request, 2026-12-22.

## 1. Staff clock-in: scan the badge, then enter the PIN

Before: the Time Clock opened a shift for a PIN alone, or for a badge alone.
Anyone who knew a PIN could put its owner on the clock.

Now (`pages/api/time-clock.js`):

- A clock-in needs the badge and then the PIN of the person the badge belongs
  to, in one request (`qr_code` + `pin_code`).
- PIN alone, person not on shift: `409 BADGE_REQUIRED`, nothing written.
- Badge alone, person not on shift: `409 PIN_REQUIRED` with the name, nothing
  written. The page holds the badge for 45 seconds and asks for the PIN.
- Badge with somebody else's PIN, or an unknown PIN: `401 PIN_BADGE_MISMATCH`,
  and it spends one of the session's PIN guesses like any wrong PIN.
- Clock-out, Start Break and End Break are unchanged: a PIN or a badge alone.
- Manager Force Clock-Out and timecard edits are unchanged.

Screens: `pages/commander/time-clock.js` (badge step, then PIN step, "Not You?
Start Over"); `pages/commander/table-tablets.js` no longer offers a one-tap
clock-in (it never reached the API in a form the API accepts) and points the
dealer to the Time Clock.

Left as it was on purpose: a dealer who scans their badge in at a table is
still put on the clock by that scan (`src/lib/commander/staffShift.js`, owner
request earlier the same day). That is a badge in the person's hand at the
table, not a typed PIN.

## 2. Dealer break tables

A cash or tournament table can be marked a dealer break table. When a new
dealer pushes in behind the dealer seated there, the dealer who was seated
goes on break for 30 minutes and returns to the available list without anyone
pressing Return. Signing into or being assigned to another table ends the
break early.

One owner: `src/lib/commander/dealerBreakTable.js` (not `breakTable.js`, which
breaks a table up and closes its game).

- The mark: `commander_tables.features.dealer_break_table = true`, set by
  `POST /api/commander/tables/dealer-break-table` (floor and above). Editing a
  table from a screen that saves its own copy of `features` keeps the mark.
- The timed break: the dealer row (`on_break`, `break_started_at = T`) plus
  the rotation they were relieved from (`break_after = true`, `ended_at = T`).
  A break started by hand has no such rotation and is never ended by the timer.
- No schema change and no new database function.

Where a push-in applies it:

| Path | File |
| --- | --- |
| Badge scan on the table tablet | `pages/api/dealer/scan-in.js` |
| Badge scan from a staff session | `pages/api/tables/dealer-scan.js` |
| Floor assigns or pushes one dealer to a table | `pages/api/dealers/rotations.js` |
| Advance the whole string | `pages/api/dealers/push-string.js` |
| Tournament push (one table, or everyone) | `pages/api/tournaments/[id]/dealers.js` |

The string: a break table in the middle cuts the string. The dealer leaving it
goes on break and the longest-rested dealer opens the next table; if nobody is
rested the table stays open so the floor sees it. Each part is its own
`commander_floor_push` with its own receipt, so a retry of the same request
replays finished parts and runs only the rest.

No automatic pick (string push, tournament push, suggested relief) takes a
dealer whose timed break is still running (`isOnTimedBreak`,
`src/lib/commander/dealerString.js`). A person can still seat them.

The release: the roster reads (`dealers`, `dealers/rotation`,
`dealers/push-string`, `tournaments/[id]/dealers`) release finished timed
breaks before they answer and return `break_ends_at` for the ones still out.

Screens: the Dealer Break Table chip on every table of the push string
(Dealer Rotation) and on every tournament table (TD Dealers); "Back In Nm" on
the On Break list; the table tablet shows "Break (30 Min)" for the dealer who
was relieved.

## Tests

- `tests/unit/clock-in-badge-then-pin.law.test.js`
- `tests/unit/dealer-break-table.law.test.js`
- `tests/unit/dealer-break-table-routes.test.js` (real push handlers)
- `tests/unit/forgotten-shifts.law.test.js` (clock-in after a forgotten shift
  now takes badge and PIN)
- `tests/e2e/tablet-quick-claim-and-staff-qr.spec.ts` (tablet points to the
  Time Clock)

## Dashboard first load

Main itself was 0.01 kB over the dashboard's first-load limit after #827, which
blocked every PR. This change carries commit 4c331c25 from #849 unchanged (the
popup artwork list loads with the tools dialog). The budget is not raised.
