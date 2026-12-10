/**
 * Route audit 2026-12-10 (CMD-J): GET /api/health is public, and its body
 * named which secrets the deployment holds (staff-session, JWT, service-role)
 * and carried Supabase's error text for a refused key. The public answer is
 * now `status` and one boolean, `auth.ready`; the per-secret rows go only to
 * a caller presenting the hub-signed X-Probe-Ticket or `Bearer <CRON_SECRET>`,
 * which is what the login-bridge probe route (the Open Claw CRITICAL_JOB) now
 * sends. The probe core reads either shape, so the GitHub CLI leg (no ticket)
 * still fails a run on a missing secret or a refused key.
 * Pre-fix run: CMDJ_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { routePath } from './helpers/cmdjHarness';

const selectResult = { value: { error: null } };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: () => ({ select: () => ({ limit: () => ({ abortSignal: async () => selectResult.value }) }) }),
  }),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({ select: () => ({ limit: () => ({ abortSignal: async () => selectResult.value }) }) }),
  }),
}));

function mockRes() {
  const res = { statusCode: null, body: null, headers: {} };
  res.setHeader = (k, v) => { res.headers[String(k).toLowerCase()] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

async function freshHandler() {
  vi.resetModules();
  return (await import(routePath('pages/api/health.js'))).default;
}

const ENV = { ...process.env };
beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key-value';
  process.env.SUPABASE_JWT_SECRET = 'jwt-secret-value';
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'staff-secret-value';
  process.env.CRON_SECRET = 'cron-secret-value';
  selectResult.value = { error: null };
});
afterEach(() => { process.env = { ...ENV }; });

const get = async (headers = {}) => {
  const res = mockRes();
  await (await freshHandler())({ method: 'GET', headers }, res);
  return res;
};

describe('/api/health public answer', () => {
  it('restricted: an anonymous caller gets one boolean, not which secrets are set', async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.body.auth).toEqual({ ready: true });
  });

  it('restricted: an anonymous caller does not get the provider error text for a refused key', async () => {
    selectResult.value = { error: { message: 'Unregistered API key' } };
    const res = await get();
    expect(res.body.status).toBe('degraded');
    expect(res.body.auth).toEqual({ ready: false });
    expect(JSON.stringify(res.body)).not.toContain('Unregistered');
  });

  it('restricted: a wrong bearer or a forged ticket gets the public answer', async () => {
    expect((await get({ authorization: 'Bearer guess' })).body.auth).toEqual({ ready: true });
    expect((await get({ 'x-probe-ticket': `v1.${Date.now()}.${'0'.repeat(64)}` })).body.auth).toEqual({ ready: true });
  });

  it('allowed: the probe ticket gets every row', async () => {
    const { mintProbeTicket } = await import('../../src/lib/probe/ticket.js');
    const res = await get({ 'x-probe-ticket': mintProbeTicket('jwt-secret-value') });
    expect(res.body.auth).toMatchObject({
      staff_session_secret: true, supabase_jwt_secret: true, supabase_url: true,
      supabase_service_role: true, supabase_service_role_valid: true,
    });
  });

  it('allowed: CRON_SECRET gets every row, and no secret value is ever in the body', async () => {
    const res = await get({ authorization: 'Bearer cron-secret-value' });
    expect(res.body.auth.supabase_service_role).toBe(true);
    for (const v of ['service-key-value', 'jwt-secret-value', 'staff-secret-value', 'cron-secret-value']) {
      expect(JSON.stringify(res.body)).not.toContain(v);
    }
  });
});

describe('the probe core reads the public answer', () => {
  const CMD = 'https://commander.example';
  const respond = (healthBody) => async (url) => {
    const u = new URL(url);
    if (u.pathname === '/api/health') return Response.json({ version: 'v1', ...healthBody }, { headers: { 'x-commander-version': 'v1' } });
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  };
  afterEach(() => vi.unstubAllGlobals());

  it('fails the run when the public answer says not ready', async () => {
    vi.stubGlobal('fetch', vi.fn(respond({ status: 'degraded', auth: { ready: false } })));
    const { runLoginBridgeProbe } = await import('../../src/lib/probe/loginBridgeProbe.mjs');
    const report = await runLoginBridgeProbe({ commander: CMD, hub: 'https://hub.example', log: () => {} });
    const names = report.failures.map((r) => r.name);
    expect(names.some((n) => /auth configuration ready/.test(n))).toBe(true);
    expect(names).toContain('service-role key is accepted by Supabase');
    expect(names).not.toContain('health exposes auth booleans');
  });

  it('sends the caller-supplied health credential only to /api/health', async () => {
    const seen = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      seen.push({ url, ticket: init?.headers?.['x-probe-ticket'] || null });
      return respond({ status: 'ok', auth: { ready: true } })(url);
    }));
    const { runLoginBridgeProbe } = await import('../../src/lib/probe/loginBridgeProbe.mjs');
    await runLoginBridgeProbe({ commander: CMD, hub: 'https://hub.example', log: () => {}, healthHeaders: { 'x-probe-ticket': 'T' } });
    const carrying = seen.filter((s) => s.ticket);
    expect(carrying.length).toBe(1);
    expect(new URL(carrying[0].url).pathname).toBe('/api/health');
  });
});
