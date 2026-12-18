# Cashier shows an expired ID by the room's date

Date: 2026-12-18

## What was wrong
The cashier's "ID Expired" alert compared `id_expiry` with the tablet's own
date (`scanFeedback.js`). A tablet in another time zone or with a wrong clock
could disagree with the room. The main cashier screen never showed expiry at
all: only the registration dialog and the scan readouts did.

## Fix
- `src/lib/commander/memberIdExpired.js` holds the one rule. The server's
  `id_expired` (judged by the venue's calendar day, PR #753) decides whenever
  the payload has it; only a payload without it falls back to the device date.
  `scanFeedback.evaluateMemberScanAlerts` uses it.
- The cashier copies `id_expired` and `id_expiry` on all three member loads
  (search select, deep-link auto-load, background refresh). The player card
  shows "ID Expired · Capture An Updated ID" while the ID is expired.

## Guard
`tests/unit/memberIdExpired.test.js`: the server answer wins both ways, the
fallback is date-correct, every member load copies the flag, the card uses the
shared rule, and no second device-date comparison exists.
