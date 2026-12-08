/**
 * Venue push: tell every screen at a venue that something changed.
 *
 * Until 2026-12-06 Commander's "realtime" was a Supabase postgres_changes
 * subscription on tables that were never added to the realtime publication
 * (and that PIN terminals, which have no Supabase login, could not have read
 * through row-level security anyway). Nothing was ever delivered: a desk,
 * a tablet and a TV on different devices only caught up on their polling timer.
 *
 * This module is the server half of the replacement. After a successful
 * mutating API request it sends ONE Realtime broadcast on the venue's topic
 * naming the entity that changed. The payload carries no row data: screens
 * refetch through their own authenticated API calls. The client half
 * (VenuePushBridge) relays the message into the BroadcastChannel that every
 * useCommanderSync hook already listens on, so no screen needed changing.
 *
 * Polling stays in place as the fallback; a lost push costs at most one poll.
 */

export const VENUE_PUSH_EVENT = 'changed';
const SEND_TIMEOUT_MS = 600;

export function venuePushTopic(venueId) {
  return `venue-push-${venueId}`;
}

// First path segment after /api/(commander/)? -> entities to announce.
const ROUTE_ENTITIES = Object.freeze({
  waitlist: ['waitlist', 'tables'],
  squads: ['waitlist'],
  tables: ['tables', 'games'],
  games: ['games', 'tables', 'waitlist'],
  'table-assignments': ['tables', 'games'],
  'open-day': ['settings', 'tables'],
  'close-day': ['settings', 'tables', 'games', 'waitlist', 'dealers'],
  'room-presets': ['tables', 'settings'],
  sessions: ['tables'],
  'time-billing': ['tables', 'cashier'],
  dealer: ['tables', 'dealers', 'members'],
  dealers: ['dealers'],
  cashier: ['cashier'],
  comps: ['members', 'cashier'],
  members: ['members'],
  memberships: ['members'],
  checkin: ['members', 'waitlist'],
  kiosk: ['tournaments', 'waitlist', 'members'],
  'floor-calls': ['floor_calls'],
  'floor-call': ['floor_calls'],
  floor: ['floor_calls', 'incidents'],
  services: ['floor_calls'],
  player: ['floor_calls'],
  incidents: ['incidents'],
  tournaments: ['tournaments'],
  'high-hands': ['high_hands', 'promotions'],
  promotions: ['promotions', 'high_hands'],
  displays: ['displays'],
  broadcasts: ['announcements', 'displays'],
  announcements: ['announcements'],
  notifications: ['notifications'],
  'print-jobs': ['print_jobs'],
  staff: ['staff'],
  'time-clock': ['staff'],
  schedule: ['staff'],
  'shift-handoff': ['staff'],
  settings: ['settings'],
  'game-types': ['settings', 'games'],
  streaming: ['streaming'],
  leaderboards: ['leaderboards'],
  leagues: ['leagues'],
});

// Never announced: sign-in, sessions and device plumbing change no room state.
const SILENT_PREFIXES = ['staff/verify-pin', 'staff-session', 'notifications/push-subscribe', 'notifications/test-push', 'displays/heartbeat'];

/** Entities a successful write to this API path should announce. */
export function entitiesForPath(url) {
  const path = String(url || '').split('?')[0].replace(/^\/api\/(commander\/)?/, '').replace(/^\/+/, '');
  if (!path) return [];
  if (SILENT_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return [];
  if (/^displays\/[^/]+\/heartbeat$/.test(path)) return [];
  return ROUTE_ENTITIES[path.split('/')[0]] || [];
}

/**
 * Which venue the request is about. Only used to choose a topic, and the
 * message carries no data, so an unverified hint is acceptable here.
 */
export function venueIdForRequest(req) {
  const pick = (v) => {
    const n = Number(Array.isArray(v) ? v[0] : v);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const body = req?.body && typeof req.body === 'object' ? req.body : {};
  const fromBody = pick(body.venue_id);
  if (fromBody) return fromBody;
  const fromQuery = pick(req?.query?.venue_id) || pick(req?.query?.venueId);
  if (fromQuery) return fromQuery;
  const raw = req?.headers?.['x-staff-session'];
  if (typeof raw === 'string' && raw.length < 4000) {
    try { return pick(JSON.parse(raw)?.venue_id); } catch { return null; }
  }
  return null;
}

/** Send the broadcast. Resolves true when Realtime accepted it; never throws. */
export async function sendVenuePush(venueId, entities, { fetchImpl = globalThis.fetch, env = process.env } = {}) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !venueId || !Array.isArray(entities) || entities.length === 0 || typeof fetchImpl !== 'function') {
    return false;
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), SEND_TIMEOUT_MS) : null;
  try {
    const res = await fetchImpl(`${String(url).replace(/\/$/, '')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        messages: [{ topic: venuePushTopic(venueId), event: VENUE_PUSH_EVENT, payload: { entities, ts: Date.now() } }],
      }),
      signal: controller ? controller.signal : undefined,
    });
    if (!res || !res.ok) {
      console.warn('[venue-push] broadcast not accepted:', res ? res.status : 'no response');
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[venue-push] broadcast failed:', err?.name === 'AbortError' ? 'timeout' : (err?.message || err));
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const HOOKED = Symbol.for('commander.venuePush.hooked');
const NO_CHANGE = Symbol.for('commander.venuePush.noChange');

/**
 * A handler calls this when a write request turned out to change nothing (for
 * example a settings save with the values already stored). Screens are then
 * not told to refetch. Until 2026-12-08 the hourly sign-in probe's no-change
 * settings save pinged every screen of a real public room three times an hour.
 */
export function markNoVenueChange(res) {
  if (res) res[NO_CHANGE] = true;
}

/**
 * Arrange for a successful mutating request to announce its change just before
 * the response completes. The response is held for the send (bounded by
 * SEND_TIMEOUT_MS) because a serverless function may be frozen the moment the
 * response ends, which would drop a fire-and-forget request.
 */
export function attachVenuePush(req, res) {
  if (!req || !res || res[HOOKED] || typeof res.end !== 'function') return;
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(req.method || '').toUpperCase())) return;
  const entities = entitiesForPath(req.url);
  if (entities.length === 0) return;
  res[HOOKED] = true;
  const originalEnd = res.end;
  res.end = function venuePushEnd(...args) {
    res.end = originalEnd;
    const status = Number(res.statusCode) || 200;
    const venueId = status < 400 && !res[NO_CHANGE] ? venueIdForRequest(req) : null;
    if (!venueId) return originalEnd.apply(res, args);
    sendVenuePush(venueId, entities).then(
      () => originalEnd.apply(res, args),
      () => originalEnd.apply(res, args)
    );
    return res;
  };
}
