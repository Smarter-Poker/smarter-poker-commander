# 2026-12-12 — Round 4 Owner Intelligence & UX (Items #15, #16, #17)

## Summary

Adds three owner-intelligence and reporting UX capabilities across Club Commander with 100% hard-coded, self-contained source implementations and zero external service dependencies:

1. **Item #15 — Multi-Venue / Group Consolidated Reporting**
   - Added [`src/lib/commander/groupScope.js`](../../src/lib/commander/groupScope.js) with `resolveAuthorizedGroupVenues`, `validateRequestedGroupVenues`, `consolidateVenueSummaries`, and `buildGroupAccountingJournalCsv`. Strictly resolves only active manager/owner memberships and claimed venues verified against `poker_venues` and refuses any client-supplied venue ID outside the caller's authorized set.
   - Added [`pages/api/reports/group-summary.js`](../../pages/api/reports/group-summary.js) guarded with `guardManager`, `applyRateLimit`, `requireServiceRoleKey`, `fetchVenueBusinessContext` + `rolloverHour`, and paged reads (`readAllPages`). Supports JSON consolidated comparison and `?format=accounting-csv` balanced double-entry journal export.
   - Wired "This Venue / All My Venues (Group)" scope toggle, side-by-side comparison table, and consolidated journal CSV export into Reports Hub (`pages/commander/reports/index.js`), Revenue Report (`pages/commander/reports/revenue.js`), and Table Utilization (`pages/commander/reports/table-utilization.js`).

2. **Item #16 — Closed-Loop Churn Win-Back Outreach, 14-Day Return Attribution & Comp-to-Revenue Ratio**
   - Added [`src/lib/commander/churnOutreach.js`](../../src/lib/commander/churnOutreach.js) with `computeCompToRevenueRatio` (`healthy` / `elevated` / `over_comped` with safe divide-by-zero handling) and `computeReturnAttribution` matching `churn_winback` outreach logs against subsequent `commander_checkins` and `commander_table_sessions` within 14 days.
   - Added [`pages/api/analytics/churn-outreach.js`](../../pages/api/analytics/churn-outreach.js) (`GET` live attribution + `POST` tracked outreach recorded in `commander_notification_log` with `notification_type = 'churn_winback'` and venue isolation).
   - Enhanced [`pages/api/analytics/players.js`](../../pages/api/analytics/players.js) to attach `comp_to_revenue_pct` and `comp_roi_status` per player while preserving all existing fields.
   - Wired Comp-to-Revenue Ratio badges and CSV export into `pages/commander/reports/player-activity.js` and wired tracked **Send Win-Back Offer** plus the **14-Day Return Attribution** panel into `pages/commander/churn-prediction.js`.

3. **Item #17 — Clickable KPI Drill-Down, Data As Of Stamps, Saved Report Presets & Owner Board Packet PDF**
   - Added [`src/components/commander/reports/ReportFreshnessBar.jsx`](../../src/components/commander/reports/ReportFreshnessBar.jsx), [`src/components/commander/reports/KpiDrillDownDialog.jsx`](../../src/components/commander/reports/KpiDrillDownDialog.jsx) (registered as `report-kpi-drilldown` in `SATIN_DIALOG_IDS`), and [`src/components/commander/reports/ReportPresetsBar.jsx`](../../src/components/commander/reports/ReportPresetsBar.jsx).
   - Added [`pages/api/reports/presets.js`](../../pages/api/reports/presets.js) (`GET`/`POST`/`DELETE` saved filter presets in `commander_venue_settings.desk_customization.report_presets` via atomic `fn_commander_desk_patch`, capped at 25 presets per venue).
   - Added [`src/lib/commander/ownerBoardPacket.js`](../../src/lib/commander/ownerBoardPacket.js) and [`pages/api/reports/board-packet.js`](../../pages/api/reports/board-packet.js) producing an XSS-escaped, black-on-white printable HTML/PDF Owner Board Packet combining Daily Summary, Revenue, Table Utilization, Waitlist Metrics, and Tax/Title 31 Compliance.
   - Wired freshness stamps, clickable KPI drill-downs, saved report presets, and Owner Board Packet export across all six reporting & retention pages without adding any raw `<button>` or raw `role="dialog"` elements.

## Verification

- Unit & route integration tests in `tests/unit/r4OwnerIntelligenceUx.test.js`.
- Verified with `npm test && npm run test:global-header`.
