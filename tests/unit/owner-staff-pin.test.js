import { beforeEach, expect, it, vi } from 'vitest';
import { promiseLike } from './helpers/memoryDb';

const f = vi.hoisted(() => ({
  guardUser: vi.fn(), verifyManagerSession: vi.fn(), verifyPinSession: vi.fn(),
  createClient: vi.fn(), logAction: vi.fn(), query: vi.fn(), rpc: vi.fn(), writes: [],
}));
vi.mock('../../src/lib/commander/auth', () => ({
  guardUser: f.guardUser,
  verifyManagerSession: f.verifyManagerSession,
  invalidateCommanderStaffCache: vi.fn(),
}));
vi.mock('../../src/lib/auth/pinSession.js', () => ({ verifyPinSession: f.verifyPinSession, readSessionCookieFromHeader: x => x }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: f.createClient }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: f.logAction, AuditActions: { STAFF_UPDATE: 'staff.update' } }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: {} }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));
import handler from '../../pages/api/admin/owner-staff-pin';

function from(table) {
  const conditions = {};
  const chain = {
    eq(key, value) { conditions[key] = value; return this; },
    is(key, value) { conditions[key] = value; return this; },
    in(key, value) { conditions[key] = value; return this; },
    or(value) { conditions.ownerLink = value; return this; },
    select() { return this; },
    update(value) { f.writes.push({ value, conditions }); return this; },
    maybeSingle() { return f.query(table, conditions); },
  };
  return chain;
}

async function call(method, body = {}) {
  const res = { code: 200, setHeader: vi.fn(), status(code) { this.code = code; return this; }, json(result) { this.body = result; } };
  await handler({ method, headers: { cookie: 'fixture' }, body }, res);
  return res;
}

beforeEach(() => {
  vi.resetAllMocks();
  f.writes.length = 0;
  f.guardUser.mockResolvedValue({ id: 'owner' });
  f.verifyPinSession.mockResolvedValue({ userId: 'owner' });
  f.verifyManagerSession.mockImplementation(async (_req, venue) => venue && venue !== 3709
    ? { error: { status: 403 } } : { staff: { id: 'owner-staff', role: 'owner', venue_id: 3709 } });
  f.createClient.mockReturnValue({ from, rpc: f.rpc });
  f.rpc.mockImplementation(() => promiseLike({ data: false }));
  f.query.mockImplementation(table => promiseLike({ data: {
    commander_staff: { id: 'owner-staff' },
    commander_subscriptions: { owner_id: 'owner' },
    poker_venues: { name: 'Fixture Club' },
  }[table] }));
});

it('shows only the selected owned club and never returns a PIN or hash', async () => {
  const res = await call('GET');
  expect(res.code).toBe(200);
  expect(res.body.data).toEqual({ venueId: 3709, venueName: 'Fixture Club', canEnroll: true });
  expect(f.writes).toHaveLength(0);
});

it('requires the same authenticated owner and a verified Admin PIN before doing any lookup', async () => {
  f.verifyPinSession.mockResolvedValue({ userId: 'someone-else' });
  expect((await call('POST', { venueId: 3709, pin: '8526' })).code).toBe(401);
  expect(f.query).not.toHaveBeenCalled();
  expect(f.writes).toHaveLength(0);
});

it('won’t apply a submitted PIN if the selected club or subscription owner has changed', async () => {
  expect((await call('POST', { venueId: 1996, pin: '8526' })).code).toBe(403);
  f.query.mockImplementation(table => promiseLike({ data: table === 'commander_staff' ? { id: 'owner-staff' } : { owner_id: 'new-owner' } }));
  expect((await call('POST', { venueId: 3709, pin: '8526' })).code).toBe(403);
  expect(f.writes).toHaveLength(0);
});

it('uses the existing hashing trigger path with atomic empty-PIN predicates and a redacted audit', async () => {
  const res = await call('POST', { venueId: 3709, pin: '8526' });
  expect(res.code).toBe(200);
  expect(res.body.data).toEqual({ venueId: 3709, canEnroll: false });
  expect(f.writes).toEqual([{ value: { pin_code: '8526' }, conditions: {
    id: 'owner-staff', venue_id: 3709, role: 'owner', is_active: true,
    ownerLink: 'user_id.eq.owner,linked_user_id.eq.owner', pin_code: null, pin_hash: null,
  } }]);
  const audit = f.logAction.mock.calls[0][1];
  expect(audit.req).not.toHaveProperty('body');
  expect(JSON.stringify(audit)).not.toContain('8526');
  expect(audit.changes.pin_code).toBe('[REDACTED]');
  expect(JSON.stringify(res.body)).not.toContain('8526');
});

it('refuses a concurrent enrollment winner without overwriting it or minting a success audit', async () => {
  f.query.mockImplementation((table, conditions) => promiseLike({ data: table === 'commander_subscriptions'
    ? { owner_id: 'owner' } : 'pin_hash' in conditions ? null : { id: 'owner-staff' } }));
  expect((await call('POST', { venueId: 3709, pin: '8526' })).code).toBe(409);
  expect(f.logAction).not.toHaveBeenCalled();
});

it('rejects invalid and duplicate PINs without attempting writes', async () => {
  expect((await call('POST', { venueId: 3709, pin: '10000' })).code).toBe(400);
  f.rpc.mockImplementation(() => promiseLike({ data: true }));
  expect((await call('POST', { venueId: 3709, pin: '8526' })).code).toBe(409);
  expect(f.writes).toHaveLength(0);
});
