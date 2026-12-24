/**
 * RATELIMIT-VERIFIED-ACCOUNT-1 (2026-12-21) - law test.
 *
 * WHAT STAFF SAW: "Too Many Requests" on a screen that was inside its own
 * cap, when several signed-in screens at one card room were busy at once.
 *
 * THE CAUSE: src/lib/apiRateLimit.js counted ANY request with a Bearer header
 * by token plus an address ceiling of four caps, whatever else it carried.
 * commanderFetch sends the Bearer token together with the signed
 * x-staff-session for every login that has a platform sign-in, so the whole
 * staff of a venue (one network address) drew on that single ceiling. Only
 * PIN-only terminals, which send no Bearer, had a counter of their own.
 *
 * HOW IT GOT IN: the address ceiling was added (Round 2A) because a Bearer
 * value is caller-supplied and was never checked, so a made-up token per
 * request minted a counter per request. The Bearer branch ran first, so the
 * proof the request also carried (the staff session this server signed) was
 * never looked at, and the token's own signature was never checked.
 *
 * THE RULE: a caller who PROVES who they are is counted by who they are,
 * alone, at the route's cap:
 *   - an x-staff-session this server signed -> the staff row (or the owner's
 *     account), with or without a Bearer;
 *   - a Bearer token that verifies (ES256 against the project's published
 *     keys, or HS256 with SUPABASE_JWT_SECRET), is unexpired, has the role
 *     "authenticated" and a UUID sub -> the account.
 * Every other caller is counted exactly as before.
 *
 * Red on the old code: copy src/lib/apiRateLimit.js aside,
 * `git checkout -- src/lib/apiRateLimit.js`, run this file, copy it back.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import nodeCrypto from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO = resolve(__dirname, '../..');
const SECRET = 'law-fixture-jwt-secret-0123456789abcdef';
const STAFF_SECRET = 'law-fixture-staff-session-secret-0123456789';
const NOW = 1_800_000_000_000; // every direct verdict below is handed this clock
const EXP = Math.floor(NOW / 1000) + 3600;

const ENV = ['SUPABASE_JWT_SECRET', 'COMMANDER_STAFF_SESSION_SECRET', 'NEXT_PUBLIC_SUPABASE_URL', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'];
const savedEnv = {};
let limiter;
let signStaffSession;

beforeAll(async () => {
  for (const name of ENV) savedEnv[name] = process.env[name];
  process.env.SUPABASE_JWT_SECRET = SECRET;
  process.env.COMMANDER_STAFF_SESSION_SECRET = STAFF_SECRET;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  limiter = await import('../../src/lib/apiRateLimit.js');
  ({ signStaffSession } = await import('../../src/lib/commander/auth'));
});
afterAll(() => {
  for (const name of ENV) {
    if (savedEnv[name] === undefined) delete process.env[name]; else process.env[name] = savedEnv[name];
  }
});
beforeEach(() => { limiter.resetSigningKeysForTest?.(); });
afterEach(() => { vi.unstubAllGlobals(); delete process.env.NEXT_PUBLIC_SUPABASE_URL; process.env.SUPABASE_JWT_SECRET = SECRET; limiter.resetSigningKeysForTest?.(); });

// On a limiter without the rule these are missing; each test then fails on
// its own assertion instead of the file failing to load.
const verifiedAccountId = (...args) => (limiter.verifiedAccountId ? limiter.verifiedAccountId(...args) : undefined);
const installSigningKeys = (...args) => (limiter.installSigningKeys ? limiter.installSigningKeys(...args) : undefined);

let serial = 0;
const freshAddress = () => `198.51.${Math.floor(++serial / 250)}.${(serial % 250) + 1}`;
const freshPath = (name) => `/api/who-${name}-${++serial}`;
const b64 = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
const accountId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const liveExp = () => Math.floor(Date.now() / 1000) + 3600; // rateLimit reads the wall clock

function hsToken(claims, { secret = SECRET, alg = 'HS256' } = {}) {
  const head = b64({ alg, typ: 'JWT' });
  const body = b64(claims);
  const sig = alg === 'none' ? '' : nodeCrypto.createHmac(alg === 'HS512' ? 'sha512' : 'sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
const claimsFor = (n, extra = {}) => ({ sub: accountId(n), role: 'authenticated', exp: EXP, ...extra });
function es256Pair(kid) {
  const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const sign = (claims) => {
    const head = b64({ alg: 'ES256', typ: 'JWT', kid });
    const body = b64(claims);
    const sig = nodeCrypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    return `${head}.${body}.${sig}`;
  };
  return {
    sign,
    jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' },
    privateJwk: { ...privateKey.export({ format: 'jwk' }), kid },
  };
}
// A Bearer value nobody signed, as a browser session token looks to a server
// that cannot prove it (the keys have not arrived, or it is made up).
const unprovenBearer = (who) => `${b64({ alg: 'ES256', typ: 'JWT', kid: 'not-held' })}.${b64({ sub: who })}.${'s'.repeat(86)}`;

const request = ({ url, address, bearer, staff, staffRaw } = {}) => ({
  url,
  headers: {
    ...(address ? { 'x-real-ip': address } : {}),
    ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    ...(staff ? { 'x-staff-session': JSON.stringify(signStaffSession(staff)) } : {}),
    ...(staffRaw ? { 'x-staff-session': JSON.stringify(staffRaw) } : {}),
  },
});
const allowedOf = (requests, cap) => requests.reduce((n, req) => n + (limiter.rateLimit(req, cap).ok ? 1 : 0), 0);
const ceilingFor = (cap) => Math.max(cap.max * 4, cap.max + 10); // the unproven-Bearer address ceiling

describe('a card room on one network address', () => {
  it('forty signed-in staff screens (Bearer + signed staff session) each get their full cap', () => {
    const { rateLimit, LIMITS } = limiter;
    const url = freshPath('venue-staff');
    const venue = freshAddress();
    const screens = Array.from({ length: 40 }, (_, i) => request({
      url, address: venue, bearer: unprovenBearer(`staff-user-${i}`), staff: { id: `staff-row-${serial}-${i}`, venue_id: 7, role: 'floor' },
    }));
    let refused = 0;
    for (let call = 0; call < LIMITS.write.max; call += 1) {
      for (const req of screens) if (!rateLimit(req, LIMITS.write).ok) refused += 1;
    }
    expect(refused, 'before this rule the address ceiling (4 caps) refused the fifth screen onward').toBe(0);
    const over = rateLimit(screens[0], LIMITS.write);
    expect(over.ok, 'each staff row still stops at its own cap').toBe(false);
    expect(over.headers['X-RateLimit-Limit']).toBe('30');
    expect(over.retryAfter).toBeGreaterThan(0);
  });

  it('forty owner logins (Bearer + signed owner session, no staff row id) each get their full cap', () => {
    const { rateLimit, LIMITS } = limiter;
    const url = freshPath('venue-owners');
    const venue = freshAddress();
    const owners = Array.from({ length: 40 }, (_, i) => request({
      url, address: venue, bearer: unprovenBearer(`owner-${i}`), staff: { user_id: accountId(5000 + i), venue_id: 7, role: 'owner' },
    }));
    let refused = 0;
    for (let call = 0; call < LIMITS.write.max; call += 1) for (const req of owners) if (!rateLimit(req, LIMITS.write).ok) refused += 1;
    expect(refused).toBe(0);
  });

  it.each(['HS256', 'ES256'])('forty verified %s sign-ins with no staff session (players, account pages) each get their full cap', (kind) => {
    const { rateLimit, LIMITS } = limiter;
    const pair = es256Pair('kid-room');
    installSigningKeys({ keys: [pair.jwk] });
    const exp = liveExp();
    const url = freshPath(`venue-${kind}`);
    const venue = freshAddress();
    const people = Array.from({ length: 40 }, (_, i) => {
      const claims = claimsFor(6000 + serial * 100 + i, { exp });
      return request({ url, address: venue, bearer: kind === 'ES256' ? pair.sign(claims) : hsToken(claims) });
    });
    let refused = 0;
    for (let call = 0; call < LIMITS.write.max; call += 1) for (const req of people) if (!rateLimit(req, LIMITS.write).ok) refused += 1;
    expect(refused).toBe(0);
    expect(rateLimit(people[0], LIMITS.write).ok, 'each account still stops at its own cap').toBe(false);
  });
});

describe('a proven caller cannot get a second allowance', () => {
  it('a staff row over its cap is refused from any address and with any Bearer it sends', () => {
    const { LIMITS } = limiter;
    const url = freshPath('one-staff');
    const staff = { id: `staff-row-${++serial}`, venue_id: 7, role: 'floor', session_ts: Date.now() };
    const tries = Array.from({ length: LIMITS.auth.max * 4 }, (_, i) => request({
      url, address: freshAddress(), bearer: i % 2 ? unprovenBearer(`spray-${i}`) : undefined, staff,
    }));
    expect(allowedOf(tries, LIMITS.auth)).toBe(LIMITS.auth.max);
  });

  it('an account over its cap is refused wherever it calls from and however many tokens it mints', () => {
    const { rateLimit, LIMITS } = limiter;
    const url = freshPath('one-account');
    const exp = liveExp();
    const tries = Array.from({ length: LIMITS.auth.max * 4 }, (_, i) => request({
      url, address: freshAddress(), bearer: hsToken(claimsFor(7000, { exp, iat: exp - 3600 + i, session_id: `s${i}` })),
    }));
    expect(allowedOf(tries, LIMITS.auth)).toBe(LIMITS.auth.max);
    const upper = hsToken({ ...claimsFor(7000, { exp }), sub: accountId(7000).toUpperCase() });
    expect(rateLimit(request({ url, address: freshAddress(), bearer: upper }), LIMITS.auth).ok, 'letter case is not a second account').toBe(false);
  });

  it('a second reading of one signature (a key holding the field separator) is not a second counter', () => {
    const { rateLimit } = limiter;
    const cap = { max: 1, windowMs: 60_000 };
    const url = freshPath('reread');
    const address = freshAddress();
    const sid = '11111111-2222-4333-8444-555555555555';
    const real = signStaffSession({ user_id: accountId(7100), venue_id: 7, role: 'owner', sid });
    // Signed string: "|<account>|7|owner|<ts>|sid:<sid>". The same string is
    // also what these five fields join to, so the signature still matches.
    const reread = { id: `|${accountId(7100)}`, user_id: 7, venue_id: 'owner', role: real.session_ts, session_ts: `sid:${sid}`, sig: real.sig };
    expect(rateLimit(request({ url, address, staffRaw: real }), cap).ok).toBe(true);
    expect(rateLimit(request({ url, address, staffRaw: real }), cap).ok).toBe(false);
    // The re-read session names no usable key, so it is an ordinary caller on
    // its address: it shares that address's one allowance with a signed-out call.
    expect(rateLimit(request({ url, address, staffRaw: reread }), cap).ok).toBe(true);
    expect(rateLimit(request({ url, address }), cap).ok, 'the re-read session was counted on the address, not on a counter of its own').toBe(false);
  });
});

describe('unproven callers are counted exactly as before', () => {
  it('a made-up Bearer per request is stopped by the address ceiling', () => {
    const { LIMITS } = limiter;
    const url = freshPath('spray');
    const address = freshAddress();
    const tries = Array.from({ length: ceilingFor(LIMITS.auth) + 20 }, (_, i) => request({ url, address, bearer: unprovenBearer(`made-up-${i}`) }));
    expect(allowedOf(tries, LIMITS.auth)).toBe(ceilingFor(LIMITS.auth));
  });

  it('a forged account token per request (wrong secret) is stopped by the address ceiling, and one forged token is one token', () => {
    const { LIMITS } = limiter;
    const exp = liveExp();
    const address = freshAddress();
    const url = freshPath('forged');
    const forgedSpray = Array.from({ length: ceilingFor(LIMITS.auth) + 20 }, (_, i) => request({
      url, address, bearer: hsToken(claimsFor(7200 + i, { exp }), { secret: 'another-secret-another-secret-00' }),
    }));
    expect(allowedOf(forgedSpray, LIMITS.auth)).toBe(ceilingFor(LIMITS.auth));
    const one = hsToken(claimsFor(7300, { exp }), { secret: 'another-secret-another-secret-00' });
    const sameToken = Array.from({ length: LIMITS.auth.max * 3 }, () => request({ url: `${url}-one`, address: freshAddress(), bearer: one }));
    expect(allowedOf(sameToken, LIMITS.auth)).toBe(LIMITS.auth.max);
  });

  it('an expired real token is unproven', () => {
    const { LIMITS } = limiter;
    const address = freshAddress();
    const url = freshPath('expired');
    const past = Math.floor(Date.now() / 1000) - 60;
    const tries = Array.from({ length: ceilingFor(LIMITS.auth) + 5 }, (_, i) => request({ url, address, bearer: hsToken(claimsFor(7400, { exp: past - i })) }));
    expect(allowedOf(tries, LIMITS.auth)).toBe(ceilingFor(LIMITS.auth));
  });

  it('a made-up or tampered staff session beside a Bearer earns nothing: token plus address ceiling', () => {
    const { LIMITS } = limiter;
    const address = freshAddress();
    const url = freshPath('forged-staff');
    const signed = signStaffSession({ id: 'staff-real', venue_id: 7, role: 'floor' });
    const tries = Array.from({ length: ceilingFor(LIMITS.auth) + 20 }, (_, i) => request({
      url, address, bearer: unprovenBearer(`forger-${i}`),
      staffRaw: i % 2 ? { id: `made-up-${i}`, venue_id: 7, role: 'owner', session_ts: Date.now(), sig: 'f'.repeat(64) } : { ...signed, id: `swapped-${i}` },
    }));
    expect(allowedOf(tries, LIMITS.auth)).toBe(ceilingFor(LIMITS.auth));
  });

  it('a made-up staff session with no Bearer is counted on the address; a signed-out caller on the address', () => {
    const { LIMITS } = limiter;
    const address = freshAddress();
    const url = freshPath('address');
    const forged = Array.from({ length: LIMITS.auth.max * 2 }, (_, i) => request({ url, address, staffRaw: { id: `made-up-${i}`, venue_id: 7, session_ts: Date.now() } }));
    expect(allowedOf(forged, LIMITS.auth)).toBe(LIMITS.auth.max);
    const other = freshAddress();
    expect(allowedOf(Array.from({ length: LIMITS.auth.max * 2 }, () => request({ url, address: other })), LIMITS.auth)).toBe(LIMITS.auth.max);
  });

  it('a proven caller neither spends nor needs the allowance of others on its address', () => {
    const { rateLimit, LIMITS } = limiter;
    const cap = LIMITS.auth;
    const address = freshAddress();
    const url = freshPath('mixed');
    const exp = liveExp();
    expect(allowedOf(Array.from({ length: cap.max }, () => request({ url, address, bearer: hsToken(claimsFor(7500, { exp })) })), cap)).toBe(cap.max);
    expect(allowedOf(Array.from({ length: cap.max + 1 }, () => request({ url, address })), cap), 'signed-out callers keep their own cap').toBe(cap.max);
    for (let i = 0; i < ceilingFor(cap) + 5; i += 1) rateLimit(request({ url, address, bearer: unprovenBearer(`filler-${i}`) }), cap);
    expect(rateLimit(request({ url, address, bearer: unprovenBearer('one-more') }), cap).ok).toBe(false);
    expect(rateLimit(request({ url, address, bearer: hsToken(claimsFor(7501, { exp })) }), cap).ok).toBe(true);
    expect(rateLimit(request({ url, address, bearer: unprovenBearer('with-staff'), staff: { id: `staff-row-${++serial}`, venue_id: 7, role: 'floor' } }), cap).ok).toBe(true);
  });

  it('applyRateLimit still answers 429 with Retry-After in the same shape for a proven caller over its cap', () => {
    const { applyRateLimit, LIMITS } = limiter;
    const res = () => ({ code: 200, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, on() {} });
    const req = { ...request({ url: freshPath('shape'), address: freshAddress(), bearer: unprovenBearer('shape'), staff: { id: `staff-row-${++serial}`, venue_id: 7, role: 'floor' } }), method: 'GET' };
    for (let i = 0; i < LIMITS.ai.max; i += 1) expect(applyRateLimit(req, res(), LIMITS.ai)).toBe(true);
    const refused = res();
    expect(applyRateLimit(req, refused, LIMITS.ai)).toBe(false);
    expect(refused.code).toBe(429);
    expect(refused.body).toEqual({ success: false, error: 'Too Many Requests', message: 'Rate Limit Exceeded. Please Try Again Later.', retryAfter: Number(refused.headers['Retry-After']) });
    expect(Number(refused.headers['Retry-After'])).toBeGreaterThan(0);
  });
});

describe('what counts as proof of an account', () => {
  it('HS256: only a signed, unexpired token with role authenticated and a UUID sub', () => {
    const good = hsToken(claimsFor(1));
    expect(verifiedAccountId(request({ bearer: good }), NOW)).toBe(accountId(1));
    const [h, , sig] = good.split('.');
    const refused = {
      'made-up text': 'x'.repeat(80),
      'wrong secret': hsToken(claimsFor(1), { secret: 'another-secret-another-secret-00' }),
      'signed with the staff-session secret': hsToken(claimsFor(1), { secret: STAFF_SECRET }),
      expired: hsToken(claimsFor(1, { exp: Math.floor(NOW / 1000) - 5 })),
      'expires this very second': hsToken(claimsFor(1, { exp: Math.floor(NOW / 1000) })),
      'no expiry': hsToken({ sub: accountId(1), role: 'authenticated' }),
      'expiry is not a number': hsToken(claimsFor(1, { exp: 'never' })),
      'algorithm none': hsToken(claimsFor(1), { alg: 'none' }),
      'algorithm HS512': hsToken(claimsFor(1), { alg: 'HS512' }),
      'the anon key': hsToken({ role: 'anon', exp: EXP }),
      'service role': hsToken({ role: 'service_role', exp: EXP }),
      'service role with an account id': hsToken(claimsFor(1, { role: 'service_role' })),
      'account is not an id': hsToken(claimsFor(1, { sub: 'admin' })),
      'payload swapped under a real signature': `${h}.${b64(claimsFor(2))}.${sig}`,
      'two parts': good.split('.').slice(0, 2).join('.'),
      'four parts': `${good}.extra`,
    };
    for (const [why, bearer] of Object.entries(refused)) {
      expect(verifiedAccountId(request({ bearer }), NOW), why).toBe(null);
    }
    expect(verifiedAccountId(request({}), NOW)).toBe(null);
    expect(verifiedAccountId(undefined, NOW)).toBe(null);
    expect(verifiedAccountId({ headers: { authorization: `Basic ${good}` } }, NOW)).toBe(null);
  });

  it('a remembered verdict ends when the token expires, and no secret means no HS256 proof', () => {
    const token = hsToken(claimsFor(3));
    expect(verifiedAccountId(request({ bearer: token }), NOW)).toBe(accountId(3));
    expect(verifiedAccountId(request({ bearer: token }), EXP * 1000 - 1)).toBe(accountId(3));
    expect(verifiedAccountId(request({ bearer: token }), EXP * 1000)).toBe(null);
    delete process.env.SUPABASE_JWT_SECRET;
    expect(verifiedAccountId(request({ bearer: hsToken(claimsFor(4)) }), NOW)).toBe(null);
    process.env.SUPABASE_JWT_SECRET = 'short';
    expect(verifiedAccountId(request({ bearer: hsToken(claimsFor(4), { secret: 'short' }) }), NOW)).toBe(null);
  });

  it('ES256: a token signed by a published key is proof; any other signer is not', () => {
    const real = es256Pair('kid-real');
    const stranger = es256Pair('kid-real'); // same key id, different key
    expect(installSigningKeys({ keys: [real.jwk] })).toBe(1);
    expect(verifiedAccountId(request({ bearer: real.sign(claimsFor(900)) }), NOW)).toBe(accountId(900));
    expect(verifiedAccountId(request({ bearer: stranger.sign(claimsFor(901)) }), NOW), 'a key that is not published').toBe(null);
    expect(verifiedAccountId(request({ bearer: real.sign(claimsFor(902, { exp: Math.floor(NOW / 1000) - 1 })) }), NOW), 'expired').toBe(null);
    expect(verifiedAccountId(request({ bearer: real.sign({ role: 'anon', exp: EXP }) }), NOW), 'no account').toBe(null);
    const [h, , s] = real.sign(claimsFor(903)).split('.');
    expect(verifiedAccountId(request({ bearer: `${h}.${b64(claimsFor(904))}.${s}` }), NOW), 'payload swapped').toBe(null);
    const confused = hsToken(claimsFor(905), { secret: JSON.stringify(real.jwk) });
    expect(verifiedAccountId(request({ bearer: confused }), NOW), 'a public key is never an HMAC secret').toBe(null);
  });

  it('a key set carrying private material, the wrong curve or a malformed key is not installed', () => {
    const pair = es256Pair('kid-private');
    const p384 = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey.export({ format: 'jwk' });
    const rsa = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' });
    const noKid = { ...pair.jwk }; delete noKid.kid;
    expect(installSigningKeys({ keys: [
      pair.privateJwk, { ...p384, kid: 'p384' }, { ...rsa, kid: 'rsa' }, { kty: 'oct', k: b64(SECRET), kid: 'oct' },
      { kty: 'EC', crv: 'P-256', kid: 'bad', x: 'no', y: 'no' }, noKid, null,
    ] })).toBe(0);
    expect(installSigningKeys(null)).toBe(0);
    expect(verifiedAccountId(request({ bearer: pair.sign(claimsFor(910)) }), NOW)).toBe(null);
  });

  it('an unknown key is asked for in the background, at most once a minute, from the configured project, and the request never waits', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture-project.supabase.co/';
    const pair = es256Pair('kid-late');
    const asked = [];
    let release;
    vi.stubGlobal('fetch', (url) => {
      asked.push(String(url));
      return new Promise((done) => { release = () => done({ ok: true, json: async () => ({ keys: [pair.jwk] }) }); });
    });
    const bearer = pair.sign(claimsFor(950));
    expect(verifiedAccountId(request({ bearer }), NOW), 'not proven yet, and not refused').toBe(null);
    expect(verifiedAccountId(request({ bearer }), NOW + 5_000)).toBe(null);
    expect(verifiedAccountId(request({ bearer: es256Pair('kid-other').sign(claimsFor(951)) }), NOW + 59_999)).toBe(null);
    expect(asked).toEqual(['https://fixture-project.supabase.co/auth/v1/.well-known/jwks.json']);
    release();
    await new Promise((done) => setImmediate(done));
    await new Promise((done) => setImmediate(done));
    expect(verifiedAccountId(request({ bearer }), NOW + 6_000)).toBe(accountId(950));
    expect(verifiedAccountId(request({ bearer: es256Pair('kid-other').sign(claimsFor(952)) }), NOW + 60_000)).toBe(null);
    expect(asked.length, 'a still-unknown key is asked for again only after a minute').toBe(2);
  });

  it('nothing is fetched without a usable https project address, and a failed fetch proves nothing', async () => {
    const pair = es256Pair('kid-nowhere');
    const asked = [];
    vi.stubGlobal('fetch', (url) => { asked.push(String(url)); return Promise.reject(new Error('offline')); });
    const bearer = pair.sign(claimsFor(960));
    expect(verifiedAccountId(request({ bearer }), NOW)).toBe(null);
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://plain.example';
    expect(verifiedAccountId(request({ bearer }), NOW + 1)).toBe(null);
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://evil.example/path?x=';
    expect(verifiedAccountId(request({ bearer }), NOW + 2)).toBe(null);
    expect(asked).toEqual([]);
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture-project.supabase.co';
    expect(verifiedAccountId(request({ bearer }), NOW + 3)).toBe(null);
    await new Promise((done) => setImmediate(done));
    expect(asked).toEqual(['https://fixture-project.supabase.co/auth/v1/.well-known/jwks.json']);
    expect(verifiedAccountId(request({ bearer }), NOW + 4)).toBe(null);
  });
});

describe('wiring', () => {
  const source = readFileSync(join(REPO, 'src/lib/apiRateLimit.js'), 'utf8');

  it('the limiter names no project and reads the account only after the signature check', () => {
    expect(source).not.toMatch(/supabase\.co/);
    expect(source).toMatch(/process\.env\.NEXT_PUBLIC_SUPABASE_URL/);
    const body = source.slice(source.indexOf('export function verifiedAccountId'));
    expect(body.indexOf('claims.sub')).toBeGreaterThan(body.indexOf('timingSafeEqual'));
    expect(body.indexOf('claims.sub')).toBeGreaterThan(body.indexOf('crypto.verify('));
  });

  it('no route or library imports the proof helpers from the limiter (335 tests replace it with { applyRateLimit, LIMITS })', () => {
    const offenders = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.next') continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) { walk(path); continue; }
        if (!/\.(js|jsx|mjs|ts|tsx)$/.test(entry.name) || path.endsWith('src/lib/apiRateLimit.js')) continue;
        const text = readFileSync(path, 'utf8');
        if (/apiRateLimit/.test(text) && /\b(verifiedAccountId|installSigningKeys|resetSigningKeysForTest)\b/.test(text)) offenders.push(path.slice(REPO.length + 1));
      }
    };
    walk(join(REPO, 'pages'));
    walk(join(REPO, 'src'));
    expect(offenders).toEqual([]);
  });
});
