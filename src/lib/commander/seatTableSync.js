/**
 * Tell every table touched by a seat change to refresh its tablet now.
 *
 * Call it after the writes, with every table a player left or joined and every
 * table that was assigned or released. Blanks and repeats are dropped. A change
 * across the whole room goes out as one room-wide message, not one per table.
 */
import { broadcastTableSync } from './tableTabletAuth';

const ROOM_WIDE_ABOVE = 8;

export function notifySeatTables({ venueId, tournamentId, tables = [], reason }) {
  const numbers = [...new Set(tables.filter((t) => t != null && t !== '').map(Number))]
    .filter((n) => Number.isInteger(n) && n > 0);
  if (numbers.length === 0) return [];
  if (numbers.length > ROOM_WIDE_ABOVE) {
    broadcastTableSync({ venueId, tournamentId, tableNumber: null, tableNumbers: numbers, reason });
  } else {
    for (const tableNumber of numbers) broadcastTableSync({ venueId, tournamentId, tableNumber, reason });
  }
  return numbers;
}

/** Both ends of every move: [{ from_table, to_table }]. */
export function tablesOfMoves(moves) {
  return (moves || []).flatMap((m) => [m?.from_table, m?.to_table]);
}
