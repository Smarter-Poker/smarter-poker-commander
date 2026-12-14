/**
 * 2026-12-08 security wave, fixer C2: F3.2, F3.8, F3.10 and the staff
 * check-in found on the way. A valid staff session proves ONE room; these
 * routes acted on a row of any room. Real handlers, real auth.js, mock DB.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRes, makeDb, filterValue, staffRows } from '../helpers/c2Harness';

process.env.COMMANDER_STAFF_SESSION_SECRET = 'c2-test-staff-session-secret';
// The server client refuses to run without its service key (never the anon key), so the tests name one.
process.env.SUPABASE_SERVICE_ROLE_KEY = 'c2-test-service-key';

let db = makeDb();
const client = () => ({
  from: (t) => db.client.from(t), rpc: (f, p) => db.client.rpc(f, p), auth: { getUser: (t) => db.client.auth.getUser(t) },
});
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/errorMonitoring', () => ({ captureException: vi.fn() }));

const { signStaffSession } = await import('../../src/lib/commander/auth');
const { signDeviceCredential } = await import('../../src/lib/commander/deviceCredential');
const { default: buyin } = await import('../../pages/api/sessions/[id]/buyin.js');
const { default: checkout } = await import('../../pages/api/sessions/[id]/checkout.js');
const { default: sessionById } = await import('../../pages/api/sessions/[id].js');
const { default: sessionsByVenue } = await import('../../pages/api/sessions/venue/[venueId].js');
const { default: sessionsIndex } = await import('../../pages/api/sessions/index.js');
const { default: addTime } = await import('../../pages/api/dealer/sessions/[id]/add-time.js');
const { default: endSession } = await import('../../pages/api/dealer/sessions/[id]/end.js');
const { default: dealerScan } = await import('../../pages/api/tables/dealer-scan.js');

const ROOM_A = 12;
const ROOM_B = 34;
const CASHIER_A = { id: 'cashier-a', venue_id: ROOM_A, role: 'cashier' };
const header = (row) => ({ 'x-staff-session': JSON.stringify(signStaffSession({ id: row.id, venue_id: row.venue_id, role: row.role })) });

const PLAYER_SESSIONS = {
  'sess-a': { id: 'sess-a', venue_id: ROOM_A, status: 'active', player_id: null, check_in_at: new Date(Date.now() - 3600e3).toISOString(), total_buyin: 100 },
  'sess-b': { id: 'sess-b', venue_id: ROOM_B, status: 'active', player_id: 'player-b', check_in_at: new Date(Date.now() - 3600e3).toISOString(), total_buyin: 100 },
  'sess-null': { id: 'sess-null', venue_id: null, status: 'active', player_id: null, check_in_at: new Date(Date.now() - 3600e3).toISOString(), total_buyin: 0 },
};
const TABLE_SESSIONS = {
  'ts-a': { id: 'ts-a', venue_id: ROOM_A, table_number: 3, seat_number: 1, status: 'active', started_at: new Date(Date.now() - 600e3).toISOString(), time_allocated_minutes: 60, time_added_minutes: 0 },
  'ts-b': { id: 'ts-b', venue_id: ROOM_B, table_number: 3, seat_number: 1, status: 'active', started_at: new Date(Date.now() - 600e3).toISOString(), time_allocated_minutes: 60, time_added_minutes: 0 },
  'ts-null': { id: 'ts-null', venue_id: null, table_number: 3, seat_number: 1, status: 'active', started_at: new Date(Date.now() - 600e3).toISOString(), time_allocated_minutes: 60, time_added_minutes: 0 },
};
const byId = (rows) => (calls, op) => {
  const row = rows[filterValue(calls, 'eq', 'id')] || null;
  if (op === 'update') return { data: row ? { ...row, ...calls.find((c) => c[0] === 'update')[1] } : null, error: null };
  return { data: row, error: null };
};

function seed() {
  db = makeDb();
  db.on('commander_staff', (calls, op, record) => {
    // dealer-scan looks staff up by QR code; the session check looks up by id.
    if (filterValue(calls, 'eq', 'qr_code') !== undefined) {
      const venue = filterValue(calls, 'eq', 'venue_id');
      return { data: String(venue) === String(ROOM_A) && filterValue(calls, 'eq', 'qr_code') === 'STAFF-12-dealer'
        ? [{ id: 'dealer-a', display_name: 'Alex', role: 'dealer', venue_id: ROOM_A }] : [], error: null };
    }
    return staffRows([CASHIER_A])(calls, op, record);
  });
  db.on('commander_player_sessions', byId(PLAYER_SESSIONS));
  db.on('commander_table_sessions', byId(TABLE_SESSIONS));
  db.on('commander_tables', (calls) => ({ data: { id: `tbl-${filterValue(calls, 'eq', 'venue_id')}`, mode: 'cash', table_number: 3 }, error: null }));
  db.on('commander_dealers', (calls, op) => (op === 'select'
    ? { data: String(filterValue(calls, 'eq', 'venue_id')) === String(ROOM_A) ? [{ id: 'dlr-a', name: 'Alex', employee_id: null, current_status: 'available', is_active: true }] : [], error: null }
    : { data: null, error: null }));
  db.on('commander_dealer_rotations', (calls, op) => (op === 'insert'
    ? { data: { id: 'rot-new', ...calls[0][1] }, error: null }
    : { data: [], error: null }));
  db.on('commander_games', (calls, op) => (op === 'select' ? { data: [{ id: 'game-1', table_id: 'tbl-12', game_type: 'NLH', stakes: '1/3', status: 'running' }], error: null } : { data: null, error: null }));
  db.on('commander_members', () => ({ data: [], error: null }));
  db.rpcHandler = (fn, params) => (fn === 'commander_txn_session_buyin'
    ? { data: { session: { ...PLAYER_SESSIONS[params.p_session_id], total_buyin: 150 }, new_total: 150 }, error: null }
    : { data: null, error: null });
}
const run = (handler, { method = 'POST', query = {}, body, headers = {} }) => {
  const res = makeRes();
  return handler({ method, query, body, headers, url: '/api/x' }, res).then(() => res);
};
const moneyWrites = () => [...db.rpcCalls.filter((c) => c.fn.startsWith('commander_txn')), ...db.calls.filter((c) => c.op !== 'select')];

beforeEach(seed);

describe('POST /api/sessions/[id]/buyin', () => {
  it('a same-room buy-in is recorded', async () => {
    const res = await run(buyin, { query: { id: 'sess-a' }, body: { amount: 50 }, headers: header(CASHIER_A) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.new_total).toBe(150);
    expect(db.rpcCalls).toEqual([{ fn: 'commander_txn_session_buyin', params: { p_session_id: 'sess-a', p_amount: 50, p_idempotency_key: null } }]);
  });
  it('a buy-in on another room session is refused and the ledger function is never called', async () => {
    const res = await run(buyin, { query: { id: 'sess-b' }, body: { amount: 50 }, headers: header(CASHIER_A) });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('WRONG_VENUE');
    expect(res.body.data).toBeUndefined();
    expect(db.rpcCalls).toHaveLength(0);
  });
  it('a session with no room is refused (fail closed), an unknown session is 404', async () => {
    const noRoom = await run(buyin, { query: { id: 'sess-null' }, body: { amount: 50 }, headers: header(CASHIER_A) });
    expect(noRoom.statusCode).toBe(403);
    const missing = await run(buyin, { query: { id: 'nope' }, body: { amount: 50 }, headers: header(CASHIER_A) });
    expect(missing.statusCode).toBe(404);
    expect(db.rpcCalls).toHaveLength(0);
  });
});

describe('POST /api/sessions/[id]/checkout', () => {
  it('a same-room checkout completes the session', async () => {
    const res = await run(checkout, { query: { id: 'sess-a' }, headers: header(CASHIER_A) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.session.status).toBe('completed');
  });
  it('another room session is refused: no row changes, no seats freed, no row returned', async () => {
    const res = await run(checkout, { query: { id: 'sess-b' }, headers: header(CASHIER_A) });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('WRONG_VENUE');
    expect(res.body.data).toBeUndefined();
    expect(moneyWrites()).toHaveLength(0);
    expect(db.calls.some((c) => c.table === 'commander_seats')).toBe(false);
  });
});

describe('F3.10: comparisons that failed open on a row with no room', () => {
  const cases = [
    ['dealer/sessions/[id]/add-time', addTime, { body: { minutes: 30 } }, 'ts'],
    ['dealer/sessions/[id]/end', endSession, {}, 'ts'],
    ['sessions/[id] PATCH', sessionById, { method: 'PATCH', body: { status: 'completed' } }, 'sess'],
  ];
  for (const [name, handler, extra, prefix] of cases) {
    it(`${name}: another room row and a row with no room are both refused before any write`, async () => {
      for (const id of [`${prefix}-b`, `${prefix}-null`]) {
        const res = await run(handler, { query: { id }, headers: header(CASHIER_A), ...extra });
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('WRONG_VENUE');
      }
      expect(db.calls.filter((c) => c.op !== 'select')).toHaveLength(0);
    });
  }
  it('dealer/sessions/[id]/add-time still works in the caller own room', async () => {
    db.on('commander_table_sessions', byId({ ...TABLE_SESSIONS, 'ts-a': { ...TABLE_SESSIONS['ts-a'], member_id: 'member-a' } }));
    db.on('commander_members', () => ({ data: { id: 'member-a', venue_id: ROOM_A, membership_status: 'active', membership_tier: 'standard' }, error: null }));
    const res = await run(addTime, { query: { id: 'ts-a' }, body: { minutes: 30 }, headers: header(CASHIER_A) });
    expect(res.statusCode).toBe(200);
  });
  it('sessions/venue/[venueId]: own room listed, another room refused', async () => {
    db.on('commander_player_sessions', () => ({ data: [PLAYER_SESSIONS['sess-a']], error: null }));
    const own = await run(sessionsByVenue, { method: 'GET', query: { venueId: String(ROOM_A) }, headers: header(CASHIER_A) });
    expect(own.statusCode).toBe(200);
    const other = await run(sessionsByVenue, { method: 'GET', query: { venueId: String(ROOM_B) }, headers: header(CASHIER_A) });
    expect(other.statusCode).toBe(403);
  });
});

describe('POST /api/sessions (staff check-in)', () => {
  it('staff check a player in at their own room, and are refused at another room', async () => {
    db.on('commander_player_sessions', (calls, op) => (op === 'insert' ? { data: { id: 'new', ...calls[0][1] }, error: null } : { data: null, error: null }));
    const own = await run(sessionsIndex, { body: { venue_id: ROOM_A, player_name: 'Walk In' }, headers: header(CASHIER_A) });
    expect(own.statusCode).toBe(201);
    const before = db.writes('commander_player_sessions').length;
    const other = await run(sessionsIndex, { body: { venue_id: ROOM_B, player_name: 'Walk In' }, headers: header(CASHIER_A) });
    expect(other.statusCode).toBe(403);
    expect(db.writes('commander_player_sessions')).toHaveLength(before);
  });
});

describe('POST /api/tables/dealer-scan', () => {
  const assigned = () => db.writes('commander_games');
  it('assigns the dealer in the caller room, taken from the session, not the body', async () => {
    const res = await run(dealerScan, { body: { qr_code: 'STAFF-12-dealer', table_number: 3 }, headers: header(CASHIER_A) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.dealer_name).toBe('Alex');
    expect(assigned()).toHaveLength(1);
    for (const read of [...db.reads('commander_games'), ...db.reads('commander_tables')]) {
      expect(filterValue(read.calls, 'eq', 'venue_id')).toBe(ROOM_A);
    }
  });
  it('a request naming another room is refused and nothing is assigned', async () => {
    const res = await run(dealerScan, { body: { venue_id: ROOM_B, qr_code: 'STAFF-34-dealer', table_number: 3 }, headers: header(CASHIER_A) });
    expect(res.statusCode).toBe(403);
    expect(assigned()).toHaveLength(0);
  });
  it('no credential is refused; a tablet may assign at its own table only', async () => {
    const anon = await run(dealerScan, { body: { venue_id: ROOM_A, qr_code: 'STAFF-12-dealer', table_number: 3 } });
    expect(anon.statusCode).toBe(401);
    expect(assigned()).toHaveLength(0);

    db.on('commander_venue_settings', () => ({ data: null, error: null }));
    const tablet = { 'x-device-credential': signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3 }) };
    const otherTable = await run(dealerScan, { body: { qr_code: 'STAFF-12-dealer', table_number: 9 }, headers: tablet });
    expect(otherTable.statusCode).toBe(403);
    expect(assigned()).toHaveLength(0);
    const ownTable = await run(dealerScan, { body: { qr_code: 'STAFF-12-dealer' }, headers: tablet });
    expect(ownTable.statusCode).toBe(200);
    expect(assigned()).toHaveLength(1);
  });
});
