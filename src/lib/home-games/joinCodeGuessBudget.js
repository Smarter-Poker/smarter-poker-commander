/**
 * Wrong Home Games join codes, counted in Postgres
 * (2026-12-21, HOMEGAMES-JOIN-CODE-GUESS-1).
 *
 * /api/home-games/join/[code] answers "is there a club with this code". A
 * club code is 6 characters; the answer for a wrong one (404) differs from
 * the answer for a right one, so the route is a place to guess codes. Its
 * only count was the in-memory limiter (120 lookups, or 30 joins, a minute
 * per server instance), and every new instance starts that count at zero.
 *
 * Wrong codes are now counted by the same durable counter the staff PIN
 * budget uses (fn_rate_limit_hit / fn_rate_limit_blocked, one row per
 * identifier + endpoint, shared by every instance). No schema change.
 *
 * WHO IS COUNTED
 *   - GET (no sign-in needed): the address the platform saw
 *     (src/lib/trustedClientAddress.js).
 *   - POST (sign-in required): the ACCOUNT the route already verified. Not
 *     the address: every first-party join is a POST relayed server-to-server
 *     by the World Hub (pages/api/commander/home-games/join/[code].js there),
 *     so the address Commander sees for those is the Hub's own, shared by
 *     every player. An address lock on POST would let one person's wrong
 *     codes lock everybody's joins.
 *
 * WHAT IS COUNTED: a well-formed code that matches no active club. A lookup
 * that finds a club is never counted, and a database error is not a wrong
 * code.
 *
 * THE CAP: an honest person mistypes a code a handful of times. The first
 * tier allows 30 wrong codes in 10 minutes and the second 200 in a day, both
 * far above that and far below guessing: there are 36^6 (about 2.2 billion)
 * possible 6-character codes.
 *
 * WHILE A CALLER IS LOCKED every lookup from it is refused, right codes
 * included: a lock that still answered right codes would not be a lock.
 *
 * FAIL CLOSED: a counter that cannot be read, or a wrong code that cannot be
 * counted, refuses the lookup (503). "Could not count" is never "allowed".
 */
import { trustedClientAddress } from '../trustedClientAddress';
import { verifiedRelayClient } from './relayClientAddress';

export const JOIN_CODE_MISS_TIERS = Object.freeze([
  { endpoint: 'home-games/join-code:miss', max: 30, windowMinutes: 10, lockoutMinutes: 15 },
  { endpoint: 'home-games/join-code:miss:day', max: 200, windowMinutes: 1440, lockoutMinutes: 720 },
]);

export const JOIN_CODE_UNAVAILABLE_RETRY_SECONDS = 30;

/** The caller of a signed-out lookup: the address the platform saw. */
// A lookup relayed by smarter.poker is counted on the address smarter.poker
// saw, when it vouches for it with a signature (relayClientAddress.js);
// otherwise on the address this site sees, as before.
export function joinCodeAddressCaller(req) {
  const address = verifiedRelayClient(req) || trustedClientAddress(req) || 'unknown';
  return { identifier: `ip:${String(address).trim().slice(0, 64)}`, type: 'ip' };
}

/** The caller of a signed-in join: the account the route verified. Null without one. */
export function joinCodeAccountCaller(userId) {
  const id = typeof userId === 'string' ? userId.trim().toLowerCase() : '';
  return /^[0-9a-f-]{8,64}$/.test(id) ? { identifier: `user:${id}`, type: 'user' } : null;
}

/** Seconds this caller is still locked (0 = open), or null when that cannot be read. */
export async function joinCodeLockoutSeconds(supabase, caller) {
  try {
    if (!caller || !caller.identifier) return null;
    const { identifier, type } = caller;
    const results = await Promise.all(JOIN_CODE_MISS_TIERS.map((tier) => supabase.rpc('fn_rate_limit_blocked', {
      p_identifier: identifier,
      p_endpoint: tier.endpoint,
      p_identifier_type: type,
    })));
    let worst = 0;
    for (const { data, error } of results) {
      if (error) {
        console.error('[home-games/join-code] lockout check unavailable:', error.message || error);
        return null;
      }
      // A caller with no counter row answers null or 0: both mean open.
      const seconds = Number(data);
      if (!Number.isFinite(seconds)) return null;
      worst = Math.max(worst, seconds);
    }
    return Math.ceil(worst);
  } catch (e) {
    console.error('[home-games/join-code] lockout check unavailable:', e?.message || e);
    return null;
  }
}

/**
 * Count one wrong code on every tier.
 * Returns the seconds the caller is now locked for (0 = still open), or null
 * when any tier could not be counted.
 */
export async function countJoinCodeMiss(supabase, caller) {
  try {
    if (!caller || !caller.identifier) return null;
    const { identifier, type } = caller;
    const results = await Promise.all(JOIN_CODE_MISS_TIERS.map((tier) => supabase.rpc('fn_rate_limit_hit', {
      p_identifier: identifier,
      p_endpoint: tier.endpoint,
      p_max_requests: tier.max,
      p_window_minutes: tier.windowMinutes,
      p_lockout_minutes: tier.lockoutMinutes,
      p_identifier_type: type,
    })));
    let locked = 0;
    for (let i = 0; i < results.length; i += 1) {
      const { data, error } = results[i];
      if (error || !data || typeof data.allowed !== 'boolean') {
        console.error('[home-games/join-code] wrong-code counter unavailable:', error?.message || error || 'no answer');
        return null;
      }
      if (data.allowed === false) {
        const seconds = Number(data.retry_after);
        locked = Math.max(locked, Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : JOIN_CODE_MISS_TIERS[i].lockoutMinutes * 60);
      }
    }
    return locked;
  } catch (e) {
    console.error('[home-games/join-code] wrong-code counter unavailable:', e?.message || e);
    return null;
  }
}

/**
 * Answer a refusal in the join route's own error shape ({ error }).
 * `seconds` is the lock remaining, or null when the counter could not be read.
 * Always returns undefined.
 */
export function sendJoinCodeRefusal(res, seconds) {
  if (seconds === null) {
    res.setHeader('Retry-After', String(JOIN_CODE_UNAVAILABLE_RETRY_SECONDS));
    res.status(503).json({ error: 'Club Lookup Is Temporarily Unavailable. Try Again Shortly.' });
    return;
  }
  res.setHeader('Retry-After', String(seconds));
  res.status(429).json({ error: 'Too Many Attempts. Try Again In A Few Minutes.', retryAfter: seconds });
}

/**
 * Decide what a code lookup may answer. Call it AFTER the lookup and BEFORE
 * answering, with the caller and whether a club was found.
 *   - found: the caller must not be locked.
 *   - not found: the wrong code is counted, and the count must be inside the cap.
 * Returns true when the route may answer (the club for found, its 404 for not
 * found). Returns false when it has already answered 429 or 503.
 */
export async function joinCodeLookupAllowed(supabase, res, { caller, found }) {
  const locked = found ? await joinCodeLockoutSeconds(supabase, caller) : await countJoinCodeMiss(supabase, caller);
  if (locked === 0) return true;
  sendJoinCodeRefusal(res, locked);
  return false;
}
