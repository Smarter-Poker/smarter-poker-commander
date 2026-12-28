/**
 * The cash that should be in the cage drawer: the day's opening bank plus the
 * day's net cash flow.
 *
 * Across Commander, `expected_cash_drawer` means exactly that (bank + net flow):
 * cageReport.buildCageZReport, shift handoff, close day and, since 2026-12-17,
 * the cashier API (`pages/api/cashier.js`), which also returns the net flow
 * alone as `net_cash_flow`. Before that the cashier API used the same name for
 * the net flow without the bank; the blind count trusted the name and showed
 * a variance equal to the bank. Every cashier surface computes the figure here.
 * Tiny and dependency-free so the Cashier page can import it at first paint.
 */
/** @param {unknown} value */
const roundMoney = (value) => Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;

/**
 * @param {{ openingBank?: number, netCashFlow?: number }} [input]
 * @returns {number}
 */
export function expectedDrawerCash({ openingBank = 0, netCashFlow = 0 } = {}) {
  return roundMoney(roundMoney(openingBank) + roundMoney(netCashFlow));
}

/**
 * The same figure from a cashier API summary, using the day's recorded bank.
 * @param {{ opening_bank?: number, net_cash_flow?: number, cash_at_tables?: number } | null | undefined} summary
 * @returns {number}
 */
export function expectedDrawerCashFromSummary(summary) {
  return expectedDrawerCash({
    openingBank: summary?.opening_bank,
    // Cash a dealer still holds is the room's, and not in this drawer yet.
    netCashFlow: (Number(summary?.net_cash_flow) || 0) - (Number(summary?.cash_at_tables) || 0),
  });
}
