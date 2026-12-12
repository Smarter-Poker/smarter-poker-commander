# Owner reports: period comparisons and scheduled report emails (2026-12-11, round 3 lane owner-reports)

## Period comparisons

- "The previous equal period" now means the same number of business days
  immediately before the period on screen: the last 7 business days against
  the 7 before them, one day against the day before, a custom span of N days
  against the N days before it. It is counted in venue business-day keys and
  turned into instants with the room's time zone and rollover hour
  (`src/lib/commander/periodComparison.js`). The Reports Hub summary route used
  to shift the window back by its length in milliseconds, which drifted an hour
  across a DST change and started mid-day for the rolling presets.
- `GET /api/reports/summary` presets are whole business days (1, 7, 30, 90,
  today included), the same as `reportRangeStartISO` on
  `codex/reports-systems-round2`. It now returns the whole previous period
  (every headline figure and the revenue breakdown) with its date keys.
- The Reports Hub "Shift Packet CSV" and "Print" show every headline figure
  (players, cash players, entries, table-open hours, seat hours, tournaments,
  house revenue and each revenue stream) as Current, Previous and Change, e.g.
  "Up $340.50 (+19%)", "Up 1 (None Before)", "No Change". A figure that could
  not be read says Unavailable, never zero. The hub boxes stay plain: the
  owner removed the percentage pills and none were added back.
- The weekly owner email shows each figure with the week before and the
  change ("House Revenue: $1,250.50 (Week Before: $1,000.00; Up $250.50 (+25%))"),
  the detail rows included.

## Scheduled report emails

- Settings > Notifications has a "Scheduled Report Emails" control: pick any of
  Daily Summary, Revenue, Table Utilization, Waitlist Metrics and Tax Compliance
  Summary, and Daily (after Close Day) or Weekly (every Monday). It saves with
  the page's Save button into `desk_customization.tc_config.scheduled_reports`
  through `PUT /api/settings` (cleaned to known reports and cadences; manager
  read only). "Send Chosen Reports Now" (`POST /api/reports/scheduled-email`,
  manager session, own room) sends the saved choice for the last closed day or
  last full week.
- Weekly: sent by the World Hub's existing Monday (and Tuesday catch-up) relay
  run of `/api/internal/weekly-owner-report`, after the weekly owner email.
  Daily: sent by the Close Day route once the day is saved; Close Day waits at
  most 8 seconds for the email relay and never fails because of it.
- Both go to the same owner addresses as the weekly email (`fetchOwnerEmails`)
  through `sendCommanderEmail`. Nothing is sent while Owner Email Reports is
  off. Each room's period is recorded once in `commander_system_log`
  (`scheduled_owner_report`), so a repeated run or an amended close sends
  nothing twice. Every figure is shown against the previous equal period; a
  report whose read fails says Unavailable.

No migration. Tests: `tests/unit/r3OwnerReports.test.js`,
`tests/unit/emailRelayAndWeeklyReport.law.test.js` (updated),
`tests/e2e/r3-owner-reports.spec.ts`.
