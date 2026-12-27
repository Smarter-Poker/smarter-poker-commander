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

export const SAR_VAULT_NAV_ROLES = Object.freeze(['owner', 'manager']);

/** Extended workspace sub-routes preserving the 41 primary dashboard destinations while resolving breadcrumbs & role-gated navigation. */
export const COBALT_EXTENDED_WORKSPACE_ROUTES = Object.freeze({
  staff: Object.freeze({
    'dealer-portal': 'Dealer Self-Service Portal',
  }),
  dealers: Object.freeze({
    'dealer-portal': 'Dealer Self-Service Portal',
  }),
  reports: Object.freeze({
    switchover: '1-Click Competitor Switchover',
    'sar-vault': 'Confidential FinCEN SAR Vault',
    'corporate-events': 'Corporate & Charity Events',
    enterprise: 'Multi-Club Enterprise HQ',
    'reports/loss-prevention': 'Loss Prevention & Title 31',
  }),
});

export function workspacePath(path) {
  return typeof path === 'string' ? path.split(/[?#]/)[0].replace(/\/$/, '') : '';
}

export function isWorkspaceRouteAllowedForRole(routeOrHref, staffRole) {
  const clean = workspacePath(routeOrHref);
  const slug = clean.startsWith('/commander/') ? clean.slice('/commander/'.length) : clean.replace(/^\/+/, '');
  if (slug === 'sar-vault') {
    const normRole = String(staffRole || '').trim().toLowerCase();
    return SAR_VAULT_NAV_ROLES.includes(normRole);
  }
  return true;
}

export function getExtendedWorkspaceRoutes(section, staffRole = undefined) {
  const entries = Object.entries(COBALT_EXTENDED_WORKSPACE_ROUTES[section] || {});
  return entries
    .filter(([slug]) => isWorkspaceRouteAllowedForRole(slug, staffRole))
    .map(([slug, label]) => ({
      slug,
      label,
      href: `/commander/${slug}`,
    }));
}

export function workspaceCurrentLabel(section, path, hideHrefs = [], staffRole = undefined) {
  const route = workspacePath(path);
  if (hideHrefs.some((href) => workspacePath(href) === route)) return null;
  if (!route.startsWith('/commander/')) return null;
  const slug = route.slice('/commander/'.length);
  const primary = COBALT_WORKSPACE_NAVIGATION[section]?.routes[slug];
  if (primary) return primary;
  const extended = COBALT_EXTENDED_WORKSPACE_ROUTES[section]?.[slug];
  if (!extended) return null;
  if (staffRole !== undefined && !isWorkspaceRouteAllowedForRole(slug, staffRole)) return null;
  return extended;
}
