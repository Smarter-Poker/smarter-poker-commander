/** Staff API rules behind the Staff page, run against an in-memory table. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb, mockRes } from './helpers/memoryDb';

const state = { db: null, caller: null, log: [] };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => new Proxy({}, { get: (_t, prop) => state.db.client[prop] }),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  verifyManagerSession: vi.fn(async () => ({ staff: state.caller })),
  guardManager: vi.fn(async () => state.caller),
  guardStaffSecondFactor: vi.fn(async () => true),
  invalidateCommanderStaffCache: vi.fn(),
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: async (action) => { state.log.push(action); },
  AuditActions: { STAFF_UPDATE: 'update', STAFF_REMOVE: 'remove', STAFF_ADD: 'add' },
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));

const OWNER = { id: 'own-1', venue_id: 42, role: 'owner', user_id: 'u-own', linked_user_id: null, permissions: {}, display_name: 'Olive', is_active: true, email: null, member_id: null };
const DEALER = { id: 'dlr-1', venue_id: 42, role: 'dealer', user_id: null, linked_user_id: 'u-dlr', permissions: {}, display_name: 'Dana', is_active: true, email: null, member_id: null };
const CASHIER = { id: 'csh-1', venue_id: 42, role: 'cashier', user_id: null, linked_user_id: null, permissions: {}, display_name: 'Cal', is_active: true, email: 'Cal@Club.com', member_id: null };

async function call(path, req) {
  const { default: handler } = await import(path);
  const res = mockRes();
  await handler({ headers: {}, socket: {}, query: {}, ...req }, res);
  return res;
}
const patch = (id, body) => call('../../pages/api/staff/[id].js', { method: 'PATCH', query: { id }, body });
const row = (id) => state.db.tables.commander_staff.find((r) => r.id === id);

beforeEach(() => {
  vi.resetModules();
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  state.log = [];
  state.caller = { ...OWNER };
  state.db = createMemoryDb({
    commander_staff: [OWNER, DEALER, CASHIER],
    commander_dealers: [{ id: 'd1', venue_id: 42, employee_id: 'dlr-1', user_id: null, name: 'Dana', is_active: true }],
    commander_members: [
      { id: 'm1', venue_id: 42, user_id: 'u-dlr', email: null, member_number: 'EMP-1', member_type: 'employee' },
      { id: 'm2', venue_id: 42, user_id: 'u-dlr', email: null, member_number: 'P-100', member_type: 'player' },
      { id: 'm3', venue_id: 42, user_id: null, email: 'cal@club.com', member_number: 'P-200', member_type: 'player' },
      { id: 'm4', venue_id: 7, user_id: 'u-own', email: null, member_number: 'OTHER-CLUB', member_type: 'player' },
    ],
  });
});

describe('PATCH /api/staff/[id]', () => {
  it('refuses to deactivate your own account, but still saves your other fields', async () => {
    const res = await patch('own-1', { is_active: false });
    expect(res.statusCode).toBe(400);
    expect(row('own-1').is_active).toBe(true);
    expect((await patch('own-1', { phone: '555', is_active: true })).statusCode).toBe(200);
  });

  it('logs a deactivation as a removal and takes the dealer off the roster', async () => {
    expect((await patch('dlr-1', { is_active: false })).statusCode).toBe(200);
    expect(state.log).toEqual(['remove']);
    expect(state.db.tables.commander_dealers[0].is_active).toBe(false);
    await patch('dlr-1', { phone: '1', is_active: false });
    expect(state.log).toEqual(['remove', 'update']);
  });

  it('never leaves a venue without an owner', async () => {
    const res = await patch('own-1', { role: 'manager' });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('LAST_OWNER');
    expect(row('own-1').role).toBe('owner');
    state.db.tables.commander_staff.push({ ...OWNER, id: 'own-2', user_id: 'u-2' });
    expect((await patch('own-1', { role: 'manager' })).statusCode).toBe(200);
  });
});

describe('GET /api/staff/venue/[venueId]: what the Staff page reads', () => {
  it('returns the linked card: player card first, email in any case, never another club', async () => {
    const res = await call('../../pages/api/staff/venue/[venueId].js', { method: 'GET', query: { venueId: '42', include_inactive: 'true' } });
    expect(res.statusCode).toBe(200);
    const cards = Object.fromEntries(res.body.data.staff.map((s) => [s.id, s.linked_member_number]));
    expect(cards).toEqual({ 'own-1': null, 'dlr-1': 'P-100', 'csh-1': 'P-200' });
    for (const s of res.body.data.staff) {
      expect(s).not.toHaveProperty('pin_hash');
      expect(s).not.toHaveProperty('pin_code');
    }
  });
});
