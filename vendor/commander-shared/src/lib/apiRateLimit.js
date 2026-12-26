/**
 * apiRateLimit.js - Production-ready in-memory rate limiter
 *
 * Fixed-window counters. Every call is counted against:
 *   - the network address it came from, and
 *   - the session token it carries, when it carries one.
 * Each counter is named by caller + endpoint (+ scope) + THE CAP ITSELF, so a
 * route that applies two caps to one address keeps two separate counts.
 * Automatically cleans up expired entries every 5 minutes.
 *
 * Usage:
 *   import { rateLimit } from '../../src/lib/apiRateLimit';
 *
 *   export default async function handler(req, res) {
 *     const limit = rateLimit(req, { max: 10, windowMs: 60_000 });
 *     if (!limit.ok) return res.status(429).json({ error: 'Too many requests' });
 *     ...
 *   }
 *
 * 2026-12-20 (RATELIMIT-ONE-COUNTER-PER-CAP-1). Four faults, one cause each:
 *
 *  1. ONE COUNTER PER CAP. The counter used to be named by caller + address
 *     only. A route that reads at LIMITS.read (120 a minute) and saves at
 *     LIMITS.write (30 a minute) on the same address therefore kept ONE count
 *     for both, and a save was refused as soon as reads + saves passed 30.
 *     Pages that poll an address spent the whole save allowance on reads
 *     ("Too many requests" on a first save). The cap is now part of the name.
 *
 *  2. A SIGNED-IN CALLER IS NAMED BY ITS OWN TOKEN. The name used to be
 *     characters 7 to 39 of the Authorization header, which is the JWT HEADER
 *     and is byte-for-byte the same for every user of one issuer, so every
 *     signed-in user shared one counter. It is now a digest of the WHOLE
 *     token: unique per session, and the token itself is never kept.
 *
 *  3. THE ADDRESS IS THE ONE THE PLATFORM SAW. The leftmost X-Forwarded-For
 *     value is whatever the client typed, so a new value per request minted a
 *     new counter per request. The address is now x-real-ip (set by the
 *     hosting edge), else the RIGHTMOST X-Forwarded-For value (appended by the
 *     nearest proxy), else the socket address.
 *
 *  4. THE ADDRESS IS ALWAYS COUNTED. With a Bearer header present only the
 *     token counter used to be enforced, and that header is not verified
 *     here, so a random token per request also minted a new counter per
 *     request. The address counter is now enforced on every call. When a
 *     token is present it gets ADDRESS_HEADROOM times the cap, so the people
 *     of one office or one venue behind a single address do not starve each
 *     other, while a single address still cannot go past a fixed multiple.
 *
 * 2026-12-21 (RATELIMIT-VERIFIED-ACCOUNT-1). A VERIFIED SIGN-IN IS COUNTED BY
 * ACCOUNT. Fault 4 above left every signed-in person behind one address on
 * one shared allowance (ADDRESS_HEADROOM times the cap): the sixth busy
 * person on a card room's network was refused inside their own cap. A
 * Supabase access token is signed, and checking that signature is local
 * arithmetic, so a token that verifies, has not expired and names an account
 * is proof of who is calling. That caller is counted by account alone, at the
 * route's cap. Every other caller is counted exactly as before. See
 * verifiedAccountId().
 *
 * Covered by tests/apiRateLimit.test.mjs.
 */

const store = new Map();
export const MAX_STORE_ENTRIES = 10_000;

// Clean up expired entries every 5 min
if (typeof setInterval !== 'undefined') {
  const interval = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store.entries()) {
      if (now > entry.reset) store.delete(key);
    }
  }, 5 * 60 * 1000);
  if (interval.unref) interval.unref();
}

/**
 * How many times the cap one network address may reach when its calls carry a
 * session token. Exported so a consumer's test can compute the address cap
 * instead of repeating the number.
 */
export const ADDRESS_HEADROOM = 5;

// node:crypto is reached at call time, never imported: this file is in the
// package's public surface, and a static node: import fails a consumer's
// browser build the moment a page pulls a helper from an API module.
function nodeCrypto() {
  try {
    return globalThis.process?.getBuiltinModule?.('node:crypto') || null;
  } catch {
    return null;
  }
}

// Fallback digest for a runtime with no node:crypto (cyrb53 over the whole
// string). Only has to tell sessions apart; it is not a security boundary,
// because the address counter is enforced whatever the token says.
function plainDigest(text) {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/** The session-token counter name for this request, or null when it carries no Bearer token. */
function getTokenIdentifier(req) {
  const auth = req.headers?.authorization || req.headers?.Authorization;
  if (typeof auth !== 'string') return null;
  const match = /^Bearer\s+(\S.*)$/i.exec(auth.trim());
  if (!match) return null;
  const token = match[1].trim();
  const crypto = nodeCrypto();
  const digest = crypto
    ? crypto.createHash('sha256').update(token).digest('hex').slice(0, 32)
    : plainDigest(token);
  return 'u:' + digest;
}

// -- A verified sign-in is counted by ACCOUNT (RATELIMIT-VERIFIED-ACCOUNT-1) --
// A Bearer value is caller-supplied, so on its own it cannot name a caller:
// that is why the address is always counted too. A Supabase access token is
// signed: ES256 with the project's published keys (what the project issues
// today), or HS256 with SUPABASE_JWT_SECRET. A token that verifies, is
// unexpired, has the role "authenticated" and names an account id proves WHO
// is calling. Everything else (no token, a made-up token, an expired one, the
// anon or service key, any other algorithm, a runtime with no node:crypto) is
// not proof and is counted by token and by address, as before. Minting a new
// token does not reset an account's count; the only way to another count is
// another real account.
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const verifiedCache = new Map(); // digest of the token -> { account, exp }
const VERIFIED_CACHE_MAX = 5000;

function fromBase64Url(text) {
  return Buffer.from(String(text).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

// Public signing keys, from the project's published key set
// (<project>/auth/v1/.well-known/jwks.json). They are public by design. The
// set is asked for in the background the first time a token names a key this
// instance does not hold, at most once a minute; a request never waits for
// it. Until the keys arrive a token is simply not proven, which is the old
// counting (token and address), never a refusal.
const signingKeys = new Map(); // kid -> KeyObject
let signingKeysAskedAt = 0;
const SIGNING_KEYS_RETRY_MS = 60_000;
const SIGNING_KEYS_MAX = 8;

// The project is the one the consumer already talks to (the same variables
// serverAuth.js reads); nothing here names a project.
function signingKeysUrl() {
  const base = String(process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  return /^https:\/\/[a-z0-9.-]+$/i.test(base) ? `${base}/auth/v1/.well-known/jwks.json` : null;
}

/**
 * Install a published key set (the loader, and the seam tests use). Only EC
 * P-256 PUBLIC keys with a key id are accepted; a key carrying private
 * material is refused. Returns how many keys were accepted.
 */
export function installSigningKeys(jwks, crypto = nodeCrypto()) {
  let accepted = 0;
  if (!crypto || !Array.isArray(jwks?.keys)) return accepted;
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

function signingKey(crypto, kid, now) {
  if (typeof kid !== 'string' || !kid) return null;
  const held = signingKeys.get(kid);
  if (held) return held;
  const url = signingKeysUrl();
  if (url && typeof fetch === 'function' && now - signingKeysAskedAt >= SIGNING_KEYS_RETRY_MS) {
    signingKeysAskedAt = now;
    try {
      Promise.resolve(fetch(url, { signal: AbortSignal.timeout(4000) }))
        .then((res) => (res && res.ok ? res.json() : null))
        .then((jwks) => { if (jwks) installSigningKeys(jwks, crypto); })
        .catch(() => { /* asked again after SIGNING_KEYS_RETRY_MS */ });
    } catch { /* key loading never touches the request */ }
  }
  return null;
}

/**
 * The account a request's Bearer token PROVES, or null. Never throws, never
 * awaits, never reads a database.
 * @param {object} req
 * @param {number} [now] - milliseconds; passed in so a test owns the clock
 * @returns {string|null} the lower-cased account id
 */
export function verifiedAccountId(req, now = Date.now()) {
  try {
    const auth = req?.headers?.authorization || req?.headers?.Authorization;
    if (typeof auth !== 'string') return null;
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (!match) return null;
    const token = match[1];
    if (token.length < 60 || token.length > 4096) return null;
    const crypto = nodeCrypto();
    if (!crypto) return null;
    const cacheKey = crypto.createHash('sha256').update(token).digest('base64');
    const cached = verifiedCache.get(cacheKey);
    if (cached) return cached.exp * 1000 > now ? cached.account : null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const header = JSON.parse(fromBase64Url(parts[0]).toString('utf8'));
    const signed = `${parts[0]}.${parts[1]}`;
    const provided = fromBase64Url(parts[2]);
    if (header?.alg === 'ES256') {
      const key = signingKey(crypto, header.kid, now);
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
    const claims = JSON.parse(fromBase64Url(parts[1]).toString('utf8'));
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

/** The network address the platform saw this request come from. */
function getClientAddress(req) {
  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();

  const forwarded = req.headers?.['x-forwarded-for'];
  const list = Array.isArray(forwarded) ? forwarded.join(',') : forwarded;
  if (typeof list === 'string' && list.trim()) {
    const parts = list.split(',').map((part) => part.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }

  return req.socket?.remoteAddress || 'unknown';
}

function bump(key, now, windowMs) {
  let entry = store.get(key);
  if (entry) {
    store.delete(key);
  }
  if (!entry || now > entry.reset) {
    if (store.size >= MAX_STORE_ENTRIES) {
      for (const [k, v] of store.entries()) {
        if (now > v.reset) store.delete(k);
      }
      while (store.size >= MAX_STORE_ENTRIES) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        store.delete(oldestKey);
      }
    }
    entry = { count: 0, reset: now + windowMs };
  }
  entry.count++;
  store.set(key, entry);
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
  // The cap is part of the counter's name: traffic under one cap can never
  // use up another cap's allowance on the same address.
  const endpoint = `${(req.url?.split('?')[0] || '') + scope}::${max}/${windowMs}`;
  const now = Date.now();

  // A proven account is counted by account alone, at the route's cap: it
  // neither draws on nor adds to the address counters below.
  const account = verifiedAccountId(req, now);
  if (account) {
    const entry = bump(`acct:${account}::${endpoint}`, now, windowMs);
    const ok = entry.count <= max;
    const remaining = Math.max(0, max - entry.count);
    return {
      ok,
      remaining,
      reset: entry.reset,
      retryAfter: ok ? undefined : Math.ceil((entry.reset - now) / 1000),
      headers: {
        'X-RateLimit-Limit': String(max),
        'X-RateLimit-Remaining': String(remaining),
        'X-RateLimit-Reset': String(Math.floor(entry.reset / 1000)),
      },
    };
  }

  const tokenId = getTokenIdentifier(req);
  const address = getClientAddress(req);

  // Address counter, always. Calls that carry a token are counted under their
  // own name with headroom, so signed-in and signed-out traffic from one
  // address do not spend each other's allowance either.
  const addressMax = tokenId ? max * ADDRESS_HEADROOM : max;
  const addressKey = `${tokenId ? 'ipg:' : 'ip:'}${address}::${endpoint}`;
  const addressEntry = bump(addressKey, now, windowMs);
  let rep = {
    max: addressMax,
    ok: addressEntry.count <= addressMax,
    remaining: Math.max(0, addressMax - addressEntry.count),
    reset: addressEntry.reset,
  };

  // Token counter, in addition. Skipped once the address is over its cap, so
  // a refused flood of made-up tokens cannot also fill the store.
  if (tokenId && rep.ok) {
    const entry = bump(`${tokenId}::${endpoint}`, now, windowMs);
    const tokenRep = {
      max,
      ok: entry.count <= max,
      remaining: Math.max(0, max - entry.count),
      reset: entry.reset,
    };
    // Report the refusing counter if there is one, else the tighter one.
    if (!tokenRep.ok || tokenRep.remaining <= rep.remaining) rep = tokenRep;
  }

  return {
    ok: rep.ok,
    remaining: rep.remaining,
    reset: rep.reset,
    retryAfter: rep.ok ? undefined : Math.ceil((rep.reset - now) / 1000),
    headers: {
      'X-RateLimit-Limit': String(rep.max),
      'X-RateLimit-Remaining': String(rep.remaining),
      'X-RateLimit-Reset': String(Math.floor(rep.reset / 1000)),
    },
  };
}

/**
 * Apply rate limit headers to response and return 429 if exceeded.
 * Convenience wrapper.
 * @returns {boolean} true if request is allowed, false if rejected (and response sent)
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
  return true;
}

// Pre-defined limit tiers
export const LIMITS = {
  ai:        { max: 5,  windowMs: 60_000 },       // 5/min - AI generation
  upload:    { max: 10, windowMs: 60_000 },        // 10/min - file uploads
  financial: { max: 20, windowMs: 60_000 },        // 20/min - financial ops
  auth:      { max: 10, windowMs: 60_000 },        // 10/min - auth attempts
  write:     { max: 30, windowMs: 60_000 },        // 30/min - write ops
  read:      { max: 120, windowMs: 60_000 },       // 120/min - read ops
  default:   { max: 60, windowMs: 60_000 },        // 60/min - everything else
};
