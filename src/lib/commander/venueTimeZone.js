/**
 * Look up a venue's IANA time zone from `poker_venues` (2026-11-28) and
 * its configured `business_day_rollover_hour` from `commander_venue_settings`
 * (2026-12-07).
 *
 * Pairs with the pure `businessDate.js`. Server routes pass their existing
 * server client; pages may pass the browser client (poker_venues is
 * public-read). A failed read never throws: timezone falls back to state ->
 * America/Chicago, and rolloverHour falls back to 0 (midnight).
 *
 * Wave 5 CPU & coherency hardening (2026-12-22):
 *  - Bounded LRU capacity (`MAX_VENUE_CACHE_ENTRIES = 512`) prevents unbounded
 *    Map growth across long-lived workers.
 *  - Per-venue single-flight `inFlight` coalescing collapses thundering-herd
 *    TV/tablet misses into a single DB query per venue, guarded by a generation
 *    counter so `clearVenueRolloverCache` / `clearVenueTimeZoneCache` never
 *    allow an older in-flight read to repopulate stale settings.
 *  - Narrow JSON-path projection (`rollover_hour:desk_customization->tc_config->>business_day_rollover_hour`)
 *    avoids transferring the full multi-KB `desk_customization` JSONB TOAST blob
 *    while preserving fallback support for unit-test doubles returning `desk_customization`.
 */
import { DEFAULT_TIME_ZONE, normalizeRolloverHour, venueTimeZone } from './businessDate';

const TTL_MS = 10 * 60 * 1000;
const ROLLOVER_TTL_MS = 2 * 60 * 1000;
export const MAX_VENUE_CACHE_ENTRIES = 512;

const cache = new Map();
const tzInFlight = new Map();
const tzEpochByVenue = new Map();
let tzGeneration = 0;

const rolloverCache = new Map();
const rolloverInFlight = new Map();
const rolloverEpochByVenue = new Map();
let rolloverGlobalGeneration = 0;

function readBoundedLru(map, key, ttlMs, now = Date.now()) {
  const hit = map.get(key);
  if (!hit) return null;
  if (now - hit.at >= ttlMs) {
    map.delete(key);
    return null;
  }
  map.delete(key);
  map.set(key, hit);
  return hit;
}

function writeBoundedLru(map, key, entry, ttlMs, now = Date.now()) {
  if (map.has(key)) map.delete(key);
  if (map.size >= MAX_VENUE_CACHE_ENTRIES) {
    for (const [k, existing] of map) {
      if (now - existing.at >= ttlMs) map.delete(k);
      if (map.size < MAX_VENUE_CACHE_ENTRIES) break;
    }
  }
  while (map.size >= MAX_VENUE_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
  map.set(key, entry);
}

export async function fetchVenueTimeZone(client, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return DEFAULT_TIME_ZONE;
  const key = String(venueId);
  const hit = readBoundedLru(cache, key, TTL_MS);
  if (hit) return hit.tz;

  const currentVenueEpoch = tzEpochByVenue.get(key) || 0;
  const existing = tzInFlight.get(key);
  if (
    existing &&
    !existing.invalidated &&
    existing.globalGen === tzGeneration &&
    existing.venueEpoch === currentVenueEpoch
  ) {
    return existing.promise;
  }

  const startGlobalGen = tzGeneration;
  const startVenueEpoch = currentVenueEpoch;
  const flight = {
    globalGen: startGlobalGen,
    venueEpoch: startVenueEpoch,
    invalidated: false,
    promise: null,
  };
  tzInFlight.set(key, flight);
  flight.promise = (async () => {
    let tz = DEFAULT_TIME_ZONE;
    try {
      const { data, error } = await client
        .from('poker_venues')
        .select('timezone, state')
        .eq('id', venueId)
        .maybeSingle();
      if (error) throw error;
      tz = venueTimeZone(data);
      if (
        !flight.invalidated &&
        tzGeneration === startGlobalGen &&
        (tzEpochByVenue.get(key) || 0) === startVenueEpoch
      ) {
        writeBoundedLru(cache, key, { tz, at: Date.now() }, TTL_MS);
      }
    } catch (err) {
      console.warn('[venueTimeZone] lookup failed, using fallback:', err?.message || err);
    } finally {
      if (tzInFlight.get(key) === flight) {
        tzInFlight.delete(key);
      }
    }
    return tz;
  })();

  return flight.promise;
}

/**
 * Look up the venue's `business_day_rollover_hour` (0..12) from
 * `commander_venue_settings.desk_customization.tc_config.business_day_rollover_hour`.
 * Defaults to 0 (midnight) when unset or unreadable so rooms that have never
 * configured a rollover hour keep standard midnight boundaries.
 */
export async function fetchVenueRolloverHour(client, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return 0;
  const key = String(venueId);
  const hit = readBoundedLru(rolloverCache, key, ROLLOVER_TTL_MS);
  if (hit) return hit.hour;

  const currentVenueEpoch = rolloverEpochByVenue.get(key) || 0;
  const existing = rolloverInFlight.get(key);
  if (
    existing &&
    existing.globalGen === rolloverGlobalGeneration &&
    existing.venueEpoch === currentVenueEpoch
  ) {
    return existing.promise;
  }

  const startGlobalGen = rolloverGlobalGeneration;
  const startVenueEpoch = currentVenueEpoch;
  const flight = {
    globalGen: startGlobalGen,
    venueEpoch: startVenueEpoch,
    promise: null,
  };
  rolloverInFlight.set(key, flight);
  flight.promise = (async () => {
    let hour = 0;
    try {
      const { data, error } = await client
        .from('commander_venue_settings')
        .select('rollover_hour:desk_customization->tc_config->>business_day_rollover_hour')
        .eq('venue_id', venueId)
        .maybeSingle();
      if (error) throw error;
      const raw =
        data?.rollover_hour !== undefined
          ? data.rollover_hour
          : data?.desk_customization?.tc_config?.business_day_rollover_hour;
      if (raw !== undefined && raw !== null && raw !== '') {
        const h = normalizeRolloverHour(raw);
        hour = h <= 12 ? h : 0;
      }
      if (
        rolloverGlobalGeneration === startGlobalGen &&
        (rolloverEpochByVenue.get(key) || 0) === startVenueEpoch
      ) {
        writeBoundedLru(rolloverCache, key, { hour, at: Date.now() }, ROLLOVER_TTL_MS);
      }
    } catch (err) {
      console.warn('[venueTimeZone] rollover lookup failed, using 0:', err?.message || err);
    } finally {
      if (rolloverInFlight.get(key) === flight) {
        rolloverInFlight.delete(key);
      }
    }
    return hour;
  })();

  return flight.promise;
}

/** Convenience: fetch both `timeZone` and `rolloverHour` in parallel. */
export async function fetchVenueBusinessContext(client, venueId) {
  const [timeZone, rolloverHour] = await Promise.all([
    fetchVenueTimeZone(client, venueId),
    fetchVenueRolloverHour(client, venueId),
  ]);
  return { timeZone, rolloverHour };
}

/** Clear memoised rollover hour for a venue (call after settings save). */
export function clearVenueRolloverCache(venueId) {
  if (venueId !== undefined && venueId !== null && venueId !== '') {
    const key = String(venueId);
    rolloverCache.delete(key);
    rolloverInFlight.delete(key);
    if (rolloverEpochByVenue.size >= MAX_VENUE_CACHE_ENTRIES && !rolloverEpochByVenue.has(key)) {
      const oldest = rolloverEpochByVenue.keys().next().value;
      if (oldest !== undefined) rolloverEpochByVenue.delete(oldest);
    }
    rolloverEpochByVenue.set(key, (rolloverEpochByVenue.get(key) || 0) + 1);
  } else {
    rolloverGlobalGeneration += 1;
    rolloverCache.clear();
    rolloverInFlight.clear();
    rolloverEpochByVenue.clear();
  }
}

/** Forget memoised time zone for a venue (or clear all memoised zones and rollover hours when omitted). */
export function clearVenueTimeZoneCache(venueId) {
  if (venueId !== undefined && venueId !== null && venueId !== '') {
    const key = String(venueId);
    cache.delete(key);
    const activeFlight = tzInFlight.get(key);
    if (activeFlight) {
      activeFlight.invalidated = true;
      tzInFlight.delete(key);
    }
    if (tzEpochByVenue.size >= MAX_VENUE_CACHE_ENTRIES && !tzEpochByVenue.has(key)) {
      const oldest = tzEpochByVenue.keys().next().value;
      if (oldest !== undefined) tzEpochByVenue.delete(oldest);
      tzGeneration += 1;
    }
    tzEpochByVenue.set(key, (tzEpochByVenue.get(key) || 0) + 1);
    return;
  }
  tzGeneration += 1;
  rolloverGlobalGeneration += 1;
  cache.clear();
  for (const flight of tzInFlight.values()) {
    flight.invalidated = true;
  }
  tzInFlight.clear();
  tzEpochByVenue.clear();
  rolloverCache.clear();
  rolloverInFlight.clear();
  rolloverEpochByVenue.clear();
}
