/**
 * Route audit 2026-12-10 (CMD-F), found while reading the dealer, dealers,
 * games, tables and notifications directories line by line: writes that
 * stopped at a staff session although every screen that sends them is limited
 * by role, and whose sibling routes already carry the rule.
 *  - games: launching from the interest list, breaking a table, must-move
 *    links, must-move declines, promoting a main table (supervisor roles, the
 *    rule POST /api/games and PATCH /api/games/[id] use); moving a must-move
 *    player (Manage Waitlist or Manage Games: the desk sends it too).
 *  - tables: rule tags (Manage Games or Manage Waitlist), private bookings and
 *    bulk table creation (Manage Games).
 *  - dealers: advancing or pushing the whole string, applying a fairness
 *    push, recording a rotation by hand (supervisor roles). The single-dealer
 *    actions dealer tablets send are unchanged.
 *  - notifications: deleting (Send Notifications), marking a player's
 *    notification read (addressee only), the test push (owner and manager).
 *  - dealer/sessions/[id]/add-time: minutes are a whole number from 1 to 720.
 *  - games/live (public): no staff row id.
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
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/venueSocialPublisher', () => ({ publishVenueSocialEvent: vi.fn(async () => ({ published: false })) }));
const pushes = [];
vi.mock('../../src/lib/commander/webPushSender', () => ({
  isWebPushConfigured: () => true,
  sendWebPushNotification: vi.fn(async (sub, payload) => { pushes.push({ to: sub.endpoint, payload }); return { ok: true, sent: 1 }; }),
  sendWebPushToVenue: vi.fn(async (_sb, args) => { pushes.push({ to: 'venue', payload: args.payload }); return { sent: 1, failed: 0 }; }),
  sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })),
}));

const load = async (p) => (await import(routePath(p))).default;
const R = {
  interest: await load('../../pages/api/games/interest-trigger.js'),
  breakTable: await load('../../pages/api/games/[id]/break.js'),
  mustMove: await load('../../pages/api/games/[id]/must-move.js'),
  decline: await load('../../pages/api/games/[id]/must-move-decline.js'),
  mustMoveStatus: await load('../../pages/api/games/must-move-status.js'),
  live: await load('../../pages/api/games/live.js'),
  tags: await load('../../pages/api/tables/tags.js'),
  booking: await load('../../pages/api/tables/private-booking.js'),
  provision: await load('../../pages/api/tables/provision-tables.js'),
  pushString: await load('../../pages/api/dealers/push-string.js'),
  fairness: await load('../../pages/api/dealers/fairness.js'),
  rotation: await load('../../pages/api/dealers/rotation.js'),
  rotations: await load('../../pages/api/dealers/rotations.js'),
  notification: await load('../../pages/api/notifications/[id].js'),
  notificationRead: await load('../../pages/api/notifications/[id]/read.js'),
  testPush: await load('../../pages/api/notifications/test-push.js'),
  addTime: await load('../../pages/api/dealer/sessions/[id]/add-time.js'),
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
};
const FUTURE = '2027-01-15T20:00:00.000Z';

// The in-memory database filters on the literal column name, so the embedded
// venue filter of games/live ('poker_venues.is_active') is seeded as a column.
function seed() {
  return {
    commander_staff: Object.values(S),
    poker_venues: [{ id: 12, name: 'Room Twelve', is_active: true, commander_enabled: true }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_tables: [
      { id: 'tb-1', venue_id: 12, table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use', mode: 'cash', current_game_id: 'g-main', features: {} },
      { id: 'tb-2', venue_id: 12, table_number: 2, table_name: 'Table 2', max_seats: 9, status: 'in_use', mode: 'cash', current_game_id: 'g-feed', features: {} },
      { id: 'tb-3', venue_id: 12, table_number: 3, table_name: 'Table 3', max_seats: 9, status: 'available', mode: 'inactive', table_purpose: null, features: {} },
    ],
    commander_games: [
      { id: 'g-main', venue_id: 12, table_id: 'tb-1', game_type: 'nlh', stakes: '1/3', status: 'running', is_must_move: false, parent_game_id: null, current_players: 1, max_players: 9, dealer_staff_id: 'dealer-a', created_at: new Date().toISOString(), poker_venues: { id: 12, name: 'Room Twelve', is_active: true }, 'poker_venues.is_active': true },
      { id: 'g-feed', venue_id: 12, table_id: 'tb-2', game_type: 'nlh', stakes: '1/3', status: 'running', is_must_move: true, parent_game_id: 'g-main', current_players: 1, max_players: 9, dealer_staff_id: null, created_at: new Date().toISOString(), poker_venues: { id: 12, name: 'Room Twelve', is_active: true }, 'poker_venues.is_active': true },
    ],
    commander_seats: [{ id: 'seat-f1', game_id: 'g-feed', seat_number: 4, status: 'occupied', player_id: null, player_name: 'Ada Lovelace', seated_at: '2026-12-10T10:00:00Z', created_at: '2026-12-10T10:00:00Z' }],
    commander_table_seats: [{ venue_id: 12, table_number: 2, seat_number: 4, status: 'occupied', player_name: 'Ada Lovelace', member_id: null }],
    commander_table_sessions: [{ id: 'ts-1', venue_id: 12, table_number: 1, seat_number: 2, status: 'active', member_id: null, player_name: 'Bo Diddley', time_allocated_minutes: 60, time_added_minutes: 0, started_at: new Date().toISOString() }],
    commander_waitlist: [],
    commander_dealers: [
      { id: 'd-1', venue_id: 12, name: 'Dee One', is_active: true, current_status: 'dealing', certified_games: ['nlh'] },
      { id: 'd-2', venue_id: 12, name: 'Dee Two', is_active: true, current_status: 'available', certified_games: ['nlh'] },
    ],
    commander_dealer_rotations: [{ id: 'rot-1', venue_id: 12, dealer_id: 'd-1', dealer_name: 'Dee One', table_id: 'tb-1', table_number: 1, started_at: new Date().toISOString(), ended_at: null }],
    commander_notifications: [
      { id: 'n-room', venue_id: 12, player_id: null, message: 'Room Alert', read_at: null },
      { id: 'n-player', venue_id: 12, player_id: 'user-p', message: 'Your Seat Is Ready', channel: 'sms', read_at: null },
    ],
    commander_audit_logs: [],
    commander_activity_log: [],
  };
}

beforeEach(() => {
  pushes.length = 0;
  const db = resetWithExtras(seed());
  db.rpcHandlers.commander_floor_break = vi.fn(() => ({ data: { closed: true }, error: null }));
  db.rpcHandlers.commander_floor_push = () => ({ data: { rotated_count: 1 }, error: null });
  db.rpcHandlers.commander_floor_move = vi.fn(args => ({ data: { to_table: 1, player_name: 'Ada Lovelace' }, error: null }));
  db.rpcHandlers.commander_adjust_session_added_minutes = (a) => ({ data: a.p_delta, error: null });
  harness.db.users['t-player'] = { id: 'user-p' };
});

const post = async (route, row, body, query = {}) => call(route, { method: 'POST', query, body, headers: await staffHeader(row) });
const SENDERS = {
  'POST /games/interest-trigger': (row) => post(R.interest, row, { game_type: 'plo', stakes: '2/5', table_id: 'tb-3' }),
  'POST /games/[id]/break': (row) => post(R.breakTable, row, { dry_run: true }, { id: '00000000-0000-4000-8000-000000000007' }),
  'POST /games/[id]/must-move': (row) => post(R.mustMove, row, { parent_game_id: 'g-feed' }, { id: 'g-main' }),
  'DELETE /games/[id]/must-move': async (row) => call(R.mustMove, { method: 'DELETE', query: { id: 'g-feed' }, headers: await staffHeader(row) }),
  'POST /games/[id]/must-move-decline': (row) => post(R.decline, row, { seat_number: 4, policy: 'cash_out' }, { id: 'g-feed' }),
  'POST /games/must-move-status promote_main': (row) => post(R.mustMoveStatus, row, { action: 'promote_main', new_main_game_id: 'g-feed', old_main_game_id: 'g-main' }),
  'POST /tables/private-booking': (row) => post(R.booking, row, { table_number: 3, host_name: 'High Roller', seat_count: 6, deposit_amount: 5000, start_time: FUTURE }),
  'POST /tables/provision-tables': (row) => post(R.provision, row, { venue_id: 12, count: 6 }),
  'POST /dealers/push-string': (row) => post(R.pushString, row, { action: 'advance' }),
  'POST /dealers/fairness apply_push': (row) => post(R.fairness, row, { action: 'apply_push', assignments: [{ dealer_id: 'd-2', table_id: 'tb-2' }], breaks_required: [] }),
  'POST /dealers/rotation': (row) => post(R.rotation, row, { dealer_id: 'd-2', table_number: 2 }),
  'POST /dealers/rotations push_string': (row) => post(R.rotations, row, { action: 'push_string', table_ids: ['tb-1', 'tb-2'], incoming_dealer_id: 'd-2' }),
};
const snapshot = () => JSON.stringify([
  harness.db.tables.commander_games, harness.db.tables.commander_tables, harness.db.tables.commander_seats,
  harness.db.tables.commander_dealer_rotations, harness.db.tables.commander_dealers, harness.db.tables.commander_venue_settings,
]);

describe('supervisor writes in games, tables and dealers', () => {
  for (const [label, sendAs] of Object.entries(SENDERS)) {
    for (const who of ['dealer', 'cashier', 'security', 'brush']) {
      it(`restricted: ${label} refuses a ${who} session and changes nothing`, async () => {
        const before = snapshot();
        const res = await sendAs(S[who]);
        expect(res.statusCode).toBe(403);
        expect(snapshot()).toBe(before);
        expect(pushes).toHaveLength(0);
      });
    }
    for (const who of ['floor', 'dual', 'manager', 'owner']) {
      it(`allowed: ${label} still answers a ${who} session`, async () => {
        const res = await sendAs(S[who]);
        expect([401, 403]).not.toContain(res.statusCode);
      });
    }
  }
});

describe('writes the waitlist desk also sends', () => {
  const move = (row) => post(R.mustMoveStatus, row, { must_move_game_id: 'g-feed', target_game_id: 'g-main' });
  const tag = (row) => post(R.tags, row, { table_id: 'tb-1', tags: [] });

  for (const who of ['dealer', 'cashier', 'security']) {
    it(`restricted: a ${who} session cannot move a must-move player or change rule tags`, async () => {
      const before = snapshot();
      expect((await move(S[who])).statusCode).toBe(403);
      expect((await tag(S[who])).statusCode).toBe(403);
      expect(snapshot()).toBe(before);
    });
  }
  for (const who of ['brush', 'floor', 'manager']) {
    it(`allowed: a ${who} session moves a must-move player and changes rule tags`, async () => {
      expect((await move(S[who])).statusCode).toBe(200);
      expect(harness.db.rpcHandlers.commander_floor_move).toHaveBeenCalledWith(expect.objectContaining({ p_venue: 12, p_move: expect.objectContaining({ source: 'g-feed', target: 'g-main', actor: S[who].id }) }));
      expect((await tag(S[who])).statusCode).toBe(200);
    });
  }
  it('unchanged: every staff session still reads must-move status, rule tags and bookings', async () => {
    for (const route of [R.mustMoveStatus, R.tags, R.booking]) {
      const res = await call(route, { method: 'GET', query: { venue_id: '12' }, headers: await staffHeader(S.dealer) });
      expect(res.statusCode).toBe(200);
    }
  });
});

describe('the authenticated break plan', () => {
  it('requires a reviewed plan and takes room and game scope from the signed session and URL', async () => {
    const game = '00000000-0000-4000-8000-000000000007';
    const hash = '0123456789abcdef0123456789abcdef';
    const bare = await post(R.breakTable, S.floor, {}, { id: game });
    expect(bare.statusCode).toBe(409);
    expect(harness.db.rpcHandlers.commander_floor_break).not.toHaveBeenCalled();
    const key = '11111111-1111-4111-8111-111111111111';
    for (const [id, expected] of [['invalid', hash], [game, 'wrong']]) {
      expect((await post(R.breakTable, S.floor, { expected, request_id: key }, { id })).statusCode).toBe(400);
    }
    expect(harness.db.rpcHandlers.commander_floor_break).not.toHaveBeenCalled();
    const result = await post(R.breakTable, S.floor, { request_id: key, venue_id: 99, game_id: 'other', expected: hash }, { id: game });
    expect(result.statusCode).toBe(200);
    expect(harness.db.rpcHandlers.commander_floor_break).toHaveBeenCalledWith({ p_venue: 12, p_key: key,
      p_plan: { game_id: game, expected: hash, dry_run: false } });
  });
});

describe('dealer tablets keep their own actions', () => {
  // 2026-12-10 (CMD-J): the dealer tablet (pages/commander/dealer/[tableNumber].js)
  // sends push with no table_id (its dealer off the table), break and return.
  // Pushing a dealer ONTO a table is the Dealers, Dealer Rotation and Floor
  // screens' move (floor and above); cmdj-staff-role-reads pins that.
  it('allowed: a dealer session pushes its dealer off the table through /dealers/rotations', async () => {
    const res = await post(R.rotations, S.dealer, { action: 'push', dealer_id: 'd-2' });
    expect(res.statusCode).toBe(200);
  });
  it('allowed: a dealer session previews a fairness push (nothing is written)', async () => {
    const before = snapshot();
    const res = await post(R.fairness, S.dealer, { action: 'preview_push' });
    expect(res.statusCode).toBe(200);
    expect(snapshot()).toBe(before);
  });
});

describe('notifications', () => {
  const del = async (headers, id) => call(R.notification, { method: 'DELETE', query: { id }, headers });
  const ids = () => harness.db.tables.commander_notifications.map((n) => n.id);

  for (const who of ['dealer', 'cashier', 'security', 'brush']) {
    it(`restricted: a ${who} session cannot delete the room's notifications`, async () => {
      expect((await del(await staffHeader(S[who]), 'n-player')).statusCode).toBe(403);
      expect((await del(await staffHeader(S[who]), 'n-room')).statusCode).toBe(403);
      expect(ids()).toEqual(['n-room', 'n-player']);
    });
  }
  it('allowed: the Notifications page roles delete, and a player deletes their own', async () => {
    expect((await del(await staffHeader(S.floor), 'n-room')).statusCode).toBe(200);
    expect((await del({ authorization: 'Bearer t-player' }, 'n-player')).statusCode).toBe(200);
    expect(ids()).toEqual([]);
  });

  it('restricted: staff cannot mark a player\'s notification read through /[id]/read', async () => {
    const res = await call(R.notificationRead, { method: 'PATCH', query: { id: 'n-player' }, headers: await staffHeader(S.manager) });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_notifications[1].read_at).toBeNull();
  });
  it('allowed: staff mark a room notification read', async () => {
    const res = await call(R.notificationRead, { method: 'PATCH', query: { id: 'n-room' }, headers: await staffHeader(S.dealer) });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_notifications[0].read_at).toBeTruthy();
  });

  for (const who of ['dealer', 'cashier', 'security', 'brush', 'floor', 'dual']) {
    it(`restricted: a ${who} session cannot send a test push with its own text or to its own address`, async () => {
      const toRoom = await post(R.testPush, S[who], { title: 'Free Chips Tonight', body: 'Call 555-0100' });
      expect(toRoom.statusCode).toBe(403);
      const toAddress = await post(R.testPush, S[who], { subscription: { endpoint: 'https://internal.example.test/hook', keys: {} } });
      expect(toAddress.statusCode).toBe(403);
      expect(pushes).toHaveLength(0);
    });
  }
  it('allowed: System Info sends the test push for a manager and an owner', async () => {
    expect((await post(R.testPush, S.manager, {})).statusCode).toBe(200);
    expect((await post(R.testPush, S.owner, {})).statusCode).toBe(200);
    expect(pushes).toHaveLength(2);
  });
});

describe('POST /api/dealer/sessions/[id]/add-time: minutes are bounded', () => {
  const add = (minutes) => post(R.addTime, S.floor, { minutes }, { id: 'ts-1' });
  it('restricted: a dealer never adds time', async () => {
    const res = await post(R.addTime, S.dealer, { minutes: 60 }, { id: 'ts-1' });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('TIME_AT_FRONT_DESK');
    expect(harness.db.rpcCalls).toHaveLength(0);
  });
  for (const bad of [100000, 721, 0.5, '90abc', true]) {
    it(`restricted: ${JSON.stringify(bad)} minutes are refused`, async () => {
      const res = await add(bad);
      expect(res.statusCode).toBe(400);
      expect(harness.db.rpcCalls.filter((c) => c.fn === 'commander_adjust_session_added_minutes')).toHaveLength(0);
    });
  }
  for (const good of [30, 60, '120', 720]) {
    it(`allowed: ${JSON.stringify(good)} minutes are added from the floor`, async () => {
      harness.db.tables.commander_table_sessions[0].member_id = 'member-bo';
      harness.db.tables.commander_members = [{ id: 'member-bo', venue_id: 12, membership_status: 'active', membership_tier: 'standard', time_balance_minutes: 1000 }];
      const res = await add(good);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.minutes_added).toBe(Number(good));
    });
  }
});

describe('GET /api/games/live (public)', () => {
  it('restricted: the answer carries no staff row id', async () => {
    const res = await call(R.live, { method: 'GET', query: {}, headers: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.games.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body)).not.toContain('dealer_staff_id');
    expect(JSON.stringify(res.body)).not.toContain('dealer-a');
  });
  it('allowed: the game fields the hub reads are still there', async () => {
    const res = await call(R.live, { method: 'GET', query: { venue_id: '12' }, headers: {} });
    expect(res.body.data.games[0]).toMatchObject({ venue_id: 12, game_type: 'nlh', stakes: '1/3', status: 'running', waitlist_count: 0 });
  });
});
