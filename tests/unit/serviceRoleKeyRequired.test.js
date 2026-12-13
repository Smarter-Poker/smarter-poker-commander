/**
 * F3.11 (2026-12-08): a missing service-role key is a loud server error, never
 * a quiet downgrade to the public anon key.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const keysUsed = [];
const fakeClient = () => {
  const b = { select: () => b, eq: () => b, or: () => b, limit: () => b, insert: async () => ({ error: null }), maybeSingle: async () => ({ data: null, error: null }) };
  return { from: () => b, rpc: async () => ({ data: null, error: null }), auth: { getUser: async () => ({ data: { user: null }, error: null }) } };
};
vi.mock('@supabase/supabase-js', () => ({ createClient: (_url, key) => { keysUsed.push(key); return fakeClient(); } }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: (_url, key) => { keysUsed.push(key); return fakeClient(); } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAudit: async () => {}, logAction: async () => {}, AuditActions: {} }));

const OWNED = [
  'src/lib/commander/auth.js',
  'src/lib/commander/staffAudit.js',
  'src/lib/commander/venueSettings.js',
  'pages/api/create-subscription.js',
  'pages/api/staff/verify-pin.js',
  'pages/api/staff/[id].js',
  'pages/api/staff/generate-claim.js',
  'src/lib/commander/preludeInbound.js',
  'pages/api/webhooks/stripe/events.js',
];

const saved = { ...process.env };
beforeEach(() => {
  vi.resetModules();
  keysUsed.length = 0;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-anon-key';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'unit-test-secret';
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ['SUPABASE_SERVICE_ROLE_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_URL', 'COMMANDER_STAFF_SESSION_SECRET']) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

describe('restricted: no service key means no database client at all', () => {
  it('the staff-session check throws a named error instead of reading as the anon role', async () => {
    const { signStaffSession, verifyStaffSession } = await import('../../src/lib/commander/auth.js');
    const session = signStaffSession({ id: 'staff-1', role: 'manager', venue_id: 42 });
    await expect(verifyStaffSession({ headers: { 'x-staff-session': JSON.stringify(session) } }))
      .rejects.toMatchObject({ code: 'SERVICE_ROLE_KEY_MISSING' });
    expect(keysUsed).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('SUPABASE_SERVICE_ROLE_KEY is not configured'));
  });

  it('the audit and settings helpers keep their never-throw contract without touching the anon key', async () => {
    const { recordStaffAction } = await import('../../src/lib/commander/staffAudit.js');
    await expect(recordStaffAction({ staff: { id: 's', venue_id: 42 }, req: { headers: {} }, category: 'staff', action: 'x', message: 'X' })).resolves.not.toThrow();
    const { loadVenueSettings } = await import('../../src/lib/commander/venueSettings.js');
    expect(await loadVenueSettings(42)).toBeTruthy();
    expect(keysUsed).not.toContain('public-anon-key');
  });

  it('no owned server file builds a client with "service key or anon key"', () => {
    for (const file of OWNED) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      expect(src, file).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY\s*\|\|\s*process\.env\.NEXT_PUBLIC_SUPABASE_ANON_KEY/);
      expect(src, file).toMatch(/requireServiceRoleKey\(/);
    }
  });
});

describe('legitimate', () => {
  it('importing every owned module with no secrets at all does not throw (the CI build and probe)', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.COMMANDER_STAFF_SESSION_SECRET;
    for (const file of OWNED) {
      await expect(import(`../../${file}`), file).resolves.toBeTruthy();
    }
    expect(keysUsed).toEqual([]);
  });

  it('with the service key present, that key and only that key is used', async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    const { signStaffSession, verifyStaffSession } = await import('../../src/lib/commander/auth.js');
    const session = signStaffSession({ id: 'staff-1', role: 'manager', venue_id: 42 });
    const out = await verifyStaffSession({ headers: { 'x-staff-session': JSON.stringify(session) } });
    expect(out.error.code).toBe('INVALID_STAFF'); // fake DB has no such row; the point is which key was used
    expect(keysUsed).toEqual(['service-key']);
  });
});
