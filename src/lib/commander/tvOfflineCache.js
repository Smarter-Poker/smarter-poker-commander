/**
 * Reboot-Resilient Offline TV Board Cache
 *
 * Persists the last verified board snapshot per `(boardKey, venueId)` in
 * localStorage (bounded size, 24h max staleness) so a Fire TV Stick or Smart TV
 * rebooting during a temporary room Wi-Fi outage immediately renders its last
 * known Waitlist / Clock / Promotions / Tables / Announcements board with a
 * quiet reconnecting indicator instead of a blank black screen, then seamlessly
 * resyncs once connectivity returns.
 */

export const TV_OFFLINE_CACHE_PREFIX = 'commander_tv_offline_board_v1:';
export const TV_OFFLINE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_SNAPSHOT_CHARS = 160_000;

function cacheKey(boardKey, venueId) {
  const b = String(boardKey || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const v = String(venueId ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!b) return '';
  return `${TV_OFFLINE_CACHE_PREFIX}${b}:${v || 'default'}`;
}

function resolveStorage(storageOverride = null) {
  if (storageOverride) return storageOverride;
  if (typeof window === 'undefined') return null;
  try { return window.localStorage; } catch { return null; }
}

/** Persist a verified board payload snapshot (fail-safe; never throws). */
export function saveTvBoardSnapshot(boardKey, venueId, payload, { nowMs = Date.now(), storage = null } = {}) {
  const store = resolveStorage(storage);
  const key = cacheKey(boardKey, venueId);
  if (!store || !key || payload === undefined || payload === null) return false;
  try {
    const serialized = JSON.stringify({
      saved_at: Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now(),
      venue_id: venueId ?? null,
      payload,
    });
    if (serialized.length > MAX_SNAPSHOT_CHARS) return false;
    store.setItem(key, serialized);
    return true;
  } catch {
    return false;
  }
}

/**
 * Load a cached board snapshot if present and newer than `maxAgeMs`.
 * Returns `{ payload, saved_at, age_ms }` or `null`.
 */
export function loadTvBoardSnapshot(
  boardKey,
  venueId,
  { nowMs = Date.now(), maxAgeMs = TV_OFFLINE_CACHE_MAX_AGE_MS, storage = null } = {}
) {
  const store = resolveStorage(storage);
  const key = cacheKey(boardKey, venueId);
  if (!store || !key) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.payload === undefined) return null;
    const savedAt = Number(parsed.saved_at);
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    if (!Number.isFinite(savedAt) || savedAt <= 0 || now - savedAt > maxAgeMs) {
      return null;
    }
    return {
      payload: parsed.payload,
      saved_at: savedAt,
      age_ms: Math.max(0, now - savedAt),
    };
  } catch {
    return null;
  }
}

/** Clear all cached TV board snapshots without touching signed TV credentials. */
export function clearTvBoardSnapshots({ storage = null } = {}) {
  const store = resolveStorage(storage);
  if (!store) return 0;
  let removed = 0;
  try {
    const keys = [];
    for (let i = 0; i < (store.length || 0); i += 1) {
      const k = typeof store.key === 'function' ? store.key(i) : null;
      if (k && k.startsWith(TV_OFFLINE_CACHE_PREFIX)) keys.push(k);
    }
    for (const k of keys) {
      store.removeItem(k);
      removed += 1;
    }
  } catch { /* ignore */ }
  return removed;
}
