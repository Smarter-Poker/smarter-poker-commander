import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import handler from '../../pages/api/waitlist/move-seat';
import { promiseLike } from './helpers/memoryDb';
import { gameTables, liveGames, moveSeatIntent, moveTargets, openSeatsByTable, sinceLabel } from '../../src/lib/commander/waitlistTableView';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), insert: vi.fn(), guard: vi.fn(), signer: vi.fn() }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ rpc: mocks.rpc, from: () => ({ insert: mocks.insert }) }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { write: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/auth', () => ({ guardWriteStaff: mocks.guard }));
vi.mock('../../src/lib/commander/deskGameSigner', () => ({ requireDeskGameSigner: mocks.signer }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'fixture' }));
vi.mock('../../src/lib/commander/writeGuard', () => ({ noteWrite: () => {} }));

const key = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const g4 = '44444444-4444-4444-8444-444444444444';
const g6 = '66666666-6666-4666-8666-666666666666';
const s1 = '11111111-1111-4111-8111-111111111111';
const seat = { id: s1, seat_number: 2, player_name: 'Marcus Bell', player_id: null, seated_at: '2026-12-22T18:00:00Z', status: 'occupied', movable: true };
const status = {
  must_move_groups: [{ chain: [
    { id: g4, table_number: 4, game_type: 'plo2510', stakes: '2/5', open_seats: [8, 3], all_seats: [], dealer: { name: 'ana ruiz', since: '2026-12-22T18:30:00Z' } },
    { id: g6, table_number: 6, game_type: 'plo2510', stakes: '$2/$5', is_must_move: true, parent_game_id: g4, open_seats: [],
      all_seats: [seat, { id: 's2', seat_number: 5, player_name: 'Nora Quinn', status: 'away', movable: false }] },
  ], unlinked: [{ id: 'g7', table_number: 7, game_type: 'plo2510', stakes: '2/5', open_seats: [1] }] }],
  single_games: [{ id: 'g1', table_number: 1, game_type: 'nlh12', stakes: '1/2', open_seats: [] }, { id: 'gx', table_number: null, game_type: 'plo2510', stakes: '2/5' }],
};

describe('the table view of a running game', () => {
  const tables = gameTables('PLO2510 2/5', liveGames(status));
  it('lists every table of the game, main first, with its role, dealer and everyone seated', () => {
    expect(tables.map(table => [table.table_number, table.role, table.feeds])).toEqual([[4, 'Main', null], [6, 'Feeder', 4], [7, null, null]]);
    expect(tables[0].open_seats).toEqual([3, 8]);
    expect(tables[0].dealer.name).toBe('ana ruiz');
    expect(tables[1].seats.map(row => [row.player_name, row.movable])).toEqual([['Marcus Bell', true], ['Nora Quinn', false]]);
    expect(gameTables('NLH12 1/2', liveGames(status)).map(table => table.table_number)).toEqual([1]);
    expect(gameTables('PL 2/5/10', liveGames(status))).toEqual([]);
  });
  it('offers only other tables of the game that have an open seat', () => {
    expect(moveTargets(tables, g6).map(table => table.table_number)).toEqual([4, 7]);
    expect(moveTargets(tables, g4).map(table => table.table_number)).toEqual([7]);
  });
  it('shows open seats per table on the card and time in plain minutes and hours', () => {
    expect([...openSeatsByTable(liveGames(status))]).toEqual([['4', 2], ['6', 0], ['7', 1], ['1', 0]]);
    const now = Date.parse('2026-12-22T19:05:00Z');
    expect(sinceLabel('2026-12-22T18:30:00Z', now)).toBe('35m');
    expect(sinceLabel('2026-12-22T18:00:00Z', now)).toBe('1h 05m');
    expect(sinceLabel(null, now)).toBe('');
  });
  it('sends the reviewed snapshot with the move', () => {
    expect(moveSeatIntent(tables[1], seat, tables[0], 3)).toEqual({ source_game_id: g6, target_game_id: g4, seat_id: s1,
      source_seat_number: 2, target_seat_number: 3, expected: { player_name: 'Marcus Bell', player_id: null, seated_at: '2026-12-22T18:00:00Z' } });
  });
});

describe('moving a seated player from the desk', () => {
  const body = { ...moveSeatIntent({ id: g6 }, seat, { id: g4 }, 3), request_id: key, staff_pin: '1234' };
  async function call(changes = {}, method = 'POST') {
    const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    await handler({ method, body: { ...body, ...changes } }, res);
    return res;
  }
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.guard.mockResolvedValue({ id: 'terminal', venue_id: 1996, role: 'owner' });
    mocks.signer.mockResolvedValue({ id: 'floor-lead', role: 'floor', display_name: 'Evening Lead' });
    mocks.rpc.mockImplementation(() => promiseLike({ data: { from_table: 6, from_seat: 2, to_table: 4, to_seat: 3 } }));
    mocks.insert.mockImplementation(() => promiseLike({ data: null }));
  });
  it('runs the one atomic transfer, signed, against the snapshot staff saw, and records it', async () => {
    const res = await call();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mocks.rpc).toHaveBeenCalledWith('commander_floor_table_change_seat', { p_venue: 1996, p_key: key, p_change: {
      source_game_id: g6, target_game_id: g4, seat_id: s1, source_seat_number: 2, target_seat_number: 3, actor: 'floor-lead',
      expected: { player_name: 'Marcus Bell', seated_at: '2026-12-22T18:00:00Z' } } });
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({ venue_id: 1996, staff_id: 'floor-lead', action: 'waitlist_manual_seat_move',
      target_name: 'Marcus Bell', metadata: { from_table: 6, from_seat: 2, to_table: 4, to_seat: 3 } });
  });
  it('refuses a move with no snapshot, the same table, a bad seat or another room before any PIN is checked', async () => {
    for (const bad of [{ expected: null }, { target_game_id: g6 }, { target_seat_number: 11 }, { target_seat_number: '3' }, { seat_id: 'x' }, { request_id: '' }]) {
      expect((await call(bad)).status).toHaveBeenCalledWith(400);
    }
    expect((await call({ venue_id: 7 })).status).toHaveBeenCalledWith(403);
    expect((await call({}, 'GET')).status).toHaveBeenCalledWith(405);
    expect(mocks.signer).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('needs a supervisor PIN and writes nothing to the record when the room refuses the move', async () => {
    mocks.signer.mockResolvedValue({ id: 'brush', role: 'brush' });
    expect((await call()).status).toHaveBeenCalledWith(403);
    mocks.signer.mockResolvedValue({ id: 'floor-lead', role: 'floor' });
    mocks.rpc.mockImplementation(() => promiseLike({ error: { code: 'P0409', message: 'The destination seat is no longer open.' } }));
    const res = await call();
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0].error.message).toBe('The Destination Seat Is No Longer Open.');
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});

describe('the desk opens the table for a running game', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  it('a game with a table opens its table view, a list with none opens the edit form', () => {
    const desk = read('pages/commander/waitlist/desk.js');
    expect(desk).toMatch(/const\s+RunningGameSheet\s*=\s*dynamic\(/);
    expect(desk).toContain('if (gameTables(gameLabel, allLiveGames).length > 0) return setTableView(gameLabel);');
    expect(desk).toContain("'/api/commander/waitlist/move-seat'");
  });
  it('the status feed carries everyone at the table and the dealer in the box', () => {
    const api = read('src/lib/commander/mustMoveStatusRead.js');
    expect(api).toContain('all_seats:');
    expect(api).toContain("from('commander_dealer_rotations')");
    expect(api).toContain('movable: movableSeats.includes(seat)');
  });
  it('carries no dash characters or emoji', () => {
    for (const file of ['src/components/commander/waitlist/RunningGameSheet.jsx', 'src/lib/commander/waitlistTableView.js', 'pages/api/waitlist/move-seat.js']) {
      expect(read(file)).not.toMatch(/[\u2012-\u2015]|\p{Extended_Pictographic}/u);
    }
  });
});
