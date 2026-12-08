/**
 * LAW (2026-12-08, F3.11 finished): no server code builds its database client
 * with "service-role key, or else the anon key".
 *
 * About 335 API routes did. With the service key missing every server query
 * ran as the public anon role: reads came back empty or row-filtered and the
 * route reported "not found" or "invalid" instead of a server fault. They now
 * call requireServiceRoleKey (src/lib/commander/serviceRoleKey.js) at call
 * time, which logs and throws.
 *
 * Two proofs:
 *   1. source: the fallback expression appears nowhere under pages/api or
 *      src/lib, and no route hands the shared client a bare (possibly
 *      undefined) service key, because that client substitutes the anon key;
 *   2. execution: every route under pages/api is imported and called with the
 *      service key ABSENT and an anon key present. Importing must not throw
 *      (the CI build starts with no secrets), and no client may be built with
 *      the anon key except by the files that name it explicitly to verify a
 *      caller's own token.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const ANON = 'law-test-public-anon-key';

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(js|jsx|mjs|ts)$/.test(name)) out.push(full);
  }
  return out;
}
const API_FILES = walk(join(ROOT, 'pages', 'api'));
const LIB_FILES = walk(join(ROOT, 'src', 'lib'));
const rel = (f) => relative(ROOT, f).split('\\').join('/');

// Files that build a client with the anon key ON PURPOSE: it is used only to
// verify the caller's own bearer token (auth.getUser), never to read tables.
const EXPLICIT_ANON = new Set([
  'pages/api/waitlist/arrive.js',
  'pages/api/waitlist/public-join.js',
  'pages/api/waitlist/[id].js',
]);

describe('source: the fallback is gone', () => {
  const FALLBACK = /SERVICE_ROLE_KEY\s*\|\|[^;\n]*ANON_KEY/;
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('no file under pages/api or src/lib falls back from the service-role key to the anon key', () => {
    const offenders = [...API_FILES, ...LIB_FILES].filter((f) => FALLBACK.test(stripComments(readFileSync(f, 'utf8')))).map(rel);
    expect(offenders).toEqual([]);
  });

  it('no route hands the shared client a bare process.env service key (that client substitutes the anon key)', () => {
    const BARE = /createClient\([^)]*process\.env\.SUPABASE_SERVICE_ROLE_KEY[^)]*\)/;
    const offenders = API_FILES.filter((f) => BARE.test(stripComments(readFileSync(f, 'utf8')))).map(rel);
    expect(offenders).toEqual([]);
  });

  it('the scan really reads the tree (a broken walk must not read as clean)', () => {
    expect(API_FILES.length).toBeGreaterThan(300);
    expect(API_FILES.filter((f) => readFileSync(f, 'utf8').includes('requireServiceRoleKey(')).length).toBeGreaterThan(300);
    expect(FALLBACK.test('const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;')).toBe(true);
  });
});

// ── execution ────────────────────────────────────────────────────────────────
const built = [];
function fakeClient(key) {
  const result = { data: null, error: null, count: 0 };
  const builder = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (ok, bad) => Promise.resolve(result).then(ok, bad);
      return () => builder;
    },
    apply() { return builder; },
  });
  return {
    __key: key,
    from: () => builder,
    rpc: () => builder,
    channel: () => ({ send: async () => 'ok', subscribe: () => ({}), unsubscribe: async () => {} }),
    removeChannel: async () => {},
    storage: { from: () => builder },
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: 'no session' } }),
      admin: new Proxy({}, { get: () => async () => result }),
    },
  };
}
// Where a client was built: the first stack frame outside this test file.
function originOf(stack) {
  for (const line of String(stack || '').split('\n').slice(1)) {
    if (line.includes('w2c-no-anon-fallback.law.test')) continue;
    const m = line.match(/\(?((?:\/|[A-Za-z]:\\)[^():]+):\d+:\d+\)?\s*$/);
    if (m) return rel(m[1]);
  }
  return 'unknown';
}
const record = () => (_url, key) => { built.push({ key, file: current.file, origin: originOf(new Error().stack) }); return fakeClient(key); };
const current = { file: '' };
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: (...a) => record()(...a) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: (...a) => record()(...a) }));
// Guards and limiters wave every call through, so each handler runs on to the
// point where it builds its database client. That point is what is under test.
vi.mock('../../src/lib/apiRateLimit', async (orig) => ({ ...(await orig()), applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/rateLimit', async (orig) => ({ ...(await orig()), checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/auth', async (orig) => {
  const real = await orig();
  const staff = { id: 'law-staff', user_id: 'law-user', linked_user_id: 'law-user', venue_id: 1, role: 'owner', is_active: true, permissions: {} };
  const user = { id: 'law-user', email: 'law@example.invalid' };
  return {
    ...real,
    getUser: async () => user,
    guardUser: async () => user,
    requireAuth: async () => user,
    requireStaff: async () => staff,
    requireManager: async () => staff,
    requireFloor: async () => staff,
    verifyStaffSession: async () => ({ staff }),
    verifyManagerSession: async () => ({ staff }),
    guardStaff: async () => staff,
    guardManager: async () => staff,
    guardWriteStaff: async () => staff,
    guardOwnerStaff: async () => staff,
    guardOwner: async () => staff,
  };
});
vi.mock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));

function fakeRes() {
  const res = {
    statusCode: 200, headersSent: false, headers: {},
    setHeader(k, v) { res.headers[k] = v; return res; }, getHeader(k) { return res.headers[k]; }, removeHeader() {},
    status(c) { res.statusCode = c; return res; },
    json() { res.headersSent = true; return res; }, send() { res.headersSent = true; return res; },
    end() { res.headersSent = true; return res; }, redirect() { res.headersSent = true; return res; },
    write() { return true; }, flushHeaders() {}, on() { return res; },
  };
  return res;
}

describe('execution: with no service key, no route reads the database as the anon role', () => {
  const saved = {};
  const KEYS = ['SUPABASE_SERVICE_ROLE_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_URL', 'COMMANDER_STAFF_SESSION_SECRET', 'SUPABASE_JWT_SECRET'];
  const outcome = { importFailures: [], called: 0 };

  beforeAll(async () => {
    for (const k of KEYS) saved[k] = process.env[k];
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_JWT_SECRET;
    delete process.env.COMMANDER_STAFF_SESSION_SECRET;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});

    for (const file of API_FILES.filter((f) => f.endsWith('.js'))) {
      current.file = rel(file);
      let mod;
      try {
        mod = await import(/* @vite-ignore */ file);
      } catch (e) {
        outcome.importFailures.push(`${current.file}: ${String(e && e.message).split('\n')[0]}`);
        continue;
      }
      if (typeof mod.default !== 'function') continue;
      for (const method of ['GET', 'POST']) {
        const req = {
          method, url: '/', headers: { 'x-forwarded-for': '203.0.113.50', host: 'localhost' }, cookies: {}, socket: { remoteAddress: '203.0.113.50' },
          query: { id: 'x', venueId: '1', venue_id: '1', deviceId: 'd', handId: 'h', gameId: 'g', tournamentId: 't', path: ['a'] },
          body: method === 'POST' ? { venue_id: 1 } : undefined,
          on() { return req; },
        };
        try {
          await Promise.race([
            Promise.resolve(mod.default(req, fakeRes())),
            new Promise((resolve) => setTimeout(resolve, 1500)),
          ]);
        } catch { /* a thrown ServiceRoleKeyMissingError is the loud failure this law asks for */ }
        outcome.called += 1;
      }
    }
    current.file = '';
  }, 300000);

  afterAll(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    vi.restoreAllMocks();
  });

  it('every route module imports with no secrets (the CI build starts that way)', () => {
    expect(outcome.importFailures).toEqual([]);
    expect(outcome.called).toBeGreaterThan(600);
  });

  // The vendored shared package (vendor/commander-shared/src, edited upstream
  // only) still has the fallback in the files named here. They are debt that
  // may only shrink: a new vendored offender fails this law.
  const KNOWN_VENDOR_DEBT = new Set([
    'vendor/commander-shared/src/lib/commander/errorMonitoring.js',
    'vendor/commander-shared/src/lib/commander/audit.js',
    'vendor/commander-shared/src/lib/commander/auth.js',
    'vendor/commander-shared/src/lib/commander/tournamentAutoBreak.js',
    'vendor/commander-shared/src/lib/home-games/rpcBridge.js',
    'vendor/commander-shared/src/lib/supabaseServerClient.js',
  ]);
  const ours = (b) => !b.origin.startsWith('vendor/');

  it('the only clients this repository builds with the anon key belong to the files that name it explicitly', () => {
    const anonUsers = [...new Set(built.filter((b) => ours(b) && b.key === ANON).map((b) => b.origin))].filter((f) => !EXPLICIT_ANON.has(f));
    expect(anonUsers).toEqual([]);
  });

  it('no client this repository builds has a missing key', () => {
    const missing = [...new Set(built.filter((b) => ours(b) && !b.key).map((b) => b.origin))];
    expect(missing).toEqual([]);
  });

  it('vendored code that still builds a client without the service key is the known list only', () => {
    const vendored = [...new Set(built.filter((b) => !ours(b) && (!b.key || b.key === ANON)).map((b) => b.origin))];
    expect(vendored.filter((f) => !KNOWN_VENDOR_DEBT.has(f))).toEqual([]);
  });

  it('the sweep saw real clients being refused or built (it is not vacuous)', () => {
    expect(built.some((b) => EXPLICIT_ANON.has(b.origin))).toBe(true);
  });
});
