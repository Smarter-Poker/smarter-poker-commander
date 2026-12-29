/**
 * IRS IRIS XML E-Filing (Form W-2G & Form 1099-MISC >= $600) &
 * Form 8027 / GITCA Dealer Toke Reporting (P5-14)
 *
 * Pure XML & CSV compliance generators. Never logs or retains plaintext TINs.
 */

export const FORM_1099_MISC_THRESHOLD_USD = 600;
export const FORM_8027_TIP_ALLOCATION_RATE = 0.08;

/**
 * Escapes XML special characters and strips illegal XML 1.0 control characters.
 *
 * @param {any} value
 * @returns {string}
 */
export function escapeXml(value) {
  return String(value == null ? '' : value)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** @param {any} v @param {number} [maxLen] */
function digitsOnly(v, maxLen = 9) {
  return String(v || '').replace(/\D+/g, '').slice(0, maxLen);
}

/** @param {any} v */
function moneyStr(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0.00';
  return (Math.round(n * 100) / 100).toFixed(2);
}

/** @param {any} v @param {number} fallbackYear */
function isoDate(v, fallbackYear) {
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return `${fallbackYear}-01-01`;
}

/** @param {Record<string, any>} [payer] */
function buildPayerBlock(payer = {}) {
  const ein = digitsOnly(payer.ein || payer.tin, 9);
  return [
    '    <IssuerDetail>',
    `      <TIN>${escapeXml(ein)}</TIN>`,
    `      <BusinessNameLine1Txt>${escapeXml(payer.name || 'Poker Room')}</BusinessNameLine1Txt>`,
    '      <USAddress>',
    `        <AddressLine1Txt>${escapeXml(payer.address || '')}</AddressLine1Txt>`,
    `        <CityNm>${escapeXml(payer.city || '')}</CityNm>`,
    `        <StateAbbreviationCd>${escapeXml(String(payer.state || '').toUpperCase().slice(0, 2))}</StateAbbreviationCd>`,
    `        <ZIPCd>${escapeXml(digitsOnly(payer.zip, 9))}</ZIPCd>`,
    '      </USAddress>',
    '    </IssuerDetail>',
  ].join('\n');
}

/**
 * Generates an IRS IRIS Intake XML payload for Form W-2G (Certain Gambling Winnings).
 *
 * @param {{ taxYear: number, transmitter?: Record<string, any>, payer: Record<string, any>, records: Array<Record<string, any>> }} params
 */
export function generateIrsIrisW2gXml({ taxYear, transmitter = {}, payer = {}, records = [] }) {
  const year = Number(taxYear) || new Date().getFullYear();
  const list = Array.isArray(records) ? records : [];
  const submissionId = escapeXml(transmitter.submissionId || `IRIS-W2G-${year}-${Date.now()}`);
  const tcc = escapeXml(transmitter.tcc || 'DG000');

  const formXml = list.map((r, idx) => {
    const tin = digitsOnly(r.recipientTin, 9);
    const gross = moneyStr(r.grossAmount);
    const net = moneyStr(r.netAmount ?? r.grossAmount);
    const fedWh = moneyStr(r.federalWithholding ?? r.withholdingAmount ?? 0);
    const stateWh = moneyStr(r.stateWithholding ?? 0);
    const wonDate = isoDate(r.eventDate, year);
    const wagerType = r.wagerType || 'Poker Tournament';
    const txnId = r.transactionId || r.id || `W2G-${idx + 1}`;

    return [
      `    <FormW2G recordId="${escapeXml(txnId)}">`,
      `      <TaxYr>${year}</TaxYr>`,
      '      <RecipientDetail>',
      `        <TIN>${escapeXml(tin)}</TIN>`,
      `        <PersonFullNm>${escapeXml(r.recipientName || 'Unknown Recipient')}</PersonFullNm>`,
      '        <USAddress>',
      `          <AddressLine1Txt>${escapeXml(r.recipientAddress || '')}</AddressLine1Txt>`,
      `          <CityNm>${escapeXml(r.recipientCity || '')}</CityNm>`,
      `          <StateAbbreviationCd>${escapeXml(String(r.recipientState || '').toUpperCase().slice(0, 2))}</StateAbbreviationCd>`,
      `          <ZIPCd>${escapeXml(digitsOnly(r.recipientZip, 9))}</ZIPCd>`,
      '        </USAddress>',
      '      </RecipientDetail>',
      `      <ReportableWinningsAmt>${gross}</ReportableWinningsAmt>`,
      `      <NetWinningsAmt>${net}</NetWinningsAmt>`,
      `      <DateWonDt>${escapeXml(wonDate)}</DateWonDt>`,
      `      <WagerTypeDesc>${escapeXml(wagerType)}</WagerTypeDesc>`,
      `      <FederalIncomeTaxWithheldAmt>${fedWh}</FederalIncomeTaxWithheldAmt>`,
      `      <StateIncomeTaxWithheldAmt>${stateWh}</StateIncomeTaxWithheldAmt>`,
      `      <TransactionDesc>${escapeXml(r.transactionDesc || 'Tournament Payout')}</TransactionDesc>`,
      '    </FormW2G>',
    ].join('\n');
  }).join('\n');

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<IRIntakeTransmission xmlns="urn:us:gov:treasury:irs:ir" schemaVersion="2026v1.0">',
    '  <TransmissionHeader>',
    `    <SubmissionId>${submissionId}</SubmissionId>`,
    `    <TransmitterControlCd>${tcc}</TransmitterControlCd>`,
    `    <TaxYr>${year}</TaxYr>`,
    '    <FormTypeCd>W-2G</FormTypeCd>',
    `    <TotalFormCnt>${list.length}</TotalFormCnt>`,
    '  </TransmissionHeader>',
    '  <Submission>',
    buildPayerBlock(payer),
    formXml,
    '  </Submission>',
    '</IRIntakeTransmission>',
  ].join('\n');

  return {
    formType: 'FormW2G',
    taxYear: year,
    recordCount: list.length,
    totalReportableUsd: Math.round(list.reduce((s, r) => s + (Number(r.grossAmount) || 0), 0) * 100) / 100,
    totalWithheldUsd: Math.round(list.reduce((s, r) => s + (Number(r.federalWithholding ?? r.withholdingAmount) || 0), 0) * 100) / 100,
    xml,
  };
}

/**
 * Generates an IRS IRIS Intake XML payload for Form 1099-MISC (Box 3 Other Income)
 * for promotional, high-hand, and freeroll prizes >= $600.
 *
 * @param {{ taxYear: number, transmitter?: Record<string, any>, payer: Record<string, any>, records: Array<Record<string, any>> }} params
 */
export function generateIrsIris1099MiscXml({ taxYear, transmitter = {}, payer = {}, records = [] }) {
  const year = Number(taxYear) || new Date().getFullYear();
  const eligible = (Array.isArray(records) ? records : [])
    .filter((r) => (Number(r?.grossAmount ?? r?.amount) || 0) >= FORM_1099_MISC_THRESHOLD_USD);
  const submissionId = escapeXml(transmitter.submissionId || `IRIS-1099MISC-${year}-${Date.now()}`);
  const tcc = escapeXml(transmitter.tcc || 'DG000');

  const formXml = eligible.map((r, idx) => {
    const tin = digitsOnly(r.recipientTin, 9);
    const otherIncome = moneyStr(r.grossAmount ?? r.amount);
    const fedWh = moneyStr(r.federalWithholding ?? r.withholdingAmount ?? 0);
    const txnId = r.transactionId || r.id || `1099MISC-${idx + 1}`;

    return [
      `    <Form1099MISC recordId="${escapeXml(txnId)}">`,
      `      <TaxYr>${year}</TaxYr>`,
      '      <RecipientDetail>',
      `        <TIN>${escapeXml(tin)}</TIN>`,
      `        <PersonFullNm>${escapeXml(r.recipientName || 'Unknown Recipient')}</PersonFullNm>`,
      '        <USAddress>',
      `          <AddressLine1Txt>${escapeXml(r.recipientAddress || '')}</AddressLine1Txt>`,
      `          <CityNm>${escapeXml(r.recipientCity || '')}</CityNm>`,
      `          <StateAbbreviationCd>${escapeXml(String(r.recipientState || '').toUpperCase().slice(0, 2))}</StateAbbreviationCd>`,
      `          <ZIPCd>${escapeXml(digitsOnly(r.recipientZip, 9))}</ZIPCd>`,
      '        </USAddress>',
      '      </RecipientDetail>',
      `      <OtherIncomeAmt>${otherIncome}</OtherIncomeAmt>`,
      `      <FederalIncomeTaxWithheldAmt>${fedWh}</FederalIncomeTaxWithheldAmt>`,
      `      <PrizeCategoryDesc>${escapeXml(r.prizeCategory || r.eventType || 'Promotional / High-Hand / Freeroll Prize')}</PrizeCategoryDesc>`,
      '    </Form1099MISC>',
    ].join('\n');
  }).join('\n');

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<IRIntakeTransmission xmlns="urn:us:gov:treasury:irs:ir" schemaVersion="2026v1.0">',
    '  <TransmissionHeader>',
    `    <SubmissionId>${submissionId}</SubmissionId>`,
    `    <TransmitterControlCd>${tcc}</TransmitterControlCd>`,
    `    <TaxYr>${year}</TaxYr>`,
    '    <FormTypeCd>1099-MISC</FormTypeCd>',
    `    <TotalFormCnt>${eligible.length}</TotalFormCnt>`,
    '  </TransmissionHeader>',
    '  <Submission>',
    buildPayerBlock(payer),
    formXml,
    '  </Submission>',
    '</IRIntakeTransmission>',
  ].join('\n');

  return {
    formType: 'Form1099MISC',
    taxYear: year,
    thresholdUsd: FORM_1099_MISC_THRESHOLD_USD,
    recordCount: eligible.length,
    excludedBelowThreshold: (Array.isArray(records) ? records.length : 0) - eligible.length,
    totalOtherIncomeUsd: Math.round(eligible.reduce((s, r) => s + (Number(r.grossAmount ?? r.amount) || 0), 0) * 100) / 100,
    totalWithheldUsd: Math.round(eligible.reduce((s, r) => s + (Number(r.federalWithholding ?? r.withholdingAmount) || 0), 0) * 100) / 100,
    xml,
  };
}

/**
 * Computes IRS Form 8027 & GITCA (Gaming Industry Tip Compliance Agreement)
 * dealer toke-pool payroll report from dealer toke settlements and rotation hours.
 *
 * @param {{
 *   venue?: Record<string, any>,
 *   periodStart?: string | null,
 *   periodEnd?: string | null,
 *   grossReceipts?: number,
 *   settlements?: Array<Record<string, any>>,
 *   rotations?: Array<Record<string, any>>,
 *   gitcaHourlyRateUsd?: number | null,
 * }} params
 */
export function generateForm8027TokeReport({
  venue = {},
  periodStart,
  periodEnd,
  grossReceipts = 0,
  settlements = [],
  rotations = [],
  gitcaHourlyRateUsd = null,
}) {
  /** @param {any} n */
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  /** @type {Map<string, any>} */
  const dealerMap = new Map();

  /** @param {string} key @param {string} [name] */
  const ensureDealer = (key, name) => {
    if (!dealerMap.has(key)) {
      dealerMap.set(key, {
        dealerId: key,
        dealerName: name || 'Unknown Dealer',
        downsDealt: 0,
        hoursWorked: 0,
        pooledTokesUsd: 0,
        declaredTipsUsd: 0,
        totalReportedTokesUsd: 0,
        gitcaAllocatedTokesUsd: 0,
        effectiveHourlyTokeRate: 0,
        settlementCount: 0,
      });
    }
    return dealerMap.get(key);
  };

  for (const s of Array.isArray(settlements) ? settlements : []) {
    if (!s || typeof s !== 'object') continue;
    const key = String(s.dealer_id || s.staff_id || s.id || 'unknown');
    const row = ensureDealer(key, s.dealer_name);
    const grossUsd = round2((Number(s.gross_amount_cents) || 0) / 100);
    const declaredUsd = round2((Number(s.declared_tips_cents) || 0) / 100);
    const downs = Math.max(0, Number(s.downs_dealt) || 0);
    row.downsDealt += downs;
    row.pooledTokesUsd = round2(row.pooledTokesUsd + grossUsd);
    row.declaredTipsUsd = round2(row.declaredTipsUsd + declaredUsd);
    row.totalReportedTokesUsd = round2(row.pooledTokesUsd + row.declaredTipsUsd);
    row.settlementCount += 1;
  }

  for (const r of Array.isArray(rotations) ? rotations : []) {
    if (!r || typeof r !== 'object') continue;
    const key = String(r.dealer_id || r.staff_id || '');
    if (!key) continue;
    const row = ensureDealer(key, r.dealer_name);
    let hours = Number(r.hours_worked);
    if (!Number.isFinite(hours) || hours <= 0) {
      const startMs = Date.parse(r.started_at || '');
      const endMs = Date.parse(r.ended_at || '');
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        hours = (endMs - startMs) / 3600000;
      } else {
        // Default 30-minute standard poker down
        hours = 0.5;
      }
    }
    row.hoursWorked = round2(row.hoursWorked + hours);
  }

  const dealers = [];
  let totalPooledTokesUsd = 0;
  let totalDeclaredTipsUsd = 0;
  let totalReportedTokesUsd = 0;
  let totalHoursWorked = 0;
  let totalDownsDealt = 0;
  let totalGitcaAllocatedUsd = 0;

  for (const d of dealerMap.values()) {
    // If no explicit rotations logged, estimate 0.5h per down dealt
    if (d.hoursWorked <= 0 && d.downsDealt > 0) {
      d.hoursWorked = round2(d.downsDealt * 0.5);
    }
    d.effectiveHourlyTokeRate = d.hoursWorked > 0 ? round2(d.totalReportedTokesUsd / d.hoursWorked) : 0;
    const rate = Number(gitcaHourlyRateUsd);
    d.gitcaAllocatedTokesUsd = Number.isFinite(rate) && rate > 0
      ? round2(d.hoursWorked * rate)
      : d.totalReportedTokesUsd;

    totalPooledTokesUsd = round2(totalPooledTokesUsd + d.pooledTokesUsd);
    totalDeclaredTipsUsd = round2(totalDeclaredTipsUsd + d.declaredTipsUsd);
    totalReportedTokesUsd = round2(totalReportedTokesUsd + d.totalReportedTokesUsd);
    totalHoursWorked = round2(totalHoursWorked + d.hoursWorked);
    totalDownsDealt += d.downsDealt;
    totalGitcaAllocatedUsd = round2(totalGitcaAllocatedUsd + d.gitcaAllocatedTokesUsd);
    dealers.push(d);
  }

  dealers.sort((a, b) => b.totalReportedTokesUsd - a.totalReportedTokesUsd || a.dealerName.localeCompare(b.dealerName));

  const gross = round2(grossReceipts);
  const eightPctThresholdUsd = round2(gross * FORM_8027_TIP_ALLOCATION_RATE);
  const allocationShortfallUsd = round2(Math.max(0, eightPctThresholdUsd - totalReportedTokesUsd));

  return {
    form: 'Form 8027 / GITCA',
    venue: {
      id: venue.id ?? null,
      name: venue.name || 'Poker Room',
      ein: digitsOnly(venue.ein, 9) || null,
    },
    periodStart: periodStart || null,
    periodEnd: periodEnd || null,
    grossReceiptsUsd: gross,
    eightPctAllocationThresholdUsd: eightPctThresholdUsd,
    totalPooledTokesUsd,
    totalDeclaredTipsUsd,
    totalReportedTokesUsd,
    allocationShortfallUsd,
    meetsEightPctSafeHarbor: allocationShortfallUsd <= 0.01,
    gitcaHourlyRateUsd: Number.isFinite(Number(gitcaHourlyRateUsd)) && Number(gitcaHourlyRateUsd) > 0
      ? round2(gitcaHourlyRateUsd)
      : null,
    totalHoursWorked,
    totalDownsDealt,
    totalGitcaAllocatedUsd,
    overallHourlyTokeRate: totalHoursWorked > 0 ? round2(totalReportedTokesUsd / totalHoursWorked) : 0,
    dealerCount: dealers.length,
    dealers,
  };
}

/** @param {any} v */
function csvCell(v) {
  const s = String(v == null ? '' : v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * Formats a Form 8027 / GITCA report as RFC 4180 CSV for payroll & tax filing.
 *
 * @param {{ dealers?: Array<Record<string, any>> }} report
 */
export function formatForm8027Csv(report) {
  const header = [
    'Dealer ID',
    'Dealer Name',
    'Downs Dealt',
    'Hours Worked',
    'Pooled Tokes (USD)',
    'Declared Tips (USD)',
    'Total Reported Tokes (USD)',
    'Effective Hourly Rate (USD)',
    'GITCA Allocated Tokes (USD)',
  ].join(',');

  const rows = (report?.dealers || []).map((/** @type {Record<string, any>} */ d) => [
    csvCell(d.dealerId),
    csvCell(d.dealerName),
    csvCell(d.downsDealt),
    csvCell(d.hoursWorked.toFixed(2)),
    csvCell(d.pooledTokesUsd.toFixed(2)),
    csvCell(d.declaredTipsUsd.toFixed(2)),
    csvCell(d.totalReportedTokesUsd.toFixed(2)),
    csvCell(d.effectiveHourlyTokeRate.toFixed(2)),
    csvCell(d.gitcaAllocatedTokesUsd.toFixed(2)),
  ].join(','));

  return [header, ...rows].join('\n');
}
