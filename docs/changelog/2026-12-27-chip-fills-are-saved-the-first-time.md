# A chip fill is saved the first time (2026-12-27)

Every Table Fill and Table Credit was sent to the database under a type it has never accepted, refused,
and sent again as the cash out or add on it is stored as. The desk saw one saved entry, so nothing was
lost, but each one wrote a refused write into the error log (48 on December 26 and 27) and cost a second trip.

**Why it broke.** The names `chip_fill` and `table_credit` were added to the screen and the reports, and
the database rule on `commander_cash_transactions.type` was never widened. A retry was added around the
refusal and became the normal path.

**Now.** The row is written once, in the stored form every report already reads: `cash_out` or `add_on`,
paid in chips, named by its `[CHIP FILL]` or `[TABLE CREDIT]` note. The database rule is unchanged, so no
report that sums cash outs has to change. `tests/unit/wave2-cashier.test.js` refuses those two names and
expects exactly one write.
