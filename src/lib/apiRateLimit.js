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
 *     same rule pages/api/verify-sms.js already used.
 *  Pinned by tests/unit/rateLimitOneCounterPerCap.law.test.js.
 *
 * 2026-12-21 (RATELIMIT-VERIFIED-ACCOUNT-1):
 *  6. A PROVEN CALLER IS COUNTED BY WHO THEY ARE, NOT BY THE VENUE'S ADDRESS.
 *     Any request with a Bearer header was counted by token AND by an address
 *     ceiling of four caps (the anti-spray ceiling of item 1), whatever else
 *     it carried. commanderFetch sends the Bearer token together with the
 *     signed x-staff-session for every owner, manager and staff login that has
 *     a platform sign-in, so a card room's staff on the venue's network all
 *     drew on that one ceiling: the fifth busy screen was refused inside its
 *     own cap. Only PIN-only terminals (no Bearer) had their own counter.
 *     Now, in this order:
 *       a. an x-staff-session WE signed is counted by its staff row (or its
 *          account for an owner session) alone, with or without a Bearer;
 *       b. a Bearer token whose signature verifies (ES256 against the
 *          project's published keys, or HS256 with SUPABASE_JWT_SECRET), is
 *          unexpired, has the role "authenticated" and names an account id is
 *          counted by that account alone;
 *       c. every other caller is counted exactly as before: an unproven
 *          Bearer by token plus the address ceiling, the rest by address.
 *     Both proofs are local arithmetic: no database and no network on the
 *     request. The `sub` claim is read only AFTER the signature verified.
 *  Pinned by tests/unit/verifiedCallersAreCountedByWho.law.test.js.
 *
 * 2026-12-21 (LOAD-MODEL-CARD-ROOM-1):
 *  7. A PAIRED FLOOR DEVICE IS COUNTED BY DEVICE, NOT BY THE VENUE'S ADDRESS.
 *     Wall TVs, table tablets and kiosks carry no sign-in; they prove they
 *     were paired with an x-device-credential this server signed
 *     (src/lib/commander/deviceCredential.js), and the limiter never looked
 *     at it. So every screen of a card room was counted on the room's one
 *     network address at ONE screen's cap: 30 TVs polling the takeover feed
 *     every 20 s, or 18 dealer tablets polling every 10 s, were refused.
 *     A credential whose signature verifies and that has not expired is now
 *     counted by its pairing id alone (item 6 order: staff session, then
 *     device, then account). Revocation is the route's business, as before;
 *     a revoked credential only ever reaches its own counter. A made-up or
 *     tampered credential proves nothing and is counted exactly as before.
 *  8. provenCallerKey(req) names the counter of a proven caller (or null), so
 *     a route sized for a room of signed-out people
 *     (src/lib/requestPace/sharedAddressRoom.mjs) can tell the two apart.
 *  Pinned by tests/unit/aCardRoomFullOfScreensIsNeverRefused.law.test.js.
 */
import crypto from 'crypto';
import { signStaffSession } from './commander/auth';
import { DEVICE_CREDENTIAL_HEADER, parseDeviceCredential } from './commander/deviceCredential';
import { trustedClientAddress } from './trustedClientAddress';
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

// A staff row id or an account id: letters, digits, "-" and "_" only. The
// signed string joins its fields with "|", so a key holding a "|" could be a
// second reading of one signature; a counter is only ever named by a key
// that cannot be.
const STAFF_KEY_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The staff row (or, for an owner session, the account) of this request's
 * x-staff-session when WE signed it, else null. Synchronous, no database.
 */
function signedStaffKey(req) {
  const raw = req.headers?.['x-staff-session'];
  if (typeof raw !== 'string' || !raw || raw.length > 8192) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!staffSessionIsAuthentic(parsed)) return null;
    const key = parsed.id || parsed.user_id;
    if (typeof key !== 'string' && typeof key !== 'number') return null;
    return STAFF_KEY_SHAPE.test(String(key)) ? String(key) : null;
  } catch {
    return null;
  }
}

// -- A verified platform sign-in (RATELIMIT-VERIFIED-ACCOUNT-1, item 6b) -----
// A Bearer value is caller-supplied, so on its own it never names a caller. A
// Supabase access token is signed: ES256 with the project's published keys
// (what the project issues), or HS256 with SUPABASE_JWT_SECRET. A token that
// verifies, is unexpired, has the role "authenticated" and a UUID `sub`
// proves WHO is calling. Anything else (made-up, expired, the anon or service
// key, any other algorithm) proves nothing. Minting a new token does not
// reset an account's count.
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const verifiedCache = new Map(); // digest of the token -> { account, exp }
const VERIFIED_CACHE_MAX = 5000;

// Public signing keys, from the project's published key set
// (<project>/auth/v1/.well-known/jwks.json). The set is asked for in the
// background the first time a token names a key this instance does not hold,
// at most once a minute; a request never waits for it. Until the keys arrive
// a token is not proven, which is the old counting, never a refusal.
const signingKeys = new Map(); // kid -> KeyObject
let signingKeysAskedAt = 0;
const SIGNING_KEYS_RETRY_MS = 60_000;
const SIGNING_KEYS_MAX = 8;

// The project is the one src/lib/commander/auth.js verifies sign-ins against.
function signingKeysUrl() {
  const base = String(process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  return /^https:\/\/[a-z0-9.-]+$/i.test(base) ? `${base}/auth/v1/.well-known/jwks.json` : null;
}

/**
 * Install a published key set (the loader, and the seam tests use). Only EC
 * P-256 PUBLIC keys with a key id are accepted; a key carrying private
 * material is refused. Returns how many keys were accepted. Not for routes.
 */
export function installSigningKeys(jwks) {
  let accepted = 0;
  if (!Array.isArray(jwks?.keys)) return accepted;
  for (const jwk of jwks.keys.slice(0, SIGNING_KEYS_MAX)) {
    try {
      if (jwk?.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.kid !== 'string' || !jwk.kid || jwk.d) continue;
      if (!signingKeys.has(jwk.kid) && signingKeys.size >= SIGNING_KEYS_MAX) signingKeys.clear();
      signingKeys.set(jwk.kid, crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' }));
      accepted += 1;
    } catch { /* a key that does not parse is not a key */ }
  }
  return accepted;
}

/** Tests only: forget every installed key and every remembered verdict. */
export function resetSigningKeysForTest() {
  signingKeys.clear();
  signingKeysAskedAt = 0;
  verifiedCache.clear();
}

function signingKey(kid, now) {
  if (typeof kid !== 'string' || !kid) return null;
  const held = signingKeys.get(kid);
  if (held) return held;
  const url = signingKeysUrl();
  if (url && typeof fetch === 'function' && now - signingKeysAskedAt >= SIGNING_KEYS_RETRY_MS) {
    signingKeysAskedAt = now;
    try {
      Promise.resolve(fetch(url, { signal: AbortSignal.timeout(4000) }))
        .then((res) => (res && res.ok ? res.json() : null))
        .then((jwks) => { if (jwks) installSigningKeys(jwks); })
        .catch(() => { /* asked again after SIGNING_KEYS_RETRY_MS */ });
    } catch { /* key loading never touches the request */ }
  }
  return null;
}

/**
 * The account a request's Bearer token PROVES, or null. Never throws, never
 * awaits, never reads a database. Not for routes: src/lib/commander/auth.js
 * stays the one authority on who may do what (CLAUDE.md 3.6); this only
 * decides which counter a request is counted under.
 */
export function verifiedAccountId(req, now = Date.now()) {
  try {
    const auth = req?.headers?.authorization || req?.headers?.Authorization;
    if (typeof auth !== 'string') return null;
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (!match) return null;
    const token = match[1];
    if (token.length < 60 || token.length > 4096) return null;
    const cacheKey = crypto.createHash('sha256').update(token).digest('base64');
    const cached = verifiedCache.get(cacheKey);
    if (cached) return cached.exp * 1000 > now ? cached.account : null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const signed = `${parts[0]}.${parts[1]}`;
    const provided = Buffer.from(parts[2], 'base64url');
    if (header?.alg === 'ES256') {
      const key = signingKey(header.kid, now);
      if (!key || provided.length !== 64) return null;
      if (!crypto.verify('sha256', Buffer.from(signed), { key, dsaEncoding: 'ieee-p1363' }, provided)) return null;
    } else if (header?.alg === 'HS256') {
      const secret = process.env.SUPABASE_JWT_SECRET || '';
      if (secret.length < 16) return null;
      const expected = crypto.createHmac('sha256', secret).update(signed).digest();
      if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return null;
    } else {
      return null;
    }
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const exp = Number(claims?.exp);
    if (!Number.isFinite(exp) || exp * 1000 <= now) return null;
    if (claims.role !== 'authenticated' || typeof claims.sub !== 'string' || !UUID_SHAPE.test(claims.sub)) return null;
    if (verifiedCache.size >= VERIFIED_CACHE_MAX) verifiedCache.clear();
    const account = claims.sub.toLowerCase();
    verifiedCache.set(cacheKey, { account, exp });
    return account;
  } catch {
    return null;
  }
}

/**
 * The pairing id of this request's x-device-credential when WE signed it and
 * it has not expired, else null. Synchronous, no database: revocation is
 * checked by the route (resolveFloorCaller), never here.
 */
function signedDeviceKey(req) {
  const raw = req?.headers?.[DEVICE_CREDENTIAL_HEADER];
  const token = Array.isArray(raw) ? raw[0] : raw;
  if (typeof token !== 'string' || !token) return null;
  try {
    const { credential } = parseDeviceCredential(token);
    const key = credential?.pairing_id;
    return typeof key === 'string' && STAFF_KEY_SHAPE.test(key) ? `${credential.kind}:${key}` : null;
  } catch {
    return null;
  }
}

/**
 * The counter name of a caller who PROVES who they are (a staff session we
 * signed, a floor device credential we signed, or a verified platform
 * sign-in), else null. For routes sized for a room of signed-out people
 * (src/lib/requestPace/sharedAddressRoom.mjs countedCaller). Never throws.
 */
export function provenCallerKey(req) {
  try {
    const { id, verified } = getIdentifier(req);
    return verified ? id : null;
  } catch {
    return null;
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

// The network address the platform saw this request come from (x-real-ip,
// else the RIGHTMOST X-Forwarded-For value, else the socket) lives in
// ./trustedClientAddress.js since 2026-12-20, so the routes that count or
// match by address use this exact rule instead of keeping a copy of their own.
const getClientIp = trustedClientAddress;

/**
 * The name of the counter a request is counted under, without the caller:
 * address + scope + THE CAP. Two caps applied to one address are two counters,
 * so traffic under one cap can never use up another cap's allowance.
 */
function rateLimitCounterName(req, { max = 60, windowMs = 60_000, scope = '' } = {}) {
  return `${(req.url?.split('?')[0] || '') + scope}::${max}/${windowMs}`;
}

function getIdentifier(req) {
  // (a) A staff session WE signed: keyed on the staff row (or the owner's
  // account), so one screen cannot starve the rest of the venue. This holds
  // whether or not the request also carries a Bearer token. Forged, unsigned
  // or tampered sessions are not proof and fall through.
  const staffKey = signedStaffKey(req);
  if (staffKey) return { id: 's:' + staffKey, verified: true, hasBearer: false };

  // (a2) A floor device credential WE signed (item 7): keyed on the device's
  // pairing id, so one room's screens never share one address allowance.
  const deviceKey = signedDeviceKey(req);
  if (deviceKey) return { id: 'dev:' + deviceKey, verified: true, hasBearer: false };

  const auth = req.headers?.authorization || req.headers?.Authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
    // (b) A platform sign-in whose signature verified: keyed on the account.
    const account = verifiedAccountId(req);
    if (account) return { id: 'acct:' + account, verified: true, hasBearer: false };

    // (c) An unproven Bearer: keyed on the token, and `hasBearer` puts the
    // address ceiling on top (see rateLimit).
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    if (token) {
      return { id: 't:' + hashTokenSha256(token), verified: false, hasBearer: true };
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
export function applyRateLimit(req, res, opts = {}, rateLimitFn = rateLimit) {
  const result = rateLimitFn(req, opts);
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
  ai:        { max: 5,   windowMs: 60_000 },      // 5/min
  upload:    { max: 10,  windowMs: 60_000 },      // 10/min
  financial: { max: 20,  windowMs: 60_000 },      // 20/min
  auth:      { max: 10,  windowMs: 60_000 },      // 10/min
  write:     { max: 30,  windowMs: 60_000 },      // 30/min
  read:      { max: 120, windowMs: 60_000 },      // 120/min
  webhook:   { max: 300, windowMs: 60_000 },      // 300/min
  default:   { max: 60,  windowMs: 60_000 },      // 60/min
  AI:        { max: 5,   windowMs: 60_000 },
  UPLOAD:    { max: 10,  windowMs: 60_000 },
  FINANCIAL: { max: 20,  windowMs: 60_000 },
  AUTH:      { max: 10,  windowMs: 60_000 },
  WRITE:     { max: 30,  windowMs: 60_000 },
  READ:      { max: 120, windowMs: 60_000 },
  WEBHOOK:   { max: 300, windowMs: 60_000 },
  DEFAULT:   { max: 60,  windowMs: 60_000 },
};
