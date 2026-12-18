# Every cashier window and key, pressed and checked

Date: 2026-12-18. Owner instruction: the cashier's functions must all work as
they should, and nothing may go anywhere it should not.

Every key on the Cashier, and every key inside each window it opens, was pressed
in a real browser against a fixture room (230 presses). Nothing left the page
except keys whose label says so, and nothing crashed. These faults were found.

1. **A retry could record money twice.** Cash-Out, Table Chip Fill and Table Chip
   Credit made a new one-use key on every press. When the server recorded the
   operation but its answer was lost, the screen said "Please Try Again" and the
   second press was a new operation. Buy-In had the same gap on a 5xx. Add Time,
   Membership, registration and voids were already safe.
   Fix: `src/lib/commander/moneyAttempt.js`. The key is kept until the outcome is
   known, for at most ten minutes. A failure after a confirmed save now says
   the transaction is recorded.
2. **The keyboard stayed behind the window.** Nine hand-built windows and three
   drawers never took focus: Tab walked hidden keys and Enter pressed the tile
   underneath. Fix: `useDialogFocus` in `Satin.jsx`, the behavior SatinDialog
   already had, now shared. They are also announced as dialogs.
3. **Escape did nothing in Vault & Markers and Chip Fills.**
4. **A PIN typed quickly on a keyboard lost digits.** Keys under 180 ms apart were
   taken for a card scan and dropped. Fix: `src/lib/commander/pinBurst.js`.

Why they were not caught: the browser tests opened the windows and closed them
with the mouse, in Chrome only, and never submitted money or lost an answer.

## Guards
- `tests/e2e/cashier-every-window.spec.ts`: all 16 windows, all 6 exits, every key
  on the page, and four money operations with the first answer lost. Chrome in
  the browser shards, Safari's engine in the device job.
- `tests/unit/cashierMoneyAttempt.test.js`, `tests/unit/cashierPinBurst.test.js`.
