/**
 * Role-aware 5-minute verified Staff PIN cache (in-memory + sessionStorage per venueId).
 *
 * Security invariants:
 *  - Only caches server-signed staff objects (`staff.sig` must be a non-empty string).
 *  - Strictly scoped to `venueId` (`String(staff.venue_id) === String(venueId)`).
 *  - Role-checked on read via `hasRole(staff, requiredRoles)` so a lower-privilege
 *    cached session (e.g. cashier) is never returned for a higher-privilege action
 *    (e.g. MANAGER_ROLES).
 *  - Automatically expires after `PIN_CACHE_TTL_MS` (5 minutes).
 */
import { hasRole } from './roleGuard';

export const PIN_CACHE_TTL_MS = 5 * 60 * 1000;
const PIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const STAFF_OVERRIDE_KEY = 'commander_staff_override';

const STORAGE_PREFIX = 'cmd_verified_pin_';
const memoryCache = new Map();

function normalizeVenueKey(venueId) {
  if (venueId === null || venueId === undefined) return null;
  const key = String(venueId).trim();
  return key ? key : null;
}

function getSessionStorage() {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function getLocalStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function readActiveTerminalSession() {
  const ls = getLocalStorage();
  const ss = getSessionStorage();
  if (!ls && !ss) return null;

  let baseStaff = null;
  if (ls) {
    try {
      const raw = ls.getItem('commander_staff');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          baseStaff = parsed;
        }
      }
    } catch {
      baseStaff = null;
    }
  }

  if (ss) {
    try {
      const rawOverride = ss.getItem(STAFF_OVERRIDE_KEY);
      if (rawOverride) {
        const record = JSON.parse(rawOverride);
        const sess = record?.session;
        const exp = Number(record?.expires_at);
        const overrideLive = Boolean(
          sess
          && typeof sess === 'object'
          && !Array.isArray(sess)
          && Number.isFinite(exp)
          && exp > Date.now()
          && (!baseStaff || String(sess.venue_id ?? '') === String(baseStaff.venue_id ?? '')),
        );
        if (overrideLive) {
          return sess;
        }
      }
    } catch {
      // Ignore corrupt override record and fall back to base terminal session.
    }
  }

  return baseStaff;
}

function activeTerminalFingerprint() {
  const ls = getLocalStorage();
  const ss = getSessionStorage();
  if (!ls && !ss) return null;
  const active = readActiveTerminalSession();
  if (!active) return '';
  return [
    String(active.id ?? ''),
    String(active.user_id ?? ''),
    String(active.venue_id ?? ''),
    String(active.role ?? '').toLowerCase(),
    String(active.session_ts ?? ''),
  ].join('|');
}

function storageKeyFor(venueKey) {
  return `${STORAGE_PREFIX}${venueKey}`;
}

function serverExpiryFor(staff) {
  if (typeof staff?.session_ts !== 'number' || !Number.isFinite(staff.session_ts)) {
    return null;
  }
  return staff.session_ts + PIN_SESSION_TTL_MS;
}

function isValidCachedStaff(staff, venueKey) {
  if (!staff || typeof staff !== 'object' || Array.isArray(staff)) return false;
  if (typeof staff.sig !== 'string' || staff.sig.trim().length === 0) return false;
  const hasId = staff.id !== null && staff.id !== undefined && String(staff.id).trim() !== '';
  const hasUserId = staff.user_id !== null && staff.user_id !== undefined && String(staff.user_id).trim() !== '';
  if (!hasId && !hasUserId) return false;
  if (staff.venue_id === null || staff.venue_id === undefined) return false;
  return String(staff.venue_id).trim() === venueKey;
}

/**
 * Cache a server-verified staff session for `venueId` for up to 5 minutes,
 * capped strictly at the signed session's server expiry.
 * Returns true if cached, false if rejected (missing venueId, missing sig/identity,
 * already expired on server, or venue mismatch).
 */
export function cacheVerifiedStaffPin(venueId, staff) {
  const venueKey = normalizeVenueKey(venueId);
  if (!venueKey || !isValidCachedStaff(staff, venueKey)) return false;

  const now = Date.now();
  const serverExpiry = serverExpiryFor(staff);
  if (serverExpiry !== null && !(serverExpiry > now)) {
    return false;
  }
  const expiresAt = serverExpiry !== null
    ? Math.min(now + PIN_CACHE_TTL_MS, serverExpiry)
    : now + PIN_CACHE_TTL_MS;

  const terminalFingerprint = activeTerminalFingerprint();
  const entry = {
    staff: { ...staff },
    expiresAt,
    ...(terminalFingerprint !== null ? { terminalFingerprint } : {}),
  };

  let persistedToStorage = false;
  const storage = getSessionStorage();
  if (storage) {
    try {
      storage.setItem(storageKeyFor(venueKey), JSON.stringify(entry));
      persistedToStorage = true;
    } catch {
      // sessionStorage may be unavailable or full; in-memory cache holds fallback entry.
    }
  }

  memoryCache.set(venueKey, { ...entry, persistedToStorage });
  return true;
}

/**
 * Read a cached verified staff session for `venueId` if unexpired, signed, matching
 * `venueId`, matching the active terminal session, and satisfying `requiredRoles`
 * (when provided). When `sessionStorage` is available and held the entry, an external
 * sweep (such as logout or staff switch) immediately invalidates the in-memory copy.
 * Returns a shallow copy of the verified staff object, or null.
 */
export function getCachedVerifiedStaffPin(venueId, requiredRoles) {
  const venueKey = normalizeVenueKey(venueId);
  if (!venueKey) return null;

  const storage = getSessionStorage();
  let entry = null;

  if (storage) {
    try {
      const raw = storage.getItem(storageKeyFor(venueKey));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          entry = { ...parsed, persistedToStorage: true };
          memoryCache.set(venueKey, entry);
        }
      } else {
        const mem = memoryCache.get(venueKey) || null;
        if (mem && !mem.persistedToStorage) {
          entry = mem;
        } else {
          // External sessionStorage sweep (logout / staff switch) invalidates memoryCache.
          memoryCache.delete(venueKey);
          return null;
        }
      }
    } catch {
      clearCachedVerifiedStaffPin(venueKey);
      return null;
    }
  } else {
    entry = memoryCache.get(venueKey) || null;
  }

  if (!entry || typeof entry.expiresAt !== 'number' || !Number.isFinite(entry.expiresAt)) {
    clearCachedVerifiedStaffPin(venueKey);
    return null;
  }

  const now = Date.now();
  if (!(now < entry.expiresAt)) {
    clearCachedVerifiedStaffPin(venueKey);
    return null;
  }

  if (!isValidCachedStaff(entry.staff, venueKey)) {
    clearCachedVerifiedStaffPin(venueKey);
    return null;
  }

  const serverExpiry = serverExpiryFor(entry.staff);
  if (serverExpiry !== null && !(now < serverExpiry)) {
    clearCachedVerifiedStaffPin(venueKey);
    return null;
  }

  const currentFingerprint = activeTerminalFingerprint();
  if (
    currentFingerprint !== null
    && typeof entry.terminalFingerprint === 'string'
    && entry.terminalFingerprint !== currentFingerprint
  ) {
    clearCachedVerifiedStaffPin(venueKey);
    return null;
  }

  if (requiredRoles !== undefined && requiredRoles !== null) {
    if (!hasRole(entry.staff, requiredRoles)) {
      return null;
    }
  }

  return { ...entry.staff };
}

/**
 * Clear cached verified Staff PIN for a specific `venueId`, or all venues when omitted.
 */
export function clearCachedVerifiedStaffPin(venueId) {
  const storage = getSessionStorage();
  const venueKey = normalizeVenueKey(venueId);

  if (!venueKey) {
    memoryCache.clear();
    if (storage) {
      try {
        const toRemove = [];
        for (let i = 0; i < storage.length; i += 1) {
          const k = storage.key(i);
          if (k && k.startsWith(STORAGE_PREFIX)) toRemove.push(k);
        }
        for (const k of toRemove) storage.removeItem(k);
      } catch {
        // Ignore storage errors on clear.
      }
    }
    return;
  }

  memoryCache.delete(venueKey);
  if (storage) {
    try {
      storage.removeItem(storageKeyFor(venueKey));
    } catch {
      // Ignore storage errors on clear.
    }
  }
}

export default {
  PIN_CACHE_TTL_MS,
  cacheVerifiedStaffPin,
  getCachedVerifiedStaffPin,
  clearCachedVerifiedStaffPin,
};
