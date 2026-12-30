import { beforeEach, expect, it, vi } from 'vitest';
import { qualificationReason, rosterStatus } from '../../src/lib/commander/freerollRoster';
import { mockRes, promiseLike } from './helpers/memoryDb';
const fixture = vi.hoisted(() => ({ staff: null, player: null, pages: [], reads: [], rpc: vi.fn() }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardWriteStaff: async req => req.method === 'GET' || fixture.staff,
  verifyStaffSession: async () => ({ staff: fixture.staff }),
  getUser: async () => fixture.player,
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({
  rpc: fixture.rpc,
  from(table) {
    const read = { table, filters: {} };
    fixture.reads.push(read);
    const query = {
      select(columns) { read.columns = columns; return query; },
      neq(key, value) { expect([key, value]).toEqual(['commander_unlisted', true]); return query; },
      eq(key, value) { read.filters[key] = value; return query; },
      order() { return query; },
      range(offset, end) { read.range = [offset, end]; return query; },
      maybeSingle() { return promiseLike({ data: { id: 'event', venue_id: 7 } }); },
      then(resolve, reject) { return Promise.resolve({ data: fixture.pages.shift() || [] }).then(resolve, reject); },
    };
    return query;
  },
}) }));
import handler from '../../pages/api/freerolls/[id]/qualifications';

const rowId = '01234567-4321-4321-8321-123456789012';
async function call(method, body = {}) {
  const res = mockRes();
  await handler({ method, body, query: { id: 'event' }, headers: {} }, res);
  return res;
}
beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture';
  fixture.staff = { venue_id: 7, role: 'floor' }; fixture.player = null;
  fixture.reads = []; fixture.pages = []; fixture.rpc.mockReset();
});

it('loads the complete staff roster including attendance after the first database page', async () => {
  fixture.pages = [Array.from({ length: 500 }, (_, i) => ({ id: i })), [{ id: 501 }]];
  const res = await call('GET');
  expect(res.body.data.qualifications).toHaveLength(501);
  expect(fixture.reads.slice(1).map(r => r.range)).toEqual([[0, 499], [500, 999]]);
  expect(fixture.reads[1].columns).toContain('attendance:commander_freeroll_attendance');
});

it('keeps the player-facing read scoped to their own qualification and excludes staff attendance', async () => {
  fixture.staff = null; fixture.player = { id: 'member' };
  expect((await call('GET')).statusCode).toBe(200);
  expect(fixture.reads[1].filters).toEqual({ freeroll_id: 'event', player_id: 'member' });
  expect(fixture.reads[1].columns).not.toContain('attendance');
});

it('refuses other venues, unauthorized roles, and out-of-order transitions', async () => {
  fixture.staff = { venue_id: 7, role: 'dealer' };
  expect((await call('PATCH', { qualification_id: rowId, action: 'register' })).statusCode).toBe(403);
  expect(fixture.rpc).not.toHaveBeenCalled();
  fixture.staff = { venue_id: 8, role: 'floor' };
  expect((await call('PATCH', { qualification_id: rowId, action: 'register' })).statusCode).toBe(403);
  expect(fixture.rpc).not.toHaveBeenCalled();
  fixture.staff = { venue_id: 7, role: 'floor' };
  fixture.rpc.mockImplementation(() => promiseLike({ data: 'registration_required' }));
  expect((await call('PATCH', { qualification_id: rowId, action: 'check_in' })).statusCode).toBe(409);
  expect(fixture.rpc).toHaveBeenCalledWith('commander_freeroll_mark_attendance', {
    p_venue_id: 7, p_freeroll_id: 'event', p_qualification_id: rowId, p_action: 'check_in',
  });
});

it('reports recorded attendance and the reason a player qualified', () => {
  const event = { qualification_type: 'cash_hours', qualification_threshold: 10 };
  const row = { is_qualified: true, manually_added: true, hours_logged: 4 };
  expect(qualificationReason(event, row)).toBe('Approved By Staff');
  expect(qualificationReason(event, { ...row, hours_logged: 12 })).toBe('12 of 10 cash-game hours');
  expect(rosterStatus(row)).toBe('Qualified');
  expect(rosterStatus({ ...row, attendance: { registered_at: 'today' } })).toBe('Registered');
  expect(rosterStatus({ ...row, attendance: { checked_in_at: 'today' } })).toBe('Checked In');
});
