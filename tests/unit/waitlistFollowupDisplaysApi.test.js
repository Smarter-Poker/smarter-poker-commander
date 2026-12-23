/**
 * Waitlist desk follow-up, displays lane: the server reads and routes behind
 * the TV board, the public list, the table tablet and the feeder move text.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = file => readFileSync(join(ROOT, file), 'utf8');

const state = { staff: null, tables: {}, updates: [], inserts: [], sms: [], twilio: true, smsRoomOff: false };

function builder(table) {
  const calls = [];
  const b = {
    select: (...a) => { calls.push(['select', ...a]); return b; },
    insert: (row) => { calls.push(['insert', row]); state.inserts.push([table, row]); return b; },
    update: (row) => { calls.push(['update', row]); state.updates.push([table, row]); return b; },
    maybeSingle: () => { calls.push(['maybeSingle']); return b; },
    then(ok, bad) {
      return Promise.resolve().then(() => {
        const source = state.tables[table];
        const result = typeof source === 'function' ? source(calls) : source;
        if (result && result.error) return { data: null, error: result.error };
        const rows = Array.isArray(result) ? result : result == null ? [] : result;
        const single = calls.some(call => call[0] === 'maybeSingle');
        return { data: single && Array.isArray(rows) ? rows[0] ?? null : rows, error: null };
      }).then(ok, bad);
    },
  };
  for (const name of ['eq', 'neq', 'in', 'is', 'not', 'or', 'gte', 'lt', 'ilike', 'order', 'limit']) {
    b[name] = (...a) => { calls.push([name, ...a]); return b; };
  }
  return b;
}
const db = { from: table => builder(table), rpc: async () => ({ data: false, error: null }) };

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => db }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => state.staff),
  guardWriteStaff: vi.fn(async () => state.staff),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} }, provenCallerKey: () => 'k' }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/floorPermissions', () => ({ enforceVenueFloorPermission: async () => true }));
vi.mock('../../src/lib/commander/smsSendGuard', () => ({ checkSmsDestination: () => ({ ok: true }), globalSendAllowed: async () => 'ok' }));
vi.mock('../../src/lib/commander/twilio', () => ({
  isTwilioConfigured: () => state.twilio,
  sendSMS: vi.fn(async (to, body) => { state.sms.push({ to, body }); return { success: true, messageId: 'SM1' }; }),
}));
vi.mock('../../src/lib/commander/venueSettings', async (original) => {
  const actual = await original();
  return { ...actual, loadVenueSettings: async () => actual.effectiveVenueSettings((state.tables.commander_venue_settings || [])[0]) };
});

const GAME = '44444444-4444-4444-8444-444444444402';
const MAIN = '44444444-4444-4444-8444-444444444401';
const SEAT = '77777777-7777-4777-8777-777777777703';
const MEMBER = '66666666-6666-4666-8666-666666666601';

function reqRes(body) {
  const res = { statusCode: 200, body: null, headersSent: false, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; this.headersSent = true; return this; } };
  return { req: { method: 'POST', query: { id: GAME }, body, headers: {} }, res };
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';
  Object.assign(state, { staff: { id: '99999999-9999-4999-8999-999999999999', venue_id: 42, role: 'floor', permissions: {} }, updates: [], inserts: [], sms: [], twilio: true });
  let settings = { must_move_priority: 2 };
  state.tables = {
    commander_venue_settings: [{ venue_id: 42, sms_notifications_enabled: true, desk_customization: { tc_config: { feeder_move_text_enabled: true } } }],
    commander_games: (calls) => {
      const update = calls.find(call => call[0] === 'update');
      if (update) { settings = update[1].settings; return [{ id: GAME, settings }]; }
      return [{ id: GAME, venue_id: 42, table_id: 't6', game_type: 'plo2510', stakes: '2/5', status: 'running', is_must_move: true, parent_game_id: MAIN, settings }];
    },
    commander_seats: [{ id: SEAT, seat_number: 3, player_id: MEMBER, player_name: 'Maria Gomez', status: 'occupied', seated_at: '2026-12-22T01:10:00Z' }],
    commander_tables: [{ id: 't6', table_number: 6 }],
    commander_members: [{ id: MEMBER, phone: '(512) 555-0199' }],
  };
});

describe('feeder move text (POST /api/games/[id]/must-move-notify, source feeder_alert)', () => {
  const body = { source: 'feeder_alert', seat_id: SEAT, destination_table: 4, destination_seat: 5 };

  it('is refused while the room switch is off, which is the default, and sends nothing', async () => {
    const { default: handler } = await import('../../pages/api/games/[id]/must-move-notify.js');
    for (const tc of [{}, { feeder_move_text_enabled: false }, { feeder_move_text_enabled: 'true' }]) {
      state.tables.commander_venue_settings = [{ venue_id: 42, desk_customization: { tc_config: tc } }];
      const { req, res } = reqRes(body);
      await handler(req, res);
      expect(res.statusCode).toBe(409);
      expect(res.body.error).toEqual({ code: 'FEEDER_TEXT_OFF', message: 'Feeder Move Texts Are Off For This Room' });
    }
    expect(state.sms).toEqual([]);
    expect(state.updates).toEqual([]);
  });

  it('texts the seated player once, naming table and seat, and never moves anyone', async () => {
    const { default: handler } = await import('../../pages/api/games/[id]/must-move-notify.js');
    const first = reqRes(body);
    await handler(first.req, first.res);
    expect(first.res.statusCode).toBe(200);
    expect(first.res.body.data.sms_sent).toBe(true);
    expect(state.sms).toHaveLength(1);
    expect(state.sms[0].to).toBe('+15125550199');
    expect(state.sms[0].body).toContain('Maria Gomez, Your Must-Move Seat Is Open At Table 4 Seat 5.');
    expect(first.res.body.data.must_move_notice).toMatchObject({ seat_id: SEAT, destination_table: 4, destination_seat: 5, sms_sent: true });
    // The only writes are the notice on the feeder game and the activity line: no seat, session or table row.
    expect(state.updates.map(([table]) => table)).toEqual(['commander_games']);
    expect(Object.keys(state.updates[0][1])).toEqual(['settings']);
    expect(state.updates[0][1].settings.must_move_priority).toBe(2);
    expect(state.inserts.map(([table]) => table)).toEqual(['commander_activity_log']);
    expect(JSON.stringify(first.res.body)).not.toContain('555');

    const again = reqRes(body);
    await handler(again.req, again.res);
    expect(again.res.statusCode).toBe(200);
    expect(again.res.body.data).toMatchObject({ already_notified: true, sms_sent: false });
    expect(state.sms).toHaveLength(1);

    const otherSeat = reqRes({ ...body, destination_seat: 2 });
    await handler(otherSeat.req, otherSeat.res);
    expect(state.sms).toHaveLength(2);
  });

  it('sends no text from any source while the room has text messages off', async () => {
    const { default: handler } = await import('../../pages/api/games/[id]/must-move-notify.js');
    state.tables.commander_venue_settings = [{ venue_id: 42, sms_notifications_enabled: false, desk_customization: { tc_config: { feeder_move_text_enabled: true } } }];
    for (const sent of [body, { seat_id: SEAT, destination_table: 4, send_sms: true }]) {
      const { req, res } = reqRes(sent);
      await handler(req, res);
      expect(res.statusCode).toBe(200);
      expect(res.body.data).toMatchObject({ sms_sent: false, reason: 'Text Messages Are Off In Settings' });
    }
    expect(state.sms).toEqual([]);
  });

  it('refuses a seat number that is not a seat', async () => {
    const { default: handler } = await import('../../pages/api/games/[id]/must-move-notify.js');
    const { req, res } = reqRes({ ...body, destination_seat: 40 });
    await handler(req, res);
    expect(res.statusCode).toBe(400);
  });

  it('the Text Player key posts that request and reads the answer', async () => {
    const { feederTextRequest, feederTextOutcome, feederAlertLine, feederAlertKey } = await import('../../src/components/commander/waitlist/FeederMoveAlerts.jsx');
    const alert = { must_move_game_id: GAME, target_game_id: MAIN, from_table: 6, from_seat: 3, to_table: 4, suggested_seat: 5, player_name: 'Maria Gomez', seat: { id: SEAT } };
    expect(feederTextRequest(alert)).toEqual([`/api/commander/games/${GAME}/must-move-notify`, body]);
    expect(feederAlertLine(alert)).toBe('Maria Gomez: Table 6 Seat 3 To Table 4 Seat 5');
    expect(feederAlertKey(alert)).not.toBe(feederAlertKey({ ...alert, seat: { id: 'other' } }));
    expect(feederTextOutcome(200, { success: true, data: { sms_sent: true } })).toEqual({ done: true, label: 'Texted' });
    expect(feederTextOutcome(200, { success: true, data: { sms_sent: false, reason: 'No Verified Phone Number On File' } })).toEqual({ done: true, label: 'No Verified Phone Number On File' });
    expect(feederTextOutcome(409, { success: false, error: { message: 'Feeder Move Texts Are Off For This Room' } })).toEqual({ done: false, label: 'Feeder Move Texts Are Off For This Room' });
    expect(feederTextOutcome(403, { success: false, error: 'Supervisor Access Required' }).label).toBe('Supervisor Access Required');
  });

  it('the room switch is off by default and saved only as a true boolean', async () => {
    const { effectiveVenueSettings } = await vi.importActual('../../src/lib/commander/venueSettings');
    expect(effectiveVenueSettings({}).feeder_move_text_enabled).toBe(false);
    expect(effectiveVenueSettings({ desk_customization: { tc_config: { feeder_move_text_enabled: true } } }).feeder_move_text_enabled).toBe(true);
    const api = read('pages/api/settings.js');
    expect(api).toContain("'feeder_move_text_enabled',");
    expect(api).toContain("nextTcConfig[extKey] = updates[extKey] === true;");
    expect(api).toContain('feeder_move_text_enabled: ext.feeder_move_text_enabled === true,');
    const page = read('pages/commander/settings.js');
    expect(page).toMatch(/feeder_move_text_enabled:\s*false/);
    expect(page).toMatch(/feeder_move_text_enabled:\s*d\.feeder_move_text_enabled\s*===\s*true/);
    expect(read('src/components/commander/settings/SettingsSecondarySections.jsx')).toContain("handleToggle('feeder_move_text_enabled')");
  });
});

describe('must-move read: one alert per open seat', () => {
  it('names the longest seated player across feeders, and only as many players as there are seats', async () => {
    const { readMustMoveStatus } = await import('../../src/lib/commander/mustMoveStatusRead');
    const games = [
      { id: 'g4', game_type: 'PLO2510', stakes: '2/5', status: 'running', table_id: 't4', is_must_move: false, parent_game_id: null, max_players: 9, created_at: '2026-12-22T00:00:00Z' },
      { id: 'g6', game_type: 'PLO2510', stakes: '2/5', status: 'running', table_id: 't6', is_must_move: true, parent_game_id: 'g4', max_players: 9, created_at: '2026-12-22T00:10:00Z' },
      { id: 'g7', game_type: 'plo2510', stakes: '$2/$5', status: 'running', table_id: 't7', is_must_move: true, parent_game_id: 'g4', max_players: 9, created_at: '2026-12-22T00:20:00Z' },
    ];
    const seat = (id, game, number, at, name) => ({ id, game_id: game, seat_number: number, player_name: name, status: 'occupied', seated_at: at });
    const mainSeats = [1, 2, 3, 4, 6, 7, 8, 9].map(n => seat('m' + n, 'g4', n, '2026-12-22T00:01:00Z', 'Main ' + n));
    state.tables = {
      commander_games: games,
      commander_tables: [{ id: 't4', table_number: 4, max_seats: 9 }, { id: 't6', table_number: 6, max_seats: 9 }, { id: 't7', table_number: 7, max_seats: 9 }],
      commander_seats: [...mainSeats, seat('s1', 'g6', 3, '2026-12-22T01:10:00Z', 'Maria Gomez'), seat('s2', 'g7', 1, '2026-12-22T01:05:00Z', 'Sam Poe')],
      commander_table_seats: [], commander_table_sessions: [], commander_waitlist: [],
    };
    const one = await readMustMoveStatus(db, 42);
    expect(one.move_alerts).toHaveLength(1);
    expect(one.move_alerts[0]).toMatchObject({ player_name: 'Sam Poe', from_table: 7, from_seat: 1, to_table: 4, suggested_seat: 5, must_move_game_id: 'g7', target_game_id: 'g4', open_seats: [5] });
    expect(one.must_move_groups).toHaveLength(1);
    expect(one.must_move_groups[0].chain.map(game => game.table_number)).toEqual([4, 6, 7]);

    state.tables.commander_seats = state.tables.commander_seats.filter(row => row.id !== 'm2');
    const two = await readMustMoveStatus(db, 42, { alertsOnly: true });
    expect(Object.keys(two)).toEqual(['move_alerts']);
    expect(two.move_alerts.map(alert => [alert.player_name, alert.suggested_seat])).toEqual([['Sam Poe', 2], ['Maria Gomez', 5]]);

    state.tables.commander_seats = [...mainSeats, seat('m5', 'g4', 5, '2026-12-22T00:01:00Z', 'Main 5'), seat('s1', 'g6', 3, '2026-12-22T01:10:00Z', 'Maria Gomez')];
    expect((await readMustMoveStatus(db, 42)).move_alerts).toEqual([]);
  });

  it('the status route, the attention feed, the TV board and the tablet read the room from that one function', () => {
    expect(read('pages/api/games/must-move-status.js')).toContain('await readMustMoveStatus(getSupabase(), venue_id');
    expect(read('src/lib/commander/tvWaitlistRead.js')).toContain('readMustMoveStatus(db, venueId)');
    expect(read('src/lib/commander/tabletFeederRead.js')).toContain('readMustMoveStatus(db, venueId)');
    expect(read('pages/api/games/must-move-status.js')).not.toContain('moveAlerts.push');
  });

  it('a Needs Attention row and the floor line name both seats', async () => {
    const { floorAttentionRows, floorFeeds } = await import('../../src/lib/commander/floorAttention');
    const { nextFeederLine } = await import('../../src/lib/commander/mustMoveChain');
    const alert = { must_move_game_id: 'g7', from_table: 7, from_seat: 1, to_table: 4, suggested_seat: 5, player_name: 'Sam Poe' };
    const row = floorAttentionRows(floorFeeds.find(feed => feed.key === 'moves'), { move_alerts: [alert] }, false, Date.now())[0];
    expect(row).toMatchObject({ label: 'Table 7 Seat 1 To Table 4 Seat 5', detail: 'Seat Available For Sam Poe' });
    expect(nextFeederLine(alert)).toBe('Next To Move: Sam Poe, Table 7 Seat 1 To Table 4 Seat 5');
  });
});

describe('TV board reads', () => {
  it('skips the must-move read for a room without feeders and prints short names when names are hidden', async () => {
    const { readTvFeederLists } = await import('../../src/lib/commander/tvWaitlistRead');
    let seatReads = 0;
    state.tables = { commander_games: [{ id: 'g4', status: 'running', is_must_move: false, parent_game_id: null }], commander_seats: () => { seatReads += 1; return []; } };
    expect(await readTvFeederLists(db, 42)).toEqual([]);
    expect(seatReads).toBe(0);

    state.tables = {
      commander_games: [
        { id: 'g4', game_type: 'NLH', stakes: '1/3', status: 'running', table_id: 't4', is_must_move: false, parent_game_id: null, max_players: 9, created_at: '2026-12-22T00:00:00Z' },
        { id: 'g6', game_type: 'NLH', stakes: '1/3', status: 'running', table_id: 't6', is_must_move: true, parent_game_id: 'g4', max_players: 9, created_at: '2026-12-22T00:10:00Z' },
      ],
      commander_tables: [{ id: 't4', table_number: 4, max_seats: 9 }, { id: 't6', table_number: 6, max_seats: 9 }],
      commander_seats: [{ id: 's1', game_id: 'g6', seat_number: 3, player_name: 'Maria Gomez', status: 'occupied', seated_at: '2026-12-22T01:10:00Z' }],
      commander_table_seats: [], commander_table_sessions: [], commander_waitlist: [],
    };
    const hidden = await readTvFeederLists(db, 42, { showNames: false });
    expect(hidden).toEqual([expect.objectContaining({ route: 'T6 To T4', target_table: 4, rows: [{ position: 1, player_name: 'Maria G.', table_number: 6, seat_number: 3 }] })]);
    expect((await readTvFeederLists(db, 42, { showNames: true }))[0].rows[0].player_name).toBe('Maria Gomez');
  });

  it('a failed feeder or game-list read prints nothing extra and never fails the board', async () => {
    const { readTvFeederLists } = await import('../../src/lib/commander/tvWaitlistRead');
    const { readRoomGameCatalog } = await import('../../src/lib/commander/roomGameNames');
    state.tables = { commander_games: { error: { message: 'down' } }, commander_game_types: { error: { message: 'down' } } };
    expect(await readTvFeederLists(db, 42)).toEqual([]);
    expect(await readRoomGameCatalog(db, 42)).toEqual([]);
    expect(await readRoomGameCatalog(db, null)).toEqual([]);
    state.tables = { commander_game_types: [{ short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5', is_active: true, rake_cap: 9 }] };
    expect(await readRoomGameCatalog(db, 42)).toEqual([{ short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5' }]);
  });

  it('the board page groups and names through the shared columns and keeps feeder rows off the waiting count', async () => {
    const page = read('pages/commander/displays/waitlist.js');
    expect(page).toContain('boardGameColumns({');
    expect(page).not.toMatch(/function gameLabel\(/);
    expect(page).toContain("entries.filter(e => e.status === 'waiting')");
    expect(page).toContain("tr('Feeder List')");
    expect(read('pages/api/displays/room-board.js')).toContain("req.query.section === 'board-extras'");
    // The dealer rotation and table break strip stays in the bottom bar, below the waiting lists and their feeder lists.
    expect(page.indexOf('styles.feederHead')).toBeLessThan(page.indexOf('<FloorStatusStrip'));
    expect(page.indexOf('<FloorStatusStrip')).toBeGreaterThan(page.indexOf('className={styles.bottomBar}'));
  });

  it('feeder rows page with the waiting list and a heading is never the last row of a page', async () => {
    const { withFeederRows } = await import('../../src/lib/commander/feederDisplay');
    expect(read('pages/commander/displays/waitlist.js')).toContain('withFeederRows(');
    const waiting = n => Array.from({ length: n }, (_, i) => ({ id: 'w' + i, status: 'waiting' }));
    const board = { target_table: 4, route: 'T6 · T7 To T4', rows: [{ position: 1, player_name: 'Sam P.', table_number: 7, seat_number: 1 }, { position: 2, player_name: 'Maria G.', table_number: 6, seat_number: 3 }] };
    const rows = withFeederRows(waiting(3), [board], 10);
    expect(rows.map(row => row.feeder || 'wait')).toEqual(['wait', 'wait', 'wait', 'head', 'row', 'row']);
    expect(rows[3]).toMatchObject({ route: 'T6 · T7 To T4', count: 2 });
    expect(rows.filter(row => row.status === 'waiting')).toHaveLength(3);
    const tight = withFeederRows(waiting(9), [board], 10);
    expect(tight.map(row => row.feeder || 'wait').slice(9)).toEqual(['gap', 'head', 'row', 'row']);
    expect(withFeederRows(waiting(2), [], 10)).toHaveLength(2);
    expect(new Set(withFeederRows(waiting(2), [board, { ...board, target_table: 7, route: 'T9 To T7' }], 10).map(row => row.id)).size).toBe(8);
  });
});

describe('table tablet feeder read', () => {
  const roomGames = [
    { id: 'g4', table_id: 't4', is_must_move: false, parent_game_id: null },
    { id: 'g6', table_id: 't6', is_must_move: true, parent_game_id: 'g4' },
    { id: 'g2', table_id: 't2', is_must_move: false, parent_game_id: null },
  ];

  it('knows from the tablet read alone whether a table is in a feeder line', async () => {
    const { tableIsInFeederLine, readTabletFeederStatus } = await import('../../src/lib/commander/tabletFeederRead');
    expect(tableIsInFeederLine(roomGames, 't6')).toBe(true);
    expect(tableIsInFeederLine(roomGames, 't4')).toBe(true);
    expect(tableIsInFeederLine(roomGames, 't2')).toBe(false);
    expect(tableIsInFeederLine(roomGames, 't9')).toBe(false);
    expect(tableIsInFeederLine(null, 't4')).toBe(false);
    let reads = 0;
    state.tables = { commander_games: () => { reads += 1; return []; } };
    expect(await readTabletFeederStatus(db, 42, 2, { roomGames, tableId: 't2' })).toBeNull();
    expect(reads).toBe(0);
    state.tables = { commander_games: { error: { message: 'down' } } };
    expect(await readTabletFeederStatus(db, 42, 6, { roomGames, tableId: 't6' })).toBeNull();
  });

  it('names the table by the room name from a per-room cache, so a polled tablet adds no read per poll', async () => {
    const { cachedRoomGameCatalog, clearRoomGameCatalogCache, roomGameTitle } = await import('../../src/lib/commander/roomGameNames');
    clearRoomGameCatalogCache();
    let reads = 0;
    state.tables = { commander_game_types: () => { reads += 1; return reads === 1 ? { error: { message: 'down' } } : [{ short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5', is_active: true }]; } };
    expect(await cachedRoomGameCatalog(db, 77, 1000)).toEqual([]);
    const rows = await cachedRoomGameCatalog(db, 77, 2000);
    expect(roomGameTitle(rows, 'plo2510', '2/5')).toBe('PLO 2/5/10');
    await cachedRoomGameCatalog(db, 77, 30000);
    expect(reads).toBe(2);
    await cachedRoomGameCatalog(db, 77, 2000 + 61000);
    expect(reads).toBe(3);
    await cachedRoomGameCatalog(db, 78, 2000);
    expect(reads).toBe(4);
    clearRoomGameCatalogCache();
    const api = read('pages/api/dealer/tablet-data.js');
    expect(api).toContain('roomGameTitle(await cachedRoomGameCatalog(getSupabase(), resolvedVenueId), tableData.game_type, tableData.stakes)');
    expect(read('src/components/commander/tablets/TabletFeltIdentity.jsx')).toContain("(gameTitle || [gameName, stakes].filter(Boolean).join(' · '))");
    for (const page of ['pages/commander/tablet/[tableNumber].js', 'pages/commander/dealer/[tableNumber].js', 'pages/commander/player/[tableNumber].js']) {
      expect(read(page)).toContain('table?.game_title');
    }
  });

  it('only staff and the paired table tablet are sent the feeder line, and both tablet pages draw it', () => {
    const api = read('pages/api/dealer/tablet-data.js');
    expect(api).toMatch(/const feederStatus = isTableScopedCaller && resolvedVenueId && !isTournamentTable/);
    expect(api).toContain('...(feederStatus ? { feeder_status: feederStatus } : {}),');
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('<TabletFeederPanel status={feederStatus} />');
    expect(read('pages/commander/tablet/[tableNumber].js')).toContain('<TabletFeederPanel status={data.feeder_status} />');
  });
});

describe('public surfaces carry the room name and one list per game', () => {
  it('the public waiting list groups by the desk key and titles each list', async () => {
    const { groupPublicWaitlist } = await import('../../pages/api/waitlist/venue/[venueId].js');
    const catalog = [{ short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5' }];
    const lists = groupPublicWaitlist([
      { id: 'a', game_type: 'PLO2510', stakes: '2/5', player_name: 'Maria Gomez', status: 'waiting' },
      { id: 'b', game_type: 'plo2510', stakes: '$2 / $5', player_name: 'Sam Poe', status: 'called' },
      { id: 'c', game_type: 'BIG_O', stakes: '1/3', player_name: 'Solo', status: 'waiting' },
      { id: 'd', game_type: 'BIG O', stakes: '$1/$3', player_name: 'Ann Lee', status: 'waiting' },
    ], catalog);
    expect(lists.map(list => [list.title, list.game_type, list.stakes, list.count])).toEqual([['PLO 2/5/10', 'PLO2510', '2/5', 2], ['BIG O 1/3', 'BIG_O', '1/3', 2]]);
    expect(lists[0].players.map(player => [player.position, player.alias])).toEqual([[1, 'Maria G.'], [2, 'Sam P.']]);
    expect(JSON.stringify(lists)).not.toMatch(/"id":"[abcd]"|Gomez/);
    expect(groupPublicWaitlist(null)).toEqual([]);
  });

  it('the embed feed titles games, grouped games and the waiting summary without a second list for one game', async () => {
    const { sanitizePublicEmbedPayload } = await import('../../pages/api/public/embed-feed.js');
    const payload = sanitizePublicEmbedPayload({
      games: [{ id: 'g4', game_type: 'plo2510', stakes: '2/5', status: 'running', current_players: 8, max_players: 9 }],
      waitlist: [{ game_type: 'PLO2510', stakes: '$2/$5', status: 'waiting' }, { game_type: 'BIG_O', stakes: '1/3', status: 'waiting' }, { game_type: 'BIG O', stakes: '$1/$3', status: 'waiting' }],
      gameCatalog: [{ short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5' }],
    });
    expect(payload.games.map(game => [game.title, game.waitlist_count])).toEqual([['PLO 2/5/10', 1]]);
    expect(payload.cash_games.map(game => [game.title, game.waitlist_count]).sort()).toEqual([['BIG O 1/3', 2], ['PLO 2/5/10', 1]]);
    expect(payload.waitlist_summary.map(row => [row.title, row.waiting_count]).sort()).toEqual([['BIG O 1/3', 2], ['PLO 2/5/10', 1]]);
    expect(sanitizePublicEmbedPayload({ games: [{ game_type: 'NLH', stakes: '1/3', status: 'running' }] }).games[0].title).toBe('NLH 1/3');
  });

  it('the status page, the seat call texts and the text replies read the same title', () => {
    expect(read('pages/api/waitlist/[id].js')).toContain('game_title: roomGameTitle(await readRoomGameCatalog(getSupabase(), data.venue_id), data.game_type, data.stakes),');
    expect(read('pages/commander/waitlist/status/[id].js')).toContain('formatGameHeader(entry?.game_type, entry?.stakes, entry?.game_title)');
    for (const file of ['pages/api/waitlist/call.js', 'pages/api/waitlist/[id]/call.js', 'pages/api/waitlist/sms-reply.js']) {
      const source = read(file);
      expect(source).toMatch(/roomGameTitle\(await readRoomGameCatalog\(/);
      expect(source).not.toMatch(/\$\{entry\.stakes[^}]*\} \$\{\(?(String\()?entry\.game_type/);
    }
    for (const file of ['pages/commander/displays/waitlist.js', 'pages/commander/displays/combined.js', 'pages/api/waitlist/venue/[venueId].js', 'pages/api/public/embed-feed.js', 'src/lib/commander/roomGameNames.js']) {
      expect(read(file)).toMatch(/roomGameNames|gameChoiceTitles/);
    }
    // One naming rule: only waitlistGameChoices.js defines it, roomGameNames.js only calls it.
    expect(read('src/lib/commander/roomGameNames.js')).toContain("gameChoiceTitles([...labels.values()]");
  });

  it('the combined display lists a game once under the room name', async () => {
    const { waitlistByRoomTitle } = await import('../../src/lib/commander/roomGameNames');
    expect(read('pages/commander/displays/combined.js')).toContain('return waitlistByRoomTitle(entries, catalog);');
    const grouped = waitlistByRoomTitle([
      { id: 1, game_type: 'PLO2510', stakes: '2/5', status: 'waiting' }, { id: 2, game_type: 'plo2510', stakes: '$2/$5', status: 'called' }, { id: 3, stakes: '1/3', status: 'waiting' },
    ], [{ short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5' }]);
    expect(Object.keys(grouped)).toEqual(['PLO 2/5/10', 'NLH 1/3']);
    expect(grouped['PLO 2/5/10'].map(row => row.id)).toEqual([2, 1]);
  });
});
