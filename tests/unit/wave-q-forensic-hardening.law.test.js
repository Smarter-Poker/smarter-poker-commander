/**
 * Wave Q — Forensic Deep-Audit & Repo-Wide Anti-Regression Hardening Law Suite (2026-12-02)
 *
 * Permanent Vitest law & unit test suite ensuring NONE of the Wave Q root-cause defects
 * discovered across Club Commander API routes, player/tablet surfaces, and offline sync
 * can ever regress:
 *
 *  - LAW Q.1 — Zero Bare `req.body` Destructuring Across ALL `pages/api/**` Routes:
 *      Walks every `.js` file in `pages/api/**`, strips comments, and enforces zero
 *      single-line or multi-line `const { ... } = req.body;` without `|| {}` / `?? {}`.
 *  - LAW Q.2 — Every API Route Enforces `try/catch` AND Explicit `req.method` Validation:
 *      Walks every `.js` file in `pages/api/**`, verifies `try {` and `req.method` presence,
 *      and explicitly exercises `pages/api/download.js` rejecting `POST` with `405` and
 *      verifies `pages/api/admin/pin-logout.js` wraps its handler in `try/catch`.
 *  - LAW Q.3 — Real Persistence & Zero Fake Local Success on Waitlist Companion & Table Tablet:
 *      Behaviorally unit-tests `pages/api/waitlist/[id]/self-action.js` with mocked Supabase
 *      (`405` non-POST, `400` invalid UUID / missing `venue_id`, `403` venue mismatch, `404`
 *      missing entry, `409` terminal status, `on_my_way` DB persistence with `hold_minutes: 10`,
 *      `pass` DB persistence preserving staff `call_count`, and `409 MAX_PASSES_REACHED` on 3rd pass),
 *      plus static contract locks on `pages/commander/waitlist/status/[id].js`,
 *      `pages/commander/tablet/[tableNumber].js`, and `TableConciergeQueuePanel.jsx`.
 *  - LAW Q.4 — Zero Dead `/api/commander/offline/*` URLs & Verified Offline Route Map:
 *      Verifies every route in `OFFLINE_ACTION_ROUTE_MAP` resolves to a real `pages/api/**` file,
 *      `resolveOfflineActionUrl` returns `null` for unknown unmapped actions, `enqueueIdbMutation`
 *      refuses to persist dead URLs, `flushOfflineQueue` drains IndexedDB mutations via
 *      `listIdbMutations` / `removeIdbMutation`, and `offlineQueue.js` has zero
 *      `/api/commander/offline/` strings.
 *  - LAW Q.5 — Repo-Wide Structural Hygiene Guards Across All Commander Pages & Components:
 *      Walks every file in `pages/commander/**` and `src/components/commander/**` and enforces
 *      zero uncleaned `setInterval`, zero uncleaned `addEventListener`, zero no-op
 *      `onClick={() => {}}` handlers, zero empty uncommented `catch {}` blocks, and 100%
 *      resolution of every static literal `/api/commander/...` URL to a real `pages/api/**` route.
 *
 * Changelog: docs/changelog/2026-12-02-commander-wave-q-forensic-root-cause-hardening.md
 */
process.env.COMMANDER_STAFF_SESSION_SECRET = process.env.COMMANDER_STAFF_SESSION_SECRET || 'unit-test-staff-session-secret-0123456789abcdef';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { readFile as readFileAsync } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { scanApiHygieneFile } from '../../scripts/scan-api-hygiene.mjs';
import {
  OFFLINE_ACTION_ROUTE_MAP,
  resolveOfflineActionUrl,
  enqueueIdbMutation,
  listIdbMutations,
  removeIdbMutation,
  flushOfflineQueue,
  clearOfflineQueue,
} from '../../src/lib/commander/offlineQueue.js';

import { signWaitlistSelfToken } from '../../src/lib/commander/auth';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const API_DIR = join(ROOT, 'pages', 'api');

function walkFiles(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(src) {
  return src
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

const ALL_API_JS_FILES = walkFiles(API_DIR, ['.js']).sort();
const ALL_API_ROUTE_REL_FILES = walkFiles(API_DIR, ['.js', '.ts'])
  .map((f) => relative(API_DIR, f).split(sep).join('/'))
  .sort();
const ALL_API_ROUTE_REL_SET = new Set(ALL_API_ROUTE_REL_FILES);

const PARSED_DYNAMIC_API_ROUTES = ALL_API_ROUTE_REL_FILES
  .filter((af) => af.includes('['))
  .map((af) => {
    const noExt = af.replace(/\.(js|ts)$/, '');
    const routeSegs = noExt.split('/');
    if (routeSegs[routeSegs.length - 1] === 'index') routeSegs.pop();
    const catchAllIdx = routeSegs.findIndex((s) => s.startsWith('[...'));
    return { af, routeSegs, catchAllIdx };
  });

const ALL_COMMANDER_UI_FILES = [
  ...walkFiles(join(ROOT, 'pages', 'commander'), ['.js', '.jsx', '.ts', '.tsx']),
  ...walkFiles(join(ROOT, 'src', 'components', 'commander'), ['.js', '.jsx', '.ts', '.tsx']),
].sort();

const FILE_CACHE = new Map();

function cacheFileContent(fullPath, raw) {
  const entry = {
    rel: relative(ROOT, fullPath),
    raw,
    clean: stripComments(raw),
  };
  FILE_CACHE.set(fullPath, entry);
  return entry;
}

function getFileEntry(fullPath) {
  const cached = FILE_CACHE.get(fullPath);
  if (cached) return cached;
  return cacheFileContent(fullPath, readFileSync(fullPath, 'utf8'));
}

const read = (relPath) => getFileEntry(join(ROOT, relPath)).raw;
const readClean = (relPath) => getFileEntry(join(ROOT, relPath)).clean;

beforeAll(async () => {
  const uniquePaths = Array.from(
    new Set([
      ...ALL_API_JS_FILES,
      ...ALL_COMMANDER_UI_FILES,
      join(ROOT, 'pages/api/admin/pin-logout.js'),
      join(ROOT, 'pages/api/waitlist/[id]/self-action.js'),
      join(ROOT, 'src/components/commander/floor/TableConciergeQueuePanel.jsx'),
      join(ROOT, 'src/lib/commander/offlineQueue.js'),
    ])
  ).filter((p) => !FILE_CACHE.has(p) && existsSync(p));

  const BATCH_SIZE = 64;
  for (let i = 0; i < uniquePaths.length; i += BATCH_SIZE) {
    const slice = uniquePaths.slice(i, i + BATCH_SIZE);
    const contents = await Promise.all(slice.map((p) => readFileAsync(p, 'utf8')));
    for (let j = 0; j < slice.length; j += 1) {
      cacheFileContent(slice[j], contents[j]);
    }
  }
});

const RESOLVED_API_URL_CACHE = new Map();

/**
 * Resolves an `/api/commander/...` or `/api/...` URL path to a real file in `pages/api/**`,
 * honoring Next.js's static-first precedence and `/api/commander/:path* -> /api/:path*` rewrite.
 */
function resolveApiUrlToFile(apiUrl, { staticOnly = false } = {}) {
  const clean = String(apiUrl || '').split('?')[0].replace(/\/+$/, '');
  const cacheKey = `${staticOnly ? '1' : '0'}:${clean}`;
  if (RESOLVED_API_URL_CACHE.has(cacheKey)) {
    return RESOLVED_API_URL_CACHE.get(cacheKey);
  }

  const candidates = [];
  if (clean.startsWith('/api/commander/')) {
    candidates.push(clean.replace(/^\/api\/commander\//, ''));
    candidates.push(clean.replace(/^\/api\//, ''));
  } else if (clean.startsWith('/api/')) {
    candidates.push(clean.replace(/^\/api\//, ''));
  } else {
    RESOLVED_API_URL_CACHE.set(cacheKey, null);
    return null;
  }

  // 1. Exact static route match (file or index file)
  for (const rel of candidates) {
    for (const suffix of ['.js', '.ts', '/index.js', '/index.ts']) {
      const target = `${rel}${suffix}`;
      if (ALL_API_ROUTE_REL_SET.has(target)) {
        const found = `pages/api/${target}`;
        RESOLVED_API_URL_CACHE.set(cacheKey, found);
        return found;
      }
    }
  }

  if (staticOnly) {
    RESOLVED_API_URL_CACHE.set(cacheKey, null);
    return null;
  }

  // 2. Dynamic `[param]` and catch-all `[...slug]` segment match
  for (const rel of candidates) {
    const segs = rel.split('/').filter(Boolean);
    for (const { af, routeSegs, catchAllIdx } of PARSED_DYNAMIC_API_ROUTES) {
      if (catchAllIdx !== -1) {
        const prefixMatches = routeSegs
          .slice(0, catchAllIdx)
          .every((rs, idx) => rs === segs[idx] || (rs.startsWith('[') && rs.endsWith(']')));
        if (segs.length >= catchAllIdx && prefixMatches) {
          const found = `pages/api/${af}`;
          RESOLVED_API_URL_CACHE.set(cacheKey, found);
          return found;
        }
        continue;
      }

      if (routeSegs.length !== segs.length) continue;
      const matches = routeSegs.every(
        (rs, idx) => rs === segs[idx] || (rs.startsWith('[') && rs.endsWith(']'))
      );
      if (matches) {
        const found = `pages/api/${af}`;
        RESOLVED_API_URL_CACHE.set(cacheKey, found);
        return found;
      }
    }
  }

  RESOLVED_API_URL_CACHE.set(cacheKey, null);
  return null;
}

// ── Shared mock infrastructure for API handler behavioral tests ──
const mockState = {
  ops: [],
  tables: {},
};

function makeQueryBuilder(tableName) {
  const ctx = {
    table: tableName,
    op: 'select',
    filters: [],
    payload: null,
    selectCols: null,
  };

  const resolve = async () => {
    mockState.ops.push({
      table: ctx.table,
      op: ctx.op,
      filters: [...ctx.filters],
      payload: ctx.payload ? { ...ctx.payload } : null,
      selectCols: ctx.selectCols,
    });
    const handler = mockState.tables[tableName];
    if (typeof handler === 'function') return handler(ctx);
    return { data: null, error: null };
  };

  const builder = {
    select(cols) {
      ctx.selectCols = cols;
      return builder;
    },
    update(payload) {
      ctx.op = 'update';
      ctx.payload = payload;
      return builder;
    },
    insert(payload) {
      ctx.op = 'insert';
      ctx.payload = payload;
      return builder;
    },
    delete() {
      ctx.op = 'delete';
      return builder;
    },
    is(col, val) { ctx.filters.push(['is', col, val]); return builder; },
    neq(col, val) { ctx.filters.push(['neq', col, val]); return builder; },
    limit() { return builder; },
    eq(col, val) {
      ctx.filters.push(['eq', col, val]);
      return builder;
    },
    maybeSingle() {
      return resolve();
    },
    single() {
      return resolve();
    },
    then(onFulfilled, onRejected) {
      return resolve().then(onFulfilled, onRejected);
    },
  };

  return builder;
}

const mockSupabaseClient = {
  from: (tableName) => makeQueryBuilder(tableName),
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => mockSupabaseClient,
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { write: {}, read: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

function mockRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    headersSent: false,
    redirectedTo: null,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
    redirect(code, url) {
      this.statusCode = code;
      this.redirectedTo = url;
      this.headersSent = true;
      return this;
    },
  };
}

beforeEach(() => {
  mockState.ops = [];
  mockState.tables = {};
});

// ═════════════════════════════════════════════════════════════════════════════
// LAW Q.1 — Zero Bare `req.body` Destructuring Across ALL `pages/api/**` Routes
// ═════════════════════════════════════════════════════════════════════════════
describe('LAW Q.1 — Zero Bare req.body Destructuring Across ALL pages/api/** Routes', () => {
  // Matches single-line or multi-line `const { ... } = req.body;` (with up to 1 level of
  // nested destructuring braces) that lacks a null/undefined guard (`|| {}` or `?? {}`).
  const BARE_CONST_REQ_BODY_RE =
    /\bconst\s*\{(?:[^{};]|\{[^{};]*\})*\}\s*=\s*req\.body\b(?!\s*(?:\|\||\?\?))/g;

  it('has ZERO single-line or multi-line bare `const { ... } = req.body` across every pages/api/**/*.js route', () => {
    expect(ALL_API_JS_FILES.length).toBeGreaterThan(200);
    const violations = [];

    for (const fullPath of ALL_API_JS_FILES) {
      const { rel, clean } = getFileEntry(fullPath);
      for (const m of clean.matchAll(BARE_CONST_REQ_BODY_RE)) {
        violations.push(`${rel}: ${m[0].replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }

    expect(
      violations,
      `Found bare req.body destructuring without || {} or ?? {} guard:\n${violations.join('\n')}`
    ).toEqual([]);
  });

  it('spot-checks Wave Q2 & Q3 hardened routes for safe `req.body || {}` guards', () => {
    const hardenedRoutes = [
      'pages/api/dealer/hand-count.js',
      'pages/api/home-games/groups/[id]/subscribe.js',
      'pages/api/tournaments/[id]/balance-execute.js',
      'pages/api/tournaments/[id]/clock.js',
      'pages/api/tournaments/[id]/payout.js',
      'pages/api/waitlist/public-join.js',
      'pages/api/freerolls/index.js',
      'pages/api/venues/[id]/reviews.js',
    ];

    for (const rel of hardenedRoutes) {
      const clean = readClean(rel);
      expect(clean, `${rel} must guard req.body with || {} or ?? {}`).toMatch(/req\.body\s*(?:\|\||\?\?)\s*\{\}/);
      expect([...clean.matchAll(BARE_CONST_REQ_BODY_RE)], `${rel} must have zero bare req.body`).toEqual([]);
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// LAW Q.2 — Every API Route Enforces `try/catch` AND Explicit `req.method` Check
// ═════════════════════════════════════════════════════════════════════════════
describe('LAW Q.2 — Every API Route Enforces try/catch AND Explicit req.method Validation', () => {
  it('every pages/api/**/*.js route contains `try {` and validates `req.method`', () => {
    const missingTry = [];
    const missingMethod = [];

    for (const fullPath of ALL_API_JS_FILES) {
      const { rel, clean } = getFileEntry(fullPath);
      if (!/\btry\s*\{/.test(clean)) missingTry.push(rel);
      if (!/\breq\.method\b/.test(clean)) missingMethod.push(rel);
    }

    expect(missingTry, `API routes missing try/catch: ${missingTry.join(', ')}`).toEqual([]);
    expect(missingMethod, `API routes missing req.method check: ${missingMethod.join(', ')}`).toEqual([]);
  });

  it('pages/api/download.js explicitly rejects POST requests with HTTP 405 and Allow: GET, HEAD', async () => {
    const { default: downloadHandler } = await import('../../pages/api/download.js');
    const res = mockRes();
    await downloadHandler(
      { method: 'POST', query: { platform: 'mac-dmg' }, headers: {}, socket: {} },
      res
    );

    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toEqual(['GET', 'HEAD']);
    expect(res.body?.success).toBe(false);
    expect(res.body?.error?.code).toBe('METHOD_NOT_ALLOWED');
  });

  it('pages/api/admin/pin-logout.js wraps its handler in try/catch with reportApiError and no-store cache control', () => {
    const src = readClean('pages/api/admin/pin-logout.js');
    expect(src).toMatch(/\btry\s*\{/);
    expect(src).toMatch(/\bcatch\s*\(/);
    expect(src).toContain('reportApiError');
    expect(src).toMatch(/req\.method\s*!==\s*['"]POST['"]/);
    expect(src).toMatch(/setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// LAW Q.3 — Real Persistence & Zero Fake Local Success (Waitlist & Tablet)
// ═════════════════════════════════════════════════════════════════════════════
describe('LAW Q.3 — Real Persistence & Zero Fake Local Success on Waitlist Companion & Table Tablet', () => {
  const VALID_UUID = '11111111-2222-4333-8444-555555555555';
// Capability the holder's own status link carries (required since 2026-12-06).
const SELF_KEY = signWaitlistSelfToken(VALID_UUID);

  it('POST /api/waitlist/[id]/self-action rejects non-POST (405), invalid UUID (400), invalid/mismatched venue_id (400/403), and seated entry (409)', async () => {
    const { default: handler } = await import('../../pages/api/waitlist/[id]/self-action.js');

    // 1. Non-POST -> 405
    const resGet = mockRes();
    await handler({ method: 'GET', query: { id: VALID_UUID }, body: {} }, resGet);
    expect(resGet.statusCode).toBe(405);
    expect(resGet.headers['cache-control']).toBe('private, no-store');
    expect(resGet.headers.allow).toBe('POST');
    expect(resGet.body?.error?.code).toBe('METHOD_NOT_ALLOWED');

    // 2. Invalid UUID -> 400
    const resBadUuid = mockRes();
    await handler(
      { method: 'POST', query: { id: 'not-a-valid-uuid' }, body: { venue_id: 100, action: 'on_my_way' } },
      resBadUuid
    );
    expect(resBadUuid.statusCode).toBe(400);
    expect(resBadUuid.body?.error?.code).toBe('VALIDATION_ERROR');

    // 3. Missing / invalid venue_id -> 400
    const resNoVenue = mockRes();
    await handler(
      { method: 'POST', query: { id: VALID_UUID }, body: { action: 'on_my_way' } },
      resNoVenue
    );
    expect(resNoVenue.statusCode).toBe(400);
    expect(resNoVenue.body?.error?.code).toBe('VALIDATION_ERROR');

    // 4. Mismatched venue_id -> 403
    mockState.tables.commander_waitlist = () => ({
      data: {
        id: VALID_UUID,
        venue_id: 999,
        status: 'waiting',
        checked_in_at: null,
        call_count: 0,
        notes: null,
      },
      error: null,
    });
    const resMismatch = mockRes();
    await handler(
      { method: 'POST', query: { id: VALID_UUID }, body: { venue_id: 100, action: 'on_my_way', k: SELF_KEY } },
      resMismatch
    );
    expect(resMismatch.statusCode).toBe(403);
    expect(resMismatch.body?.error?.code).toBe('FORBIDDEN');

    // 5. Already seated entry -> 409
    mockState.ops = [];
    mockState.tables.commander_waitlist = () => ({
      data: {
        id: VALID_UUID,
        venue_id: 100,
        status: 'seated',
        checked_in_at: null,
        call_count: 0,
        notes: null,
      },
      error: null,
    });
    const resSeated = mockRes();
    await handler(
      { method: 'POST', query: { id: VALID_UUID }, body: { venue_id: 100, action: 'on_my_way', k: SELF_KEY } },
      resSeated
    );
    expect(resSeated.statusCode).toBe(409);
    expect(resSeated.body?.error?.code).toBe('INVALID_STATUS');
    expect(mockState.ops.filter((op) => op.op === 'update')).toHaveLength(0);
  });

  it('extends the stored remote deadline once without recording an arrival', async () => {
    const { default: handler } = await import('../../pages/api/waitlist/[id]/self-action.js');
    const hold = Date.now() + 120000;
    const entry = { id: VALID_UUID, venue_id: 100, status: 'waiting', signup_method: 'phone', checked_in_at: null,
      hold_expires_at: new Date(hold).toISOString(), arrival_extension_used: false };
    mockState.tables.commander_waitlist = ctx => {
      if (ctx.op === 'update') Object.assign(entry, ctx.payload);
      return { data: { ...entry }, error: null };
    };
    const request = () => ({ method: 'POST', query: { id: VALID_UUID }, body: { venue_id: 100, action: 'on_my_way', k: SELF_KEY } });
    const res = mockRes();
    await handler(request(), res);
    expect(res.statusCode).toBe(200);
    expect(entry.hold_expires_at).toBe(new Date(hold + 15 * 60000).toISOString());
    expect(entry.checked_in_at).toBeNull();
    expect(entry.arrival_extension_used).toBe(true);
    const repeat = mockRes();
    await handler(request(), repeat);
    expect(repeat.statusCode).toBe(409);
    expect(mockState.ops.filter(op => op.op === 'update')).toHaveLength(1);
  });

  it('POST /api/waitlist/[id]/self-action `pass` returns a called player to waiting without incrementing staff calls and rejects a 3rd self-pass with 409 MAX_PASSES_REACHED', async () => {
    const { default: handler } = await import('../../pages/api/waitlist/[id]/self-action.js');

    // First pass: called -> waiting, staff call_count stays 4
    mockState.tables.commander_waitlist = (ctx) => {
      if (ctx.op === 'select') {
        return {
          data: {
            id: VALID_UUID,
            venue_id: 100,
            status: 'called',
            checked_in_at: null,
            call_count: 4,
            notes: '',
          },
          error: null,
        };
      }
      if (ctx.op === 'update') {
        return {
          data: {
            id: VALID_UUID,
            venue_id: 100,
            status: ctx.payload.status,
            checked_in_at: null,
            call_count: 4,
            notes: ctx.payload.notes,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    };

    const resPass1 = mockRes();
    await handler(
      { method: 'POST', query: { id: VALID_UUID }, body: { venue_id: 100, action: 'pass', k: SELF_KEY } },
      resPass1
    );

    expect(resPass1.statusCode).toBe(200);
    expect(resPass1.body?.success).toBe(true);
    expect(resPass1.body?.data?.action).toBe('pass');
    expect(resPass1.body?.data?.status).toBe('waiting');
    expect(resPass1.body?.data?.call_count).toBe(4);

    const updateOps = mockState.ops.filter((op) => op.table === 'commander_waitlist' && op.op === 'update');
    expect(updateOps).toHaveLength(1);
    expect(updateOps[0].payload.status).toBe('waiting');
    expect(updateOps[0].payload).not.toHaveProperty('call_count');
    expect(updateOps[0].payload.notes).toContain('[Player Self-Pass]');

    // 3rd self-pass attempt (already at 2 passes) -> 409 MAX_PASSES_REACHED
    mockState.ops = [];
    mockState.tables.commander_waitlist = () => ({
      data: {
        id: VALID_UUID,
        venue_id: 100,
        status: 'called',
        checked_in_at: null,
        call_count: 2,
        notes: '[Player Self-Pass] [Player Self-Pass]',
      },
      error: null,
    });

    const resPass3 = mockRes();
    await handler(
      { method: 'POST', query: { id: VALID_UUID }, body: { venue_id: 100, action: 'pass', k: SELF_KEY } },
      resPass3
    );

    expect(resPass3.statusCode).toBe(409);
    expect(resPass3.body?.success).toBe(false);
    expect(resPass3.body?.error?.code).toBe('MAX_PASSES_REACHED');
    expect(mockState.ops.filter((op) => op.op === 'update')).toHaveLength(0);

    for (const row of [{ status: 'waiting' }, { status: 'called', last_called_at: '2026-12-10T21:30:00Z' }]) {
      mockState.tables.commander_waitlist = () => ({ data: { id: VALID_UUID, venue_id: 100, notes: '', call_count: 1, ...row }, error: null });
      const stale = mockRes();
      await handler({ method: 'POST', query: { id: VALID_UUID }, body: {
        venue_id: 100, action: 'pass', k: SELF_KEY, last_called_at: '2026-12-10T20:00:00Z',
      } }, stale);
      expect(stale.statusCode).toBe(409);
      expect(mockState.ops.filter(op => op.op === 'update')).toHaveLength(0);
    }

    // Confirm zero API hygiene findings on the new route
    expect(scanApiHygieneFile(read('pages/api/waitlist/[id]/self-action.js'))).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });
  });

  it('pages/commander/waitlist/status/[id].js calls self-action API and NEVER fakes local success', () => {
    const src = read('pages/commander/waitlist/status/[id].js');
    expect(src).toContain('/api/commander/waitlist/${id}/self-action');
    expect(src).toContain("action: 'extend'");
    expect(src).not.toContain("action: 'on_my_way'"); // a second write must never mark a remote player as physically present
    expect(src).toContain("action: 'pass'");
    expect(src).not.toContain('Hold Timer Started Locally');
    expect(src).not.toContain('Pass Request Noted');
    expect(src).toContain("if (!res.ok || json.success !== true)");
  });

  it('pages/commander/tablet/[tableNumber].js attaches dual auth via buildTabletAuthHeaders, checks res.ok, reverts optimistic house rules, and NEVER prints Enabled Locally', () => {
    const src = read('pages/commander/tablet/[tableNumber].js');
    expect(src).toMatch(/function\s+buildTabletAuthHeaders\s*\(/);
    expect(src).toContain("headers['x-staff-session']");
    expect(src).toContain('headers.Authorization = `Bearer ${token}`');

    // Must use buildTabletAuthHeaders on both tables/house-rules and hand-for-hand
    const h4hStart = src.indexOf('const fetchHandForHand');
    const h4hEnd = src.indexOf('const submitServiceRequest');
    const h4hBlock = src.slice(h4hStart, h4hEnd);
    expect(h4hBlock).toContain('buildTabletAuthHeaders');
    expect(h4hBlock).toContain('/hand-for-hand');
    expect(h4hBlock).toMatch(/if\s*\(\s*!res\.ok\s*\|\|\s*!json\?\.success\s*\)/);

    const houseStart = src.indexOf('const toggleHouseRule');
    const houseEnd = src.indexOf('const handlePrintSeatSlip');
    const houseBlock = src.slice(houseStart, houseEnd);
    expect(houseBlock).toContain('buildTabletAuthHeaders');
    expect(houseBlock).toContain('/api/commander/tables/house-rules');
    expect(houseBlock).toMatch(/if\s*\(\s*!res\.ok\s*\|\|\s*!json\?\.success\s*\)/);
    expect(houseBlock).toContain('setHouseRules(prevRules)');
    expect(src).not.toContain('Enabled Locally');
  });

  it('src/components/commander/floor/TableConciergeQueuePanel.jsx ALWAYS uses commanderFetch for PATCH (never unauthenticated fetch fallback)', () => {
    const src = read('src/components/commander/floor/TableConciergeQueuePanel.jsx');
    const patchStart = src.indexOf('const handleUpdateStatus');
    const patchEnd = src.indexOf('const orderedRequests');
    const patchBlock = src.slice(patchStart, patchEnd);

    expect(patchBlock).toContain("method: 'PATCH'");
    expect(patchBlock).toContain("commanderFetch('/api/commander/player/table-concierge'");
    expect(patchBlock).not.toMatch(/\bstaffSess\s*\?\s*commanderFetch/);
    expect(patchBlock).not.toMatch(/(?<![a-zA-Z0-9_])fetch\s*\(\s*['"]\/api\/commander\/player\/table-concierge/);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// LAW Q.4 — Zero Dead `/api/commander/offline/*` URLs & Verified Offline Route Map
// ═════════════════════════════════════════════════════════════════════════════
describe('LAW Q.4 — Zero Dead /api/commander/offline/* URLs & Verified Offline Route Map', () => {
  it('every route in OFFLINE_ACTION_ROUTE_MAP resolves to an actual existing pages/api/** file', () => {
    const entries = Object.entries(OFFLINE_ACTION_ROUTE_MAP);
    expect(entries.length).toBeGreaterThanOrEqual(8);

    const unresolved = [];
    for (const [actionType, routeUrl] of entries) {
      expect(routeUrl.startsWith('/api/commander/')).toBe(true);
      expect(routeUrl).not.toContain('/api/commander/offline/');
      const resolvedFile = resolveApiUrlToFile(routeUrl, { staticOnly: true });
      if (!resolvedFile) {
        unresolved.push(`${actionType} -> ${routeUrl}`);
      }
    }

    expect(
      unresolved,
      `OFFLINE_ACTION_ROUTE_MAP contains routes with no matching pages/api file: ${unresolved.join(', ')}`
    ).toEqual([]);
  });

  it('resolveOfflineActionUrl returns null for unknown action without explicit URL and enqueueIdbMutation refuses dead routes', async () => {
    clearOfflineQueue();

    expect(resolveOfflineActionUrl('waitlist_join')).toBe('/api/commander/waitlist');
    expect(resolveOfflineActionUrl('WAITLIST_JOIN')).toBe('/api/commander/waitlist');
    expect(resolveOfflineActionUrl('unknown_custom_action', '/api/commander/tables/house-rules')).toBe(
      '/api/commander/tables/house-rules'
    );
    expect(resolveOfflineActionUrl('completely_unknown_action')).toBeNull();
    expect(resolveOfflineActionUrl('completely_unknown_action', 'not-an-api-url')).toBeNull();

    const rejected = await enqueueIdbMutation({
      id: 'dead-route-test',
      action_type: 'completely_unknown_action',
      body: { test: true },
    });
    expect(rejected).toBeNull();
    expect(await listIdbMutations()).toEqual([]);

    // Enqueue a valid mapped action and verify flushOfflineQueue drains IndexedDB via removeIdbMutation
    const accepted = await enqueueIdbMutation({
      id: 'valid-idb-drain-test',
      action_type: 'waitlist_join',
      body: { player_name: 'Offline Queue Drain Test' },
    });
    expect(accepted).not.toBeNull();
    expect(accepted.url).toBe('/api/commander/waitlist');

    const fetched = [];
    const mockFetch = vi.fn(async (url, init) => {
      fetched.push({ url, init });
      return { ok: true, status: 200 };
    });

    const flushResult = await flushOfflineQueue(mockFetch);
    expect(flushResult).toEqual({ flushed: 1, failed: 0, held: 0, signInRequired: false, remaining: 0 });
    expect(fetched).toHaveLength(1);
    expect(fetched[0].url).toBe('/api/commander/waitlist');
    expect(fetched[0].init.headers['X-Idempotency-Key']).toBe('valid-idb-drain-test');
    expect(await listIdbMutations()).toEqual([]);

    clearOfflineQueue();
  });

  it('src/lib/commander/offlineQueue.js contains ZERO /api/commander/offline/ strings and flushOfflineQueue drains IndexedDB', () => {
    const src = read('src/lib/commander/offlineQueue.js');
    expect(src).not.toContain('/api/commander/offline/');

    const flushStart = src.indexOf('export async function flushOfflineQueue');
    expect(flushStart).toBeGreaterThan(-1);
    const flushBody = src.slice(flushStart);
    expect(flushBody).toContain('listIdbMutations()');
    expect(flushBody).toContain('removeIdbMutation(');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// LAW Q.5 — Repo-Wide Structural Hygiene Guards Across Commander Pages & Components
// ═════════════════════════════════════════════════════════════════════════════
describe('LAW Q.5 — Repo-Wide Structural Hygiene Guards Across All Commander Pages & Components', () => {
  it('ZERO setInterval( without clearInterval( across all pages/commander/** and src/components/commander/**', () => {
    expect(ALL_COMMANDER_UI_FILES.length).toBeGreaterThan(150);
    const leaks = [];

    for (const fullPath of ALL_COMMANDER_UI_FILES) {
      const { rel, clean } = getFileEntry(fullPath);
      if (/\bsetInterval\s*\(/.test(clean) && !/\bclearInterval\s*\(/.test(clean)) {
        leaks.push(rel);
      }
    }

    expect(leaks, `Uncleaned setInterval without clearInterval: ${leaks.join(', ')}`).toEqual([]);
  });

  it('ZERO addEventListener( without removeEventListener( across all pages/commander/** and src/components/commander/**', () => {
    const leaks = [];

    for (const fullPath of ALL_COMMANDER_UI_FILES) {
      const { rel, clean } = getFileEntry(fullPath);
      if (/\baddEventListener\s*\(/.test(clean) && !/\bremoveEventListener\s*\(/.test(clean)) {
        leaks.push(rel);
      }
    }

    expect(leaks, `Uncleaned addEventListener without removeEventListener: ${leaks.join(', ')}`).toEqual([]);
  });

  it('ZERO no-op onClick={() => {}} handlers and ZERO uncommented empty catch {} blocks across all Commander UI files', () => {
    const noopClicks = [];
    const emptyCatches = [];
    const NOOP_CLICK_RE = /onClick=\{\s*\(\s*\)\s*=>\s*\{\s*\}\s*\}/;
    const EMPTY_CATCH_RE = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;

    for (const fullPath of ALL_COMMANDER_UI_FILES) {
      const { rel, raw, clean } = getFileEntry(fullPath);

      if (NOOP_CLICK_RE.test(clean)) {
        noopClicks.push(rel);
      }
      // Check raw source so intentional `catch { /* comment */ }` blocks are allowed while
      // bare uncommented `catch {}` / `catch (e) {}` blocks are caught.
      for (const m of raw.matchAll(EMPTY_CATCH_RE)) {
        emptyCatches.push(`${rel}: ${m[0]}`);
      }
    }

    expect(noopClicks, `No-op onClick handlers found: ${noopClicks.join(', ')}`).toEqual([]);
    expect(emptyCatches, `Uncommented empty catch blocks found: ${emptyCatches.join(', ')}`).toEqual([]);
  });

  it('EVERY static literal /api/commander/... URL across all Commander pages & components resolves to an actual existing pages/api/** route file', () => {
    const STATIC_COMMANDER_URL_RE = /['"](\/api\/commander\/[a-zA-Z0-9/_-]+)(?:\?[^'"]*)?['"]/g;
    const deadUrls = [];
    let checkedCount = 0;

    for (const fullPath of ALL_COMMANDER_UI_FILES) {
      const { rel, clean } = getFileEntry(fullPath);
      for (const m of clean.matchAll(STATIC_COMMANDER_URL_RE)) {
        checkedCount += 1;
        const urlPath = m[1];
        if (!resolveApiUrlToFile(urlPath)) {
          deadUrls.push(`${rel} -> ${urlPath}`);
        }
      }
    }

    expect(checkedCount).toBeGreaterThan(100);
    expect(
      deadUrls,
      `Static /api/commander/... URLs with no matching pages/api/** file:\n${deadUrls.join('\n')}`
    ).toEqual([]);
  });
});
