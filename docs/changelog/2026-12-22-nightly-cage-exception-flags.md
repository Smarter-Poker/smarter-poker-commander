# Nightly reconciliation keeps the cage exception flags (2026-12-22)

The void and refund watch (#824) shows each cashier's flags on Daily Summary
for whoever opens it. The nightly cage reconciliation now also writes
yesterday's flags for every venue with recent cage activity onto its run
record (`cron_execution_log`, job `/commander/internal/cage-reconciliation`,
`result.cage_exceptions`), so they sit next to the reconciliation the
morning reader already checks, and the success log line counts them.

They never decide the run: flags are for review, not a disagreement in the
figures. The reader (`cageExceptionFlagsForLog`) never throws, reports an
unreadable venue on the record, and keeps to its own 15 s budget inside the
route's 60 s. Tests: `tests/unit/cashierProbeRoutes.test.js` (clean run with
flags stays 200 and records them; unreadable watch is reported, not a
failure; flags ride along on a failing run).
