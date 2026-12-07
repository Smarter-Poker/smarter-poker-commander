/**
 * Which Commander screens a room actually uses.
 *
 * One row per screen, per device, per day (commander_system_log, action
 * `screen_view`): enough to say "this room lives in these ten screens" without
 * recording who did what. No player data, no staff identity beyond the role.
 */
export const USAGE_ACTION = 'screen_view';
const SEEN_KEY = 'commander_screens_seen';

/** Collapse ids out of a path so /commander/td/<uuid>/clock counts as one screen. */
export function normalizeScreenPath(pathname) {
  const clean = String(pathname || '').split('?')[0].split('#')[0];
  if (!clean.startsWith('/commander')) return null;
  return clean
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/[id]')
    .replace(/\/\d+(?=\/|$)/g, '/[n]')
    .replace(/\/\[[^\]]+\]/g, (m) => (m === '/[n]' ? '/[n]' : '/[id]'))
    .replace(/\/$/, '') || '/commander';
}

/** True the first time this device opens this screen today. */
export function shouldRecordScreen(storage, screen, dayKey) {
  if (!storage || !screen) return false;
  try {
    const raw = JSON.parse(storage.getItem(SEEN_KEY) || '{}');
    const seen = raw.day === dayKey && Array.isArray(raw.screens) ? raw.screens : [];
    if (seen.includes(screen)) return false;
    storage.setItem(SEEN_KEY, JSON.stringify({ day: dayKey, screens: [...seen, screen].slice(-200) }));
    return true;
  } catch {
    return false;
  }
}

/** Rank screens by distinct device-days, most used first. */
export function summarizeScreenUsage(rows) {
  const counts = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const screen = row?.details?.screen;
    if (!screen) continue;
    counts.set(screen, (counts.get(screen) || 0) + 1);
  }
  return [...counts.entries()].map(([screen, opens]) => ({ screen, opens })).sort((a, b) => b.opens - a.opens || a.screen.localeCompare(b.screen));
}
