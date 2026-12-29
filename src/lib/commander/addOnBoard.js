/**
 * Who has taken the add-on, table by table, for the Director at the break. Pure.
 * @param {Array<Record<string, any>> | null | undefined} entries
 * @param {number} [price]
 */
const IN_PLAY = ['registered', 'seated', 'active'];

/**
 * @param {Array<Record<string, any>> | null | undefined} entries
 * @param {number} [price]
 */
export function addOnBoard(entries, price = 0) {
  const live = (entries || []).filter((e) => IN_PLAY.includes(e.status));
  /** @type {Map<number | null, { table: number | null, taken: number, players: number, waiting: Array<{ id: any, name: string, seat: number | null }> }>} */
  const tables = new Map();
  for (const e of live) {
    const table = Number(e.table_number) || null;
    if (!tables.has(table)) tables.set(table, { table, taken: 0, players: 0, waiting: [] });
    const row = tables.get(table);
    if (!row) continue;
    row.players += 1;
    if (e.addon_taken) row.taken += 1;
    else row.waiting.push({ id: e.entry_id || e.id, name: e.player_name || 'Player', seat: Number(e.seat_number) || null });
  }
  for (const row of tables.values()) row.waiting.sort((a, b) => (a.seat ?? 99) - (b.seat ?? 99));
  // Money counts every add-on sold, a player who has since busted too.
  const sold = (entries || []).filter((e) => e.addon_taken && e.status !== 'cancelled').length;
  return {
    taken: live.filter((e) => e.addon_taken).length, players: live.length, sold, total: sold * (Number(price) || 0),
    tables: [...tables.values()].sort((a, b) => (a.table ?? 1e9) - (b.table ?? 1e9)),
  };
}
