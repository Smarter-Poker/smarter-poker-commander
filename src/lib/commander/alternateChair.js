/**
 * The chair offered first: the one a player just busted from while it is still
 * open, otherwise the lowest open seat at the table with the fewest players.
 * The Director can pick any other.
 * @param {Array<{ table_number: number, open: number[], players: any[] }> | null | undefined} tables
 * @param {{ table?: number, seat?: number } | null | undefined} [freed]
 * @returns {{ table: number, seat: number } | null}
 */
export function suggestChair(tables, freed) {
  const withRoom = (Array.isArray(tables) ? tables : []).filter((t) => t?.open?.length);
  if (freed && withRoom.some((t) => Number(t.table_number) === Number(freed.table) && t.open.includes(Number(freed.seat)))) {
    return { table: Number(freed.table), seat: Number(freed.seat) };
  }
  const best = [...withRoom].sort((a, b) => a.players.length - b.players.length || a.table_number - b.table_number)[0];
  return best ? { table: Number(best.table_number), seat: best.open[0] } : null;
}
