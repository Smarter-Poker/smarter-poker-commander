/**
 * apiRateLimit.js - Commander-local override (2026-07-26 + Round 2A hardening).
 *
 * Security hardening (Round 2A):
 *  1. NEVER decodes or trusts unverified JWT `sub` claims from raw
 *     `Authorization: Bearer` headers. Instead, hashes the full token with
 *     SHA-256 for per-token isolation AND enforces a secondary per-IP anti-spray
 *     ceiling so an attacker cannot mint unlimited fresh buckets with random
 *     forged Bearer tokens from a single IP.
 *  2. Verified `x-staff-session` terminals (HMAC verified via signStaffSession)
 *     still get their own isolated per-terminal bucket so busy floor tablets
 *     sharing a venue NAT IP do not starve each other.
 *  3. Caps the in-memory `store` Map at MAX_STORE_ENTRIES with expired-entry
 *     sweeping + O(1) LRU eviction to eliminate unbounded memory growth / OOM.
 *
 * 2026-12-20 (RATELIMIT-ONE-COUNTER-PER-CAP-1):
 *  4. ONE COUNTER PER CAP. A counter used to be named by caller + address
 *     only. 165 routes here read at LIMITS.read (120 a minute) and save at
 *     LIMITS.write (30 a minute) on ONE address, so both caps shared a single
 *     count and a save was refused once reads + saves passed 30. Screens that
 *     poll such an address (floor calls, the print station, settings, the time
 *     clock) spent the save allowance on reads, and staff saw "Too Many
 *     Requests" on a first save. The cap is now part of the counter's name
 *     (rateLimitCounterName), in memory and in the distributed store alike.
 *  5. THE ADDRESS IS THE ONE THE PLATFORM SAW. The leftmost X-Forwarded-For
 *     value is whatever the client typed, so a new value per request minted a
 *     new counter per request. The address is now x-real-ip (set by Vercel's
 *     edge), else the RIGHTMOST X-Forwarded-For value, else the socket: the
 *     same rule pages/api/commander/verify-sms.js already used.
 *  Pinned by tests/unit/rateLimitOneCounterPerCap.law.test.js.
 */
import crypto from 'crypto';
import { signStaffSession } from './commander/auth';
import { attachVenuePush } from './commander/venuePush';
import { attachCashierFailureLog } from './commander/cashierFailureLog';

const MAX_STORE_ENTRIES = 10_000;
const store = new Map();

function sweepExpired(now) {
  for (const [key, entry] of store.entries()) {
    if (now > entry.reset) store.delete(key);
  }
}

function setBoundedEntry(key, entry, now) {
  // Refresh LRU insertion order when updating an existing key.
  if (store.has(key)) {
    store.delete(key);
  } else if (store.size >= MAX_STORE_ENTRIES) {
    sweepExpired(now);
    // If still at/over capacity after pruning expired entries, evict oldest (LRU).
    while (store.size >= MAX_STORE_ENTRIES) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
  }
  store.set(key, entry);
}

// Clean up expired entries every 5 min
if (typeof setInterval !== 'undefined') {
  const interval = setInterval(() => {
    sweepExpired(Date.now());
  }, 5 * 60 * 1000);
  if (interval.unref) interval.unref();
}

/** Cryptographic SHA-256 fingerprint of a bearer token (never parses JWT payload). */
function hashTokenSha256(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 24);
}

/**
 * Is this x-staff-session genuinely signed by us?
 *
 * getIdentifier is SYNCHRONOUS (it runs on every request, before any await), so
 * this cannot call the async verifyStaffSession. Instead it recomputes the HMAC
 * through signStaffSession - the same helper that issues sessions - which keeps
 * the canonical-string construction and secret resolution in exactly one place
 * (src/lib/commander/auth.js) rather than duplicating them here.
 */
function staffSessionIsAuthentic(parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  if (!parsed.sig || !parsed.session_ts) return false;
  try {
    const expected = signStaffSession(parsed).sig;
    const a = Buffer.from(String(parsed.sig), 'utf8');
    const b = Buffer.from(String(expected), 'utf8');
    // timingSafeEqual throws on unequal-length buffers - check length first.
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** The venue of this request's signed staff session, or null when there is none we signed. */
function signedSessionVenueId(req) {
  try {
    const parsed = JSON.parse(req.headers?.['x-staff-session'] || 'null');
    const venueId = Number(parsed?.venue_id);
    return Number.isInteger(venueId) && venueId > 0 && staffSessionIsAuthentic(parsed) ? venueId : null;
  } catch {
    return null;
  }
}

/**
 * The network address the platform saw this request come from: x-real-ip
 * (Vercel's edge overwrites it on every request), else the RIGHTMOST
 * X-Forwarded-For value (appended by the nearest proxy), else the socket.
 * Never the leftmost X-Forwarded-For value: the client writes that one.
 */
function getClientIp(req) {
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  const forwarded = req.headers?.['x-forwarded-for'];
  const list = Array.isArray(forwarded) ? forwarded.join(',') : forwarded;
  if (typeof list === 'string' && list.trim()) {
    const hops = list.split(',').map((hop) => hop.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  return req.socket?.remoteAddress || 'unknown';
}

/**
 * The name of the counter a request is counted under, without the caller:
 * address + scope + THE CAP. Two caps applied to one address are two counters,
 * so traffic under one cap can never use up another cap's allowance.
 */
function rateLimitCounterName(req, { max = 60, windowMs = 60_000, scope = '' } = {}) {
  return `${(req.url?.split('?')[0] || '') + scope}::${max}/${windowMs}`;
}

function getIdentifier(req) {
  const auth = req.headers?.authorization || req.headers?.Authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (token) {
      return { id: 't:' + hashTokenSha256(token), verified: false, hasBearer: true };
    }
  }

  // Staff terminals authenticate by HMAC-signed session; key them on the staff
  // row so one terminal cannot starve the rest of the venue. Forged, unsigned,
  // or tampered sessions fall through to the IP bucket below.
  const staffSession = req.headers?.['x-staff-session'];
  if (staffSession) {
    try {
      const parsed = JSON.parse(staffSession);
      if (staffSessionIsAuthentic(parsed)) {
        const staffKey = parsed.id || parsed.user_id;
        if (staffKey) return { id: 's:' + staffKey, verified: true, hasBearer: false };
      }
    } catch {
      /* fall through to IP */
    }
  }

  return { id: 'ip:' + getClientIp(req), verified: false, hasBearer: false };
}

function incrementBucket(key, windowMs, now) {
  let entry = store.get(key);
  if (!entry || now > entry.reset) {
    entry = { count: 0, reset: now + windowMs };
  }
  entry.count += 1;
  setBoundedEntry(key, entry, now);
  return entry;
}

/**
 * Check and increment rate limit counter.
 * @param {object} req - Next.js request
 * @param {object} opts
 * @param {number} opts.max      - max requests per window (default: 60)
 * @param {number} opts.windowMs - window in milliseconds (default: 60000)
 * @param {string} opts.scope    - optional scope suffix to namespace limits
 * @returns {{ ok: boolean, remaining: number, reset: number, retryAfter?: number }}
 */
export function rateLimit(req, { max = 60, windowMs = 60_000, scope = '' } = {}) {
  const { id, hasBearer } = getIdentifier(req);
  const endpoint = rateLimitCounterName(req, { max, windowMs, scope });
  const now = Date.now();

  const primaryKey = `${id}::${endpoint}`;
  const entry = incrementBucket(primaryKey, windowMs, now);

  let ok = entry.count <= max;
  let effectiveReset = entry.reset;
  let remaining = Math.max(0, max - entry.count);

  // Secondary per-IP anti-spray ceiling when keyed on an unverified Bearer token
  // with a real client IP: prevents an attacker from bypassing rate limits by
  // sending random forged Authorization headers from one IP.
  if (hasBearer) {
    const ip = getClientIp(req);
    if (ip && ip !== 'unknown') {
      const ipMax = Math.max(max * 4, max + 10);
      const ipKey = `ip-guard:${ip}::${endpoint}`;
      const ipEntry = incrementBucket(ipKey, windowMs, now);
      if (ipEntry.count > ipMax) {
        ok = false;
        remaining = 0;
        effectiveReset = Math.max(effectiveReset, ipEntry.reset);
      }
    }
  }

  return {
    ok,
    remaining,
    reset: effectiveReset,
    retryAfter: ok ? undefined : Math.ceil((effectiveReset - now) / 1000),
    headers: {
      'X-RateLimit-Limit': String(max),
      'X-RateLimit-Remaining': String(remaining),
      'X-RateLimit-Reset': String(Math.floor(effectiveReset / 1000)),
    },
  };
}

/**
 * Apply rate limit headers to response and return 429 if exceeded.
 * @returns {boolean} true if request is allowed, false if rejected (response sent)
 */
export function applyRateLimit(req, res, opts = {}) {
  const result = rateLimit(req, opts);
  Object.entries(result.headers || {}).forEach(([k, v]) => res.setHeader(k, v));
  if (!result.ok) {
    if (result.retryAfter) res.setHeader('Retry-After', String(result.retryAfter));
    res.status(429).json({
      success: false,
      error: 'Too Many Requests',
      message: 'Rate Limit Exceeded. Please Try Again Later.',
      retryAfter: result.retryAfter,
    });
    return false;
  }
  // Every mutating route passes through here, which makes it the one place to
  // arrange the venue's live-update push (see commander/venuePush.js).
  try { attachVenuePush(req, res); } catch { /* a push must never block a request */ }
  // And the one place to count cage requests the server turns away.
  try { attachCashierFailureLog(req, res, { verifiedVenueId: signedSessionVenueId }); } catch { /* a metric must never block a request */ }
  return true;
}

/**
 * Distributed sliding-window rate limit check (opt-in Upstash/KV REST backing
 * when UPSTASH_REDIS_REST_URL & UPSTASH_REDIS_REST_TOKEN are configured, with
 * seamless fallback to the bounded LRU in-memory store).
 * Never throws or blocks traffic if the external KV store is unavailable.
 */
export async function applyDurableRateLimit(req, res, opts = {}) {
  const { max = 60, windowMs = 60_000, scope = '' } = opts;
  const restUrl = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const restToken = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();

  if (restUrl && restToken && typeof fetch === 'function') {
    try {
      const { id } = getIdentifier(req);
      const endpoint = rateLimitCounterName(req, { max, windowMs, scope });
      const windowSec = Math.max(1, Math.ceil(windowMs / 1000));
      const bucketKey = `cmd:rl:${id}:${endpoint}:${Math.floor(Date.now() / windowMs)}`;

      const pipeRes = await fetch(`${restUrl}/pipeline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${restToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([
          ['INCR', bucketKey],
          ['EXPIRE', bucketKey, windowSec + 5],
        ]),
      });

      if (pipeRes.ok) {
        const pipeData = await pipeRes.json().catch(() => null);
        const count = Number(pipeData?.[0]?.result);
        if (Number.isFinite(count) && count > 0) {
          const remaining = Math.max(0, max - count);
          const resetSec = Math.ceil((Math.floor(Date.now() / windowMs) + 1) * (windowMs / 1000));
          res.setHeader('X-RateLimit-Limit', String(max));
          res.setHeader('X-RateLimit-Remaining', String(remaining));
          res.setHeader('X-RateLimit-Reset', String(resetSec));
          res.setHeader('X-RateLimit-Store', 'distributed');
          if (count > max) {
            const retryAfter = Math.max(1, resetSec - Math.floor(Date.now() / 1000));
            res.setHeader('Retry-After', String(retryAfter));
            res.status(429).json({
              success: false,
              error: 'Too Many Requests',
              message: 'Rate Limit Exceeded. Please Try Again Later.',
              retryAfter,
            });
            return false;
          }
          return true;
        }
      }
    } catch {
      // Fall through cleanly to bounded local LRU rate limiter
    }
  }

  return applyRateLimit(req, res, opts);
}

// Pre-defined limit tiers
export const LIMITS = {
  ai:        { max: 5,  windowMs: 60_000 },       // 5/min
  upload:    { max: 10, windowMs: 60_000 },       // 10/min
  financial: { max: 20, windowMs: 60_000 },       // 20/min
  auth:      { max: 10, windowMs: 60_000 },       // 10/min
  write:     { max: 30, windowMs: 60_000 },       // 30/min
  read:      { max: 120, windowMs: 60_000 },      // 120/min
  default:   { max: 60, windowMs: 60_000 },       // 60/min
};
