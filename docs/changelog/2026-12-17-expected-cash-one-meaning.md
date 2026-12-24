# expected_cash_drawer has one meaning across Commander (2026-12-17)

**Root cause of the blind-count variance (cashier repair, defect 16).** The
field `expected_cash_drawer` meant "opening bank + net cash flow" in every cage
summary (`cageReport.buildCageZReport`, shift handoff, close day) except the
cashier API, where the same name meant the net flow alone. The blind count
trusted the name and showed a variance equal to the bank.

**Fix at the source.** `GET /api/commander/cashier` now returns
`summary.net_cash_flow` (the net flow) and `summary.expected_cash_drawer` =
recorded opening bank + net flow (bank counts as 0 when none is recorded, as in
`buildCageZReport`). The cashier's Daily Cage Drawer (which adds the bank the
cashier is using, possibly an unsaved draft) and `expectedDrawerCash.js` read
`net_cash_flow`. `by_payment_method.cash_net` is unchanged.

**Guards.** `wave2-cashier.test.js` drives the real handler with a recorded
bank and checks it agrees with `buildCageZReport`. `cashierRemainingDefects.law`
refuses a cashier client reading `expected_cash_drawer` as the net flow.

**Correction.** The earlier changelog said close-day and shift-handoff left the
bank out. They did not: both already include it.

**Limit.** A cashier tab left open across the deploy runs the old client
against the new API and shows the bank twice in the blind-count prefill until
it is reloaded. Nothing is stored from that figure.
