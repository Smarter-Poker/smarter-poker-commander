/**
 * Look up a venue's IANA time zone from `poker_venues` (2026-11-28) and
 * its configured `business_day_rollover_hour` from `commander_venue_settings`
 * (2026-12-07).
 *
 * Pairs with the pure `businessDate.js`. Server routes pass their existing
 * server client; pages may pass the browser client (poker_venues is
 * public-read). A failed read never throws: timezone falls back to state ->
 * America/Chicago, and rolloverHour falls back to 0 (midnight).
 */
import { DEFAULT_TIME_ZONE, normalizeRolloverHour, venueTimeZone } from './businessDate';

const TTL_MS = 10 * 60 * 1000;
const ROLLOVER_TTL_MS = 2 * 60 * 1000;
const cache = new Map();
const rolloverCache = new Map();

export async function fetchVenueTimeZone(client, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return DEFAULT_TIME_ZONE;
  const key = String(venueId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.tz;
  let tz = DEFAULT_TIME_ZONE;
  try {
    const { data, error } = await client
      .from('poker_venues')
      .select('timezone, state')
      .eq('id', venueId)
      .maybeSingle();
    if (error) throw error;
    tz = venueTimeZone(data);
    cache.set(key, { tz, at: Date.now() });
  } catch (err) {
    console.warn('[venueTimeZone] lookup failed, using fallback:', err?.message || err);
  }
  return tz;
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
  const hit = rolloverCache.get(key);
  if (hit && Date.now() - hit.at < ROLLOVER_TTL_MS) return hit.hour;
  let hour = 0;
  try {
    const { data, error } = await client
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) throw error;
    const raw = data?.desk_customization?.tc_config?.business_day_rollover_hour;
    if (raw !== undefined && raw !== null && raw !== '') {
      const h = normalizeRolloverHour(raw);
      hour = h <= 12 ? h : 0;
    }
    rolloverCache.set(key, { hour, at: Date.now() });
  } catch (err) {
    console.warn('[venueTimeZone] rollover lookup failed, using 0:', err?.message || err);
  }
  return hour;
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
  if (venueId !== undefined && venueId !== null) {
    rolloverCache.delete(String(venueId));
  } else {
    rolloverCache.clear();
  }
}

/** Test hook: forget memoised zones and rollover hours. */
export function clearVenueTimeZoneCache() {
  cache.clear();
  rolloverCache.clear();
}
