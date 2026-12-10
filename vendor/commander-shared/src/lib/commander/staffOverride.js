/**
 * Manager override at a lower-role terminal (2026-12-07 QA, D-1).
 *
 * A floor or cashier terminal that opens a manager page (Staff, Activity,
 * Settings) asks for an authorized PIN. That PIN used to unlock only the
 * screen: every data call still went out with the floor session, so Staff
 * showed "Could Not Load Staff Roster (403)", Activity looked empty and
 * Settings opened read-only.
 *
 * The override now carries the VERIFIED staff member's own signed session
 * (minted by /api/staff/verify-pin with purpose 'override', which the server
 * signs to expire after OVERRIDE_TTL_MS). It is:
 *   - scoped to the page that asked for it (its sensitive root, so the
 *     Settings sub-pages share it), never the whole terminal;
 *   - time limited (the server refuses it after the TTL; the client drops it
 *     at the same moment);
 *   - per tab (sessionStorage), so closing the tab ends it.
 * The terminal's own session in `commander_staff` is never touched.
 */
import { sensitiveRootFor } from './roleAccess.js';

export const STAFF_OVERRIDE_KEY = 'commander_staff_override';
export const OVERRIDE_TTL_MS = 15 * 60 * 1000;

function cleanPath(path) {
  return String(path || '').split('?')[0].split('#')[0];
}

/** The page family an override granted on `path` covers. */
export function overrideScopeFor(path) {
  const clean = cleanPath(path);
  return sensitiveRootFor(clean) || clean;
}

export function overrideCoversPath(scope, path) {
  const clean = cleanPath(path);
  return Boolean(scope) && (clean === scope || clean.startsWith(scope + '/'));
}

function storage() {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/**
 * Remember a verified staff session as this tab's override for `path`.
 * `session` is the signed object verify-pin returned. Returns the record.
 */
export function saveStaffOverride(session, path, now = Date.now()) {
  const store = storage();
  if (!store || !session || typeof session !== 'object') return null;
  const record = {
    session,
    scope: overrideScopeFor(path),
    expires_at: now + OVERRIDE_TTL_MS,
  };
  try { store.setItem(STAFF_OVERRIDE_KEY, JSON.stringify(record)); } catch { return null; }
  return record;
}

export function clearStaffOverride() {
  const store = storage();
  try { store?.removeItem(STAFF_OVERRIDE_KEY); } catch { /* storage unavailable */ }
}

/**
 * The live override record for `path` (default: the current page), or null.
 * An expired record is removed as it is read.
 */
export function readStaffOverride(path, now = Date.now()) {
  const store = storage();
  if (!store) return null;
  let record = null;
  try { record = JSON.parse(store.getItem(STAFF_OVERRIDE_KEY) || 'null'); } catch { record = null; }
  if (!record || !record.session || !record.scope) return null;
  let activeVenue;
  try { activeVenue = JSON.parse(localStorage.getItem('commander_staff'))?.venue_id; } catch { return null; }
  if (String(record.session.venue_id) !== String(activeVenue) || !(Number(record.expires_at) > now)) {
    clearStaffOverride();
    return null;
  }
  const here = path !== undefined ? path : (typeof window !== 'undefined' ? (window.location?.pathname || '') : '');
  return overrideCoversPath(record.scope, here) ? record : null;
}

/** The override session as the x-staff-session header string, or ''. */
export function overrideSessionHeader(path, now = Date.now()) {
  const record = readStaffOverride(path, now);
  return record ? JSON.stringify(record.session) : '';
}
