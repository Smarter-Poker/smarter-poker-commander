# The cashier check covers drawers, lost answers, payouts and chip tickets

Date: 2026-12-18

## What was missing
The hourly check did one of each cage operation but none of what shipped the
same day (a drawer per cashier, the "was it recorded?" lookup), and never paid a
tournament prize or wrote a chip runner ticket. Each could have stopped working
in production with the check still green.

## What it does now
- **Payout** (`cashierProbePayout.mjs`), on the entry it has just registered:
  record, pay, second Pay refused, void, clear. Recorded through `PUT payout`
  (a deal), not the single payout form: that form marks the entry `cashed`, the
  unregister then answers `ENTRY_NOT_LIVE`, and Undo Elimination refuses before
  the start, so it could never be undone. The deal path leaves status and place
  alone, and clearing it also empties the event's saved deal.
- **Drawer** (`cashierProbeDrawer.mjs`), once per business day: open, the same
  open again, a second open refused, a buy-in in and voided back out, cash added
  (twice with one key) and dropped, close at exactly the expected cash.
- **Lookup**: the buy-in's key answers recorded with its transaction, a key never
  sent answers not recorded.
- **Chip runner ticket** (`cashierProbeTicket.mjs`): created, found in the list,
  cancelled. It was left out before because a cancelled ticket stays in the
  room's settings. The probe now takes its own cancelled ticket back out with
  the one writer of that value (`deskCustomizationWrite.js`, conditional on the
  version read), so the list ends as it began. This is the probe's only direct
  write, in the sandbox, on a ticket its own staff row asked for with its own key.

## Why a check done once a day still alerts
The dispatcher alerts after two failures in a row. A drawer check that ran once a
day and was marked done when it FAILED would be red for one hour and green for
the next 23, and nobody would be told. So the day counts as done only when the
closed drawer shows exactly the expected figures and the note `Cashier Probe
Passed`, which is sent only when every step before the close passed. Otherwise
the next hour checks again.

## What a cut-off run leaves
The next run finishes it before it starts: a paid or recorded payout, ledger
rows, then its drawer (after the rows, so their voids come back out of it), then
its ticket. A drawer is the probe's only with its staff row, the sandbox and a
key only the probe makes. A drawer of that staff row without the key is named and
left alone. An open drawer or ticket under 90 seconds old means another run is
going.

## Time
The old run was about 20 s in production. Counted in database round trips (the
real handlers with a fixed delay per query) it was about 140 waits; it is now
about 176, and 219 when the day's drawer is due. That puts a run at about 25 s,
and about 32 s once a day. These are estimates until a run in production is read.
To keep it there, reads that cannot affect each other run together and the ticket
runs beside the money operations. Nothing starts after 38 s (drawer: 22 s), which
leaves 17 s for one operation of about 3 s before the hub relay's 55.

No new sandbox rows are needed.

## Guards
- `scripts/ci/test-cashier-probe.sh` (PostgreSQL, installed drawer migrations):
  a run is killed after each of its 41 route calls and the next run must restore
  the books, with one checked drawer for the day. 29 deliberate breakages cover
  every new step (a route that fails, loses its answer, pays twice, moves cash
  the wrong way; the drawer triggers disabled; the one-drawer index dropped), and
  each must fail again the next hour. The nightly reconciliation agrees on the
  sandbox's rows and drawer, and still reports one changed behind its back.
- `tests/unit/cashierProbe.test.js`, `cashierProbeIntegration.test.js` (the real
  register, payout, pay, unregister and ticket handlers with the real rate
  limiter), `cashierProbeRoutes.test.js`.
