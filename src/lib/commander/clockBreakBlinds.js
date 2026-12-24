/**
 * The blinds panel during a break (2026-12-14).
 *
 * A break row in the blind structure carries no blinds, so the panel used to
 * read "0 / 0" for the whole break. While the clock is on a break row (or on a
 * manual break whose level reports no blinds), the panel shows the first
 * playing level after the break instead, titled Next Level. Anything else
 * returns null and the caller draws its current blinds exactly as before.
 *
 * Returns { title: 'Next Level', row } or null.
 */
const has = row => Boolean(row) && (Number(row.big_blind) > 0 || Number(row.big_bet) > 0);

export function clockBreakBlinds({ onBreak = false, currentRow = null, blinds = null, nextBlinds = null, afterBreakBlinds = null, blindStructure = [], levelIndex = 0 } = {}) {
  const breakRow = currentRow?.is_break === true || (onBreak === true && !has(blinds));
  if (!breakRow) return null;
  const rows = Array.isArray(blindStructure) ? blindStructure : [];
  const from = Math.max(0, Number(levelIndex) || 0);
  const upcoming = rows.slice(from + 1).find(row => row && !row.is_break && has(row))
    || (nextBlinds && !nextBlinds.is_break && has(nextBlinds) ? nextBlinds : null)
    || (has(afterBreakBlinds) ? afterBreakBlinds : null);
  return upcoming ? { title: 'Next Level', row: upcoming } : null;
}

const sameRound = (a, b) => ['small_blind', 'big_blind', 'ante', 'small_bet', 'big_bet']
  .every(key => (Number(a?.[key]) || 0) === (Number(b?.[key]) || 0));

/**
 * Whether the board's own Next Level line should still be drawn (2026-12-14
 * integration pass). On a break the blinds panel already shows the next level
 * under the title Next Level, and the line beneath it read the same blinds a
 * second time ("Next Level 200 / 400" over "Next Level 200 / 400 · BBA 400").
 * The line stays when it names a different round than the panel shows.
 */
export function clockShowsNextRoundLine(breakBlinds, nextBlinds) {
  if (!nextBlinds || typeof nextBlinds !== 'object' || !Object.keys(nextBlinds).length) return false;
  if (!breakBlinds?.row || nextBlinds.is_break) return true;
  return !sameRound(breakBlinds.row, nextBlinds);
}

/** "200 / 400", or "400 / 800 Limits" for a limit level: the same wording the board uses. */
export function clockBlindsText(row) {
  const r = row || {};
  if (Number(r.big_bet) > 0) {
    return `${Number(r.small_bet || r.big_blind || 0).toLocaleString()} / ${Number(r.big_bet).toLocaleString()} Limits`;
  }
  return `${(Number(r.small_blind) || 0).toLocaleString()} / ${(Number(r.big_blind) || 0).toLocaleString()}`;
}
