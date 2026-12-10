/**
 * Route audit 2026-12-10 (CMD-E), POST /api/members/seed-member-data: a demo
 * helper that wrote invented dates of birth, ID numbers, addresses, phone
 * numbers, prepaid minutes and comp balances into the empty fields of real
 * member rows. It refused production builds but ran for any manager session
 * under `next dev` against whatever database the service key opened. Nothing
 * called it. It is retired: 410 everywhere, no table touched.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDE_PRE=<copy of the tree before this lane>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetCmde, routePath, bearer } from './helpers/cmdeHarness';

const { default: seedRoute } = await import(routePath('pages/api/members/seed-member-data.js'));

const MANAGER = staffRow('mgr-a', 12, 'manager');
const OWNER = staffRow('own-a', 12, 'owner');
let db;

beforeEach(() => {
  db = resetCmde({
    commander_staff: [MANAGER, OWNER],
    commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Real', last_name: 'Member', email: null, phone: null, address: null, date_of_birth: null, id_type: null, id_number: null, id_state: null, id_expiry: null, time_balance_minutes: null, comp_balance: null }],
  });
});

describe('POST /api/members/seed-member-data is retired', () => {
  for (const [label, row] of [['manager', MANAGER], ['owner', OWNER]]) {
    it(`restricted: a ${label} session cannot write invented identity data into member rows`, async () => {
      const res = await call(seedRoute, { method: 'POST', body: { venue_id: 12 }, headers: await staffHeader(row) });
      expect(res.statusCode).toBe(410);
      const member = db.tables.commander_members[0];
      expect(member.date_of_birth).toBeNull();
      expect(member.id_number).toBeNull();
      expect(member.address).toBeNull();
      expect(member.comp_balance).toBeNull();
      expect(db.writes).toEqual([]);
    });
  }

  it('restricted: no method runs it', async () => {
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      const res = await call(seedRoute, { method, body: { venue_id: 12 }, headers: await staffHeader(MANAGER) });
      expect(res.statusCode).toBe(410);
    }
    expect(db.writes).toEqual([]);
  });
});
