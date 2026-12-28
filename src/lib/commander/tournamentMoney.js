/**
 * The one rule for tournament money on a business day.
 *
 * Close Day, the Reports summary, the Daily Summary and the Revenue Report
 * each worked this out themselves and did not agree (2026-12-06 review):
 *   - Close Day picked events by the day they were CREATED; the reports by the
 *     day they were SCHEDULED. An event set up yesterday for tonight was
 *     missing from tonight's Close Day.
 *   - The Daily Summary multiplied the fee by the entry counter and ignored
 *     rebuys; the others counted them.
 *   - Close Day priced a rebuy at the buy-in; Revenue at the rebuy price.
 *   - None left out cancelled events or cancelled (refunded) entries.
 *
 * Rule: an event belongs to the day it is scheduled to start. Cancelled events
 * and cancelled entries carry no money. The rest follows what the player is
 * actually charged (register.js, the rebuy and add-on RPCs, and the per-event
 * reconciliation in pages/api/tournaments/[id]/reconciliation.js):
 *   - an entry pays the buy-in plus the house fee;
 *   - a rebuy pays the rebuy price plus the original house fee;
 *   - an add-on pays the add-on price only.
 * So fees = entries x fee plus recorded rebuy fees, and the pool = entries x buy-in + rebuys x rebuy
 * price + add-ons x add-on price.
 *
 * Until 2026-12-06 three reports charged the fee again on every rebuy, which
 * no player ever paid: a reconciled test day showed $80 of fees reported
 * against $60 collected. House revenue was overstated wherever rebuys existed.
 */

export const TOURNAMENT_MONEY_COLUMNS =
  'id, name, status, buyin_amount, buyin_fee, rebuy_amount, addon_amount, scheduled_start, actual_start';
export const TOURNAMENT_ENTRY_MONEY_COLUMNS = 'id, tournament_id, status, rebuy_count, rebuy_fees, addon_taken, player_id, player_name';

const RAN_STATUSES = ['completed', 'running', 'final_table', 'paused'];

/** @param {unknown} n */
function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * @param {Array<Record<string, any>> | null | undefined} tournaments
 * @param {Array<Record<string, any>> | null | undefined} entries
 */
export function tournamentMoney(tournaments, entries) {
  const events = (Array.isArray(tournaments) ? tournaments : []).filter((t) => t && t.status !== 'cancelled');
  const byId = new Map(events.map((t) => [String(t.id), t]));
  const perEvent = new Map(events.map((t) => [String(t.id), { entries: 0, rebuys: 0, addons: 0, fees: 0, prize_pool: 0 }]));

  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || e.status === 'cancelled') continue;
    const key = String(e.tournament_id);
    const t = byId.get(key);
    if (!t) continue;
    const row = perEvent.get(key);
    if (!row) continue;
    const rebuys = Math.max(0, Number(e.rebuy_count) || 0);
    const buyin = Number(t.buyin_amount) || 0;
    const fee = Number(t.buyin_fee) || 0;
    const rebuyPrice = Number(t.rebuy_amount) || 0;
    const addon = e.addon_taken ? (Number(t.addon_amount) || 0) : 0;
    row.entries += 1;
    row.rebuys += rebuys;
    row.addons += e.addon_taken ? 1 : 0;
    row.fees += fee + (Number(e.rebuy_fees) || 0);
    row.prize_pool += buyin + rebuys * rebuyPrice + addon;
  }

  const totals = { fees: 0, prize_pools: 0, entries: 0, rebuys: 0, addons: 0 };
  for (const row of perEvent.values()) {
    row.fees = money(row.fees);
    row.prize_pool = money(row.prize_pool);
    totals.fees += row.fees;
    totals.prize_pools += row.prize_pool;
    totals.entries += row.entries;
    totals.rebuys += row.rebuys;
    totals.addons += row.addons;
  }

  return {
    fees: money(totals.fees),
    prize_pools: money(totals.prize_pools),
    entries: totals.entries,
    rebuys: totals.rebuys,
    addons: totals.addons,
    events: events.length,
    events_run: events.filter((t) => RAN_STATUSES.includes(t.status)).length,
    perEvent,
  };
}

/**
 * Sum actual charges so pre-change rebuys remain fee-free even in mixed events.
 * @param {Array<Record<string, any>> | null | undefined} entries
 */
export function recordedRebuyFees(entries) {
  return money((entries || []).reduce((/** @type {number} */ sum, /** @type {Record<string, any>} */ e) =>
    e?.status === 'cancelled' ? sum : sum + (Number(e?.rebuy_fees) || 0), 0));
}
