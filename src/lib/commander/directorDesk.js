// A table with no live players is absent from floor-view. Only the room's
// assignment list can distinguish that empty table from an unrelated game.
export function seatMap(assigned, tables, entries) {
  const byTable = new Map();
  for (const t of tables) {
    byTable.set(Number(t.table_number), new Map((t.players || []).map(p => [p.entry_id, p])));
  }
  for (const entry of entries) {
    if (!['active', 'seated', 'registered'].includes(entry.status) || !entry.table_number) continue;
    const key = Number(entry.table_number);
    if (!byTable.has(key)) byTable.set(key, new Map());
    byTable.get(key).set(entry.entry_id, entry);
  }
  return assigned.map(table => {
    const players = Array.from(byTable.get(Number(table.table_number))?.values() || []);
    const known = Number(table.player_count ?? players.length) === players.length;
    const max = Number(table.max_seats);
    const occupied = new Set(players.map(p => Number(p.seat_number)));
    const open = table.status !== 'maintenance' && known && Number.isInteger(max) && max > 0 && max <= 12
      ? Array.from({length: max}, (_, i) => i + 1).filter(n => !occupied.has(n)) : [];
    return { ...table, players, available_seats: open.length, open };
  });
}

// Reject a partial or stale preview before the operator can sign off.
export function reviewedBreak(plan, number, map) {
  const source = map.find(t => t.table_number === number);
  if (!source || !plan?.should_break || plan.break_table !== number ||
      !Array.isArray(plan.assignments) || !plan.assignments.length ||
      plan.assignments.length !== source.players.length) return false;
  const expected = new Map(source.players.map(p => [p.entry_id, p.seat_number]));
  const seats = new Set();
  return plan.assignments.every(a => {
    const key = a.to_table + '/' + a.to_seat;
    if (!expected.has(a.entry_id) || expected.get(a.entry_id) !== a.from_seat ||
        a.from_table !== number || a.to_table === number || seats.has(key) ||
        !map.find(t => t.table_number === a.to_table)?.open.includes(a.to_seat)) return false;
    expected.delete(a.entry_id);
    seats.add(key);
    return true;
  });
}

// Receipt figures must come from the original drawer record. Event prices
// and a player's total investment can change after registration.
export function originalBuyIn(row, entryId) {
  const match = String(row?.notes || '').match(/\(Buy-In: \$([0-9]+(?:\.[0-9]{1,2})?), Fee: \$([0-9]+(?:\.[0-9]{1,2})?)\)(?: \(ID: ([0-9a-f-]{36})\))?$/i);
  if (!match || (match[3] && match[3] !== entryId) || row.voided_at || row.type !== 'buy_in' ||
      !row.created_at || !Number.isFinite(Date.parse(row.created_at)) || !(Number(row.amount) > 0) ||
      Math.round(Number(match[1])*100) + Math.round(Number(match[2])*100) !== Math.round(Number(row.amount)*100)) return null;
  return { buyin_amount: Number(match[1]), buyin_fee: Number(match[2]),
    timestamp: row.created_at, buyin_method: row.payment_method, player_name: row.player_name };
}

/** The buy-in of an entry paid in one or several ways. One bad or voided row and there is no receipt. */
export function originalBuyIns(rows, entryId) {
  const legs = (rows || []).map((row) => originalBuyIn(row, entryId));
  if (!legs.length || legs.some((leg) => !leg)) return null;
  if (legs.length === 1) return legs[0];
  const sum = (key) => Math.round(legs.reduce((total, leg) => total + leg[key] * 100, 0)) / 100;
  return { ...legs[0], buyin_amount: sum('buyin_amount'), buyin_fee: sum('buyin_fee'),
    buyin_method: [...new Set(legs.map((leg) => leg.buyin_method))].join(' + ') };
}
