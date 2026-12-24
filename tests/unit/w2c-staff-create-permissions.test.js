/**
 * Wave 2 (2026-12-08): POST /api/staff must not store permissions the creator
 * could not grant through PATCH /api/staff/[id]. Before this a manager could
 * create a staff member holding manage_billing with a PIN the manager chose.
 * Handler-level, against an in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb, mockRes } from './helpers/memoryDb';

const state = { db: null, caller: null };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => new Proxy({}, { get: (_t, prop) => state.db.client[prop] }),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  verifyManagerSession: vi.fn(async (_req, venueId) => {
    if (venueId && String(venueId) !== String(state.caller.venue_id)) {
      return { error: { status: 403, code: 'FORBIDDEN', message: 'Not Authorized For This Venue' } };
    }
    return { staff: state.caller };
  }),
  // The policy rows are installed OFF; staffSecondFactor.test.js covers ON.
  guardStaffSecondFactor: vi.fn(async () => true),
  invalidateCommanderStaffCache: vi.fn(),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => {}, AuditActions: { STAFF_ADD: 'a' } }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));

const MANAGER = { id: 'mgr-1', venue_id: 42, role: 'manager', user_id: 'u-mgr', linked_user_id: 'u-mgr', permissions: {}, is_active: true };
const OWNER = { id: 'own-1', venue_id: 42, role: 'owner', user_id: 'u-own', linked_user_id: 'u-own', permissions: {}, is_active: true };

async function post(body) {
  const { default: handler } = await import(process.env.W2C_STAFF_INDEX || '../../pages/api/staff/index.js');
  const res = mockRes();
  await handler({ method: 'POST', query: {}, headers: {}, socket: {}, body: { venue_id: 42, ...body } }, res);
  return res;
}
const created = () => state.db.tables.commander_staff.filter((r) => !['mgr-1', 'own-1'].includes(r.id));

beforeEach(() => {
  vi.resetModules();
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  state.db = createMemoryDb({
    commander_staff: [MANAGER, OWNER],
    poker_venues: [{ id: 42, name: 'Test Room' }],
    commander_members: [],
  });
  state.db.rpcHandlers.fn_staff_pin_taken = async () => ({ data: false, error: null });
  state.caller = { ...MANAGER };
});

describe('restricted', () => {
  it('a manager cannot create a staff member who holds manage_billing', async () => {
    const res = await post({ name: 'Shell Account', role: 'cashier', pin_code: '4821', permissions: { manage_billing: true } });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.message).toBe('Only An Owner Can Grant This Permission');
    expect(created()).toEqual([]);
    expect(state.db.tables.commander_members).toEqual([]);
  });

  it('a manager cannot create a row with the catch-all or an unknown flag', async () => {
    for (const permissions of [{ all: true }, { super_admin: true }]) {
      const res = await post({ name: 'Shell Account', role: 'dealer', permissions });
      expect(res.statusCode).toBe(403);
      expect(created()).toEqual([]);
    }
  });

  it('a manager cannot hand a new row a permission the manager does not hold', async () => {
    state.caller = { ...MANAGER, permissions: { view_reports: false } };
    const res = await post({ name: 'New Dealer', role: 'dealer', permissions: { view_reports: true } });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.message).toBe('You Cannot Grant A Permission You Do Not Have');
    expect(created()).toEqual([]);
  });

  it('permissions that are not an object are refused', async () => {
    const res = await post({ name: 'New Dealer', role: 'dealer', permissions: ['manage_billing'] });
    expect(res.statusCode).toBe(400);
    expect(created()).toEqual([]);
  });

  it('a manager still cannot create an owner', async () => {
    const res = await post({ name: 'Second Owner', role: 'owner' });
    expect(res.statusCode).toBe(403);
    expect(created()).toEqual([]);
  });
});

describe('legitimate', () => {
  it('a manager creates a dealer with the role defaults the staff page sends', async () => {
    const { DEFAULT_PERMISSIONS } = await import('@smarter-poker/commander-shared/lib/commander/roleAccess');
    const res = await post({ name: 'Dana Dealer', role: 'dealer', pin_code: '4821', permissions: { ...DEFAULT_PERMISSIONS.dealer } });
    expect(res.statusCode).toBe(201);
    expect(created()).toHaveLength(1);
    expect(created()[0].role).toBe('dealer');
  });

  it('a manager may grant a permission the manager holds', async () => {
    const res = await post({ name: 'Flo Floor', role: 'floor', permissions: { view_reports: true } });
    expect(res.statusCode).toBe(201);
    expect(created()[0].permissions).toEqual({ view_reports: true });
  });

  it('an owner may create a row with manage_billing', async () => {
    state.caller = { ...OWNER };
    const res = await post({ name: 'Bill Keeper', role: 'manager', permissions: { manage_billing: true } });
    expect(res.statusCode).toBe(201);
    expect(created()[0].permissions).toEqual({ manage_billing: true });
  });

  it('no permissions at all still creates the row', async () => {
    const res = await post({ name: 'Plain Brush', role: 'brush' });
    expect(res.statusCode).toBe(201);
    expect(created()[0].permissions).toEqual({});
  });
});
