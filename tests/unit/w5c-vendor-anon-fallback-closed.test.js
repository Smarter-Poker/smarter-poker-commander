/**
 * Security wave 5 (2026-12-09): four vendored commander-shared modules the
 * app reaches through src/lib shims still fell back from the service-role key
 * to the public anon key (`SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY`):
 * supabaseServerClient.createClient with no key, audit.logAudit/logAction,
 * tournamentAutoBreak.checkAndExecuteAutoBreak and home-games
 * rpcBridge.bridgeRequest. The vendor tree is edited upstream only (CLAUDE.md
 * 3.5), so the shims now refuse before the vendored code can build that
 * client; the upstream patch is
 * docs/upstream-patches/2026-12-09-commander-shared-no-anon-fallback.patch.
 *
 * Pre-fix run (the shims used to be plain re-exports of the vendored files):
 *   W5C_PREFIX=1 npx vitest run tests/unit/w5c-vendor-anon-fallback-closed.test.js
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ANON = 'w5c-public-anon-key';
const SERVICE = 'w5c-service-role-key';
const built = [];
function fakeClient(key) {
  const result = { data: null, error: null };
  const builder = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (ok, bad) => Promise.resolve(result).then(ok, bad);
      return () => builder;
    },
    apply() { return builder; },
  });
  return {
    from: () => builder,
    rpc: async () => result,
    auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no session' } }) },
  };
}
vi.mock('@supabase/supabase-js', () => ({ createClient: (_url, key) => { built.push(key); return fakeClient(key); } }));

const PRE = Boolean(process.env.W5C_PREFIX);
const shared = (p) => `@smarter-poker/commander-shared/lib/${p}`;
const server = await import(PRE ? shared('supabaseServerClient') : '../../src/lib/supabaseServerClient');
const audit = await import(PRE ? shared('commander/audit') : '../../src/lib/commander/audit');
const autoBreak = await import(PRE ? shared('commander/tournamentAutoBreak') : '../../src/lib/commander/tournamentAutoBreak');
const bridge = await import(PRE ? shared('home-games/rpcBridge') : '../../src/lib/home-games/rpcBridge');

const saved = {};
beforeEach(() => {
  for (const k of ['SUPABASE_SERVICE_ROLE_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_URL']) saved[k] = process.env[k];
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid';
  built.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.restoreAllMocks();
});

describe('restricted: with the service key missing nothing runs as the anon role', () => {
  it('createClient with no key refuses instead of building an anon client', () => {
    let threw = null;
    try { server.createClient('https://example.invalid'); } catch (e) { threw = e; }
    expect(built).not.toContain(ANON);
    expect(threw?.code).toBe('SERVICE_ROLE_KEY_MISSING');
  });

  it('audit writes are refused (best effort: null) and never use the anon key', async () => {
    const out = await audit.logAction({ action: 'probe', category: 'system' }, { venueId: 1, staffId: 's' });
    expect(out).toBeNull();
    expect(built).not.toContain(ANON);
  });

  it('the auto-break check reports "no break" and never uses the anon key', async () => {
    const out = await autoBreak.checkAndExecuteAutoBreak('t-1', { id: 't-1', venue_id: 1, status: 'running', current_level: 9, rebuy_levels: 0, settings: {} });
    expect(out).toBeNull();
    expect(built).not.toContain(ANON);
  });

  it('the home-games bridge refuses before verifying a token with the anon key', async () => {
    const res = { setHeader() {}, status() { return res; }, json() { return res; } };
    let threw = null;
    try {
      await bridge.bridgeRequest({ method: 'POST', headers: { authorization: 'Bearer abc' } }, res, { method: 'POST' });
    } catch (e) { threw = e; }
    expect(built).not.toContain(ANON);
    expect(threw?.code).toBe('SERVICE_ROLE_KEY_MISSING');
  });
});

describe('legitimate: with the service key present behaviour is unchanged', () => {
  beforeEach(() => { process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE; });

  it('createClient with no key uses the service key; a named key is passed through', () => {
    server.createClient('https://example.invalid');
    server.createClient('https://example.invalid', 'explicit-key');
    expect(built).toEqual([SERVICE, 'explicit-key']);
  });

  it('does not start table consolidation on the last registration level after a break', async () => {
    const tournament = { id: 't-1', venue_id: 1, status: 'running', current_level: 2,
      blind_structure: [{ level: 1 }, { is_break: true }, { level: 2 }, { level: 3 }],
      late_registration_levels: 2, rebuy_end_level: 0, settings: {} };
    expect(await autoBreak.checkAndExecuteAutoBreak('t-1', tournament)).toBeNull();
    expect(built).toEqual([]);
    await autoBreak.checkAndExecuteAutoBreak('t-1', { ...tournament, current_level: 3 });
    expect(built).toEqual([SERVICE]);
  });

  it('getUserScopedClient still builds the caller-token client on the anon key (not a fallback)', () => {
    bridge.getUserScopedClient('caller-token');
    expect(built).toEqual([ANON]);
  });
});
