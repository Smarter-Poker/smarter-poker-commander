/**
 * /api/internal/login-bridge-probe - the Open Claw entry point for the probe.
 * The probe core and database are mocked; what is under test is the contract the
 * dispatcher relies on: bearer auth, loud 503 when unconfigured, 200/500 by
 * probe outcome, and retained local diagnostics on failure.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mintProbeTicket, verifyProbeTicket } from '../../src/lib/probe/ticket.js';
import { promiseLike } from './helpers/memoryDb';

const probeResult = { current: null };

vi.mock('../../src/lib/probe/loginBridgeProbe.mjs', async (importOriginal) => ({
  ...await importOriginal(),
  runLoginBridgeProbe: vi.fn(async (opts) => {
    probeResult.opts = opts;
    return probeResult.current;
  }),
}));
const db = { inserts: [] };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => ({
      insert: (row) => ({
        abortSignal: () => { db.inserts.push({ table, row }); return promiseLike({ error: null }); },
      }),
    }),
  }),
}));

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}
const req = (auth, method = 'GET') => ({ method, headers: auth ? { authorization: auth } : {} });

let handler;
beforeEach(async () => {
  vi.resetModules();
  db.inserts = [];
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  process.env.CRON_SECRET = 'top-secret';
  process.env.SUPABASE_JWT_SECRET = 'jwt-secret';
  process.env.PROBE_LOGIN_EMAIL = 'probe@example.com';
  process.env.PROBE_LOGIN_PASSWORD = 'pw';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    objectClassName: 'domain', ldhName: 'smarter.poker',
    events: [{ eventAction: 'registrar expiration', eventDate: new Date(Date.now() + 90 * 86400000).toISOString() }],
    nameservers: [{ ldhName: 'ns1.vercel-dns.com' }, { ldhName: 'ns2.vercel-dns.com' }],
  }), { status: 200 })));
  probeResult.current = {
    ok: true, results: [{ leg: 'structural', name: 'a', ok: true, detail: '', warnOnly: false }],
    failures: [], warnings: [], markdown: '## ok',
  };
  handler = (await import('../../pages/api/internal/login-bridge-probe.js')).default;
});
afterEach(() => vi.unstubAllGlobals());

describe('/api/internal/login-bridge-probe', () => {
  it('rejects non-GET', async () => {
    const res = mockRes();
    await handler(req('Bearer top-secret', 'POST'), res);
    expect(res.statusCode).toBe(405);
  });

  it('answers 503 (never a silent pass) when neither secret is configured', async () => {
    delete process.env.CRON_SECRET;
    delete process.env.SUPABASE_JWT_SECRET;
    const res = mockRes();
    await handler(req('Bearer anything'), res);
    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatch(/CRON_SECRET/);
  });

  it('accepts a fresh hub ticket signed with SUPABASE_JWT_SECRET, without any CRON_SECRET', async () => {
    delete process.env.CRON_SECRET;
    const res = mockRes();
    const r = req(undefined);
    r.headers['x-probe-ticket'] = mintProbeTicket('jwt-secret');
    await handler(r, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.auth).toBe('hub-ticket');
  });

  it('rejects a stale, forged or malformed ticket with 401', async () => {
    for (const [label, t] of [
      ['stale', mintProbeTicket('jwt-secret', Date.now() - 10 * 60 * 1000)],
      ['future', mintProbeTicket('jwt-secret', Date.now() + 10 * 60 * 1000)],
      ['forged', mintProbeTicket('other-secret')],
      ['malformed', 'v1.abc.def'],
    ]) {
      const res = mockRes();
      const r = req(undefined);
      r.headers['x-probe-ticket'] = t;
      await handler(r, res);
      expect(res.statusCode, label).toBe(401);
    }
    expect(db.inserts).toHaveLength(0);
  });

  it('rejects a missing or wrong bearer with 401', async () => {
    for (const a of [undefined, 'Bearer nope', 'Basic top-secret', 'Bearer top-secret-longer']) {
      const res = mockRes();
      await handler(req(a), res);
      expect(res.statusCode, `auth=${a}`).toBe(401);
    }
  });

  it('runs the probe with the project credentials and returns 200 on success', async () => {
    probeResult.current.check_latencies_ms = { commander_auth_verify: 42 };
    const res = mockRes();
    const r = req('Bearer top-secret');
    r.headers['x-request-id'] = 'probe-req-42';
    await handler(r, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, passed: 3, failed: 0, incident_kind: 'healthy', request_id: 'probe-req-42', check_latencies_ms: { commander_auth_verify: 42 } });
    expect(probeResult.opts).toMatchObject({ email: 'probe@example.com', password: 'pw', requestId: 'probe-req-42' });
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(res.headers['x-request-id']).toBe('probe-req-42');
    expect(res.headers['x-commander-version']).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain('pw');
    // The hub's cron watchdogs read cron_execution_log; this run is visible there.
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0].table).toBe('cron_execution_log');
    expect(db.inserts[0].row).toMatchObject({ job_name: '/commander/internal/login-bridge-probe', status: 'success' });
    expect(JSON.stringify(db.inserts[0].row)).not.toContain('pw');
  });

  it('does not record unauthorized hits as runs (strangers probing the URL)', async () => {
    const res = mockRes();
    await handler(req('Bearer nope'), res);
    expect(res.statusCode).toBe(401);
    expect(db.inserts).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports registrar expiry through the existing failure log and withholds signed-in credentials', async () => {
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({
      objectClassName: 'domain', ldhName: 'smarter.poker',
      events: [{ eventAction: 'registrar expiration', eventDate: '2020-12-09T15:58:59Z' }],
      nameservers: [{ ldhName: 'dns101.registrar-servers.com' }, { ldhName: 'dns102.registrar-servers.com' }],
    })));
    const res = mockRes();
    await handler(req('Bearer top-secret'), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.failure_code).toBe('domain_registration_expired');
    expect(res.body.failure_codes).toContain('domain_registrar_delegation');
    expect(res.body.incident_kind).toBe('domain-outage');
    expect(res.body.signed_in_leg).toBe(false);
    expect(probeResult.opts.email).toBeUndefined();
    expect(probeResult.opts.password).toBeUndefined();
    expect(db.inserts[0].row.result.failure_codes).toContain('domain_registration_expired');
    expect(db.inserts[0].row.result.incident_kind).toBe('domain-outage');
    expect(JSON.stringify(res.body)).not.toContain('pw');
  });

  it('keeps application evidence when registrar lookup is unavailable', async () => {
    fetch.mockRejectedValueOnce(new Error('private remote error text'));
    const res = mockRes();
    await handler(req('Bearer top-secret'), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.warnings).toHaveLength(1);
    expect(res.body.incident_kind).toBe('domain-unknown');
    expect(res.body.registrar_recovery_verified).toBe(false);
    expect(probeResult.opts).toMatchObject({ email: 'probe@example.com', password: 'pw' });
    expect(JSON.stringify(res.body)).not.toContain('private remote error text');
  });

  it('returns 500 with the failing rows and records failure in the existing health log', async () => {
    probeResult.current = {
      ok: false,
      results: [{ leg: 'signed-in', name: 'grant', ok: false, detail: 'status=400', warnOnly: false, code: 'commander_auth_verify' }],
      failures: [{ leg: 'signed-in', name: 'grant', ok: false, detail: 'status=400', warnOnly: false, code: 'commander_auth_verify' }],
      warnings: [], check_latencies_ms: { commander_auth_verify: 55 }, markdown: '## 1 FAILED',
    };
    const res = mockRes();
    await handler(req('Bearer top-secret'), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.failure_code).toBe('commander_auth_verify');
    expect(res.body.failed_checks).toEqual(['grant (status=400)']);
    expect(res.body.failure_codes).toEqual(['commander_auth_verify']);
    const rawJson = JSON.stringify(res.body);
    // OpenClaw truncates alert snippets to ~120 chars; BOTH failure_code and
    // failed_checks MUST appear in the first 120 bytes with failure_code first.
    expect(rawJson.indexOf('"failure_code"')).toBeGreaterThan(-1);
    expect(rawJson.indexOf('"failed_checks"')).toBeGreaterThan(rawJson.indexOf('"failure_code"'));
    expect(rawJson.slice(0, 120)).toContain('"failure_code":"commander_auth_verify"');
    expect(rawJson.slice(0, 120)).toContain('grant (status=400)');
    expect(res.body.failures).toEqual([{ leg: 'signed-in', name: 'grant', detail: 'status=400', code: 'commander_auth_verify' }]);
    expect(res.body.signed_in_leg).toBe(true);
    expect(db.inserts[0].row).toMatchObject({ job_name: '/commander/internal/login-bridge-probe', status: 'error' });
    expect(db.inserts[0].row.error).toMatch(/grant - status=400/);
  });
});

describe('probe ticket (shared with the World Hub relay - identical file, identical vector)', () => {
  it('mints the pinned vector and verifies it in constant time', () => {
    // The same vector is pinned in the World Hub's tests/probe-ticket.test.mjs.
    // If either side changes the format, one of the two goes red.
    const t = mintProbeTicket('k', 1700000000000);
    expect(t).toBe('v1.1700000000000.9ae520ae96223798a843414cee48929719c33d937ec319ea13e13512a55bdfb1');
    expect(verifyProbeTicket(t, 'k', 1700000000000)).toEqual({ ok: true, ts: 1700000000000 });
    expect(verifyProbeTicket(t, 'k', 1700000000000 + 4 * 60 * 1000).ok).toBe(true);
    expect(verifyProbeTicket(t, 'k', 1700000000000 + 6 * 60 * 1000)).toEqual({ ok: false, reason: 'expired' });
    expect(verifyProbeTicket(t, 'not-k', 1700000000000)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyProbeTicket(t, '', 1700000000000)).toEqual({ ok: false, reason: 'no_secret' });
    expect(verifyProbeTicket(undefined, 'k')).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('probe heartbeat route contracts', () => {
  it('every core room read-API heartbeat target resolves to a real GET handler under pages/api/', async () => {
    const { readFileSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(__dirname, '..', '..');
    const probeSrc = readFileSync(join(root, 'src/lib/probe/loginBridgeProbe.mjs'), 'utf8');
    const block = probeSrc.match(/const heartbeatTargets = \[([\s\S]*?)\];/);
    expect(block, 'heartbeatTargets must be declared in loginBridgeProbe.mjs').toBeTruthy();

    const urls = [...block[1].matchAll(/url:\s*`\$\{CMD\}\/api\/commander\/([^`?]+)/g)].map((m) => m[1]);
    expect(urls.length).toBeGreaterThanOrEqual(10);

    for (const rawPath of urls) {
      const normalized = rawPath.replace(/\$\{venueId\}/g, '[venueId]');
      const candidates = [
        join(root, 'pages/api', `${normalized}.js`),
        join(root, 'pages/api', normalized, 'index.js'),
      ];
      const file = candidates.find((p) => existsSync(p));
      expect(file, `heartbeat route /api/commander/${rawPath} must map to a real pages/api file`).toBeTruthy();
      const src = readFileSync(file, 'utf8');
      expect(src, `heartbeat route ${file} must handle GET (never 405)`).toMatch(/req\.method\s*===\s*'GET'|req\.method\s*!==\s*'GET'/);
    }
  });

  it('asserts x-commander-version header parity on /api/health and renders check latencies in markdown', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(__dirname, '..', '..');
    const probeSrc = readFileSync(join(root, 'src/lib/probe/loginBridgeProbe.mjs'), 'utf8');
    expect(probeSrc).toContain("health.headers.get('x-commander-version')");
    expect(probeSrc).toContain('Latencies (ms):');
  });
});
