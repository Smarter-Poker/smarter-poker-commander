# Cashier probe and nightly cage reconciliation

Date: 2026-12-18

## Why
The login-bridge probe proves staff can sign in. Nothing proved the cage could
then do its job, and four screens (Cashier, Close Day, Shift Handoff / Z tape,
and the raw ledger underneath) each compute the expected drawer with their own
code; on 2026-12-17 the Cashier bar left out the opening bank and nothing
noticed until a blind count showed a variance equal to the bank.

## What was added
- `src/lib/probe/cashierProbe.mjs` + `GET /api/internal/cashier-probe`
  (hourly). In one sandbox venue only (`CASHIER_PROBE_VENUE_ID`; refused unless
  the database's sandbox audit says `is_sandbox`, and refused for the floor
  sandbox venue), it scans the probe member, registers them into the probe
  tournament, confirms the entry and its `[MEMBER:<id>]` tagged buy-in row,
  voids the buy-in with the Cashier void and cancels the entry with the staff
  unregister, then confirms the undo. It runs the production route handlers
  in-process (members/scan, tournaments/[id]/register, cashier PATCH,
  tournaments/[id]/entries DELETE) with a staff session signed for the probe's
  own staff row; the session never leaves the request. Every step reports
  pass/fail with its time.
- `src/lib/commander/cageReconciliationCheck.js` + `GET
  /api/internal/cage-reconciliation` (daily 05:10 America/Chicago). For each
  venue with cage rows in its previous business day it compares Close Day
  (`computeDayMoneySummary` -> `computeCageReconciliation`), the Z report
  (`buildCageZReport`), a raw signed ledger sum and, once
  `pages/api/cashier.js` exports its summary builder, the Cashier summary
  (`expectedDrawerCash`). More than one cent apart is a finding and fails the
  run. Read-only.
- `src/lib/probe/internalJobAuth.js`: the login-bridge probe's auth (hub
  `X-Probe-Ticket` or the CRON_SECRET bearer) and its `cron_execution_log` row,
  shared by both new routes. `ticket.js` is unchanged.
- `docs/runbooks/cashier.md`: error codes, reading both jobs, and undoing a
  wrong registration or duplicate charge.

## Found while building it
- No staff screen cancels a tournament registration: neither
  `DELETE /tournaments/[id]/entries` nor `DELETE /tournaments/[id]/register`
  has a caller in `pages/commander` or `src/components`. The runbook documents
  the route; a Cancel Registration control is needed (UI owner).
- The Cashier summary builder (`buildDailySummary` in `pages/api/cashier.js`)
  is private, so the reconciliation cannot yet compare the Cashier page's own
  figure; the run reports it under `legs_unavailable`.
- Venue health metrics: there is no server-side counter of cashier failures
  to extend. The only venue metric store is `commander_activity_log`, fed by
  client telemetry of successful scans and registrations
  (`recordScanTelemetry`) and read by `reports/scanner-health`. Recording
  refusals there would need changes in the cashier screens; not added.

## Tests
`tests/unit/cashierProbe.test.js`, `cashierProbeIntegration.test.js` (the
probe through the real handlers on the in-memory database),
`cashierProbeRoutes.test.js`, `cageReconciliationCheck.test.js`.
