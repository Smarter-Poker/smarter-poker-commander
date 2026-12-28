// @ts-check
import { PROMO_PAYOUT_PREFIX } from './cageTags';

/**
 * @typedef {Record<string, any>} CageTxRow
 */

/**
 * @param {unknown} value
 * @returns {number}
 */
export function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * @param {CageTxRow | null | undefined} tx
 * @returns {string}
 */
export function classifyCashTxType(tx) {
  if (!tx) return 'buy_in';
  if (tx.type === 'chip_fill' || tx.type === 'table_credit') return tx.type;
  const notes = String(tx.notes || '');
  if (notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  if (notes.startsWith(PROMO_PAYOUT_PREFIX)) return 'promo_payout';
  return tx.type || 'buy_in';
}

/**
 * @param {Array<CageTxRow> | null | undefined} rows
 * @param {number | string} [openingBank]
 */
export function buildCageZReport(rows, openingBank = 0) {
  /** @type {Array<CageTxRow>} */
  const normalized = (rows || []).map((tx) => ({
    ...tx,
    type: classifyCashTxType(tx),
  }));
  const active = normalized.filter((t) => !t.voided_at && t.type !== 'void');
  const voided = normalized.filter((t) => Boolean(t.voided_at) && t.type !== 'void');

  const buyInsOnly = active.filter((t) => t.type === 'buy_in' || t.type === 'add_on');
  const timeSales = active.filter((t) => t.type === 'time_purchase');
  const memberships = active.filter((t) => t.type === 'membership');
  const cashOuts = active.filter((t) => t.type === 'cash_out');
  const chipFills = active.filter((t) => t.type === 'chip_fill');
  const tableCredits = active.filter((t) => t.type === 'table_credit');
  const promoPayouts = active.filter((t) => t.type === 'promo_payout');

  /** @param {Array<CageTxRow>} list */
  const sum = (list) => roundMoney(list.reduce((s, t) => s + (parseFloat(String(t.amount ?? 0)) || 0), 0));

  const buyInsOnlyTotal = sum(buyInsOnly);
  const timeSalesTotal = sum(timeSales);
  const membershipsTotal = sum(memberships);
  const totalCashOuts = sum(cashOuts);
  const allMoneyIn = [...buyInsOnly, ...timeSales, ...memberships];
  const totalBuyIns = sum(allMoneyIn);

  let cashIn = 0;
  let cardIn = 0;
  let otherIn = 0;
  for (const t of allMoneyIn) {
    const amt = parseFloat(t.amount) || 0;
    const method = String(t.payment_method || 'cash').toLowerCase();
    if (method === 'cash') cashIn += amt;
    else if (method === 'card' || method === 'credit') cardIn += amt;
    else otherIn += amt;
  }

  let cashOutPaidCash = 0;
  for (const t of cashOuts) {
    const amt = parseFloat(t.amount) || 0;
    const method = String(t.payment_method || 'cash').toLowerCase();
    if (method === 'cash') cashOutPaidCash += amt;
  }

  let promoPayoutCash = 0;
  for (const t of promoPayouts) {
    if (String(t.payment_method || 'cash').toLowerCase() === 'cash') promoPayoutCash += parseFloat(t.amount) || 0;
  }

  cashIn = roundMoney(cashIn);
  cashOutPaidCash = roundMoney(cashOutPaidCash);
  promoPayoutCash = roundMoney(promoPayoutCash);
  const bank = roundMoney(openingBank);
  // The drawer starts the day with the opening bank recorded at Open Day
  // (QA 2026-12-07: the bank was recorded and then never used).
  const expectedCashDrawer = roundMoney(bank + cashIn - cashOutPaidCash - promoPayoutCash);

  return {
    total_buy_ins: totalBuyIns,
    buy_ins_only: buyInsOnlyTotal,
    total_cash_outs: totalCashOuts,
    buy_in_count: allMoneyIn.length,
    cash_out_count: cashOuts.length,
    total_time_sales: timeSalesTotal,
    total_memberships: membershipsTotal,
    total_chip_fills: sum(chipFills),
    total_table_credits: sum(tableCredits),
    net_drop: roundMoney(totalBuyIns - totalCashOuts),
    total_promo_payouts: sum(promoPayouts),
    promo_payout_count: promoPayouts.length,
    promo_payout_cash: promoPayoutCash,
    opening_bank: bank,
    void_count: voided.length,
    void_total: sum(voided),
    expected_cash_drawer: expectedCashDrawer,
    cash_in: cashIn,
    card_in: roundMoney(cardIn),
    other_in: roundMoney(otherIn),
    cash_out_cash: cashOutPaidCash,
  };
}

/**
 * The opening cage bank Open Day recorded for this business day, or null when
 * the day was not opened through Open Day (then the drawer starts at $0).
 *
 * @param {Record<string, any> | null | undefined} settingsRow
 * @param {string} dayKey
 * @returns {number | null}
 */
export function openingBankForDay(settingsRow, dayKey) {
  const rec = settingsRow?.desk_customization?.tc_config?.last_open_day;
  if (!rec || rec.business_date !== dayKey) return null;
  const n = Number(rec.opening_bank);
  return Number.isFinite(n) && n >= 0 ? roundMoney(n) : null;
}

/**
 * @param {() => any} queryForPage
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function readSnapshotRows(queryForPage) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await queryForPage().order('id').range(offset, offset + 499);
    if (error) throw error;
    const page = Array.isArray(data) ? data : [];
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}

/**
 * @param {any} client
 * @param {number | string} venueId
 * @param {{ start: string, end: string }} range
 */
export function readCageTransactions(client, venueId, range) {
  return readSnapshotRows(() => client.from('commander_cash_transactions')
    .select('id, type, amount, payment_method, notes, voided_at, created_at')
    .eq('venue_id', venueId).gte('created_at', range.start).lt('created_at', range.end));
}
