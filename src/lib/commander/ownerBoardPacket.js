/**
 * Owner Board Packet Printable HTML / PDF Generator
 *
 * Generates a branded, print-ready black-on-white executive report combining:
 *   1. Executive Period Summary (with previous-period comparison)
 *   2. Revenue Breakdown & Comp-to-Revenue Ratio
 *   3. Table Utilization & Top Tables
 *   4. Waitlist Funnel & Demand Metrics
 *   5. Tax (W-2G) & Title 31 (CTR) Compliance Status
 *
 * Strictly HTML-escapes every dynamic field to block XSS, uses plain black-on-white
 * @media print styling (no shadows, gradients, or dark fills), and emits zero inline scripts.
 */
import { escapeHtml } from './reportExport';

function fmtMoney(v) {
  const n = Number(v);
  const safe = Number.isFinite(n) ? n : 0;
  const sign = safe < 0 ? '-' : '';
  return `${sign}$${Math.abs(safe).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtNum(v, decimals = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  return decimals > 0
    ? n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : Math.round(n).toLocaleString('en-US');
}

function fmtPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0%';
  return `${Math.round(n * 10) / 10}%`;
}

function compStatusLabel(status) {
  if (status === 'over_comped') return 'Over-Comped (>25%)';
  if (status === 'elevated') return 'Elevated (15-25%)';
  return 'Healthy (<=15%)';
}

function renderTable(headers, rows, emptyLabel = 'No Records In This Period') {
  const thead = `<thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>`;
  const tbody = Array.isArray(rows) && rows.length > 0
    ? `<tbody>${rows.map((row) => {
        const isObj = row && !Array.isArray(row) && typeof row === 'object';
        const cells = isObj ? (Array.isArray(row.cells) ? row.cells : []) : (Array.isArray(row) ? row : [row]);
        const cls = isObj && row.className ? ` class="${escapeHtml(row.className)}"` : '';
        return `<tr${cls}>${cells.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`;
      }).join('')}</tbody>`
    : `<tbody><tr><td colspan="${Math.max(1, headers.length)}" class="empty">${escapeHtml(emptyLabel)}</td></tr></tbody>`;
  return `<table>${thead}${tbody}</table>`;
}

/**
 * Build a complete printable HTML document for the Owner Board Packet.
 *
 * @param {object} packet
 * @returns {string}
 */
export function buildOwnerBoardPacketHtml(packet = {}) {
  const src = packet && typeof packet === 'object' ? packet : {};
  const venue = src.venue && typeof src.venue === 'object' ? src.venue : {};
  const period = src.period && typeof src.period === 'object' ? src.period : {};
  const daily = src.daily_summary && typeof src.daily_summary === 'object' ? src.daily_summary : {};
  const prevDaily = src.previous_summary && typeof src.previous_summary === 'object' ? src.previous_summary : null;
  const rev = src.revenue && typeof src.revenue === 'object' ? src.revenue : {};
  const util = src.table_utilization && typeof src.table_utilization === 'object' ? src.table_utilization : {};
  const wl = src.waitlist && typeof src.waitlist === 'object' ? src.waitlist : {};
  const tax = src.tax_compliance && typeof src.tax_compliance === 'object' ? src.tax_compliance : {};
  const groupVenues = Array.isArray(src.group_venues) ? src.group_venues : [];

  const venueName = String(venue.name || src.venue_name || 'Poker Room');
  const venueLocation = [venue.city, venue.state].filter(Boolean).join(', ');
  const timeZone = String(period.timezone || venue.timezone || 'America/Chicago');
  const rolloverHour = Number.isFinite(Number(period.rollover_hour)) ? Number(period.rollover_hour) : 0;
  const rolloverLabel = `${String(rolloverHour).padStart(2, '0')}:00`;
  const rangeLabel = period.start_key && period.end_key
    ? (period.start_key === period.end_key ? period.start_key : `${period.start_key} To ${period.end_key}`)
    : String(period.label || 'Current Period');
  const generatedAt = String(src.generated_at || new Date().toISOString());

  const headlineCards = [
    { label: 'Total House Revenue', value: fmtMoney(rev.total_revenue ?? daily.revenue) },
    { label: 'Net After Comps', value: fmtMoney(rev.net_after_comps ?? ((Number(rev.total_revenue) || 0) - (Number(rev.comps_net) || 0))) },
    { label: 'Total Players', value: fmtNum(daily.total_players) },
    { label: 'Table-Open Hours', value: `${fmtNum(util.total_table_hours ?? daily.table_hours, 1)}h` },
    { label: 'Seat Occupancy', value: fmtPct(util.avg_seat_occupancy_percent) },
    { label: 'Waitlist Conversion', value: fmtPct(wl.conversion_rate) },
    { label: 'W-2G Pending', value: fmtNum(tax.w2g_pending_count) },
    { label: 'CTR Filings Open', value: fmtNum(tax.ctr_open_count) },
  ];

  // Section 1: Daily / Period Executive Summary
  const summaryRows = [
    ['Total Unique Players', fmtNum(daily.total_players), prevDaily ? fmtNum(prevDaily.total_players) : '--'],
    ['Cash Game Players', fmtNum(daily.cash_players), prevDaily ? fmtNum(prevDaily.cash_players) : '--'],
    ['Tournament Entries', fmtNum(daily.tournament_entries), prevDaily ? fmtNum(prevDaily.tournament_entries) : '--'],
    ['Tournaments Run', fmtNum(daily.tournaments_run), prevDaily ? fmtNum(prevDaily.tournaments_run) : '--'],
    ['Table-Open Hours (Merged)', `${fmtNum(daily.table_hours, 1)}h`, prevDaily ? `${fmtNum(prevDaily.table_hours, 1)}h` : '--'],
    ['Total Seat Hours', `${fmtNum(daily.seat_hours, 1)}h`, prevDaily ? `${fmtNum(prevDaily.seat_hours, 1)}h` : '--'],
    {
      className: 'total',
      cells: ['House Revenue', fmtMoney(daily.revenue ?? rev.total_revenue), prevDaily ? fmtMoney(prevDaily.revenue) : '--'],
    },
  ];

  // Section 2: Revenue & Comp-to-Revenue Ratio
  const adjDelta = Number(rev.adjustments_net_delta) || 0;
  const adjCount = Math.max(0, Math.round(Number(rev.adjustments_count) || 0));
  const revenueRows = [
    ['Time Billing Revenue', fmtMoney(rev.time_revenue)],
    ['Membership Sales', fmtMoney(rev.membership_revenue)],
    ['Tournament House Fees', fmtMoney(rev.tournament_fees)],
    ['Tournament Prize Pools (Player Funds)', fmtMoney(rev.tournament_prize_pools)],
    ['Comps Issued', fmtMoney(rev.comps_issued)],
    ['Comps Voided', fmtMoney(rev.comps_voided)],
    ['Net Comp Cost', fmtMoney(-(Math.abs(Number(rev.comps_net) || 0)))],
    ['Comp-To-Revenue Ratio', `${fmtPct(rev.comp_to_revenue_pct)} (${compStatusLabel(rev.comp_roi_status)})`],
    ...(adjCount > 0 || adjDelta !== 0
      ? [[`Post-Close Adjustments (${fmtNum(adjCount)})`, `${adjDelta > 0 ? '+' : ''}${fmtMoney(adjDelta)}`]]
      : []),
    { className: 'total', cells: ['Net House Revenue After Comps', fmtMoney(rev.net_after_comps)] },
    ...(adjCount > 0 || adjDelta !== 0
      ? [{ className: 'total', cells: ['Adjusted Net Revenue', fmtMoney(rev.adjusted_net_revenue ?? ((Number(rev.net_after_comps) || 0) + adjDelta))] }]
      : []),
  ];

  const paymentSplitEntries = Object.entries(rev.payment_split && typeof rev.payment_split === 'object' ? rev.payment_split : {})
    .sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0));
  const paymentRows = paymentSplitEntries.map(([method, amt]) => [
    String(method).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    fmtMoney(amt),
  ]);

  // Section 3: Table Utilization
  const utilSummaryRows = [
    ['Active / Total Tables', `${fmtNum(util.active_tables)} / ${fmtNum(util.total_tables)}`],
    ['Merged Table-Open Hours', `${fmtNum(util.total_table_hours, 1)}h`],
    ['Total Seat Hours', `${fmtNum(util.total_seat_hours, 1)}h`],
    ['Average Seat Occupancy', fmtPct(util.avg_seat_occupancy_percent)],
    ['Average Table Uptime', fmtPct(util.avg_uptime_percent)],
    ['Revenue Per Table-Hour', fmtMoney(util.revenue_per_table_hour)],
  ];

  const topTableRows = (Array.isArray(util.top_tables) ? util.top_tables : []).slice(0, 10).map((t) => [
    t.table_name || `Table ${t.table_number ?? ''}`,
    `${fmtNum(t.total_hours, 1)}h`,
    `${fmtNum(t.seat_hours, 1)}h`,
    fmtPct(t.seat_occupancy_percent),
    fmtNum(t.session_count),
    fmtMoney(t.revenue_per_table_hour),
  ]);

  // Section 4: Waitlist Metrics
  const wlRows = [
    ['Total Waitlist Signups', fmtNum(wl.total_entries)],
    ['Players Seated', fmtNum(wl.seated)],
    ['Conversion Rate (Resolved)', fmtPct(wl.conversion_rate)],
    ['Abandonment Rate', fmtPct(wl.abandonment_rate)],
    ['No-Shows', `${fmtNum(wl.no_shows)} (${fmtPct(wl.no_show_rate)})`],
    ['Average Wait Time', Number(wl.wait_samples) > 0 ? `${fmtNum(wl.avg_wait_minutes)} Min` : 'No Samples'],
    ['Median / Max Wait Time', Number(wl.wait_samples) > 0 ? `${fmtNum(wl.median_wait_minutes)}m / ${fmtNum(wl.max_wait_minutes)}m` : 'No Samples'],
    ['Avg Call-To-Seat Response', Number(wl.call_to_seat_samples) > 0 ? `${fmtNum(wl.avg_call_to_seat_minutes, 1)} Min` : 'No Samples'],
  ];

  // Section 5: Tax & Title 31 Compliance
  const complianceStatusText = (Number(tax.ctr_overdue_count) || 0) > 0
    ? 'Action Required: Overdue CTR Filings'
    : (Number(tax.w2g_pending_count) || 0) > 0 || (Number(tax.ctr_open_count) || 0) > 0
      ? 'Review Pending Tax / CTR Filings'
      : 'All Filings Up To Date';

  const taxRows = [
    ['Compliance Status', complianceStatusText],
    ['W-2G Reportable Events (Period)', fmtNum(tax.w2g_events_count)],
    ['W-2G Forms Generated', fmtNum(tax.w2g_generated_count)],
    ['W-2G Forms Pending', fmtNum(tax.w2g_pending_count)],
    ['Total Reportable Net Winnings', fmtMoney(tax.w2g_net_total)],
    ['Federal Backup Withholding', fmtMoney(tax.w2g_withholding_total)],
    ['Title 31 CTR Filings (Total / Filed)', `${fmtNum(tax.ctr_total_count)} / ${fmtNum(tax.ctr_filed_count)}`],
    ['Title 31 CTR Filings Open / Overdue', `${fmtNum(tax.ctr_open_count)} Open / ${fmtNum(tax.ctr_overdue_count)} Overdue`],
  ];

  const groupSectionHtml = groupVenues.length > 1
    ? `<section class="section">
        <h2>6. Multi-Venue Group Comparison (${escapeHtml(String(groupVenues.length))} Venues)</h2>
        ${renderTable(
          ['Venue', 'House Revenue', 'Net After Comps', 'Players', 'Table Hours', 'Waitlist Conv %', 'W-2G Pending'],
          groupVenues.map((gv) => [
            gv.venue_name || `Venue #${gv.venue_id}`,
            fmtMoney(gv.revenue?.total_revenue),
            fmtMoney(gv.revenue?.net_after_comps),
            fmtNum(gv.daily_summary?.total_players),
            `${fmtNum(gv.table_utilization?.table_hours, 1)}h`,
            fmtPct(gv.waitlist?.conversion_rate),
            fmtNum(gv.tax?.w2g_pending),
          ])
        )}
      </section>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Owner Board Packet - ${escapeHtml(venueName)}</title>
<style>
  @page { size: letter portrait; margin: 0.55in; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Helvetica Neue', Arial, sans-serif; color: #111827; background: #ffffff; margin: 0; padding: 20px; font-size: 11px; line-height: 1.45; }
  header { border-bottom: 2px solid #0C55C0; padding-bottom: 10px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
  .brand { font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #0C55C0; margin-bottom: 4px; }
  h1 { font-size: 20px; margin: 0 0 4px; color: #111827; }
  .subtitle { font-size: 11px; color: #4B5563; }
  .venue-block { text-align: right; }
  .venue-name { font-size: 14px; font-weight: 700; color: #111827; }
  .venue-meta { font-size: 10px; color: #4B5563; margin-top: 2px; }
  .kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 16px; }
  .kpi-card { border: 1px solid #D1D5DB; border-radius: 6px; padding: 8px 10px; background: #F9FAFB; page-break-inside: avoid; }
  .kpi-label { font-size: 9px; text-transform: uppercase; letter-spacing: 0.04em; color: #4B5563; font-weight: 700; margin-bottom: 3px; }
  .kpi-value { font-size: 15px; font-weight: 700; color: #111827; }
  .section { margin-bottom: 16px; page-break-inside: avoid; }
  h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #0C55C0; margin: 0 0 6px; border-bottom: 1px solid #D1D5DB; padding-bottom: 4px; }
  h3 { font-size: 11px; color: #374151; margin: 10px 0 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  th { text-align: left; font-size: 9.5px; text-transform: uppercase; color: #374151; background: #F3F4F6; padding: 5px 8px; border-bottom: 1px solid #9CA3AF; }
  td { padding: 5px 8px; border-bottom: 1px solid #E5E7EB; font-size: 10.5px; vertical-align: top; }
  tr.total td { font-weight: 700; border-top: 2px solid #111827; background: #F9FAFB; }
  td.empty { text-align: center; color: #6B7280; padding: 10px; }
  .two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .notice { border: 1px solid #D1D5DB; background: #F9FAFB; padding: 8px 10px; font-size: 10px; color: #374151; margin-top: 12px; }
  footer { margin-top: 18px; border-top: 1px solid #D1D5DB; padding-top: 8px; font-size: 9.5px; color: #6B7280; display: flex; justify-content: space-between; }
  @media print {
    body { padding: 0; background: #ffffff; color: #000000; }
    .kpi-card, .section { page-break-inside: avoid; }
  }
</style>
</head>
<body>
  <header>
    <div>
      <div class="brand">Club Commander Executive Intelligence</div>
      <h1>Owner Board Packet</h1>
      <div class="subtitle">Reporting Period: ${escapeHtml(rangeLabel)} &middot; Timezone: ${escapeHtml(timeZone)} &middot; Rollover: ${escapeHtml(rolloverLabel)}</div>
    </div>
    <div class="venue-block">
      <div class="venue-name">${escapeHtml(venueName)}</div>
      ${venueLocation ? `<div class="venue-meta">${escapeHtml(venueLocation)}</div>` : ''}
      <div class="venue-meta">Data As Of: ${escapeHtml(generatedAt)}</div>
    </div>
  </header>

  <div class="kpi-grid">
    ${headlineCards.map((c) => `
      <div class="kpi-card">
        <div class="kpi-label">${escapeHtml(c.label)}</div>
        <div class="kpi-value">${escapeHtml(c.value)}</div>
      </div>`).join('')}
  </div>

  <section class="section">
    <h2>1. Executive Period Summary</h2>
    ${renderTable(['Metric', 'Current Period', 'Previous Equal Period'], summaryRows)}
  </section>

  <section class="section">
    <h2>2. Revenue &amp; Comp Economics</h2>
    <div class="two-col">
      <div>
        <h3>Revenue Streams</h3>
        ${renderTable(['Stream', 'Amount'], revenueRows)}
      </div>
      <div>
        <h3>Payment Method Split</h3>
        ${renderTable(['Method', 'Collected'], paymentRows, 'No Cashier Revenue Transactions')}
      </div>
    </div>
  </section>

  <section class="section">
    <h2>3. Table Utilization</h2>
    ${renderTable(['Utilization Metric', 'Value'], utilSummaryRows)}
    ${topTableRows.length > 0 ? `<h3>Top Tables By Open Hours</h3>${renderTable(['Table', 'Table Hrs', 'Seat Hrs', 'Occupancy', 'Sessions', 'Rev / Table-Hr'], topTableRows)}` : ''}
  </section>

  <section class="section">
    <h2>4. Waitlist Funnel &amp; Response Metrics</h2>
    ${renderTable(['Waitlist Metric', 'Value'], wlRows)}
  </section>

  <section class="section">
    <h2>5. Tax (W-2G) &amp; Title 31 Compliance Status</h2>
    ${renderTable(['Compliance Control', 'Status / Value'], taxRows)}
  </section>

  ${groupSectionHtml}

  <div class="notice">
    Prepared For Room Ownership &amp; Management Review. All Figures Reflect Venue Business-Day Boundaries (${escapeHtml(timeZone)}, Rollover ${escapeHtml(rolloverLabel)}) And Exclude Voided Transactions.
  </div>

  <footer>
    <span>Smarter.Poker Club Commander &mdash; Owner Board Packet</span>
    <span>Generated ${escapeHtml(generatedAt)}</span>
  </footer>
</body>
</html>`;
}

/**
 * Open a generated Owner Board Packet HTML document in a print window ready for Print / Save As PDF.
 * Uses no inline script inside the document and does not prematurely close the window.
 */
export function openOwnerBoardPacketPrint(html) {
  if (typeof window === 'undefined' || !html) return false;
  const printWin = window.open('', '_blank', 'width=920,height=1040');
  if (!printWin) return false;
  printWin.document.open();
  printWin.document.write(String(html));
  printWin.document.close();
  printWin.focus();
  setTimeout(() => {
    try { printWin.print(); } catch { /* ignore */ }
  }, 250);
  return true;
}

export default {
  buildOwnerBoardPacketHtml,
  openOwnerBoardPacketPrint,
};
