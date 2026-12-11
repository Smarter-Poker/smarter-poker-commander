/**
 * Auto-Calculate ledger for leaderboard entries (2026-12-11, Promotions and
 * Displays lane 4).
 *
 * commander_leaderboard_entries has no column that could mark a row as
 * written by Auto-Calculate (its only free text columns are player_name,
 * player_key and prize_won, all with other meanings), and this product takes
 * no schema changes. The board's own JSON column, commander_leaderboards.
 * settings, records the marker instead: settings.auto_calculated_entries maps
 * each player_key that Auto-Calculate wrote to the last_updated stamp it wrote.
 *
 * A row is removed on a later recalculation only when ALL of these hold:
 *  - its player_key is in the ledger (Auto-Calculate wrote it), and
 *  - that player no longer qualifies in this calculation, and
 *  - its last_updated still equals the stamp Auto-Calculate wrote, so nobody
 *    has added, updated or adjusted it by hand since (every manual path in
 *    the entries route writes a fresh last_updated).
 * The delete itself repeats the last_updated match, so a manual change that
 * lands between the read and the delete keeps the row.
 *
 * Transition: boards calculated before this change have no ledger, so their
 * first recalculation deletes nothing and only starts the ledger. Rows left
 * from earlier calculations for players who no longer qualify stay until
 * staff remove them by hand; from the second recalculation on, only rows that
 * the ledger names can go.
 */
export const AUTO_LEDGER_KEY = 'auto_calculated_entries';

/** The ledger stored in a board's settings, or an empty one. */
export function readAutoLedger(settings) {
  const raw = settings && typeof settings === 'object' ? settings[AUTO_LEDGER_KEY] : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const stamp = value && typeof value === 'object' ? value.last_updated : null;
    if (key && typeof stamp === 'string' && stamp) out[key] = { last_updated: stamp };
  }
  return out;
}

/** Player keys the ledger names that are not among the keys written now. */
export function droppedAutoKeys(ledger, writtenKeys) {
  const keep = new Set(writtenKeys);
  return Object.keys(ledger || {}).filter((key) => !keep.has(key));
}

/** Same instant? Postgres returns +00:00 and microseconds; JS writes Z. */
export function sameStamp(a, b) {
  if (!a || !b) return false;
  const x = Date.parse(a);
  const y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

/** Stored rows that Auto-Calculate may delete: ledger-named and untouched. */
export function removableAutoRows(rows, ledger, droppedKeys) {
  const dropped = new Set(droppedKeys);
  return (rows || []).filter((row) => row && dropped.has(row.player_key)
    && ledger[row.player_key] && sameStamp(row.last_updated, ledger[row.player_key].last_updated));
}

/** The ledger after a calculation: exactly the rows it just wrote. */
export function nextAutoLedger(entries, stamp) {
  const out = {};
  for (const e of entries || []) if (e?.player_key) out[e.player_key] = { last_updated: stamp };
  return out;
}
