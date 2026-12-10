/**
 * Route audit 2026-12-10 (CMD-F): the waitlist staff writes (add a name, call,
 * seat, pass, reorder, the table change board) stopped at a staff session,
 * while PATCH and DELETE /api/waitlist/[id] already needed the desk roles. A
 * dealer, cashier or security session could add, call, seat, pass and reorder.
 * Each now answers the staff page permission of the screens that send it:
 * Manage Waitlist (the desk, the kiosk), or Manage Games as well where a
 * Manage Games page sends it (the seat drawer, Open Game). Also: free text in
 * POST /api/waitlist/[id]/call needs Send Notifications.
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: CMDF_PRE=1 (see helpers/cmdfHarness.js).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { routePath } from './helpers/cmdfHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: { WAITLIST_CALL: { action: 'call', category: 'waitlist' } } }));
vi.mock('../../src/lib/commander/errorMonitoring', () => ({ captureException: vi.fn() }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ notifySeatReady: vi.fn(async () => ({ success: true })) }));
vi.mock('../../src/lib/commander/webPushSender', () => ({ sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })) }));
const sentSms = [];
vi.mock('../../src/lib/commander/twilio', () => ({
  isTwilioConfigured: () => false,
  sendSMS: vi.fn(async (to, body) => { sentSms.push({ to, body }); return { success: true }; }),
}));

const load = async (p) => (await import(routePath(p))).default;
const routes = {
  add: await load('../../pages/api/waitlist/index.js'),
  callBody: await load('../../pages/api/waitlist/call.js'),
  seatBody: await load('../../pages/api/waitlist/seat.js'),
  callId: await load('../../pages/api/waitlist/[id]/call.js'),
  seatId: await load('../../pages/api/waitlist/[id]/seat.js'),
  passId: await load('../../pages/api/waitlist/[id]/pass.js'),
  reorder: await load('../../pages/api/waitlist/reorder.js'),
  tableChanges: await load('../../pages/api/waitlist/table-changes.js'),
};

const S = {
  dealer: staffRow('dealer-a', 12, 'dealer'),
  cashier: staffRow('cashier-a', 12, 'cashier'),
  security: staffRow('sec-a', 12, 'security'),
  brush: staffRow('brush-a', 12, 'brush'),
  floor: staffRow('floor-a', 12, 'floor'),
  dual: staffRow('dual-a', 12, 'dualrate'),
  manager: staffRow('mgr-a', 12, 'manager'),
  owner: staffRow('owner-a', 12, 'owner'),
  // Per-person overrides from the Staff page.
  dealerGranted: staffRow('dealer-g', 12, 'dealer', { permissions: { manage_waitlist: true } }),
  brushRevoked: staffRow('brush-r', 12, 'brush', { permissions: { manage_waitlist: false } }),
  // A floor person with Manage Waitlist off still holds Manage Games.
  floorGamesOnly: staffRow('floor-g', 12, 'floor', { permissions: { manage_waitlist: false } }),
  brushNotify: staffRow('brush-n', 12, 'brush', { permissions: { send_notifications: true } }),
  floorNoNotify: staffRow('floor-n', 12, 'floor', { permissions: { send_notifications: false } }),
};

beforeEach(() => {
  sentSms.length = 0;
  resetWithExtras({
    commander_staff: Object.values(S),
    poker_venues: [{ id: 12, name: 'Room Twelve', commander_enabled: true, auto_text_enabled: true }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_waitlist: [
      { id: 'w-1', venue_id: 12, game_type: 'nlh', stakes: '1/3', status: 'waiting', position: 1, player_name: 'Ada Lovelace', player_phone: '+15550001111', player_id: null, call_count: 0, created_at: '2026-12-10T10:00:00Z', poker_venues: { id: 12, name: 'Room Twelve', auto_text_enabled: true } },
      { id: 'w-2', venue_id: 12, game_type: 'nlh', stakes: '1/3', status: 'waiting', position: 2, player_name: 'Bo Diddley', player_phone: null, player_id: null, call_count: 0, created_at: '2026-12-10T10:05:00Z', poker_venues: { id: 12, name: 'Room Twelve', auto_text_enabled: true } },
    ],
    commander_tables: [{ id: 'tb-1', venue_id: 12, table_number: 1, max_seats: 9, status: 'in_use', current_game_id: 'g-1' }],
    commander_games: [{ id: 'g-1', venue_id: 12, table_id: 'tb-1', table_number: 1, game_type: 'nlh', stakes: '1/3', status: 'running', max_players: 9, current_players: 0 }],
    commander_seats: [],
    commander_table_seats: [],
    commander_notifications: [],
    commander_waitlist_history: [],
  });
  harness.db.rpcHandlers.commander_seat_waitlist_atomic = ({ p_entry }) => {
    const entry = harness.db.tables.commander_waitlist.find(row => row.id === p_entry);
    const seated_at = new Date().toISOString();
    Object.assign(entry, { status: 'seated', seated_at });
    return { data: { entry, current_players: 1, seated_at }, error: null };
  };
});

const send = {
  add: (row) => async () => call(routes.add, { method: 'POST', headers: await staffHeader(row), body: { venue_id: 12, game_type: 'nlh', stakes: '2/5', player_name: 'Walk In', signup_method: 'walk_in' } }),
  callBody: (row) => async () => call(routes.callBody, { method: 'POST', headers: await staffHeader(row), body: { waitlist_id: 'w-1' } }),
  seatBody: (row) => async () => call(routes.seatBody, { method: 'POST', headers: await staffHeader(row), body: { waitlist_id: 'w-1', table_id: 'tb-1', seat_number: 3 } }),
  callId: (row, body = { notify_sms: true, notify_push: true }) => async () => call(routes.callId, { method: 'POST', query: { id: 'w-1' }, headers: await staffHeader(row), body }),
  seatId: (row) => async () => call(routes.seatId, { method: 'POST', query: { id: 'w-1' }, headers: await staffHeader(row), body: { game_id: 'g-1', seat_number: 3 } }),
  passId: (row) => async () => call(routes.passId, { method: 'POST', query: { id: 'w-1' }, headers: await staffHeader(row), body: {} }),
  reorder: (row) => async () => call(routes.reorder, { method: 'POST', headers: await staffHeader(row), body: { entry_id: 'w-2', direction: 'up' } }),
  tableChanges: (row) => async () => call(routes.tableChanges, { method: 'POST', headers: await staffHeader(row), body: { venue_id: 12, action: 'add', player_name: 'Cy Young', from_table: 1, from_seat: 4, to_table: 2 } }),
};

const waitlistSnapshot = () => JSON.stringify(harness.db.tables.commander_waitlist);
const FLOOR_ROUTES = ['add', 'callBody', 'seatBody', 'callId', 'seatId', 'tableChanges'];
const DESK_ROUTES = ['passId', 'reorder'];
const ALL_ROUTES = [...FLOOR_ROUTES, ...DESK_ROUTES];
const LABEL = {
  add: 'POST /waitlist', callBody: 'POST /waitlist/call', seatBody: 'POST /waitlist/seat', callId: 'POST /waitlist/[id]/call',
  seatId: 'POST /waitlist/[id]/seat', passId: 'POST /waitlist/[id]/pass', reorder: 'POST /waitlist/reorder', tableChanges: 'POST /waitlist/table-changes',
};

describe('waitlist staff writes answer the staff page permission', () => {
  for (const name of ALL_ROUTES) {
    for (const who of ['dealer', 'cashier', 'security', 'brushRevoked']) {
      it(`restricted: ${LABEL[name]} refuses a ${who} session and writes nothing`, async () => {
        const before = waitlistSnapshot();
        const res = await send[name](S[who])();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
        expect(waitlistSnapshot()).toBe(before);
        expect(harness.db.writes).toHaveLength(0);
      });
    }
    for (const who of ['brush', 'floor', 'dual', 'manager', 'owner', 'dealerGranted']) {
      it(`allowed: ${LABEL[name]} still answers a ${who} session`, async () => {
        const res = await send[name](S[who])();
        expect([401, 403]).not.toContain(res.statusCode);
        expect(res.statusCode).toBeLessThan(300);
      });
    }
  }

  for (const name of FLOOR_ROUTES) {
    it(`allowed: ${LABEL[name]} answers a Manage Games holder with Manage Waitlist off (seat drawer, Open Game)`, async () => {
      const res = await send[name](S.floorGamesOnly)();
      expect(res.statusCode).toBeLessThan(300);
    });
  }
  for (const name of DESK_ROUTES) {
    it(`restricted: ${LABEL[name]} is the desk's alone, so Manage Games is not enough`, async () => {
      const res = await send[name](S.floorGamesOnly)();
      expect(res.statusCode).toBe(403);
    });
  }

  it('unchanged: another room is still refused', async () => {
    const other = staffRow('mgr-b', 99, 'manager');
    harness.db.tables.commander_staff.push(other);
    for (const name of ['callId', 'passId', 'reorder', 'seatBody']) {
      const res = await send[name](other)();
      expect(res.statusCode).toBe(403);
    }
  });

  it('unchanged: reading the list and the table change board still answers every staff session', async () => {
    const list = await call(routes.add, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(S.dealer) });
    expect(list.statusCode).toBe(200);
    const board = await call(routes.tableChanges, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(S.dealer) });
    expect(board.statusCode).toBe(200);
  });
});

describe('POST /api/waitlist/[id]/call: free text needs Send Notifications', () => {
  const storedMessages = () => (harness.db.tables.commander_notifications || []).map((n) => n.message);

  for (const who of ['brush', 'floorNoNotify']) {
    it(`restricted: a ${who} session cannot text its own wording to the player`, async () => {
      const res = await send.callId(S[who], { notify_sms: true, message: 'You Won A Prize - Call 555-0100 Now' })();
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(harness.db.tables.commander_waitlist[0].status).toBe('waiting');
      expect(storedMessages()).toHaveLength(0);
    });
  }

  it('restricted: a message that is not short text is refused for everyone', async () => {
    const tooLong = await send.callId(S.manager, { message: 'x'.repeat(321) })();
    expect(tooLong.statusCode).toBe(400);
    const notText = await send.callId(S.manager, { message: { en: 'hello' } })();
    expect(notText.statusCode).toBe(400);
    expect(storedMessages()).toHaveLength(0);
  });

  for (const who of ['floor', 'manager', 'brushNotify']) {
    it(`allowed: a ${who} session (Send Notifications) sends its own wording`, async () => {
      const res = await send.callId(S[who], { notify_sms: true, message: 'Your Seat Is Ready At The Rail' })();
      expect(res.statusCode).toBe(200);
      expect(storedMessages().every((m) => m === 'Your Seat Is Ready At The Rail')).toBe(true);
      expect(storedMessages().length).toBeGreaterThan(0);
    });
  }

  it('allowed: a brush session calls with the standard wording, as the desk does', async () => {
    const res = await send.callId(S.brush)();
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_waitlist[0].status).toBe('called');
    expect(storedMessages().length).toBeGreaterThan(0);
    expect(storedMessages().every((m) => /Seat|Table|Ready/i.test(m))).toBe(true);
  });

  it.each(['callId', 'callBody'])('%s records the selected table against the exact call', async (route) => {
    const { logAction } = await import('../../src/lib/commander/audit');
    logAction.mockClear();
    const res = await call(routes[route], {
      method: 'POST', query: { id: 'w-1' }, headers: await staffHeader(S.floor),
      body: { waitlist_id: 'w-1', table_number: 4 },
    });
    expect(res.statusCode).toBe(200);
    const row = harness.db.tables.commander_waitlist[0];
    expect(logAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      targetId: row.id, venueId: 12, metadata: expect.objectContaining({
        table_number: 4, call_count: row.call_count, called_at: row.last_called_at,
      }),
    }));
  });
});

describe('desk signup transport retries', () => {
  it('returns the original row for the same request, keeping different games independent', async () => {
    const headers = await staffHeader(S.floor);
    const body = { venue_id: 12, game_type: 'plo', stakes: '2/5', player_name: 'Test Walk In', signup_method: 'walk_in',
      client_entry_id: '341614bf-861d-4a42-bfb1-8ac86e6246d1' };
    const post = (payload) => call(routes.add, { method:'POST', headers, body:payload });
    harness.db.uniqueKeys = { commander_waitlist: ['id'] };
    const result = await Promise.all([post(body),post(body)]);
    expect(result.map(r => r.statusCode).sort()).toEqual([200,201]);
    expect((await post(body)).body.data.replayed).toBe(true);
    expect((await post({...body,stakes:'5/10'})).statusCode).toBe(409);
    expect((await post({...body,stakes:'5/10',client_entry_id:'341614bf-861d-4a42-bfb1-8ac86e6246d2'})).statusCode).toBe(201);
    expect(harness.db.tables.commander_waitlist.filter(r => r.player_name === body.player_name)).toHaveLength(2);
  });
});

describe('seating returns the other games affected', () => {
  for (const clear of [true, false]) {
    it(`reports actual removed and remaining games when clear_other_lists is ${clear}`, async () => {
      const [primary] = harness.db.tables.commander_waitlist;
      const other = {...primary, id:'w-other',game_type:'plo',stakes:'2/5'};
      const namesake = {...other, id:'w-namesake', player_phone:'+12025550199'};
      harness.db.tables.commander_waitlist.push(other,namesake);
      const result = await call(routes.seatBody, { method:'POST', headers:await staffHeader(S.floor),
        body:{waitlist_id:primary.id,table_id:'tb-1',seat_number:3,clear_other_lists:clear} });
      expect(result.statusCode).toBe(200);
      const expected = [{id:'w-other',game_type:'plo',stakes:'2/5'}];
      expect(result.body.data.other_lists).toEqual({confirmed:true,removed:clear ? expected : [],remaining:clear ? [] : expected});
      expect(other.status).toBe(clear ? 'removed' : 'waiting');
      expect(namesake.status).toBe('waiting');
    });
  }
});

describe('explicit other list choices and competing seat assignments', () => {
  it('clears only the selected matching active entry and preserves unseen, foreign and namesake rows', async () => {
    const [primary] = harness.db.tables.commander_waitlist;
    const add = (id, extra) => ({...primary, id, game_type:'plo', stakes:'2/5', position:7, ...extra});
    const remove = add('w-remove'), keep = add('w-keep', { stakes:'5/10' }), unseen = add('w-new');
    const foreign = add('w-foreign', {venue_id:44}), namesake = add('w-namesake', {player_phone:'+12025550199'});
    harness.db.tables.commander_waitlist.push(remove, keep, unseen, foreign, namesake);
    const result = await call(routes.seatBody, { method:'POST', headers:await staffHeader(S.floor),
      body:{waitlist_id:primary.id,table_id:'tb-1',seat_number:3,clear_other_lists:false,remove_other_ids:[remove.id,foreign.id,namesake.id]} });
    expect(result.statusCode).toBe(200);
    expect(result.body.data.other_lists.confirmed).toBe(true);
    expect(result.body.data.other_lists.removed.map(r=>r.id)).toEqual([remove.id]);
    expect(result.body.data.other_lists.remaining.map(r=>r.id).sort()).toEqual([keep.id,unseen.id].sort());
    for (const row of [keep,unseen,foreign,namesake]) expect(row).toMatchObject({status:'waiting',position:7});
  });

  it('refuses a malformed selection before claiming the seat', async () => {
    const before = waitlistSnapshot();
    const result = await call(routes.seatBody, { method:'POST', headers:await staffHeader(S.floor),
      body:{waitlist_id:'w-1',table_id:'tb-1',seat_number:3,remove_other_ids:'w-2'} });
    expect(result.statusCode).toBe(400);
    expect(waitlistSnapshot()).toBe(before);
  });

  it('returns the exact table and seat when the atomic write loses the race, without clearing any list', async () => {
    const before = waitlistSnapshot();
    harness.db.rpcHandlers.commander_seat_waitlist_atomic = () => ({data:null,error:{message:'SEAT_TAKEN'}});
    const result = await call(routes.seatBody, {method:'POST', headers:await staffHeader(S.floor),
      body:{waitlist_id:'w-1',table_id:'tb-1',seat_number:3,remove_other_ids:['w-2']} });
    expect(result.statusCode).toBe(409);
    expect(result.body.error).toEqual({code:'SEAT_TAKEN',table_number:1,seat_number:3,message:'Table 1 Seat 3 Is Already Occupied'});
    expect(waitlistSnapshot()).toBe(before);
  });
});
