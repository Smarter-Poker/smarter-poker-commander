/** Small first-paint labels; artwork and searchable tool objects load on demand. */
export const COBALT_WORKSPACE_NAVIGATION = Object.freeze({
  staff: {
    title: 'Staff & Operations',
    routes: {
      cashier: 'Cashier',
      staff: 'Employee Maintenance',
      'time-clock': 'Clock-In / Out',
      'poker-room': 'Poker Room Functions',
      schedule: 'Staff Schedule',
      'shift-handoff': 'Shift Handoff',
      'time-billing': 'Time Billing',
      incidents: 'Incidents',
      'room-presets': 'Daily Presets',
    },
  },
  displays: {
    title: 'Promotions & Displays',
    routes: {
      displays: 'TV Displays',
      comps: 'Comps',
      'displays/announcements': 'Display: Announcements',
      'displays/promotions': 'Display: Promotions',
      'leaderboard-builder': 'Leaderboard Builder',
      'displays/leaderboard': 'Display: Leaderboard',
      'displays/combined': 'Display: Combined',
      streaming: 'Streaming',
      notifications: 'Notifications',
      promotions: 'Promotions',
      'displays/dealers': 'Dealer Rotation',
      'high-hands': 'High Hands',
    },
  },
  reports: {
    title: 'Reports & System',
    routes: {
      reports: 'Reports Hub',
      'reports/tournament-results': 'Tournament Results',
      'reports/daily-summary': 'Daily Summary',
      'reports/revenue': 'Revenue Report',
      'reports/staff-activity': 'Staff Activity',
      'reports/player-activity': 'Player Activity',
      analytics: 'Analytics',
      'reports/analytics-daily': 'Analytics Daily',
      'reports/table-utilization': 'Table Utilization',
      'reports/waitlist-metrics': 'Waitlist Metrics',
      'reports/tax-compliance': 'Tax / W-2G',
      activity: 'Activity Feed',
      'churn-prediction': 'Churn Prediction',
      settings: 'Settings',
      'system-info': 'System Info',
      'close-day': 'Close Day',
      exports: 'Exports',
      downloads: 'Downloads',
      'responsible-gaming': 'Responsible Gaming',
      reputation: 'Reputation',
    },
  },
});

export function workspacePath(path) {
  return typeof path === 'string' ? path.split(/[?#]/)[0].replace(/\/$/, '') : '';
}

export function workspaceCurrentLabel(section, path, hideHrefs = []) {
  const route = workspacePath(path);
  if (hideHrefs.some((href) => workspacePath(href) === route)) return null;
  if (!route.startsWith('/commander/')) return null;
  return COBALT_WORKSPACE_NAVIGATION[section]?.routes[route.slice('/commander/'.length)] || null;
}
