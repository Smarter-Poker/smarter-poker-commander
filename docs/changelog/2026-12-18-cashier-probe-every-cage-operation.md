# The cashier probe covers every cage operation

Date: 2026-12-18

## What was missing
The hourly probe registered a tournament entry and voided it. A cash game
buy-in, a cash-out, a chip fill, a table credit, Add Time, a membership payment
and the retry rule could each have broken in production without it noticing:
they are other handlers and other database functions, proved only in CI.

## Why widening it needed care
Every one of them moves money, card minutes or a membership. The first probe
undid itself only when registration had answered; an entry written by a
request that then failed stayed until the next hour, and its cleanup looked
only for entries, not for ledger rows.

## What changed
- `src/lib/probe/cashierProbe.mjs`: after the registration check, one of each
  operation through the real handlers. "The books" (live ledger rows, the
  Cashier summary's drawer net, card minutes, comps, membership) are read once
  before the first write; each operation must move them by exactly its amount
  and its void must bring them back before the next one starts. The buy-in is
  sent twice with one key: one row, one replayed answer.
- The undo looks the row up by key, so an operation that was written but never
  answered is undone too. A refused registration is checked for a written entry.
- The next run voids what a killed run left, only for rows
  `isProbeLedgerRow` can prove: sandbox venue, probe staff row (the guard now
  refuses one linked to an account), a key shape only the probe makes, and the
  member tag for sales. A row under 90 seconds old means another run may still
  be going, and the probe refuses before writing.
- No operation starts after 24 seconds.
- `scripts/sandbox/extend-cashier-sandbox.sql` (and the same block in the
  provisioning file): settings row with a time rate, one weekly plan, table 1,
  an inactive dealer with one finished rotation, and a marker on the probe
  tournament. Without the marker a missing one is a named skipped step and the
  run passes; with it, a failure.

Not covered: chip runner tickets (`cashier/fills`). Cancelling one leaves it in
the room's settings, so it has no clean undo.

## Guards
- `scripts/ci/test-cashier-probe.sh` (CI `postgres` job): the probe and the
  real cage handlers on PostgreSQL with the installed settlement functions and
  the sandbox SQL. It kills a run after each of its 17 route calls and proves
  the next run restores the books.
- `tests/unit/cashierProbe.test.js`, `cashierProbeIntegration.test.js`,
  `cashierProbeRoutes.test.js`.
- `tests/unit/cageReconciliationCheck.test.js`: a sandbox day is zero on all
  four legs of the nightly check and never part of a real room.
