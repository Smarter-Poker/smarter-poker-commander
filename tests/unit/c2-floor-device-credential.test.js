/**
 * 2026-12-08 security wave, fixer C2: F1.1 / F3.4 / F1.2.
 * The table tablet feeds answered anyone, for any room, with private fields.
 * These run the real handlers and the real auth.js against a Supabase mock.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRes, makeDb, filterValue, staffRows } from '../helpers/c2Harness';
import { deskPatch } from './helpers/cmdRpcHarness';

process.env.COMMANDER_STAFF_SESSION_SECRET = 'c2-test-staff-session-secret';
// The server client refuses to run without its service key (never the anon key), so the tests name one.
process.env.SUPABASE_SERVICE_ROLE_KEY = 'c2-test-service-key';

let db = makeDb();
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({
  from: (t) => db.client.from(t), rpc: (f, p) => db.client.rpc(f, p), auth: { getUser: (t) => db.client.auth.getUser(t) },
}) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({
  from: (t) => db.client.from(t), rpc: (f, p) => db.client.rpc(f, p), auth: { getUser: (t) => db.client.auth.getUser(t) },
}) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}) }));

const { signStaffSession } = await import('../../src/lib/commander/auth');
const dc = await import('../../src/lib/commander/deviceCredential');
const { default: tabletData } = await import('../../pages/api/dealer/tablet-data.js');
const { default: dealerCurrent } = await import('../../pages/api/dealer/current.js');
const { default: deviceToken } = await import('../../pages/api/dealer/device-token.js');

const ROOM_A = 12;
const ROOM_B = 34;
const staffHeader = (row) => JSON.stringify(signStaffSession({ id: row.id, venue_id: row.venue_id, role: row.role }));
const DEALER_A = { id: 'staff-a', venue_id: ROOM_A, role: 'dealer' };
const MANAGER_A = { id: 'mgr-a', venue_id: ROOM_A, role: 'manager' };

const startedAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
const SESSION_ROW = {
  id: 'sess-uuid-1', member_id: 'member-uuid-1', player_name: 'Jordan Alexander Lee', table_number: 3, seat_number: 2,
  status: 'active', missed_blinds: 0, membership_tier: 'vip', member_number: 'RC-00042',
  time_allocated_minutes: 120, time_added_minutes: 0, started_at: startedAt, paused_at: null, total_paused_minutes: 0,
};

/** A room with one table, one seated member and one dealer; versions per room. */
function seedRoom({ versions = {} } = {}) {
  db = makeDb();
  db.on('commander_staff', staffRows([DEALER_A, MANAGER_A]));
  db.on('commander_tables', (calls) => {
    const venue = filterValue(calls, 'eq', 'venue_id');
    return { data: [{ id: 'tbl-1', venue_id: venue ?? ROOM_A, table_number: 3, max_seats: 9, mode: 'cash', status: 'in_use', game_type: 'NLH', stakes: '1/3' }], error: null };
  });
  db.on('commander_table_sessions', () => ({ data: [SESSION_ROW], error: null }));
  db.on('commander_dealer_rotations', () => ({ data: [{ id: 'rot-1', dealer_id: 'dealer-uuid-1', dealer_name: 'Alex Morgan', table_number: 3, started_at: startedAt }], error: null }));
  db.on('commander_dealers', () => ({ data: { id: 'dealer-uuid-1', name: 'Alex Morgan', employee_id: 'EMP-7781', skill_level: 'senior' }, error: null }));
  db.on('commander_high_hands', () => ({ data: [{ id: 'hh1', player_name: 'Sam Rivera', notes: 'Quad Aces', hand_rank: '900', verified_at: startedAt, created_at: startedAt }], error: null }));
  db.on('commander_table_seats', () => ({ data: [], error: null }));
  db.on('commander_venue_settings', (calls, op) => {
    if (op !== 'select') return { data: null, error: null };
    const venue = filterValue(calls, 'eq', 'venue_id');
    const v = versions[String(venue)];
    return { data: { venue_id: venue, venue_type: 'texas', desk_customization: v ? { tc_config: { device_credential_version: v } } : {} }, error: null };
  });
}

const get = (handler, { query, headers = {} }) => {
  const res = makeRes();
  return handler({ method: 'GET', headers, query, url: '/api/dealer/x' }, res).then(() => res);
};
const tabletToken = (venue, table, version = 0) => dc.signDeviceCredential({ kind: 'tablet', venue_id: venue, table_number: table, version });

beforeEach(() => seedRoom());

describe('GET /api/dealer/tablet-data', () => {
  it('an anonymous caller gets no private field and writes nothing', async () => {
    const res = await get(tabletData, { query: { table: '3', venue_id: String(ROOM_A) } });
    expect(res.statusCode).toBe(200);
    const { players, dealer, high_hand: highHand, access } = res.body.data;
    expect(access).toBe('public');
    expect(players).toHaveLength(1);
    expect(players[0].player_name).toBe('Jordan L.');
    expect(players[0].seat_number).toBe(2);
    expect(players[0].time_remaining).toBeGreaterThan(0);
    expect(players[0].membership_tier).toBeNull();
    expect(players[0].session_id).toBe('seat-3-2');
    expect(dealer).toEqual({ name: 'Alex M.', started_at: startedAt, down_minutes: 30 });
    expect(highHand.player_name).toBe('Sam R.');
    const wire = JSON.stringify(res.body);
    for (const secret of ['member-uuid-1', 'RC-00042', 'sess-uuid-1', 'EMP-7781', 'senior', 'dealer-uuid-1', 'Alexander', 'Morgan', 'Rivera', 'member_number', 'member_id', 'employee_id', 'skill_level']) {
      expect(wire).not.toContain(secret);
    }
    // No device row is registered from an unauthenticated GET.
    expect(db.writes('commander_table_displays')).toHaveLength(0);
    expect(db.calls.filter((c) => c.op !== 'select')).toHaveLength(0);
  });

  it('with no room named and no room resolvable, no room rows are read', async () => {
    db.on('commander_tables', () => ({ data: [], error: null }));
    const res = await get(tabletData, { query: { table: '3' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.players).toEqual([]);
    expect(db.reads('commander_table_sessions')).toHaveLength(0);
    expect(db.reads('commander_dealer_rotations')).toHaveLength(0);
  });

  it('the right room device credential gets the full table view and registers its heartbeat', async () => {
    const res = await get(tabletData, {
      query: { table: '3', venue_id: String(ROOM_A) },
      headers: { 'x-device-credential': tabletToken(ROOM_A, 3) },
    });
    expect(res.statusCode).toBe(200);
    const { players, dealer, access } = res.body.data;
    expect(access).toBe('device');
    expect(players[0].player_name).toBe('Jordan Alexander Lee');
    expect(players[0].membership_tier).toBe('vip');
    expect(players[0].session_id).toBe('sess-uuid-1');
    expect(players[0]).not.toHaveProperty('member_id');
    expect(players[0]).not.toHaveProperty('member_number');
    expect(dealer.name).toBe('Alex Morgan');
    expect(JSON.stringify(res.body)).not.toContain('EMP-7781');
    const heartbeat = db.writes('commander_table_displays');
    expect(heartbeat).toHaveLength(1);
    expect(heartbeat[0].calls[0][1]).toMatchObject({ device_id: expect.stringMatching(new RegExp(`^paired-${ROOM_A}-table-3-v\\d+-[a-f0-9]{16}-\\d+$`)), venue_id: String(ROOM_A) });
    // Every room-scoped read used the credential's room.
    expect(filterValue(db.reads('commander_table_sessions')[0].calls, 'eq', 'venue_id')).toBe(String(ROOM_A));
  });

  it('the credential room is used even when the request names no room', async () => {
    const res = await get(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': tabletToken(ROOM_A, 3) } });
    expect(res.statusCode).toBe(200);
    expect(filterValue(db.reads('commander_tables')[0].calls, 'eq', 'venue_id')).toBe(String(ROOM_A));
  });

  it('a wrong room device credential is refused and nothing is read or written for that room', async () => {
    const res = await get(tabletData, {
      query: { table: '3', venue_id: String(ROOM_B) },
      headers: { 'x-device-credential': tabletToken(ROOM_A, 3) },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('WRONG_VENUE');
    expect(db.reads('commander_table_sessions')).toHaveLength(0);
    expect(db.writes('commander_table_displays')).toHaveLength(0);
  });

  it('a tablet paired with another table is refused', async () => {
    const res = await get(tabletData, {
      query: { table: '3', venue_id: String(ROOM_A) },
      headers: { 'x-device-credential': tabletToken(ROOM_A, 5) },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('WRONG_TABLE');
  });

  it('a forged, tampered or expired credential is refused, never served as paired', async () => {
    const good = tabletToken(ROOM_A, 3);
    const [payload, sig] = good.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ v: 1, k: 'tablet', vn: String(ROOM_B), t: 3, r: 0, i: Date.now() })).toString('base64url');
    const expired = dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3, issued_at: Date.now() - dc.DEVICE_CREDENTIAL_TTL_MS - 1000 });
    for (const bad of [`${forgedPayload}.${sig}`, `${payload}.${sig.slice(0, -2)}xx`, 'not-a-token', expired]) {
      const res = await get(tabletData, { query: { table: '3', venue_id: String(ROOM_A) }, headers: { 'x-device-credential': bad } });
      expect(res.statusCode).toBe(401);
      expect(res.body.error.code).toBe('DEVICE_CREDENTIAL_INVALID');
      expect(res.body.data).toBeUndefined();
    }
  });

  it('a credential issued before the room unpaired its devices is refused', async () => {
    seedRoom({ versions: { [ROOM_A]: 2 } });
    const stale = await get(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': tabletToken(ROOM_A, 3, 1) } });
    expect(stale.statusCode).toBe(401);
    expect(stale.body.error.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    const current = await get(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': tabletToken(ROOM_A, 3, 2) } });
    expect(current.statusCode).toBe(200);
    expect(current.body.data.access).toBe('device');
  });

  it('when the room version cannot be read the credential is refused (could not tell is not allowed)', async () => {
    db.on('commander_venue_settings', () => ({ data: null, error: { message: 'db down' } }));
    const res = await get(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': tabletToken(ROOM_A, 3) } });
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('DEVICE_CHECK_UNAVAILABLE');
  });

  it('a signed-in staff member of the room gets the full view; of another room is refused', async () => {
    const own = await get(tabletData, { query: { table: '3', venue_id: String(ROOM_A) }, headers: { 'x-staff-session': staffHeader(DEALER_A) } });
    expect(own.statusCode).toBe(200);
    expect(own.body.data.access).toBe('staff');
    expect(db.writes('commander_table_displays')).toHaveLength(0);
    expect(own.body.data.players[0].member_id).toBe('member-uuid-1');
    expect(own.body.data.players[0]).not.toHaveProperty('member_number');
    const other = await get(tabletData, { query: { table: '3', venue_id: String(ROOM_B) }, headers: { 'x-staff-session': staffHeader(DEALER_A) } });
    expect(other.statusCode).toBe(403);
  });

  it('an unsigned staff session header is served as a stranger, not as staff', async () => {
    const forged = JSON.stringify({ id: 'staff-a', venue_id: ROOM_A, role: 'owner', session_ts: Date.now(), sig: 'deadbeef' });
    const res = await get(tabletData, { query: { table: '3', venue_id: String(ROOM_A) }, headers: { 'x-staff-session': forged } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.access).toBe('public');
    expect(res.body.data.players[0].player_name).toBe('Jordan L.');
  });
});

describe('paired tablet registry', () => {
  it('separates two devices paired to one table at the same instant and reads current-version heartbeats only', async () => {
    const { default: displays } = await import('../../pages/api/displays/status');
    const now = Date.now();
    const mint = () => dc.signDeviceCredential({ kind: 'tablet', venue_id: ROOM_A, table_number: 3, issued_at: now });
    const [a, b] = await Promise.all([mint(), mint()].map(token =>
      get(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': token } })));
    expect(a.body.data.pairing_label).toMatch(/^[A-F0-9]{8}$/);
    expect(b.body.data.pairing_label).not.toBe(a.body.data.pairing_label);
    const rows = db.writes('commander_table_displays').map(w => w.calls.find(c => c[0] === 'upsert')[1]);
    expect(rows).toHaveLength(2);
    rows[1].last_heartbeat = new Date(now - 3 * 60_000).toISOString();
    db.on('commander_table_displays', calls => {
      expect(filterValue(calls, 'eq', 'venue_id')).toBe(String(ROOM_A));
      expect(filterValue(calls, 'like', 'device_id')).toBe(`paired-${ROOM_A}-table-%-v0-%`);
      return { data: rows, error: null };
    });
    const status = await get(displays, { query: { venue_id: String(ROOM_A), kind: 'paired_tablets' }, headers: { 'x-staff-session': staffHeader(MANAGER_A) } });
    expect(status.statusCode).toBe(200);
    expect(status.body.data.map(d => d.is_online)).toEqual([true, false]);
    expect(status.body.data.map(d => d.pairing_label)).toEqual([a.body.data.pairing_label, b.body.data.pairing_label]);
  });
});

describe('GET /api/dealer/current', () => {
  const q = { table: '3', venue_id: String(ROOM_A) };
  it('an anonymous caller is refused', async () => {
    const res = await get(dealerCurrent, { query: q });
    expect(res.statusCode).toBe(401);
    expect(db.reads('commander_dealer_rotations')).toHaveLength(0);
  });
  it('staff of the room see the dealer name and never the employee id or skill rating', async () => {
    const res = await get(dealerCurrent, { query: q, headers: { 'x-staff-session': staffHeader(DEALER_A) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.dealer.name).toBe('Alex Morgan');
    expect(res.body.data.dealer).not.toHaveProperty('employee_id');
    expect(res.body.data.dealer).not.toHaveProperty('skill_level');
    expect(JSON.stringify(res.body)).not.toContain('EMP-7781');
  });
  it('a paired tablet of the room is answered; staff or a device of another room is refused', async () => {
    const ok = await get(dealerCurrent, { query: q, headers: { 'x-device-credential': tabletToken(ROOM_A, 3) } });
    expect(ok.statusCode).toBe(200);
    const wrongDevice = await get(dealerCurrent, { query: { table: '3', venue_id: String(ROOM_B) }, headers: { 'x-device-credential': tabletToken(ROOM_A, 3) } });
    expect(wrongDevice.statusCode).toBe(403);
    expect(wrongDevice.body.error.code).toBe('WRONG_VENUE');
    const wrongStaff = await get(dealerCurrent, { query: { table: '3', venue_id: String(ROOM_B) }, headers: { 'x-staff-session': staffHeader(DEALER_A) } });
    expect(wrongStaff.statusCode).toBe(403);
  });
});

describe('POST / DELETE /api/dealer/device-token', () => {
  const call = (method, { headers = {}, body } = {}) => {
    const res = makeRes();
    return deviceToken({ method, headers, body, query: {}, url: '/api/dealer/device-token' }, res).then(() => res);
  };
  it('nobody pairs a device without a staff session', async () => {
    const res = await call('POST', { body: { table_number: 3 } });
    expect(res.statusCode).toBe(401);
    expect(res.body.data).toBeUndefined();
  });
  it('a staff member pairs a tablet with their own room, whatever room the request names', async () => {
    const res = await call('POST', { headers: { 'x-staff-session': staffHeader(DEALER_A) }, body: { table_number: 3, venue_id: ROOM_B } });
    expect(res.statusCode).toBe(200);
    const parsed = dc.parseDeviceCredential(res.body.data.token);
    expect(parsed.credential).toMatchObject({ kind: 'tablet', venue_id: String(ROOM_A), table_number: 3, version: 0 });
    // The minted credential is accepted by the feed.
    const feed = await get(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': res.body.data.token } });
    expect(feed.body.data.access).toBe('device');
  });
  it('a tablet needs a table number', async () => {
    const res = await call('POST', { headers: { 'x-staff-session': staffHeader(DEALER_A) }, body: {} });
    expect(res.statusCode).toBe(400);
  });
  it('only a manager unpairs the room, and doing so raises the stored version', async () => {
    const dealer = await call('DELETE', { headers: { 'x-staff-session': staffHeader(DEALER_A) } });
    expect(dealer.statusCode).toBe(403);
    expect(db.writes('commander_venue_settings')).toHaveLength(0);

    // The version is raised through fn_commander_desk_patch (2026-12-10, lane
    // CMD-RPC): one key under the row lock, onto the version read.
    const room = { tables: { commander_venue_settings: [{ venue_id: ROOM_A, updated_at: '2026-12-10T18:00:00.000Z',
      desk_customization: { other_setting: true, tc_config: { device_registry: [{ device_id: 'd1' }], device_credential_version: 4 } } }] } };
    db.on('commander_venue_settings', () => ({ data: { ...room.tables.commander_venue_settings[0] }, error: null }));
    db.rpcHandler = (fn, params) => (fn === 'fn_commander_desk_patch' ? { data: deskPatch(room, params), error: null } : { data: null, error: null });
    const res = await call('DELETE', { headers: { 'x-staff-session': staffHeader(MANAGER_A) } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.version).toBe(5);
    const stored = room.tables.commander_venue_settings[0].desk_customization;
    expect(stored.tc_config.device_credential_version).toBe(5);
    // The rest of the settings document is carried over untouched.
    expect(stored.other_setting).toBe(true);
    expect(stored.tc_config.device_registry).toEqual([{ device_id: 'd1' }]);
    const old = await get(tabletData, { query: { table: '3' }, headers: { 'x-device-credential': tabletToken(ROOM_A, 3, 4) } });
    expect(old.statusCode).toBe(401);
  });
  it('an unpair that did not persist is reported as failed', async () => {
    db.on('commander_venue_settings', (calls, op) => (op === 'upsert' ? { data: null, error: null } : { data: { venue_id: ROOM_A, desk_customization: {} }, error: null }));
    const res = await call('DELETE', { headers: { 'x-staff-session': staffHeader(MANAGER_A) } });
    expect(res.statusCode).toBe(500);
  });
});
