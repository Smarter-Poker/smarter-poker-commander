/**
 * Cold-Boot Offline Board Snapshot Cache for Wall TVs
 *
 * Persists a sanitized per-(venueId, screen) board payload in localStorage so
 * a TV that cold-boots or reloads during a room Wi-Fi outage immediately shows
 * its last verified board with an "Updated N Min Ago" note instead of an empty
 * screen or infinite spinner.
 *
 * Security & privacy invariants:
 *  - Recursively strips sensitive PII/auth keys (emails, phones, PINs, tokens,
 *    addresses, SSN/TIN) before writing to storage.
 *  - Enforces a 120 KB payload ceiling and 24-hour maximum age.
 *  - Fails gracefully on disabled storage or QuotaExceededError.
 */

export const TV_OFFLINE_SNAPSHOT_PREFIX = 'commander_tv_offline_snapshot_v1:';
export const TV_OFFLINE_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const TV_OFFLINE_SNAPSHOT_MAX_BYTES = 120_000;

const STRIPPED_KEYS = new Set([
  'email',
  'player_email',
  'phone',
  'player_phone',
  'mobile',
  'phone_number',
  'pin',
  'pin_code',
  'pin_hash',
  'password',
  'token',
  'access_token',
  'refresh_token',
  'auth_token',
  'session_token',
  'ssn',
  'tin',
  'tax_id',
  'address',
  'street_address',
  'date_of_birth',
  'dob',
  'id_number',
  'license_number',
]);

function snapshotKey(venueId, screen) {
  const vid = String(venueId ?? '').trim();
  const scr = String(screen || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!vid || !scr) return '';
  return `${TV_OFFLINE_SNAPSHOT_PREFIX}${vid}:${scr}`;
}

/** Recursively sanitize a snapshot payload, stripping PII/secret fields and bounding depth/arrays. */
export function sanitizeTvSnapshotPayload(value, depth = 0) {
  if (depth > 6) return null;
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 2000 ? value.slice(0, 2000) : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 120).map((item) => sanitizeTvSnapshotPayload(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (STRIPPED_KEYS.has(k.toLowerCase())) continue;
      if (typeof v === 'function' || v === undefined) continue;
      out[k] = sanitizeTvSnapshotPayload(v, depth + 1);
    }
    return out;
  }
  return null;
}

/** Persist a sanitized board snapshot to localStorage for cold-boot outage recovery. */
export function saveTvBoardSnapshot(venueId, screen, payload, { storage = null, savedAtMs = Date.now() } = {}) {
  const key = snapshotKey(venueId, screen);
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  if (!key || !store || !payload || typeof payload !== 'object') return false;
  try {
    const record = {
      v: 1,
      venueId: String(venueId),
      screen: String(screen),
      savedAt: Number.isFinite(savedAtMs) ? savedAtMs : Date.now(),
      data: sanitizeTvSnapshotPayload(payload),
    };
    const serialized = JSON.stringify(record);
    if (serialized.length > TV_OFFLINE_SNAPSHOT_MAX_BYTES) return false;
    store.setItem(key, serialized);
    return true;
  } catch {
    return false;
  }
}

/** Load a non-expired board snapshot from localStorage (returns { data, savedAt } or null). */
export function loadTvBoardSnapshot(
  venueId,
  screen,
  { storage = null, maxAgeMs = TV_OFFLINE_SNAPSHOT_MAX_AGE_MS, nowMs = Date.now() } = {}
) {
  const key = snapshotKey(venueId, screen);
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  if (!key || !store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== 1 || !parsed.data || typeof parsed.data !== 'object') return null;
    const savedAt = Number(parsed.savedAt);
    if (!Number.isFinite(savedAt) || savedAt <= 0) return null;
    if (nowMs - savedAt > maxAgeMs) {
      store.removeItem(key);
      return null;
    }
    return { data: parsed.data, savedAt };
  } catch {
    return null;
  }
}

/** Remove a saved board snapshot (e.g. on access revocation or room change). */
export function clearTvBoardSnapshot(venueId, screen, { storage = null } = {}) {
  const key = snapshotKey(venueId, screen);
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  if (!key || !store) return;
  try {
    store.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

/** Human-readable offline snapshot age label matching Commander's TvStaleNote wording. */
export function formatSnapshotAgeLabel(savedAtMs, nowMs = Date.now()) {
  if (!Number.isFinite(savedAtMs) || !Number.isFinite(nowMs)) return 'Offline Snapshot';
  const ageMs = Math.max(0, nowMs - savedAtMs);
  const mins = Math.max(1, Math.floor(ageMs / 60_000));
  if (mins < 60) return `Updated ${mins} Min Ago`;
  const hours = Math.floor(mins / 60);
  return `Updated ${hours} ${hours === 1 ? 'Hour' : 'Hours'} Ago`;
}

export default {
  TV_OFFLINE_SNAPSHOT_PREFIX,
  TV_OFFLINE_SNAPSHOT_MAX_AGE_MS,
  TV_OFFLINE_SNAPSHOT_MAX_BYTES,
  sanitizeTvSnapshotPayload,
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  clearTvBoardSnapshot,
  formatSnapshotAgeLabel,
};
