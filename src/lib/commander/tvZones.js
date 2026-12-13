/**
 * TV Zones / Floor Groups
 *
 * Groups paired wall TVs by room area (Cash Floor, Tournament Wall, Lobby,
 * High Limit, Bar / Lounge, or a custom slug) so staff can filter the Display
 * Hub and target Takeover Blasts, Reset To Standard, and Remote Reloads to a
 * specific zone without interrupting the rest of the room.
 *
 * Emergency safety notices ALWAYS bypass zone filtering and show on every TV.
 */

export const STANDARD_TV_ZONES = Object.freeze([
  Object.freeze({ value: 'cash_floor', label: 'Cash Floor' }),
  Object.freeze({ value: 'tournament_wall', label: 'Tournament Wall' }),
  Object.freeze({ value: 'lobby', label: 'Lobby' }),
  Object.freeze({ value: 'high_limit', label: 'High Limit' }),
  Object.freeze({ value: 'bar_lounge', label: 'Bar / Lounge' }),
]);

const ZONE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * Normalize a TV zone slug ('' when unset/all).
 * Returns null if a non-empty value fails strict slug validation.
 */
export function normalizeTvZone(raw) {
  if (raw === undefined || raw === null) return '';
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed || trimmed === 'all' || trimmed === 'none') return '';
  const slug = trimmed.replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '');
  if (!slug || !ZONE_SLUG_RE.test(slug)) return null;
  return slug;
}

/** Human-readable label for a zone slug. */
export function tvZoneLabel(zone) {
  const clean = normalizeTvZone(zone);
  if (!clean) return 'Unassigned';
  const preset = STANDARD_TV_ZONES.find((z) => z.value === clean);
  if (preset) return preset.label;
  return clean
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Extract the normalized zone slug from a display row or config object.
 */
export function deviceZoneOf(deviceOrConfig) {
  if (!deviceOrConfig || typeof deviceOrConfig !== 'object') return '';
  const raw = deviceOrConfig.config && typeof deviceOrConfig.config === 'object'
    ? deviceOrConfig.config.zone
    : deviceOrConfig.zone;
  const clean = normalizeTvZone(raw);
  return clean || '';
}

/**
 * True when a device belongs to `targetZone` (or `targetZone` is unset/all).
 * Emergency takeovers always return true regardless of zone.
 */
export function matchesTvZone(deviceOrConfig, targetZone, { isEmergency = false } = {}) {
  if (isEmergency) return true;
  const cleanTarget = normalizeTvZone(targetZone);
  if (!cleanTarget) return true;
  return deviceZoneOf(deviceOrConfig) === cleanTarget;
}
