# 2026-12-11 - r3 hardening part 2: remaining Reports & Systems paged reads, rollover consistency, and fail-closed EOD digest

Follow-on hardening audit after the initial r3 sweep (#408). Audits every remaining
Reports & Systems route listed in `scripts/ci/max-rows-single-read-ratchet.json`
or calling `fetchVenueTimeZone` without `rolloverHour`, fixes each defect at source,
shrinks the ratchet by 9 files (30 over-cap single reads removed), and pins every
route with behavioral regression tests (`tests/unit/r3HardeningPart2.test.js`).

## 1. Reports Hub, period comparisons, and weekly owner email capped at 1,000 rows
- **Root cause:** `src/lib/commander/periodMetrics.js` read tournaments, table
  sessions, cash transactions, games, waitlist seatings, and tournament entries
  with six `.limit(5000)` single requests (and an unchunked `.in()` for tournament
  IDs). PostgREST caps single requests at 1,000 rows, silently truncating 30-day
  and 90-day Reports Hub totals, Shift Packet comparisons, and weekly owner emails.
- **Fix:** Switched all six reads to `readAllPages` (cap 50,000) and chunked
  tournament entry IDs by 100.
- **Guard:** `tests/unit/r3HardeningPart2.test.js`, `tests/unit/maxRowsSingleRead.law.test.js`.

## 2. Analytics, Hendon Mob, Reports Export, and Responsible Gaming capped at 1,000 rows
- **Root cause:** `pages/api/analytics/daily.js` (8 reads in POST rollup),
  `pages/api/analytics/players.js` (2 search reads), `pages/api/analytics/room-economics.js`
  (4 reads across GET/POST), `pages/api/analytics/room-intelligence.js` (2 waitlist
  reads), `pages/api/exports/hendon-mob.js` (1 entries read), `pages/api/reports/export.js`
  (4 daily operational reads), `pages/api/notifications/eod-digest.js` (2 cash/comp
  reads), and `pages/api/responsible-gaming/check/[playerId].js` (1 member-card
  cash read) still used `.limit(2000)` / `.limit(5000)` single requests.
- **Fix:** Switched every over-cap query to `readAllPages` (selecting `id` for
  keyset pagination) and removed all 9 files from `scripts/ci/max-rows-single-read-ratchet.json`.
- **Guard:** `tests/unit/r3HardeningPart2.test.js`, `tests/unit/maxRowsSingleRead.law.test.js`.

## 3. Six more Reports & Systems routes ignored the venue rollover hour
- **Root cause:** `pages/api/reports/regulatory-audit-pack.js`,
  `pages/api/reports/close-day-toke-summary.js`, `pages/api/reports/staff-sla.js`,
  `pages/api/reports/export.js`, `pages/api/analytics/room-intelligence.js`, and
  `pages/api/notifications/eod-digest.js` used `fetchVenueTimeZone` (rollover = 0)
  or rolling UTC timestamps instead of `fetchVenueBusinessContext`.
- **Fix:** Switched all six to `fetchVenueBusinessContext` and passed `rolloverHour`
  to `businessDateKey` / `businessDayRange` (and aligned Staff SLA's window start
  to venue business-day boundaries).
- **Guard:** `tests/unit/r3HardeningPart2.test.js`.

## 4. Executive EOD Digest swallowed DB read failures into $0.00
- **Root cause:** `pages/api/notifications/eod-digest.js` logged warnings on
  `commander_cash_transactions` / `commander_tables` query errors and proceeded
  to email/SMS `$0.00` totals.
- **Fix:** `readAllPages` throws on cash/comp query failure and table/tournament
  errors now throw, returning HTTP 500 instead of dispatching fake `$0.00` totals.
- **Guard:** `tests/unit/r3HardeningPart2.test.js`.

## 5. CI and production probes upgraded from EOL Node 20 to Node 22
- **Root cause:** `.github/workflows/ci.yml` (4 jobs), `.github/workflows/login-bridge-probe.yml`
  (3 jobs), and `.github/workflows/floor-sandbox-probe.yml` (1 job) still pinned
  Node 20 (EOL April 2026), whose bundled undici client hung for 20s on
  immediate first-request socket resets (observed on #378 / fixed for tests in #406).
- **Fix:** Upgraded all 8 `node-version: '20'` entries to `'22'` (matching
  `player-flow-smoke.yml`).
- **Guard:** `tests/unit/workflowNodeVersion.law.test.js` fails if any workflow
  sets `node-version` below 22.
