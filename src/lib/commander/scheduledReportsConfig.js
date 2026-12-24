/**
 * The scheduled owner report choices (2026-12-11). Pure and browser-safe: the
 * Settings page and the settings route both read these; the sending lives in
 * src/lib/commander/scheduledReports.js.
 */
export const SCHEDULED_REPORTS_SETTING = 'scheduled_reports';
export const SCHEDULED_REPORT_ACTION = 'scheduled_owner_report';

export const SCHEDULED_REPORTS = Object.freeze([
  { id: 'daily_summary', label: 'Daily Summary' },
  { id: 'revenue', label: 'Revenue' },
  { id: 'table_utilization', label: 'Table Utilization' },
  { id: 'waitlist_metrics', label: 'Waitlist Metrics' },
  { id: 'tax_compliance', label: 'Tax Compliance Summary' },
  { id: 'rewards_memberships', label: 'Rewards & Memberships' },
]);
export const SCHEDULED_REPORT_IDS = Object.freeze(SCHEDULED_REPORTS.map((r) => r.id));
export const SCHEDULED_CADENCES = Object.freeze(['daily', 'weekly']);

/** The stored choice, cleaned: known reports once each in a fixed order, and a known cadence (weekly by default). */
export function normalizeScheduledReports(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const asked = new Set(Array.isArray(src.reports) ? src.reports.map((r) => String(r || '')) : []);
  return {
    reports: SCHEDULED_REPORT_IDS.filter((id) => asked.has(id)),
    cadence: SCHEDULED_CADENCES.includes(src.cadence) ? src.cadence : 'weekly',
  };
}

