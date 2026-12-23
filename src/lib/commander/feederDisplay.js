/**
 * The feeder list as a player or a dealer reads it: on the room TV under its
 * game, and on the table tablet of a feeder or main table. Pure. Every screen
 * shapes the same must-move read (mustMoveStatusRead.js) through feederList,
 * so the order is the desk's order: time seated, whichever feeder a player
 * sits at. Nothing here moves anyone.
 */
import { feederLists, nextFeederMoves } from './waitlistMerge';
import { roomGameKey } from './roomGameNames';

const tableNumber = value => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);
const feedersOf = (chain, targetId) => chain.filter(game => game?.is_must_move
  && String(game.move_target_game_id ?? game.parent_game_id ?? '') === String(targetId));

/** "T6 · T7 To T4": the feeder tables, in table order, and the table they move to. */
export function feederRouteLabel(feederTables, targetTable) {
  const feeders = [...new Set((Array.isArray(feederTables) ? feederTables : []).map(tableNumber).filter(n => n !== null))]
    .sort((a, b) => a - b).map(n => 'T' + n);
  const target = tableNumber(targetTable);
  if (!feeders.length || target === null) return '';
  return feeders.join(' · ') + ' To T' + target;
}

function lists(groups) {
  const out = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    const chain = Array.isArray(group?.chain) ? group.chain : [];
    for (const list of feederLists(chain)) {
      const feeders = feedersOf(chain, list.target.id);
      if (!feeders.length) continue;
      out.push({ group, chain, target: list.target, feeders, rows: list.rows });
    }
  }
  return out;
}

/**
 * The feeder lists a room TV prints, one per table that feeders move straight
 * to. `nameOf` applies the room's show-names setting for displays. No seat,
 * player or game ids leave the server on this path.
 * -> [{ game_key, target_table, is_main, feeder_tables, route, rows: [{ position, player_name, table_number, seat_number }] }]
 */
export function feederBoards(groups, { nameOf = name => name } = {}) {
  return lists(groups).map(({ group, target, feeders, rows }) => ({
    game_key: roomGameKey({ game_type: group.game_type, stakes: group.stakes }),
    target_table: tableNumber(target.table_number),
    is_main: String(group.main?.id ?? '') === String(target.id),
    feeder_tables: feeders.map(game => tableNumber(game.table_number)).filter(n => n !== null).sort((a, b) => a - b),
    route: feederRouteLabel(feeders.map(game => game.table_number), target.table_number),
    rows: rows.map((row, index) => ({
      position: index + 1,
      player_name: nameOf(row.seat.player_name) || 'Player',
      table_number: tableNumber(row.table_number),
      seat_number: tableNumber(row.seat.seat_number),
    })),
  })).filter(board => board.route);
}

/**
 * What one table's tablet shows about the feeder line.
 *   feeder: this table feeds another. Its line (every movable player of every
 *           feeder of the same table, by time seated) with this table's players
 *           marked, who is next, and the moves that are ready from this table.
 *   main:   feeders move to this table. How many are in the line, who is next
 *           and the open seats they are due. `is_main` is false for a table
 *           in the middle of a chain (it is also a feeder).
 * -> { feeder: {...} | null, main: {...} | null }
 */
export function tabletFeederStatus(groups, table, { nameOf = name => name } = {}) {
  const here = tableNumber(table);
  const status = { feeder: null, main: null };
  if (here === null) return status;
  const shape = (row, index) => ({
    position: index + 1,
    player_name: nameOf(row.seat.player_name) || 'Player',
    table_number: tableNumber(row.table_number),
    seat_number: tableNumber(row.seat.seat_number),
    here: tableNumber(row.table_number) === here,
  });
  for (const { group, chain, target, feeders, rows } of lists(groups)) {
    const line = rows.map(shape);
    const ready = nextFeederMoves(chain).filter(move => String(move.target.id) === String(target.id)).map(move => ({
      player_name: nameOf(move.seat.player_name) || 'Player',
      from_table: tableNumber(move.table_number),
      from_seat: tableNumber(move.seat.seat_number),
      to_table: tableNumber(target.table_number),
      to_seat: tableNumber(move.to_seat),
    }));
    const route = feederRouteLabel(feeders.map(game => game.table_number), target.table_number);
    const open = (Array.isArray(target.open_seats) ? target.open_seats : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    if (feeders.some(game => tableNumber(game.table_number) === here)) {
      status.feeder = {
        target_table: tableNumber(target.table_number),
        route,
        line,
        next: line[0] || null,
        next_here: line.find(row => row.here) || null,
        here_count: line.filter(row => row.here).length,
        target_open_seats: open,
        alerts: ready.filter(move => move.from_table === here),
      };
    }
    if (tableNumber(target.table_number) === here) {
      status.main = {
        is_main: String(group.main?.id ?? '') === String(target.id),
        feeder_tables: feeders.map(game => tableNumber(game.table_number)).filter(n => n !== null).sort((a, b) => a - b),
        route,
        line_count: line.length,
        next: line[0] || null,
        open_seats: open,
        incoming: ready,
      };
    }
  }
  return status;
}

/** "Move Maria G. From Seat 3 To Table 4 Seat 5": the one line a feeder tablet's alert reads. */
export function feederMoveLine(move) {
  if (!move) return '';
  const seat = move.to_seat != null ? ' Seat ' + move.to_seat : '';
  return `${move.player_name || 'Player'} From Seat ${move.from_seat} To Table ${move.to_table}${seat}`;
}

/**
 * The room TV prints a game's feeder list in the rows under its waiting list, so both page together.
 * A heading is never left alone at the foot of a page.
 */
export function withFeederRows(entries, feeders, rowsPerPage) {
  const rows = [...entries];
  for (const board of Array.isArray(feeders) ? feeders : []) {
    if (!board?.route) continue;
    const key = 'feeder-' + board.target_table;
    if (rowsPerPage > 1 && rows.length % rowsPerPage === rowsPerPage - 1) rows.push({ id: key + '-gap', feeder: 'gap' });
    rows.push({ id: key + '-head', feeder: 'head', route: board.route, count: board.rows.length });
    for (const row of board.rows) rows.push({ id: key + '-' + row.position, feeder: 'row', ...row });
  }
  return rows;
}
