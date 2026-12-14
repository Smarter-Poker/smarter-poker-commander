/**
 * Kiosk reward ladder cache (Phase 4, 2026-12-14).
 *
 * The public reward ladder (GET /api/commander/memberships/public-rewards) is
 * kept on the paired kiosk device so a brief Wi-Fi drop shows the last ladder
 * with its "Last Updated" time instead of a blank view. It holds the public
 * ladder only (no member data), per venue, under a versioned key. Every
 * storage call is wrapped: a private-mode or full storage never breaks the
 * kiosk.
 */
export const LADDER_CACHE_VERSION = 1;
export const LADDER_CACHE_PREFIX = 'commander_kiosk_ladder_v1:';
/** A cached ladder older than this is not shown (a week-old ladder misleads). */
export const LADDER_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function storage() {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function keyFor(venueId) {
  const id = String(venueId ?? '');
  return /^[1-9]\d{0,15}$/.test(id) ? `${LADDER_CACHE_PREFIX}${id}` : null;
}

/** Save the venue's public ladder payload ({ venue, enabled, ladder }). Returns true when stored. */
export function saveCachedLadder(venueId, payload, now = Date.now()) {
  const key = keyFor(venueId);
  const ls = storage();
  if (!key || !ls || !payload || typeof payload !== 'object') return false;
  try {
    const record = {
      v: LADDER_CACHE_VERSION,
      saved_at: now,
      payload: { venue: payload.venue || null, enabled: Boolean(payload.enabled), ladder: payload.ladder || null },
    };
    ls.setItem(key, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/** Read the cached ladder: `{ payload, savedAt }` or null (missing, wrong version, too old or unreadable). */
export function readCachedLadder(venueId, now = Date.now()) {
  const key = keyFor(venueId);
  const ls = storage();
  if (!key || !ls) return null;
  try {
    const raw = ls.getItem(key);
    if (!raw) return null;
    const record = JSON.parse(raw);
    if (!record || record.v !== LADDER_CACHE_VERSION || !Number.isFinite(record.saved_at) || !record.payload) return null;
    if (now - record.saved_at > LADDER_CACHE_MAX_AGE_MS || record.saved_at > now + 60000) return null;
    return { payload: record.payload, savedAt: record.saved_at };
  } catch {
    return null;
  }
}
