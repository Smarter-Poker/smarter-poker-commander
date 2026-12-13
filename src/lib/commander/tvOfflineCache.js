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
export const TV_MEDIA_CACHE_NAME = 'commander-tv-media-v1';
export const TV_OFFLINE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_SNAPSHOT_CHARS = 160_000;
const MAX_CACHED_MEDIA_ASSETS = 25;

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

/**
 * Pre-cache remote https:// slide images and venue branding assets into
 * bounded CacheStorage (`commander-tv-media-v1`) so sponsor flyers and club
 * logos keep rendering cleanly during brief venue Wi-Fi outages.
 * Never throws; skips data: URLs and low-bandwidth mode.
 */
export async function precacheTvMediaAssets(
  urls = [],
  { cachesApi = typeof caches !== 'undefined' ? caches : null, fetchImpl = typeof fetch === 'function' ? fetch : null } = {}
) {
  if (!cachesApi || typeof cachesApi.open !== 'function' || !fetchImpl) return 0;
  if (typeof window !== 'undefined' && window.__commanderLowBandwidth === true) return 0;
  const cleanUrls = [];
  for (const raw of Array.isArray(urls) ? urls : []) {
    if (typeof raw !== 'string') continue;
    const u = raw.trim();
    if (!u || !/^https:\/\//i.test(u) || u.length > 2000) continue;
    if (!cleanUrls.includes(u)) cleanUrls.push(u);
    if (cleanUrls.length >= MAX_CACHED_MEDIA_ASSETS) break;
  }
  if (cleanUrls.length === 0) return 0;

  let cachedCount = 0;
  try {
    const cache = await cachesApi.open(TV_MEDIA_CACHE_NAME);
    const existingKeys = typeof cache.keys === 'function' ? await cache.keys() : [];
    const existingSet = new Set(existingKeys.map((req) => req?.url || String(req)));

    for (const url of cleanUrls) {
      if (existingSet.has(url)) {
        cachedCount += 1;
        continue;
      }
      try {
        const res = await fetchImpl(url, { mode: 'no-cors', cache: 'force-cache' });
        if (res && (res.ok || res.type === 'opaque')) {
          await cache.put(url, res.clone ? res.clone() : res);
          existingSet.add(url);
          cachedCount += 1;
        }
      } catch { /* individual asset failure is non-fatal */ }
    }

    // Evict oldest entries beyond MAX_CACHED_MEDIA_ASSETS so low-RAM Fire Sticks stay bounded.
    if (typeof cache.keys === 'function' && typeof cache.delete === 'function') {
      const updatedKeys = await cache.keys();
      if (updatedKeys.length > MAX_CACHED_MEDIA_ASSETS) {
        const toDrop = updatedKeys.slice(0, updatedKeys.length - MAX_CACHED_MEDIA_ASSETS);
        for (const req of toDrop) {
          try { await cache.delete(req); } catch { /* ignore */ }
        }
      }
    }
  } catch { /* ignore storage quota or private-mode restrictions */ }
  return cachedCount;
}

/** Clear the bounded TV media asset cache (called during Hard Repair). */
export async function clearTvMediaCache({ cachesApi = typeof caches !== 'undefined' ? caches : null } = {}) {
  if (!cachesApi || typeof cachesApi.delete !== 'function') return false;
  try {
    return Boolean(await cachesApi.delete(TV_MEDIA_CACHE_NAME));
  } catch {
    return false;
  }
}
