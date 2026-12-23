/**
 * A player's visit (commander_player_sessions) opens when they sit and ends
 * when they leave (2026-12-23). Joining a waitlist opened one and nothing
 * closed any, so every player counted as playing for good. Real handlers over
 * the in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { enforceChecks } from './helpers/enforceChecks';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/tabletBroadcast', () => ({ broadcastTableSync: vi.fn() }));

const load = async (p) => (await import(p)).default;
const join = await load('../../pages/api/waitlist/index.js');
const unseat = await load('../../pages/api/dealer/player-unseat.js');
const endSession = await load('../../pages/api/dealer/sessions/[id]/end.js');
const sessionAction = await load('../../pages/api/dealer/session-action.js');
const decline = await load('../../pages/api/games/[id]/must-move-decline.js');
const breakTable = await load('../../pages/api/games/[id]/break.js');
const seatHold = await load('../../pages/api/floor/seat-hold-action.js');
const closeDay = await load('../../pages/api/close-day.js');
const { closeDepartedPlayerSessions } = await import('../../src/lib/commander/playerSessionClose');
const { restoreRoomSnapshot } = await import('../../src/lib/commander/roomSnapshot');

const MANAGER = staffRow('5a0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b01', 12, 'manager');
const GAME = '6a0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b01';
const GAME_2 = '6a0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b02';
const ADA = '7a0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b01';
const BOB = '7a0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b02';
const TIMED = '8a0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b01';
const TWO_HOURS_AGO = () => new Date(Date.now() - 2 * 3600000).toISOString();
let headers;

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  harness.reset({
    commander_staff: [MANAGER],
    poker_venues: [{ id: 12, name: 'Room Twelve', timezone: 'America/New_York', commander_enabled: true, is_active: true }],
    commander_venue_settings: [{ venue_id: 12, room_open: true, desk_customization: {} }],
    commander_tables: [
      { id: 'tb-1', venue_id: 12, table_number: 1, max_seats: 9, status: 'in_use', mode: 'cash', current_game_id: GAME },
      { id: 'tb-2', venue_id: 12, table_number: 2, max_seats: 9, status: 'in_use', mode: 'cash', current_game_id: GAME_2 },
    ],
    commander_games: [
      { id: GAME, venue_id: 12, table_id: 'tb-1', status: 'running', game_type: 'nlh', stakes: '1/3', current_players: 1 },
      { id: GAME_2, venue_id: 12, table_id: 'tb-2', status: 'running', game_type: 'nlh', stakes: '1/3', current_players: 0 },
    ],
    commander_seats: [
      { id: 'cs-1', game_id: GAME, seat_number: 3, status: 'occupied', player_id: ADA, player_name: 'Ada', seated_at: TWO_HOURS_AGO() },
      { id: 'cs-2', game_id: GAME_2, seat_number: 5, status: 'empty', player_id: null },
    ],
    commander_table_seats: [
      { venue_id: 12, table_number: 1, seat_number: 3, status: 'occupied', player_name: 'Ada', member_id: 'm-ada', occupancy_id: 'occ-1' },
    ],
    commander_table_sessions: [],
    commander_members: [{ id: 'm-ada', venue_id: 12, user_id: ADA, first_name: 'Ada', last_name: 'L' }],
    commander_player_sessions: [
      { id: 'ps-ada', venue_id: 12, player_id: ADA, status: 'active', check_in_at: TWO_HOURS_AGO(), check_out_at: null },
      { id: 'ps-bob', venue_id: 12, player_id: BOB, status: 'active', check_in_at: TWO_HOURS_AGO(), check_out_at: null },
      { id: 'ps-ada-elsewhere', venue_id: 99, player_id: ADA, status: 'active', check_in_at: TWO_HOURS_AGO(), check_out_at: null },
    ],
    commander_waitlist: [],
  });
  enforceChecks(harness.db);
  harness.db.rpcHandlers.commander_end_table_session = ({ p_session_id }) => {
    const s = harness.db.tables.commander_table_sessions.find((r) => r.id === p_session_id && r.status !== 'ended');
    return { data: s ? Object.assign(s, { status: 'ended' }) : null, error: null };
  };
  headers = await staffHeader(MANAGER);
});

const visit = (id) => harness.db.tables.commander_player_sessions.find((s) => s.id === id);
const post = (handler, body, query = {}) => call(handler, { method: 'POST', headers, body: { venue_id: 12, ...body }, query });
const timed = (extra = {}) => harness.db.tables.commander_table_sessions.push({
  id: TIMED, venue_id: 12, table_number: 1, seat_number: 3, member_id: 'm-ada', player_name: 'Ada', status: 'active',
  started_at: TWO_HOURS_AGO(), time_allocated_minutes: 0, time_added_minutes: 0, ...extra,
});
function expectAdaLeft() {
  expect(visit('ps-ada')).toMatchObject({ status: 'completed', total_time_minutes: 120 });
  expect(visit('ps-ada').check_out_at).toBeTruthy();
  expect(visit('ps-bob').check_out_at).toBeNull();
  expect(visit('ps-ada-elsewhere').check_out_at).toBeNull();
}

describe('joining a waitlist', () => {
  it('opens no visit', async () => {
    harness.db.tables.commander_player_sessions = [];
    const res = await post(join, { player_id: BOB, player_name: 'Bob B', game_type: 'nlh', stakes: '1/3', signup_method: 'staff' });
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_player_sessions).toEqual([]);
  });
});

it('a called player who arrives at the table starts a visit', async () => {
  const W = 'ba0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b01';
  harness.db.tables.commander_player_sessions = [];
  harness.db.tables.commander_waitlist = [{ id: W, venue_id: 12, game_id: GAME_2, player_id: BOB, player_name: 'Bob', status: 'called', game_type: 'nlh', stakes: '1/3', notes: '[SEAT_HOLD:T2:S5]', last_called_at: new Date().toISOString() }];
  harness.db.tables.commander_games[1].status = 'breaking'; // seated without the atomic function
  const res = await post(seatHold, { action: 'hold_arrived', table_number: 2, seat_number: 5, waitlist_id: W });
  expect(res.body).toMatchObject({ success: true, arrived: true });
  expect(harness.db.tables.commander_player_sessions).toMatchObject([{ player_id: BOB, status: 'active' }]);
});

describe('leaving a seat ends the visit', () => {
  it('a player unseated from the tablet, with no time clock', async () => {
    expect((await post(unseat, { table_number: 1, seat_number: 3 })).statusCode).toBe(200);
    expectAdaLeft();
  });

  it('a player unseated with a running time clock', async () => {
    timed();
    expect((await post(unseat, { session_id: TIMED })).statusCode).toBe(200);
    expectAdaLeft();
  });

  it('a dealer ending the session', async () => {
    timed();
    expect((await post(endSession, {}, { id: TIMED })).statusCode).toBe(200);
    expectAdaLeft();
  });

  it('a player known only by membership (no game seat row)', async () => {
    harness.db.tables.commander_seats = [];
    expect((await post(unseat, { table_number: 1, seat_number: 3 })).statusCode).toBe(200);
    expectAdaLeft();
  });

  it('a must-move player who cashes out', async () => {
    const res = await post(decline, { seat_number: 3, policy: 'cash_out' }, { id: GAME });
    expect(res.statusCode).toBe(200);
    expectAdaLeft();
  });

  it('a player away too long who is picked up by the floor', async () => {
    harness.db.tables.commander_seats[0].status = 'away';
    const res = await post(seatHold, { action: 'pickup', table_number: 1, seat_number: 3 });
    expect(res.body).toMatchObject({ success: true });
    expectAdaLeft();
  });
});

describe('changing seats keeps it', () => {
  it('a timed player moved to another table', async () => {
    timed();
    const res = await post(sessionAction, { action: 'move', session_id: TIMED, table_number: 1, seat_number: 3, target_table: 2, target_seat: 5 });
    expect(res.statusCode).toBe(200);
    expect(visit('ps-ada').check_out_at).toBeNull();
  });

  it('a table break: the player who got a seat stays, the one sent to the list has left', async () => {
    harness.db.tables.commander_seats.push({ id: 'cs-3', game_id: GAME, seat_number: 4, status: 'occupied', player_id: BOB, player_name: 'Bob' });
    harness.db.rpcHandlers.commander_floor_break = () => {
      const seats = harness.db.tables.commander_seats;
      seats.filter((s) => s.game_id === GAME).forEach((s) => Object.assign(s, { status: 'empty', player_id: null }));
      Object.assign(seats.find((s) => s.id === 'cs-2'), { status: 'occupied', player_id: BOB });
      harness.db.tables.commander_table_seats[0] = { venue_id: 12, table_number: 1, seat_number: 3, status: 'empty', member_id: null };
      return { data: { closed: true }, error: null };
    };
    const res = await post(breakTable, { request_id: '9a0f3f0e-6c1a-4a53-9a51-0f6f8a1c2b01', expected: 'a'.repeat(32) }, { id: GAME });
    expect(res.statusCode).toBe(200);
    expectAdaLeft();
  });
});

describe('closing the day', () => {
  it('ends every open visit of the room, and no other room', async () => {
    const res = await post(closeDay, { action: 'force_close' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.player_visits_closed).toBe(2);
    expect(visit('ps-ada').status).toBe('completed');
    expect(visit('ps-bob').status).toBe('completed');
    expect(visit('ps-ada-elsewhere').check_out_at).toBeNull();
  });

  it('starts a new visit for a player the undo puts back in a seat', async () => {
    harness.db.tables.commander_seats[0] = { id: 'cs-1', game_id: GAME, seat_number: 3, status: 'empty', player_id: null };
    harness.db.tables.commander_games[0].status = 'closed';
    Object.assign(visit('ps-ada'), { status: 'completed', check_out_at: new Date().toISOString() });
    await restoreRoomSnapshot(harness.client(), 12, { id: 'log-1', details: {
      tables: [], table_seats: [], waitlist: [], games: [{ id: GAME, table_id: null, status: 'running' }],
      seats: [{ id: 'cs-1', game_id: GAME, seat_number: 3, status: 'occupied', player_id: ADA, player_name: 'Ada' }],
    } });
    const open = harness.db.tables.commander_player_sessions.filter((s) => s.venue_id === 12 && s.player_id === ADA && !s.check_out_at);
    expect(open).toHaveLength(1);
  });
});

it('a database failure is recorded and never fails the seat release', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  harness.db.failTables.commander_player_sessions = true;
  const result = await closeDepartedPlayerSessions(harness.client(), { venueId: 12, playerIds: [BOB] });
  expect(result).toMatchObject({ closed: 0 });
  expect(result.error).toBeTruthy();
  expect((await post(unseat, { table_number: 1, seat_number: 3 })).statusCode).toBe(200);
});
