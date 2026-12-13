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

function activeTerminalFingerprint() {
  const ls = getLocalStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem('commander_staff');
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return '';
    return `${String(parsed.id ?? '')}|${String(parsed.venue_id ?? '')}|${String(parsed.role ?? '').toLowerCase()}`;
  } catch {
    return '';
  }
}

function storageKeyFor(venueKey) {
  return `${STORAGE_PREFIX}${venueKey}`;
}

function isValidCachedStaff(staff, venueKey) {
  if (!staff || typeof staff !== 'object' || Array.isArray(staff)) return false;
  if (typeof staff.sig !== 'string' || staff.sig.trim().length === 0) return false;
  if (staff.venue_id === null || staff.venue_id === undefined) return false;
  return String(staff.venue_id).trim() === venueKey;
}

/**
 * Cache a server-verified staff session for `venueId` for 5 minutes.
 * Returns true if cached, false if rejected (missing venueId, missing sig, or venue mismatch).
 */
export function cacheVerifiedStaffPin(venueId, staff) {
  const venueKey = normalizeVenueKey(venueId);
  if (!venueKey || !isValidCachedStaff(staff, venueKey)) return false;

  const terminalFingerprint = activeTerminalFingerprint();
  const entry = {
    staff: { ...staff },
    expiresAt: Date.now() + PIN_CACHE_TTL_MS,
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
