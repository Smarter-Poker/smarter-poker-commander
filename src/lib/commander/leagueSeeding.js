/**
 * Championship Final seating (2026-12-13).
 *
 * Rank-based snake seeding spreads the top of the standings across the
 * tables: with 3 tables, #1 -> T1, #2 -> T2, #3 -> T3, #4 -> T3, #5 -> T2,
 * #6 -> T1, and so on, so the chip leaders never all start at Table 1.
 * Seats inside a table are drawn at random so seat 1 is not "the #1 seat".
 * Random mode is a plain draw across the same tables.
 */
import { secureShuffle } from './secureShuffle';

export function tableCount(players, perTable) {
  const per = Math.min(10, Math.max(2, Number(perTable) || 9));
  return Math.max(1, Math.ceil((Number(players) || 0) / per));
}

/** Pure order of table numbers for ranks 1..n under snake seeding. */
export function snakeTables(n, tables) {
  const out = [];
  let dir = 1;
  let t = 1;
  for (let i = 0; i < n; i += 1) {
    out.push(t);
    if (tables === 1) continue;
    const next = t + dir;
    if (next > tables || next < 1) dir = -dir; else t = next;
  }
  return out;
}

/**
 * Seat assignments for ranks 1..n: [{ table, seat }], index = rank - 1.
 * Tables are balanced to within one player.
 */
export function snakeSeatOrder(n, perTable = 9, mode = 'snake', shuffle = secureShuffle) {
  const tables = tableCount(n, perTable);
  let tableOf;
  if (mode === 'random') {
    const base = snakeTables(n, tables);
    tableOf = shuffle([...base]);
  } else {
    tableOf = snakeTables(n, tables);
  }
  const counts = new Map();
  for (const t of tableOf) counts.set(t, (counts.get(t) || 0) + 1);
  const seatPools = new Map();
  for (const [t, c] of counts) {
    const per = Math.min(10, Math.max(2, Number(perTable) || 9));
    const seats = Array.from({ length: per }, (_, i) => i + 1);
    seatPools.set(t, shuffle(seats).slice(0, c));
  }
  return tableOf.map(t => ({ table: t, seat: seatPools.get(t).shift() }));
}
