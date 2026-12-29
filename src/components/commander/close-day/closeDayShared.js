/**
 * Shared constants, pure blind-count math, and Z-Report HTML builder for Close Day.
 */
import { asNumber, asObject } from '../../../lib/commander/apiShape';
import { formatDateKey } from '../../../lib/commander/businessDate';
import { formatClientDate } from '../../../hooks/useClientNow';

/**
 * Read at each key of the sign-off pad. That pad is on the page itself, so while
 * a window (the help, for one) has the keyboard, its digits are not a PIN and its
 * Enter is not a close.
 */
export const windowHasKeyboard = () => {
  if (typeof document === 'undefined') return false;
  if (document.activeElement?.closest?.('[role=dialog], dialog[open], [data-satin-dialog]')) {
    return true;
  }
  return Array.from(
    document.querySelectorAll('[data-satin-dialog], dialog[open], [role=dialog]'),
  ).some((el) => !el.closest('[hidden]') && el.getClientRects().length > 0);
};

export const CHIP_DENOMINATIONS = [
  { key: 'chip_1', value: 1, label: '$1 Chip' },
  { key: 'chip_5', value: 5, label: '$5 Chip' },
  { key: 'chip_25', value: 25, label: '$25 Chip' },
  { key: 'chip_100', value: 100, label: '$100 Chip' },
  { key: 'chip_500', value: 500, label: '$500 Chip' },
  { key: 'chip_1000', value: 1000, label: '$1,000 Chip' },
  { key: 'chip_5000', value: 5000, label: '$5,000 Chip' },
];

export const BILL_DENOMINATIONS = [
  { key: 'bill_1', value: 1, label: '$1 Bill' },
  { key: 'bill_5', value: 5, label: '$5 Bill' },
  { key: 'bill_10', value: 10, label: '$10 Bill' },
  { key: 'bill_20', value: 20, label: '$20 Bill' },
  { key: 'bill_50', value: 50, label: '$50 Bill' },
  { key: 'bill_100', value: 100, label: '$100 Bill' },
];

export const TOURNAMENT_STATE = {
  registration: 'Registration',
  running: 'Running',
  paused: 'Paused',
  final_table: 'Final Table',
};

export const CLOSE_STEP_NAMES = ['Readiness', 'Z-Report', 'Sign-Off', 'Closed'];

export const CLOSE_DAY_STEPS = [
  {
    title: 'Room Readiness Checklist',
    body: 'Confirm All Tables, Sessions, And Waitlist Entries Are Cleared, Or Use Force Close All.',
    target: '[data-tour="cd-checklist"]',
  },
  {
    title: 'Z-Report And Cash Reconciliation',
    body: 'Review Cage Buy-Ins, Cash-Outs, Net Drop, Revenue, And Enter Actual Cash Count To Track Variance.',
  },
  {
    title: 'Manager PIN Sign-Off',
    body: 'Enter An Owner Or Manager 4-Digit PIN To Lock The Business Day And Mark The Room Closed.',
  },
  {
    title: 'Closed By Mistake',
    body: 'After An Owner Reopens The Room, Restore The Room Puts Games, Seats And The Waitlist Back As They Were. Available For Twelve Hours.',
  },
  {
    title: 'History And Print',
    body: 'Print Formatted Z-Reports And Review The Last 14 Days Of Completed Closes.',
    target: '[data-tour="cd-history"]',
  },
];

export function calculateDenominationTotal(counts = {}) {
  if (!counts || typeof counts !== 'object') return 0;
  let total = 0;
  for (const [rawKey, rawQty] of Object.entries(counts)) {
    const qty = Number(rawQty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const cleanedKey = String(rawKey)
      .replace(/^(?:chip_|bill_)/i, '')
      .replace(/[$,\s]/g, '');
    const denom = Number(cleanedKey);
    if (!Number.isFinite(denom) || denom <= 0) continue;
    total += denom * qty;
  }
  return Math.round((total + Number.EPSILON) * 100) / 100;
}

export function evaluateBlindCageCount({
  physicalTotal = 0,
  expectedTotal = 0,
  toleranceDollars = 0,
} = {}) {
  const physical = Number.isFinite(Number(physicalTotal))
    ? Math.round((Number(physicalTotal) + Number.EPSILON) * 100) / 100
    : 0;
  const expected = Number.isFinite(Number(expectedTotal))
    ? Math.round((Number(expectedTotal) + Number.EPSILON) * 100) / 100
    : 0;
  const tolerance = Number.isFinite(Number(toleranceDollars))
    ? Math.max(0, Math.round((Number(toleranceDollars) + Number.EPSILON) * 100) / 100)
    : 0;
  const rawVariance = Math.round((physical - expected + Number.EPSILON) * 100) / 100;
  const variance = Object.is(rawVariance, -0) ? 0 : rawVariance;
  const absVariance = Math.abs(variance);
  let status = 'balanced';
  if (absVariance > tolerance) {
    status = variance > 0 ? 'over' : 'short';
  }
  return {
    physicalTotal: physical,
    expectedTotal: expected,
    variance,
    status,
    requiresManagerSignoff: absVariance > tolerance,
  };
}

export function extractErrorMessage(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error === 'object' && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0.00';
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function buildZReportHtml({
  record = null,
  dayStats,
  cageStats,
  promotionsTieOut,
  hasActualCash,
  parsedActualCash,
  cashVariance,
  todayKey,
  now,
  lastClose,
  staff,
  notes,
  venueName,
  logoHtml = '',
}) {
  const srcTotals = record ? asObject(record.totals) : {
    ...dayStats,
    ...cageStats,
    actual_cash_count: hasActualCash ? parsedActualCash : null,
    cash_variance: cashVariance,
  };
  const srcPromo = record
    ? asObject(srcTotals.promotions_tie_out ?? asObject(record.report_snapshot).promotions_tie_out)
    : asObject(promotionsTieOut);
  const hasPromoTieOut = Object.keys(srcPromo).length > 0;
  const promoDropsPrint = asNumber(srcPromo.jackpot_drops_total, 0);
  const promoPayoutsPrint = asNumber(srcPromo.total_promo_payouts ?? srcTotals.total_promo_payouts, 0);
  const promoCageTieOutVar = asNumber(srcPromo.cage_tie_out_variance, 0);
  const reportDate = record?.close_date
    ? formatDateKey(record.close_date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
    : (todayKey ? formatDateKey(todayKey, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : formatClientDate(now, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }));
  const closedBy = record?.closed_by_name || lastClose?.closed_by_name || staff?.display_name || staff?.name || 'Manager';
  const shiftNotes = record ? (record.shift_notes || '') : notes;
  const venueTitle = venueName || staff?.venue_name || 'Club Commander Poker Room';
  const varianceVal = srcTotals.cash_variance !== undefined && srcTotals.cash_variance !== null
    ? Number(srcTotals.cash_variance)
    : null;

  return `<!DOCTYPE html>
<html>
<head>
  <title>End Of Day Z-Report - ${escapeHtml(reportDate)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #111; max-width: 720px; margin: 24px auto; padding: 0 16px; }
    h1 { font-size: 22px; margin: 0 0 4px; }
    .meta { color: #444; font-size: 13px; margin-bottom: 18px; border-bottom: 2px solid #111; padding-bottom: 10px; }
    h2 { font-size: 14px; text-transform: uppercase; letter-spacing: 0.06em; border-bottom: 1px solid #ccc; padding-bottom: 4px; margin: 18px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    td { padding: 6px 4px; border-bottom: 1px solid #eee; }
    td.val { text-align: right; font-weight: 600; }
    .total td { border-top: 2px solid #111; border-bottom: 2px solid #111; font-weight: 700; font-size: 14px; }
    .notes { background: #f5f5f5; padding: 10px; border-radius: 6px; font-size: 13px; white-space: pre-wrap; }
    .sig { margin-top: 32px; display: flex; justify-content: space-between; font-size: 13px; }
    .sig-line { border-top: 1px solid #111; width: 44%; padding-top: 6px; }
    @media print { body { margin: 0; } }
  </style>
</head>
<body>
  ${logoHtml}
  <h1>${escapeHtml(venueTitle)}</h1>
  <h2>End Of Day Z-Report</h2>
  <div class="meta">
    <div><strong>Business Date:</strong> ${escapeHtml(reportDate)}</div>
    <div><strong>Signed By:</strong> ${escapeHtml(closedBy)}</div>
    <div><strong>Printed:</strong> ${escapeHtml(new Date().toLocaleString())}</div>
  </div>
  <h2>Cage &amp; Cash Reconciliation</h2>
  <table>
    <tr><td>Total Buy-Ins &amp; Sales (${escapeHtml(srcTotals.buy_in_count ?? 0)})</td><td class="val">${escapeHtml(formatMoney(srcTotals.total_buy_ins ?? 0))}</td></tr>
    <tr><td>Total Cash-Outs (${escapeHtml(srcTotals.cash_out_count ?? 0)})</td><td class="val">${escapeHtml(formatMoney(srcTotals.total_cash_outs ?? 0))}</td></tr>
    <tr><td>Net Cage Drop</td><td class="val">${escapeHtml(formatMoney(srcTotals.net_drop ?? 0))}</td></tr>
    <tr><td>Voided Transactions (${escapeHtml(srcTotals.void_count ?? 0)})</td><td class="val">${escapeHtml(formatMoney(srcTotals.void_total ?? 0))}</td></tr>
    <tr><td>Expected Cash Drawer</td><td class="val">${escapeHtml(formatMoney(srcTotals.expected_cash_drawer ?? 0))}</td></tr>
    <tr><td>Actual Cash Count</td><td class="val">${srcTotals.actual_cash_count != null ? escapeHtml(formatMoney(srcTotals.actual_cash_count)) : 'Not Entered'}</td></tr>
    <tr class="total"><td>Cash Over / Short Variance</td><td class="val">${varianceVal !== null ? escapeHtml(`${varianceVal > 0 ? '+' : ''}${formatMoney(varianceVal)}`) : 'Not Entered'}</td></tr>
  </table>
  <h2>Revenue &amp; Room Activity</h2>
  <table>
    <tr><td>Time Billing Revenue</td><td class="val">${escapeHtml(formatMoney(srcTotals.time_revenue ?? 0))}</td></tr>
    <tr><td>Tournament Fees</td><td class="val">${escapeHtml(formatMoney(srcTotals.tournament_revenue ?? 0))}</td></tr>
    <tr><td>Comps Awarded</td><td class="val">${escapeHtml(formatMoney(srcTotals.comps_awarded ?? 0))}</td></tr>
    <tr><td>Total Sessions</td><td class="val">${escapeHtml(srcTotals.total_sessions ?? 0)}</td></tr>
    <tr><td>Unique Players</td><td class="val">${escapeHtml(srcTotals.unique_players ?? 0)}</td></tr>
    <tr><td>Player Hours</td><td class="val">${escapeHtml(srcTotals.total_hours ?? 0)}h</td></tr>
    <tr><td>Peak Tables</td><td class="val">${escapeHtml(srcTotals.peak_tables ?? 0)}</td></tr>
  </table>
  ${hasPromoTieOut ? `<h2>Promotions &amp; Jackpot Tie-Out</h2>
  <table>
    <tr><td>Jackpot Drops</td><td class="val">${escapeHtml(formatMoney(promoDropsPrint))}</td></tr>
    <tr><td>Total Promotion Payouts</td><td class="val">${escapeHtml(formatMoney(promoPayoutsPrint))}</td></tr>
    <tr><td>Cage Promo Payouts</td><td class="val">${escapeHtml(formatMoney(asNumber(srcPromo.cage_promo_payouts_total, 0)))}</td></tr>
    <tr class="total"><td>Cage Tie-Out Variance</td><td class="val">${escapeHtml(`${promoCageTieOutVar > 0 ? '+' : ''}${formatMoney(promoCageTieOutVar)}`)}</td></tr>
  </table>` : ''}
  ${shiftNotes ? `<h2>Shift Notes</h2><div class="notes">${escapeHtml(shiftNotes)}</div>` : ''}
  <div class="sig">
    <div class="sig-line">Manager Signature: ${escapeHtml(closedBy)}</div>
    <div class="sig-line">Date / Time</div>
  </div>
</body>
</html>`;
}
