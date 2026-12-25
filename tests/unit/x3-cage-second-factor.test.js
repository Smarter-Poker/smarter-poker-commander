/**
 * Cage money asks for the second factor (2026-12-11, security lane X3).
 *
 * Commander #339 put guardStaffSecondFactor on staff and role changes only.
 * The cage routes that move money (cash buy-ins, cash-outs and voids through
 * /api/cashier and its prepaid and membership doors, session buy-ins and
 * checkouts, vault markers, chip fills, player chip boxes and chip
 * pre-orders) never asked, so turning a role's row ON in
 * public.staff_second_factor_policy would still have let that role move cage
 * money on a PIN or a password alone. Cashier and dual-rate sessions had no
 * row at all. Now every cage write calls guardCageSecondFactor first, cage
 * staff are governed by `commander_cashier` (Club Arena migration
 * 20261211141644, installed OFF), and a refusal stops the write before any
 * database call. Each case FAILS on the code before the change.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const CAGE_ROUTES = [
  'pages/api/sessions/[id]/buyin.js',
  'pages/api/sessions/[id]/checkout.js',
  'pages/api/cashier/fills.js',
  'pages/api/cashier/table-cash.js',
  'pages/api/cashier/vault-markers.js',
  'pages/api/cashier/player-boxes.js',
  'pages/api/cashier/chip-preorder.js',
  'pages/api/members/enroll.js',
];

describe('every cage money route asks before it writes', () => {
  it.each(CAGE_ROUTES)('%s calls guardCageSecondFactor before its first database call', (file) => {
    const src = read(file);
    const handler = src.slice(src.indexOf('export default'));
    const gate = handler.indexOf('guardCageSecondFactor(req, res,');
    expect(gate, file).toBeGreaterThan(-1);
    const firstDb = handler.search(/getSupabase\(\)|supabase\s*\n?\s*\.from\(|\.rpc\(/);
    expect(firstDb === -1 || gate < firstDb, file).toBe(true);
  });

  it('the cashier POST and PATCH (and the prepaid and membership doors that reuse them) ask first', () => {
    const src = read('pages/api/cashier.js');
    for (const fn of ['export async function handlePost(', 'export async function handlePatch(']) {
      const body = src.slice(src.indexOf(fn), src.indexOf(fn) + 400);
      expect(body, fn).toMatch(/try \{\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*if \(!\(await guardCageSecondFactor\(req, res, staff\)\)\) return undefined;/);
    }
    expect(read('pages/api/cashier/prepaid.js')).toMatch(/import \{ handlePost, handlePatch \} from '\.\.\/cashier'/);
    expect(read('pages/api/cashier/membership.js')).toMatch(/from '\.\.\/cashier'/);
  });
});

describe('a refused cage write never reaches the database', () => {
  const calls = [];
  beforeEach(() => { calls.length = 0; vi.resetModules(); });

  it('session buy-in: a 403 from the gate stops before the session read and the buy-in function', async () => {
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: () => ({
        from: (t) => { calls.push(`from:${t}`); throw new Error('database reached'); },
        rpc: (n) => { calls.push(`rpc:${n}`); throw new Error('database reached'); },
      }),
    }));
    vi.doMock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: async () => ({ id: 's1', role: 'cashier', venue_id: 1 }),
      guardCageSecondFactor: async (_req, res) => {
        res.status(403).json({ success: false, error: { code: 'SECOND_FACTOR_REQUIRED' }, requiresMfa: true });
        return false;
      },
    }));
    const { default: handler } = await import('../../pages/api/sessions/[id]/buyin.js');
    const res = { statusCode: 0, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await handler({ method: 'POST', query: { id: 'sess-1' }, body: { amount: 100 }, headers: {} }, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('SECOND_FACTOR_REQUIRED');
    expect(calls).toEqual([]);
  });
});

describe('cage staff have their own policy row', () => {
  beforeEach(() => vi.resetModules());

  async function verdictFor(role, rows) {
    vi.doUnmock('../../src/lib/commander/auth');
    vi.doMock('@supabase/supabase-js', () => ({ createClient: () => { throw new Error('no client in this test'); } }));
    vi.doMock('@supabase/auth-helpers-nextjs', () => ({ createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
    const auth = await import('../../src/lib/commander/auth');
    auth._resetStaffSecondFactorPolicyCacheForTests();
    let asked = null;
    const db = {
      from: () => ({ select: () => ({ in: async (_c, scopes) => { asked = scopes; return { data: rows, error: null }; } }) }),
      auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) },
    };
    const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const req = { headers: { authorization: `Bearer ${enc({ alg: 'HS256' })}.${enc({ sub: 'u1', aal: 'aal1' })}.sig` } };
    const v = await auth.staffSecondFactorVerdict(req, { role, linked_user_id: 'u1' }, { db });
    return { v, asked };
  }

  it('the policy read includes commander_cashier', async () => {
    const { asked } = await verdictFor('cashier', []);
    expect(asked).toContain('commander_cashier');
  });

  it('cashier and dual-rate: row OFF (as installed) asks nothing; row ON refuses aal1', async () => {
    for (const role of ['cashier', 'dualrate', 'Cashier']) {
      expect((await verdictFor(role, [{ scope: 'commander_cashier', enforce: false }])).v).toEqual({ ok: true });
      expect((await verdictFor(role, [{ scope: 'commander_cashier', enforce: true }])).v)
        .toMatchObject({ ok: false, status: 403, code: 'SECOND_FACTOR_REQUIRED' });
    }
  });

  it('the cashier row does not govern a manager, and the manager row does not govern a cashier', async () => {
    expect((await verdictFor('manager', [{ scope: 'commander_cashier', enforce: true }])).v).toEqual({ ok: true });
    expect((await verdictFor('cashier', [{ scope: 'commander_manager', enforce: true }])).v).toEqual({ ok: true });
  });
});
