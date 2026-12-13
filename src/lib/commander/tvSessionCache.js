/**
 * Seamless Playlist Transition Session Cache & Next-Slide Prefetcher
 *
 * In-memory module singleton that persists across Next.js client-side
 * `router.replace()` transitions during TV playlist rotation so venue branding,
 * room metadata, device config, and prefetched board JSON render on frame 1
 * with zero loading spinner and 0ms data delay on cycle 1.
 */
import { commanderFetch } from './commanderFetch';

const DEFAULT_TTL_MS = 10 * 60 * 1000;
export const TV_PREFETCH_TTL_MS = 25 * 1000;
const TV_PREFETCH_COOLDOWN_MS = 8 * 1000;
const TV_PREFETCH_TIMEOUT_MS = 4500;
const MAX_PREFETCH_ENTRIES = 12;

const deviceConfigCache = new Map();
const venueMetaCache = new Map();
const prefetchedScreenCache = new Map();
const inFlightPrefetches = new Map();

function isFresh(entry, ttlMs, nowMs) {
  return Boolean(entry && Number.isFinite(entry.savedAt) && nowMs - entry.savedAt <= ttlMs);
}

function normalizeScreenSlug(screen) {
  return String(screen || '').trim().toLowerCase();
}

function prefetchCacheKey(screen, venueId, tournamentId = null) {
  const s = normalizeScreenSlug(screen);
  const v = String(venueId ?? '').trim();
  const t = tournamentId !== null && tournamentId !== undefined ? String(tournamentId).trim() : '';
  if (!s || (!v && !t)) return '';
  return `${s}:${v}:${t}`;
}

/**
 * Resolve the bounded list of primary read-only JSON endpoints to warm 5s
 * before rotating onto `nextScreen`. Pure; no I/O.
 */
export function buildTvScreenPrefetchUrls(nextScreen, venueId, tournamentId = null) {
  const slug = normalizeScreenSlug(nextScreen);
  const vid = String(venueId ?? '').trim();
  const tid = tournamentId !== null && tournamentId !== undefined ? String(tournamentId).trim() : '';
  const encVid = vid ? encodeURIComponent(vid) : '';
  const encTid = tid ? encodeURIComponent(tid) : '';

  switch (slug) {
    case 'waitlist':
      return encVid
        ? [
            `/api/commander/tables?venue_id=${encVid}`,
            `/api/commander/waitlist?venue_id=${encVid}&include_call_tables=1&include_all_active=1`,
            `/api/commander/high-hands?venue_id=${encVid}&limit=5`,
          ]
        : [];
    case 'promotions':
    case 'high_hand':
      return encVid
        ? [
            `/api/commander/promotions?venue_id=${encVid}&status=active`,
            `/api/commander/high-hands?venue_id=${encVid}&limit=5`,
            `/api/commander/promotions?venue_id=${encVid}&resource=jackpots`,
          ]
        : [];
    case 'tables':
      return encVid
        ? [
            `/api/commander/tables?venue_id=${encVid}`,
            `/api/commander/waitlist?venue_id=${encVid}`,
          ]
        : [];
    case 'announcements':
      return encVid ? [`/api/commander/announcements?venue_id=${encVid}`] : [];
    case 'dealers':
      return encVid
        ? [
            `/api/commander/dealers?venue_id=${encVid}`,
            `/api/commander/dealers/rotations?venue_id=${encVid}`,
            `/api/commander/tables?venue_id=${encVid}`,
          ]
        : [];
    case 'leaderboard':
      return encVid
        ? [
            `/api/commander/leaderboards?venue_id=${encVid}&status=active`,
            `/api/commander/members/hours?venue_id=${encVid}&period=week&limit=15`,
          ]
        : [];
    case 'combined':
      return encVid
        ? [
            `/api/commander/waitlist?venue_id=${encVid}`,
            `/api/commander/tables?venue_id=${encVid}`,
            `/api/commander/high-hands?venue_id=${encVid}&limit=5`,
          ]
        : [];
    case 'live_clock':
      return encVid ? [`/api/commander/displays/live-clock?venue_id=${encVid}`] : [];
    case 'clock':
      if (encTid) return [`/api/commander/tournaments/${encTid}/clock`];
      return encVid
        ? [
            `/api/commander/tournaments?venue_id=${encVid}`,
            `/api/commander/waitlist?venue_id=${encVid}`,
          ]
        : [];
    case 'stream_overlay':
      return encTid ? [`/api/commander/tournaments/${encTid}/clock`] : [];
    default:
      return [];
  }
}

/**
 * Prefetch the next playlist screen's primary read-only JSON endpoints 5s
 * before router.replace(). Bounded, abort-safe, deduplicated against concurrent
 * or recent prefetches so rotation never triggers a polling storm.
 */
export async function prefetchNextTvScreenData(
  nextScreen,
  venueId,
  tournamentId = null,
  {
    fetcher = commanderFetch,
    signal = null,
    ttlMs = TV_PREFETCH_TTL_MS,
    nowMs = Date.now(),
  } = {}
) {
  const slug = normalizeScreenSlug(nextScreen);
  const vid = String(venueId ?? '').trim();
  const tid = tournamentId !== null && tournamentId !== undefined ? String(tournamentId).trim() : '';
  const key = prefetchCacheKey(slug, vid, tid);
  if (!key) return null;

  const urls = buildTvScreenPrefetchUrls(slug, vid, tid);
  if (urls.length === 0) return null;

  // Reuse recent fresh cache entry to prevent duplicate storms.
  const existing = prefetchedScreenCache.get(key);
  if (existing && isFresh(existing, Math.min(ttlMs, TV_PREFETCH_COOLDOWN_MS), nowMs)) {
    return existing.value;
  }

  // Deduplicate concurrent in-flight prefetches for the exact same screen.
  if (inFlightPrefetches.has(key)) {
    return inFlightPrefetches.get(key);
  }

  const run = (async () => {
    const controller = new AbortController();
    let onAbort = null;
    if (signal) {
      if (signal.aborted) {
        controller.abort();
        return null;
      }
      onAbort = () => controller.abort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const timeoutId = setTimeout(() => controller.abort(), TV_PREFETCH_TIMEOUT_MS);

    try {
      const endpoints = {};
      const results = await Promise.all(
        urls.map(async (url) => {
          try {
            const res = await fetcher(url, { signal: controller.signal });
            if (!res || !res.ok) return [url, null];
            const json = await res.json().catch(() => null);
            return [url, json];
          } catch {
            return [url, null];
          }
        })
      );
      if (controller.signal.aborted) return null;

      let loadedCount = 0;
      for (const [url, json] of results) {
        if (json !== null && json !== undefined) {
          endpoints[url] = json;
          loadedCount += 1;
        }
      }
      if (loadedCount === 0) return null;

      const payload = {
        screen: slug,
        venueId: vid,
        tournamentId: tid || null,
        endpoints,
        fetchedAt: Date.now(),
      };
      if (prefetchedScreenCache.size >= MAX_PREFETCH_ENTRIES && !prefetchedScreenCache.has(key)) {
        const oldestKey = prefetchedScreenCache.keys().next().value;
        if (oldestKey !== undefined) prefetchedScreenCache.delete(oldestKey);
      }
      prefetchedScreenCache.set(key, { value: payload, savedAt: nowMs });
      return payload;
    } catch {
      return null;
    } finally {
      clearTimeout(timeoutId);
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
      inFlightPrefetches.delete(key);
    }
  })();

  inFlightPrefetches.set(key, run);
  return run;
}

/**
 * Read freshly prefetched JSON for a TV screen arriving from playlist rotation.
 */
export function getPrefetchedScreenData(
  screen,
  venueId,
  { tournamentId = null, ttlMs = TV_PREFETCH_TTL_MS, nowMs = Date.now(), consume = false } = {}
) {
  const slug = normalizeScreenSlug(screen);
  const vid = String(venueId ?? '').trim();
  const tid = tournamentId !== null && tournamentId !== undefined ? String(tournamentId).trim() : '';
  const primaryKey = prefetchCacheKey(slug, vid, tid);
  const fallbackKey = tid ? prefetchCacheKey(slug, vid, '') : '';
  const keyToCheck = primaryKey && prefetchedScreenCache.has(primaryKey)
    ? primaryKey
    : (fallbackKey && prefetchedScreenCache.has(fallbackKey) ? fallbackKey : '');
  if (!keyToCheck) return null;

  const entry = prefetchedScreenCache.get(keyToCheck);
  if (!isFresh(entry, ttlMs, nowMs)) {
    prefetchedScreenCache.delete(keyToCheck);
    return null;
  }
  if (consume) {
    prefetchedScreenCache.delete(keyToCheck);
  }
  return entry.value;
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

/** Clear cached venue/device/prefetched state (used in tests or on room switch/access loss). */
export function clearTvSessionCache(venueId = null) {
  if (venueId !== null && venueId !== undefined) {
    const vid = String(venueId).trim();
    venueMetaCache.delete(vid);
    for (const key of Array.from(prefetchedScreenCache.keys())) {
      const parts = key.split(':');
      if (parts[1] === vid) prefetchedScreenCache.delete(key);
    }
    return;
  }
  deviceConfigCache.clear();
  venueMetaCache.clear();
  prefetchedScreenCache.clear();
  inFlightPrefetches.clear();
}

export default {
  TV_PREFETCH_TTL_MS,
  buildTvScreenPrefetchUrls,
  prefetchNextTvScreenData,
  getPrefetchedScreenData,
  setCachedDeviceConfig,
  getCachedDeviceConfig,
  setCachedVenueMeta,
  getCachedVenueMeta,
  clearTvSessionCache,
};
