/**
 * HOMEGAMES-JOIN-CODE-GUESS-1 (2026-12-21) - law test.
 *
 * WHAT COULD HAPPEN: /api/home-games/join/[code] tells a caller whether a
 * 6-character club code exists (404 for a wrong one). Its only count was the
 * in-memory limiter, which starts at zero on every new server instance, so
 * codes could be guessed past the cap by reaching new instances.
 *
 * THE RULE: wrong codes are counted in Postgres (fn_rate_limit_hit, the
 * counter the staff PIN budget uses), per platform-seen address for the
 * signed-out GET and per verified account for the signed-in POST. Over the
 * cap the caller is refused (429 + Retry-After) for every code, right ones
 * included. A lookup that finds a club is never counted. A counter that
 * cannot be read refuses (503).
 *
 * The in-memory limiter is replaced below by one that always allows: that is
 * what a caller who lands on a new instance every time gets. Every refusal in
 * this file therefore comes from the durable counter.
 *
 * Red on the old code: copy pages/api/home-games/join/[code].js aside,
 * `git checkout -- "pages/api/home-games/join/[code].js"`, run this file,
 * copy it back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { harness, installPinLimiter } from './helpers/w2cHarness';
import { mockRes } from './helpers/memoryDb';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: { max: 120, windowMs: 60_000 }, write: { max: 30, windowMs: 60_000 } },
}));
vi.mock('../../src/lib/home-games/rpcBridge', () => ({ getUserScopedClient: () => harness.client() }));

const { default: handler } = await import('../../pages/api/home-games/join/[code].js');
const budget = await import('../../src/lib/home-games/joinCodeGuessBudget.js').catch(() => ({}));
const TIERS = budget.JOIN_CODE_MISS_TIERS || [{ max: 30, lockoutMinutes: 15 }, { max: 200, lockoutMinutes: 720 }];
const [SHORT, DAY] = TIERS;

const START = Date.UTC(2026, 11, 21, 18, 0, 0);
const MINUTE = 60_000;
const RIGHT = 'ABC123';
const NOT_FOUND = { error: 'Club Not Found. Check The Code And Try Again.' };
const ANN = '00000000-0000-4000-8000-0000000000a1';
const BOB = '00000000-0000-4000-8000-0000000000b2';

let db;
let limiter;
let serial = 0;
const freshAddress = () => `203.0.113.${(++serial % 250) + 1}`;
const wrongCode = () => `ZZ${String(++serial).padStart(4, '0')}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  db = harness.reset({
    commander_home_groups: [{ id: 'group-1', name: 'Friday Game', club_code: RIGHT, invite_code: 'INVITE99', is_active: true, is_private: true, settings: {} }],
    commander_home_members: [],
  });
  db.users['token-ann'] = { id: ANN };
  db.users['token-bob'] = { id: BOB };
  db.rpcHandlers.join_home_group = () => ({ data: { success: true, status: 'approved', member_id: 'member-1' }, error: null });
  limiter = installPinLimiter(db);
});
afterEach(() => { vi.useRealTimers(); });

async function lookup(code, { address, forwarded } = {}) {
  const res = mockRes();
  await handler({
    method: 'GET', query: { code }, url: `/api/home-games/join/${code}`, cookies: {},
    headers: { ...(address ? { 'x-real-ip': address } : {}), ...(forwarded ? { 'x-forwarded-for': forwarded } : {}) },
    socket: { remoteAddress: '192.0.2.1' },
  }, res);
  return res;
}
async function join(code, token, { address = '198.51.100.7' } = {}) {
  const res = mockRes();
  await handler({
    method: 'POST', query: { code }, url: `/api/home-games/join/${code}`, cookies: {}, body: {},
    headers: { 'x-real-ip': address, authorization: `Bearer ${token}` },
    socket: { remoteAddress: '192.0.2.1' },
  }, res);
  return res;
}
const hits = () => db.rpcCalls.filter((c) => c.fn === 'fn_rate_limit_hit');

describe('signed-out lookups (GET) are counted per address, in Postgres', () => {
  it('the cap is far above an honest person and far below guessing', () => {
    expect(SHORT.max).toBe(30);
    expect(DAY.max).toBe(200);
    expect(SHORT.max).toBeGreaterThanOrEqual(20); // a handful of typos, several times over
    expect(DAY.max / 36 ** 6).toBeLessThan(1e-6); // a day of guessing covers under a millionth of the codes
  });

  it('wrong codes get the usual 404 up to the cap, then 429 with Retry-After, whatever instance answers', async () => {
    const address = freshAddress();
    for (let i = 1; i <= SHORT.max; i += 1) {
      const res = await lookup(wrongCode(), { address });
      expect(res.statusCode, `wrong code ${i} of ${SHORT.max}`).toBe(404);
      expect(res.body).toEqual(NOT_FOUND);
    }
    const refused = await lookup(wrongCode(), { address });
    expect(refused.statusCode).toBe(429);
    expect(refused.body).toEqual({ error: 'Too Many Attempts. Try Again In A Few Minutes.', retryAfter: SHORT.lockoutMinutes * 60 });
    expect(refused.headers['retry-after']).toBe(String(SHORT.lockoutMinutes * 60));
    expect((await lookup(wrongCode(), { address })).statusCode).toBe(429);
  });

  it('a locked address learns nothing about a right code; another address is unaffected', async () => {
    const address = freshAddress();
    for (let i = 0; i <= SHORT.max; i += 1) await lookup(wrongCode(), { address });
    const locked = await lookup(RIGHT, { address });
    expect(locked.statusCode).toBe(429);
    expect(locked.body.group).toBeUndefined();
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    const other = await lookup(RIGHT, { address: freshAddress() });
    expect(other.statusCode).toBe(200);
    expect(other.body.group.name).toBe('Friday Game');
  });

  it('the lock ends on its own, and the short window forgets old typos', async () => {
    const address = freshAddress();
    for (let i = 0; i <= SHORT.max; i += 1) await lookup(wrongCode(), { address });
    expect((await lookup(RIGHT, { address })).statusCode).toBe(429);
    vi.setSystemTime(START + SHORT.lockoutMinutes * MINUTE + 1000);
    expect((await lookup(RIGHT, { address })).statusCode).toBe(200);
    expect((await lookup(wrongCode(), { address })).statusCode).toBe(404);
  });

  it('a lookup that finds a club is never counted', async () => {
    const address = freshAddress();
    for (let i = 0; i < 150; i += 1) expect((await lookup(RIGHT, { address })).statusCode).toBe(200);
    expect(hits()).toEqual([]);
    for (let i = 0; i < SHORT.max; i += 1) expect((await lookup(wrongCode(), { address })).statusCode).toBe(404);
  });

  it('a malformed code is refused before any lookup and is not counted', async () => {
    const res = await lookup('!!!', { address: freshAddress() });
    expect(res.statusCode).toBe(400);
    expect(db.rpcCalls).toEqual([]);
  });

  it('the count follows the address the platform saw, never a typed X-Forwarded-For', async () => {
    const edge = freshAddress();
    let notFound = 0;
    for (let i = 0; i < SHORT.max + 20; i += 1) {
      const res = await lookup(wrongCode(), { forwarded: `10.9.${i}.1, ${edge}` });
      if (res.statusCode === 404) notFound += 1;
    }
    expect(notFound).toBe(SHORT.max);
    expect(new Set(hits().map((c) => c.args.p_identifier))).toEqual(new Set([`ip:${edge}`]));
    expect(new Set(hits().map((c) => c.args.p_identifier_type))).toEqual(new Set(['ip']));
  });

  it('one address gets at most the day cap of wrong answers in a day, however it paces itself', async () => {
    const address = freshAddress();
    let notFound = 0;
    let last;
    for (let step = 0; step < 24 * 6 && notFound <= DAY.max + 5; step += 1) {
      vi.setSystemTime(START + step * 10 * MINUTE + step); // a new short window each time
      for (let i = 0; i < SHORT.max; i += 1) {
        last = await lookup(wrongCode(), { address });
        if (last.statusCode === 404) notFound += 1;
      }
    }
    expect(notFound).toBe(DAY.max);
    expect(last.statusCode).toBe(429);
    expect((await lookup(RIGHT, { address })).statusCode).toBe(429);
  });

  it('a counter that cannot be read refuses: no 404 for a wrong code, no club for a right one', async () => {
    const address = freshAddress();
    limiter.down = true;
    for (const code of [wrongCode(), RIGHT]) {
      const res = await lookup(code, { address });
      expect(res.statusCode).toBe(503);
      expect(res.body).toEqual({ error: 'Club Lookup Is Temporarily Unavailable. Try Again Shortly.' });
      expect(res.headers['retry-after']).toBe('30');
    }
    limiter.down = false;
    // A counter that answers nothing at all is not "allowed" either.
    db.rpcHandlers.fn_rate_limit_hit = () => ({ data: null, error: null });
    expect((await lookup(wrongCode(), { address })).statusCode).toBe(503);
    db.rpcHandlers.fn_rate_limit_blocked = () => ({ data: 'soon', error: null });
    expect((await lookup(RIGHT, { address })).statusCode).toBe(503);
  });
});

describe('signed-in joins (POST) are counted per verified account', () => {
  it('signing in is not a way around the cap, and the account is locked wherever it calls from', async () => {
    for (let i = 1; i <= SHORT.max; i += 1) {
      const res = await join(wrongCode(), 'token-ann', { address: freshAddress() });
      expect(res.statusCode, `wrong code ${i}`).toBe(404);
      expect(res.body).toEqual(NOT_FOUND);
    }
    const refused = await join(wrongCode(), 'token-ann', { address: freshAddress() });
    expect(refused.statusCode).toBe(429);
    expect(refused.headers['retry-after']).toBe(String(SHORT.lockoutMinutes * 60));
    const right = await join(RIGHT, 'token-ann', { address: freshAddress() });
    expect(right.statusCode).toBe(429);
    expect(db.rpcCalls.some((c) => c.fn === 'join_home_group')).toBe(false);
    expect(new Set(hits().map((c) => `${c.args.p_identifier}|${c.args.p_identifier_type}`))).toEqual(new Set([`user:${ANN}|user`]));
  });

  it("one account's wrong codes never lock another account on the same address (the World Hub relays every join from its own address)", async () => {
    const hub = '198.51.100.200';
    for (let i = 0; i <= SHORT.max; i += 1) await join(wrongCode(), 'token-ann', { address: hub });
    expect((await join(RIGHT, 'token-ann', { address: hub })).statusCode).toBe(429);
    expect((await join(wrongCode(), 'token-bob', { address: hub })).statusCode).toBe(404);
    const joined = await join(RIGHT, 'token-bob', { address: hub });
    expect(joined.statusCode).toBe(200);
    expect(joined.body.status).toBe('approved');
    expect((await lookup(RIGHT, { address: hub })).statusCode, 'and it does not lock signed-out lookups from that address').toBe(200);
  });

  it('a counter that cannot be read refuses the join', async () => {
    limiter.down = true;
    expect((await join(wrongCode(), 'token-bob')).statusCode).toBe(503);
    const right = await join(RIGHT, 'token-bob');
    expect(right.statusCode).toBe(503);
    expect(db.rpcCalls.some((c) => c.fn === 'join_home_group')).toBe(false);
  });

  it('a signed-out POST is still refused before any lookup', async () => {
    const res = mockRes();
    await handler({ method: 'POST', query: { code: RIGHT }, url: '/api/home-games/join/x', cookies: {}, headers: { 'x-real-ip': freshAddress() }, body: {} }, res);
    expect(res.statusCode).toBe(401);
    expect(db.rpcCalls).toEqual([]);
  });
});

describe('wiring', () => {
  const route = readFileSync(resolve(__dirname, '../../pages/api/home-games/join/[code].js'), 'utf8');
  const lib = readFileSync(resolve(__dirname, '../../src/lib/home-games/joinCodeGuessBudget.js'), 'utf8');

  it('both code lookups in the route pass through the budget before they answer', () => {
    expect(route.match(/\.or\(`club_code\.eq\./g)).toHaveLength(2);
    expect(route.match(/await joinCodeLookupAllowed\(/g)).toHaveLength(2);
    expect(route).not.toMatch(/if \((groupError|error) \|\| !group\)/);
  });

  it('the budget reuses the existing durable counter and the shared address rule', () => {
    expect(lib).toMatch(/from '\.\.\/trustedClientAddress'/);
    expect(lib).toMatch(/rpc\('fn_rate_limit_hit'/);
    expect(lib).toMatch(/rpc\('fn_rate_limit_blocked'/);
    expect(lib).not.toMatch(/x-forwarded-for|x-real-ip/i);
  });
});
