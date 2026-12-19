/**
 * Shared Zero-Dependency Report Export & Print Utility
 *
 * Provides:
 *  - escapeCsvCell: RFC 4180 quoting + spreadsheet formula-injection guard (=, +, -, @, tab, CR)
 *  - buildCsvString: Single-table or multi-section CSV builder
 *  - downloadCsv: Client-side UTF-8 CSV download trigger
 *  - escapeHtml: Strict HTML entity escaping for print sheets (blocks XSS)
 *  - openPrintReport: Clean, HTML-escaped print view without premature win.close()
 */

export function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  let v = raw;
  if (/^[\s]*[=+\-@]|^[\t\r]/.test(v)) {
    v = `'${v}`;
  }
  if (v.includes(',') || v.includes('"') || v.includes('\n') || v.includes('\r') || v !== raw) {
    return `"${v.replace(/"/g, '""')}"`;
  }
  return v;
}

export function buildCsvString({ headers = [], rows = [], sections = null } = {}) {
  const lines = [];
  if (Array.isArray(sections) && sections.length > 0) {
    sections.forEach((section, idx) => {
      if (idx > 0) lines.push('');
      if (section.title) {
        lines.push([escapeCsvCell(section.title)].join(','));
      }
      if (Array.isArray(section.headers) && section.headers.length > 0) {
        lines.push(section.headers.map(escapeCsvCell).join(','));
      }
      if (Array.isArray(section.rows)) {
        section.rows.forEach((row) => {
          lines.push((Array.isArray(row) ? row : [row]).map(escapeCsvCell).join(','));
        });
      }
    });
  } else {
    if (Array.isArray(headers) && headers.length > 0) {
      lines.push(headers.map(escapeCsvCell).join(','));
    }
    if (Array.isArray(rows)) {
      rows.forEach((row) => {
        lines.push((Array.isArray(row) ? row : [row]).map(escapeCsvCell).join(','));
      });
    }
  }
  return lines.join('\n');
}

export function downloadCsv({ filename = 'report.csv', headers = [], rows = [], sections = null, csv: prebuiltCsv = null } = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return '';
  const csv = typeof prebuiltCsv === 'string' ? prebuiltCsv : buildCsvString({ headers, rows, sections });
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeName = String(filename || 'report.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
  link.setAttribute('href', url);
  link.setAttribute('download', safeName.endsWith('.csv') ? safeName : `${safeName}.csv`);
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    try { URL.revokeObjectURL(url); } catch { /* ignore */ }
  }, 1000);
  return csv;
}

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildPrintReportHtml({
  title = 'Club Commander Report',
  subtitle = '',
  venueName = '',
  generatedAt = '',
  summaryPairs = [],
  sections = [],
  notice = '',
  orientation = 'portrait',
} = {}) {
  const safeTitle = escapeHtml(title);
  const safeSubtitle = escapeHtml(subtitle);
  const safeVenue = escapeHtml(venueName);
  const safeGenerated = escapeHtml(generatedAt || new Date().toLocaleString());

  const summaryHtml = Array.isArray(summaryPairs) && summaryPairs.length > 0
    ? `<div class="summary-grid">${summaryPairs.map((item) => `
        <div class="summary-card">
          <div class="summary-label">${escapeHtml(item.label)}</div>
          <div class="summary-value">${escapeHtml(item.value)}</div>
        </div>`).join('')}</div>`
    : '';

  const sectionsHtml = (Array.isArray(sections) ? sections : []).map((section) => {
    const secTitle = section.title ? `<h2>${escapeHtml(section.title)}</h2>` : '';
    const headCols = Array.isArray(section.headers) && section.headers.length > 0
      ? `<thead><tr>${section.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>`
      : '';
    const bodyRows = Array.isArray(section.rows) && section.rows.length > 0
      ? `<tbody>${section.rows.map((row) => {
          const isObj = row && !Array.isArray(row) && typeof row === 'object';
          const cells = isObj ? (Array.isArray(row.cells) ? row.cells : []) : (Array.isArray(row) ? row : [row]);
          const rowClass = isObj && row.className ? ` class="${escapeHtml(row.className)}"` : '';
          return `<tr${rowClass}>${cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`;
        }).join('')}</tbody>`
      : '<tbody><tr><td colspan="99" class="empty">No Records</td></tr></tbody>';
    return `<section>${secTitle}<table>${headCols}${bodyRows}</table></section>`;
  }).join('');

  const noticeHtml = notice
    ? `<div class="notice">${escapeHtml(notice)}</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${safeTitle}</title>
<style>
  @page { size: letter ${orientation === 'landscape' ? 'landscape' : 'portrait'}; margin: 0.6in; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; color: #111827; margin: 0; padding: 20px; font-size: 12px; }
  header { border-bottom: 2px solid #0C55C0; padding-bottom: 10px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; }
  h1 { font-size: 18px; margin: 0 0 4px; color: #040D18; }
  .meta { font-size: 11px; color: #4B5563; }
  .venue { font-size: 13px; font-weight: 700; color: #0C55C0; text-align: right; }
  .summary-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 16px; }
  .summary-card { border: 1px solid #D1D5DB; border-radius: 6px; padding: 8px 10px; background: #F9FAFB; }
  .summary-label { font-size: 10px; text-transform: uppercase; color: #6B7280; margin-bottom: 2px; font-weight: 600; }
  .summary-value { font-size: 15px; font-weight: 700; color: #111827; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: #0C55C0; margin: 16px 0 6px; border-bottom: 1px solid #E5E7EB; padding-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
  th { text-align: left; font-size: 10px; text-transform: uppercase; color: #374151; background: #F3F4F6; padding: 6px 8px; border-bottom: 1px solid #D1D5DB; }
  td { padding: 5px 8px; border-bottom: 1px solid #E5E7EB; font-size: 11px; vertical-align: top; }
  tr.void td { color: #B91C1C; text-decoration: line-through; }
  tr.total td { font-weight: 700; border-top: 2px solid #111827; background: #F9FAFB; }
  td.empty { text-align: center; color: #6B7280; padding: 12px; }
  .notice { margin-top: 12px; padding: 8px 10px; border: 1px solid #D1D5DB; background: #F9FAFB; font-size: 10px; color: #374151; }
  footer { margin-top: 20px; border-top: 1px solid #E5E7EB; padding-top: 8px; font-size: 10px; color: #6B7280; display: flex; justify-content: space-between; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <header>
    <div>
      <h1>${safeTitle}</h1>
      ${safeSubtitle ? `<div class="meta">${safeSubtitle}</div>` : ''}
    </div>
    ${safeVenue ? `<div class="venue">${safeVenue}</div>` : ''}
  </header>
  ${summaryHtml}
  ${sectionsHtml}
  ${noticeHtml}
  <footer>
    <span>Club Commander Reporting Suite</span>
    <span>Printed ${safeGenerated}</span>
  </footer>
</body>
</html>`;
}

export function openPrintReport(options = {}) {
  if (typeof window === 'undefined') return false;
  // Practice: the report is finished as if it printed, and the practice bar says it did not (practiceWall.js).
  if (window.__cashierPractice) return Boolean(window.__cashierPractice.printOff());
  const html = buildPrintReportHtml(options);
  const printWin = window.open('', '_blank', 'width=840,height=960');
  if (!printWin) return false;
  printWin.document.open();
  printWin.document.write(html);
  printWin.document.close();
  printWin.focus();
  setTimeout(() => {
    try { printWin.print(); } catch { /* ignore */ }
  }, 250);
  return true;
}

export function isVoidCashTransaction(tx) {
  if (!tx) return false;
  if (tx.voided_at) return true;
  if (tx.type === 'void' || tx.type === 'refund') return true;
  const notes = String(tx.notes || '').trim();
  return /^\[(?:VOID|REFUND)\b/i.test(notes);
}

export function computeZReportCashier(transactions) {
  const list = Array.isArray(transactions) ? transactions : [];
  const voidRows = list.filter(isVoidCashTransaction);
  const active = list.filter((t) => !isVoidCashTransaction(t));
  // A cashier void is two rows: the original stamped voided_at, and a 'void'
  // audit row whose notes name it ("VOID - TX #<id>: ..."). Counting both
  // reported one $200 void as two voids totalling $400 (QA sweep 2026-12-07).
  // The audit row is only counted when its original is not in the list.
  const voidedIds = new Set(list.filter((t) => t && t.voided_at && t.type !== 'void').map((t) => String(t.id)));
  const voidTxns = voidRows.filter((t) => {
    if (t.voided_at && t.type !== 'void') return true;
    const ref = String(t.notes || '').match(/TX #([0-9a-f-]{8,})/i);
    return !(ref && voidedIds.has(ref[1]));
  });

  const timeTxns = active.filter((t) => t.type === 'time_purchase');
  const memberTxns = active.filter((t) => t.type === 'membership');
  const buyInTxns = active.filter((t) => t.type === 'buy_in' || t.type === 'add_on');
  const cashOutTxns = active.filter((t) => t.type === 'cash_out');

  const roundMoney = (v) => Math.round(((Number(v) || 0) + Number.EPSILON) * 100) / 100;
  const moneyIn = [...buyInTxns, ...timeTxns, ...memberTxns];
  const houseRevenueTxns = [...timeTxns, ...memberTxns];
  const sum = (arr) => roundMoney(arr.reduce((s, t) => s + (parseFloat(t.amount) || 0), 0));
  const isCardMethod = (pm) => {
    const lower = String(pm || '').toLowerCase();
    return lower === 'card' || lower === 'credit';
  };
  const methodCount = (arr, m) =>
    arr.filter((t) => {
      const lower = String(t.payment_method || 'cash').toLowerCase();
      return m === 'card' ? isCardMethod(lower) : lower === m;
    }).length;

  const grossMoneyIn = sum(moneyIn);
  const houseRevenue = sum(houseRevenueTxns);
  const cashOutTotal = sum(cashOutTxns);
  const voidTotal = sum(voidTxns);

  const cashIn = sum(moneyIn.filter((t) => String(t.payment_method || 'cash').toLowerCase() === 'cash'));
  const cardIn = sum(moneyIn.filter((t) => isCardMethod(t.payment_method)));
  const otherIn = roundMoney(grossMoneyIn - cashIn - cardIn);
  const cashOutPaidCash = sum(cashOutTxns.filter((t) => String(t.payment_method || 'cash').toLowerCase() === 'cash'));

  return {
    transactions: list,
    activeCount: active.length,
    grossMoneyIn,
    houseRevenue,
    totalCashOuts: cashOutTotal,
    netDrop: roundMoney(grossMoneyIn - cashOutTotal),
    expectedCashDrawer: roundMoney(cashIn - cashOutPaidCash),
    totalVoids: voidTotal,
    cashTotal: cashIn,
    cardTotal: cardIn,
    otherTotal: otherIn,
    time: { count: timeTxns.length, total: sum(timeTxns), cash: methodCount(timeTxns, 'cash'), card: methodCount(timeTxns, 'card') },
    membership: { count: memberTxns.length, total: sum(memberTxns), cash: methodCount(memberTxns, 'cash'), card: methodCount(memberTxns, 'card') },
    buyIn: { count: buyInTxns.length, total: sum(buyInTxns), cash: methodCount(buyInTxns, 'cash'), card: methodCount(buyInTxns, 'card') },
    cashOut: { count: cashOutTxns.length, total: cashOutTotal, cash: methodCount(cashOutTxns, 'cash'), card: methodCount(cashOutTxns, 'card') },
    voids: { count: voidTxns.length, total: voidTotal },
  };
}

export function buildW2GPrintHtml(w2g) {
  const safe = (v) => escapeHtml(v ?? '');
  const toMoney = (v) => {
    const n = Number(v);
    const val = Number.isFinite(n) ? n : 0;
    return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };
  const box1 = Number(w2g?.box1_reportable_winnings ?? w2g?.box1_gross_winnings ?? 0);
  const box4 = Number(w2g?.box4_federal_withheld ?? 0);
  const box7 = Number(w2g?.box7_identical_winnings ?? 0);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Form W-2G - ${safe(w2g?.winner_name)}</title>
<style>
  @page { size: letter; margin: 0.75in; }
  body { font-family: 'Courier New', monospace; font-size: 12px; color: #000; margin: 0; padding: 20px; }
  .form-box { border: 2px solid #000; padding: 16px; max-width: 680px; margin: 0 auto; }
  .header { text-align: center; border-bottom: 2px solid #000; padding-bottom: 10px; margin-bottom: 12px; }
  .header h1 { font-size: 16px; margin: 0 0 4px; }
  .header h2 { font-size: 13px; margin: 0; font-weight: normal; }
  .row { display: flex; border-bottom: 1px solid #999; }
  .box { flex: 1; padding: 8px; border-right: 1px solid #999; }
  .box:last-child { border-right: none; }
  .box-label { font-size: 9px; color: #444; margin-bottom: 2px; text-transform: uppercase; }
  .box-value { font-size: 14px; font-weight: bold; }
  .section-title { background: #eee; padding: 4px 8px; font-weight: bold; font-size: 11px; text-transform: uppercase; border-bottom: 1px solid #999; }
  .big-amount { font-size: 22px; font-weight: bold; }
  .footer { margin-top: 16px; text-align: center; font-size: 10px; color: #666; }
  .irs-notice { margin-top: 12px; padding: 8px; border: 1px solid #ccc; font-size: 10px; line-height: 1.4; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <div class="form-box">
    <div class="header">
      <h1>FORM W-2G</h1>
      <h2>Certain Gambling Winnings</h2>
      <div style="font-size:10px; margin-top:4px;">Tax Year ${safe(w2g?.tax_year)} &nbsp; | &nbsp; Department Of The Treasury, Internal Revenue Service</div>
    </div>

    <div class="section-title">Payer Information</div>
    <div class="row">
      <div class="box" style="flex:2">
        <div class="box-label">Payer's Name</div>
        <div class="box-value">${safe(w2g?.payer_name || 'Venue')}</div>
      </div>
      <div class="box">
        <div class="box-label">Payer's Federal ID (EIN)</div>
        <div class="box-value">${safe(w2g?.payer_ein || '___-_______')}</div>
      </div>
    </div>
    <div class="row">
      <div class="box">
        <div class="box-label">Payer's Address</div>
        <div class="box-value" style="font-size:11px">${safe(w2g?.payer_address || '')}</div>
      </div>
    </div>

    <div class="section-title">Winner Information</div>
    <div class="row">
      <div class="box" style="flex:2">
        <div class="box-label">Winner's Name</div>
        <div class="box-value">${safe(w2g?.winner_name || 'Unknown Player')}</div>
      </div>
      <div class="box">
        <div class="box-label">Winner TIN (Collected At Window)</div>
        <div class="box-value">___-__-____</div>
      </div>
    </div>

    <div class="section-title">Winnings Detail</div>
    <div class="row">
      <div class="box">
        <div class="box-label">Box 1, Reportable Winnings (Net)</div>
        <div class="big-amount">${safe(toMoney(box1))}</div>
      </div>
      <div class="box">
        <div class="box-label">Box 2, Date Won</div>
        <div class="box-value">${safe(w2g?.box2_date_won)}</div>
      </div>
    </div>
    <div class="row">
      <div class="box">
        <div class="box-label">Box 3, Type Of Wager</div>
        <div class="box-value">${safe(w2g?.box3_wager_type || 'Poker Tournament')}</div>
      </div>
      <div class="box">
        <div class="box-label">Box 4, Federal Tax Withheld (Backup 24%)</div>
        <div class="box-value" style="color:#c00">${safe(toMoney(box4))}</div>
      </div>
    </div>
    <div class="row">
      <div class="box">
        <div class="box-label">Box 5, Transaction</div>
        <div class="box-value" style="font-size:11px">${safe(w2g?.box5_transaction)}</div>
      </div>
      <div class="box">
        <div class="box-label">Box 7, Winnings From Identical Wagers</div>
        <div class="box-value">${safe(toMoney(box7))}</div>
      </div>
    </div>

    <div class="irs-notice">
      <strong>Important:</strong> This Is An Informational Copy. The Payer Must File Copy A With The IRS And Furnish Copy B To The Winner.
      Poker Tournament Net Winnings Exceeding $5,000 (Proceeds Minus Buy-In) Require Form W-2G.
      24% Backup Federal Withholding Applies Only When The Winner Does Not Furnish A Valid TIN.
    </div>

    <div class="footer">
      Generated: ${safe(new Date().toLocaleString())} &nbsp; | &nbsp; SMARTER.POKER Club Commander
    </div>
  </div>
</body>
</html>`;
}

export const CARD_TIME_CSV_HEADERS = [
  'Timestamp',
  'Member',
  'Card Number',
  'Before Minutes',
  'After Minutes',
  'Delta Minutes',
  'Formatted Change',
  'Kind',
  'Reason',
  'Staff',
  'Status',
  'Estimated Value ($)',
  'High Value',
];

function formatCardTimeSignedMinutes(value) {
  const n = Math.round(Number(value) || 0);
  if (n > 0) return `+${n}m`;
  if (n < 0) return `${n}m`;
  return '0m';
}

function formatCardTimeSignedMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '$0.00';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n > 0) return `+$${abs}`;
  if (n < 0) return `-$${abs}`;
  return '$0.00';
}

function formatCardTimeKindLabel(kind) {
  const k = String(kind || '').toLowerCase();
  if (k === 'manual') return 'Manual';
  if (k === 'reversal') return 'Reversal';
  if (k === 'adjustment' || k === 'balance_change') return 'Cashier / System';
  return 'Adjustment';
}

function formatCardTimeStamp(stamp, timeZone = '') {
  if (!stamp) return '--';
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return '--';
  try {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(timeZone ? { timeZone } : {}),
    });
  } catch {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}

function formatEstimatedValueCell(value) {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return n.toFixed(2);
}

/**
 * Build RFC 4180 CSV string with whitespace-proof formula-injection neutralization
 * for manual card time adjustment receipts, including Estimated Value ($) and High Value.
 */
export function buildCardTimeAdjustmentsCsv(receipts, timeZone = '') {
  const list = Array.isArray(receipts) ? receipts : [];
  const rows = list.map((r) => {
    const beforeMin = Number.isFinite(Number(r?.before_minutes)) ? Number(r.before_minutes) : 0;
    const afterMin = Number.isFinite(Number(r?.after_minutes)) ? Number(r.after_minutes) : 0;
    const delta = Math.round(
      Number.isFinite(Number(r?.delta_minutes)) ? Number(r.delta_minutes) : (afterMin - beforeMin),
    );
    const statusLabel = r?.is_reversed
      ? 'Reversed'
      : (r?.kind === 'reversal' ? 'Reversal Entry' : 'Active');
    return [
      formatCardTimeStamp(r?.created_at, timeZone),
      r?.member_name || 'Unknown Member',
      r?.member_number || '',
      String(beforeMin),
      String(afterMin),
      String(delta),
      formatCardTimeSignedMinutes(delta),
      formatCardTimeKindLabel(r?.kind),
      r?.reason || '',
      r?.actor_name || 'System',
      statusLabel,
      formatEstimatedValueCell(r?.estimated_value),
      r?.is_high_value ? 'Yes' : 'No',
    ];
  });
  return buildCsvString({ headers: CARD_TIME_CSV_HEADERS, rows });
}

/**
 * Plain black-on-white closeout binder print packet HTML for Manual Time Adjustments.
 * Every dynamic value is strictly HTML-escaped to prevent XSS.
 */
export function buildCardTimeReportPrintHtml({
  venueName = 'Poker Room',
  rangeLabel = 'Today',
  summary = {},
  byStaff = [],
  adjustments = null,
  receipts = null,
  timeZone = '',
  generatedAt = '',
} = {}) {
  const s = summary && typeof summary === 'object' ? summary : {};
  const staffList = Array.isArray(byStaff) ? byStaff : [];
  const rows = Array.isArray(adjustments)
    ? adjustments
    : (Array.isArray(receipts) ? receipts : []);

  const hourlyRate = Number.isFinite(Number(s.hourly_rate)) && Number(s.hourly_rate) > 0
    ? Number(s.hourly_rate)
    : null;
  const thresholdMins = Number.isFinite(Number(s.manager_threshold_minutes)) && Number(s.manager_threshold_minutes) > 0
    ? Math.round(Number(s.manager_threshold_minutes))
    : 240;
  const highValueCount = Number.isFinite(Number(s.high_value_count)) ? Number(s.high_value_count) : 0;
  const totalCount = Number.isFinite(Number(s.total_count)) ? Number(s.total_count) : rows.length;
  const manualAddMin = Number.isFinite(Number(s.manual_add_minutes)) ? Number(s.manual_add_minutes) : 0;
  const manualAddCount = Number.isFinite(Number(s.manual_add_count)) ? Number(s.manual_add_count) : 0;
  const manualDeductMin = Number.isFinite(Number(s.manual_deduct_minutes)) ? Number(s.manual_deduct_minutes) : 0;
  const manualDeductCount = Number.isFinite(Number(s.manual_deduct_count)) ? Number(s.manual_deduct_count) : 0;
  const reversalMin = Number.isFinite(Number(s.reversal_minutes)) ? Number(s.reversal_minutes) : 0;
  const reversalCount = Number.isFinite(Number(s.reversal_count)) ? Number(s.reversal_count) : 0;
  const netManualMin = Number.isFinite(Number(s.net_manual_minutes)) ? Number(s.net_manual_minutes) : 0;
  const estimatedNet = hourlyRate ? (Number.isFinite(Number(s.estimated_value_net)) ? Number(s.estimated_value_net) : 0) : null;
  const estimatedAdded = hourlyRate ? (Number.isFinite(Number(s.estimated_value_added)) ? Number(s.estimated_value_added) : 0) : null;
  const estimatedDeducted = hourlyRate ? (Number.isFinite(Number(s.estimated_value_deducted)) ? Number(s.estimated_value_deducted) : 0) : null;

  const safeVenue = escapeHtml(venueName || 'Poker Room');
  const safeRange = escapeHtml(rangeLabel || 'Today');
  const safeGenerated = escapeHtml(generatedAt || new Date().toLocaleString('en-US', timeZone ? { timeZone } : undefined));

  const summaryCards = [
    { label: 'Total Entries', value: String(totalCount), sub: `${highValueCount} High Value (>= ${thresholdMins}m)` },
    { label: 'Manual Added', value: manualAddMin > 0 ? `+${manualAddMin}m` : '0m', sub: `${manualAddCount} ${manualAddCount === 1 ? 'Addition' : 'Additions'}` },
    { label: 'Manual Deducted', value: manualDeductMin > 0 ? `-${manualDeductMin}m` : '0m', sub: `${manualDeductCount} ${manualDeductCount === 1 ? 'Deduction' : 'Deductions'}` },
    { label: 'Reversed', value: `${reversalMin}m`, sub: `${reversalCount} ${reversalCount === 1 ? 'Reversal' : 'Reversals'}` },
    { label: 'Net Manual Change', value: formatCardTimeSignedMinutes(netManualMin), sub: 'All Manual And Reversal Entries' },
  ];
  if (hourlyRate) {
    summaryCards.push({
      label: 'Estimated Dollar Impact',
      value: formatCardTimeSignedMoney(estimatedNet),
      sub: `@ $${hourlyRate.toFixed(2)}/Hr (+$${estimatedAdded.toFixed(2)} / -$${estimatedDeducted.toFixed(2)})`,
    });
  }

  const summaryHtml = `<div class="summary-grid">${summaryCards.map((card) => `
    <div class="summary-card">
      <div class="summary-label">${escapeHtml(card.label)}</div>
      <div class="summary-value">${escapeHtml(card.value)}</div>
      <div class="summary-sub">${escapeHtml(card.sub)}</div>
    </div>`).join('')}</div>`;

  const staffSectionHtml = staffList.length > 0
    ? `<section>
        <h2>Staff Breakdown</h2>
        <table>
          <thead>
            <tr>
              <th>Staff</th>
              <th class="num">Actions</th>
              <th class="num">Added</th>
              <th class="num">Deducted</th>
              <th class="num">Reversed</th>
              <th class="num">Net Minutes</th>
              ${hourlyRate ? '<th class="num">Est. Value</th>' : ''}
              <th class="num">High Value</th>
            </tr>
          </thead>
          <tbody>
            ${staffList.map((st) => `
              <tr>
                <td>${escapeHtml(st?.actor_name || 'System')}</td>
                <td class="num">${escapeHtml(String(Number(st?.count) || 0))}</td>
                <td class="num">${escapeHtml((Number(st?.added_minutes) || 0) > 0 ? `+${Number(st.added_minutes)}m` : '0m')}</td>
                <td class="num">${escapeHtml((Number(st?.deducted_minutes) || 0) > 0 ? `-${Number(st.deducted_minutes)}m` : '0m')}</td>
                <td class="num">${escapeHtml(`${Number(st?.reversed_minutes) || 0}m`)}</td>
                <td class="num"><strong>${escapeHtml(formatCardTimeSignedMinutes(st?.net_minutes))}</strong></td>
                ${hourlyRate ? `<td class="num">${escapeHtml(st?.estimated_value_net !== null && st?.estimated_value_net !== undefined ? formatCardTimeSignedMoney(st.estimated_value_net) : '--')}</td>` : ''}
                <td class="num">${escapeHtml(String(Number(st?.high_value_count) || 0))}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </section>`
    : '';

  const ledgerBodyHtml = rows.length > 0
    ? rows.map((r) => {
        const beforeMin = Number.isFinite(Number(r?.before_minutes)) ? Number(r.before_minutes) : 0;
        const afterMin = Number.isFinite(Number(r?.after_minutes)) ? Number(r.after_minutes) : 0;
        const delta = Math.round(
          Number.isFinite(Number(r?.delta_minutes)) ? Number(r.delta_minutes) : (afterMin - beforeMin),
        );
        const statusLabel = r?.is_reversed
          ? 'Reversed'
          : (r?.kind === 'reversal' ? 'Reversal Entry' : 'Active');
        const flagLabel = r?.is_high_value ? 'High Value' : 'Standard';
        const rowClass = r?.is_high_value ? ' class="high-value"' : '';
        return `<tr${rowClass}>
          <td>${escapeHtml(formatCardTimeStamp(r?.created_at, timeZone))}</td>
          <td>${escapeHtml(r?.member_name || 'Unknown Member')}</td>
          <td>${escapeHtml(r?.member_number || '--')}</td>
          <td>${escapeHtml(`${beforeMin}m -> ${afterMin}m`)}</td>
          <td class="num"><strong>${escapeHtml(formatCardTimeSignedMinutes(delta))}</strong></td>
          ${hourlyRate ? `<td class="num">${escapeHtml(r?.estimated_value !== null && r?.estimated_value !== undefined ? formatCardTimeSignedMoney(r.estimated_value) : '--')}</td>` : ''}
          <td>${escapeHtml(formatCardTimeKindLabel(r?.kind))}</td>
          <td>${escapeHtml(r?.reason || '--')}</td>
          <td>${escapeHtml(r?.actor_name || 'System')}</td>
          <td>${escapeHtml(statusLabel)}</td>
          <td>${escapeHtml(flagLabel)}</td>
        </tr>`;
      }).join('')
    : `<tr><td colspan="${hourlyRate ? 11 : 10}" class="empty">No Card Time Adjustments Recorded For This Period.</td></tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Manual Time Adjustments Shift Packet - ${safeVenue}</title>
<style>
  @page { size: letter portrait; margin: 0.55in; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; background: #FFFFFF; color: #000000; margin: 0; padding: 16px; font-size: 11px; line-height: 1.35; }
  header { border-bottom: 2px solid #000000; padding-bottom: 8px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; }
  h1 { font-size: 17px; margin: 0 0 3px; color: #000000; }
  .meta { font-size: 11px; color: #374151; }
  .venue { font-size: 13px; font-weight: 700; color: #000000; text-align: right; }
  .summary-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 14px; }
  .summary-card { border: 1px solid #000000; padding: 7px 9px; background: #F9FAFB; }
  .summary-label { font-size: 9px; text-transform: uppercase; color: #374151; font-weight: 700; margin-bottom: 2px; }
  .summary-value { font-size: 14px; font-weight: 700; color: #000000; }
  .summary-sub { font-size: 9px; color: #374151; margin-top: 2px; }
  h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: #000000; margin: 14px 0 6px; border-bottom: 1px solid #000000; padding-bottom: 3px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
  th { text-align: left; font-size: 9px; text-transform: uppercase; color: #000000; background: #F3F4F6; padding: 5px 6px; border-bottom: 1.5px solid #000000; }
  td { padding: 4px 6px; border-bottom: 1px solid #D1D5DB; font-size: 10px; vertical-align: top; color: #000000; }
  th.num, td.num { text-align: right; white-space: nowrap; }
  tr.high-value td { background: #F3F4F6; font-weight: 600; }
  td.empty { text-align: center; color: #374151; padding: 12px; }
  .signoff { margin-top: 18px; border-top: 1.5px solid #000000; padding-top: 10px; display: flex; justify-content: space-between; gap: 16px; font-size: 10px; color: #000000; }
  .signoff-line { flex: 1; border-bottom: 1px solid #000000; padding-bottom: 18px; }
  footer { margin-top: 14px; border-top: 1px solid #D1D5DB; padding-top: 6px; font-size: 9px; color: #374151; display: flex; justify-content: space-between; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <header>
    <div>
      <h1>Manual Time Adjustments Shift Packet</h1>
      <div class="meta">Date Range: ${safeRange}</div>
    </div>
    <div class="venue">
      <div>${safeVenue}</div>
      <div class="meta">Printed ${safeGenerated}</div>
    </div>
  </header>
  ${summaryHtml}
  ${staffSectionHtml}
  <section>
    <h2>Adjustments Ledger (${escapeHtml(String(rows.length))})</h2>
    <table>
      <thead>
        <tr>
          <th>Time</th>
          <th>Member</th>
          <th>Card #</th>
          <th>Before -&gt; After</th>
          <th class="num">Change</th>
          ${hourlyRate ? '<th class="num">Est. Value</th>' : ''}
          <th>Kind</th>
          <th>Reason</th>
          <th>Staff</th>
          <th>Status</th>
          <th>Flag</th>
        </tr>
      </thead>
      <tbody>
        ${ledgerBodyHtml}
      </tbody>
    </table>
  </section>
  <div class="signoff">
    <div class="signoff-line">Reviewed By (Manager / Floor)</div>
    <div class="signoff-line">Signature</div>
    <div class="signoff-line">Date / Time</div>
  </div>
  <footer>
    <span>Smarter.Poker Club Commander Closeout Binder</span>
    <span>Printed ${safeGenerated}</span>
  </footer>
</body>
</html>`;
}

/**
 * Zero-popup hidden-iframe printer for Manual Time Adjustments shift packets.
 * Matches cardTimeSlip.js lifecycle: afterprint + pagehide + 60s cleanup timer.
 */
export function printCardTimeReportHtml(html, delayMs = 120) {
  if (typeof document === 'undefined' || !document.body || !html) {
    return Promise.resolve({ printed: false, method: 'none' });
  }
  let iframe = null;
  let cleaned = false;
  let delayTimer = null;
  let cleanupTimer = null;
  let frameWin = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (delayTimer) {
      clearTimeout(delayTimer);
      delayTimer = null;
    }
    if (cleanupTimer) {
      clearTimeout(cleanupTimer);
      cleanupTimer = null;
    }
    try {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pagehide', cleanup);
      }
    } catch { /* ignore listener cleanup error */ }
    try {
      if (frameWin && typeof frameWin.removeEventListener === 'function') {
        frameWin.removeEventListener('afterprint', cleanup);
      }
    } catch { /* ignore listener cleanup error */ }
    try { iframe?.remove(); } catch { /* ignore cleanup error */ }
  };

  try {
    iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('tabindex', '-1');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    document.body.appendChild(iframe);

    frameWin = iframe.contentWindow;
    const frameDoc = iframe.contentDocument || frameWin?.document;
    if (!frameWin || !frameDoc || typeof frameWin.print !== 'function') {
      cleanup();
      return Promise.resolve({ printed: false, method: 'iframe' });
    }

    frameDoc.open();
    frameDoc.write(html);
    frameDoc.close();

    try {
      if (typeof frameWin.addEventListener === 'function') {
        frameWin.addEventListener('afterprint', cleanup, { once: true });
      }
    } catch { /* ignore listener error */ }

    try {
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('pagehide', cleanup, { once: true });
      }
    } catch { /* ignore listener error */ }

    return new Promise((resolve) => {
      delayTimer = setTimeout(() => {
        delayTimer = null;
        if (cleaned || iframe.isConnected === false || typeof frameWin.print !== 'function') {
          cleanup();
          resolve({ printed: false, method: 'iframe' });
          return;
        }
        try {
          if (typeof frameWin.focus === 'function') frameWin.focus();
          frameWin.print();
        } catch (err) {
          console.warn('[reportExport] hidden iframe print failed:', err?.message || err);
          cleanup();
          resolve({ printed: false, method: 'iframe' });
          return;
        }
        if (!cleaned) {
          cleanupTimer = setTimeout(cleanup, 60000);
          if (cleanupTimer && typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
        }
        resolve({ printed: true, method: 'iframe' });
      }, delayMs);
    });
  } catch (err) {
    console.warn('[reportExport] hidden iframe setup failed:', err?.message || err);
    cleanup();
    return Promise.resolve({ printed: false, method: 'iframe' });
  }
}

export default {
  escapeCsvCell,
  buildCsvString,
  downloadCsv,
  escapeHtml,
  buildPrintReportHtml,
  openPrintReport,
  isVoidCashTransaction,
  computeZReportCashier,
  buildW2GPrintHtml,
  CARD_TIME_CSV_HEADERS,
  buildCardTimeAdjustmentsCsv,
  buildCardTimeReportPrintHtml,
  printCardTimeReportHtml,
};
