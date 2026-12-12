/**
 * FinCEN Title 31 CTR Deadline Escalation & BSA E-Filing Batch Export (Round 4 — Item #6)
 *
 * Pure, zero-dependency helpers:
 *  - classifyCtrDeadline(dueDate, filedAt, now, ctx):
 *      Classifies a Currency Transaction Report against the 15-day statutory
 *      filing deadline (31 CFR 1010.306(a)(1)):
 *        * 'filed'          - BSA ID recorded (filedAt truthy)
 *        * 'overdue_day_15' - past due_date (daysUntilDue < 0)
 *        * 'warning_day_12' - Day 12 through Day 15 due date (0 <= daysUntilDue <= 3)
 *        * 'on_track'       - more than 3 days remaining (daysUntilDue > 3)
 *  - buildFincenCtrCsv(filings, venue, options):
 *      Formula-safe RFC 4180 CSV batch worksheet for FinCEN Form 112 filing.
 *  - buildFincenCtrXml(filings, venue, options):
 *      Well-formed FinCEN BSA E-Filing CTR batch XML (<fc2:EFilingBatchXML>).
 */
import { businessDateKey, diffDaysKeys, isDateKey } from './businessDate';
import { escapeCsvCell } from './reportExport';

export const CTR_FILING_WINDOW_DAYS = 15;
export const CTR_WARNING_LEAD_DAYS = 3; // Day 12 of a 15-day filing window (3 days left)

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function resolveTodayKey(now, { timeZone = 'America/Chicago', rolloverHour = 0 } = {}) {
  if (typeof now === 'string' && isDateKey(now.trim())) return now.trim();
  if (now instanceof Date) return businessDateKey(now, timeZone, rolloverHour);
  if (now !== undefined && now !== null) {
    const parsed = new Date(now);
    if (!Number.isNaN(parsed.getTime())) return businessDateKey(parsed, timeZone, rolloverHour);
  }
  return businessDateKey(new Date(), timeZone, rolloverHour);
}

/**
 * Classify a CTR record's deadline escalation state.
 *
 * @param {string|null} dueDate - YYYY-MM-DD due date (business_date + 15 days)
 * @param {string|null} filedAt - ISO timestamp when filed, or null if open
 * @param {string|Date} [now]   - Reference business date key (YYYY-MM-DD) or Date
 * @param {{ timeZone?: string, rolloverHour?: number }} [ctx]
 */
export function classifyCtrDeadline(dueDate, filedAt, now = new Date(), ctx = {}) {
  if (filedAt) {
    return {
      escalation_status: 'filed',
      status: 'filed',
      days_until_due: null,
      days_overdue: 0,
      due_today: false,
      severity: 'none',
    };
  }

  const dueKey = typeof dueDate === 'string' ? dueDate.trim().slice(0, 10) : '';
  const todayKey = resolveTodayKey(now, ctx);
  if (!isDateKey(dueKey) || !isDateKey(todayKey)) {
    return {
      escalation_status: 'on_track',
      status: 'open',
      days_until_due: null,
      days_overdue: 0,
      due_today: false,
      severity: 'none',
    };
  }

  const daysUntilDue = diffDaysKeys(todayKey, dueKey);
  if (!Number.isFinite(daysUntilDue)) {
    return {
      escalation_status: 'on_track',
      status: 'open',
      days_until_due: null,
      days_overdue: 0,
      due_today: false,
      severity: 'none',
    };
  }

  if (daysUntilDue < 0) {
    return {
      escalation_status: 'overdue_day_15',
      status: 'overdue',
      days_until_due: daysUntilDue,
      days_overdue: Math.abs(daysUntilDue),
      due_today: false,
      severity: 'critical',
    };
  }

  if (daysUntilDue <= CTR_WARNING_LEAD_DAYS) {
    return {
      escalation_status: 'warning_day_12',
      status: 'open',
      days_until_due: daysUntilDue,
      days_overdue: 0,
      due_today: daysUntilDue === 0,
      severity: 'warning',
    };
  }

  return {
    escalation_status: 'on_track',
    status: 'open',
    days_until_due: daysUntilDue,
    days_overdue: 0,
    due_today: false,
    severity: 'none',
  };
}

/** Deterministic idempotency marker written into commander_incidents.description. */
export function ctrEscalationTag(filingId, escalationStatus) {
  return `[CTR-ESCALATION:${String(filingId || '').trim()}:${String(escalationStatus || '').trim()}]`;
}

/** Validate a batch of CTR records prior to FinCEN CSV/XML export. */
export function validateCtrBatchFilings(filings = []) {
  const list = Array.isArray(filings) ? filings.filter((f) => f && typeof f === 'object') : [];
  const errors = [];
  let totalCashIn = 0;
  let totalCashOut = 0;

  list.forEach((f, idx) => {
    const label = f.id ? `Filing ${f.id}` : `Row ${idx + 1}`;
    if (!String(f.player_name || '').trim()) {
      errors.push(`${label}: Missing Subject Name`);
    }
    if (!isDateKey(String(f.business_date || '').slice(0, 10))) {
      errors.push(`${label}: Invalid Business Date`);
    }
    const cin = Math.max(0, roundMoney(f.total_cash_in));
    const cout = Math.max(0, roundMoney(f.total_cash_out));
    if (!(cin > 10000 || cout > 10000)) {
      errors.push(`${label}: Neither Cash In Nor Cash Out Exceeds $10,000 CTR Threshold`);
    }
    totalCashIn = roundMoney(totalCashIn + cin);
    totalCashOut = roundMoney(totalCashOut + cout);
  });

  return {
    valid: errors.length === 0,
    errors,
    filingsCount: list.length,
    totalCashIn,
    totalCashOut,
  };
}

/** Escape XML 1.0 text / attribute values and strip forbidden XML control bytes. */
export function escapeXml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Build a formula-safe FinCEN BSA E-Filing CTR batch CSV worksheet.
 */
export function buildFincenCtrCsv(filings = [], venue = {}, options = {}) {
  const list = Array.isArray(filings) ? filings.filter((f) => f && typeof f === 'object') : [];
  const referenceNow = options.now || new Date();
  const ctx = { timeZone: options.timeZone, rolloverHour: options.rolloverHour };
  const venueName = String(venue?.payer_name || venue?.name || 'Gaming Institution').trim();
  const venueEin = String(venue?.payer_ein || venue?.ein || '').trim();
  const venueAddress = String(venue?.address || venue?.payer_address || '').trim();
  const venueCity = String(venue?.city || '').trim();
  const venueState = String(venue?.state || '').trim();
  const venueZip = String(venue?.zip || '').trim();

  const headers = [
    'Filing ID',
    'Filing Type',
    'Business Date',
    'Due Date',
    'Escalation Status',
    'Days Until Due',
    'Filing Institution Name',
    'Filing Institution EIN',
    'Filing Institution Address',
    'Filing Institution City',
    'Filing Institution State',
    'Filing Institution ZIP',
    'Subject Name',
    'Subject Key',
    'Total Cash In USD',
    'Total Cash Out USD',
    'Filing Status',
    'BSA ID',
    'Filed At',
    'Filed By',
    'Notes',
  ];

  const rows = [headers.map(escapeCsvCell).join(',')];

  for (const f of list) {
    const cls = f.escalation_status
      ? { escalation_status: f.escalation_status, days_until_due: f.days_until_due ?? '' }
      : classifyCtrDeadline(f.due_date, f.filed_at, referenceNow, ctx);
    const cin = Math.max(0, roundMoney(f.total_cash_in));
    const cout = Math.max(0, roundMoney(f.total_cash_out));

    rows.push([
      f.id || '',
      'CTRX',
      f.business_date || '',
      f.due_date || '',
      cls.escalation_status || 'on_track',
      cls.days_until_due === null || cls.days_until_due === undefined ? '' : cls.days_until_due,
      venueName,
      venueEin,
      venueAddress,
      venueCity,
      venueState,
      venueZip,
      f.player_name || '',
      f.player_key || '',
      cin.toFixed(2),
      cout.toFixed(2),
      f.filed_at ? 'filed' : (cls.escalation_status === 'overdue_day_15' ? 'overdue' : 'open'),
      f.bsa_id || '',
      f.filed_at || '',
      f.filed_by_name || '',
      f.notes || '',
    ].map(escapeCsvCell).join(','));
  }

  return rows.join('\r\n');
}

function formatFincenDate(dateKey) {
  const clean = String(dateKey || '').trim().slice(0, 10);
  if (!isDateKey(clean)) return '';
  return clean.replace(/-/g, '');
}

/**
 * Build a well-formed FinCEN BSA E-Filing CTR batch XML document.
 * Every field is strictly XML-escaped and numeric totals are rounded to whole
 * dollars for FinCEN amount elements plus exact USD decimal attributes.
 */
export function buildFincenCtrXml(filings = [], venue = {}, options = {}) {
  const list = Array.isArray(filings) ? filings.filter((f) => f && typeof f === 'object') : [];
  const referenceNow = options.now || new Date();
  const ctx = { timeZone: options.timeZone, rolloverHour: options.rolloverHour };
  const generatedAt = options.generatedAt || new Date().toISOString();
  const venueName = String(venue?.payer_name || venue?.name || 'Gaming Institution').trim();
  const venueEin = String(venue?.payer_ein || venue?.ein || '').replace(/[^0-9]/g, '');
  const venueAddress = String(venue?.address || venue?.payer_address || '').trim();
  const venueCity = String(venue?.city || '').trim();
  const venueState = String(venue?.state || '').trim().toUpperCase().slice(0, 2);
  const venueZip = String(venue?.zip || '').trim();

  let seq = 1;
  const nextSeq = () => seq++;
  const totalAmount = list.reduce((sum, f) => {
    const cin = Math.max(0, roundMoney(f.total_cash_in));
    const cout = Math.max(0, roundMoney(f.total_cash_out));
    return roundMoney(sum + cin + cout);
  }, 0);

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<fc2:EFilingBatchXML xmlns:fc2="www.fincen.gov/base" SeqNum="${nextSeq()}" StatusCode="A" TotalAmount="${Math.round(totalAmount)}" PartyCount="${list.length * 2}" ActivityCount="${list.length}" GeneratedAt="${escapeXml(generatedAt)}">`,
    '  <fc2:FormTypeCode>CTRX</fc2:FormTypeCode>',
  ];

  for (const f of list) {
    const cls = f.escalation_status
      ? { escalation_status: f.escalation_status, days_until_due: f.days_until_due ?? null }
      : classifyCtrDeadline(f.due_date, f.filed_at, referenceNow, ctx);
    const cin = Math.max(0, roundMoney(f.total_cash_in));
    const cout = Math.max(0, roundMoney(f.total_cash_out));
    const txDate = formatFincenDate(f.business_date);
    const dueDate = formatFincenDate(f.due_date);

    lines.push(`  <fc2:Activity SeqNum="${nextSeq()}">`);
    lines.push(`    <fc2:FilingDateText>${escapeXml(txDate)}</fc2:FilingDateText>`);
    lines.push(`    <fc2:FilingDueDateText>${escapeXml(dueDate)}</fc2:FilingDueDateText>`);
    lines.push(`    <fc2:EscalationStatusCode>${escapeXml(cls.escalation_status || 'on_track')}</fc2:EscalationStatusCode>`);
    if (f.bsa_id) {
      lines.push(`    <fc2:BSAIdentifier>${escapeXml(f.bsa_id)}</fc2:BSAIdentifier>`);
    }
    lines.push(`    <fc2:ActivityAssociation SeqNum="${nextSeq()}">`);
    lines.push('      <fc2:InitialReportIndicator>Y</fc2:InitialReportIndicator>');
    lines.push('    </fc2:ActivityAssociation>');

    // Filing Institution Party (ActivityPartyTypeCode 30 = Filing Institution)
    lines.push(`    <fc2:Party SeqNum="${nextSeq()}">`);
    lines.push('      <fc2:ActivityPartyTypeCode>30</fc2:ActivityPartyTypeCode>');
    lines.push(`      <fc2:PartyName SeqNum="${nextSeq()}">`);
    lines.push('        <fc2:PartyNameTypeCode>L</fc2:PartyNameTypeCode>');
    lines.push(`        <fc2:RawPartyFullName>${escapeXml(venueName)}</fc2:RawPartyFullName>`);
    lines.push('      </fc2:PartyName>');
    lines.push(`      <fc2:Address SeqNum="${nextSeq()}">`);
    lines.push(`        <fc2:RawStreetAddress1Text>${escapeXml(venueAddress)}</fc2:RawStreetAddress1Text>`);
    lines.push(`        <fc2:RawCityText>${escapeXml(venueCity)}</fc2:RawCityText>`);
    lines.push(`        <fc2:RawStateCodeText>${escapeXml(venueState)}</fc2:RawStateCodeText>`);
    lines.push(`        <fc2:RawZIPCode>${escapeXml(venueZip)}</fc2:RawZIPCode>`);
    lines.push('        <fc2:RawCountryCodeText>US</fc2:RawCountryCodeText>');
    lines.push('      </fc2:Address>');
    if (venueEin) {
      lines.push(`      <fc2:PartyIdentification SeqNum="${nextSeq()}">`);
      lines.push('        <fc2:PartyIdentificationTypeCode>2</fc2:PartyIdentificationTypeCode>');
      lines.push(`        <fc2:PartyIdentificationNumberText>${escapeXml(venueEin)}</fc2:PartyIdentificationNumberText>`);
      lines.push('      </fc2:PartyIdentification>');
    }
    lines.push('    </fc2:Party>');

    // Subject Party (ActivityPartyTypeCode 50 = Person Conducted Transaction On Own Behalf)
    lines.push(`    <fc2:Party SeqNum="${nextSeq()}">`);
    lines.push('      <fc2:ActivityPartyTypeCode>50</fc2:ActivityPartyTypeCode>');
    lines.push(`      <fc2:PartyName SeqNum="${nextSeq()}">`);
    lines.push('        <fc2:PartyNameTypeCode>L</fc2:PartyNameTypeCode>');
    lines.push(`        <fc2:RawPartyFullName>${escapeXml(f.player_name || 'Unknown Subject')}</fc2:RawPartyFullName>`);
    lines.push('      </fc2:PartyName>');
    lines.push(`      <fc2:PartyIdentification SeqNum="${nextSeq()}">`);
    lines.push('        <fc2:PartyIdentificationTypeCode>999</fc2:PartyIdentificationTypeCode>');
    lines.push(`        <fc2:PartyIdentificationNumberText>${escapeXml(f.player_key || f.id || '')}</fc2:PartyIdentificationNumberText>`);
    lines.push('      </fc2:PartyIdentification>');
    lines.push('    </fc2:Party>');

    // Currency Transaction Activity
    lines.push(`    <fc2:CurrencyTransactionActivity SeqNum="${nextSeq()}">`);
    lines.push(`      <fc2:TransactionDateText>${escapeXml(txDate)}</fc2:TransactionDateText>`);
    lines.push(`      <fc2:TotalCashInReceiveAmountText usd="${cin.toFixed(2)}">${Math.round(cin)}</fc2:TotalCashInReceiveAmountText>`);
    lines.push(`      <fc2:TotalCashOutAmountText usd="${cout.toFixed(2)}">${Math.round(cout)}</fc2:TotalCashOutAmountText>`);
    if (f.notes) {
      lines.push(`      <fc2:ActivityNarrativeText>${escapeXml(f.notes)}</fc2:ActivityNarrativeText>`);
    }
    lines.push('    </fc2:CurrencyTransactionActivity>');
    lines.push('  </fc2:Activity>');
  }

  lines.push('</fc2:EFilingBatchXML>');
  return lines.join('\n');
}

export default {
  CTR_FILING_WINDOW_DAYS,
  CTR_WARNING_LEAD_DAYS,
  classifyCtrDeadline,
  ctrEscalationTag,
  validateCtrBatchFilings,
  escapeXml,
  buildFincenCtrCsv,
  buildFincenCtrXml,
};
