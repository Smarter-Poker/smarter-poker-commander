/**
 * Route audit 2026-12-10 (CMD-G). The Displays page pairs a TV and sets what
 * it shows. POST /api/displays and PATCH /api/displays/[deviceId]/config
 * stored `device_type`, `display_mode` and `rotation_screens` exactly as sent,
 * from any staff session. A paired TV reads its `display_mode` back and moves
 * to that screen, so the stored value has to be one of the screens that exist.
 * Pure; no I/O.
 */

// The page sends 'tv'. The others are the kinds of screen a room pairs.
export const DISPLAY_DEVICE_TYPES = Object.freeze(['tv', 'tablet', 'monitor', 'projector', 'kiosk']);

// 'rotation' plus every screen a TV can be sent to (useDisplayHeartbeat's map).
export const DISPLAY_SCREENS = Object.freeze([
  'waitlist', 'tables', 'promotions', 'high_hand', 'freerolls', 'announcements', 'dealers', 'leaderboard', 'clock', 'live_clock', 'combined', 'stream_overlay', 'l_bar', 'floor-wallboard',
]);
export const DISPLAY_MODES = Object.freeze(['rotation', ...DISPLAY_SCREENS]);

const clean = (value) => String(value === undefined || value === null ? '' : value).trim().toLowerCase();

/** The stored value, or null when the request named something else. */
export function cleanDeviceType(value) {
  const v = clean(value);
  return DISPLAY_DEVICE_TYPES.includes(v) ? v : null;
}

export function cleanDisplayMode(value) {
  const v = clean(value);
  return DISPLAY_MODES.includes(v) ? v : null;
}

/** Known screens only, in the order sent, no repeats; null when none is left. */
export function cleanRotationScreens(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    const v = clean(item);
    if (DISPLAY_SCREENS.includes(v) && !out.includes(v)) out.push(v);
  }
  return out.length > 0 ? out : null;
}

export function cleanDeviceName(value, fallback) {
  const v = typeof value === 'string' ? value.trim().slice(0, 80) : '';
  return v || fallback;
}

const displayRegistration = { DISPLAY_DEVICE_TYPES, DISPLAY_SCREENS, DISPLAY_MODES, cleanDeviceType, cleanDisplayMode, cleanRotationScreens, cleanDeviceName };
export default displayRegistration;
