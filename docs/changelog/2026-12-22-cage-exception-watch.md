# Cage Exceptions: one cashier's voids, refunds and manual payouts against their own history

## Why

Every void, reversed buy-in, manual cash-out and refund in `commander_cash_transactions` was audited on its own (reason, PIN, dual custody, void slip), but nothing looked across them. A run of unusual activity for one person (voids of their own sales, buy-ins reversed minutes after they were rung, a finished day's sale voided later) is how cage theft is usually found, and no screen showed it.

## What changed

- `src/lib/commander/cageExceptionWatch.js` (pure). Per member of staff per business day it counts and sums: voids (by `voided_by`, on the business day of `voided_at`), voids of their own earlier transaction, buy-ins voided, refunds (membership and prepaid card refunds, and any void more than 15 minutes after the sale, the cashier screen's Void / Refund line), quick voids (within 5 minutes), voids after the original's business day ended, and manual cash-outs (live cash-outs by `processed_by` not tied to a tournament entry or a promotion). Classification reuses `classifyCashTxType`, `noteBody` and the venue rollover (`businessDateKey`). Void audit rows are never counted twice; whole-event cancellations (`Tournament Cancelled Before Start`) are set aside and counted separately.
- A person is flagged for a metric when today's count or amount is above their own 90th percentile day over the previous 28 business days, at least twice their median day, and at or above the metric's floor (`METRIC_FLOORS`, each with its reason in the source). Amount flags also need two events, so one void on a quiet day never flags. Any void of one's own transaction at or above $500 is always flagged (`desk_customization.tc_config.cage_exception_own_void_flag_amount` overrides it per venue; there is no settings screen for it yet).
- `src/lib/commander/cageExceptionWatchRead.js` reads only rows voided in the window and cash-outs created in it, plus staff names. `cageExceptionFlagsForLog(db, { now })` gives the previous business day's flags for every venue with recent cage activity, for the nightly reconciliation's run record; it never throws and has a 15 second budget.
- `GET /api/commander/cashier/exception-watch?venue_id&date`: managers, owners and admins of the venue only; another venue is refused; a failed read answers 503 `READ_FAILED`, never an empty list.
- Daily Summary shows a manager-only Cage Exceptions section: each flag with the metric, today against the median day, the 90th percentile and the floor, and Show Transactions for the rows behind it. Spanish entries added and the file is on the coverage list.

## The guard

`tests/unit/cageExceptionWatch.test.js`: classification (own, buy-in, refund, quick, after-close, rollover hour, audit rows, event cancellations, tournament and promotion payouts), thresholds (quiet day, large single void, spike, steady heavy voider, own-void limit and venue override, after-close voids, stable output), the route (manager only, venue scope, bad and future dates, 503 for each read) and the nightly helper (never throws), plus source contracts for the mount, the error-versus-empty states, no yellow, Spanish coverage, and that the tournament route still writes the cancellation reason the watch sets aside.

Read-only: nothing here blocks a transaction, pages anyone or changes a row. Wiring the flags into the nightly reconciliation's run record is a separate one-line change in `pages/api/internal/cage-reconciliation.js`.
