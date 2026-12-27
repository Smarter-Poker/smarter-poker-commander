import { REPORT_TOOLS } from '../../../lib/commander/cobaltWorkspaceTools';
import { isDateKey } from '../../../lib/commander/businessDate';

// Destinations and artwork come from the same catalog as the dashboard and
// workspace navigation. This file adds report discovery, never another route list.
export const REPORT_TOOL_GROUPS = [
  { id: 'all', label: 'All Tools' },
  { id: 'performance', label: 'Performance' },
  { id: 'people', label: 'Players & Staff' },
  { id: 'operations', label: 'Room & System' },
];

const DETAILS = {
  '/commander/reports': { group: 'performance', description: 'Room Totals And Shift Packets', keywords: 'summary overview board packet' },
  '/commander/reports/tournament-results': { group: 'performance', description: 'Results, Payouts And Official Exports', keywords: 'hendon mob finishing order prizes winners' },
  '/commander/reports/daily-summary': { group: 'performance', description: 'Daily Reconciliation And Shift Totals', keywords: 'z-report z report cashier cash drawer card time adjustments' },
  '/commander/reports/revenue': { group: 'performance', description: 'House Revenue And Payment Breakdown', keywords: 'income fees time sales membership comps', supportsRange: true },
  '/commander/reports/staff-activity': { group: 'people', description: 'Staff Shifts, Incidents And Audit Trail', keywords: 'floor shift report employee cashier accountability' },
  '/commander/reports/player-activity': { group: 'people', description: 'Player Visits, Sessions And Activity', keywords: 'members roster regulars vip attendance' },
  '/commander/analytics': { group: 'performance', description: 'Room Trends And Period Comparisons', keywords: 'economics peak hours top players daily rollup' },
  '/commander/reports/analytics-daily': { group: 'performance', description: 'Daily Trends And Day-Of-Week Averages', keywords: 'rollup calculate daily metrics' },
  '/commander/reports/table-utilization': { group: 'performance', description: 'Table Hours, Occupancy And Demand', keywords: 'heatmap seat hours game mode', supportsRange: true },
  '/commander/reports/waitlist-metrics': { group: 'performance', description: 'Wait Times, Conversion And Signups', keywords: 'queue abandonment no show', supportsRange: true },
  '/commander/reports/tax-compliance': { group: 'operations', description: 'Tax Events, Forms And Filing Records', keywords: 'w2g w-2g 1096 irs withholding jackpot compliance' },
  '/commander/activity': { group: 'people', description: 'Live Room Events And Recent Activity', keywords: 'feed audit floor calls transactions' },
  '/commander/churn-prediction': { group: 'people', description: 'Returning Players And Win-Back Outreach', keywords: 'retention risk regulars welcome back' },
  '/commander/settings': { group: 'operations', description: 'Room Rules, Branding And Configuration', keywords: 'rates security business hours timezone notifications' },
  '/commander/system-info': { group: 'operations', description: 'System Health, Devices And Diagnostics', keywords: 'version support printer realtime' },
  '/commander/close-day': { group: 'operations', description: 'Reconcile And Close The Business Day', keywords: 'end of day z-report cash variance lock reopen' },
  '/commander/exports': { group: 'operations', description: 'Data Files And Accounting Exports', keywords: 'csv json download quickbooks xero journal snapshot' },
  '/commander/downloads': { group: 'operations', description: 'Desktop Apps And Device Setup', keywords: 'windows mac linux tablet ipad install printer' },
  '/commander/responsible-gaming': { group: 'operations', description: 'Player Protection And Exclusion Checks', keywords: 'limits self exclusion banned coalition compliance' },
  '/commander/reputation': { group: 'people', description: 'Member Reviews And Room History', keywords: 'ratings reliability sportsmanship etiquette communication' },
};

export const REPORT_DISCOVERY_TOOLS = REPORT_TOOLS.map((tool) => ({ ...tool, ...DETAILS[tool.href] }));

const dailyReport = REPORT_TOOLS.find((tool) => tool.href === '/commander/reports/daily-summary');
const staffReport = REPORT_TOOLS.find((tool) => tool.href === '/commander/reports/staff-activity');
const taxReport = REPORT_TOOLS.find((tool) => tool.href === '/commander/reports/tax-compliance');
const reportsHub = REPORT_TOOLS.find((tool) => tool.href === '/commander/reports');
const rgReport = REPORT_TOOLS.find((tool) => tool.href === '/commander/responsible-gaming');

export const REPORT_SHORTCUTS = [
  { ...dailyReport, label: 'Manual Time Adjustments', href: `${dailyReport.href}?section=card-time`, description: 'Additions, Deductions And Reversals', supportsRange: true },
  { ...staffReport, label: 'End-Of-Shift Floor Report', href: `${staffReport.href}?tab=floor`, description: 'Floor Calls, Dealer Pushes And Occupancy' },
  { ...taxReport, label: 'Loss Prevention & Title 31', href: '/commander/reports/loss-prevention', description: 'Rolling 24h CTR, Structuring Watch And Safe Lockers' },
  { ...reportsHub, label: 'Multi-Club Enterprise HQ', href: '/commander/enterprise', description: 'Chain-Wide Occupancy, Cage Flow And Ledger Invariants' },
  { ...reportsHub, label: '1-Click Competitor Switchover', href: '/commander/switchover', description: 'PokerAtlas, Bravo And CasinoTrack Roster Migration' },
  { ...reportsHub, label: 'Corporate & Charity Events', href: '/commander/corporate-events', description: 'B2B Event Invoices, TV Takeovers And 501(c)(3) Receipts' },
  { ...staffReport, label: 'Dealer Self-Service Portal', href: '/commander/dealer-portal', description: 'Dealer Shifts, Game-Certified Swaps And Form 4070 Tokes' },
];

export const ROLE_GATED_REPORT_SHORTCUTS = [
  {
    ...rgReport,
    label: 'Confidential FinCEN SAR Vault',
    href: '/commander/sar-vault',
    description: '30-Day Form 111 Dossiers And $10,000+ OFAC Screening',
    roles: ['owner', 'manager'],
  },
];

export function getReportShortcutsForRole(staffRole) {
  const normRole = String(staffRole || '').trim().toLowerCase();
  const gated = ROLE_GATED_REPORT_SHORTCUTS.filter(
    (item) => Array.isArray(item.roles) && item.roles.includes(normRole)
  );
  return [...REPORT_SHORTCUTS, ...gated];
}

export function filterReportTools(query = '', group = 'all') {
  const terms = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
  return REPORT_DISCOVERY_TOOLS.filter((tool) => {
    if (group !== 'all' && tool.group !== group) return false;
    const haystack = `${tool.label} ${tool.description} ${tool.keywords}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** Range-capable destinations retain the current report period and deep link. */
export function reportToolHref(tool, { range, start, end } = {}) {
  if (!tool.supportsRange || !['today', 'week', 'month', 'quarter', 'custom'].includes(range)) return tool.href;
  if (range === 'custom' && (!isDateKey(start) || !isDateKey(end) || start > end)) return tool.href;
  const query = new URLSearchParams({ range });
  if (range === 'custom') {
    query.set('start', start);
    query.set('end', end);
  }
  return `${tool.href}${tool.href.includes('?') ? '&' : '?'}${query.toString()}`;
}
