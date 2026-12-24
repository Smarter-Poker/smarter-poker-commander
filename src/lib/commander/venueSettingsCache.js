/**
 * Bounded 30s single-flight venue settings cache (Wave 6, CMD-1).
 *
 * Kept in its own zero-dependency, browser-safe module (0 imports) so
 * `deskCustomizationWrite.js` (transitively imported by client pages such as
 * `pages/commander/settings.js` and `pages/commander/displays/index.js`) can
 * call `clearVenueSettingsCache(venueId)` without pulling any Node-only or
 * server Supabase modules into client bundles.
 *
 * Security & coherency guarantees:
 *  - Bounded capacity (`VENUE_SETTINGS_CACHE_MAX_ENTRIES = 512`, `30_000 ms` TTL)
 *    with expired-first + LRU eviction (never thundering-herd `.clear()`).
 *  - Per-(client, venue) single-flight coalescing via `WeakMap` client identity
 *    so concurrent misses share one query while distinct unit-test mock clients
 *    never leak state across tests.
 *  - Global + per-venue generation fencing (`_venueSettingsGlobalEpoch` and
 *    `_venueSettingsEpochByVenue`) so an older in-flight read started before
 *    `clearVenueSettingsCache(venueId)` can never write stale settings on settle.
 *  - Defensive deep cloning on BOTH write and read (`structuredClone` with
 *    recursive plain fallback) so caller mutations to `game_rate_overrides` or
 *    `floor_call_types` never poison cached or sibling in-flight state.
 */

export const VENUE_SETTINGS_CACHE_TTL_MS = 30_000;
export const VENUE_SETTINGS_CACHE_MAX_ENTRIES = 512;

const MAX_VENUE_EPOCH_TRACKED = 2048;

const _settingsClientIds = new WeakMap();
let _nextSettingsClientId = 1;

const _venueSettingsCache = new Map();
const _venueSettingsInFlight = new Map();
const _venueSettingsEpochByVenue = new Map();
let _venueSettingsGlobalEpoch = 0;

function normalizeVenueKey(venueId) {
  if (venueId === undefined || venueId === null) return '';
  return String(venueId).trim();
}

function resolveSupabaseClientId(supabase) {
  const token =
    supabase &&
    (typeof supabase.from === 'function' || (supabase.from && typeof supabase.from === 'object'))
      ? supabase.from
      : supabase;
  if (!token || (typeof token !== 'object' && typeof token !== 'function')) {
    return 0;
  }
  let id = _settingsClientIds.get(token);
  if (!id) {
    id = _nextSettingsClientId;
    _nextSettingsClientId += 1;
    _settingsClientIds.set(token, id);
  }
  return id;
}

export function cloneVenueSettingsValue(val) {
  if (!val || typeof val !== 'object') return val;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(val);
    } catch {
      // Fall through to recursive plain clone
    }
  }
  if (Array.isArray(val)) return val.map(cloneVenueSettingsValue);
  const copy = {};
  for (const [k, v] of Object.entries(val)) {
    copy[k] = cloneVenueSettingsValue(v);
  }
  return copy;
}

function readCachedSettingsEntry(cacheKey, now) {
  const entry = _venueSettingsCache.get(cacheKey);
  if (!entry) return null;
  if (now >= entry.expiresAt || now < entry.storedAt) {
    _venueSettingsCache.delete(cacheKey);
    return null;
  }
  _venueSettingsCache.delete(cacheKey);
  _venueSettingsCache.set(cacheKey, entry);
  return cloneVenueSettingsValue(entry.value);
}

function writeCachedSettingsEntry(cacheKey, normVenueId, value, now) {
  if (_venueSettingsCache.has(cacheKey)) {
    _venueSettingsCache.delete(cacheKey);
  }
  if (_venueSettingsCache.size >= VENUE_SETTINGS_CACHE_MAX_ENTRIES) {
    for (const [k, existing] of _venueSettingsCache) {
      if (now >= existing.expiresAt) _venueSettingsCache.delete(k);
      if (_venueSettingsCache.size < VENUE_SETTINGS_CACHE_MAX_ENTRIES) break;
    }
  }
  while (_venueSettingsCache.size >= VENUE_SETTINGS_CACHE_MAX_ENTRIES) {
    const oldestKey = _venueSettingsCache.keys().next().value;
    if (oldestKey === undefined) break;
    _venueSettingsCache.delete(oldestKey);
  }
  _venueSettingsCache.set(cacheKey, {
    venueId: normVenueId,
    value: cloneVenueSettingsValue(value),
    storedAt: now,
    expiresAt: now + VENUE_SETTINGS_CACHE_TTL_MS,
  });
}

/**
 * Forget cached settings for `venueId` across all client buckets (or clear all
 * venues when `venueId` is omitted), and fence any active in-flight reads so
 * pre-mutation snapshots can never repopulate stale settings.
 */
export function clearVenueSettingsCache(venueId) {
  const normVenueId = normalizeVenueKey(venueId);
  if (!normVenueId) {
    _venueSettingsGlobalEpoch += 1;
    _venueSettingsCache.clear();
    for (const entry of _venueSettingsInFlight.values()) {
      entry.invalidated = true;
    }
    _venueSettingsInFlight.clear();
    _venueSettingsEpochByVenue.clear();
    return;
  }

  if (
    _venueSettingsEpochByVenue.size >= MAX_VENUE_EPOCH_TRACKED &&
    !_venueSettingsEpochByVenue.has(normVenueId)
  ) {
    const oldestVenue = _venueSettingsEpochByVenue.keys().next().value;
    if (oldestVenue !== undefined) _venueSettingsEpochByVenue.delete(oldestVenue);
    _venueSettingsGlobalEpoch += 1;
  }
  _venueSettingsEpochByVenue.set(
    normVenueId,
    (_venueSettingsEpochByVenue.get(normVenueId) || 0) + 1
  );

  for (const [key, entry] of _venueSettingsCache) {
    if (entry.venueId === normVenueId) {
      _venueSettingsCache.delete(key);
    }
  }
  for (const [key, entry] of _venueSettingsInFlight) {
    if (entry.venueId === normVenueId) {
      entry.invalidated = true;
      _venueSettingsInFlight.delete(key);
    }
  }
}

/**
 * Coalesce concurrent per-(client, venueId) settings reads, deep-clone outputs,
 * and fence writes against mid-flight `clearVenueSettingsCache` invalidations.
 */
export async function readVenueSettingsWithCache(supabase, venueId, now, liveLoader) {
  const normVenueId = normalizeVenueKey(venueId);
  if (!normVenueId || !supabase || typeof supabase.from !== 'function') {
    const direct = await liveLoader();
    return cloneVenueSettingsValue(direct?.value);
  }

  const clientId = resolveSupabaseClientId(supabase);
  const cacheKey = `${clientId}:${normVenueId}`;
  const cached = readCachedSettingsEntry(cacheKey, now);
  if (cached) return cached;

  const currentVenueEpoch = _venueSettingsEpochByVenue.get(normVenueId) || 0;
  const existing = _venueSettingsInFlight.get(cacheKey);
  if (
    existing &&
    !existing.invalidated &&
    existing.globalEpoch === _venueSettingsGlobalEpoch &&
    existing.venueEpoch === currentVenueEpoch
  ) {
    const shared = await existing.promise;
    return cloneVenueSettingsValue(shared);
  }

  const startGlobalEpoch = _venueSettingsGlobalEpoch;
  const startVenueEpoch = currentVenueEpoch;
  const inFlightEntry = {
    venueId: normVenueId,
    globalEpoch: startGlobalEpoch,
    venueEpoch: startVenueEpoch,
    invalidated: false,
    promise: null,
  };

  inFlightEntry.promise = (async () => {
    try {
      const outcome = await liveLoader();
      const snapshot = cloneVenueSettingsValue(outcome?.value);
      if (
        outcome?.cacheable === true &&
        !inFlightEntry.invalidated &&
        _venueSettingsInFlight.get(cacheKey) === inFlightEntry &&
        _venueSettingsGlobalEpoch === startGlobalEpoch &&
        (_venueSettingsEpochByVenue.get(normVenueId) || 0) === startVenueEpoch
      ) {
        writeCachedSettingsEntry(cacheKey, normVenueId, snapshot, Date.now());
      }
      return snapshot;
    } finally {
      if (_venueSettingsInFlight.get(cacheKey) === inFlightEntry) {
        _venueSettingsInFlight.delete(cacheKey);
      }
    }
  })();

  _venueSettingsInFlight.set(cacheKey, inFlightEntry);
  const settled = await inFlightEntry.promise;
  return cloneVenueSettingsValue(settled);
}
