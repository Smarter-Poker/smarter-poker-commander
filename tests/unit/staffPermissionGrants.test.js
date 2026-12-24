/**
 * F3.9 (2026-12-08): PATCH /api/staff/[id] must not let a manager raise their
 * own permissions, grant one they do not hold, or grant an owner-only flag.
 * Handler-level, against an in-memory commander_staff table.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb, mockRes } from './helpers/memoryDb';

const state = { db: null, caller: null };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => new Proxy({}, { get: (_t, prop) => state.db.client[prop] }),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  verifyManagerSession: vi.fn(async () => ({ staff: state.caller })),
  // The policy rows are installed OFF; staffSecondFactor.test.js covers ON.
  guardStaffSecondFactor: vi.fn(async () => true),
  invalidateCommanderStaffCache: vi.fn(),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => {}, AuditActions: { STAFF_UPDATE: 'u', STAFF_REMOVE: 'r' } }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));

const MANAGER = { id: 'mgr-1', venue_id: 42, role: 'manager', user_id: 'u-mgr', linked_user_id: 'u-mgr', permissions: {}, display_name: 'Morgan Manager', is_active: true };
const DEALER = { id: 'dlr-1', venue_id: 42, role: 'dealer', user_id: null, linked_user_id: null, permissions: {}, display_name: 'Dana Dealer', is_active: true };
const OWNER = { id: 'own-1', venue_id: 42, role: 'owner', user_id: 'u-own', linked_user_id: 'u-own', permissions: {}, display_name: 'Olive Owner', is_active: true };

async function patch(id, body) {
  const { default: handler } = await import('../../pages/api/staff/[id].js');
  const res = mockRes();
  await handler({ method: 'PATCH', query: { id }, headers: {}, socket: {}, body }, res);
  return res;
}
const row = (id) => state.db.tables.commander_staff.find((r) => r.id === id);

beforeEach(() => {
  vi.resetModules();
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  state.db = createMemoryDb({ commander_staff: [MANAGER, DEALER, OWNER] });
  state.caller = { ...MANAGER };
});

describe('restricted', () => {
  it('a manager cannot switch manage_billing on for themself', async () => {
    const res = await patch('mgr-1', { permissions: { manage_billing: true } });
    expect(res.statusCode).toBe(403);
    expect(row('mgr-1').permissions).toEqual({});
  });

  it('a manager cannot give themself the catch-all or an unknown flag', async () => {
    for (const permissions of [{ all: true }, { super_admin: true }]) {
      const res = await patch('mgr-1', { permissions });
      expect(res.statusCode).toBe(403);
      expect(row('mgr-1').permissions).toEqual({});
    }
  });

  it('a manager cannot grant an owner-only flag to somebody else', async () => {
    for (const permissions of [{ manage_billing: true }, { all: true }, { anything_new: true }]) {
      const res = await patch('dlr-1', { permissions });
      expect(res.statusCode).toBe(403);
      expect(res.body.error.message).toBe('Only An Owner Can Grant This Permission');
      expect(row('dlr-1').permissions).toEqual({});
    }
  });

  it('a manager cannot grant a permission they do not hold', async () => {
    state.caller = { ...MANAGER, permissions: { view_reports: false } };
    const res = await patch('dlr-1', { permissions: { view_reports: true } });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.message).toBe('You Cannot Grant A Permission You Do Not Have');
    expect(row('dlr-1').permissions).toEqual({});
  });

  it('a manager cannot change their own role, and an owner session matched by account is still "self"', async () => {
    const res = await patch('mgr-1', { role: 'floor', permissions: { manage_staff: true } });
    expect(res.statusCode).toBe(403);
    expect(row('mgr-1').role).toBe('manager');
    // A session row with no id (signed by account) editing the row linked to that account.
    state.caller = { venue_id: 42, role: 'manager', user_id: 'u-mgr', permissions: {} };
    expect((await patch('mgr-1', { permissions: { manage_billing: true } })).statusCode).toBe(403);
  });

  it('permissions that are not an object are refused', async () => {
    for (const permissions of [['manage_billing'], 'all', 7]) {
      expect((await patch('dlr-1', { permissions })).statusCode).toBe(400);
    }
    expect(row('dlr-1').permissions).toEqual({});
  });
});

describe('legitimate', () => {
  it('a manager edits a dealer the way the staff page does: full permissions object resent, one they hold switched on', async () => {
    const res = await patch('dlr-1', {
      display_name: 'Dana D.',
      permissions: { manage_staff: false, manage_games: false, manage_waitlist: true, manage_settings: false, view_analytics: false, send_notifications: false, issue_comps: false, view_reports: false, manage_billing: false },
    });
    expect(res.statusCode).toBe(200);
    expect(row('dlr-1').display_name).toBe('Dana D.');
    expect(row('dlr-1').permissions.manage_waitlist).toBe(true);
  });

  it('a manager saves their own profile with their unchanged permissions resent', async () => {
    const res = await patch('mgr-1', {
      phone: '5125550111',
      permissions: { manage_staff: true, manage_games: true, manage_waitlist: true, manage_settings: true, view_analytics: true, send_notifications: true, issue_comps: true, view_reports: true, manage_billing: false },
    });
    expect(res.statusCode).toBe(200);
    expect(row('mgr-1').phone).toBe('5125550111');
  });

  it('an owner can grant billing to a manager', async () => {
    state.caller = { ...OWNER };
    const res = await patch('mgr-1', { permissions: { manage_billing: true } });
    expect(res.statusCode).toBe(200);
    expect(row('mgr-1').permissions).toEqual({ manage_billing: true });
  });

  it('a manager can switch a permission off, and can keep one an owner already granted', async () => {
    row('dlr-1').permissions = { manage_billing: true };
    const res = await patch('dlr-1', { permissions: { manage_billing: true, manage_waitlist: false } });
    expect(res.statusCode).toBe(200);
    expect(row('dlr-1').permissions).toEqual({ manage_billing: true, manage_waitlist: false });
  });
});
