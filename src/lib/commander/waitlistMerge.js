/**
 * Merging two desk columns that are one game, and the feeder list of a game
 * that runs on more than one table. Pure: the desk, its dialog and the two
 * API routes read the same rules from here.
 */
import { parseGameLabel, waitlistGameKey } from './waitlistGameChoices';

/** A main table from a request body: a positive whole number, or none. */
export function readMainTable(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  return Number.isSafeInteger(value) && value >= 1 && value <= 2147483647 ? { ok: true, value } : { ok: false, value: null };
}

const title = label => String(label || '').replace('::', ' ').trim();

/**
 * Every other game on the desk that `label` can be merged with.
 * columns: [{ label, tables: number[], waiting: number }]
 */
export function mergeChoices(label, columns) {
  const own = waitlistGameKey(parseGameLabel(label).gameType, parseGameLabel(label).stakes);
  return (columns || []).filter(column => {
    const parsed = parseGameLabel(column.label);
    return parsed.gameType && waitlistGameKey(parsed.gameType, parsed.stakes) !== own;
  }).map(column => ({ ...column, title: title(column.title || column.label) }));
}

/**
 * What the room is left with after `from` is merged with `into`. A game in
 * play keeps its own name (the database decides the same way): its type is
 * one the room can deal and its tables already carry it.
 */
export function mergePreview(from, into) {
  const fromTables = Array.isArray(from?.tables) ? from.tables : [];
  const intoTables = Array.isArray(into?.tables) ? into.tables : [];
  const keep = intoTables.length === 0 && fromTables.length > 0 ? from : into;
  const gone = keep === from ? into : from;
  const tables = [...new Set([...intoTables, ...fromTables])].sort((a, b) => a - b);
  return {
    keepLabel: keep?.label || '',
    keepTitle: title(keep?.title || keep?.label),
    goneTitle: title(gone?.title || gone?.label),
    tables,
    waiting: (Number(from?.waiting) || 0) + (Number(into?.waiting) || 0),
    needsMain: tables.length >= 2,
  };
}

const seatedTime = seat => {
  const at = Date.parse(seat?.seated_at || seat?.created_at || '');
  return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
};

/**
 * The feeder list of one must-move group: every movable player on a feeder
 * table that moves straight to `targetGameId`, in the order they sat down.
 * The first row is the next player to move when the target has a seat.
 */
export function feederList(chain, targetGameId) {
  const rows = [];
  for (const game of Array.isArray(chain) ? chain : []) {
    if (!game?.is_must_move || String(game.move_target_game_id ?? game.parent_game_id ?? '') !== String(targetGameId)) continue;
    for (const seat of Array.isArray(game.seats) ? game.seats : []) {
      if (seat?.id) rows.push({ seat, game, table_number: game.table_number });
    }
  }
  return rows.sort((a, b) => seatedTime(a.seat) - seatedTime(b.seat)
    || Number(a.table_number) - Number(b.table_number)
    || Number(a.seat.seat_number) - Number(b.seat.seat_number)
    || String(a.seat.id).localeCompare(String(b.seat.id)));
}

/** The feeder lists of a group, one per table that feeders move straight to, main first. */
export function feederLists(chain) {
  const games = Array.isArray(chain) ? chain : [];
  return games.map(target => ({ target, rows: feederList(games, target.id) }))
    .filter(list => list.rows.length > 0 || games.some(game => game.is_must_move
      && String(game.move_target_game_id ?? game.parent_game_id ?? '') === String(list.target.id)));
}

/**
 * The moves that are ready now: one per open seat of a table that feeders move
 * straight to, the longest seated player first across all of its feeders.
 * Nobody is named for a seat another player is due. Staff still make each move.
 */
export function nextFeederMoves(chain) {
  const games = Array.isArray(chain) ? chain : [];
  const moves = [];
  for (const target of games) {
    if (!target?.id) continue;
    const open = (Array.isArray(target.open_seats) ? target.open_seats : []).map(Number)
      .filter(Number.isFinite).sort((a, b) => a - b);
    if (!open.length) continue;
    feederList(games, target.id).slice(0, open.length)
      .forEach((row, index) => moves.push({ ...row, target, to_seat: open[index] }));
  }
  return moves;
}
