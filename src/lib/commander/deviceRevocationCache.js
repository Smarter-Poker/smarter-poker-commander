/**
 * Bounded 15s single-flight device revocation cache (Wave 4).
 *
 * Kept in its own zero-dependency, browser-safe module so `deskCustomizationWrite.js`
 * (transitively referenced by client-side display helpers) can call
 * `invalidateDeviceRevocationCache(venueId)` without pulling Node `crypto`
 * (`crypto-browserify`) into any client bundle or creating a circular import
 * with `deviceCredential.js`.
 *
 * Keyed by `(supabaseClientIdentity, venueId)` via `WeakMap` on `supabase.from` /
 * `supabase` so mock clients in unit tests never leak state across tests and
 * no strong reference to any Supabase client or `desk_customization` JSONB row
 * is ever retained in memory.
 */

export const DEVICE_REVOCATION_CACHE_TTL_MS = 15_000;
export const DEVICE_REVOCATION_CACHE_MAX_ENTRIES = 512;

const _revocationClientIds = new WeakMap();
let _nextRevocationClientId = 1;
const _deviceRevocationCache = new Map();
const _deviceRevocationInFlight = new Map();
const _venueInvalidationSeq = new Map();
let _revocationSeq = 0;
let _revocationClearSeq = 0;
const MAX_VENUE_SEQ_TRACKED = 2048;

function normalizeVenueKey(venueId) {
  if (venueId === undefined || venueId === null) return '';
  return String(venueId).trim();
}

function resolveSupabaseClientId(supabase) {
  const token =
    supabase && (typeof supabase.from === 'function' || (supabase.from && typeof supabase.from === 'object'))
      ? supabase.from
      : supabase;
  if (!token || (typeof token !== 'object' && typeof token !== 'function')) {
    return 0;
  }
  let id = _revocationClientIds.get(token);
  if (!id) {
    id = _nextRevocationClientId;
    _nextRevocationClientId += 1;
    _revocationClientIds.set(token, id);
  }
  return id;
}

export function cloneRevocationSnapshot(state) {
  return {
    version: state.version,
    revoked_table_versions: { ...(state.revoked_table_versions || {}) },
    revoked_device_ids: { ...(state.revoked_device_ids || {}) },
  };
}

function readRevocationCacheEntry(cacheKey, now) {
  const entry = _deviceRevocationCache.get(cacheKey);
  if (!entry) return null;
  if (now >= entry.expiresAt || now < entry.storedAt) {
    _deviceRevocationCache.delete(cacheKey);
    return null;
  }
  _deviceRevocationCache.delete(cacheKey);
  _deviceRevocationCache.set(cacheKey, entry);
  return cloneRevocationSnapshot(entry.snapshot);
}

function writeRevocationCacheEntry(cacheKey, normVenueId, snapshot, now) {
  if (_deviceRevocationCache.has(cacheKey)) {
    _deviceRevocationCache.delete(cacheKey);
  }
  if (_deviceRevocationCache.size >= DEVICE_REVOCATION_CACHE_MAX_ENTRIES) {
    for (const [k, existing] of _deviceRevocationCache) {
      if (now >= existing.expiresAt) _deviceRevocationCache.delete(k);
      if (_deviceRevocationCache.size < DEVICE_REVOCATION_CACHE_MAX_ENTRIES) break;
    }
  }
  while (_deviceRevocationCache.size >= DEVICE_REVOCATION_CACHE_MAX_ENTRIES) {
    const oldestKey = _deviceRevocationCache.keys().next().value;
    if (oldestKey === undefined) break;
    _deviceRevocationCache.delete(oldestKey);
  }
  _deviceRevocationCache.set(cacheKey, {
    venueId: normVenueId,
    snapshot: cloneRevocationSnapshot(snapshot),
    storedAt: now,
    expiresAt: now + DEVICE_REVOCATION_CACHE_TTL_MS,
  });
}

/**
 * Immediately evict cached device revocation state for `venueId` across all
 * Supabase client singletons (or clear all venues when `venueId` is omitted),
 * and detach any in-flight reads so pre-mutation snapshots can never repopulate
 * stale state.
 */
export function invalidateDeviceRevocationCache(venueId) {
  const normVenueId = normalizeVenueKey(venueId);
  if (!normVenueId) {
    _deviceRevocationCache.clear();
    for (const entry of _deviceRevocationInFlight.values()) {
      entry.invalidated = true;
    }
    _deviceRevocationInFlight.clear();
    _venueInvalidationSeq.clear();
    _revocationClearSeq += 1;
    _revocationSeq += 1;
    return;
  }

  _revocationSeq += 1;
  if (_venueInvalidationSeq.size >= MAX_VENUE_SEQ_TRACKED && !_venueInvalidationSeq.has(normVenueId)) {
    _venueInvalidationSeq.clear();
    _revocationClearSeq += 1;
  }
  _venueInvalidationSeq.set(normVenueId, _revocationSeq);

  for (const [key, entry] of _deviceRevocationCache) {
    if (entry.venueId === normVenueId) {
      _deviceRevocationCache.delete(key);
    }
  }
  for (const [key, entry] of _deviceRevocationInFlight) {
    if (entry.venueId === normVenueId) {
      entry.invalidated = true;
      _deviceRevocationInFlight.delete(key);
    }
  }
}

/** Test seam: unconditionally clear device revocation cache and in-flight state. */
export function clearDeviceRevocationCacheForTests() {
  invalidateDeviceRevocationCache();
}

/**
 * Coalesce concurrent per-(client, venueId) revocation reads and cache compact
 * `{ version, revoked_table_versions, revoked_device_ids }` snapshots for 15s.
 */
export async function readDeviceRevocationWithCache(supabase, venueId, now, liveReader) {
  const normVenueId = normalizeVenueKey(venueId);
  if (!normVenueId) return { error: new Error('venue required') };
  if (!supabase || typeof supabase.from !== 'function') {
    return liveReader(supabase, venueId, now);
  }

  const clientId = resolveSupabaseClientId(supabase);
  const cacheKey = `${clientId}:${normVenueId}`;
  const cached = readRevocationCacheEntry(cacheKey, now);
  if (cached) return cached;

  const existing = _deviceRevocationInFlight.get(cacheKey);
  if (existing && !existing.invalidated) {
    const shared = await existing.promise;
    return shared.error ? shared : cloneRevocationSnapshot(shared);
  }

  const startClearSeq = _revocationClearSeq;
  const startVenueSeq = _venueInvalidationSeq.get(normVenueId) || 0;
  const inFlightEntry = {
    venueId: normVenueId,
    invalidated: false,
    promise: null,
  };

  inFlightEntry.promise = (async () => {
    try {
      const live = await liveReader(supabase, venueId, now);
      if (live.error) return { error: live.error };
      const compact = cloneRevocationSnapshot(live);
      if (
        !inFlightEntry.invalidated &&
        _deviceRevocationInFlight.get(cacheKey) === inFlightEntry &&
        _revocationClearSeq === startClearSeq &&
        (_venueInvalidationSeq.get(normVenueId) || 0) === startVenueSeq
      ) {
        writeRevocationCacheEntry(cacheKey, normVenueId, compact, now);
      }
      return compact;
    } finally {
      if (_deviceRevocationInFlight.get(cacheKey) === inFlightEntry) {
        _deviceRevocationInFlight.delete(cacheKey);
      }
    }
  })();

  _deviceRevocationInFlight.set(cacheKey, inFlightEntry);
  const outcome = await inFlightEntry.promise;
  return outcome.error ? outcome : cloneRevocationSnapshot(outcome);
}
