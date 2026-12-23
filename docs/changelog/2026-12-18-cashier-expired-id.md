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

## Review fixes before merge (same change)

1. **A recorded operation is never refused (would have double-posted).** The
   stop ran before each route's replay lookup. An override send that was
   recorded but whose answer was lost is retried by the cashier without the
   override; the stop refused that retry ("ID Expired"), the manager
   overrode again, and the new attempt key wrote a second row for one
   payment. `checkExpiredIdStop` now takes `recordedKey`, the ledger key the
   route writes, as a REQUIRED parameter (it throws without it): before
   refusing it looks the key up and, when it is on file, steps aside so the
   route's own replay answers ("Already Recorded"). A failed lookup is a 503,
   never a pass. Cashier, register, league dues and time billing pass their
   ledger keys; the tournament charge wrapper passes the charge key; pay.js
   passes null with the reason (it answers ALREADY_PAID before the stop).
   `expiredIdStop.law.test.js` fails any call site without `recordedKey`;
   `expiredIdStop.test.js` replays the lost answer through the real cashier
   handler (one row, 200 replayed) and pins the 503.
2. **Screens.** `tests/e2e/expired-id-stop.spec.ts` (in the required browser
   list) drives a cash buy-in for an expired member: refused, nothing
   recorded, ID Expired window, Manager Override with a reason and PIN, sent
   once more carrying the reason, one row, still on the cashier. Its first run
   found two finish defects, fixed at the shared source:
   `CashierDialogs.module.css` `.footRow` had no gap, so any two-key foot row
   drew its keys touching (now a gap and wrap, all five users); the reason box
   had no padding. Equal choices use the new `.footChoices`. The spec fails on
   touching keys or an unpadded reason box.
