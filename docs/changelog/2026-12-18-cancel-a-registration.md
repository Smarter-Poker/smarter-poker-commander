# Cancel A Registration, and the refund that followed a name

Date: 2026-12-18

## What was missing
No staff screen could cancel a tournament registration. The runbook told a
manager to call the API by hand.

## What was wrong underneath (found before putting a button on it)
1. **The refund was chosen by player name.** `pickRefundRows(rows, playerName)`
   voided the newest live buy-in under that name. With two John Smiths in one
   event, cancelling one voided the other's money. The screen was never built,
   so the only caller was the probe and nobody saw it.
   Root cause: the same one as the 2026-12-17 repair, a display name used as an
   identity; that sweep covered the Cashier's reads, not this route.
2. **The entry was cancelled before the money was voided, and a failed void was
   only logged.** The answer still said success. A retry found the entry
   already cancelled and refunded nothing, so the drawer kept the money for good.
3. **Two unregisters.** `register.js` DELETE had its own copy with no role check
   (a dealer could use it) and no refund at all.
4. Any status could be cancelled, so a busted, paid or winning entry could lose
   its result. Closed business days and the room's second-factor policy for cage
   money were ignored. Nothing was audited, and the
   freed table was not told.

## The fix
- `src/lib/commander/tournamentRefunds.js`: `entryIdOfCageRow` reads the link
  every writer leaves (charge key, or `(ID: <entry>)`). Only rows of that entry
  are voided, add-ons included. A live buy-in that names no entry is reported
  (`REFUND_NOT_LINKED`), never guessed.
- `pages/api/tournaments/[id]/entries.js` `unregisterPlayer` is the only
  unregister. Everything is judged first, the money is voided next, the entry is
  cancelled last, and each step is repeatable, so a retry finishes the job. It
  applies the closed-day rule and the cage second factor, refuses finished entries, records an audit row
  with the reason and tells the table. `keep_buy_in: true` cancels without
  touching the cage.
- `register.js` DELETE finds the player's entry and hands it over.
- Cashier page, More Cashier Tools, **Cancel A Registration**
  (`CashierCancelRegistrationModal.jsx`): the pulled-up player first (by card or
  account, never by name), a reason, manager PIN when required, refusals that
  stay on screen, and a message that says exactly what money goes back.

## Guards
- `tests/unit/cancelRegistrationMoney.test.js`: same-name players, retry after a
  half finished cancel, unlinked buy-in, closed day, finished entry, one
  unregister; plus laws that refund rows are never picked by name and the void
  comes before the cancel.
- `tests/unit/cashierCancelRegistration.test.js`: the dialog.
- `tests/e2e/cobalt-cashier.spec.ts`: the whole flow at 1440 and 390 px.
