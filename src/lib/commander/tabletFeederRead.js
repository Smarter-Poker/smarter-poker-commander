/**
 * The feeder line for one table's tablet (pages/api/dealer/tablet-data.js).
 * `roomGames` is the tablet read's own game rows: this table's active games
 * plus every feeder game of the room (id, table_id, is_must_move,
 * parent_game_id), so a table outside every chain costs no extra read. Only a
 * feeder table or a table feeders move to runs the must-move read, and it is
 * the read the desk and the Must-Move page use (mustMoveStatusRead.js).
 * A failed read answers null: the tablet shows no feeder panel, never an error.
 */
import { readMustMoveStatus } from './mustMoveStatusRead';
import { tabletFeederStatus } from './feederDisplay';

/** Whether this table is a feeder, or a table that feeders move to. */
export function tableIsInFeederLine(roomGames, tableId) {
  const games = Array.isArray(roomGames) ? roomGames : [];
  const own = games.filter(game => game && tableId != null && String(game.table_id) === String(tableId));
  if (!own.length) return false;
  const ownIds = new Set(own.map(game => String(game.id)));
  return own.some(game => game.is_must_move && game.parent_game_id)
    || games.some(game => game?.is_must_move && game.parent_game_id && ownIds.has(String(game.parent_game_id)));
}

export async function readTabletFeederStatus(db, venueId, tableNumber, { roomGames, tableId, nameOf } = {}) {
  try {
    if (!tableIsInFeederLine(roomGames, tableId)) return null;
    const status = await readMustMoveStatus(db, venueId);
    const shaped = tabletFeederStatus(status.must_move_groups, tableNumber, nameOf ? { nameOf } : undefined);
    return shaped.feeder || shaped.main ? shaped : null;
  } catch (error) {
    console.warn('[tablet-data] Feeder Line Read Failed:', error?.message || error);
    return null;
  }
}
