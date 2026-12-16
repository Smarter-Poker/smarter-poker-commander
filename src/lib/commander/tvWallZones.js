/**
 * Multi-TV Wall Zones & Staggered Playlist Choreography
 *
 * Pure helpers (no I/O) for organizing paired room TVs into named physical
 * wall zones (Main Wall, Tournament Wing, Lobby, High Limit, or custom) and
 * staggering rotation slots so side-by-side TVs never mirror identical boards.
 * Persists safely inside each device's existing `config.wall_zone` and
 * `config.stagger_index` (zero DB migration required).
 */

export const DEFAULT_WALL_ZONES = Object.freeze([
  'Main Wall',
  'Tournament Wing',
  'Lobby',
  'High Limit',
]);

export const MAX_WALL_ZONE_LENGTH = 48;
export const MAX_STAGGER_INDEX = 49;

export const WALL_ZONE_PRESETS = Object.freeze({
  special_event: Object.freeze({
    id: 'special_event', label: 'Special Event', description: 'Event Messages And Sponsors',
    display_mode: 'rotation', rotation_screens: Object.freeze(['announcements', 'promotions']), rotation_interval: 20,
  }),
  closed: Object.freeze({
    id: 'closed', label: 'After Hours', description: 'Show Room Announcements Only',
    display_mode: 'announcements', rotation_screens: Object.freeze(['announcements']), rotation_interval: 30,
  }),
  cash_night: Object.freeze({
    id: 'cash_night',
    label: 'Cash Night',
    description: 'Staggered Waitlist, High Hand, And Promotions Rotation For Peak Cash Play',
    display_mode: 'rotation',
    rotation_screens: Object.freeze(['waitlist', 'high_hand', 'promotions']),
    rotation_interval: 30,
  }),
  tournament_day: Object.freeze({
    id: 'tournament_day',
    label: 'Tournament Day',
    description: 'Live Tournament Clock, Waitlist, And Leaderboard Staggered Across The Zone',
    display_mode: 'rotation',
    rotation_screens: Object.freeze(['live_clock', 'waitlist', 'leaderboard']),
    rotation_interval: 30,
  }),
  final_table: Object.freeze({
    id: 'final_table',
    label: 'Final Table',
    description: 'Live Clock, Promotions, And Room Announcements Focused On Feature Action',
    display_mode: 'rotation',
    rotation_screens: Object.freeze(['live_clock', 'promotions', 'announcements']),
    rotation_interval: 25,
  }),
  lobby_welcome: Object.freeze({
    id: 'lobby_welcome',
    label: 'Lobby Welcome',
    description: 'Waitlist, Live Table Status, Promotions, And Announcements For Walk-In Players',
    display_mode: 'rotation',
    rotation_screens: Object.freeze(['waitlist', 'tables', 'promotions', 'announcements']),
    rotation_interval: 30,
  }),
});

export const WALL_ZONE_PRESET_LIST = Object.freeze(Object.values(WALL_ZONE_PRESETS));

/** Clean a wall zone label to a bounded safe string (empty string clears zone). */
export function sanitizeWallZoneName(raw) {
  if (raw === undefined || raw === null) return '';
  const cleaned = String(raw)
    .replace(/[^a-zA-Z0-9 &/_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_WALL_ZONE_LENGTH);
  return cleaned;
}

/** Normalize a non-negative integer stagger phase index [0..49]. */
export function normalizeStaggerIndex(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(MAX_STAGGER_INDEX, Math.floor(n));
}

/** Look up a known wall zone preset by key. */
export function getWallZonePreset(presetKey) {
  const key = String(presetKey || '').trim().toLowerCase();
  return WALL_ZONE_PRESETS[key] || null;
}

/**
 * Rotate a playlist array left by `staggerIndex` positions so adjacent TVs
 * start on different screens and stay phase-offset as they rotate.
 */
export function staggerPlaylistScreens(screens, staggerIndex = 0) {
  const list = Array.isArray(screens)
    ? screens.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (list.length <= 1) return list;
  const offset = normalizeStaggerIndex(staggerIndex) % list.length;
  if (offset === 0) return [...list];
  return [...list.slice(offset), ...list.slice(0, offset)];
}

/**
 * Return the staggered initial screen for a playlist string or array given a
 * device's `stagger_index`.
 */
export function resolveStaggeredStartScreen(playlist, staggerIndex = 0) {
  const list = Array.isArray(playlist)
    ? playlist.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
    : String(playlist || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
  if (list.length === 0) return null;
  return list[normalizeStaggerIndex(staggerIndex) % list.length];
}

/**
 * Compute deterministic contiguous stagger indexes (0, 1, 2, ...) for all TVs
 * belonging to `zoneName` (or all TVs when `zoneName` is `'All Zones'`).
 */
export function computeZoneStaggerAssignments(devices, zoneName) {
  const targetZone = sanitizeWallZoneName(zoneName);
  const matchAll = targetZone.toLowerCase() === 'all zones';
  const matching = (Array.isArray(devices) ? devices : [])
    .filter((d) => {
      if (!d || typeof d !== 'object') return false;
      const dtype = String(d.device_type || '').toLowerCase();
      if (dtype && !['tv', 'monitor', 'projector'].includes(dtype)) return false;
      if (matchAll) return true;
      const devZone = sanitizeWallZoneName(d.config?.wall_zone);
      return targetZone ? devZone.toLowerCase() === targetZone.toLowerCase() : !devZone;
    })
    .sort((a, b) => {
      const aName = String(a.device_name || a.device_id || '').toLowerCase();
      const bName = String(b.device_name || b.device_id || '').toLowerCase();
      if (aName !== bName) return aName.localeCompare(bName);
      return String(a.device_id || '').localeCompare(String(b.device_id || ''));
    });

  return matching.map((dev, idx) => ({
    device_id: dev.device_id,
    device_name: dev.device_name || dev.device_id,
    wall_zone: sanitizeWallZoneName(dev.config?.wall_zone) || (matchAll ? '' : targetZone),
    stagger_index: idx,
  }));
}

/** Group paired TVs by their configured wall zone (preserving default zone order). */
export function groupDevicesByWallZone(devices) {
  const map = new Map();
  for (const dev of Array.isArray(devices) ? devices : []) {
    if (!dev || typeof dev !== 'object') continue;
    const zone = sanitizeWallZoneName(dev.config?.wall_zone) || 'Unassigned';
    if (!map.has(zone)) map.set(zone, []);
    map.get(zone).push(dev);
  }
  const orderedZones = [
    ...DEFAULT_WALL_ZONES.filter((z) => map.has(z)),
    ...Array.from(map.keys())
      .filter((z) => z !== 'Unassigned' && !DEFAULT_WALL_ZONES.includes(z))
      .sort((a, b) => a.localeCompare(b)),
    ...(map.has('Unassigned') ? ['Unassigned'] : []),
  ];
  return orderedZones.map((zone) => ({
    zone,
    devices: map.get(zone),
  }));
}

const tvWallZones = {
  DEFAULT_WALL_ZONES,
  MAX_WALL_ZONE_LENGTH,
  MAX_STAGGER_INDEX,
  WALL_ZONE_PRESETS,
  WALL_ZONE_PRESET_LIST,
  sanitizeWallZoneName,
  normalizeStaggerIndex,
  getWallZonePreset,
  staggerPlaylistScreens,
  resolveStaggeredStartScreen,
  computeZoneStaggerAssignments,
  groupDevicesByWallZone,
};
export default tvWallZones;
