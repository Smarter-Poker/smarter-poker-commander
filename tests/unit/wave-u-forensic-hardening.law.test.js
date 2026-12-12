/**
 * Wave U — Forensic Audit Root-Cause Hardening & Permanent Anti-Regression Law Suite (2026-12-03)
 *
 * Permanently locks down every defect uncovered and root-cause-fixed across
 * Club Commander Waves R–T and legacy staff/session endpoints:
 *
 *  - LAW U.1 — `Permissions-Policy` in `next.config.js` MUST allow `(self)` for every
 *      browser capability invoked by client code (`geolocation`, `camera`, `serial`, `usb`).
 *  - LAW U.2 — Public embed board `/commander/displays/embed` MUST receive exactly one
 *      CSP header permitting cross-origin framing (`frame-ancestors 'self' https: http:`),
 *      while non-embed `/commander/*` routes retain strict `frame-ancestors`.
 *  - LAW U.3 — Zero undefined `AuditActions.*` references (e.g. `STAFF_CREATE` / `STAFF_DELETE`)
 *      and zero 1-argument `logAction({...})` calls across `pages/api/**` and `src/**`.
 *  - LAW U.4 — Zero `.single()` calls and zero bare `const|let|var { ... } = req.body;`
 *      destructuring across ALL `pages/api/**` routes.
 *  - LAW U.5 — `launch-interest` rolls back newly created game and returns HTTP 500 if
 *      marking the table `in_use` fails (no orphaned running game / silent 200).
 *  - LAW U.6 — `regulatory-packet` fails closed with HTTP 500 on core DB errors (never
 *      emits a fake $0 ZIP) and queries real venue W-2G tournament payouts.
 *  - LAW U.7 — `dealers/rotation` enforces cross-venue dealer isolation even when
 *      `dealer_name` is also provided alongside a foreign `dealer_id`.
 *  - LAW U.8 — `mystery-bounty` enforces atomic SQL CAS (`updated_at`) returning HTTP 409
 *      on concurrent draw race conditions.
 *  - LAW U.9 — `analytics/room-intelligence` fails closed with HTTP 500 when core floor
 *      table queries fail (never returns fabricated 0% operational metrics).
 *  - LAW U.10 — `DistributionHealthCard` never renders dead `href="#"` external links.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { AuditActions } from '../../src/lib/commander/audit.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const require = createRequire(import.meta.url);

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function walkFiles(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next', '.git'].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, exts, out);
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function stripComments(src) {
  return src
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

function nextSourceMatchesPath(sourcePattern, pathname) {
  if (sourcePattern === pathname) return true;
  if (sourcePattern === '/api/:path*') return pathname.startsWith('/api/');
  if (sourcePattern === '/commander/displays/embed/:path*') {
    return pathname.startsWith('/commander/displays/embed/');
  }
  // Convert Next.js path pattern `:param(regex)` / `:param*` to RegExp
  let regexStr = sourcePattern
    .replace(/:([A-Za-z0-9_]+)\(([^)]*(?:\([^)]*\)[^)]*)*)\)/g, '($2)')
    .replace(/:([A-Za-z0-9_]+)\*/g, '.*')
    .replace(/:([A-Za-z0-9_]+)/g, '[^/]+');
  return new RegExp(`^${regexStr}$`).test(pathname);
}

function createMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    headers,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return headers[String(k).toLowerCase()];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('Wave U — Security Headers & Browser Capability Contracts (next.config.js)', () => {
  it('LAW U.1: Permissions-Policy allows (self) for every browser hardware/sensor API used in client code', async () => {
    const nextConfig = require('../../next.config.js');
    const rules = await nextConfig.headers();
    const clientFiles = [
      ...walkFiles(join(ROOT, 'pages', 'commander'), ['.js', '.jsx']),
      ...walkFiles(join(ROOT, 'src', 'components', 'commander'), ['.js', '.jsx']),
      ...walkFiles(join(ROOT, 'src', 'lib', 'commander'), ['.js', '.jsx']),
    ];
    const allClientSrc = clientFiles.map((f) => readFileSync(f, 'utf8')).join('\n');

    const capabilityChecks = [
      { apiPattern: /navigator\.geolocation\b/, directive: 'geolocation' },
      { apiPattern: /navigator\.mediaDevices\b/, directive: 'camera' },
      { apiPattern: /navigator\.serial\b/, directive: 'serial' },
      { apiPattern: /navigator\.usb\b/, directive: 'usb' },
    ];

    const pageRules = rules.filter((r) => r.source.startsWith('/commander'));
    expect(pageRules.length).toBeGreaterThan(0);

    for (const { apiPattern, directive } of capabilityChecks) {
      if (!apiPattern.test(allClientSrc)) continue;
      for (const rule of pageRules) {
        const pp = rule.headers.find((h) => h.key.toLowerCase() === 'permissions-policy');
        expect(pp, `Rule ${rule.source} must define Permissions-Policy`).toBeTruthy();
        expect(
          pp.value,
          `Rule ${rule.source} must NOT disable ${directive}=() while client code uses it`
        ).not.toMatch(new RegExp(`\\b${directive}=\\(\\s*\\)`));
        expect(
          pp.value,
          `Rule ${rule.source} must grant ${directive}=(self)`
        ).toMatch(new RegExp(`\\b${directive}=\\([^)]*self[^)]*\\)`));
      }
    }
  });

  it('LAW U.2: /commander/displays/embed receives exactly one embed-safe CSP; other /commander routes keep strict frame-ancestors', async () => {
    const nextConfig = require('../../next.config.js');
    const rules = await nextConfig.headers();

    const matchedCsp = (pathname) =>
      rules
        .filter((r) => nextSourceMatchesPath(r.source, pathname))
        .flatMap((r) => r.headers.filter((h) => h.key.toLowerCase() === 'content-security-policy'))
        .map((h) => h.value);

    const embedCsps = matchedCsp('/commander/displays/embed');
    expect(embedCsps.length, '/commander/displays/embed must match exactly ONE CSP rule (never intersect with strict rule)').toBe(1);
    expect(embedCsps[0]).toContain("frame-ancestors 'self' https: http:");

    for (const strictRoute of ['/commander', '/commander/dashboard', '/commander/login', '/commander/waitlist/status/123', '/commander/displays/tables']) {
      const csps = matchedCsp(strictRoute);
      expect(csps.length, `${strictRoute} must match exactly ONE CSP rule`).toBe(1);
      expect(csps[0], `${strictRoute} must keep strict frame-ancestors`).toContain(
        "frame-ancestors 'self' https://smarter.poker https://*.smarter.poker"
      );
    }
  });
});

describe('Wave U — Repo-Wide Audit & API Hygiene Laws', () => {
  it('LAW U.3: every AuditActions.<KEY> exists and every logAction() uses the 2-argument (auditAction, params) signature', () => {
    const validKeys = new Set(Object.keys(AuditActions));
    const files = [
      ...walkFiles(join(ROOT, 'pages', 'api'), ['.js', '.ts']),
      ...walkFiles(join(ROOT, 'src'), ['.js', '.jsx', '.ts', '.tsx']),
    ];

    const invalidKeys = [];
    const badArityCalls = [];

    for (const file of files) {
      const rel = relative(ROOT, file).split(sep).join('/');
      const src = stripComments(readFileSync(file, 'utf8'));

      for (const m of src.matchAll(/\bAuditActions\.([A-Z0-9_]+)\b/g)) {
        if (!validKeys.has(m[1])) {
          invalidKeys.push(`${rel}: AuditActions.${m[1]}`);
        }
      }

      // Parse balanced first argument of every logAction(...) call to ensure 2-arg (auditAction, params) signature
      for (const m of src.matchAll(/\blogAction\s*\(/g)) {
        let idx = m.index + m[0].length;
        while (idx < src.length && /\s/.test(src[idx])) idx += 1;
        if (src[idx] !== '{') continue;
        let depth = 0;
        const start = idx;
        for (; idx < src.length; idx += 1) {
          const ch = src[idx];
          if (ch === '{') depth += 1;
          else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
              idx += 1;
              break;
            }
          }
        }
        const firstArg = src.slice(start, idx);
        while (idx < src.length && /\s/.test(src[idx])) idx += 1;
        const nextChar = src[idx];
        if (nextChar !== ',' || /\b(venueId|entityType|entityId)\b/.test(firstArg)) {
          badArityCalls.push(`${rel}: single-arg or malformed first arg in logAction(...)`);
        }
      }
    }

    expect(invalidKeys, 'Undefined AuditActions keys crash handlers at runtime').toEqual([]);
    expect(badArityCalls, 'logAction must be called as logAction({ action, category }, { venueId, staffId, ... })').toEqual([]);
  });

  it('LAW U.4: zero .single() calls and zero bare const|let|var { ... } = req.body; across ALL pages/api/**', () => {
    const apiFiles = walkFiles(join(ROOT, 'pages', 'api'), ['.js', '.ts']);
    const singleHits = [];
    const bareBodyHits = [];

    for (const file of apiFiles) {
      const rel = relative(ROOT, file).split(sep).join('/');
      const src = stripComments(readFileSync(file, 'utf8'));

      if (/\.single\(\s*\)/.test(src)) {
        singleHits.push(rel);
      }
      if (/\b(?:const|let|var)\s+\{[^}]+\}\s*=\s*req\.body\s*;/.test(src)) {
        bareBodyHits.push(rel);
      }
    }

    expect(singleHits, 'Use .maybeSingle() instead of .single() in all API routes').toEqual([]);
    expect(bareBodyHits, 'Guard req.body with (req.body && typeof req.body === "object" ? req.body : {}) or req.body || {}').toEqual([]);
  });

  it('LAW U.10: DistributionHealthCard never renders dead href="#" external links', () => {
    const src = read('src/components/commander/DistributionHealthCard.jsx');
    expect(src).not.toMatch(/href=\{[^}]*\|\|\s*['"]#['"]\}/);
  });
});

describe('Wave U — Behavioral Verification Of Hard-Coded Root-Cause Fixes', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('LAW U.5: an atomic launch rejection never starts a second game or calls the waitlist separately', async () => {
    const fakeSupabase = {
      rpc: vi.fn(async () => ({ error: { code: 'XX000', message: 'table update failed' } })),
      from: vi.fn(() => { throw new Error('Unexpected separate write'); }),
    };
    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => fakeSupabase }));
    vi.doMock('../../src/lib/commander/auth', () => ({ guardManager: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }), guardStaff: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }) }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
    vi.doMock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null) }));
    vi.doMock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn(async () => ({ published: false })) }));

    const { default: handler } = await import('../../pages/api/games/launch-interest.js');
    const req = {
      method: 'POST',
      headers: {},
      body: { table_id: 'tbl-1', game_type: 'nlh', stakes: '1/3', max_players: 9 },
    };
    const res = createMockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body?.success).toBe(false);
    expect(fakeSupabase.rpc).toHaveBeenCalledTimes(1);
    expect(fakeSupabase.from).not.toHaveBeenCalled();
  });

  it('an interest launch dispatches each new claim through the seat-call service once and reports actual notifications', async () => {
    const claimed = { id: 'wl-1', last_called_at: '2026-12-10T12:00:00Z', previous_called_at: null, call_count: 1 };
    const opened = { game: { id: 'game-1' }, table_number: 9, called_players: [claimed], called_count: 1 };
    const builder = { select: () => builder, eq: () => builder, maybeSingle: async () => ({ data: { id: 'wl-1', ...claimed }, error: null }) };
    const client = { from: () => builder, rpc: vi.fn().mockResolvedValueOnce({ data: opened })
      .mockResolvedValueOnce({ data: { ...opened, replayed: true } }) };
    const notify = vi.fn(async () => ({ notifications_sent: 0, call_delivery: { sms_status: 'failed' } }));
    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => client }));
    vi.doMock('../../src/lib/commander/auth', () => ({ guardStaff: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }) }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
    vi.doMock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null) }));
    vi.doMock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn(async () => ({ published: false })) }));
    vi.doMock('../../pages/api/waitlist/[id]/call', () => ({ deliverClaimedSeatCall: notify }));
    const { default: handler } = await import('../../pages/api/games/launch-interest.js');
    const req = { method: 'POST', headers: { 'x-idempotency-key': 'test-claim' },
      body: { table_id: 'tbl-1', game_type: 'nlh', stakes: '1/3', waitlist_ids: ['wl-1'] } };
    const first = createMockRes();
    await handler(req, first);
    expect(first.statusCode).toBe(200);
    expect(first.body.data).toMatchObject({ called_count: 1, players_notified: 0, delivery: [{ sms_status: 'failed' }] });
    const replay = createMockRes();
    await handler(req, replay);
    expect(replay.body.data.replayed).toBe(true);
    expect(client.rpc.mock.calls[0][1]).toEqual(client.rpc.mock.calls[1][1]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ resolvedTableNumber: 9, nextCallCount: 1, id: 'wl-1' }));
    vi.doUnmock('../../pages/api/waitlist/[id]/call');
  });

  it('LAW U.6a: regulatory-packet fails closed with HTTP 500 when core compliance DB query fails (never returns fake $0 packet)', async () => {
    const makeErrChain = (err) => ({
      select: () => makeErrChain(err),
      eq: () => makeErrChain(err),
      gt: () => makeErrChain(err),
      gte: () => makeErrChain(err),
      lt: () => makeErrChain(err),
      order: () => makeErrChain(err),
      limit: async () => ({ data: null, error: err }),
      maybeSingle: async () => ({ data: null, error: err }),
    });

    const fakeSupabase = {
      from(table) {
        if (table === 'commander_cash_transactions') {
          return makeErrChain({ message: 'connection reset' });
        }
        return {
          select: function () { return this; },
          eq: function () { return this; },
          gt: function () { return this; },
          gte: function () { return this; },
          lt: function () { return this; },
          order: function () { return this; },
          limit: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({ data: null, error: null }),
        };
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => fakeSupabase }));
    vi.doMock('../../src/lib/commander/auth', () => ({ guardManager: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }), guardStaff: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }) }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
    vi.doMock('../../src/lib/commander/venueTimeZone', () => ({ fetchVenueTimeZone: async () => 'America/Chicago', fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }) }));

    const { default: handler } = await import('../../pages/api/exports/regulatory-packet.js');
    const req = { method: 'GET', query: { date: '2026-12-02', format: 'json' }, headers: {} };
    const res = createMockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body?.success).toBe(false);
    expect(res.body?.error?.code).toBe('DATABASE_ERROR');
  });

  it('LAW U.6b: regulatory-packet queries real tournament payouts and flags W-2G payouts >= $5,000 net win', async () => {
    const fakeSupabase = {
      from(table) {
        const makeChain = (rows) => ({
          select: function () { return this; },
          eq: function () { return this; },
          in: function () { return this; },
          is: function () { return this; },
          gt: function () { return this; },
          gte: function () { return this; },
          lt: function () { return this; },
          order: function () { return this; },
          limit: async () => ({ data: rows, error: null }),
          maybeSingle: async () => ({ data: rows[0] || null, error: null }),
        });

        if (table === 'commander_tournaments') {
          return makeChain([{ id: 'trn-1', name: 'Main Event', buyin_amount: 500 }]);
        }
        if (table === 'commander_tournament_entries') {
          return makeChain([
            {
              id: 'ent-1',
              tournament_id: 'trn-1',
              player_id: 'p-1',
              player_name: 'Alice Winner',
              finish_position: 1,
              payout_position: 1,
              payout_amount: 10000,
              total_invested: 500,
              paid_at: '2026-12-02T22:00:00.000Z',
              payout_status: 'paid',
            },
          ]);
        }
        return makeChain([]);
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => fakeSupabase }));
    vi.doMock('../../src/lib/commander/auth', () => ({ guardManager: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }), guardStaff: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }) }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
    vi.doMock('../../src/lib/commander/venueTimeZone', () => ({ fetchVenueTimeZone: async () => 'America/Chicago', fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }) }));

    const { default: handler } = await import('../../pages/api/exports/regulatory-packet.js');
    const req = { method: 'GET', query: { date: '2026-12-02', format: 'json' }, headers: {} };
    const res = createMockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.compliance_thresholds?.w2g?.w2g_flagged_count).toBe(1);
    expect(res.body?.data?.eod_summary?.totals?.w2g_flagged_count).toBe(1);
    expect(res.body?.data?.manifest?.files?.some((f) => f.file === '07-tournament-payouts-w2g.json')).toBe(true);
  });

  it('LAW U.7: dealers/rotation rejects foreign-venue dealer_id with 403 even when dealer_name is supplied', async () => {
    let inserted = false;
    const fakeSupabase = {
      from(table) {
        if (table === 'commander_dealers') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: 'dealer-v2', name: 'Other Venue Dealer', venue_id: 99 },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'commander_dealer_rotations') {
          inserted = true;
        }
        return {};
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => fakeSupabase }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'st-1', venue_id: 10, role: 'floor' }),
      guardWriteStaff: async () => ({ id: 'st-1', venue_id: 10, role: 'floor' }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
    vi.doMock('../../src/lib/commander/venueTimeZone', () => ({
      fetchVenueTimeZone: async () => 'America/Chicago',
      fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
    }));

    const { default: handler } = await import('../../pages/api/dealers/rotation.js');
    const req = {
      method: 'POST',
      headers: {},
      body: { dealer_id: 'dealer-v2', dealer_name: 'Spoofed Name', table_number: 4 },
    };
    const res = createMockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(inserted).toBe(false);
  });

  it('LAW U.8: mystery-bounty enforces atomic SQL CAS on updated_at and returns 409 CONFLICT on concurrent draw', async () => {
    const eqCalls = [];
    const fakeSupabase = {
      from(table) {
        if (table === 'commander_tournaments') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'trn-1',
                    venue_id: 10,
                    name: 'Mystery Event',
                    updated_at: '2026-12-02T20:00:00.000Z',
                    settings: {
                      mystery_bounty: {
                        enabled: true,
                        tiers: [{ id: 't1', label: '$5,000 Top', amount: 5000, total_count: 1 }],
                        draws: [],
                      },
                    },
                  },
                  error: null,
                }),
              }),
            }),
            update: () => {
              const chain = {
                eq(col, val) {
                  eqCalls.push([col, val]);
                  return chain;
                },
                select: () => ({
                  // Simulate 0 rows matched because another TD updated the row first
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              };
              return chain;
            },
          };
        }
        return {};
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => fakeSupabase }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }),
      guardManager: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
    vi.doMock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null) }));

    const { default: handler } = await import('../../pages/api/tournaments/[id]/mystery-bounty.js');
    const req = {
      method: 'POST',
      query: { id: 'trn-1' },
      headers: { 'if-match': '"2026-12-02T20:00:00.000Z"' },
      body: { action: 'draw', winner_name: 'Alice' },
    };
    const res = createMockRes();
    await handler(req, res);

    expect(eqCalls).toContainEqual(['updated_at', '2026-12-02T20:00:00.000Z']);
    expect(res.statusCode).toBe(409);
    expect(res.body?.error?.code).toBe('CONFLICT');
  });

  it('LAW U.9: room-intelligence fails closed with HTTP 500 when core live-floor queries fail', async () => {
    const fakeSupabase = {
      from(table) {
        const err = table === 'commander_games' ? { message: 'db timeout' } : null;
        return {
          select: function () { return this; },
          eq: function () { return this; },
          in: function () { return this; },
          gt: function () { return this; },
          gte: function () { return this; },
          order: function () { return this; },
          limit: async () => ({ data: err ? null : [], error: err }),
        };
      },
    };

    vi.doMock('../../src/lib/supabaseServerClient', () => ({ createClient: () => fakeSupabase }));
    vi.doMock('../../src/lib/commander/auth', () => ({ guardManager: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }), guardStaff: async () => ({ id: 'st-1', venue_id: 10, role: 'manager' }) }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
    vi.doMock('../../src/lib/commander/venueTimeZone', () => ({
      fetchVenueTimeZone: async () => 'America/Chicago',
      fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
    }));

    const { default: handler } = await import('../../pages/api/analytics/room-intelligence.js');
    const req = { method: 'GET', query: { days: '7' }, headers: {} };
    const res = createMockRes();
    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body?.error?.code).toBe('DATABASE_ERROR');
  });
});
