/**
 * Seamless Playlist Transition Session Cache
 *
 * In-memory module singleton that persists across Next.js client-side
 * `router.replace()` transitions during TV playlist rotation so venue branding,
 * room metadata, and device config render on frame 1 with zero loading spinner.
 */

const DEFAULT_TTL_MS = 10 * 60 * 1000;

const deviceConfigCache = new Map();
const venueMetaCache = new Map();

function isFresh(entry, ttlMs, nowMs) {
  return Boolean(entry && Number.isFinite(entry.savedAt) && nowMs - entry.savedAt <= ttlMs);
}

/** Cache the latest deviceConfig for a paired TV across playlist route transitions. */
export function setCachedDeviceConfig(deviceId, config, nowMs = Date.now()) {
  const key = String(deviceId || '').trim();
  if (!key || !config || typeof config !== 'object') return;
  deviceConfigCache.set(key, { value: config, savedAt: nowMs });
}

/** Read a fresh cached deviceConfig for synchronous first-frame hydration. */
export function getCachedDeviceConfig(deviceId, { ttlMs = DEFAULT_TTL_MS, nowMs = Date.now() } = {}) {
  const key = String(deviceId || '').trim();
  if (!key) return null;
  const entry = deviceConfigCache.get(key);
  if (!isFresh(entry, ttlMs, nowMs)) {
    if (entry) deviceConfigCache.delete(key);
    return null;
  }
  return entry.value;
}

/** Cache lightweight venue branding/metadata (name, logo, roomOpen) across playlist hops. */
export function setCachedVenueMeta(venueId, patch, nowMs = Date.now()) {
  const key = String(venueId ?? '').trim();
  if (!key || !patch || typeof patch !== 'object') return;
  const existing = venueMetaCache.get(key);
  const base = existing && isFresh(existing, DEFAULT_TTL_MS, nowMs) ? existing.value : {};
  venueMetaCache.set(key, { value: { ...base, ...patch }, savedAt: nowMs });
}

/** Read cached venue branding/metadata for synchronous first-frame hydration. */
export function getCachedVenueMeta(venueId, { ttlMs = DEFAULT_TTL_MS, nowMs = Date.now() } = {}) {
  const key = String(venueId ?? '').trim();
  if (!key) return null;
  const entry = venueMetaCache.get(key);
  if (!isFresh(entry, ttlMs, nowMs)) {
    if (entry) venueMetaCache.delete(key);
    return null;
  }
  return entry.value;
}

/** Clear cached venue/device state (used in tests or on room switch/access loss). */
export function clearTvSessionCache(venueId = null) {
  if (venueId !== null && venueId !== undefined) {
    venueMetaCache.delete(String(venueId).trim());
    return;
  }
  deviceConfigCache.clear();
  venueMetaCache.clear();
}

export default {
  setCachedDeviceConfig,
  getCachedDeviceConfig,
  setCachedVenueMeta,
  getCachedVenueMeta,
  clearTvSessionCache,
};
