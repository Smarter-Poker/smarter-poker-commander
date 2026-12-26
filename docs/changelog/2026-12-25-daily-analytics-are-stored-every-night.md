# Daily analytics are stored every night

**What was wrong.** `commander_analytics_daily` is what the Daily, venue and
league reports and the exports read. No real room had a stored day unless a
manager pressed Refresh; Club JAQK, open since December 22, had none.

**Why.** The scheduled job (`/cron/commander-daily-aggregate` in
smarter-poker-workers) asked `poker_venues` for `status = 'active'`. That column
does not exist. The job ignored the error, read "no venues", and answered 200,
every night. Had it gone on, it also read three columns and wrote two that do
not exist, on UTC days, with voided cash counted.

**Fix.** `/api/internal/cage-reconciliation` stores the finished days itself,
with the same calculation as Refresh (`rollUpVenueDay`, now one function). It
looks back 30 days, so the missed days repair themselves on the first run.

**Hardening.** A failed read or a day that could not be stored fails the run,
and that job pages on its first failure. Law:
`tests/unit/dailyAnalyticsRollup.test.js`. The old job is retired in its own
repositories.
