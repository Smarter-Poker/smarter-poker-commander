# Cashier probe: the charge checks give way on a slow hour (2026-12-23)

The first production run with the rebuy and add-on checks (#826, 02:42 UTC)
proved both replays and the seeding adoption, then stopped at the 40 s
operation limit before membership and recorded TIME_BUDGET. Every step in that
hour was 30 to 50 percent slower than at 01:42 (register 3.1 s against 2.3 s);
the 6.8 s of charge steps sat in the one sequential chain (registration,
adoption, payout, charges, undo, then the six cage operations, which compare
the venue's whole live ledger and so cannot overlap other writes).

The charges now start only when the run is at most `CHARGES_LAST_START_MS`
(11 s) in after the payout check: about 9 s on an ordinary hour, 12.4 s on the
slow one. Past it they are skipped by name (`TIME_BUDGET`, with the time and the
last proof) and the cage operations keep their time. A skip cannot hide them:
if this probe's own run record (`cron_execution_log`, this job) shows no run in
the last 3 h (`CHARGE_PROOF_MAX_AGE_MS`) where `rebuy_retry` and `addon_retry`
both passed, or the record cannot be read, the skip is a failure instead.

Tests (`tests/unit/cashierProbe.test.js`): skipped with a recent proof, every
cage operation still runs and the books are clean; no proof, an old proof or an
unreadable record fails; on time the charges run and the record is not read;
the reader picks the newest run with both replays passing from this job; the
window plus the measured slow chain fits inside the operation limit.
