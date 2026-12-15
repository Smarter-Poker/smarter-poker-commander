import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
const { default: action } = await import('../../pages/api/dealer/session-action');
const { default: unseat } = await import('../../pages/api/dealer/player-unseat');
const STAFF = staffRow('cash-precondition-dealer', 42, 'dealer');
const SESSION = '77777777-7777-4777-8777-777777777777';
const TOKEN = '88888888-8888-4888-8888-888888888888';
const OTHER = '99999999-9999-4999-8999-999999999999';
let db, headers;
beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 202 })));
  db = harness.reset({
    commander_staff: [STAFF],
    commander_tables: [{ id: 'table-1', venue_id: 42, table_number: 1, mode: 'cash', max_seats: 9 }],
    commander_table_sessions: [{ id: SESSION, venue_id: 42, table_number: 1, seat_number: 2, player_name: 'Original', status: 'active', missed_blinds: 0 }],
    commander_table_seats: [{ venue_id: 42, table_number: 1, seat_number: 2, status: 'occupied', player_name: 'Original', occupancy_id: TOKEN, away_status: null, missed_blinds: 0 }],
  });
  headers = await staffHeader(STAFF);
});
afterEach(() => vi.unstubAllGlobals());
const send = (body) => call(action, { method: 'POST', headers, body: { table_number: 1, seat_number: 2, ...body } });
const remove = (body) => call(unseat, { method: 'POST', headers, body: { table_number: 1, seat_number: 2, ...body } });
const playerWrites = () => db.writes.filter(write => ['commander_table_seats', 'commander_table_sessions', 'commander_seats'].includes(write.table));

describe('cash actions retain the player chosen in the menu', () => {
  it.each(['pause', 'resume', 'meal_break', 'missed_blinds', 'add_time', 'move'])('rejects a replaced timed player for %s before any write', async (name) => {
    const response = await send({ action: name, expected_session_id: OTHER, minutes: 30, target_seat: 3 });
    expect(response.statusCode).toBe(409);
    expect(response.body.code).toBe('STALE_PLAYER');
    expect(playerWrites()).toEqual([]);
    expect(db.rpcCalls).toEqual([]);
  });
  it('rejects an untimed menu after a timed session appears', async () => {
    const response = await send({ action: 'move', expected_occupancy_id: TOKEN, target_seat: 3 });
    expect(response.statusCode).toBe(409);
    expect(playerWrites()).toEqual([]);
    expect(db.rpcCalls).toEqual([]);
  });
  it('does not fall back to a new untimed occupant after the expected session ends', async () => {
    db.tables.commander_table_sessions = [];
    const response = await send({ action: 'meal_break', expected_session_id: SESSION });
    expect(response.statusCode).toBe(409);
    expect(playerWrites()).toEqual([]);
  });
  it('accepts the matching timed player for pause', async () => {
    const response = await send({ action: 'pause', expected_session_id: SESSION });
    expect(response.statusCode).toBe(200);
    expect(db.tables.commander_table_sessions[0].status).toBe('paused');
  });
  it('refuses a stale physical occupancy for an untimed away action', async () => {
    db.tables.commander_table_sessions = [];
    const response = await send({ action: 'meal_break', expected_occupancy_id: OTHER });
    expect(response.statusCode).toBe(409);
    expect(playerWrites()).toEqual([]);
  });
  it('conditions the away write on the original occupancy even if replacement happens after the read', async () => {
    db.tables.commander_table_sessions = [];
    const baseFrom = db.client.from;
    db.client.from = name => {
      const q = baseFrom(name), update = q.update;
      if (name === 'commander_table_seats') q.update = patch => {
        Object.assign(db.tables.commander_table_seats[0], { occupancy_id: OTHER, player_name: 'Replacement' });
        return update(patch);
      };
      return q;
    };
    const response = await send({ action: 'meal_break', expected_occupancy_id: TOKEN });
    expect(response.statusCode).toBe(409);
    expect(db.tables.commander_table_seats[0]).toMatchObject({ player_name: 'Replacement', away_status: null });
  });
  it('does not move or clear mirrors when a timed session ends between the read and update', async () => {
    const baseFrom = db.client.from;
    db.client.from = name => {
      const q = baseFrom(name), update = q.update;
      if (name === 'commander_table_sessions') q.update = patch => {
        db.tables.commander_table_sessions[0].status = 'ended';
        return update(patch);
      };
      return q;
    };
    const response = await send({ action: 'move', expected_session_id: SESSION, target_seat: 3 });
    expect(response.statusCode).toBe(409);
    expect(response.body.code).toBe('STALE_PLAYER');
    expect(db.tables.commander_table_sessions[0].seat_number).toBe(2);
    expect(db.tables.commander_table_seats[0]).toMatchObject({ status: 'occupied', player_name: 'Original' });
  });
});

describe('cash removal retains the player chosen in the menu', () => {
  it.each([{ expected_session_id: OTHER }, { expected_occupancy_id: TOKEN }])('refuses an unexpected timed occupant: %j', async (expected) => {
    const response = await remove(expected);
    expect(response.statusCode).toBe(409);
    expect(response.body.code).toBe('STALE_PLAYER');
    expect(playerWrites()).toEqual([]);
    expect(db.rpcCalls).toEqual([]);
  });
  it('refuses a replaced untimed occupant before clearing a seat', async () => {
    db.tables.commander_table_sessions = [];
    const response = await remove({ expected_occupancy_id: OTHER });
    expect(response.statusCode).toBe(409);
    expect(playerWrites()).toEqual([]);
  });
  it('conditions an untimed clear on the original occupancy through the final write', async () => {
    db.tables.commander_table_sessions = [];
    const baseFrom = db.client.from;
    db.client.from = name => {
      const q = baseFrom(name), update = q.update;
      if (name === 'commander_table_seats') q.update = patch => {
        Object.assign(db.tables.commander_table_seats[0], { occupancy_id: OTHER, player_name: 'Replacement' });
        return update(patch);
      };
      return q;
    };
    const response = await remove({ expected_occupancy_id: TOKEN });
    expect(response.statusCode).toBe(409);
    expect(db.tables.commander_table_seats[0]).toMatchObject({ status: 'occupied', player_name: 'Replacement' });
  });
});
