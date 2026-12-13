/**
 * #SMARTERDESIGN page image headers - one entry per Club Commander staff page
 * (Dan, 2026-11-27: "CLUB COMMANDER NEEDS THE SAME #SMARTERDESIGN UPGRADE TO
 * EVERY SINGLE PAGE, SUBPAGE, BUTTON AND EVERYTHING ELSE, EXACTLY LIKE WE'VE
 * DONE FOR EVERY OTHER WORLD HUB PAGE").
 *
 * Each route names its page title and the artwork pair in
 * public/images/smarterdesign/headers/<art>-seal.webp / -scene.webp (the same
 * library World Hub uses; `cashier` is Club Arena's Cashier vault, the
 * reference header). Every page gets the pair that depicts what the page
 * does (2026-11-28: 82 distinct pairs for 85 pages, chosen by looking at
 * the art). A pair is shared only inside one section and only where the
 * pages are the same job under two routes (Dealer Rotation, Tournament
 * Settings, the Documentation pages); sections never share each other's.
 * `tests/unit/smarterdesign.law.test.js` caps the reuse count.
 *
 * toolSeal selects the destination object shown on its dashboard launcher.
 * The full-width scene and its responsive variants always use art.
 *
 * Routes with NO entry get no image header on purpose: TV displays, kiosks,
 * table tablets, the public check-in and tournament screens, and the sign-in
 * and onboarding flows. They still get the #SMARTERDESIGN palette and rims.
 */
export const PAGE_HEADERS = {
  '/commander/dashboard': { title: 'Dashboard', art: 'training-session-dashboard' },
  '/commander/activity': { title: 'Activity', art: 'training-training-feed', toolSeal: 'activity' },
  '/commander/admin': { title: 'Admin Dashboard', art: 'training-skill-tree' },
  '/commander/admin/leads': { title: 'Leads', art: 'training-study-group-finder', parent: 'Admin' },
  '/commander/admin/pilots': { title: 'Pilots', art: 'pnm-locations', parent: 'Admin' },
  '/commander/analytics': { title: 'Analytics', art: 'jarvis', toolSeal: 'analytics' },
  '/commander/announcements': { title: 'Announcements', art: 'news' },
  '/commander/notifications': { title: 'Notifications', art: 'pnm-alerts', toolSeal: 'notifications' },
  '/commander/arena-ledger': { title: 'Arena Ledger', art: 'bankroll' },
  '/commander/cashier': { title: 'Cashier', art: 'cashier' },
  '/commander/close-day': { title: 'Close Day', art: 'commander-close-day', toolSeal: 'close-day' },
  '/commander/time-billing': { title: 'Time Billing', art: 'toke-shift', toolSeal: 'time-billing' },
  '/commander/churn-prediction': { title: 'Churn Prediction', art: 'goals', toolSeal: 'churn-prediction' },
  '/commander/reputation': { title: 'Player Reputation', art: 'staking-profile' },
  '/commander/responsible-gaming': { title: 'Responsible Gaming', art: 'training-tilt-guard', toolSeal: 'responsible-gaming' },
  '/commander/clock-setup': { title: 'Tournament Clocks', art: 'training-goals', sceneByTitle: { 'Tournament Clocks': 'clock-studio' }, toolSeal: 'clock-setup' },
  '/commander/comps': { title: 'Comps', art: 'store-rewards', toolSeal: 'comps' },
  '/commander/promotions': { title: 'Promotions', art: 'store-wishlist', toolSeal: 'promotions' },
  '/commander/high-hands': { title: 'High Hands', art: 'preflop-achievements', toolSeal: 'high-hands' },
  '/commander/leagues': { title: 'Leagues', art: 'series', toolSeal: 'leagues', useLayoutTitle: true },
  '/commander/freerolls': { title: 'Free Rolls', art: 'commander-freerolls', toolSeal: 'leagues-tab-freerolls', useLayoutTitle: true },
  '/commander/leaderboard-builder': { title: 'Leaderboard Builder', art: 'preflop-leaderboard', toolSeal: 'leaderboard-builder' },
  '/commander/tournament-leaderboards': { title: 'Tournament Leaderboards', art: 'training-community-leaderboard', toolSeal: 'leaderboard-builder' },
  '/commander/dealers': { title: 'Dealers', art: 'toke-home', toolSeal: 'displays-dealers' },
  '/commander/dealer-rotation': { title: 'Dealer Rotation', art: 'commander-dealer-rotation', toolSeal: 'dealer-rotation' },
  '/commander/staff': { title: 'Staff', art: 'pnm-more', toolSeal: 'staff' },
  '/commander/schedule': { title: 'Staff Schedule', art: 'training-training-calendar' },
  '/commander/time-clock': { title: 'Time Clock', art: 'training-focus-timer', toolSeal: 'time-clock' },
  '/commander/shift-handoff': { title: 'Shift Handoff', art: 'training-session-notes', toolSeal: 'shift-handoff' },
  '/commander/displays': { title: 'Displays', art: 'training-scenario-demo', toolSeal: 'displays', sceneByTitle: { 'Tournament Clocks': 'clock-studio' }, toolSealByTitle: { 'Tournament Clocks': 'displays-filter-clock' }, useLayoutTitle: true },
  '/commander/streaming': { title: 'Streaming', art: 'sports', toolSeal: 'streaming' },
  '/commander/docs': { title: 'Documentation', art: 'rules' },
  '/commander/docs/manager-guide': { title: 'Manager Guide', art: 'training-glossary', parent: 'Documentation' },
  '/commander/docs/staff-guide': { title: 'Staff Guide', art: 'training-my-playbook', parent: 'Documentation' },
  '/commander/docs/troubleshooting': { title: 'Troubleshooting', art: 'rules', parent: 'Documentation' },
  '/commander/incidents': { title: 'Incidents', art: 'training-blind-defense', toolSeal: 'incidents' },
  '/commander/downloads': { title: 'Downloads', art: 'export' },
  '/commander/install': { title: 'Install On Tablet', art: 'training-gto-preloader', toolSeal: 'table-tablets' },
  '/commander/exports': { title: 'Data Exports', art: 'toke-vault', toolSeal: 'exports' },
  '/commander/member-import': { title: 'Import Members', art: 'training-hand-history-upload', toolSeal: 'member-import' },
  '/commander/floor': { title: 'Floor Map', art: 'pnm-map', toolSeal: 'floor' },
  '/commander/floor-calls': { title: 'Floor Calls', art: 'commander-floor-calls', toolSeal: 'floor-calls' },
  '/commander/tables': { title: 'Tables', art: 'commander-tables' },
  '/commander/table-assignments': { title: 'Table Assignments', art: 'training-position-mastery', toolSeal: 'table-assignments' },
  '/commander/table-tablets': { title: 'Table Tablets', art: 'store-order-detail', toolSeal: 'table-tablets' },
  '/commander/table-vibes': { title: 'Table Vibes', art: 'commander-table-vibes' },
  '/commander/game-types': { title: 'Game Types', art: 'training-table-wizard' },
  '/commander/open-game': { title: 'Open Cash Game', art: 'poker_cash' },
  '/commander/must-move': { title: 'Must-Move Games', art: 'training-multi-table' },
  '/commander/waitlist/desk': { title: 'Waitlist Desk', art: 'commander-waitlist-desk', toolSeal: 'waitlist-desk' },
  '/commander/members': { title: 'Members', art: 'players' },
  '/commander/members/[id]': { title: 'Member', art: 'training-player-profiles', toolSeal: 'members', parent: 'Members', useLayoutTitle: true },
  '/commander/membership-plans': { title: 'Membership Plans', art: 'vip' },
  '/commander/marketplace': { title: 'Marketplace', art: 'store-cart' },
  '/commander/poker-room': { title: 'Poker Room', art: 'pnm-venues' },
  '/commander/room-presets': { title: 'Daily Presets', art: 'pnm-calendar', toolSeal: 'room-presets' },
  '/commander/settings': { title: 'Settings', art: 'settings' },
  '/commander/system-info': { title: 'System Info', art: 'training-custom-solve', toolSeal: 'system-info' },
  '/commander/print-station': { title: 'Print Station', art: 'receipts' },
  '/commander/qr-code': { title: 'Check-In QR Code', art: 'training-weakness-scanner' },
  '/commander/reports': { title: 'Reports', art: 'reports' },
  '/commander/reports/analytics-daily': { title: 'Daily Analytics', art: 'toke-analytics', parent: 'Reports' },
  '/commander/reports/daily-summary': { title: 'Daily Summary', art: 'training-daily-goals', toolSeal: 'reports-daily-summary', parent: 'Reports' },
  '/commander/reports/player-activity': { title: 'Player Activity', art: 'preflop-stats', toolSeal: 'reports-player-activity', parent: 'Reports' },
  '/commander/reports/revenue': { title: 'Revenue', art: 'staking', parent: 'Reports' },
  '/commander/reports/staff-activity': { title: 'Staff Activity', art: 'training-streaks', toolSeal: 'reports-staff-activity', parent: 'Reports' },
  '/commander/reports/table-utilization': { title: 'Table Utilization', art: 'training-aggregate', toolSeal: 'reports-table-utilization', parent: 'Reports' },
  '/commander/reports/tax-compliance': { title: 'Tax Compliance', art: 'tax', toolSeal: 'reports-tax-compliance', parent: 'Reports' },
  '/commander/reports/tournament-results': { title: 'Tournament Results', art: 'training-famous-finals', toolSeal: 'reports-tournament-results', parent: 'Reports' },
  '/commander/reports/waitlist-metrics': { title: 'Waitlist Metrics', art: 'training-progress', toolSeal: 'reports-waitlist-metrics', parent: 'Reports' },
  '/commander/tournaments': { title: 'Tournament Manager', art: 'poker_mtt', toolSeal: 'tournaments' },
  '/commander/tournaments/[id]/settings': { title: 'Tournament Settings', art: 'training-tournament-prep', toolSeal: 'tournament-settings', parent: 'Tournament' },
  '/commander/tournament-controls': { title: 'Tournament Director', art: 'training-tournaments', toolSeal: 'tournament-controls' },
  '/commander/tournament-maintenance': { title: 'Tournament Calendar', art: 'training-drill-builder', sceneByTitle: { 'Tournament Calendar': 'tournament-week' }, toolSeal: 'tournament-maintenance' },
  '/commander/tournament-settings': { title: 'Tournament Templates', art: 'tournament-gallery', toolSeal: 'tournament-settings', useLayoutTitle: true },
  '/commander/td/[tournamentId]': { title: 'Control Center', art: 'commander-td-control', toolSeal: 'tournament-controls', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/chips': { title: 'Chip Counts', art: 'commander-chip-counts', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/clock': { title: 'Clock', art: 'tournament-calendar', toolSeal: 'displays-filter-clock', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/color-up': { title: 'Color Up', art: 'icm', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/dealers': { title: 'Dealer Rotation', art: 'commander-dealer-rotation', toolSeal: 'dealer-rotation', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/payouts': { title: 'Payouts', art: 'training-rake-solutions', toolSeal: 'reports-revenue', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/players': { title: 'Players', art: 'training-multiway-preflop', toolSeal: 'members', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/register': { title: 'Register Player', art: 'preflop-tutorial', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/reports': { title: 'Reports', art: 'training-icm-simulator', toolSeal: 'reports', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/results': { title: 'Final Results', art: 'pnm-series', parent: 'Tournament Director' },
  '/commander/td/[tournamentId]/tables': { title: 'Tables', art: 'training-final-table-sim', toolSeal: 'tables', parent: 'Tournament Director' },
};

/** Normalise a Next route (`router.pathname`) to its registry key. */
export function pageHeaderFor(pathname) {
  if (!pathname) return null;
  const key = pathname.replace(/\/index$/, '').replace(/\/$/, '') || pathname;
  return PAGE_HEADERS[key] || null;
}

/** "Members | Commander" -> "Members"; "Commander - Clock" -> "Clock". */
export function cleanLayoutTitle(title) {
  if (typeof title !== 'string') return '';
  // A layout title is "Page | Suffix" for the browser tab, where the suffix is
  // the brand or the venue ("Tournament Templates | Club JAQK"). The masthead
  // shows the page name only, so any spaced " | " tail is dropped.
  return title
    .replace(/\s+\|\s+.*$/, '')
    .replace(/\s*\|\s*(Club\s+)?Commander\s*$/i, '')
    .replace(/^(Club\s+)?Commander\s*[-|]\s*/i, '')
    .trim();
}
