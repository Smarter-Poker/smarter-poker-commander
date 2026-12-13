/**
 * Lightweight pure config helpers split out of floorAttention.js so
 * pages/commander/settings.js does not pull the full 42 kB floorAttention
 * module (roleAccess, tierConfig, floorFeeds) into its First-Load JS bundle.
 */

export function extractTabletOps(source) {
  if (!source || typeof source !== 'object') return {};
  const raw = source.tablet_ops ?? source.desk_customization?.tablet_ops;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export function extractIdSecurity(source) {
  if (!source || typeof source !== 'object') return null;
  const raw = source.id_security ?? source.desk_customization?.id_security;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}

// Per-room switches (Settings, Waitlist & Floor). A switch that was never
// saved is ON. Floor Calls, Dealer Coverage and Must-Move are always on.
export const FLOOR_ALERT_SWITCHES = [
  { key: 'floor_alert_push_due', label: 'Push Due', description: 'Show Dealers Past The Push Point In Needs Attention And Shift Handoff' },
  { key: 'floor_alert_tablets', label: 'Table Tablets', description: 'Show Paired Tablets On Open Tables That Stopped Checking In' },
  { key: 'floor_alert_clocks', label: 'Clocks Running', description: 'Show Timed Seats Running Past The Longest Sitting Counted' },
];

export function floorAlertSwitches(settings) {
  const out = {};
  for (const item of FLOOR_ALERT_SWITCHES) out[item.key] = settings?.[item.key] !== false;
  return out;
}
