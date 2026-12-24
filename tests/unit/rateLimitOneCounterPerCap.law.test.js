/**
 * RATELIMIT-ONE-COUNTER-PER-CAP-1 (2026-12-20) - law test.
 *
 * WHAT STAFF SAW: "Too Many Requests" on a first save (a floor call, a print
 * job, a setting, a clock punch).
 *
 * THE CAUSE: src/lib/apiRateLimit.js named a counter by caller + address. 165
 * routes read at LIMITS.read (120 a minute) and save at LIMITS.write (30 a
 * minute) on ONE address, so both caps shared a single count: a save was
 * refused as soon as reads + saves in the minute passed 30. Screens poll
 * those addresses (floor calls: about 11 reads a minute per device; the print
 * station: 12), every change at the venue triggers a refetch on each of
 * them, and a staff row signed in on three devices was already past 30 on
 * polling alone.
 *
 * HOW IT GOT IN: the write cap was there first; LIMITS.read was added to the
 * GET branch of the same files later (2026-12-10, CMD-J), and nothing in the
 * limiter told two caps on one address apart. cmdj-read-rate-limits.test.js
 * proved the 121st read is refused, never that a save still works after reads.
 *
 * Also pinned here:
 *  - the address is the one the platform saw, never a client-typed leftmost
 *    X-Forwarded-For value;
 *  - the 21 routes that import src/lib/commander/rateLimit.js or
 *    src/lib/home-games/rpcBridge.js are counted on THIS limiter, and the
 *    vendored one (reached through a re-export shim until today) is never run;
 *  - scripts/check-vendor-drift.mjs CHECK E fails on a shim that leads into a
 *    vendor file importing the vendor limiter.
 *
 * Red on the old code: `git stash push -- src/lib/apiRateLimit.js
 * src/lib/commander/rateLimit.js src/lib/home-games/rpcBridge.js
 * scripts/check-vendor-drift.mjs scripts/ci/vendor-local-overrides.json`, run
 * this file, `git stash pop`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { harness, staffHeader, staffRow } from './helpers/w2cHarness';
import { mockRes } from './helpers/memoryDb';
import { resetCmdj } from './helpers/cmdjHarness';

const REPO = resolve(__dirname, '../..');

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

// The vendored limiter, replaced by a recorder. Nothing in Commander may run
// it: a call here is a request counted outside src/lib/apiRateLimit.js.
const vendorLimiter = vi.hoisted(() => ({ calls: [] }));
vi.mock('../../vendor/commander-shared/src/lib/apiRateLimit.js', () => {
  const tier = (max) => ({ max, windowMs: 60_000 });
  const record = (name) => (...args) => {
    vendorLimiter.calls.push(name);
    return name === 'applyRateLimit' ? true : { ok: true, remaining: 1, reset: Date.now() + 1000, headers: {} };
  };
  return {
    rateLimit: record('rateLimit'),
    applyRateLimit: record('applyRateLimit'),
    LIMITS: { ai: tier(5), upload: tier(10), financial: tier(20), auth: tier(10), write: tier(30), read: tier(120), default: tier(60) },
  };
});

const { rateLimit, applyDurableRateLimit, LIMITS } = await import('../../src/lib/apiRateLimit.js');

let serial = 0;
const freshAddress = () => `203.0.113.${(++serial % 250) + 1}`;
const freshPath = (name) => `/api/rlcap-${name}-${++serial}`;

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const jwtFor = (sub) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub })}.sig_${sub}`;

const spend = (req, cap, times) => {
  let last;
  for (let i = 0; i < times; i += 1) last = rateLimit(req, cap);
  return last;
};

beforeEach(() => { vendorLimiter.calls.length = 0; });

describe('one counter per cap', () => {
  const callers = {
    'a signed-out caller': async (url) => ({ url, headers: { 'x-real-ip': freshAddress() } }),
    'a Bearer session': async (url) => ({ url, headers: { 'x-real-ip': freshAddress(), authorization: `Bearer ${jwtFor(`user-${++serial}`)}` } }),
    'a signed staff terminal': async (url) => ({ url, headers: { 'x-real-ip': freshAddress(), ...(await staffHeader(staffRow(`staff-${++serial}`, 7, 'floor'))) } }),
  };

  it.each(Object.keys(callers))('%s: 120 reads leave all 30 saves on the same address', async (kind) => {
    const req = await callers[kind](freshPath('dual'));
    expect(spend(req, LIMITS.read, LIMITS.read.max).ok).toBe(true);
    for (let i = 1; i <= LIMITS.write.max; i += 1) {
      expect(rateLimit(req, LIMITS.write).ok, `save ${i} after 120 reads`).toBe(true);
    }
  });

  it.each(Object.keys(callers))('%s: each cap still refuses at its own limit', async (kind) => {
    const req = await callers[kind](freshPath('own'));
    expect(spend(req, LIMITS.write, LIMITS.write.max).ok).toBe(true);
    const refused = rateLimit(req, LIMITS.write);
    expect(refused.ok).toBe(false);
    expect(refused.retryAfter).toBeGreaterThan(0);
    expect(refused.headers['X-RateLimit-Limit']).toBe('30');
    // The refused save did not touch the read count: exactly 120 reads fit.
    expect(spend(req, LIMITS.read, LIMITS.read.max).ok).toBe(true);
    expect(rateLimit(req, LIMITS.read).ok).toBe(false);
    expect(rateLimit(req, LIMITS.write).ok).toBe(false);
  });

  it('the limit tiers are unchanged', () => {
    expect(LIMITS).toEqual({
      ai: { max: 5, windowMs: 60_000 },
      upload: { max: 10, windowMs: 60_000 },
      financial: { max: 20, windowMs: 60_000 },
      auth: { max: 10, windowMs: 60_000 },
      write: { max: 30, windowMs: 60_000 },
      read: { max: 120, windowMs: 60_000 },
      default: { max: 60, windowMs: 60_000 },
    });
  });
});

describe('the distributed store names its counter by the cap too', () => {
  const env = { url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN };
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [name, value] of [['UPSTASH_REDIS_REST_URL', env.url], ['UPSTASH_REDIS_REST_TOKEN', env.token]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });

  it('a read and a save on one address increment two different keys', async () => {
    process.env.UPSTASH_REDIS_REST_URL = 'http://127.0.0.1:1';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'unit-test-token';
    const keys = [];
    vi.stubGlobal('fetch', async (_url, init) => {
      keys.push(JSON.parse(init.body)[0][1]);
      return { ok: true, json: async () => [{ result: 1 }, { result: 1 }] };
    });
    const req = { url: freshPath('durable'), headers: { 'x-real-ip': freshAddress() } };
    expect(await applyDurableRateLimit(req, mockRes(), LIMITS.read)).toBe(true);
    expect(await applyDurableRateLimit(req, mockRes(), LIMITS.write)).toBe(true);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[0]).toContain('120/60000');
    expect(keys[1]).toContain('30/60000');
  });
});

describe('the address is the one the platform saw', () => {
  it('a new leftmost X-Forwarded-For value per request does not mint a new counter', () => {
    const url = freshPath('spoof');
    const edge = freshAddress();
    let allowed = 0;
    for (let i = 0; i < LIMITS.auth.max * 3; i += 1) {
      if (rateLimit({ url, headers: { 'x-forwarded-for': `10.9.${i}.1, ${edge}` } }, LIMITS.auth).ok) allowed += 1;
    }
    expect(allowed).toBe(LIMITS.auth.max);
  });

  it('x-real-ip wins over anything in X-Forwarded-For', () => {
    const url = freshPath('real-ip');
    const real = freshAddress();
    let allowed = 0;
    for (let i = 0; i < LIMITS.auth.max * 2; i += 1) {
      if (rateLimit({ url, headers: { 'x-real-ip': real, 'x-forwarded-for': `198.51.100.${i}, 198.51.100.${200 - i}` } }, LIMITS.auth).ok) allowed += 1;
    }
    expect(allowed).toBe(LIMITS.auth.max);
  });

  it('a made-up Bearer token per request is stopped by the address ceiling, which a typed address cannot reset', () => {
    const url = freshPath('spray');
    const edge = freshAddress();
    const ceiling = Math.max(LIMITS.auth.max * 4, LIMITS.auth.max + 10); // the ip-guard headroom in apiRateLimit.js
    let allowed = 0;
    for (let i = 0; i < ceiling + 20; i += 1) {
      const req = { url, headers: { authorization: `Bearer made-up-${i}`, 'x-forwarded-for': `10.8.${i}.1, ${edge}` } };
      if (rateLimit(req, LIMITS.auth).ok) allowed += 1;
    }
    expect(allowed).toBe(ceiling);
  });

  it('different platform-seen addresses are still different callers', () => {
    const url = freshPath('two-addresses');
    const cap = { max: 1, windowMs: 60_000 };
    expect(rateLimit({ url, headers: { 'x-forwarded-for': `10.0.0.1, ${freshAddress()}` } }, cap).ok).toBe(true);
    expect(rateLimit({ url, headers: { 'x-forwarded-for': `10.0.0.1, ${freshAddress()}` } }, cap).ok).toBe(true);
  });
});

describe('a real dual-cap route: pages/api/floor-calls.js', () => {
  const VENUE = 7;
  let handler;
  beforeEach(async () => {
    resetCmdj({ commander_staff: [staffRow('floor-1', VENUE, 'floor')], commander_floor_calls: [] });
    ({ default: handler } = await import('../../pages/api/floor-calls.js'));
  });

  const hit = async (method, headers, url) => {
    const res = mockRes();
    await handler({
      method, url, headers, cookies: {},
      query: method === 'GET' ? { venue_id: String(VENUE), status: 'pending' } : {},
      body: method === 'GET' ? undefined : {},
      socket: { remoteAddress: headers['x-real-ip'] },
    }, res);
    return res;
  };

  it('a staff terminal that has polled 120 times can still save, and the 31st save is refused', async () => {
    const url = freshPath('floor-calls');
    const headers = { 'x-real-ip': freshAddress(), ...(await staffHeader(staffRow('floor-1', VENUE, 'floor'))) };

    for (let i = 1; i <= LIMITS.read.max; i += 1) {
      const read = await hit('GET', headers, url);
      expect(read.statusCode, `read ${i}`).toBe(200);
    }
    // An empty body is a validation refusal from the route itself: the request
    // got past the limiter. Under the old limiter this was 429.
    for (let i = 1; i <= LIMITS.write.max; i += 1) {
      const save = await hit('POST', headers, url);
      expect(save.statusCode, `save ${i} after 120 reads`).not.toBe(429);
    }
    const overSave = await hit('POST', headers, url);
    expect(overSave.statusCode).toBe(429);
    expect(overSave.body.error).toBe('Too Many Requests');
    expect(Number(overSave.headers['retry-after'])).toBeGreaterThan(0);

    expect((await hit('GET', headers, url)).statusCode, 'read 121').toBe(429);
  });

  it('the same holds for a caller with no session at all', async () => {
    const url = freshPath('floor-calls-anon');
    const headers = { 'x-real-ip': freshAddress() };
    for (let i = 0; i < LIMITS.read.max; i += 1) await hit('GET', headers, url);
    const save = await hit('POST', headers, url);
    expect(save.statusCode).not.toBe(429);
    expect(save.statusCode).toBe(401);
  });
});

describe('the shim routes are counted on the local limiter', () => {
  it('withRateLimit gives each signed staff terminal behind one address its own allowance', async () => {
    const { withRateLimit } = await import('../../src/lib/commander/rateLimit.js');
    const handler = withRateLimit((_req, res) => res.status(200).json({ success: true }), 'export');
    const address = freshAddress();
    const url = freshPath('exports');
    const terminal = async (id) => ({ method: 'GET', url, headers: { 'x-real-ip': address, ...(await staffHeader(staffRow(id, 7, 'manager'))) }, cookies: {} });
    const one = await terminal(`mgr-${++serial}`);
    const two = await terminal(`mgr-${++serial}`);

    for (let i = 0; i < 5; i += 1) {
      const res = mockRes();
      await handler(one, res);
      expect(res.statusCode).toBe(200);
    }
    const sixth = mockRes();
    await handler(one, sixth);
    expect(sixth.statusCode, 'the export cap is still 5 an hour per terminal').toBe(429);

    const other = mockRes();
    await handler(two, other);
    expect(other.statusCode, 'a second terminal at the same address has its own five').toBe(200);
    expect(vendorLimiter.calls).toEqual([]);
  });

  it('checkMemoryRateLimit and checkRateLimit keep their contract and never run the vendored limiter', async () => {
    const { checkMemoryRateLimit, checkRateLimit } = await import('../../src/lib/commander/rateLimit.js');
    const key = `lead:${freshAddress()}:${++serial}`;
    expect(checkMemoryRateLimit(key, 2, 60_000)).toMatchObject({ allowed: true, remaining: 1 });
    expect(checkMemoryRateLimit(key, 2, 60_000)).toMatchObject({ allowed: true, remaining: 0 });
    const third = checkMemoryRateLimit(key, 2, 60_000);
    expect(third.allowed).toBe(false);
    expect(third.retryAfter).toBeGreaterThan(0);
    expect(checkMemoryRateLimit(`${key}:other`, 2, 60_000).allowed).toBe(true);

    const req = { url: freshPath('category'), headers: { 'x-real-ip': freshAddress() } };
    for (let i = 0; i < LIMITS.auth.max; i += 1) expect((await checkRateLimit(req, 'auth')).allowed).toBe(true);
    expect(await checkRateLimit(req, 'auth')).toMatchObject({ allowed: false, limit: 10, window: 1 });
    expect(vendorLimiter.calls).toEqual([]);
  });

  it('home-games bridgeRequest counts on the local limiter, after the method check, and never passes the limit on', async () => {
    const { bridgeRequest, LIMITS: bridgeLimits } = await import('../../src/lib/home-games/rpcBridge.js');
    expect(bridgeLimits).toEqual(LIMITS);
    const url = freshPath('bridge');
    const req = (method) => ({ method, url, headers: { 'x-real-ip': '203.0.113.251' }, cookies: {} });
    const cap = { max: 2, windowMs: 60_000 };

    // A wrong method is answered 405 and is not counted.
    for (let i = 0; i < 5; i += 1) {
      expect(await bridgeRequest(req('GET'), mockRes(), { method: 'POST', limit: cap })).toMatchObject({ ok: false, status: 405 });
    }
    // Counted, then refused for having no session (the shared bridge's answer).
    expect(await bridgeRequest(req('POST'), mockRes(), { method: 'POST', limit: cap })).toMatchObject({ ok: false, status: 401 });
    expect(await bridgeRequest(req('POST'), mockRes(), { method: 'POST', limit: cap })).toMatchObject({ ok: false, status: 401 });
    const res = mockRes();
    expect(await bridgeRequest(req('POST'), res, { method: 'POST', limit: cap })).toEqual({ ok: false, status: 429, body: null, _alreadyResponded: true });
    expect(res.statusCode).toBe(429);
    expect(vendorLimiter.calls).toEqual([]);
  });
});

describe('scripts/check-vendor-drift.mjs CHECK E', () => {
  const script = join(REPO, 'scripts/check-vendor-drift.mjs');
  const run = (cwd) => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
  const dirs = [];
  afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });

  function fixture(files) {
    const dir = mkdtempSync(join(tmpdir(), 'rlcap-drift-'));
    dirs.push(dir);
    const all = {
      'vendor/commander-shared/package.json': '{"name":"@smarter-poker/commander-shared","type":"module"}\n',
      'vendor/commander-shared/src/lib/apiRateLimit.js': 'export function rateLimit() { return { ok: true }; }\n',
      'vendor/commander-shared/src/lib/commander/rateLimit.js':
        "import { rateLimit } from '../apiRateLimit';\nexport function checkRateLimit(req) { return rateLimit(req); }\n",
      'vendor/commander-shared/src/lib/commander/plain.js': 'export const plain = 1;\n',
      // The one listed exception (VENDOR_LIMITER_STRIPPED), as it is in this repo.
      'vendor/commander-shared/src/lib/home-games/rpcBridge.js':
        "import { applyRateLimit } from '../apiRateLimit';\nexport function bridgeRequest() { return applyRateLimit; }\n",
      'src/lib/home-games/rpcBridge.js':
        "import { bridgeRequest as shared } from '@smarter-poker/commander-shared/lib/home-games/rpcBridge';\nexport const bridgeRequest = (...a) => shared(...a);\n",
      'pages/api/leads.js': "import { checkRateLimit } from '../../src/lib/commander/rateLimit';\nexport default checkRateLimit;\n",
      ...files,
    };
    for (const [rel, text] of Object.entries(all)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    return dir;
  }

  it('fails on a re-export shim that leads into a vendor file importing the vendor limiter', () => {
    const out = run(fixture({
      'src/lib/commander/rateLimit.js': "export * from '@smarter-poker/commander-shared/lib/commander/rateLimit';\n",
    }));
    expect(out.status).toBe(1);
    expect(out.stderr).toContain('Import leads into the VENDOR rate limiter');
    expect(out.stderr).toContain('src/lib/commander/rateLimit.js:1');
    expect(out.stderr).toContain('vendor/commander-shared/src/lib/commander/rateLimit.js -> vendor/commander-shared/src/lib/apiRateLimit.js');
  });

  it('fails on a page that imports such a vendor file directly, and on the bare vendor limiter', () => {
    const out = run(fixture({
      'pages/api/direct.js': "import { checkRateLimit } from '@smarter-poker/commander-shared/lib/commander/rateLimit';\nexport default checkRateLimit;\n",
      'pages/api/bare.js': "const load = () => import('@smarter-poker/commander-shared/lib/apiRateLimit');\nexport default load;\n",
    }));
    expect(out.status).toBe(1);
    expect(out.stderr).toContain('pages/api/direct.js:1');
    expect(out.stderr).toContain('pages/api/bare.js:1');
  });

  it('passes when the file carries its own logic on the local limiter, and for vendor files that do not reach it', () => {
    const out = run(fixture({
      'src/lib/apiRateLimit.js': 'export function rateLimit() { return { ok: true }; }\n',
      'src/lib/commander/rateLimit.js':
        "import { rateLimit } from '../apiRateLimit';\nexport function checkRateLimit(req) { return rateLimit(req); }\n",
      'src/lib/commander/plain.js': "export * from '@smarter-poker/commander-shared/lib/commander/plain';\n",
      'scripts/ci/vendor-local-overrides.json': JSON.stringify({ overrides: ['src/lib/apiRateLimit.js', 'src/lib/commander/rateLimit.js', 'src/lib/home-games/rpcBridge.js'] }),
    }));
    expect(out.stderr).toBe('');
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('CHECK E ok');
  });

  it('passes on this repository', () => {
    const out = run(REPO);
    expect(out.stderr).toBe('');
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('CHECK E ok');
  });
});
