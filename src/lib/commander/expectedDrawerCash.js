/**
 * The cash that should be in the cage drawer: the day's opening bank plus the
 * day's net cash flow.
 *
 * The cashier API's `summary.expected_cash_drawer` is the NET CASH FLOW only
 * (cash in, less cash paid out and cash promo payouts; pages/api/cashier.js).
 * It does not include the opening bank, despite its name. On 2026-12-17 the
 * blind count used it as the expected amount while the Daily Cage Drawer added
 * the bank, so a correct count showed a variance equal to the bank. Every
 * cashier surface that needs the drawer figure gets it from this one function.
 * Tiny and dependency-free so the Cashier page can import it at first paint.
 */
const roundMoney = (value) => Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;

export function expectedDrawerCash({ openingBank = 0, netCashFlow = 0 } = {}) {
  return roundMoney(roundMoney(openingBank) + roundMoney(netCashFlow));
}

/** The same figure from a cashier API summary, using the day's recorded bank. */
export function expectedDrawerCashFromSummary(summary) {
  return expectedDrawerCash({
    openingBank: summary?.opening_bank,
    netCashFlow: summary?.expected_cash_drawer,
  });
}
