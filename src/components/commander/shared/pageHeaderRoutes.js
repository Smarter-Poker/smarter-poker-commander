/**
 * Compact route-key set for `PageHelpHost` (`pages/_app.js`) so synchronous
 * First-Load JS never pulls the full 12 KB `PAGE_HEADERS` artwork/title
 * registry onto sign-in, TV, tablet, or kiosk routes.
 *
 * `tests/unit/phase8LaneCErrorBoundaryPollingPerfPwa.law.test.js` enforces 1:1
 * parity between `PAGE_HEADER_ROUTES` and `Object.keys(PAGE_HEADERS)`.
 */
const CMDR = '/commander/';
const SUFFIXES =
  'dashboard,activity,admin,admin/leads,admin/pilots,analytics,announcements,notifications,arena-ledger,cashier,close-day,time-billing,churn-prediction,reputation,responsible-gaming,clock-setup,comps,promotions,high-hands,leagues,freerolls,leaderboard-builder,tournament-leaderboards,dealers,dealer-rotation,staff,schedule,time-clock,shift-handoff,displays,streaming,docs,docs/manager-guide,docs/staff-guide,docs/troubleshooting,incidents,downloads,install,exports,member-import,floor,floor-calls,tables,table-assignments,table-tablets,table-vibes,game-types,open-game,must-move,waitlist/desk,members,members/[id],membership-plans,marketplace,poker-room,room-presets,settings,system-info,print-station,qr-code,reports,tournaments,tournaments/[id]/settings,tournament-controls,tournament-maintenance,tournament-settings,td/[tournamentId]';
const REPORTS =
  'analytics-daily,daily-summary,player-activity,revenue,staff-activity,table-utilization,tax-compliance,tournament-results,waitlist-metrics';
const TD =
  'chips,clock,color-up,dealers,payouts,players,register,reports,results,tables';

export const PAGE_HEADER_ROUTES = new Set([
  ...SUFFIXES.split(',').map((s) => CMDR + s),
  ...REPORTS.split(',').map((s) => CMDR + 'reports/' + s),
  ...TD.split(',').map((s) => CMDR + 'td/[tournamentId]/' + s),
]);

export function hasPageHeader(pathname) {
  if (!pathname) return false;
  const key = pathname.replace(/\/index$/, '').replace(/\/$/, '') || pathname;
  return PAGE_HEADER_ROUTES.has(key);
}
