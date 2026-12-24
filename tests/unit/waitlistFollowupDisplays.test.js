import { describe, expect, it } from 'vitest';
import { gameChoiceTitles } from '../../src/lib/commander/waitlistGameChoices';
import { boardGameColumns, publicGameCatalog, roomGameKey, roomGameTitle, roomGameTitles, withRoomGameTitles } from '../../src/lib/commander/roomGameNames';
import { feederBoards, feederMoveLine, feederRouteLabel, tabletFeederStatus } from '../../src/lib/commander/feederDisplay';
import { nextFeederMoves } from '../../src/lib/commander/waitlistMerge';

const catalog = [
  { short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5', is_active: true, min_buyin: 500, notes: 'Staff Only' },
  { short_code: 'NLH13', name: "Hold'em", stakes: '1/3', is_active: true },
  { short_code: 'OLD', name: 'Retired Game', stakes: '1/2', is_active: false },
];

describe('the room name of a game, off the desk', () => {
  it('is the desk rule and nothing else', () => {
    const desk = gameChoiceTitles(['PLO2510 2/5', 'NLH13 1/3', 'BIG_O::4/8'], catalog);
    expect(roomGameTitle(catalog, 'plo2510', '$2/$5')).toBe('PLO 2/5/10');
    expect(roomGameTitle(catalog, 'PLO2510', '2/5')).toBe(desk.get('PLO2510 2/5'));
    expect(roomGameTitle(catalog, 'NLH13', '1/3')).toBe(desk.get('NLH13 1/3'));
    expect(roomGameTitle(catalog, 'BIG_O', '4/8')).toBe(desk.get('BIG_O::4/8'));
    expect(roomGameTitle([], 'nlh', '1/3')).toBe('NLH 1/3');
    expect(roomGameTitle(null, 'OLD', '1/2')).toBe('OLD 1/2');
    expect(roomGameTitle(catalog, 'OLD', '1/2')).toBe('OLD 1/2');
  });

  it('publishes only the three naming fields of active games', () => {
    expect(publicGameCatalog(catalog)).toEqual([
      { short_code: 'PLO2510', name: 'PLO 2/5/10', stakes: '2/5' },
      { short_code: 'NLH13', name: "Hold'em", stakes: '1/3' },
    ]);
    expect(publicGameCatalog(null)).toEqual([]);
  });

  it('names a set together so two games sharing a name stay apart, as on the desk', () => {
    const twins = [{ short_code: 'PLO5X', name: 'Five Card Omaha', stakes: '1/3' }, { short_code: 'PLO5Y', name: 'Five Card Omaha', stakes: '1/3' }];
    const rows = [{ game_type: 'PLO5X', stakes: '1/3' }, { game_type: 'plo5x', stakes: '$1/$3' }, { game_type: 'PLO5Y', stakes: '1/3' }];
    expect(withRoomGameTitles(rows, twins).map(row => row.game_title))
      .toEqual(['Five Card Omaha 1/3 (PLO5X)', 'Five Card Omaha 1/3 (PLO5X)', 'Five Card Omaha 1/3 (PLO5Y)']);
    expect(roomGameTitles(rows, twins).size).toBe(2);
  });
});

describe('the waiting-list board columns', () => {
  const tables = [
    { id: 't4', table_number: 4, game_type: 'PLO2510', stakes: '2/5', status: 'in_use' },
    { id: 't6', table_number: 6, game_type: 'plo2510', stakes: '$2/$5', status: 'in_use' },
    { id: 't9', table_number: 9, game_type: 'NLH', stakes: '1/3', status: 'maintenance' },
    { id: 't2', table_number: 2, status: 'in_use', commander_games: [{ game_type: 'BIG_O', stakes: '1/3', status: 'running' }] },
  ];
  const waitlist = [
    { id: 'b', game_type: 'PLO2510', stakes: '2/5', status: 'waiting', position: 2, created_at: '2026-12-22T01:00:00Z' },
    { id: 'a', game_type: 'plo2510', stakes: '$2 / $5', status: 'waiting', position: 1, created_at: '2026-12-22T02:00:00Z' },
    { id: 'c', game_type: 'PLO2510', stakes: '2/5', status: 'called', position: 3, created_at: '2026-12-22T03:00:00Z' },
    { id: 'd', game_type: 'BIG O', stakes: '$1/$3', status: 'waiting', position: 1, created_at: '2026-12-22T01:00:00Z' },
    { id: 'gone', game_type: 'PLO2510', stakes: '2/5', status: 'seated' },
  ];

  it('shows the surviving game once, under the room name, with every table and player', () => {
    const columns = boardGameColumns({ gameTypes: ['PLO2510 2/5', 'BIG O 1/3'], tables, waitlist, catalog });
    expect(columns.map(column => column.title)).toEqual(['PLO 2/5/10', 'BIG O 1/3']);
    expect(columns[0].tableNumbers).toEqual([4, 6]);
    expect(columns[0].entries.map(entry => entry.id)).toEqual(['c', 'a', 'b']);
    expect(columns[1].tableNumbers).toEqual([2]);
    expect(columns[1].entries.map(entry => entry.id)).toEqual(['d']);
    expect(new Set(columns.map(column => column.key)).size).toBe(columns.length);
    expect(new Set(columns.map(column => column.label)).size).toBe(columns.length);
  });

  it('keeps a multi-word configured game whole instead of inventing a second column', () => {
    const columns = boardGameColumns({ gameTypes: ['MIXED GAME $4/$8'], waitlist: [{ id: 'm', game_type: 'MIXED_GAME', stakes: '4/8', status: 'waiting' }] });
    expect(columns).toHaveLength(1);
    expect(columns[0].title).toBe('MIXED GAME $4/$8');
    expect(columns[0].entries).toHaveLength(1);
  });

  it('after a merge there is no column left for the name that was merged away', () => {
    // The merge RPC moves every waiting row to the running game's type and stakes and drops the old board label.
    const merged = boardGameColumns({
      gameTypes: ['PLO2510 2/5'], tables: tables.slice(0, 1), catalog,
      waitlist: [{ id: 'x', game_type: 'PLO2510', stakes: '2/5', status: 'waiting' }, { id: 'y', game_type: 'PLO2510', stakes: '2/5', status: 'waiting' }],
    });
    expect(merged.map(column => column.title)).toEqual(['PLO 2/5/10']);
    expect(merged[0].entries).toHaveLength(2);
  });

  it('gives interest lists and unknown games a plain name', () => {
    const columns = boardGameColumns({ waitlist: [{ id: 'i', stakes: '1/2', status: 'waiting' }, { id: 'o', status: 'waiting' }] });
    expect(columns.map(column => column.title)).toEqual(['NLH 1/2', 'OPEN']);
    expect(roomGameKey({ stakes: '1/2' })).toBe(roomGameKey({ game_type: 'nlh', stakes: '$1/$2' }));
  });
});

const seat = (id, number, at, name) => ({ id, seat_number: number, seated_at: at, player_name: name });
const main = { id: 'g4', table_number: 4, is_must_move: false, open_seats: [5, 2], seats: [] };
const t6 = { id: 'g6', table_number: 6, is_must_move: true, move_target_game_id: 'g4', open_seats: [],
  seats: [seat('s1', 3, '2026-12-22T01:10:00Z', 'Maria Gomez'), seat('s4', 8, '2026-12-22T01:40:00Z', 'Dan Li')] };
const t7 = { id: 'g7', table_number: 7, is_must_move: true, move_target_game_id: 'g4', open_seats: [1],
  seats: [seat('s2', 1, '2026-12-22T01:05:00Z', 'Sam Poe'), seat('s3', 2, '2026-12-22T01:20:00Z', 'Ann Lee')] };
const t9 = { id: 'g9', table_number: 9, is_must_move: true, move_target_game_id: 'g7', open_seats: [],
  seats: [seat('s9', 4, '2026-12-22T01:00:00Z', 'Zed Oh')] };
const group = { game_type: 'PLO2510', stakes: '2/5', main, chain: [main, t6, t7, t9] };
const initials = name => String(name).split(' ').map((part, index) => (index ? part[0] + '.' : part)).join(' ');

describe('moves that are ready', () => {
  it('names one player per open seat, longest seated first across feeders, lowest seat first', () => {
    const moves = nextFeederMoves(group.chain);
    expect(moves.map(move => [move.seat.player_name, move.table_number, move.target.table_number, move.to_seat])).toEqual([
      ['Sam Poe', 7, 4, 2], ['Maria Gomez', 6, 4, 5], ['Zed Oh', 9, 7, 1],
    ]);
  });

  it('names nobody when the table they move to is full, and never more players than seats', () => {
    expect(nextFeederMoves([{ ...main, open_seats: [] }, t6, { ...t7, open_seats: [] }])).toEqual([]);
    expect(nextFeederMoves([{ ...main, open_seats: [9] }, t6, t7]).map(move => move.seat.id)).toEqual(['s2']);
    expect(nextFeederMoves(null)).toEqual([]);
  });
});

describe('feeder list on the room TV', () => {
  it('labels the route and lists every movable player by time seated with table and seat', () => {
    expect(feederRouteLabel([7, 6, 6], 4)).toBe('T6 · T7 To T4');
    expect(feederRouteLabel([], 4)).toBe('');
    const boards = feederBoards([group], { nameOf: initials });
    expect(boards).toHaveLength(2);
    expect(boards[0]).toMatchObject({ target_table: 4, is_main: true, feeder_tables: [6, 7], route: 'T6 · T7 To T4' });
    expect(boards[0].game_key).toBe(roomGameKey({ game_type: 'plo2510', stakes: '$2/$5' }));
    expect(boards[0].rows).toEqual([
      { position: 1, player_name: 'Sam P.', table_number: 7, seat_number: 1 },
      { position: 2, player_name: 'Maria G.', table_number: 6, seat_number: 3 },
      { position: 3, player_name: 'Ann L.', table_number: 7, seat_number: 2 },
      { position: 4, player_name: 'Dan L.', table_number: 6, seat_number: 8 },
    ]);
    expect(boards[1]).toMatchObject({ target_table: 7, is_main: false, route: 'T9 To T7' });
    expect(JSON.stringify(boards)).not.toMatch(/"id"|s1|g6|seated_at/);
  });

  it('prints nothing for a game without feeders', () => {
    expect(feederBoards([{ game_type: 'NLH', stakes: '1/3', main, chain: [main, { id: 'g5', table_number: 5, is_must_move: false, seats: [] }] }])).toEqual([]);
    expect(feederBoards(undefined)).toEqual([]);
  });
});

describe('feeder list on the table tablet', () => {
  it('a feeder table reads its target, the shared line with its own players marked, and who is next', () => {
    const { feeder, main: none } = tabletFeederStatus([group], 6);
    expect(none).toBeNull();
    expect(feeder).toMatchObject({ target_table: 4, route: 'T6 · T7 To T4', here_count: 2, target_open_seats: [2, 5] });
    expect(feeder.line.map(row => [row.position, row.player_name, row.table_number, row.seat_number, row.here])).toEqual([
      [1, 'Sam Poe', 7, 1, false], [2, 'Maria Gomez', 6, 3, true], [3, 'Ann Lee', 7, 2, false], [4, 'Dan Li', 6, 8, true],
    ]);
    expect(feeder.next.player_name).toBe('Sam Poe');
    expect(feeder.next_here.player_name).toBe('Maria Gomez');
    expect(feeder.alerts).toEqual([{ player_name: 'Maria Gomez', from_table: 6, from_seat: 3, to_table: 4, to_seat: 5 }]);
    expect(feederMoveLine(feeder.alerts[0])).toBe('Maria Gomez From Seat 3 To Table 4 Seat 5');
  });

  it('a feeder is not told to move its player while an earlier player at another feeder is due the only seat', () => {
    const one = { ...group, main: { ...main, open_seats: [5] }, chain: [{ ...main, open_seats: [5] }, t6, t7, t9] };
    expect(tabletFeederStatus([one], 6).feeder.alerts).toEqual([]);
    expect(tabletFeederStatus([one], 7).feeder.alerts.map(move => move.player_name)).toEqual(['Sam Poe']);
  });

  it('the main table reads Main Game, the size of the line, who is next and its open seats', () => {
    const { feeder, main: status } = tabletFeederStatus([group], '4');
    expect(feeder).toBeNull();
    expect(status).toMatchObject({ is_main: true, feeder_tables: [6, 7], route: 'T6 · T7 To T4', line_count: 4, open_seats: [2, 5] });
    expect(status.next.player_name).toBe('Sam Poe');
    expect(status.incoming.map(move => [move.player_name, move.from_table, move.to_seat])).toEqual([['Sam Poe', 7, 2], ['Maria Gomez', 6, 5]]);
  });

  it('a table in the middle of a chain is both, and a table outside one is neither', () => {
    const middle = tabletFeederStatus([group], 7);
    expect(middle.feeder.target_table).toBe(4);
    expect(middle.main).toMatchObject({ is_main: false, feeder_tables: [9], line_count: 1 });
    expect(tabletFeederStatus([group], 12)).toEqual({ feeder: null, main: null });
    expect(tabletFeederStatus([group], null)).toEqual({ feeder: null, main: null });
  });
});
