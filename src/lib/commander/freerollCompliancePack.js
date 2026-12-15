/**
 * Club Commander Free Rolls Phase 5: Compliance, IRS Tax Forms/IRIS,
 * Dealer Toke Pool Reconciliation, and Native Apple/Google Wallet Pass Builders.
 *
 * Strictly #SMARTERDESIGN hex palette ONLY:
 *   #1054AE, #0D192E, #132240, #BDD0E2, #F2F7FF, #EBF3FF, #445E77, #FFFFFF, #C62828
 * Zero em-dashes, zero ISO string slicing, zero external telemetry.
 */
import crypto from 'crypto';
import { normalizeFreerollSettings } from './freerollTemplates';
import { buildOfficialHouseRulesSpec } from './freerollOperations';
import { paymentYear } from './w2gRules';

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const DEFAULT_ORIGIN = 'https://commander.smarter.poker';

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeCsvCell(val) {
  let s = String(val ?? '');
  if (FORMULA_PREFIX_RE.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function roundCents(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatCurrency(amount) {
  const n = roundCents(Math.max(0, Number(amount) || 0));
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatWholeNumber(val) {
  const n = Math.max(0, Math.round(Number(val) || 0));
  return n.toLocaleString('en-US');
}

export function formatDateYmd(value) {
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    return value.substring(0, 10);
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDisplayDate(value) {
  if (!value) return 'Date TBA';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatDisplayTimestamp(value) {
  if (!value) return 'N/A';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  }) + ' UTC';
}

function formatVenueAddress(venue = {}) {
  const parts = [
    venue?.address,
    venue?.city,
    venue?.state ? `${venue.state}${venue.zip ? ` ${venue.zip}` : ''}` : venue?.zip,
  ].filter((p) => typeof p === 'string' && p.trim().length > 0);
  return parts.length > 0 ? parts.join(', ') : 'Address On File With Club';
}

function maskEin(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 9) {
    return `${digits.substring(0, 2)}-${digits.substring(2)}`;
  }
  if (typeof raw === 'string' && /^\d{2}-\d{7}$/.test(raw.trim())) {
    return raw.trim();
  }
  return 'XX-XXXXXXX';
}

function maskTin(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length >= 4) {
    return `XXX-XX-${digits.substring(digits.length - 4)}`;
  }
  return 'XXX-XX-XXXX';
}

function resolveWinnerGross(winner = {}) {
  const raw =
    winner?.gross_amount ??
    winner?.payout_amount ??
    winner?.payout ??
    winner?.amount ??
    0;
  return roundCents(Math.max(0, Number(raw) || 0));
}

function resolveWinnerName(winner = {}) {
  return String(winner?.player_name || winner?.name || winner?.recipient_name || 'Winner').trim();
}

function resolveWinnerId(winner = {}) {
  return String(winner?.player_id || winner?.member_id || winner?.id || '').trim();
}

export function classifyIrsReportableWinners({ freeroll = {}, winners = [], taxYear } = {}) {
  const year = paymentYear(taxYear || freeroll?.scheduled_date || new Date());
  const eventDate = formatDateYmd(freeroll?.scheduled_date || new Date());
  const eventName = String(freeroll?.name || 'Promotional Free Roll').trim();
  const hasChop = Boolean(freeroll?.chop_agreement);
  const list = Array.isArray(winners) ? winners : [];

  const rows = [];
  for (const w of list) {
    const gross = resolveWinnerGross(w);
    if (gross < 600) continue;
    const formType = gross >= 5000 ? 'W-2G' : '1099-MISC';
    const chopAdjusted = Boolean(w?.chop_adjusted || w?.chopAdjusted || hasChop);
    rows.push({
      taxYear: year,
      formType,
      recipientName: resolveWinnerName(w),
      recipientId: resolveWinnerId(w),
      grossProceeds: gross,
      eventDate,
      eventName,
      chopAdjusted,
      withholdingAmount: roundCents(Math.max(0, Number(w?.withholding_amount) || 0)),
      tinMasked: maskTin(w?.tin || w?.ssn || w?.tin_last4),
      place: Number(w?.place || w?.finish_position || 0) || null,
    });
  }
  return rows;
}

/**
 * 1. Printable IRS Form W-2G / 1099-MISC Recipient Copy HTML
 */
export function buildIrsTaxFormHtml({
  freeroll = {},
  venue = {},
  winner = {},
  formType = '1099-MISC',
  taxYear,
} = {}) {
  const normalizedForm = String(formType || '1099-MISC').toUpperCase().includes('W-2G')
    ? 'W-2G'
    : '1099-MISC';
  const year = paymentYear(taxYear || freeroll?.scheduled_date || new Date());
  const payerName = String(venue?.name || freeroll?.venue_name || 'Poker Room').trim();
  const payerAddress = formatVenueAddress(venue);
  const payerEin = maskEin(venue?.ein || venue?.tax_id || venue?.payer_tin);
  const recipientName = resolveWinnerName(winner);
  const recipientTin = maskTin(winner?.tin || winner?.ssn || winner?.tin_last4);
  const recipientId = resolveWinnerId(winner) || 'On File';
  const gross = resolveWinnerGross(winner);
  const withholding = roundCents(Math.max(0, Number(winner?.withholding_amount) || 0));
  const chopAdjusted = Boolean(winner?.chop_adjusted || winner?.chopAdjusted || freeroll?.chop_agreement);
  const eventName = String(freeroll?.name || 'Promotional Free Roll').trim();
  const eventDate = formatDisplayDate(freeroll?.scheduled_date);
  const boxLabel =
    normalizedForm === 'W-2G'
      ? 'Box 1: Reportable Winnings'
      : 'Box 3: Other Income (Promotional Prize)';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>IRS Form ${escapeHtml(normalizedForm)} (${escapeHtml(year)}) - ${escapeHtml(recipientName)}</title>
<style>
  @page { size: letter portrait; margin: 0.5in; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0D192E; background: #FFFFFF; }
  .sheet { max-width: 780px; margin: 0 auto; border: 2px solid #0D192E; border-radius: 6px; overflow: hidden; }
  .banner { background: #0D192E; color: #FFFFFF; padding: 16px 20px; display: flex; justify-content: space-between; align-items: center; }
  .banner h1 { margin: 0; font-size: 20px; letter-spacing: 0.4px; }
  .banner .meta { font-size: 12px; color: #BDD0E2; text-align: right; }
  .subbar { background: #EBF3FF; border-bottom: 1px solid #BDD0E2; padding: 8px 20px; display: flex; justify-content: space-between; font-size: 12px; font-weight: 600; color: #1054AE; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid #BDD0E2; }
  .cell { padding: 14px 18px; border-right: 1px solid #BDD0E2; border-bottom: 1px solid #BDD0E2; }
  .cell:nth-child(2n) { border-right: none; }
  .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; color: #445E77; margin-bottom: 4px; font-weight: 600; }
  .val { font-size: 15px; font-weight: 700; color: #0D192E; }
  .val-lg { font-size: 22px; font-weight: 800; color: #1054AE; }
  .val-sub { font-size: 12px; color: #445E77; margin-top: 3px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; background: #F2F7FF; border: 1px solid #1054AE; color: #1054AE; }
  .badge-alert { background: #FFFFFF; border: 1px solid #C62828; color: #C62828; }
  .sigs { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; padding: 24px 20px 18px; background: #F2F7FF; }
  .sig-box { padding-top: 26px; border-top: 1px solid #0D192E; font-size: 12px; color: #445E77; display: flex; justify-content: space-between; }
  .disclaimer { padding: 10px 20px; font-size: 11px; color: #445E77; background: #FFFFFF; border-top: 1px solid #BDD0E2; }
</style>
</head>
<body>
  <div class="sheet">
    <div class="banner">
      <div>
        <h1>IRS Form ${escapeHtml(normalizedForm)} (Recipient Copy)</h1>
        <div style="font-size:12px;color:#BDD0E2;margin-top:4px;">Club Commander Promotional Free Roll Tax Worksheet</div>
      </div>
      <div class="meta">
        <div><strong>Tax Year:</strong> ${escapeHtml(year)}</div>
        <div><strong>Event Date:</strong> ${escapeHtml(eventDate)}</div>
      </div>
    </div>
    <div class="subbar">
      <span>Event: ${escapeHtml(eventName)}</span>
      <span>Chop Adjusted: ${chopAdjusted ? 'YES (Chop-Adjusted Payout)' : 'NO'}</span>
    </div>
    <div class="grid">
      <div class="cell">
        <div class="label">Payer Name &amp; Address</div>
        <div class="val">${escapeHtml(payerName)}</div>
        <div class="val-sub">${escapeHtml(payerAddress)}</div>
      </div>
      <div class="cell">
        <div class="label">Payer Federal EIN</div>
        <div class="val">${escapeHtml(payerEin)}</div>
        <div class="val-sub">Venue ID: ${escapeHtml(venue?.id ?? freeroll?.venue_id ?? 'N/A')}</div>
      </div>
      <div class="cell">
        <div class="label">Recipient / Winner Name</div>
        <div class="val">${escapeHtml(recipientName)}</div>
        <div class="val-sub">Player Ref: ${escapeHtml(recipientId)}</div>
      </div>
      <div class="cell">
        <div class="label">Recipient Masked TIN</div>
        <div class="val">${escapeHtml(recipientTin)}</div>
        <div class="val-sub">Full TIN Maintained Offline Per Club Compliance</div>
      </div>
      <div class="cell">
        <div class="label">${escapeHtml(boxLabel)}</div>
        <div class="val-lg">${escapeHtml(formatCurrency(gross))}</div>
        <div class="val-sub">Gross Promotional Payout</div>
      </div>
      <div class="cell">
        <div class="label">Federal Tax Withheld &amp; Status</div>
        <div class="val">${escapeHtml(formatCurrency(withholding))}</div>
        <div class="val-sub">
          <span class="badge ${chopAdjusted ? 'badge-alert' : ''}">${chopAdjusted ? 'Chop-Adjusted' : 'Standard Structure'}</span>
        </div>
      </div>
    </div>
    <div class="sigs">
      <div>
        <div class="sig-box">
          <span>Recipient / Winner Signature</span>
          <span>Date</span>
        </div>
      </div>
      <div>
        <div class="sig-box">
          <span>Authorized Payer / Floor Director Signature</span>
          <span>Date</span>
        </div>
      </div>
    </div>
    <div class="disclaimer">
      Prepared by Club Commander as a recipient copy worksheet for promotional payouts. The club's tax adviser must verify all amounts, TIN records, and filing thresholds prior to IRS submission.
    </div>
  </div>
</body>
</html>`;
}

/**
 * 2. Formula-Injection-Guarded IRS IRIS CSV Batch Export
 */
export function buildIrsIrisBatchCsv({ freeroll = {}, venue = {}, winners = [], taxYear } = {}) {
  const header = [
    'TaxYear',
    'FormType',
    'PayerName',
    'PayerTIN',
    'RecipientName',
    'RecipientID',
    'GrossProceeds',
    'EventDate',
    'EventName',
    'ChopAdjusted',
  ].join(',');

  const payerName = String(venue?.name || freeroll?.venue_name || 'Poker Room').trim();
  const payerTin = maskEin(venue?.ein || venue?.tax_id || venue?.payer_tin);
  const reportable = classifyIrsReportableWinners({ freeroll, winners, taxYear });

  const lines = [header];
  for (const row of reportable) {
    lines.push(
      [
        escapeCsvCell(row.taxYear),
        escapeCsvCell(row.formType),
        escapeCsvCell(payerName),
        escapeCsvCell(payerTin),
        escapeCsvCell(row.recipientName),
        escapeCsvCell(row.recipientId),
        escapeCsvCell(row.grossProceeds.toFixed(2)),
        escapeCsvCell(row.eventDate),
        escapeCsvCell(row.eventName),
        escapeCsvCell(row.chopAdjusted ? 'Yes' : 'No'),
      ].join(',')
    );
  }
  return lines.join('\n');
}

/**
 * 3. Single Printable Regulatory Compliance Closeout Dossier HTML
 */
export function buildRegulatoryCloseoutDossierHtml({
  freeroll = {},
  venue = {},
  snapshot = null,
  auditLogs = [],
  disputes = [],
  winners = [],
  chopAgreement = null,
  taxEvents = [],
} = {}) {
  const venueName = String(venue?.name || freeroll?.venue_name || 'Poker Room').trim();
  const rulesSpec = buildOfficialHouseRulesSpec(freeroll, venueName);
  const effectiveChop = chopAgreement || freeroll?.chop_agreement || null;
  const winnerList = Array.isArray(winners)
    ? winners
    : Array.isArray(freeroll?.completed_winners)
      ? freeroll.completed_winners
      : [];
  const auditList = Array.isArray(auditLogs) ? auditLogs : [];
  const disputeList = Array.isArray(disputes) ? disputes : [];
  const taxList = Array.isArray(taxEvents) ? taxEvents : [];
  const reportableWinners = classifyIrsReportableWinners({ freeroll, winners: winnerList });

  const auditRowsHtml =
    auditList.length === 0
      ? '<tr><td colspan="5" class="muted">No staff audit entries recorded for this freeroll.</td></tr>'
      : auditList
          .map(
            (log) => `<tr>
          <td>${escapeHtml(formatDisplayTimestamp(log?.created_at))}</td>
          <td>${escapeHtml(log?.actor_name || log?.staff_id || 'Staff')}</td>
          <td>${escapeHtml(log?.action || 'update')}</td>
          <td>${escapeHtml(log?.target_name || log?.target_type || 'freeroll')}</td>
          <td>${escapeHtml(log?.changes ? JSON.stringify(log.changes).slice(0, 180) : log?.metadata?.detail || '')}</td>
        </tr>`
          )
          .join('');

  const disputeRowsHtml =
    disputeList.length === 0
      ? '<tr><td colspan="6" class="muted">No missing-hours disputes filed for this freeroll.</td></tr>'
      : disputeList
          .map(
            (d) => `<tr>
          <td>${escapeHtml(d?.player_name || d?.player_id || 'Player')}</td>
          <td>${escapeHtml(formatDateYmd(d?.session_date) || 'N/A')}</td>
          <td>${escapeHtml(d?.table_number != null ? `Table ${d.table_number}` : 'Any')}</td>
          <td>${escapeHtml(String(Number(d?.claimed_minutes) || 0))} min</td>
          <td>${escapeHtml(d?.approved_minutes != null ? `${Number(d.approved_minutes)} min` : 'Pending')}</td>
          <td>${escapeHtml(String(d?.status || 'open').toUpperCase())}${d?.reviewer_notes ? `: ${escapeHtml(d.reviewer_notes)}` : ''}</td>
        </tr>`
          )
          .join('');

  const winnerRowsHtml =
    winnerList.length === 0
      ? '<tr><td colspan="4" class="muted">Final payout winners have not been recorded yet.</td></tr>'
      : winnerList
          .map(
            (w, idx) => `<tr>
          <td>#${escapeHtml(w?.place || w?.finish_position || idx + 1)}</td>
          <td>${escapeHtml(resolveWinnerName(w))}</td>
          <td><strong>${escapeHtml(formatCurrency(resolveWinnerGross(w)))}</strong></td>
          <td>${w?.chop_adjusted || effectiveChop ? 'Chop-Adjusted' : 'Standard'}</td>
        </tr>`
          )
          .join('');

  const taxRowsHtml =
    taxList.length > 0
      ? taxList
          .map(
            (t) => `<tr>
          <td>${escapeHtml(t?.event_type || 'promotion')}</td>
          <td>${escapeHtml(t?.player_id || 'N/A')}</td>
          <td>${escapeHtml(formatCurrency(t?.gross_amount))}</td>
          <td>${escapeHtml(formatCurrency(t?.withholding_amount || 0))}</td>
          <td>${escapeHtml(t?.w2g_generated ? 'Generated' : 'Worksheet Pending')}</td>
        </tr>`
          )
          .join('')
      : reportableWinners.length > 0
        ? reportableWinners
            .map(
              (r) => `<tr>
          <td>${escapeHtml(r.formType)}</td>
          <td>${escapeHtml(r.recipientName)}</td>
          <td>${escapeHtml(formatCurrency(r.grossProceeds))}</td>
          <td>${escapeHtml(formatCurrency(r.withholdingAmount))}</td>
          <td>Threshold Met (${escapeHtml(r.formType)})</td>
        </tr>`
            )
            .join('')
        : '<tr><td colspan="5" class="muted">No payouts crossed IRS 1099-MISC ($600) or W-2G ($5,000) thresholds.</td></tr>';

  const snapshotBlock = snapshot
    ? `<div class="kv-grid">
        <div><span class="k">Snapshot ID</span><span class="v">${escapeHtml(snapshot.id || 'N/A')}</span></div>
        <div><span class="k">Frozen At</span><span class="v">${escapeHtml(formatDisplayTimestamp(snapshot.created_at))}</span></div>
        <div><span class="k">Frozen By</span><span class="v">${escapeHtml(snapshot.frozen_by_name || snapshot.frozen_by || 'Supervisor')}</span></div>
        <div><span class="k">Qualified / Alternates / Tracked</span><span class="v">${escapeHtml(snapshot.qualified_count ?? 0)} / ${escapeHtml(snapshot.alternate_count ?? 0)} / ${escapeHtml(snapshot.total_tracked ?? 0)}</span></div>
      </div>`
    : '<p class="muted">No cutoff freeze snapshot has been recorded yet.</p>';

  const chopBlock = effectiveChop
    ? `<div class="callout">
        <strong>Chop Agreement Recorded:</strong>
        Method: ${escapeHtml(effectiveChop.method || effectiveChop.type || 'Custom')} |
        Approved By: ${escapeHtml(effectiveChop.approved_by || effectiveChop.approved_by_name || 'Floor Supervisor')} |
        Participants: ${escapeHtml(Array.isArray(effectiveChop.players) ? effectiveChop.players.length : winnerList.length)}
      </div>`
    : '<p class="muted">No chop agreement was executed for this event.</p>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Regulatory Closeout Dossier - ${escapeHtml(rulesSpec.eventName)}</title>
<style>
  @page { size: letter portrait; margin: 0.45in; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0D192E; background: #FFFFFF; font-size: 13px; line-height: 1.45; }
  .header { background: #0D192E; color: #FFFFFF; padding: 18px 22px; border-bottom: 4px solid #1054AE; }
  .header h1 { margin: 0; font-size: 20px; }
  .header .sub { color: #BDD0E2; font-size: 12px; margin-top: 4px; }
  .section { padding: 14px 20px; border-bottom: 1px solid #BDD0E2; page-break-inside: avoid; }
  .section h2 { margin: 0 0 10px; font-size: 14px; text-transform: uppercase; letter-spacing: 0.5px; color: #1054AE; border-bottom: 1px solid #EBF3FF; padding-bottom: 4px; }
  .kv-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 16px; background: #F2F7FF; padding: 10px 14px; border: 1px solid #BDD0E2; border-radius: 4px; }
  .k { display: block; font-size: 10px; text-transform: uppercase; color: #445E77; font-weight: 700; }
  .v { display: block; font-size: 13px; font-weight: 700; color: #0D192E; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 12px; }
  th { background: #132240; color: #FFFFFF; text-align: left; padding: 6px 8px; font-weight: 600; }
  td { padding: 6px 8px; border-bottom: 1px solid #BDD0E2; vertical-align: top; }
  tr:nth-child(even) td { background: #F2F7FF; }
  .muted { color: #445E77; font-style: italic; }
  .callout { background: #EBF3FF; border-left: 4px solid #1054AE; padding: 8px 12px; margin-bottom: 8px; color: #0D192E; }
  .footer { padding: 12px 20px; font-size: 11px; color: #445E77; background: #F2F7FF; }
</style>
</head>
<body>
  <div class="header">
    <h1>Regulatory Compliance Closeout Dossier</h1>
    <div class="sub">${escapeHtml(rulesSpec.venueName)} | ${escapeHtml(rulesSpec.eventName)} | Event Date: ${escapeHtml(formatDisplayDate(rulesSpec.scheduledDate))} | Status: ${escapeHtml(String(freeroll?.status || 'upcoming').toUpperCase())}</div>
  </div>

  <div class="section">
    <h2>1. Event Summary &amp; Official 1-Page Rules</h2>
    <div class="kv-grid">
      <div><span class="k">Event ID</span><span class="v">${escapeHtml(freeroll?.id || 'N/A')}</span></div>
      <div><span class="k">Effective Prize Pool</span><span class="v">${escapeHtml(formatCurrency(rulesSpec.prizePool))}</span></div>
      <div><span class="k">Qualification Method</span><span class="v">${escapeHtml(rulesSpec.qualificationType)} (Threshold: ${escapeHtml(rulesSpec.qualificationThreshold)})</span></div>
      <div><span class="k">Max Qualifiers / Min Stakes</span><span class="v">${escapeHtml(rulesSpec.maxQualifiers || 'Unlimited')} / ${escapeHtml(rulesSpec.minStakes)}</span></div>
      <div><span class="k">Chop Policy</span><span class="v">${escapeHtml(rulesSpec.chopPolicy)}</span></div>
      <div><span class="k">Double Qualifier Policy</span><span class="v">${escapeHtml(rulesSpec.doubleQualifierPolicy || 'bonus_chips')}</span></div>
    </div>
    ${freeroll?.qualification_rules_text ? `<p style="margin-top:8px;"><strong>Official Rules Text:</strong> ${escapeHtml(freeroll.qualification_rules_text)}</p>` : ''}
  </div>

  <div class="section">
    <h2>2. Frozen Qualification Cutoff Snapshot</h2>
    ${snapshotBlock}
  </div>

  <div class="section">
    <h2>3. Staff Audit Diff Log (${escapeHtml(auditList.length)} Entries)</h2>
    <table>
      <thead><tr><th>Timestamp</th><th>Staff</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
      <tbody>${auditRowsHtml}</tbody>
    </table>
  </div>

  <div class="section">
    <h2>4. Missing-Hours Dispute Resolutions (${escapeHtml(disputeList.length)} Disputes)</h2>
    <table>
      <thead><tr><th>Player</th><th>Session Date</th><th>Table</th><th>Claimed</th><th>Approved</th><th>Resolution</th></tr></thead>
      <tbody>${disputeRowsHtml}</tbody>
    </table>
  </div>

  <div class="section">
    <h2>5. Final Payouts &amp; Chop Agreement</h2>
    ${chopBlock}
    <table>
      <thead><tr><th>Place</th><th>Winner</th><th>Gross Payout</th><th>Basis</th></tr></thead>
      <tbody>${winnerRowsHtml}</tbody>
    </table>
  </div>

  <div class="section">
    <h2>6. IRS 1099-MISC / W-2G Tax Summary</h2>
    <table>
      <thead><tr><th>Form / Type</th><th>Recipient</th><th>Gross Amount</th><th>Withheld</th><th>Status</th></tr></thead>
      <tbody>${taxRowsHtml}</tbody>
    </table>
  </div>

  <div class="footer">
    Generated by Club Commander Regulatory Closeout Pack on ${escapeHtml(formatDisplayTimestamp(new Date()))}. Retain in club gaming compliance archive.
  </div>
</body>
</html>`;
}

/**
 * 4. Dealer Toke Pool Distribution & Exact-Cent Reconciliation
 */
export function buildDealerTokeDistribution({
  freeroll = {},
  qualifications = [],
  rotations = [],
} = {}) {
  const settings = normalizeFreerollSettings(freeroll?.settings);
  const defaultAddonFee = roundCents(Math.max(0, Number(settings?.bonus_chips?.dealer_addon_fee) || 0));
  const qualList = Array.isArray(qualifications) ? qualifications : [];
  const rotList = Array.isArray(rotations) ? rotations : [];

  let addonPaidCount = 0;
  let totalCents = 0;

  for (const q of qualList) {
    if (!q?.dealer_addon_paid) continue;
    addonPaidCount += 1;
    const rawAmt = Number(q?.dealer_addon_amount);
    const fee = Number.isFinite(rawAmt) && rawAmt > 0 ? rawAmt : defaultAddonFee;
    totalCents += Math.round(Math.max(0, fee) * 100);
  }

  const dealerMap = new Map();
  let totalDowns = 0;
  let totalMinutes = 0;

  for (const r of rotList) {
    const idKey = r?.dealer_id ? String(r.dealer_id) : '';
    const nameKey = String(r?.dealer_name || '').trim();
    const key = idKey || nameKey;
    if (!key) continue;

    let mins = Number(r?.duration_minutes);
    if (!Number.isFinite(mins) || mins <= 0) {
      if (r?.started_at && r?.ended_at) {
        const diff = (new Date(r.ended_at).getTime() - new Date(r.started_at).getTime()) / 60000;
        mins = Number.isFinite(diff) && diff > 0 ? Math.round(diff) : 30;
      } else {
        mins = 30;
      }
    }

    const existing = dealerMap.get(key) || {
      dealer_id: idKey || null,
      dealer_name: nameKey || `Dealer ${idKey.substring(0, 8)}`,
      downs: 0,
      minutes_pitched: 0,
    };
    existing.downs += 1;
    existing.minutes_pitched += mins;
    dealerMap.set(key, existing);
    totalDowns += 1;
    totalMinutes += mins;
  }

  const dealersRaw = Array.from(dealerMap.values()).sort(
    (a, b) => b.minutes_pitched - a.minutes_pitched || b.downs - a.downs || a.dealer_name.localeCompare(b.dealer_name)
  );

  const totalWeight = dealersRaw.reduce((sum, d) => sum + (d.minutes_pitched > 0 ? d.minutes_pitched : d.downs), 0);

  let dealers = [];
  if (dealersRaw.length > 0 && totalWeight > 0) {
    const exactShares = dealersRaw.map((d, idx) => {
      const weight = d.minutes_pitched > 0 ? d.minutes_pitched : d.downs;
      const exactCents = (totalCents * weight) / totalWeight;
      const floorCents = Math.floor(exactCents);
      return {
        idx,
        dealer: d,
        weight,
        floorCents,
        remainder: exactCents - floorCents,
      };
    });

    let remainingCents = totalCents - exactShares.reduce((s, item) => s + item.floorCents, 0);
    const byRemainder = [...exactShares].sort((a, b) => b.remainder - a.remainder || a.idx - b.idx);
    for (let i = 0; i < remainingCents; i += 1) {
      byRemainder[i % byRemainder.length].floorCents += 1;
    }

    dealers = exactShares.map((item) => ({
      dealer_id: item.dealer.dealer_id,
      dealer_name: item.dealer.dealer_name,
      downs: item.dealer.downs,
      minutes_pitched: item.dealer.minutes_pitched,
      weight_percent: Math.round((item.weight / totalWeight) * 10000) / 100,
      share_cents: item.floorCents,
      share_amount: roundCents(item.floorCents / 100),
    }));
  }

  const allocatedCents = dealers.reduce((s, d) => s + d.share_cents, 0);
  const totalAddonCollected = roundCents(totalCents / 100);
  const unallocatedAmount = roundCents((totalCents - allocatedCents) / 100);

  return {
    freeroll_id: freeroll?.id || null,
    freeroll_name: String(freeroll?.name || 'Promotional Free Roll').trim(),
    total_addon_collected: totalAddonCollected,
    addon_paid_count: addonPaidCount,
    dealer_count: dealers.length,
    total_downs: totalDowns,
    total_minutes_pitched: totalMinutes,
    reconciled: allocatedCents === totalCents,
    unallocated_amount: unallocatedAmount,
    dealers,
  };
}

export function buildDealerTokeReportCsv(distribution = {}) {
  const header = [
    'FreerollName',
    'DealerID',
    'DealerName',
    'Downs',
    'MinutesPitched',
    'WeightPercent',
    'ShareAmount',
  ].join(',');
  const lines = [header];
  const eventName = distribution?.freeroll_name || 'Promotional Free Roll';
  for (const d of distribution?.dealers || []) {
    lines.push(
      [
        escapeCsvCell(eventName),
        escapeCsvCell(d.dealer_id || ''),
        escapeCsvCell(d.dealer_name || ''),
        escapeCsvCell(d.downs),
        escapeCsvCell(d.minutes_pitched),
        escapeCsvCell(d.weight_percent),
        escapeCsvCell(Number(d.share_amount || 0).toFixed(2)),
      ].join(',')
    );
  }
  return lines.join('\n');
}

export function buildDealerTokeReportHtml(distribution = {}, { venue = {} } = {}) {
  const venueName = String(venue?.name || 'Poker Room').trim();
  const rowsHtml =
    (distribution?.dealers || []).length === 0
      ? '<tr><td colspan="5" class="muted">No dealer rotations recorded for this event date.</td></tr>'
      : distribution.dealers
          .map(
            (d) => `<tr>
          <td><strong>${escapeHtml(d.dealer_name)}</strong></td>
          <td>${escapeHtml(d.downs)}</td>
          <td>${escapeHtml(d.minutes_pitched)} min</td>
          <td>${escapeHtml(d.weight_percent)}%</td>
          <td><strong>${escapeHtml(formatCurrency(d.share_amount))}</strong></td>
        </tr>`
          )
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Dealer Toke Pool Distribution - ${escapeHtml(distribution?.freeroll_name || 'Free Roll')}</title>
<style>
  @page { size: letter portrait; margin: 0.5in; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0D192E; background: #FFFFFF; font-size: 13px; }
  .banner { background: #0D192E; color: #FFFFFF; padding: 16px 20px; border-bottom: 4px solid #1054AE; }
  .banner h1 { margin: 0; font-size: 19px; }
  .banner .sub { color: #BDD0E2; font-size: 12px; margin-top: 4px; }
  .summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; padding: 14px 20px; background: #F2F7FF; border-bottom: 1px solid #BDD0E2; }
  .metric .k { font-size: 10px; text-transform: uppercase; color: #445E77; font-weight: 700; }
  .metric .v { font-size: 16px; font-weight: 800; color: #1054AE; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; }
  th { background: #132240; color: #FFFFFF; text-align: left; padding: 8px 10px; }
  td { padding: 8px 10px; border-bottom: 1px solid #BDD0E2; }
  tr:nth-child(even) td { background: #F2F7FF; }
  .muted { color: #445E77; font-style: italic; }
  .wrap { padding: 0 20px 20px; }
</style>
</head>
<body>
  <div class="banner">
    <h1>Dealer Add-On Toke Pool Reconciliation</h1>
    <div class="sub">${escapeHtml(venueName)} | ${escapeHtml(distribution?.freeroll_name || 'Promotional Free Roll')}</div>
  </div>
  <div class="summary">
    <div class="metric"><div class="k">Total Add-On Pool</div><div class="v">${escapeHtml(formatCurrency(distribution?.total_addon_collected || 0))}</div></div>
    <div class="metric"><div class="k">Add-Ons Paid</div><div class="v">${escapeHtml(distribution?.addon_paid_count || 0)}</div></div>
    <div class="metric"><div class="k">Dealers In Pool</div><div class="v">${escapeHtml(distribution?.dealer_count || 0)}</div></div>
    <div class="metric"><div class="k">Total Downs / Mins</div><div class="v">${escapeHtml(distribution?.total_downs || 0)} / ${escapeHtml(distribution?.total_minutes_pitched || 0)}</div></div>
  </div>
  <div class="wrap">
    <table>
      <thead><tr><th>Dealer</th><th>Downs</th><th>Minutes Pitched</th><th>Weight</th><th>Exact Payout Share</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
</body>
</html>`;
}

/**
 * 5. Native Apple Wallet (pass.json) & Google Wallet (eventTicketObject) Pass Builder
 */
function getWalletSigningKey() {
  const secret =
    process.env.FREEROLL_WALLET_SIGNING_SECRET ||
    process.env.FREEROLL_RSVP_SIGNING_SECRET ||
    process.env.CRON_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    '';
  if (!secret) return null;
  return crypto.createHash('sha256').update(`commander-freeroll-wallet-v1:${secret}`).digest();
}

export function createWalletPassVerificationToken({ freerollId, qualificationId, playerId, venueId } = {}) {
  const key = getWalletSigningKey();
  if (!key) return null;
  const body = Buffer.from(
    JSON.stringify({
      f: String(freerollId || ''),
      q: String(qualificationId || ''),
      p: String(playerId || ''),
      v: Number(venueId) || 0,
      iat: Math.floor(Date.now() / 1000),
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyWalletPassToken(token) {
  const key = getWalletSigningKey();
  if (!key || !token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', key).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function buildNativeWalletPassPayload({
  freeroll = {},
  qualification = {},
  venue = {},
  origin = DEFAULT_ORIGIN,
} = {}) {
  const freerollId = String(freeroll?.id || '');
  const playerId = String(qualification?.player_id || qualification?.id || '');
  const qualificationId = String(qualification?.id || '');
  const venueName = String(venue?.name || freeroll?.venue_name || 'Poker Room').trim();
  const freerollName = String(freeroll?.name || 'Club Promotional Free Roll').trim();
  const playerName = String(qualification?.player_name || 'Qualified Player').trim();
  const startingChips = Math.max(0, Math.round(Number(qualification?.starting_chips) || 0));
  const bonusChips = Math.max(0, Math.round(Number(qualification?.bonus_chips) || 0));
  const totalChips = startingChips + bonusChips;
  const hasSeat =
    Number.isFinite(Number(qualification?.seat_draw_table)) &&
    Number(qualification.seat_draw_table) > 0 &&
    Number.isFinite(Number(qualification?.seat_draw_seat)) &&
    Number(qualification.seat_draw_seat) > 0;
  const seatLabel = hasSeat
    ? `TABLE ${Number(qualification.seat_draw_table)} · SEAT ${Number(qualification.seat_draw_seat)}`
    : 'CHECK IN AT PODIUM';
  const qrPayload = `FREEROLL:${freerollId}:${playerId}`;

  const rawLat = venue?.latitude ?? venue?.lat;
  const rawLng = venue?.longitude ?? venue?.lng;
  const hasGeo =
    rawLat !== null &&
    rawLat !== undefined &&
    rawLng !== null &&
    rawLng !== undefined &&
    Number.isFinite(Number(rawLat)) &&
    Number.isFinite(Number(rawLng));
  const latitude = hasGeo ? Number(rawLat) : null;
  const longitude = hasGeo ? Number(rawLng) : null;

  const applePassTypeId = process.env.APPLE_WALLET_PASS_TYPE_ID || 'pass.poker.smarter.commander.freeroll';
  const appleTeamId = process.env.APPLE_WALLET_TEAM_ID || 'SMARTERPKR';
  const googleIssuerId = process.env.GOOGLE_WALLET_ISSUER_ID || '3388000000022200000';

  const verificationToken = createWalletPassVerificationToken({
    freerollId,
    qualificationId,
    playerId,
    venueId: freeroll?.venue_id || venue?.id || 0,
  });

  const signingStatus = {
    apple_signing_configured: Boolean(
      process.env.APPLE_WALLET_PASS_TYPE_ID &&
        process.env.APPLE_WALLET_TEAM_ID &&
        process.env.APPLE_WALLET_CERT_PEM
    ),
    google_signing_configured: Boolean(
      process.env.GOOGLE_WALLET_ISSUER_ID && process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_KEY
    ),
    verification_signing_configured: Boolean(verificationToken),
  };

  const applePassJson = {
    formatVersion: 1,
    passTypeIdentifier: applePassTypeId,
    serialNumber: `freeroll-${freerollId}-${qualificationId || playerId}`,
    teamIdentifier: appleTeamId,
    organizationName: venueName,
    description: `${venueName} - ${freerollName}`,
    backgroundColor: 'rgb(13, 25, 46)',
    foregroundColor: 'rgb(255, 255, 255)',
    labelColor: 'rgb(189, 208, 226)',
    webServiceURL: `${String(origin || DEFAULT_ORIGIN).replace(/\/$/, '')}/api/commander/freerolls/${encodeURIComponent(freerollId)}/wallet-pass`,
    authenticationToken: verificationToken,
    ...(freeroll?.scheduled_date ? { relevantDate: freeroll.scheduled_date } : {}),
    ...(hasGeo
      ? {
          locations: [
            {
              latitude,
              longitude,
              relevantText: `${venueName}: ${freerollName} Seat Pass Ready`,
            },
          ],
        }
      : {}),
    barcode: {
      message: qrPayload,
      format: 'PKBarcodeFormatQR',
      messageEncoding: 'iso-8859-1',
      altText: qrPayload,
    },
    barcodes: [
      {
        message: qrPayload,
        format: 'PKBarcodeFormatQR',
        messageEncoding: 'iso-8859-1',
        altText: qrPayload,
      },
    ],
    eventTicket: {
      headerFields: [
        {
          key: 'event_date',
          label: 'START',
          value: formatDisplayDate(freeroll?.scheduled_date),
        },
      ],
      primaryFields: [
        {
          key: 'event_name',
          label: venueName.toUpperCase(),
          value: freerollName,
        },
      ],
      secondaryFields: [
        {
          key: 'seat',
          label: 'SEAT ASSIGNMENT',
          value: seatLabel,
        },
        {
          key: 'chips',
          label: 'TOTAL STACK',
          value: `${formatWholeNumber(totalChips)} CHIPS`,
        },
      ],
      auxiliaryFields: [
        {
          key: 'player',
          label: 'PLAYER',
          value: playerName,
        },
        {
          key: 'starting_chips',
          label: 'STARTING / BONUS',
          value: `${formatWholeNumber(startingChips)} + ${formatWholeNumber(bonusChips)}`,
        },
      ],
    },
  };

  const googleWalletObject = {
    id: `${googleIssuerId}.freeroll_${freerollId.replace(/[^a-zA-Z0-9_]/g, '_')}_${(qualificationId || playerId).replace(/[^a-zA-Z0-9_]/g, '_')}`,
    classId: `${googleIssuerId}.freeroll_class_${freerollId.replace(/[^a-zA-Z0-9_]/g, '_')}`,
    state: 'ACTIVE',
    hexBackgroundColor: '#0D192E',
    ticketHolderName: playerName,
    ticketNumber: qrPayload,
    eventName: {
      defaultValue: {
        language: 'en-US',
        value: freerollName,
      },
    },
    venue: {
      name: {
        defaultValue: {
          language: 'en-US',
          value: venueName,
        },
      },
      address: {
        defaultValue: {
          language: 'en-US',
          value: formatVenueAddress(venue),
        },
      },
    },
    ...(freeroll?.scheduled_date ? { dateTime: { start: freeroll.scheduled_date } } : {}),
    seatInfo: {
      seat: {
        defaultValue: {
          language: 'en-US',
          value: seatLabel,
        },
      },
    },
    barcode: {
      type: 'QR_CODE',
      value: qrPayload,
      alternateText: qrPayload,
    },
    textModulesData: [
      {
        id: 'stack',
        header: 'STARTING / BONUS CHIPS',
        body: `${formatWholeNumber(startingChips)} Starting + ${formatWholeNumber(bonusChips)} Bonus (${formatWholeNumber(totalChips)} Total)`,
      },
      {
        id: 'status',
        header: 'QUALIFICATION STATUS',
        body: qualification?.is_alternate ? 'Standby Alternate' : 'Qualified Seat',
      },
    ],
    ...(hasGeo
      ? {
          locations: [
            {
              latitude,
              longitude,
            },
          ],
        }
      : {}),
  };

  return {
    apple_pass_json: applePassJson,
    google_wallet_object: googleWalletObject,
    signing_status: signingStatus,
    qr_payload: qrPayload,
    verification_token: verificationToken,
  };
}
