/**
 * Whose money a recorded deal is (2026-12-24).
 *
 * commander_tournaments.final_payouts lists the players in a deal in CHIP
 * order, so `position` there is not where anyone finished. Screens that read
 * it by position showed (and, on Save, wrote) one player's share against
 * another player as soon as the finish differed from the chip order. A share
 * belongs to an entry: always look it up by entry (or player), never by place.
 *
 * Money saved to play for is nobody's until the event ends. It is kept in
 * settings.approved_deal.saved_for_first and added to whoever wins. It used to
 * be added to the chip leader's share when the deal was made, so a chip leader
 * who then lost still kept it and the winner never got it.
 *
 * Pure, no imports, safe in the browser.
 */
const same = (a, b) => a !== null && a !== undefined && a !== '' && b !== null && b !== undefined && String(a) === String(b);

function dealRows(finalPayouts) {
  return (Array.isArray(finalPayouts) ? finalPayouts : []).filter((r) => r && typeof r === 'object');
}

/** The deal row that belongs to this entry, or null. */
export function recordedDealRow(finalPayouts, { entry_id: entryId, player_id: playerId } = {}) {
  const rows = dealRows(finalPayouts);
  return rows.find((r) => same(r.entry_id, entryId))
    // A row naming another entry of the same player is not this entry's row.
    || rows.find((r) => !r.entry_id && same(r.player_id, playerId))
    || null;
}

/**
 * The amount recorded for one line of a payout table, or null. A row that
 * names nobody (an old hand-typed table) is the only kind read by place.
 */
export function recordedDealAmount(finalPayouts, { entry_id, player_id, position } = {}) {
  const row = recordedDealRow(finalPayouts, { entry_id, player_id })
    || dealRows(finalPayouts).find((r) => !r.entry_id && !r.player_id && Number(r.position) === Number(position));
  return row ? Number(row.amount) || 0 : null;
}

/** Money the recorded deal left to play for. 0 when there is no deal. */
export function dealSavedForFirst(tournament) {
  if (dealRows(tournament?.final_payouts).length === 0) return 0;
  const saved = Number(tournament?.settings?.approved_deal?.saved_for_first);
  return Number.isFinite(saved) && saved > 0 ? saved : 0;
}

/**
 * The places table once a deal is recorded: finishers at the place they
 * finished with what was recorded for them, then the shares of the players
 * still in, on the places still open. The money saved for 1st sits on 1st
 * until 1st is decided (the winner's recorded amount already includes it).
 */
export function dealPayoutTable(finalPayouts, entries, savedForFirst = 0) {
  const list = Array.isArray(entries) ? entries : [];
  const table = new Map();
  const waiting = [];
  for (const [i, row] of dealRows(finalPayouts).entries()) {
    const position = Number(row.position) || i + 1;
    const amount = Math.round(Number(row.amount) || 0);
    if (!row.entry_id && !row.player_id) { table.set(position, amount); continue; }
    const entry = list.find((e) => same(e.id, row.entry_id))
      || (row.entry_id ? null : list.find((e) => same(e.player_id, row.player_id)));
    if (Number(entry?.finish_position) > 0) continue;
    waiting.push({ position, amount });
  }
  for (const e of list) {
    const position = Number(e.finish_position);
    if (position > 0 && Number(e.payout_amount) > 0 && !table.has(position)) {
      table.set(position, Math.round(Number(e.payout_amount)));
    }
  }
  const winnerDecided = list.some((e) => Number(e.finish_position) === 1);
  let next = 1;
  for (const row of waiting.sort((a, b) => a.position - b.position)) {
    while (table.has(next)) next += 1;
    table.set(next, row.amount);
  }
  if (savedForFirst > 0 && !winnerDecided) table.set(1, (table.get(1) || 0) + Math.round(savedForFirst));
  return [...table].map(([position, amount]) => ({ position, amount })).sort((a, b) => a.position - b.position);
}
