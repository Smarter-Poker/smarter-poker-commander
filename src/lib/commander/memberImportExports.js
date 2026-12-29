/**
 * Member Import Export And Print Utilities (Wave 3).
 *
 * Provides formula-safe pre-flight summary CSV generation, printable Opening
 * Balance Transfer Certificates, and Avery-style 2x4 Welcome QR Badge Sheets.
 */
import { encodeSafeCsvRows } from './csvSafe';

/**
 * Escape a value for safe interpolation into HTML text and attributes.
 *
 * @param {unknown} val
 * @returns {string}
 */
export function escapeHtml(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractItemRow(item) {
  if (!item || typeof item !== 'object') return '';
  const val = item.row ?? item.rowNumber ?? item.rowIndex ?? item.line ?? '';
  return val === null || val === undefined ? '' : String(val);
}

function extractItemName(item) {
  if (!item || typeof item !== 'object') return '';
  if (item.name) return String(item.name);
  if (item.member_name) return String(item.member_name);
  if (item.full_name) return String(item.full_name);
  if (item.memberName) return String(item.memberName);
  if (item.label) return String(item.label);
  const combined = [item.first_name, item.last_name].filter(Boolean).join(' ').trim();
  return combined;
}

function extractItemDetail(item) {
  if (item === null || item === undefined) return '';
  if (typeof item !== 'object') return String(item);
  if (Array.isArray(item.reasons) && item.reasons.length > 0) {
    return item.reasons.map((r) => String(r)).join(', ');
  }
  const val = item.detail
    ?? item.message
    ?? item.reason
    ?? item.error
    ?? item.tier
    ?? item.flag
    ?? item.matchReason
    ?? (item.count !== undefined ? `${item.count} Rows` : undefined)
    ?? item.value
    ?? '';
  return val === null || val === undefined ? '' : String(val);
}

function normalizeComplianceFlagItems(complianceFlags) {
  if (Array.isArray(complianceFlags)) return complianceFlags;
  if (!complianceFlags || typeof complianceFlags !== 'object') return [];
  const out = [];
  const expired = Array.isArray(complianceFlags.expired_ids) ? complianceFlags.expired_ids : [];
  for (const e of expired) {
    out.push({
      row: e?.row,
      name: e?.name || '',
      detail: e?.id_expiry ? `Expired ID (${e.id_expiry})` : 'Expired ID',
    });
  }
  const underage = Array.isArray(complianceFlags.underage) ? complianceFlags.underage : [];
  for (const u of underage) {
    out.push({
      row: u?.row,
      name: u?.name || '',
      detail: `Underage (DOB ${u?.date_of_birth || 'Unknown'}, Minimum ${u?.min_age || complianceFlags.min_age || 18}+)`,
    });
  }
  return out;
}

function normalizeMissingFromFile(missingFromFile) {
  if (Array.isArray(missingFromFile)) {
    return { count: missingFromFile.length, items: missingFromFile };
  }
  if (missingFromFile && typeof missingFromFile === 'object') {
    const sample = Array.isArray(missingFromFile.sample) ? missingFromFile.sample : [];
    const count = Number.isFinite(Number(missingFromFile.count))
      ? Number(missingFromFile.count)
      : sample.length;
    const items = sample.map((m) => ({
      row: '',
      name: m?.name || '',
      detail: [m?.member_number ? `#${m.member_number}` : '', m?.membership_tier || ''].filter(Boolean).join(' '),
    }));
    return { count, items };
  }
  return { count: 0, items: [] };
}

/**
 * Build a formula-safe CSV summarizing pre-flight counts and listing every
 * warning and error row.
 *
 * @param {{
 *   fileName?: string,
 *   mode?: string,
 *   totalRows?: number,
 *   validRows?: number,
 *   errors?: Array<unknown>,
 *   unknownTiers?: Array<unknown>,
 *   nearDuplicates?: Array<unknown>,
 *   screeningFlags?: Array<unknown>,
 *   complianceFlags?: Array<unknown>,
 *   missingFromFile?: Array<unknown>,
 *   openingCompTotal?: number,
 *   openingTimeMinutesTotal?: number
 * }} summary
 * @returns {string}
 */
export function buildPreFlightSummaryCsv({
  fileName = '',
  mode = '',
  totalRows = 0,
  validRows = 0,
  errors = [],
  unknownTiers = [],
  nearDuplicates = [],
  screeningFlags = [],
  complianceFlags = [],
  missingFromFile = [],
  openingCompTotal = 0,
  openingTimeMinutesTotal = 0,
} = {}) {
  const safeErrors = Array.isArray(errors) ? errors : [];
  const safeUnknownTiers = Array.isArray(unknownTiers) ? unknownTiers : [];
  const safeNearDuplicates = Array.isArray(nearDuplicates) ? nearDuplicates : [];
  const safeScreeningFlags = Array.isArray(screeningFlags) ? screeningFlags : [];
  const safeComplianceFlags = normalizeComplianceFlagItems(complianceFlags);
  const normalizedMissing = normalizeMissingFromFile(missingFromFile);
  const safeMissingFromFile = normalizedMissing.items;

  const compTotalNum = Number(openingCompTotal);
  const timeMinutesNum = Number(openingTimeMinutesTotal);

  const rows = [
    ['Pre-Flight Summary', 'Value'],
    ['File Name', fileName || ''],
    ['Import Mode', mode || ''],
    ['Total Rows', Number(totalRows) || 0],
    ['Valid Rows', Number(validRows) || 0],
    ['Errors', safeErrors.length],
    ['Unknown Tiers', safeUnknownTiers.length],
    ['Near Duplicates', safeNearDuplicates.length],
    ['Screening Flags', safeScreeningFlags.length],
    ['Compliance Flags', safeComplianceFlags.length],
    ['Missing From File', normalizedMissing.count],
    ['Opening Comp Total', Number.isFinite(compTotalNum) ? compTotalNum.toFixed(2) : '0.00'],
    ['Opening Time Minutes Total', Number.isFinite(timeMinutesNum) ? timeMinutesNum : 0],
    [''],
    ['Category', 'Row', 'Name', 'Detail'],
  ];

  const sections = [
    ['Error', safeErrors],
    ['Unknown Tier', safeUnknownTiers],
    ['Near Duplicate', safeNearDuplicates],
    ['Screening Flag', safeScreeningFlags],
    ['Compliance Flag', safeComplianceFlags],
    ['Missing From File', safeMissingFromFile],
  ];

  for (let s = 0; s < sections.length; s += 1) {
    const [category, items] = sections[s];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      rows.push([
        category,
        extractItemRow(item),
        extractItemName(item),
        extractItemDetail(item),
      ]);
    }
  }

  return encodeSafeCsvRows(rows);
}

function formatCurrency(value) {
  const n = Number(value);
  const safe = Number.isFinite(n) ? n : 0;
  return `$${safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatMinutesAndHours(minutes) {
  const n = Number(minutes);
  const safeMins = Number.isFinite(n) ? n : 0;
  const hours = (safeMins / 60).toFixed(2);
  return `${safeMins} Minutes (${hours} Hours)`;
}

/**
 * Build a clean printable HTML document for an Opening Balance Transfer Certificate.
 *
 * @param {Record<string, unknown>} cert
 * @returns {string}
 */
export function buildOpeningBalanceCertificateHtml(cert = {}) {
  const venueName = escapeHtml(cert.venueName ?? cert.venue_name ?? 'Poker Room');
  const sessionId = escapeHtml(cert.importSessionId ?? cert.import_session_id ?? cert.sessionId ?? '');
  const fileName = escapeHtml(cert.fileName ?? cert.sourceFileName ?? cert.source_file_name ?? '');
  const fileSha256 = escapeHtml(cert.fileSha256 ?? cert.sourceFileSha256 ?? cert.file_sha256 ?? cert.sha256 ?? '');
  const dateTime = escapeHtml(cert.dateTime ?? cert.timestampIso ?? cert.timestamp ?? cert.createdAt ?? new Date().toISOString());
  const totalRows = escapeHtml(Number(cert.totalRows ?? cert.total_rows ?? 0) || 0);
  const created = escapeHtml(Number(cert.created ?? cert.imported ?? cert.createdCount ?? 0) || 0);
  const updated = escapeHtml(Number(cert.updated ?? cert.updatedCount ?? 0) || 0);
  const compBalance = escapeHtml(formatCurrency(cert.openingCompTotal ?? cert.openingCompDollars ?? cert.totalOpeningCompBalance ?? cert.compTotal ?? 0));
  const timeBalance = escapeHtml(formatMinutesAndHours(cert.openingTimeMinutesTotal ?? cert.openingTimeMinutes ?? cert.totalOpeningTimeMinutes ?? cert.timeMinutesTotal ?? 0));
  const importingManager = escapeHtml(cert.importingManager ?? cert.managerName ?? cert.importedBy ?? '');
  const approverName = escapeHtml(cert.approverName ?? cert.coSignerName ?? '');
  const approverRole = escapeHtml(cert.approverRole ?? cert.coSignerRole ?? '');
  const approverDisplay = approverRole ? `${approverName} (${approverRole})` : approverName;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Opening Balance Transfer Certificate</title>
  <style>
    @page { size: letter portrait; margin: 0.6in; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #111827;
      background: #ffffff;
      margin: 0;
      padding: 24px;
      line-height: 1.45;
    }
    .cert-frame {
      max-width: 720px;
      margin: 0 auto;
      border: 2px solid #1f2937;
      padding: 28px 32px;
    }
    .cert-header {
      border-bottom: 2px solid #1f2937;
      padding-bottom: 14px;
      margin-bottom: 20px;
    }
    .cert-title {
      font-size: 22px;
      font-weight: 700;
      margin: 0 0 4px 0;
      letter-spacing: 0.02em;
    }
    .cert-subtitle {
      font-size: 14px;
      color: #4b5563;
      margin: 0;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 22px;
    }
    th, td {
      text-align: left;
      padding: 8px 10px;
      border-bottom: 1px solid #d1d5db;
      font-size: 13px;
      vertical-align: top;
    }
    th {
      width: 38%;
      color: #374151;
      font-weight: 600;
    }
    td {
      color: #111827;
      word-break: break-word;
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
    }
    .totals-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
      margin-bottom: 24px;
    }
    .total-box {
      border: 1px solid #9ca3af;
      padding: 12px 14px;
      background: #f9fafb;
    }
    .total-label {
      font-size: 12px;
      color: #4b5563;
      font-weight: 600;
      margin-bottom: 4px;
    }
    .total-value {
      font-size: 18px;
      font-weight: 700;
      color: #111827;
    }
    .sig-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 28px;
      margin-top: 36px;
    }
    .sig-block {
      padding-top: 8px;
    }
    .sig-line {
      border-bottom: 1px solid #111827;
      height: 32px;
      margin-bottom: 6px;
    }
    .sig-label {
      font-size: 12px;
      font-weight: 600;
      color: #374151;
    }
    .sig-date {
      border-bottom: 1px solid #6b7280;
      height: 24px;
      margin-top: 14px;
      margin-bottom: 4px;
    }
    @media print {
      body { padding: 0; }
      .cert-frame { border-width: 1.5px; }
    }
  </style>
</head>
<body>
  <div class="cert-frame">
    <div class="cert-header">
      <h1 class="cert-title">Opening Balance Transfer Certificate</h1>
      <p class="cert-subtitle">${venueName}</p>
    </div>

    <table>
      <tbody>
        <tr><th>Venue Name</th><td>${venueName}</td></tr>
        <tr><th>Import Session ID</th><td class="mono">${sessionId}</td></tr>
        <tr><th>Source File Name</th><td>${fileName}</td></tr>
        <tr><th>Source File SHA-256</th><td class="mono">${fileSha256}</td></tr>
        <tr><th>Date And Time</th><td>${dateTime}</td></tr>
        <tr><th>Total Rows</th><td>${totalRows}</td></tr>
        <tr><th>Members Created</th><td>${created}</td></tr>
        <tr><th>Members Updated</th><td>${updated}</td></tr>
        <tr><th>Importing Manager</th><td>${importingManager}</td></tr>
        <tr><th>Co-Signing Approver</th><td>${approverDisplay}</td></tr>
      </tbody>
    </table>

    <div class="totals-grid">
      <div class="total-box">
        <div class="total-label">Total Opening Comp Balance</div>
        <div class="total-value">${compBalance}</div>
      </div>
      <div class="total-box">
        <div class="total-label">Total Opening Time Balance</div>
        <div class="total-value">${timeBalance}</div>
      </div>
    </div>

    <div class="sig-grid">
      <div class="sig-block">
        <div class="sig-line"></div>
        <div class="sig-label">Importing Manager Signature: ${importingManager}</div>
        <div class="sig-date"></div>
        <div class="sig-label">Date</div>
      </div>
      <div class="sig-block">
        <div class="sig-line"></div>
        <div class="sig-label">Co-Signing Approver Signature: ${approverDisplay}</div>
        <div class="sig-date"></div>
        <div class="sig-label">Date</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Open a browser print window for an Opening Balance Transfer Certificate.
 *
 * @param {Record<string, unknown>} cert
 * @returns {Window|null}
 */
export function openOpeningBalanceCertificateWindow(cert) {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
  const html = buildOpeningBalanceCertificateHtml(cert);
  // FA-10: Do NOT pass 'noopener,noreferrer' to window.open - per HTML Living Standard
  // that always returns null even when the tab opens, preventing document.write/print.
  const win = window.open('', '_blank');
  if (!win) return null;
  try { win.opener = null; } catch { /* ignore */ }
  win.document.open();
  win.document.write(html);
  win.document.close();
  if (typeof win.focus === 'function') win.focus();
  if (typeof win.print === 'function') win.print();
  return win;
}

/**
 * Build a 2-column x 4-row printable Avery-style welcome badge sheet HTML
 * for imported members.
 *
 * @param {Array<Record<string, unknown>>} members
 * @param {string} venueName
 * @returns {string}
 */
export function buildQrBadgeSheetHtml(members = [], venueName = '') {
  const safeMembers = Array.isArray(members) ? members : [];
  const escapedVenue = escapeHtml(venueName || 'Poker Room');

  const pages = [];
  const perPage = 8;
  for (let i = 0; i < safeMembers.length; i += perPage) {
    pages.push(safeMembers.slice(i, i + perPage));
  }
  if (pages.length === 0) {
    pages.push([]);
  }

  const pageBlocks = pages.map((pageMembers, pageIdx) => {
    const cards = pageMembers.map((member) => {
      const m = member && typeof member === 'object' ? member : {};
      const fullName = m.name
        ?? m.full_name
        ?? m.memberName
        ?? ([m.first_name, m.last_name].filter(Boolean).join(' ').trim() || 'Member');
      const memberNumber = m.member_number ?? m.memberNumber ?? '';
      const qrToken = m.qr_code ?? m.qrCode ?? m.token ?? '';

      return `
      <div class="badge-card">
        <div class="badge-venue">${escapedVenue}</div>
        <div class="badge-name">${escapeHtml(fullName)}</div>
        <div class="badge-meta">Member Number: ${escapeHtml(memberNumber)}</div>
        <div class="badge-qr-box">
          <div class="badge-qr-label">QR Code Token</div>
          <div class="badge-qr-token">${escapeHtml(qrToken)}</div>
        </div>
        <div class="badge-instructions">Scan At Front Desk Or Claim In Smarter.Poker App</div>
      </div>`;
    }).join('');

    const breakClass = pageIdx < pages.length - 1 ? ' page-break' : '';
    return `<div class="badge-sheet${breakClass}">${cards}</div>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Member Welcome Badge Sheet</title>
  <style>
    @page { size: letter portrait; margin: 0.5in; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #111827;
      background: #ffffff;
      margin: 0;
      padding: 0;
    }
    .badge-sheet {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      grid-template-rows: repeat(4, 2.35in);
      gap: 0.18in;
      width: 7.5in;
      margin: 0 auto;
    }
    .page-break {
      page-break-after: always;
      break-after: page;
    }
    .badge-card {
      border: 1.5px solid #1f2937;
      border-radius: 8px;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      text-align: center;
      overflow: hidden;
    }
    .badge-venue {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #4b5563;
    }
    .badge-name {
      font-size: 18px;
      font-weight: 700;
      color: #111827;
      margin: 4px 0 2px 0;
      word-break: break-word;
    }
    .badge-meta {
      font-size: 12px;
      font-weight: 600;
      color: #374151;
    }
    .badge-qr-box {
      border: 1px dashed #6b7280;
      border-radius: 6px;
      padding: 8px 10px;
      margin: 8px 0;
      background: #f9fafb;
    }
    .badge-qr-label {
      font-size: 10px;
      font-weight: 600;
      color: #4b5563;
      margin-bottom: 2px;
    }
    .badge-qr-token {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 13px;
      font-weight: 700;
      color: #111827;
      word-break: break-all;
    }
    .badge-instructions {
      font-size: 11px;
      font-weight: 600;
      color: #1f2937;
    }
  </style>
</head>
<body>
  ${pageBlocks}
</body>
</html>`;
}

/**
 * Open a browser print window for a Welcome QR Badge Sheet.
 *
 * @param {Array<Record<string, unknown>>} members
 * @param {string} venueName
 * @returns {Window|null}
 */
export function openQrBadgeSheetWindow(members, venueName) {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
  const html = buildQrBadgeSheetHtml(members, venueName);
  // FA-10: Open without 'noopener,noreferrer' so window handle is returned for write/print.
  const win = window.open('', '_blank');
  if (!win) return null;
  try { win.opener = null; } catch { /* ignore */ }
  win.document.open();
  win.document.write(html);
  win.document.close();
  if (typeof win.focus === 'function') win.focus();
  if (typeof win.print === 'function') win.print();
  return win;
}

export default {
  escapeHtml,
  buildPreFlightSummaryCsv,
  buildOpeningBalanceCertificateHtml,
  openOpeningBalanceCertificateWindow,
  buildQrBadgeSheetHtml,
  openQrBadgeSheetWindow,
};
