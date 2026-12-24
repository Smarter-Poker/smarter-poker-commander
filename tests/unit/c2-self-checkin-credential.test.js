/**
 * 2026-12-08 security wave, fixer C2: F3.5.
 * POST /api/checkin/self took a member number or phone number as the
 * credential and answered with balances and waitlist capabilities.
 * Real handler, real auth.js, Supabase mock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRes, makeDb, filterValue, staffRows } from '../helpers/c2Harness';

process.env.COMMANDER_STAFF_SESSION_SECRET = 'c2-test-staff-session-secret';
// The server client refuses to run without its service key (never the anon key), so the tests name one.
process.env.SUPABASE_SERVICE_ROLE_KEY = 'c2-test-service-key';

let db = makeDb();
let limiter = () => ({ ok: true });
const client = () => ({
  from: (t) => db.client.from(t), rpc: (f, p) => db.client.rpc(f, p), auth: { getUser: (t) => db.client.auth.getUser(t) },
});
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client() }));
// The route counts through apiRateLimit's rateLimit since LOAD-MODEL-CARD-ROOM-1
// (publicRoomBudget.mjs); provenCallerKey stays real.
vi.mock('../../src/lib/apiRateLimit', async (importOriginal) => ({ ...(await importOriginal()), rateLimit: (...a) => limiter(...a) }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { signStaffSession, verifyWaitlistSelfToken } = await import('../../src/lib/commander/auth');
const { signDeviceCredential } = await import('../../src/lib/commander/deviceCredential');
const { default: handler } = await import('../../pages/api/checkin/self.js');

const ROOM_A = 12;
const ROOM_B = 34;
const CARD = `CMD-${ROOM_A}-a1b2c3d4`;
const MEMBER = {
  id: 'member-uuid-1', venue_id: ROOM_A, user_id: 'user-uuid-1', qr_code: CARD, member_number: 'RC-00042', phone: '5125550101',
  first_name: 'Jordan', last_name: 'Lee', membership_tier: 'vip', membership_status: 'active',
  total_visits: 7, last_visit: new Date().toISOString(), time_balance_minutes: 90, comp_balance: 25,
};
const FRONT_DESK_A = { id: 'staff-a', venue_id: ROOM_A, role: 'brush' };
const staffHeader = (row) => JSON.stringify(signStaffSession({ id: row.id, venue_id: row.venue_id, role: row.role }));

function seed() {
  db = makeDb();
  limiter = () => ({ ok: true });
  db.on('commander_staff', staffRows([FRONT_DESK_A]));
  db.on('commander_members', (calls, op) => {
    if (op !== 'select') return { data: null, error: null };
    const venue = filterValue(calls, 'eq', 'venue_id');
    const hit = ['qr_code', 'member_number', 'phone'].some((col) => filterValue(calls, 'eq', col) === MEMBER[col]);
    return { data: hit && String(venue) === String(MEMBER.venue_id) ? [MEMBER] : [], error: null };
  });
  db.on('commander_table_sessions', () => ({ data: [], error: null }));
  db.on('poker_venues', () => ({ data: { id: ROOM_A, name: 'River Club' }, error: null }));
  db.on('commander_games', () => ({ data: [{ id: 'g1', game_type: 'NLH', stakes: '1/3', status: 'running' }], error: null }));
  db.on('commander_waitlist', () => ({ data: [
    { id: 'wl-own', game_type: 'NLH', stakes: '1/3', status: 'waiting', player_id: 'user-uuid-1', player_name: 'Jordan Lee' },
    { id: 'wl-name', game_type: 'PLO', stakes: '2/5', status: 'waiting', player_id: null, player_name: 'Jordan Lee' },
    { id: 'wl-other', game_type: 'NLH', stakes: '1/3', status: 'waiting', player_id: 'someone-else', player_name: 'Pat Doe' },
  ], error: null }));
  db.rpcHandler = (fn) => (fn === 'fn_rate_limit_blocked' ? { data: 0, error: null } : { data: { allowed: true }, error: null });
}

const post = ({ code, headers = {} }) => {
  const res = makeRes();
  return handler({ method: 'POST', headers, body: { code }, socket: { remoteAddress: '203.0.113.9' }, url: '/api/checkin/self' }, res).then(() => res);
};
const memberReads = () => db.reads('commander_members');

beforeEach(seed);

describe('POST /api/checkin/self', () => {
  it('a member number or phone number with no credential is refused and never looked up', async () => {
    for (const code of [MEMBER.member_number, MEMBER.phone, '(512) 555-0101']) {
      const res = await post({ code });
      expect(res.statusCode).toBe(401);
      expect(res.body.error.code).toBe('CREDENTIAL_REQUIRED');
      expect(res.body.data).toBeUndefined();
    }
    expect(memberReads()).toHaveLength(0);
    expect(db.writes('commander_members')).toHaveLength(0);
  });

  it('the card QR alone shows status only: no balances, no waitlist ids, no capabilities', async () => {
    const res = await post({ code: CARD });
    expect(res.statusCode).toBe(200);
    const d = res.body.data;
    expect(d.limited).toBe(true);
    expect(d.member.first_name).toBe('Jordan');
    expect(d.venue.name).toBe('River Club');
    expect(d).not.toHaveProperty('comp_balance');
    expect(d).not.toHaveProperty('time_balance_minutes');
    expect(d.member).not.toHaveProperty('total_visits');
    expect(d.waitlist_entries).toHaveLength(2);
    for (const entry of d.waitlist_entries) {
      expect(entry).not.toHaveProperty('id');
      expect(entry).not.toHaveProperty('status_token');
    }
    const wire = JSON.stringify(res.body);
    for (const secret of ['wl-own', 'wl-name', 'RC-00042', '5125550101', 'member-uuid-1', 'user-uuid-1']) expect(wire).not.toContain(secret);
    // The card lookup is bound to the room named in the card.
    expect(filterValue(memberReads()[0].calls, 'eq', 'venue_id')).toBe(String(ROOM_A));
  });

  it('a signed-in account that is not the member still gets the status view only', async () => {
    db.authUser = async () => ({ data: { user: { id: 'stranger-uuid' } }, error: null });
    const res = await post({ code: CARD, headers: { authorization: 'Bearer some.jwt.value' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.limited).toBe(true);
    expect(res.body.data).not.toHaveProperty('comp_balance');
  });

  it('the member signed in to their own account gets balances and a capability for their own entry only', async () => {
    db.authUser = async () => ({ data: { user: { id: 'user-uuid-1' } }, error: null });
    const res = await post({ code: CARD, headers: { authorization: 'Bearer some.jwt.value' } });
    expect(res.statusCode).toBe(200);
    const d = res.body.data;
    expect(d.limited).toBe(false);
    expect(d.comp_balance).toBe(25);
    expect(d.time_balance_minutes).toBe(90);
    const own = d.waitlist_entries.find((w) => w.id === 'wl-own');
    expect(verifyWaitlistSelfToken('wl-own', own.status_token)).toBe(true);
    // The entry matched by name alone is listed without an id or capability.
    const byName = d.waitlist_entries.find((w) => w.game_type === 'PLO');
    expect(byName).not.toHaveProperty('id');
    expect(byName).not.toHaveProperty('status_token');
  });

  it('a kiosk paired with the room checks a member in by member number or phone, with balances', async () => {
    const kiosk = signDeviceCredential({ kind: 'kiosk', venue_id: ROOM_A });
    for (const code of [MEMBER.member_number, MEMBER.phone, CARD]) {
      const res = await post({ code, headers: { 'x-device-credential': kiosk } });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.limited).toBe(false);
      expect(res.body.data.comp_balance).toBe(25);
      expect(res.body.data.waitlist_entries.map((w) => w.id).sort()).toEqual(['wl-name', 'wl-own']);
    }
    for (const read of memberReads()) expect(filterValue(read.calls, 'eq', 'venue_id')).toBe(String(ROOM_A));
  });

  it('a staff session of the room works the same way', async () => {
    const res = await post({ code: MEMBER.member_number, headers: { 'x-staff-session': staffHeader(FRONT_DESK_A) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.comp_balance).toBe(25);
  });

  it('a kiosk paired with another room cannot look this room member up, by any identifier', async () => {
    const otherKiosk = signDeviceCredential({ kind: 'kiosk', venue_id: ROOM_B });
    for (const code of [MEMBER.member_number, MEMBER.phone, CARD]) {
      const res = await post({ code, headers: { 'x-device-credential': otherKiosk } });
      expect(res.statusCode).toBe(404);
      expect(res.body.data).toBeUndefined();
    }
    for (const read of memberReads()) expect(filterValue(read.calls, 'eq', 'venue_id')).toBe(String(ROOM_B));
  });

  it('a forged device credential is refused outright', async () => {
    const res = await post({ code: MEMBER.member_number, headers: { 'x-device-credential': 'eyJ2IjoxfQ.forged' } });
    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe('DEVICE_CREDENTIAL_INVALID');
    expect(memberReads()).toHaveLength(0);
  });

  it('a wrong card code is counted against the room, and a locked room refuses before any lookup', async () => {
    const miss = await post({ code: `CMD-${ROOM_A}-ffffffff` });
    expect(miss.statusCode).toBe(404);
    const hit = db.rpcCalls.find((c) => c.fn === 'fn_rate_limit_hit');
    expect(hit.params).toMatchObject({ p_identifier: `venue:${ROOM_A}`, p_endpoint: 'checkin/self:fail', p_identifier_type: 'venue' });

    seed();
    db.rpcHandler = (fn) => (fn === 'fn_rate_limit_blocked' ? { data: 120, error: null } : { data: null, error: null });
    const locked = await post({ code: CARD });
    expect(locked.statusCode).toBe(429);
    expect(memberReads()).toHaveLength(0);
  });

  it('fails closed: an unreadable limiter refuses the no-sign-in path, a throwing limiter refuses everyone', async () => {
    db.rpcHandler = () => ({ data: null, error: { message: 'limiter down' } });
    const res = await post({ code: CARD });
    expect(res.statusCode).toBe(503);
    expect(res.body.data).toBeUndefined();
    expect(memberReads()).toHaveLength(0);

    seed();
    limiter = () => { throw new Error('boom'); };
    const thrown = await post({ code: CARD });
    expect(thrown.statusCode).toBe(429);
    expect(memberReads()).toHaveLength(0);
  });
});
