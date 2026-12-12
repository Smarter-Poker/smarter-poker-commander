# 2026-12-12 - r4 integrity ratchets, paged reads, rollover law, and cross-report tie-out

Hardening sweep covering cross-report financial reconciliation, elimination of
all remaining PostgREST >1,000-row single reads, and a repository-wide
business-day rollover law across operational and financial routes.

## 1. Cross-report financial tie-out law and weekly owner report boundary fix

- **What was wrong.** `pages/api/internal/weekly-owner-report.js` computed its
  week bounds with half-open `businessDayRange(...).end` (e.g. Monday
  `04:00:00.000` local time) and passed that exclusive instant directly to
  `computePeriodMetrics`, which filters inclusively (`.lte('created_at', endIso)`
  and `.lte('scheduled_start', endIso)`). A transaction or tournament stamped
  at the exact rollover instant of the next week leaked into the prior week's
  owner email and disagreed with Reports Hub, Daily Summary, Revenue Report,
  Close Day (`dayMoneySummary.js`), Reports Export, and the accounting journal.
- **Fix.** `weeklyReportWindows` now builds each week span with
  `periodInstants(a, b, tz, rolloverHour)` (preserving `start` and `end`, and
  adding `endInclusive = end - 1ms`), and `runVenues` passes
  `windows.current.endInclusive` and `windows.previous.endInclusive` into
  `computePeriodMetrics`, matching `pages/api/reports/summary.js` and
  `src/lib/commander/scheduledReports.js`.
- **Regression guard.** `tests/unit/crossReportFinancialTieOut.law.test.js`
  exercises all 7 financial consumers (`periodMetrics.js`, `reports/daily.js`,
  `reports/revenue.js`, `dayMoneySummary.js`, `reports/export.js`,
  `accountingServer.js` + `accountingExport.js` QuickBooks/Xero journals, and
  `internal/weekly-owner-report.js`) plus `dealers/toke-pool.js` and
  `tournaments/[id]/payout.js` & `reports.js` against one deterministic
  `America/Chicago` `rolloverHour: 4` fixture (including 01:30 AM late-night
  transactions, voids, refunds, comp award vs. redemption reversals, rebuys,
  add-ons, payouts, and exact-rollover boundary instants) and asserts exact-cent
  agreement across every overlapping figure.

## 2. All 39 remaining files cleared from `scripts/ci/max-rows-single-read-ratchet.json`

- **What was wrong.** Thirty-nine non-Reports API routes and library modules
  still performed single PostgREST reads with `.limit(N > 1000)` (67 call sites
  total). Because PostgREST caps single requests at 1,000 rows (`max_rows`),
  busy rooms silently undercounted or missed records in admin dashboards,
  promotions ledger, dealer toke pool, member import/counts, table occupancy,
  tournament entries/payouts/reports/leaderboards/POY, Twilio self-exclusion
  lookups, league standings, room snapshots, and tournament refunds.
- **Fix.**
  - Converted every single over-cap read across all 39 files to `readAllPages`
    (keyset pagination on `id` with explicit `id` selection, `sortRows` order
    preservation, chunked `.in(...)` batches where needed, and fail-closed error
    handling).
  - Added `readAllOffsetPages` to `src/lib/commander/pagedRead.js` for
    composite-key tables with no `id` column (`commander_table_seats`, keyed on
    `(venue_id, table_number, seat_number)`), used by `pages/api/tables/index.js`
    and `src/lib/commander/roomSnapshot.js`.
  - Chunked bulk `.update().in('id', ...)` calls in `tournamentRefunds.js`,
    `leagueStandings.js`, and `sessions/[id]/checkout.js` to avoid PostgREST URL
    length limits on >1,000-row operations.
  - Shrunk `scripts/ci/max-rows-single-read-ratchet.json` to `"files": {}` (0
    files remaining).
- **Regression guard.** `tests/unit/maxRowsSingleRead.law.test.js` now enforces
  0 over-cap single reads repository-wide, and
  `tests/unit/r4MaxRowsRemaining.test.js` proves >1,000-row completeness under
  `createMaxRowsSupabase` for `promotions/ledger`, `admin/group-dashboard`,
  `admin/venues`, `dealers/toke-pool`, `leagueStandings`, `roomSnapshot`,
  `tournaments/series-poy`, and `tournamentRefunds`.

## 3. Repository-wide `rolloverHour` business-day law

- **What was wrong.** Several operational and financial routes still called
  `fetchVenueTimeZone` without `rolloverHour`, splitting post-midnight activity
  before the venue's configured rollover hour onto the next calendar date.
- **Fix.** Upgraded `pages/api/dealers/toke-pool.js`,
  `pages/api/dealers/fairness.js`, `pages/api/dealers/rotation.js`,
  `pages/api/dealers/schedule.js`, `pages/api/promotions/ledger.js`,
  `pages/api/promotions/now.js`, `pages/api/promotions/[id]/drawing.js`,
  `pages/api/cashier/vault-markers.js`, `pages/api/exports/[id]/download.js`,
  `pages/api/high-hands/index.js`, `pages/api/high-hands/[id].js`,
  `src/lib/commander/highHandInterval.js`,
  `src/lib/commander/leagueStandings.js`, and
  `src/lib/commander/accountingExport.js` to resolve or accept `rolloverHour`
  via `fetchVenueBusinessContext`.
- **Regression guard.** Added shrink-only ratchet
  `scripts/ci/rollover-hour-ratchet.json` (only 4 documented IRS calendar-date /
  wall-clock-hour modules remain) and law test
  `tests/unit/businessDayRollover.law.test.js` covering `pages/api/reports/`,
  `pages/api/analytics/`, `pages/api/exports/`, `pages/api/cashier/`,
  `pages/api/dealers/`, `pages/api/promotions/`, `pages/api/close-day.js`, and
  `src/lib/commander/`.
