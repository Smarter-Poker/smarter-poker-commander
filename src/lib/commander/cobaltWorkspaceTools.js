/** The 41 Cobalt operations destinations. The dashboard census pins parity. */
export const COBALT_WORKSPACES = Object.freeze({
  staff: Object.freeze({
    title: 'Staff & Operations',
    tools: Object.freeze([
      Object.freeze({ label: 'Cashier', href: '/commander/cashier', art: 'cashier' }),
      Object.freeze({ label: 'Employee Maintenance', href: '/commander/staff', art: 'staff' }),
      Object.freeze({ label: 'Clock-In / Out', href: '/commander/time-clock', art: 'time-clock' }),
      Object.freeze({ label: 'Poker Room Functions', href: '/commander/poker-room', art: 'poker-room' }),
      Object.freeze({ label: 'Staff Schedule', href: '/commander/schedule', art: 'schedule' }),
      Object.freeze({ label: 'Shift Handoff', href: '/commander/shift-handoff', art: 'shift-handoff' }),
      Object.freeze({ label: 'Time Billing', href: '/commander/time-billing', art: 'time-billing' }),
      Object.freeze({ label: 'Incidents', href: '/commander/incidents', art: 'incidents' }),
      Object.freeze({ label: 'Daily Presets', href: '/commander/room-presets', art: 'room-presets' }),
    ]),
  }),
  displays: Object.freeze({
    title: 'Promotions & Displays',
    tools: Object.freeze([
      Object.freeze({ label: 'TV Displays', href: '/commander/displays', art: 'displays' }),
      Object.freeze({ label: 'Comps', href: '/commander/comps', art: 'comps' }),
      Object.freeze({ label: 'Display: Announcements', href: '/commander/displays/announcements?manage=1', art: 'displays-announcements' }),
      Object.freeze({ label: 'Display: Promotions', href: '/commander/displays/promotions?preview=1', art: 'displays-promotions' }),
      Object.freeze({ label: 'Leaderboard Builder', href: '/commander/leaderboard-builder', art: 'leaderboard-builder' }),
      Object.freeze({ label: 'Display: Leaderboard', href: '/commander/displays/leaderboard?preview=1', art: 'displays-leaderboard' }),
      Object.freeze({ label: 'Display: Combined', href: '/commander/displays/combined?preview=1', art: 'displays-combined' }),
      Object.freeze({ label: 'Streaming', href: '/commander/streaming', art: 'streaming' }),
      Object.freeze({ label: 'Notifications', href: '/commander/notifications', art: 'notifications' }),
      Object.freeze({ label: 'Promotions', href: '/commander/promotions', art: 'promotions' }),
      Object.freeze({ label: 'Dealer Rotation', href: '/commander/displays/dealers?preview=1', art: 'displays-dealers' }),
      Object.freeze({ label: 'High Hands', href: '/commander/high-hands', art: 'high-hands' }),
    ]),
  }),
  reports: Object.freeze({
    title: 'Reports & System',
    tools: Object.freeze([
      Object.freeze({ label: 'Reports Hub', href: '/commander/reports', art: 'reports' }),
      Object.freeze({ label: 'Tournament Results', href: '/commander/reports/tournament-results', art: 'reports-tournament-results' }),
      Object.freeze({ label: 'Daily Summary', href: '/commander/reports/daily-summary', art: 'reports-daily-summary' }),
      Object.freeze({ label: 'Revenue Report', href: '/commander/reports/revenue', art: 'reports-revenue' }),
      Object.freeze({ label: 'Staff Activity', href: '/commander/reports/staff-activity', art: 'reports-staff-activity' }),
      Object.freeze({ label: 'Player Activity', href: '/commander/reports/player-activity', art: 'reports-player-activity' }),
      Object.freeze({ label: 'Analytics', href: '/commander/analytics', art: 'analytics' }),
      Object.freeze({ label: 'Analytics Daily', href: '/commander/reports/analytics-daily', art: 'reports-analytics-daily' }),
      Object.freeze({ label: 'Table Utilization', href: '/commander/reports/table-utilization', art: 'reports-table-utilization' }),
      Object.freeze({ label: 'Waitlist Metrics', href: '/commander/reports/waitlist-metrics', art: 'reports-waitlist-metrics' }),
      Object.freeze({ label: 'Tax / W-2G', href: '/commander/reports/tax-compliance', art: 'reports-tax-compliance' }),
      Object.freeze({ label: 'Activity Feed', href: '/commander/activity', art: 'activity' }),
      Object.freeze({ label: 'Churn Prediction', href: '/commander/churn-prediction', art: 'churn-prediction' }),
      Object.freeze({ label: 'Settings', href: '/commander/settings', art: 'settings' }),
      Object.freeze({ label: 'System Info', href: '/commander/system-info', art: 'system-info' }),
      Object.freeze({ label: 'Close Day', href: '/commander/close-day', art: 'close-day' }),
      Object.freeze({ label: 'Exports', href: '/commander/exports', art: 'exports' }),
      Object.freeze({ label: 'Downloads', href: '/commander/downloads', art: 'downloads' }),
      Object.freeze({ label: 'Responsible Gaming', href: '/commander/responsible-gaming', art: 'responsible-gaming' }),
      Object.freeze({ label: 'Reputation', href: '/commander/reputation', art: 'reputation' }),
    ]),
  }),
});

export const REPORT_TOOLS = COBALT_WORKSPACES.reports.tools;
export function getWorkspaceTools(section) {
  return COBALT_WORKSPACES[section]?.tools || [];
}

export function matchWorkspaceTool(tool, path) {
  if (!tool?.href || typeof path !== 'string') return false;
  const currentPath = path.split(/[?#]/)[0].replace(/\/$/, '');
  const toolPath = tool.href.split(/[?#]/)[0].replace(/\/$/, '');
  return currentPath === toolPath;
}

export function getWorkspaceTool(path) {
  for (const [section, workspace] of Object.entries(COBALT_WORKSPACES)) {
    const tool = workspace.tools.find((item) => matchWorkspaceTool(item, path));
    if (tool) return { ...tool, section };
  }
  return null;
}
