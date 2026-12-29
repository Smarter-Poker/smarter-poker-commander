/**
 * Unclaimed Prize Escrow Closeout Gate Helpers (P5-02)
 *
 * When a tournament winner leaves before collecting their payout at the cage,
 * the TD transfers the unpaid winning entry into `commander_unclaimed_prize_escrow`
 * (`status = 'escrowed'`). Closeout reconciliation counts escrowed liability as
 * accounted-for prize obligation so it eliminates phantom `CASH_OUT_VARIANCE` /
 * `OVER_SHORT` errors, while still blocking closeout if any winning entry is
 * neither paid at the cage nor escrowed.
 */

export const ESCROW_STATUSES = Object.freeze(['escrowed', 'claimed', 'escheated', 'voided']);

/** @param {any} n */
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Summarizes unclaimed prize escrow records for a tournament.
 *
 * @param {Array<Record<string, any>>} rows
 */
export function summarizeEscrowLiability(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  let escrowedTotal = 0;
  let claimedTotal = 0;
  let escrowedCount = 0;
  let claimedCount = 0;
  const byEntryId = new Map();

  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const status = String(row.status || '').toLowerCase();
    const amount = round2(row.amount_dollars ?? row.amount ?? row.prize_amount ?? 0);
    if (row.entry_id) {
      byEntryId.set(String(row.entry_id), row);
    }
    if (status === 'escrowed') {
      escrowedTotal = round2(escrowedTotal + amount);
      escrowedCount += 1;
    } else if (status === 'claimed') {
      claimedTotal = round2(claimedTotal + amount);
      claimedCount += 1;
    }
  }

  return {
    escrowedTotal,
    claimedTotal,
    escrowedCount,
    claimedCount,
    totalCount: list.length,
    byEntryId,
  };
}

/**
 * Adjusts tournament closeout reconciliation for escrowed unclaimed prizes.
 * Escrowed payouts are committed liabilities held in the unclaimed-prize ledger,
 * so they satisfy `expectedOut` alongside actual cage `cash_out` disbursements.
 */
export function reconcileCloseoutWithEscrow({
  expectedOut = 0,
  actualOut = 0,
  escrowedTotal = 0,
  epsilon = 0.01,
} = {}) {
  const exp = round2(expectedOut);
  const act = round2(actualOut);
  const esc = round2(escrowedTotal);
  const effectiveAccountedOut = round2(act + esc);
  const cashOutVariance = round2(effectiveAccountedOut - exp);
  const isBalanced = Math.abs(cashOutVariance) <= epsilon;
  const unescrowedUnpaid = round2(Math.max(0, exp - effectiveAccountedOut));

  return {
    expectedOut: exp,
    actualOut: act,
    escrowedTotal: esc,
    effectiveAccountedOut,
    cashOutVariance,
    isBalanced,
    unescrowedUnpaid,
  };
}

/**
 * Evaluates whether a tournament can cleanly complete closeout without leaving
 * un-disbursed AND un-escrowed winning payouts dangling.
 *
 * @param {{ entries?: Array<Record<string, any>>, escrowRows?: Array<Record<string, any>> }} [params]
 */
export function evaluateCloseoutEscrowGate({ entries = [], escrowRows = [] } = {}) {
  const summary = summarizeEscrowLiability(escrowRows);
  const unescrowedEntries = [];
  let unescrowedTotal = 0;

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== 'object') continue;
    const payout = round2(entry.payout_amount);
    if (payout <= 0) continue;
    const status = String(entry.payout_status || '').toLowerCase();
    const isPaid = status === 'paid' || Boolean(entry.paid_at);
    if (isPaid) continue;

    const escRow = summary.byEntryId.get(String(entry.id));
    const escStatus = String(escRow?.status || '').toLowerCase();
    if (escStatus === 'escrowed' || escStatus === 'claimed') continue;

    unescrowedEntries.push({
      entry_id: String(entry.id),
      player_id: entry.player_id || null,
      player_name: entry.player_name || 'Unknown Player',
      finish_position: entry.finish_position ?? entry.payout_position ?? null,
      payout_amount: payout,
    });
    unescrowedTotal = round2(unescrowedTotal + payout);
  }

  return {
    canComplete: unescrowedEntries.length === 0,
    unescrowedEntries,
    unescrowedCount: unescrowedEntries.length,
    unescrowedTotal,
    escrowedTotal: summary.escrowedTotal,
    escrowedCount: summary.escrowedCount,
  };
}
