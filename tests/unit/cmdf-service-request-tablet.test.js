/**
 * Route audit 2026-12-10 (CMD-F), POST /api/services/request: a request that
 * said source 'table_tablet' and named a room and table needed no session and
 * no device credential, so anyone could send floor, chip and cash-out calls to
 * any room. A paired tablet now proves room and table with its floor device
 * credential; an unpaired tablet keeps working on a budget counted in
 * Postgres per table and per room. Real handler, real auth.js, real
 * deviceCredential.js, in-memory database.
 * Pre-fix run: CMDF_PRE=1 (see helpers/cmdfHarness.js).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { routePath } from './helpers/cmdfHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: request } = await import(routePath('../../pages/api/services/request.js'));
const { signDeviceCredential } = await import('../../src/lib/commander/deviceCredential');

const DEALER = staffRow('dealer-a', 12, 'dealer');
let limiter;

beforeEach(() => {
  harness.reset({
    commander_staff: [DEALER],
    commander_tables: [
      { id: 'tb-3', venue_id: 12, table_number: 3 },
      { id: 'tb-5', venue_id: 12, table_number: 5 },
      { id: 'tb-o', venue_id: 99, table_number: 3 },
    ],
    commander_venue_settings: [
      { venue_id: 12, desk_customization: { tc_config: { device_credential_version: 2 } } },
      { venue_id: 99, desk_customization: {} },
    ],
    commander_service_requests: [],
  });
  limiter = installPinLimiter(harness.db);
  harness.db.users['token-player'] = { id: 'user-player' };
});

const rows = () => harness.db.tables.commander_service_requests;
const tabletBody = (extra = {}) => ({ venue_id: 12, table_number: 3, seat_number: 4, request_type: 'floor', source: 'table_tablet', details: { notes: 'Floor Please' }, ...extra });
const post = (body, headers = {}) => call(request, { method: 'POST', body, headers });
const paired = (over = {}) => ({ 'x-device-credential': signDeviceCredential({ kind: 'tablet', venue_id: 12, table_number: 3, version: 2, ...over }) });

describe('POST /api/services/request from a table tablet', () => {
  it('replays simultaneous and post-resolution tablet sends to one durable request', async () => {
    harness.db.uniqueKeys = { commander_service_requests: ['id'] };
    const headers = { ...paired(), 'x-idempotency-key': 'door-reconnect-a' };
    const [a, b] = await Promise.all([post(tabletBody(), headers), post(tabletBody(), headers)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    expect(a.body.data.request.id).toBe(b.body.data.request.id);
    rows()[0].status = 'completed';
    const replay = await post(tabletBody(), headers);
    expect(replay.body.data.request.status).toBe('completed');
    expect((await post(tabletBody({ request_type: 'chips' }), headers)).statusCode).toBe(409);
    expect(rows()).toHaveLength(1);
  });

  it('limits dealer dispatch to the paired table, distinct supported intents and stable receipts', async () => {
    const { default: floorCall } = await import('../../pages/api/floor-call');
    const send = (dealer_request, key, table_number = 3) => call(floorCall, {
      method: 'POST', headers: { ...paired(), 'x-idempotency-key': key },
      body: { table_number, venue_id: 12, dealer_request, called_by: 'spoof', priority: 'urgent' },
    });
    expect((await send('brush', 'brush-test', '3e0')).statusCode).toBe(400);
    expect((await send('brush', 'brush-test', 4)).statusCode).toBe(403);
    expect((await send('constructor', 'bad-type')).statusCode).toBe(400);
    const brush = await send('brush', 'brush-test');
    expect(brush.body.data).toMatchObject({ reason: 'brush', status: 'pending' });
    expect((await send('brush', 'brush-test')).body.data.id).toBe(brush.body.data.id);
    expect((await send('brush', 'brush-next')).body.data.already_active).toBe(true);
    expect((await send('time_collection', 'brush-test')).statusCode).toBe(409);
    expect((await send('time_collection', 'clock-test')).body.data.reason).toBe('time_collection');
    expect(harness.db.tables.commander_floor_calls).toHaveLength(2);
    expect(harness.db.tables.commander_activity_log).toHaveLength(2);
    expect(harness.db.tables.commander_floor_calls[0]).toMatchObject({ called_by: 'Dealer Tablet', priority: 'normal' });
  });

  it('pairs a device call with a single staff claim, resolution and timeout receipt', async () => {
    const { default: floorCall } = await import('../../pages/api/floor-call');
    const { default: floorCalls } = await import('../../pages/api/floor-calls');
    const second = staffRow('operator-b', 12, 'floor');
    const firstStaff = staffRow('operator-a', 12, 'floor');
    harness.db.tables.commander_staff.push(firstStaff, second);
    harness.db.uniqueKeys = { commander_floor_calls: ['id'] };
    const headers = { ...paired(), 'x-idempotency-key': 'device-ring' };
    const ring = () => call(floorCall, { method: 'POST', headers, body: { table_number: 3, venue_id: 12 } });
    const wrongRoom = await call(floorCall, { method: 'POST', headers, body: { table_number: 3, venue_id: 99 } });
    expect(wrongRoom.statusCode).toBe(403);
    const [first, retry] = await Promise.all([ring(), ring()]);
    expect(first.statusCode).toBe(200);
    expect(retry.body.data.id).toBe(first.body.data.id);
    const id = first.body.data.id;
    const change = async (staff, status) => call(floorCalls, { method: 'PUT', headers: await staffHeader(staff), body: { id, status } });
    expect((await change(DEALER, 'acknowledged')).statusCode).toBe(403);
    const operators = [firstStaff, second];
    const claimed = await Promise.all(operators.map(staff => change(staff, 'acknowledged')));
    expect(claimed.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const winner = operators[claimed.findIndex(r => r.statusCode === 200)];
    expect((await change(winner, 'en_route')).statusCode).toBe(200);
    expect((await change(winner, 'resolved')).statusCode).toBe(200);
    expect((await ring()).body.data).toMatchObject({ id, status: 'resolved' });
    expect(harness.db.tables.commander_floor_calls).toHaveLength(1);
    expect(harness.db.tables.commander_floor_calls[0]).toMatchObject({ status: 'resolved', responded_by: winner.id });
  });

  it('only reopens a resolved call for its responder with a current matching Undo receipt', async () => {
    const { default: floorCalls } = await import('../../pages/api/floor-calls');
    const owner = staffRow('operator-a', 12, 'floor');
    const other = staffRow('operator-b', 12, 'manager');
    harness.db.tables.commander_staff.push(owner, other);
    const initial = { id: 'call-to-undo', venue_id: 12, status: 'en_route', responded_by: owner.id, responded_at: '2026-12-01T00:00:00Z' };
    harness.db.tables.commander_floor_calls = [initial, { ...initial, id: 'another-call' }];
    const change = async (staff, id, status, token) => call(floorCalls, { method: 'PUT', headers: await staffHeader(staff),
      body: { id, status, resolution: 'Issue resolved', undo_token: token } });
    const resolved = await change(owner, initial.id, 'resolved');
    const receipt = resolved.body.undo_token;
    expect(receipt).toMatch(/^\d{13}\.[a-f0-9]{64}$/);
    await change(owner, 'another-call', 'resolved');
    expect((await change(owner, 'another-call', 'pending', receipt)).statusCode).toBe(409);
    expect((await change(other, initial.id, 'pending', receipt)).statusCode).toBe(409);
    expect((await change(owner, initial.id, 'pending')).statusCode).toBe(409);
    const reopened = await change(owner, initial.id, 'pending', receipt);
    expect(reopened.body.data).toMatchObject({ status: 'pending', responded_by: null, responded_at: null, resolution: null });
    expect((await change(owner, initial.id, 'pending', receipt)).statusCode).toBe(409);
    expect((await change(owner, initial.id, 'acknowledged')).statusCode).toBe(200);
    expect((await change(owner, initial.id, 'pending', receipt)).statusCode).toBe(409);
    expect(harness.db.tables.commander_floor_calls[0]).toMatchObject({ status: 'acknowledged', responded_by: owner.id });
    const next = await change(owner, initial.id, 'resolved');
    expect((await change(owner, initial.id, 'pending', receipt)).statusCode).toBe(409);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Number(next.body.undo_token.split('.')[0]) + 1);
    try {
      expect((await change(owner, initial.id, 'pending', next.body.undo_token)).statusCode).toBe(409);
    } finally { clock.mockRestore(); }
  });

  it('gives the Waiting List TV only calls nobody answered for 3 minutes, and staff every open call at once', async () => {
    const { default: floorCalls } = await import('../../pages/api/floor-calls');
    const floor = staffRow('operator-a', 12, 'floor');
    harness.db.tables.commander_staff.push(floor);
    const row = (id, status, ageSec) => ({ id, venue_id: 12, table_number: 3, reason: 'floor_request', status,
      created_at: new Date(Date.now() - ageSec * 1000).toISOString() });
    harness.db.tables.commander_floor_calls = [
      row('fresh', 'pending', 5), row('almost', 'pending', 170), row('unanswered', 'pending', 185),
      row('claimed', 'acknowledged', 600), row('walking', 'en_route', 600), row('done', 'resolved', 600),
    ];
    const ids = async (headers, query) => {
      const res = await call(floorCalls, { method: 'GET', headers, query: { venue_id: '12', ...query } });
      expect(res.statusCode).toBe(200);
      return res.body.data.map((c) => c.id).sort();
    };
    const open = { status: 'pending,acknowledged,en_route' };
    const tv = { 'x-device-credential': signDeviceCredential({ kind: 'tv', venue_id: 12, device_id: 'tv-1', version: 2 }) };
    expect(await ids(tv, { unanswered: '1' })).toEqual(['unanswered']);
    expect(await ids(tv, open)).toEqual(['unanswered']);
    const staff = await staffHeader(floor);
    expect(await ids(staff, { unanswered: '1' })).toEqual(['unanswered']);
    expect(await ids(staff, open)).toEqual(['almost', 'claimed', 'fresh', 'unanswered', 'walking']);
  });

  it('restricted: a forged device credential is refused, not treated as an unpaired tablet', async () => {
    const res = await post(tabletBody(), { 'x-device-credential': 'eyJ2IjoxfQ.not-a-signature' });
    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe('DEVICE_CREDENTIAL_INVALID');
    expect(rows()).toHaveLength(0);
  });

  it('restricted: a credential the room has unpaired is refused', async () => {
    const res = await post(tabletBody(), paired({ version: 1 }));
    expect(res.statusCode).toBe(401);
    expect(res.body.error.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect(rows()).toHaveLength(0);
  });

  it('restricted: a tablet paired to table 3 cannot call the floor to table 5', async () => {
    const res = await post(tabletBody({ table_number: 5 }), paired());
    expect(res.statusCode).toBe(403);
    expect(rows()).toHaveLength(0);
  });

  it('restricted: a tablet paired to room 12 cannot send a call to room 99', async () => {
    const res = await post(tabletBody({ venue_id: 99 }), paired());
    expect(res.statusCode).toBe(403);
    expect(rows()).toHaveLength(0);
  });

  it('restricted: a table tablet cannot send a cash-out call', async () => {
    const unpaired = await post(tabletBody({ request_type: 'cashout' }));
    expect(unpaired.statusCode).toBe(403);
    const withCredential = await post(tabletBody({ request_type: 'cashout' }), paired());
    expect(withCredential.statusCode).toBe(403);
    expect(rows()).toHaveLength(0);
  });

  it('restricted: an unpaired tablet is refused when the durable budget cannot be read', async () => {
    limiter.down = true;
    const res = await post(tabletBody());
    expect(res.statusCode).toBe(503);
    expect(rows()).toHaveLength(0);
  });

  it('restricted: an unpaired table is held to its budget, counted in the database', async () => {
    const codes = [];
    for (let i = 0; i < 14; i += 1) codes.push((await post(tabletBody())).statusCode);
    expect(codes.slice(0, 12).every((c) => c === 201)).toBe(true);
    expect(codes.slice(12)).toEqual([429, 429]);
    expect(rows()).toHaveLength(12);
    expect(harness.db.rpcCalls.some((c) => c.fn === 'fn_rate_limit_hit' && c.args.p_identifier === 'venue:12:table:3')).toBe(true);
    // Another table of the same room is not locked by it.
    expect((await post(tabletBody({ table_number: 5 }))).statusCode).toBe(201);
  });

  it('restricted: an unpaired tablet stores only a short note and the payment choice', async () => {
    const res = await post(tabletBody({ player_name: 'Somebody Else', table_id: 'anything', details: { notes: 'x'.repeat(900), pay_with_comps: true, payment_preference: 'comps', priority: 'urgent', assigned_to: 'mgr-a' } }));
    expect(res.statusCode).toBe(201);
    const d = rows()[0].details;
    expect(d.notes).toHaveLength(300);
    expect(d).toMatchObject({ pay_with_comps: true, payment_preference: 'comps', source: 'table_tablet', table_number: 3, seat_number: 4 });
    expect(d.priority).toBeUndefined();
    expect(d.assigned_to).toBeUndefined();
    expect(d.player_name).toBeUndefined();
  });

  it('allowed: a paired tablet sends a call for its own room and table, outside the unpaired budget', async () => {
    for (let i = 0; i < 15; i += 1) {
      const res = await post(tabletBody({ request_type: i % 2 ? 'chips' : 'food' }), paired());
      expect(res.statusCode).toBe(201);
    }
    expect(rows()).toHaveLength(15);
    expect(rows()[0]).toMatchObject({ venue_id: '12', player_id: null, status: 'pending' });
    expect(rows()[0].details).toMatchObject({ table_number: 3, source: 'table_tablet' });
    expect(harness.db.rpcCalls.filter((c) => c.fn === 'fn_rate_limit_hit')).toHaveLength(0);
  });

  it('allowed: a paired tablet need not repeat its room and table in the body', async () => {
    const res = await post({ request_type: 'drink', source: 'table_tablet' }, paired());
    expect(res.statusCode).toBe(201);
    expect(rows()[0].details.table_number).toBe(3);
  });

  it('allowed: an unpaired tablet still calls the floor (every type the tablet pages send)', async () => {
    for (const type of ['food', 'drink', 'chips', 'table_change', 'floor']) {
      expect((await post(tabletBody({ request_type: type }))).statusCode).toBe(201);
    }
    expect(rows()).toHaveLength(5);
  });

  it('unchanged: a table that does not exist in the room is refused', async () => {
    expect((await post(tabletBody({ table_number: 44 }))).statusCode).toBe(404);
  });

  it('unchanged: no session, no credential and no tablet source is 401', async () => {
    expect((await post({ venue_id: 12, table_number: 3, request_type: 'floor' })).statusCode).toBe(401);
  });

  it('unchanged: the dealer tablet (staff session) sends any type, cash-out included', async () => {
    const res = await post({ venue_id: 12, table_number: 3, request_type: 'cashout', details: { notes: 'Seat 2 Cashing Out', amount: 400 } }, await staffHeader(DEALER));
    expect(res.statusCode).toBe(201);
    expect(rows()[0].details).toMatchObject({ amount: 400, source: 'dealer_tablet' });
  });

  it('unchanged: a signed-in player sends a request from their own app', async () => {
    const res = await post({ venue_id: 12, request_type: 'cashout', table_number: 3 }, { authorization: 'Bearer token-player' });
    expect(res.statusCode).toBe(201);
    expect(rows()[0].player_id).toBe('user-player');
  });
});
