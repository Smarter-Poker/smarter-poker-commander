/**
 * GET /api/commander/floor/attention (2026-12-11): every Needs Attention feed
 * in one request. Real handler, real auth.js and real roleAccess/tierConfig
 * over the in-memory database; the dealer string and must-move feeds run the
 * real reads of those two routes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { likeToRegExp } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: attention } = await import('../../pages/api/floor/attention.js');
const { clearVenueSettingsCache } = await import('../../src/lib/commander/venueSettings');
const { allowedFloorFeeds } = await import('../../src/lib/commander/floorAttention');

const NOW = Date.now();
const ago = (ms) => new Date(NOW - ms).toISOString();
const MIN = 60000;
const HOUR = 60 * MIN;
const S = {
  floor: staffRow('floor-a', 12, 'floor'),
  manager: staffRow('mgr-a', 12, 'manager'),
  dealer: staffRow('dealer-a', 12, 'dealer'),
  security: staffRow('sec-a', 12, 'security'),
  cashier: staffRow('cash-a', 12, 'cashier'),
  brush: staffRow('brush-a', 12, 'brush'),
};
const ISSUED = NOW - 2 * 24 * HOUR;

function seed({ tier = 'club', tc = {} } = {}) {
  const db = harness.reset({
    commander_staff: Object.values(S),
    poker_venues: [{ id: 12, name: 'Room 12', commander_tier: tier }],
    commander_subscriptions: [{ venue_id: 12, tier, status: 'active', created_at: ago(30 * 24 * HOUR) }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: { tc_config: { device_credential_version: 3, ...tc } } }],
    commander_venue_reward_rules: [{ venue_id: 12, max_session_hours: 24 }],
    commander_floor_calls: [
      { id: 'call-1', venue_id: 12, table_number: 4, priority: 'urgent', status: 'pending', reason: 'chip_fill', created_at: ago(9 * MIN) },
      { id: 'call-2', venue_id: 12, table_number: 4, priority: 'normal', status: 'acknowledged', reason: 'service', responded_by: 'Alex', created_at: ago(3 * MIN) },
    ],
    commander_tables: [
      { id: 't1', venue_id: 12, table_number: 1, status: 'in_use', game_type: 'nlh', stakes: '1/3' },
      { id: 't2', venue_id: 12, table_number: 2, status: 'in_use', game_type: 'nlh', stakes: '1/3' },
      { id: 't5', venue_id: 12, table_number: 5, status: 'in_use', max_seats: 9 },
      { id: 't7', venue_id: 12, table_number: 7, status: 'in_use', max_seats: 9 },
    ],
    commander_dealers: [{ id: 'd1', venue_id: 12, name: 'Ana', is_active: true, current_status: 'dealing' }],
    commander_dealer_rotations: [
      { id: 'r1', venue_id: 12, dealer_id: 'd1', dealer_name: 'Ana', table_id: 't1', table_number: 1, started_at: ago(45 * MIN), ended_at: null },
    ],
    commander_games: [
      { id: 'g-main', venue_id: 12, game_type: 'NLH', stakes: '2/5', status: 'running', table_id: 't5', is_must_move: false, parent_game_id: null, max_players: 9, created_at: ago(5 * HOUR) },
      { id: 'g-feed', venue_id: 12, game_type: 'NLH', stakes: '2/5', status: 'running', table_id: 't7', is_must_move: true, parent_game_id: 'g-main', max_players: 9, created_at: ago(4 * HOUR) },
    ],
    commander_seats: [
      { id: 'seat-1', game_id: 'g-feed', seat_number: 3, player_name: 'Ben', status: 'occupied', seated_at: ago(26 * HOUR), created_at: ago(26 * HOUR), session_id: 'sess-1' },
    ],
    commander_table_seats: [],
    commander_table_sessions: [
      { id: 'sess-1', venue_id: 12, table_number: 7, seat_number: 3, player_name: 'Ben', status: 'active', started_at: ago(26 * HOUR + 5 * MIN) },
      { id: 'sess-2', venue_id: 12, table_number: 5, seat_number: 1, player_name: 'Cy', status: 'paused', started_at: ago(30 * HOUR) },
      { id: 'sess-3', venue_id: 12, table_number: 5, seat_number: 2, player_name: 'Di', status: 'active', started_at: ago(2 * HOUR) },
      { id: 'sess-4', venue_id: 12, table_number: 5, seat_number: 4, player_name: 'Ed', status: 'completed', started_at: ago(40 * HOUR) },
    ],
    commander_table_displays: [
      { venue_id: 12, device_id: `paired-12-table-5-v3-abcdef12-${ISSUED}`, device_type: 'tablet', last_heartbeat: ago(12 * MIN) },
      { venue_id: 12, device_id: `paired-12-table-1-v3-abcdef13-${ISSUED}`, device_type: 'tablet', last_heartbeat: ago(1 * MIN) },
    ],
  });
  // Two builder calls the in-memory database lacks: like() and not(col, 'is', null).
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    const cells = (test) => ({ map: () => ({ includes: (cell) => test(cell) }) });
    b.like = (col, pattern) => b.in(col, cells((cell) => likeToRegExp(pattern).test(cell)));
    b.not = (col, op, val) => (op === 'is' && val === null ? b.in(col, cells((cell) => cell !== 'null' && cell !== 'undefined')) : b);
    return b;
  };
  db.reads = [];
  const tracked = db.client.from;
  db.client.from = (name) => { db.reads.push(name); return tracked(name); };
  clearVenueSettingsCache();
  return db;
}

const get = async (row, query = {}) => call(attention, { method: 'GET', query: { venue_id: '12', ...query }, headers: await staffHeader(row) });
const labels = (feed) => (feed?.rows || []).map((row) => row.label);

beforeEach(() => { seed(); });

describe('one combined Needs Attention read', () => {
  it('returns every feed with rows built by the shared row functions', async () => {
    const res = await get(S.manager);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Date.parse(res.body.generated_at)).toBeGreaterThan(0);
    const { feeds } = res.body;
    expect(Object.keys(feeds).sort()).toEqual(['calls', 'clocks', 'dealers', 'moves', 'tablets']);
    expect(labels(feeds.calls)).toEqual(['Table 4 · Urgent Chip Fill']);
    expect(feeds.dealers.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Table 2 Needs A Dealer', href: '/commander/dealer-rotation?tableId=t2&focus=assign-dealer' }),
      expect.objectContaining({ label: 'Table 1 Late Push', href: '/commander/dealer-rotation?tableId=t1&focus=push', detail: 'Ana · 15 Min Late', alert: 'late_push' }),
    ]));
    expect(feeds.moves.rows).toEqual([expect.objectContaining({
      label: 'Table 7 Seat 3 To Table 5 Seat 3', href: '/commander/must-move?gameId=g-feed&focus=move-g-feed', detail: 'Seat Available For Ben',
    })]);
    expect(feeds.tablets.rows).toEqual([expect.objectContaining({
      label: 'Table 5 Tablet Not Checking In', href: '/commander/table-tablets?tableId=t5&panel=tablets', detail: 'Last Seen 12 Min Ago',
    })]);
    expect(feeds.clocks.rows.map((row) => [row.label, row.detail, row.href])).toEqual([
      ['Table 5 Clock Running 30 Hr', 'Cy · Seat 1 · Paused', '/commander/tables?tableId=t5&seat=1&sessionId=sess-2&focus=end-session'],
      ['Table 7 Clock Running 26 Hr', 'Ben · Seat 3', '/commander/tables?tableId=t7&seat=3&sessionId=sess-1&focus=end-session'],
    ]);
  });

  it('gives Shift Handoff every open call, not only unclaimed urgent ones', async () => {
    const res = await get(S.manager, { handoff: '1' });
    expect(labels(res.body.feeds.calls).sort()).toEqual(['Table 4 · Normal Service', 'Table 4 · Urgent Chip Fill']);
  });

  it('uses the room longest sitting for Clocks Running', async () => {
    harness.db.tables.commander_venue_reward_rules[0].max_session_hours = 28;
    expect(labels((await get(S.manager)).body.feeds.clocks)).toEqual(['Table 5 Clock Running 30 Hr']);
    harness.db.tables.commander_venue_reward_rules = [];
    expect(labels((await get(S.manager)).body.feeds.clocks)).toEqual(['Table 5 Clock Running 30 Hr', 'Table 7 Clock Running 26 Hr']);
  });
});

describe('each feed only for a role and plan that may open it', () => {
  const keys = async (row) => Object.keys((await get(row)).body.feeds).sort();
  it('mirrors the launcher filter for every role', async () => {
    for (const row of Object.values(S)) {
      expect(await keys(row)).toEqual(allowedFloorFeeds(row.role, 'club').map((feed) => feed.key).sort());
    }
  });
  it('a dealer and a cashier get no feeds; security gets Floor Calls only; floor staff get all five', async () => {
    expect(await keys(S.dealer)).toEqual([]);
    expect(await keys(S.cashier)).toEqual([]);
    expect(await keys(S.security)).toEqual(['calls']);
    expect(await keys(S.floor)).toEqual(['calls', 'clocks', 'dealers', 'moves', 'tablets']);
  });
  it('reads the plan on the server: a home game room does not get Floor Calls, Dealer Coverage or Must-Move', async () => {
    seed({ tier: 'home_game' });
    expect(await keys(S.manager)).toEqual(['clocks', 'tablets']);
    expect(harness.db.reads).not.toContain('commander_floor_calls');
  });
  it('reports every feed unavailable when the plan cannot be read', async () => {
    harness.db.failTables.commander_subscriptions = true;
    const { feeds } = (await get(S.manager)).body;
    expect(Object.values(feeds).every((feed) => feed.unavailable === true)).toBe(true);
    expect(Object.keys(feeds).sort()).toEqual(['calls', 'clocks', 'dealers', 'moves', 'tablets']);
  });
});

describe('per-room alert switches', () => {
  it('leaves Push Due, Table Tablets and Clocks Running out when the room turned them off, and does not read them', async () => {
    seed({ tc: { floor_alert_push_due: false, floor_alert_tablets: false, floor_alert_clocks: false } });
    const { feeds } = (await get(S.manager)).body;
    expect(Object.keys(feeds).sort()).toEqual(['calls', 'dealers', 'moves']);
    expect(labels(feeds.dealers)).toEqual(['Table 2 Needs A Dealer', 'Table 5 Needs A Dealer', 'Table 7 Needs A Dealer']);
    expect(harness.db.reads).not.toContain('commander_table_displays');
    expect(harness.db.reads).not.toContain('commander_venue_reward_rules');
  });
  it('turns each one off on its own', async () => {
    seed({ tc: { floor_alert_tablets: false } });
    const { feeds } = (await get(S.manager)).body;
    expect(feeds.tablets).toBeUndefined();
    expect(labels(feeds.dealers)).toContain('Table 1 Late Push');
    expect(feeds.clocks.rows).toHaveLength(2);
  });
});

describe('one failing feed', () => {
  it('reports only that feed unavailable', async () => {
    harness.db.failTables.commander_table_displays = true;
    const { feeds } = (await get(S.manager)).body;
    expect(feeds.tablets).toEqual({ unavailable: true });
    expect(feeds.calls.rows).toHaveLength(1);
    expect(feeds.dealers.rows).toHaveLength(4);
    expect(feeds.moves.rows).toHaveLength(1);
    expect(feeds.clocks.rows).toHaveLength(2);
  });
  it('a failed dealer string or must-move read is unavailable, never zero rows', async () => {
    harness.db.failTables.commander_dealer_rotations = true;
    harness.db.failTables.commander_games = true;
    const { feeds } = (await get(S.manager)).body;
    expect(feeds.dealers).toEqual({ unavailable: true });
    expect(feeds.moves).toEqual({ unavailable: true });
    expect(feeds.calls.rows).toHaveLength(1);
  });
  it('a failed rules or sessions read makes Clocks Running unavailable', async () => {
    harness.db.failTables.commander_table_sessions = true;
    const { feeds } = (await get(S.manager)).body;
    expect(feeds.clocks).toEqual({ unavailable: true });
    expect(feeds.calls.rows).toHaveLength(1);
  });
});

describe('auth', () => {
  it('refuses another room, a missing session and unsupported methods', async () => {
    expect((await get(S.manager, { venue_id: '99' })).statusCode).toBe(403);
    expect((await call(attention, { method: 'GET', query: {} })).statusCode).toBe(401);
    expect((await call(attention, { method: 'DELETE', headers: await staffHeader(S.manager) })).statusCode).toBe(405);
  });
  it('GET never writes', async () => {
    await get(S.manager);
    expect(harness.db.writes).toEqual([]);
  });
  it('POST dismisses alerts durably and hides them on subsequent GET', async () => {
    const { attentionAlertKey } = await import('../../src/lib/commander/floorAttentionServer.js');
    const before = await get(S.manager);
    expect(before.statusCode).toBe(200);
    expect(before.body.feeds.calls.rows).toHaveLength(1);
    const callRow = before.body.feeds.calls.rows[0];
    const alertId = attentionAlertKey(callRow);
    expect(alertId).toBeTruthy();

    const dismiss = await call(attention, {
      method: 'POST',
      headers: await staffHeader(S.manager),
      body: { action: 'dismiss', alert_ids: [alertId] },
    });
    expect(dismiss.statusCode).toBe(200);
    expect(dismiss.body.success).toBe(true);
    expect(dismiss.body.dismissed).toBe(1);

    const after = await get(S.manager);
    expect(after.statusCode).toBe(200);
    expect(after.body.feeds.calls.rows).toHaveLength(0);
  });
});

describe('the switches save in the room settings and the endpoint obeys them', () => {
  it('Settings saves a switch off, reads it back, and the next read leaves that feed out', async () => {
    const { default: settings } = await import('../../pages/api/settings.js');
    const put = await call(settings, { method: 'PUT', headers: await staffHeader(S.manager), body: { floor_alert_clocks: false } });
    expect(put.statusCode).toBe(200);
    const tc = harness.db.tables.commander_venue_settings[0].desk_customization.tc_config;
    expect(tc.floor_alert_clocks).toBe(false);
    expect(tc.device_credential_version).toBe(3);
    const read = await call(settings, { method: 'GET', headers: await staffHeader(S.manager) });
    const data = read.body.data || read.body;
    expect(data.floor_alert_clocks).toBe(false);
    expect(data.floor_alert_tablets).toBe(true);
    clearVenueSettingsCache();
    expect((await get(S.manager)).body.feeds.clocks).toBeUndefined();
  });
});
