import { qrImageUrl } from '../../../lib/commander/qrSymbol';
import { isEarnedRewardPlan } from '../../../lib/commander/earnedRewardBoundary';
import { getMemberCardQrPayload } from '../../../lib/commander/memberCardQr';
import {
  buildMemberCardPrintHtml,
  autoPrintMemberCard,
  getMemberCardPrintPrefs,
  setMemberCardPrintPrefs,
  getCardCr80PhotoPref,
  setCardCr80PhotoPref,
  resolvePrintableCardPhotoUrl,
} from '../../../lib/commander/memberCardPrint';
import { normalizeSdColor } from '../../../lib/commander/sdPaletteRuntime';
/**
 * Shared Cashier Cage utilities:
 * - Safe API error string extraction (prevents React error-object crashes)
 * - HTML escaping for thermal receipts and printed member cards
 * - Type-aware transaction metadata & thermal receipt HTML generation
 * - Scannable QR payload resolver (NEVER falls back to raw UUID `member.id`)
 * - Daily Cage Drawer reconciliation calculator
 */
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { cashierReceiptReference, cashierTenderFields, splitTenderLegs } from '../../../lib/commander/cashierReceiptDetails';
import { autoPrintReceipt, printHtml, receiptLogoHtml } from '../../../lib/commander/receiptTemplates';
import { resolveConfiguredReceiptCopies } from '../../../lib/commander/receiptCopyPolicy';
import { expectedDrawerCash } from '../../../lib/commander/expectedDrawerCash';


/**
 * Safely extract a displayable string from any API error payload.
 * Handles string errors, `{ code, message }` objects (e.g., guardStaff 401/403),
 * and unexpected non-JSON/null responses without ever returning an object.
 */
export function extractErrorMessage(payload, fallback = 'Transaction Failed') {
  if (!payload) return fallback;
  if (typeof payload === 'string') return payload.trim() || fallback;
  if (typeof payload === 'object') {
    const err = payload.error;
    if (typeof err === 'string' && err.trim()) return err.trim();
    if (err && typeof err === 'object' && typeof err.message === 'string' && err.message.trim()) {
      return err.message.trim();
    }
    if (typeof payload.message === 'string' && payload.message.trim()) {
      return payload.message.trim();
    }
  }
  return fallback;
}

/**
 * Escape HTML special characters before interpolating into print window HTML.
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Resolve semantic transaction type, supporting both native chip_fill / table_credit
 * rows and CHECK-constraint fallback rows prefixed with [CHIP FILL] / [TABLE CREDIT].
 */
export function resolveTxType(tx) {
  if (!tx) return 'buy_in';
  if (tx.effective_type) return tx.effective_type;
  if (tx.type === 'chip_fill' || tx.type === 'table_credit') return tx.type;
  const notes = String(tx.notes || '');
  if (notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  if (notes.startsWith('[PROMO PAYOUT]')) return 'promo_payout';
  return tx.type || 'buy_in';
}

/** A ledger note as staff should read it: internal ids and kind tags removed. */
export function displayTxNotes(notes) {
  return String(notes || '')
    .replace(/\s*\[(MEMBER|IDEM|PAID_BY|SRC|COMP_DEDUCTED):[^\]]*\]/gi, '')
    .replace(/^\s*\[(CHIP FILL|TABLE CREDIT|PROMO PAYOUT)\]\s*/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const TX_META = {
  buy_in: {
    title: 'Cash Game Buy-In Receipt',
    heading: 'BUY-IN',
    label: 'Buy-In',
    sign: '+',
    tone: 'emerald',
  },
  add_on: {
    title: 'Cash Game Add-On Receipt',
    heading: 'ADD-ON',
    label: 'Add-On',
    sign: '+',
    tone: 'emerald',
  },
  cash_out: {
    title: 'Cash-Out Receipt',
    heading: 'CASH-OUT',
    label: 'Cash-Out',
    sign: '-',
    tone: 'crimson',
  },
  time_purchase: {
    title: 'Time Purchase Receipt',
    heading: 'TIME PURCHASE',
    label: 'Time Purchase',
    sign: '+',
    tone: 'cyan',
  },
  membership: {
    title: 'Membership Receipt',
    heading: 'MEMBERSHIP',
    label: 'Membership',
    sign: '+',
    tone: 'cobalt',
  },
  // One combined receipt for a membership bundle (Add Member, 2026-12-13):
  // the ledger keeps two rows; tx.line_items lists both on one slip.
  member_bundle: {
    title: 'Membership Bundle Receipt',
    heading: 'MEMBERSHIP BUNDLE',
    label: 'Membership Bundle',
    sign: '+',
    tone: 'cobalt',
  },
  chip_fill: {
    title: 'Table Chip Fill Receipt',
    heading: 'CHIP FILL',
    label: 'Chip Fill',
    sign: '-',
    tone: 'cyan',
  },
  table_credit: {
    title: 'Table Credit Receipt',
    heading: 'TABLE CREDIT',
    label: 'Table Credit',
    sign: '+',
    tone: 'cobalt',
  },
  promo_payout: {
    title: 'Promotion Payout Receipt',
    heading: 'PROMO PAYOUT',
    label: 'Promotion Payout',
    sign: '-',
    tone: 'crimson',
  },
  void: {
    title: 'Void / Refund Receipt',
    heading: 'VOID / REFUND',
    label: 'Void / Refund',
    sign: '-',
    tone: 'crimson',
  },
};

export function getTxDisplayMeta(tx) {
  const type = resolveTxType(tx);
  const base = TX_META[type] || {
    title: 'Cashier Receipt',
    heading: 'TRANSACTION',
    label: 'Transaction',
    sign: '',
    tone: 'cobalt',
  };
  if (tx?.voided_at && type !== 'void') {
    return {
      ...base,
      heading: `${base.heading} (VOIDED)`,
      label: `${base.label} (Voided)`,
      tone: 'crimson',
    };
  }
  return base;
}

// Its own module so the waitlist status page can use it without this file.
export { getMemberCardQrPayload };

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function formatCurrency(amount) {
  const n = roundMoney(amount);
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString(undefined, {
    minimumFractionDigits: Number.isInteger(abs) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return n < 0 ? `-$${formatted}` : `$${formatted}`;
}

/**
 * Which opening bank the cage drawer bar is showing, and whether it is the one
 * on record. The bank recorded at Open Day (summary.opening_bank from
 * GET /api/commander/cashier) is what Close Day, Shift Handoff and the Daily
 * Summary reconcile against. A value typed at the cashier is a draft held on
 * that device only: nothing saves it, so the bar must say so whenever the
 * draft is what it is adding up.
 *   source: 'recorded' (showing the recorded bank), 'draft' (showing a typed
 *   value that is not the recorded bank) or 'none' (nothing recorded, nothing typed)
 */
export function resolveOpeningBank(recordedBank, draftValue) {
  const recordedNumber = recordedBank === null || recordedBank === undefined || recordedBank === ''
    ? NaN
    : Number(recordedBank);
  const recorded = Number.isFinite(recordedNumber) && recordedNumber >= 0 ? roundMoney(recordedNumber) : null;
  const typed = parseFloat(draftValue);
  const amount = roundMoney(Math.max(0, Number.isFinite(typed) ? typed : 0));
  if (recorded !== null && amount === recorded) return { amount, recorded, source: 'recorded' };
  if (recorded === null && amount === 0) return { amount, recorded, source: 'none' };
  return { amount, recorded, source: 'draft' };
}

/**
 * Compute Live Daily Cage Drawer Reconciliation from server summary + transactions list.
 * Prefers server summary fields when provided, while guaranteeing clean numeric defaults
 * even if the API returns partial data or an empty array.
 */
export function computeDrawerReconciliation(transactions = [], serverSummary = null, openingBank = 0) {
  const list = Array.isArray(transactions) ? transactions : [];
  const active = list.filter(t => !t.voided_at && resolveTxType(t) !== 'void');
  const voided = list.filter(t => !!t.voided_at && resolveTxType(t) !== 'void');

  const sumType = (types) => roundMoney(
    active
      .filter(t => types.includes(resolveTxType(t)))
      .reduce((acc, t) => acc + (parseFloat(t.amount) || 0), 0)
  );

  const clientBuyInsOnly = sumType(['buy_in', 'add_on']);
  const clientCashOuts = sumType(['cash_out']);
  const clientTimeSales = sumType(['time_purchase']);
  const clientMemberships = sumType(['membership']);
  const clientChipFills = sumType(['chip_fill']);
  const clientTableCredits = sumType(['table_credit']);
  const clientPromoPayouts = sumType(['promo_payout']);
  const clientVoidTotal = roundMoney(voided.reduce((acc, t) => acc + (parseFloat(t.amount) || 0), 0));

  let clientCashIn = 0;
  let clientCardIn = 0;
  let clientCompIn = 0;
  let clientOtherIn = 0;
  let clientCashOutCash = 0;
  let clientPromoPayoutCash = 0;

  for (const t of active) {
    const type = resolveTxType(t);
    const amt = parseFloat(t.amount) || 0;
    const method = String(t.payment_method || 'cash').toLowerCase();
    if (['buy_in', 'add_on', 'time_purchase', 'membership'].includes(type)) {
      if (method === 'cash') clientCashIn += amt;
      else if (method === 'card' || method === 'credit') clientCardIn += amt;
      else if (method === 'comp') clientCompIn += amt;
      else clientOtherIn += amt;
    } else if (type === 'cash_out') {
      if (method === 'cash') clientCashOutCash += amt;
    } else if (type === 'promo_payout') {
      if (method === 'cash') clientPromoPayoutCash += amt;
    }
  }

  const s = serverSummary && typeof serverSummary === 'object' ? serverSummary : null;
  const byMethod = s?.by_payment_method && typeof s.by_payment_method === 'object' ? s.by_payment_method : null;

  const buyIns = s?.buy_ins_only !== undefined ? roundMoney(s.buy_ins_only) : clientBuyInsOnly;
  const cashOuts = s?.total_cash_outs !== undefined ? roundMoney(s.total_cash_outs) : clientCashOuts;
  const timeCollected = s?.total_time_sales !== undefined ? roundMoney(s.total_time_sales) : clientTimeSales;
  const memberships = s?.total_memberships !== undefined ? roundMoney(s.total_memberships) : clientMemberships;
  const chipFills = s?.total_chip_fills !== undefined ? roundMoney(s.total_chip_fills) : clientChipFills;
  const tableCredits = s?.total_table_credits !== undefined ? roundMoney(s.total_table_credits) : clientTableCredits;
  const promoPayouts = s?.total_promo_payouts !== undefined ? roundMoney(s.total_promo_payouts) : clientPromoPayouts;
  const voidCount = s?.void_count !== undefined ? Number(s.void_count) || 0 : voided.length;
  const voidTotal = s?.void_total !== undefined ? roundMoney(s.void_total) : clientVoidTotal;

  const cashIn = byMethod?.cash_in !== undefined ? roundMoney(byMethod.cash_in) : roundMoney(clientCashIn);
  const cashOutCash = byMethod?.cash_out !== undefined ? roundMoney(byMethod.cash_out) : roundMoney(clientCashOutCash);
  const cardIn = byMethod?.card_in !== undefined ? roundMoney(byMethod.card_in) : roundMoney(clientCardIn);
  const compIn = byMethod?.comp_in !== undefined ? roundMoney(byMethod.comp_in) : roundMoney(clientCompIn);
  const otherIn = byMethod?.other_in !== undefined ? roundMoney(byMethod.other_in) : roundMoney(clientOtherIn);

  const bank = roundMoney(openingBank);
  // net_cash_flow, never expected_cash_drawer: the latter includes the
  // recorded bank, and this function adds the bank the cashier is using.
  const netCashFlow = s?.net_cash_flow !== undefined
    ? roundMoney(s.net_cash_flow)
    : roundMoney(cashIn - cashOutCash - clientPromoPayoutCash);

  return {
    buyIns,
    cashOuts,
    netChipDrop: roundMoney(buyIns - cashOuts),
    timeCollected,
    memberships,
    chipFills,
    tableCredits,
    promoPayouts,
    netTableChips: roundMoney(tableCredits - chipFills),
    voidCount,
    voidTotal,
    cashIn,
    cashOutCash,
    cardIn,
    compIn,
    otherIn,
    openingBank: bank,
    expectedCashDrawer: expectedDrawerCash({ openingBank: bank, netCashFlow }),
    netCashFlow,
  };
}

function readCashierPosSettingsSafe() {
  if (typeof window === 'undefined') return { paperWidth: '80mm', dualCopyCashier: false };
  try {
    const raw = window.localStorage?.getItem('commander_pos_print_settings');
    if (!raw) return { paperWidth: '80mm', dualCopyCashier: false };
    const parsed = JSON.parse(raw);
    return {
      paperWidth: parsed?.paperWidth === '58mm' ? '58mm' : '80mm',
      dualCopyCashier: Boolean(parsed?.dualCopyCashier),
    };
  } catch {
    return { paperWidth: '80mm', dualCopyCashier: false };
  }
}

export function resolveCashierReceiptCopies(options = {}) {
  if (Array.isArray(options.copies) && options.copies.length > 0) return options.copies;
  if (options.copyLabel) return [options.copyLabel];
  const customerCopy = ['CUSTOMER COPY'];
  if (options.disableDualCopy) return customerCopy;
  const legacyCopies = readCashierPosSettingsSafe().dualCopyCashier && !options.isReprint
    ? [...customerCopy, 'HOUSE COPY']
    : customerCopy;
  return resolveConfiguredReceiptCopies('cashier', legacyCopies);
}

/** How the sale was paid: one method, or both payments of a split with their own amounts. */
function paymentSummary(tx) {
  const legs = splitTenderLegs(tx).map((leg) => ({ ...leg, label: cashTxPaymentMethodLabel(leg.method) }));
  return {
    legs,
    label: (legs.length ? 'Split Tender' : cashTxPaymentMethodLabel(tx?.payment_method || 'cash')).toUpperCase(),
    otherReceipt: legs.map((leg) => leg.id).find((id) => id && id !== tx?.id) || '',
  };
}

/** Itemised lines of a combined receipt: [{ label, amount, detail? }]. */
export function receiptLineItems(tx) {
  return (Array.isArray(tx?.line_items) ? tx.line_items : [])
    .filter((item) => item && typeof item.label === 'string' && item.label && Number.isFinite(Number(item.amount)))
    .map((item) => ({ label: item.label, amount: Number(item.amount), detail: typeof item.detail === 'string' ? item.detail : '' }));
}

/**
 * Build 80mm or 58mm thermal receipt HTML for ANY transaction type.
 * Every dynamic value is HTML-escaped to prevent injection.
 */
export function buildThermalReceiptHtml(tx, options = {}) {
  const type = resolveTxType(tx);
  const meta = getTxDisplayMeta(tx);
  const pos = readCashierPosSettingsSafe();
  const paperWidth = options.paperWidth === '58mm' || options.paperWidth === '80mm'
    ? options.paperWidth
    : pos.paperWidth;
  const isNarrow = paperWidth === '58mm';
  const isReprint = Boolean(options.isReprint);
  const venueName = escapeHtml(options.venueName || tx?.venue_name || 'SMARTER.POKER');
  const playerName = escapeHtml(tx?.player_name || 'Walk-Up');
  const staffName = tx?.staff_name ? escapeHtml(tx.staff_name) : '';
  const authorizerName = tx?.authorized_by ? escapeHtml(tx.authorized_by) : '';
  const payment = paymentSummary(tx);
  const paymentLabel = escapeHtml(payment.label);
  const amountNum = parseFloat(tx?.amount) || 0;
  const amountFormatted = escapeHtml(formatCurrency(amountNum));
  const timestamp = escapeHtml(new Date(tx?.created_at || tx?.timestamp || Date.now()).toLocaleString());
  const receiptRef = escapeHtml(cashierReceiptReference(tx));
  const tender = cashierTenderFields(tx);

  const extraRows = [];
  if (tx?.table_number) {
    extraRows.push(`<div class="row sm"><span>Table:</span><span class="bold">Table #${escapeHtml(tx.table_number)}</span></div>`);
  }
  if (tx?.seat_number) {
    extraRows.push(`<div class="row sm"><span>Seat:</span><span class="bold">Seat ${escapeHtml(tx.seat_number)}</span></div>`);
  }
  if (type === 'time_purchase') {
    if (tx?.timeLabel) {
      extraRows.push(`<div class="row sm"><span>Time Added:</span><span class="bold">${escapeHtml(tx.timeLabel)}</span></div>`);
    }
    if (tx?.new_balance_minutes !== undefined && tx?.new_balance_minutes !== null) {
      const balH = Math.floor((tx.new_balance_minutes || 0) / 60);
      const balM = (tx.new_balance_minutes || 0) % 60;
      extraRows.push(`<div class="row sm"><span>New Balance:</span><span class="bold">${balH}h ${balM}m</span></div>`);
    }
  }
  if (type === 'membership') {
    if (tx?.tier) {
      extraRows.push(`<div class="row sm"><span>Tier:</span><span class="bold">${escapeHtml(tx.tier)}</span></div>`);
    }
    if (tx?.expires) {
      extraRows.push(`<div class="row sm"><span>Expires:</span><span class="bold">${escapeHtml(tx.expires)}</span></div>`);
    }
  }
  for (const item of receiptLineItems(tx)) {
    extraRows.push(`<div class="row sm"><span>${escapeHtml(item.label)}:</span><span class="bold">${escapeHtml(formatCurrency(item.amount))}</span></div>`);
    if (item.detail) extraRows.push(`<div class="row sm"><span>Details:</span><span>${escapeHtml(item.detail)}</span></div>`);
  }
  if (displayTxNotes(tx?.notes)) {
    extraRows.push(`<div class="row sm"><span>Notes:</span><span class="bold">${escapeHtml(displayTxNotes(tx.notes))}</span></div>`);
  }
  if ((tx?.voided_at || type === 'void') && tx?.void_reason) {
    extraRows.push(`<div class="row sm"><span>Void Reason:</span><span class="bold">${escapeHtml(tx.void_reason)}</span></div>`);
  }

  if (tx?.previous_dealer_name) {
    extraRows.push(`<div class="row sm"><span>Previous Dealer:</span><span class="bold">${escapeHtml(tx.previous_dealer_name)}</span></div>`);
  }
  if (tx?.original_transaction_id) {
    extraRows.push(`<div class="sm receipt-reference">Original Receipt #: ${escapeHtml(tx.original_transaction_id)}</div>`);
  }
  if (tx?.void_transaction_id) {
    extraRows.push(`<div class="sm receipt-reference">Void Transaction #: ${escapeHtml(tx.void_transaction_id)}</div>`);
  }

  const copyList = Array.isArray(options.copies) && options.copies.length > 0
    ? options.copies
    : [options.copyLabel || ''];

  const renderCopy = (copyLabel) => `<div class="receipt">
  ${receiptLogoHtml(options.venueLogoUrl || tx?.venue_logo_url)}
  ${isReprint ? '<div class="reprint-banner">*** REPRINT ***</div>' : ''}
  <div class="center bold med">${venueName}</div>
  <div class="center sm">${escapeHtml(meta.title)}</div>
  <div class="divider"></div>
  <div class="center bold med">${escapeHtml(meta.heading)}</div>
  <div class="divider"></div>
  <div class="row sm"><span>${type === 'chip_fill' || type === 'table_credit' ? 'Table / Runner:' : 'Player:'}</span><span class="bold">${playerName}</span></div>
  ${extraRows.join('\n  ')}
  ${receiptRef ? `<div class="sm receipt-reference"><span>Receipt #:</span> <strong>${receiptRef}</strong></div>` : ''}
  ${payment.otherReceipt ? `<div class="sm receipt-reference"><span>Second Receipt #:</span> <strong>${escapeHtml(payment.otherReceipt)}</strong></div>` : ''}
  ${payment.legs.map(({ label, amount }) => `<div class="row sm"><span>${escapeHtml(label)}:</span><span class="bold">${escapeHtml(formatCurrency(amount))}</span></div>`).join('\n  ')}
  ${tender.map(({ label, amount }) => `<div class="row sm"><span>${label}:</span><span class="bold">${escapeHtml(formatCurrency(amount))}</span></div>`).join('\n  ')}
  <div class="divider"></div>
  <div class="center bold big">${amountFormatted}</div>
  <div class="center sm">${paymentLabel}</div>
  <div class="divider"></div>
  ${staffName ? `<div class="row sm"><span>Processed By:</span><span class="bold">${staffName}</span></div>` : ''}
  ${authorizerName ? `<div class="row sm"><span>Authorized By:</span><span class="bold">${authorizerName}</span></div>` : ''}
  <div class="sm center" style="opacity:0.65">${timestamp}</div>
  <div class="sm center" style="opacity:0.45;margin-top:1mm">Smarter.Poker</div>
  ${copyLabel ? `<div class="sm center bold copy-label">${escapeHtml(copyLabel)}</div>` : ''}
</div>`;

  return `<!DOCTYPE html><html><head><title>${escapeHtml(meta.title)}</title>
<style>
  @page { margin: 0; size: ${isNarrow ? '58mm' : '80mm'} auto; }
  body { font-family: 'Courier New', monospace; margin: 0; padding: 0; color: #000; background: #fff; }
  .receipt { width: ${isNarrow ? '52mm' : '72mm'}; padding: ${isNarrow ? '2.5mm' : '4mm'}; margin: 0 auto; page-break-after: always; }
  .receipt:last-child { page-break-after: avoid; }
  .reprint-banner { text-align: center; font-size: ${isNarrow ? '11px' : '12px'}; font-weight: bold; letter-spacing: 1.5px; border: 2px double #000; background: #F3F4F6; color: #000; padding: 1.5mm; margin-bottom: 2.5mm; }
  .center { text-align: center; }
  .bold { font-weight: bold; }
  .big { font-size: ${isNarrow ? '20px' : '24px'}; }
  .med { font-size: ${isNarrow ? '13px' : '14px'}; }
  .sm { font-size: ${isNarrow ? '10px' : '11px'}; }
  .divider { border-top: 1px dashed #000; margin: 3mm 0; }
  .row { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 1mm; }
  .receipt-reference { overflow-wrap: anywhere; margin-bottom: 1mm; }
  .copy-label { margin-top: 2mm; letter-spacing: 1.5px; text-transform: uppercase; }
</style></head><body>
${copyList.map(renderCopy).join('\n')}
</body></html>`;
}

/**
 * Print an 80mm thermal receipt via hidden iframe (zero popup blocking).
 * Returns true if dispatched.
 */
export function printThermalReceipt(tx, options = {}) {
  if (typeof window === 'undefined') return false;
  const meta = getTxDisplayMeta(tx);
  const copies = resolveCashierReceiptCopies(options);
  const html = buildThermalReceiptHtml(tx, { ...options, copies });
  return printHtml(html, { title: meta.title });
}

/**
 * Build structured thermal payload for direct Star TSP100III / ESC-POS printing.
 */
export function buildCashierThermalPayload(tx, options = {}) {
  const type = resolveTxType(tx);
  const meta = getTxDisplayMeta(tx);
  const venueName = options.venueName || tx?.venue_name || 'SMARTER.POKER';
  const playerName = tx?.player_name || 'Walk-Up';
  const payment = paymentSummary(tx);
  const paymentLabel = payment.label;
  const amountNum = parseFloat(tx?.amount) || 0;
  const timestamp = new Date(tx?.created_at || tx?.timestamp || Date.now()).toLocaleString();
  const receiptRef = cashierReceiptReference(tx);

  const lines = [
    { label: type === 'chip_fill' || type === 'table_credit' ? 'Table / Runner' : 'Player', value: playerName },
  ];
  if (tx?.table_number) lines.push({ label: 'Table', value: `Table #${tx.table_number}` });
  if (tx?.seat_number) lines.push({ label: 'Seat', value: `Seat ${tx.seat_number}` });
  if (type === 'time_purchase') {
    if (tx?.timeLabel) lines.push({ label: 'Time Added', value: tx.timeLabel });
    if (tx?.new_balance_minutes !== undefined && tx?.new_balance_minutes !== null) {
      const balH = Math.floor((tx.new_balance_minutes || 0) / 60);
      const balM = (tx.new_balance_minutes || 0) % 60;
      lines.push({ label: 'New Balance', value: `${balH}h ${balM}m` });
    }
  }
  if (type === 'membership') {
    if (tx?.tier) lines.push({ label: 'Tier', value: tx.tier });
    if (tx?.expires) lines.push({ label: 'Expires', value: tx.expires });
  }
  for (const item of receiptLineItems(tx)) {
    lines.push({ label: item.label, value: formatCurrency(item.amount) });
    if (item.detail) lines.push({ label: 'Details', value: item.detail });
  }
  if (displayTxNotes(tx?.notes)) lines.push({ label: 'Notes', value: displayTxNotes(tx.notes) });
  if ((tx?.voided_at || type === 'void') && tx?.void_reason) lines.push({ label: 'Void Reason', value: tx.void_reason });
  if (tx?.previous_dealer_name) lines.push({ label: 'Previous Dealer', value: tx.previous_dealer_name });
  if (tx?.original_transaction_id) lines.push({ label: 'Original Receipt #', value: tx.original_transaction_id });
  if (tx?.void_transaction_id) lines.push({ label: 'Void Transaction #', value: tx.void_transaction_id });
  if (receiptRef) lines.push({ label: 'Receipt #', value: receiptRef });
  if (payment.otherReceipt) lines.push({ label: 'Second Receipt #', value: payment.otherReceipt });
  for (const { label, amount } of payment.legs) lines.push({ label, value: formatCurrency(amount) });
  for (const { label, amount } of cashierTenderFields(tx)) lines.push({ label, value: formatCurrency(amount) });
  lines.push({ label: 'Method', value: paymentLabel });
  lines.push({ label: 'Time', value: timestamp });

  return {
    venueName,
    venueLogoUrl: options.venueLogoUrl || tx?.venue_logo_url,
    title: meta.heading || meta.title,
    lines,
    total: formatCurrency(amountNum),
    ...(options.paperWidth ? { paperWidth: options.paperWidth } : {}),
    ...(options.copyLabel ? { copyLabel: options.copyLabel } : {}),
    ...(options.isReprint ? { isReprint: true } : {}),
    footer: [
      ...(tx?.staff_name ? [`Processed By: ${tx.staff_name}`] : []),
      ...(tx?.authorized_by ? [`Authorized By: ${tx.authorized_by}`] : []),
      'Smarter.Poker Club Commander',
    ],
  };
}

/**
 * Standard auto-print for any Cashier receipt: prints directly to paired
 * Star TSP100III / USB / Serial printer first (zero clicks, zero dialog),
 * falling back to zero-popup hidden-iframe browser auto-print.
 */
export async function autoPrintThermalReceipt(tx, options = {}) {
  const meta = getTxDisplayMeta(tx);
  const isReprint = Boolean(options.isReprint);
  const copies = resolveCashierReceiptCopies(options);
  const html = buildThermalReceiptHtml(tx, { ...options, copies });
  const thermalReceipts = copies.map((copyLabel) => buildCashierThermalPayload(tx, { ...options, copyLabel }));
  const amountNum = parseFloat(tx?.amount) || 0;
  const res = await autoPrintReceipt({
    html,
    thermalReceipts,
    title: meta.title,
    role: options.role || 'cage',
    receiptKind: options.receiptKind || 'cashier',
    dedupeKey: options.dedupeKey !== undefined ? options.dedupeKey : (tx?.id ? `cashier:${tx.id}` : ''),
    isReprint,
    openDrawer: options.openDrawer,
    disableDualCopy: true,
    playerName: tx?.player_name || 'Walk-Up',
    amount: formatCurrency(amountNum),
  });
  return Boolean(res?.printed);
}

export {
  autoPrintMemberCard,
  getMemberCardPrintPrefs,
  setMemberCardPrintPrefs,
  getCardCr80PhotoPref,
  setCardCr80PhotoPref,
  resolvePrintableCardPhotoUrl,
};

/**
 * Build printable Member Card HTML with large centered QR code (black-on-white).
 * Encodes `getMemberCardQrPayload(member)` (`qr_code` or `member_number`) — NEVER `member.id` UUID.
 */
export function buildMemberCardHtml(member, venueName = 'SMARTER.POKER', options = {}) {
  return buildMemberCardPrintHtml(member, { venueName, ...options });
}

export function pricedMembershipTiers(membershipPlans) {
  const availablePlans = membershipPlans.filter((plan) => !isEarnedRewardPlan(plan));
  return availablePlans
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
    .map(plan => {
      const priceField =
        plan.tier === 'daily' ? 'price_daily'
          : plan.tier === 'weekly' ? 'price_weekly'
            : plan.tier === 'monthly' ? 'price_monthly'
              : plan.tier === 'yearly' ? 'price_yearly'
                : (plan.price_monthly != null ? 'price_monthly'
                  : plan.price_yearly != null ? 'price_yearly'
                    : plan.price_weekly != null ? 'price_weekly'
                      : plan.price_daily != null ? 'price_daily'
                        : 'price_monthly');
      const durationMap = { daily: 1, weekly: 7, monthly: 30, yearly: 365 };
      const fallbackDuration = priceField === 'price_daily'
        ? 1
        : priceField === 'price_weekly'
          ? 7
          : priceField === 'price_yearly'
            ? 365
            : 30;
      return {
        tier: plan.tier,
        label: plan.name || (plan.tier ? plan.tier.charAt(0).toUpperCase() + plan.tier.slice(1) : 'Plan'),
        color: normalizeSdColor(plan.color, '#1054AE'),
        duration: durationMap[plan.tier] || fallbackDuration,
        price: Number(plan[priceField]) || 0,
        planId: plan.id,
      };
    });
}

export async function signCashierReceiptUrl(fetchFn, txId, venueId) {
  if (!txId || !venueId || typeof fetchFn !== 'function') return null;
  try {
    const res = await fetchFn('/api/commander/receipts/sign-cashier', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction_id: txId, venue_id: venueId }),
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    // The signer returns { token, url, qr_payload, verification_qr_data_url }.
    return json?.data?.url || json?.data?.verification_url || json?.verification_url || null;
  } catch {
    return null;
  }
}
