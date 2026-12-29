/**
 * Direct FinCEN BSA E-Filing CTR Batch XML (Schema 2.0), IRS FIRE Pub. 1220 (750-char),
 * & IRS Form 5754 Multi-Winner Split-Payout Schedule Builder (Phase 3 - Item #4)
 *
 * Pure deterministic compliance export builders:
 *  1. `buildFincenCtrBatchXml({ venue, filings, transmitter })`
 *     - FinCEN CTR Electronic Filing Batch XML Schema 2.0 (`EFilingBatchXML`, `FormTypeCode` = `CTRX`)
 *     - Whole-dollar integer rounding for `CurrencyTransactionActivity` cash-in/cash-out totals
 *     - Strict XML 1.0 entity escaping + illegal control-character stripping
 *  2. `buildIrsFirePub1220W2gFile({ venue, taxYear, records })`
 *     - Exact 750-character fixed-width IRS FIRE Publication 1220 `T`, `A`, `B`, `C`, and `F` records
 *     - Runtime invariant assertion: every emitted record has `line.length === 750`
 *  3. `buildIrsForm5754SplitSchedule({ tournament, primaryWinner, splits })`
 *     - Multi-winner Form 5754 allocation JSON (penny-exact basis-point allocation + remainder reconciliation)
 *     - Formula-safe CSV export via `escapeCsvCell`
 */
import { csvSafeCell as escapeCsvCell } from './csvSafe';
import { businessDateKey } from './businessDate';

const IRS_FIRE_RECORD_LEN = 750;

/**
 * Strip illegal XML 1.0 control chars and escape `&`, `<`, `>`, `"`, `'`.
 * @param {unknown} raw
 */
export function escapeXmlText(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** @param {unknown} raw */
function digitsOnly(raw) {
  return String(raw ?? '').replace(/\D/g, '');
}

/** @param {unknown} rawDate */
function compactYyyyMmDd(rawDate) {
  const s = String(rawDate ?? '').trim();
  if (/^\d{8}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.replace(/-/g, '');
  const dt = s ? new Date(s) : new Date();
  const key = Number.isFinite(dt.getTime()) ? businessDateKey(dt) : businessDateKey(new Date());
  return String(key || '2026-01-01').replace(/-/g, '');
}

/**
 * @param {unknown} amountUsdOrCents
 * @param {{ isCents?: boolean }} [opts]
 */
function toWholeCtrDollars(amountUsdOrCents, { isCents = false } = {}) {
  const num = Number(amountUsdOrCents);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const dollars = isCents ? num / 100 : num;
  // FinCEN CTR Electronic Filing instructions: round >= .50 up, < .50 down to whole dollars
  return Math.max(0, Math.round(dollars));
}

/**
 * Build FinCEN BSA E-Filing CTR Batch XML 2.0 (`FormTypeCode` = `CTRX`).
 * @param {Record<string, any>} [opts]
 */
export function buildFincenCtrBatchXml({ venue = {}, filings = [], transmitter = {} } = {}) {
  if (!Array.isArray(filings) || filings.length === 0) {
    throw new Error('At Least One CTR Filing Record Is Required To Build FinCEN Batch XML');
  }

  const venueLegalName = String(venue.legal_name || venue.name || 'Club Commander Gaming Venue').trim().slice(0, 150);
  const venueEin = digitsOnly(venue.ein || venue.tax_id || '000000000').padStart(9, '0').slice(0, 9);
  const venueAddress = String(venue.address || '100 Main St').trim().slice(0, 100);
  const venueCity = String(venue.city || 'Austin').trim().slice(0, 50);
  const venueState = String(venue.state || 'TX').trim().toUpperCase().slice(0, 2);
  const venueZip = digitsOnly(venue.zip || '78701').padEnd(5, '0').slice(0, 9);

  const txName = String(transmitter.legal_name || transmitter.name || venueLegalName).trim().slice(0, 150);
  const txEin = digitsOnly(transmitter.ein || venueEin).padStart(9, '0').slice(0, 9);
  const txTcc = String(transmitter.tcc || 'TBSATEST').trim().toUpperCase().slice(0, 8);
  const txPhone = digitsOnly(transmitter.phone || venue.phone || '5125550100').slice(0, 16);

  let seq = 1;
  const nextSeq = () => {
    const current = seq;
    seq += 1;
    return current;
  };

  let batchTotalDollars = 0;
  let totalPartyCount = 0;
  const activityBlocks = [];

  for (let i = 0; i < filings.length; i += 1) {
    const f = filings[i] || {};
    const cashInDollars = f.cash_in_cents !== undefined
      ? toWholeCtrDollars(f.cash_in_cents, { isCents: true })
      : toWholeCtrDollars(f.cash_in_dollars ?? f.rolling_24h_cash_in ?? 0);
    const cashOutDollars = f.cash_out_cents !== undefined
      ? toWholeCtrDollars(f.cash_out_cents, { isCents: true })
      : toWholeCtrDollars(f.cash_out_dollars ?? f.rolling_24h_cash_out ?? 0);

    if (cashInDollars <= 0 && cashOutDollars <= 0) {
      throw new Error(`CTR Filing #${i + 1} Must Have Positive Cash-In Or Cash-Out Amount`);
    }

    batchTotalDollars += cashInDollars + cashOutDollars;

    const txDate = compactYyyyMmDd(f.transaction_date || f.business_date || f.window_end_at);
    const filingDate = compactYyyyMmDd(f.filing_date);

    const patronFirst = String(f.first_name || '').trim() || String(f.player_name || 'Unknown Patron').trim().split(/\s+/)[0] || 'Unknown';
    const patronLast = String(f.last_name || '').trim() || String(f.player_name || '').trim().split(/\s+/).slice(1).join(' ') || 'Patron';
    const patronDob = f.date_of_birth ? compactYyyyMmDd(f.date_of_birth) : '';
    const patronTin = digitsOnly(f.tin || f.ssn || '').slice(0, 9);
    const patronIdNum = String(f.id_number || 'UNSPECIFIED').trim().slice(0, 40);
    const patronIdState = String(f.id_state || venueState).trim().toUpperCase().slice(0, 2);

    const actSeq = nextSeq();
    const assocSeq = nextSeq();
    const transmitterSeq = nextSeq();
    const rfiSeq = nextSeq();
    const personSeq = nextSeq();
    const ctaSeq = nextSeq();
    const cashInDetailSeq = nextSeq();
    const cashOutDetailSeq = nextSeq();
    totalPartyCount += 3;

    activityBlocks.push([
      `  <Activity SeqNum="${actSeq}">`,
      `    <FilingDateText>${escapeXmlText(filingDate)}</FilingDateText>`,
      `    <ActivityAssociation SeqNum="${assocSeq}">`,
      '      <InitialReportIndicator>Y</InitialReportIndicator>',
      '    </ActivityAssociation>',
      `    <Party SeqNum="${transmitterSeq}">`,
      '      <ActivityPartyTypeCode>35</ActivityPartyTypeCode>',
      `      <PartyName SeqNum="${nextSeq()}">`,
      '        <PartyNameTypeCode>L</PartyNameTypeCode>',
      `        <RawPartyFullName>${escapeXmlText(txName)}</RawPartyFullName>`,
      '      </PartyName>',
      `      <Address SeqNum="${nextSeq()}">`,
      `        <RawCityText>${escapeXmlText(venueCity)}</RawCityText>`,
      '        <RawCountryCodeText>US</RawCountryCodeText>',
      `        <RawStateCodeText>${escapeXmlText(venueState)}</RawStateCodeText>`,
      `        <RawStreetAddress1Text>${escapeXmlText(venueAddress)}</RawStreetAddress1Text>`,
      `        <RawZIPCode>${escapeXmlText(venueZip)}</RawZIPCode>`,
      '      </Address>',
      `      <PhoneNumber SeqNum="${nextSeq()}">`,
      `        <PhoneNumberText>${escapeXmlText(txPhone)}</PhoneNumberText>`,
      '      </PhoneNumber>',
      `      <PartyIdentification SeqNum="${nextSeq()}">`,
      `        <PartyIdentificationNumberText>${escapeXmlText(txEin)}</PartyIdentificationNumberText>`,
      '        <PartyIdentificationTypeCode>4</PartyIdentificationTypeCode>',
      '      </PartyIdentification>',
      `      <PartyIdentification SeqNum="${nextSeq()}">`,
      `        <PartyIdentificationNumberText>${escapeXmlText(txTcc)}</PartyIdentificationNumberText>`,
      '        <PartyIdentificationTypeCode>28</PartyIdentificationTypeCode>',
      '      </PartyIdentification>',
      '    </Party>',
      `    <ReportingFinancialInstitution SeqNum="${rfiSeq}">`,
      '      <ActivityPartyTypeCode>30</ActivityPartyTypeCode>',
      '      <PrimaryRegulatorTypeCode>7</PrimaryRegulatorTypeCode>',
      '      <GamingInstitutionTypeCode>999</GamingInstitutionTypeCode>',
      `      <LegalName>${escapeXmlText(venueLegalName)}</LegalName>`,
      `      <EIN>${escapeXmlText(venueEin)}</EIN>`,
      `      <Address SeqNum="${nextSeq()}">`,
      `        <RawStreetAddress1Text>${escapeXmlText(venueAddress)}</RawStreetAddress1Text>`,
      `        <RawCityText>${escapeXmlText(venueCity)}</RawCityText>`,
      `        <RawStateCodeText>${escapeXmlText(venueState)}</RawStateCodeText>`,
      `        <RawZIPCode>${escapeXmlText(venueZip)}</RawZIPCode>`,
      '        <RawCountryCodeText>US</RawCountryCodeText>',
      '      </Address>',
      '    </ReportingFinancialInstitution>',
      `    <TransactingPerson SeqNum="${personSeq}">`,
      '      <ActivityPartyTypeCode>50</ActivityPartyTypeCode>',
      `      <LastName>${escapeXmlText(patronLast)}</LastName>`,
      `      <FirstName>${escapeXmlText(patronFirst)}</FirstName>`,
      ...(patronDob ? [`      <IndividualBirthDateText>${escapeXmlText(patronDob)}</IndividualBirthDateText>`] : []),
      ...(patronTin
        ? [
            `      <PartyIdentification SeqNum="${nextSeq()}">`,
            `        <PartyIdentificationNumberText>${escapeXmlText(patronTin)}</PartyIdentificationNumberText>`,
            '        <PartyIdentificationTypeCode>1</PartyIdentificationTypeCode>',
            '      </PartyIdentification>',
          ]
        : []),
      `      <GovernmentIdentification SeqNum="${nextSeq()}">`,
      `        <IdentificationNumberText>${escapeXmlText(patronIdNum)}</IdentificationNumberText>`,
      `        <IssuingStateCodeText>${escapeXmlText(patronIdState)}</IssuingStateCodeText>`,
      '        <IssuingCountryCodeText>US</IssuingCountryCodeText>',
      '      </GovernmentIdentification>',
      '    </TransactingPerson>',
      `    <CurrencyTransactionActivity SeqNum="${ctaSeq}">`,
      '      <AggregateTransactionIndicator>Y</AggregateTransactionIndicator>',
      `      <TransactionDateText>${escapeXmlText(txDate)}</TransactionDateText>`,
      `      <TotalCashInReceiveAmountText>${cashInDollars}</TotalCashInReceiveAmountText>`,
      `      <TotalCashOutAmountText>${cashOutDollars}</TotalCashOutAmountText>`,
      `      <CurrencyTransactionActivityDetail SeqNum="${cashInDetailSeq}">`,
      '        <CurrencyTransactionActivityDetailTypeCode>55</CurrencyTransactionActivityDetailTypeCode>',
      `        <DetailTransactionAmountText>${cashInDollars}</DetailTransactionAmountText>`,
      '      </CurrencyTransactionActivityDetail>',
      `      <CurrencyTransactionActivityDetail SeqNum="${cashOutDetailSeq}">`,
      '        <CurrencyTransactionActivityDetailTypeCode>46</CurrencyTransactionActivityDetailTypeCode>',
      `        <DetailTransactionAmountText>${cashOutDollars}</DetailTransactionAmountText>`,
      '      </CurrencyTransactionActivityDetail>',
      '    </CurrencyTransactionActivity>',
      '  </Activity>',
    ].join('\n'));
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<EFilingBatchXML xmlns="www.fincen.gov/base" SchemaVersion="2.0" ActivityCount="${filings.length}" PartyCount="${totalPartyCount}" TotalAmount="${batchTotalDollars}">`,
    '  <FormTypeCode>CTRX</FormTypeCode>',
    ...activityBlocks,
    '</EFilingBatchXML>',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// IRS FIRE Publication 1220 Fixed-Width 750-Character Record Builder (W-2G)
// ---------------------------------------------------------------------------

/** @param {unknown} raw */
function sanitizeFireAlpha(raw) {
  return String(raw ?? '')
    .replace(/[\r\n\t]/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .toUpperCase();
}

/**
 * @param {unknown} raw
 * @param {number} len
 */
function padRightAlpha(raw, len) {
  return sanitizeFireAlpha(raw).slice(0, len).padEnd(len, ' ');
}

/**
 * @param {unknown} num
 * @param {number} len
 */
function padLeftDigits(num, len) {
  const clean = digitsOnly(num);
  return clean.slice(-len).padStart(len, '0');
}

function makeBlankFireBuffer() {
  return Array.from({ length: IRS_FIRE_RECORD_LEN }, () => ' ');
}

/**
 * Write `value` into 1-based inclusive `[startPos, endPos]` positions of a 750-char buffer.
 * @param {string[]} buf
 * @param {number} startPos1Based
 * @param {number} len
 * @param {unknown} value
 */
function putFireField(buf, startPos1Based, len, value) {
  const s = String(value ?? '');
  if (s.length !== len) {
    throw new Error(`IRS FIRE Field At Pos ${startPos1Based} Expected Length ${len}, Got ${s.length}`);
  }
  for (let i = 0; i < len; i += 1) {
    buf[startPos1Based - 1 + i] = s[i];
  }
}

/**
 * @param {string[]} buf
 * @param {string} recordType
 * @param {number} recordSequenceNumber
 */
function finalizeFireRecord(buf, recordType, recordSequenceNumber) {
  putFireField(buf, 1, 1, recordType);
  // Pub. 1220 Pos 500-507: 8-digit Record Sequence Number (00000001..99999999)
  putFireField(buf, 500, 8, padLeftDigits(recordSequenceNumber, 8));
  const line = buf.join('');
  if (line.length !== IRS_FIRE_RECORD_LEN) {
    throw new Error(`IRS FIRE ${recordType} Record Must Be Exactly ${IRS_FIRE_RECORD_LEN} Characters (Got ${line.length})`);
  }
  return line;
}

/**
 * Build exact 750-character fixed-width IRS FIRE Publication 1220 W-2G file (`T`, `A`, `B`, `C`, `F`).
 * @param {Record<string, any>} [opts]
 */
export function buildIrsFirePub1220W2gFile({ venue = {}, taxYear = null, records = [], transmitter = {} } = {}) {
  const year = Number(taxYear);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) {
    throw new Error('Valid 4-Digit Tax Year (2020-2100) Is Required For IRS FIRE Pub. 1220 Export');
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('At Least One W-2G Record Is Required For IRS FIRE Pub. 1220 Export');
  }

  const payerEin = padLeftDigits(venue.ein || venue.tax_id || '000000000', 9);
  const payerName = padRightAlpha(venue.legal_name || venue.name || 'CLUB COMMANDER VENUE', 40);
  const payerNameCtrl = padRightAlpha((venue.legal_name || venue.name || 'CLUB').replace(/[^A-Za-z0-9]/g, ''), 4);
  const payerStreet = padRightAlpha(venue.address || '100 MAIN ST', 40);
  const payerCity = padRightAlpha(venue.city || 'AUSTIN', 40);
  const payerState = padRightAlpha(venue.state || 'TX', 2);
  const payerZip = padRightAlpha(digitsOnly(venue.zip || '78701').slice(0, 9), 9);
  const payerPhone = padRightAlpha(digitsOnly(venue.phone || '5125550100').slice(0, 15), 15);

  const txTin = padLeftDigits(transmitter.ein || payerEin, 9);
  const txTcc = padRightAlpha(transmitter.tcc || '00000', 5);
  const txName = padRightAlpha(transmitter.name || venue.legal_name || venue.name || 'CLUB COMMANDER', 40);
  const contactName = padRightAlpha(transmitter.contact_name || 'COMPLIANCE OFFICER', 40);
  const contactEmail = padRightAlpha(transmitter.contact_email || venue.email || 'COMPLIANCE@SMARTER.POKER', 50);

  let seq = 0;
  const lines = [];

  // 1. 'T' Record - Transmitter Record (750 chars)
  seq += 1;
  const tBuf = makeBlankFireBuffer();
  putFireField(tBuf, 2, 4, String(year));
  putFireField(tBuf, 6, 1, ' '); // Prior Year Data Indicator
  putFireField(tBuf, 7, 9, txTin);
  putFireField(tBuf, 16, 5, txTcc);
  putFireField(tBuf, 28, 1, transmitter.is_test ? 'T' : ' ');
  putFireField(tBuf, 30, 40, txName);
  putFireField(tBuf, 110, 40, txName);
  putFireField(tBuf, 150, 40, payerStreet);
  putFireField(tBuf, 190, 40, payerCity);
  putFireField(tBuf, 230, 2, payerState);
  putFireField(tBuf, 232, 9, payerZip);
  putFireField(tBuf, 296, 8, padLeftDigits(records.length, 8)); // Total Number of Payees
  putFireField(tBuf, 304, 40, contactName);
  putFireField(tBuf, 344, 15, payerPhone);
  putFireField(tBuf, 359, 50, contactEmail);
  putFireField(tBuf, 518, 1, 'I'); // Vendor Indicator (In-house software)
  lines.push(finalizeFireRecord(tBuf, 'T', seq));

  // 2. 'A' Record - Payer Record (Form W-2G = Return Type Code 'W', Amount Codes '1' Gross Winnings, '4' Federal Tax Withheld)
  seq += 1;
  const aBuf = makeBlankFireBuffer();
  putFireField(aBuf, 2, 4, String(year));
  putFireField(aBuf, 6, 1, ' '); // Combined Federal/State
  putFireField(aBuf, 12, 9, payerEin);
  putFireField(aBuf, 21, 4, payerNameCtrl);
  putFireField(aBuf, 26, 2, 'W '); // Pub 1220 Type of Return: 'W ' = Form W-2G
  putFireField(aBuf, 28, 18, padRightAlpha('14', 18)); // Amount Codes: 1 = Reportable Winnings, 4 = Fed Income Tax Withheld
  putFireField(aBuf, 52, 1, ' ');
  putFireField(aBuf, 53, 40, payerName);
  putFireField(aBuf, 134, 40, payerStreet);
  putFireField(aBuf, 174, 40, payerCity);
  putFireField(aBuf, 214, 2, payerState);
  putFireField(aBuf, 216, 9, payerZip);
  putFireField(aBuf, 225, 15, payerPhone);
  lines.push(finalizeFireRecord(aBuf, 'A', seq));

  // 3. 'B' Records - Payee W-2G Records
  let totalGrossCents = 0;
  let totalWithheldCents = 0;

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i] || {};
    const grossCents = rec.gross_amount_cents !== undefined
      ? Math.max(0, Math.round(Number(rec.gross_amount_cents) || 0))
      : Math.max(0, Math.round((Number(rec.gross_amount || 0) || 0) * 100));
    const withheldCents = rec.withholding_amount_cents !== undefined
      ? Math.max(0, Math.round(Number(rec.withholding_amount_cents) || 0))
      : Math.max(0, Math.round((Number(rec.withholding_amount || 0) || 0) * 100));

    totalGrossCents += grossCents;
    totalWithheldCents += withheldCents;

    const payeeTin = padLeftDigits(rec.tin || rec.ssn || '000000000', 9);
    const payeeAccount = padRightAlpha(rec.account_number || rec.member_number || rec.id || `W2G-${i + 1}`, 20);
    const payeeName = padRightAlpha(`${rec.last_name || ''} ${rec.first_name || ''}`.trim() || rec.player_name || 'PATRON', 40);
    const payeeStreet = padRightAlpha(rec.address || 'ON FILE AT CAGE', 40);
    const payeeCity = padRightAlpha(rec.city || venue.city || 'AUSTIN', 40);
    const payeeState = padRightAlpha(rec.state || venue.state || 'TX', 2);
    const payeeZip = padRightAlpha(digitsOnly(rec.zip || venue.zip || '78701').slice(0, 9), 9);
    const dateWon = compactYyyyMmDd(rec.event_date || rec.date_won);

    seq += 1;
    const bBuf = makeBlankFireBuffer();
    putFireField(bBuf, 2, 4, String(year));
    putFireField(bBuf, 7, 4, padRightAlpha(rec.last_name || rec.player_name || 'PATR', 4));
    putFireField(bBuf, 11, 1, '2'); // TIN Type: 2 = SSN
    putFireField(bBuf, 12, 9, payeeTin);
    putFireField(bBuf, 21, 20, payeeAccount);
    // Payment Amount 1 (pos 55-66, 12 digits in cents): Reportable Gross Winnings
    putFireField(bBuf, 55, 12, padLeftDigits(grossCents, 12));
    // Payment Amount 2-3 zero-filled (pos 67-90)
    putFireField(bBuf, 67, 12, padLeftDigits(0, 12));
    putFireField(bBuf, 79, 12, padLeftDigits(0, 12));
    // Payment Amount 4 (pos 91-102, 12 digits in cents): Federal Income Tax Withheld
    putFireField(bBuf, 91, 12, padLeftDigits(withheldCents, 12));
    // Payment Amounts 5-9 + A-G zero-filled per Pub 1220 fixed block (pos 103-246 = 12 * 12 = 144)
    for (let slot = 0; slot < 12; slot += 1) {
      putFireField(bBuf, 103 + slot * 12, 12, padLeftDigits(0, 12));
    }
    putFireField(bBuf, 248, 40, payeeName);
    putFireField(bBuf, 368, 40, payeeStreet);
    putFireField(bBuf, 408, 40, payeeCity);
    putFireField(bBuf, 448, 2, payeeState);
    putFireField(bBuf, 450, 9, payeeZip);
    // W-2G Special Data Entries (pos 544+): Type of Wager '8' (Poker Tournament) & Date Won (YYYYMMDD)
    putFireField(bBuf, 547, 1, String(rec.wager_type_code || '8').slice(0, 1));
    putFireField(bBuf, 548, 8, dateWon);
    putFireField(bBuf, 556, 15, padRightAlpha(rec.transaction_label || 'POKER TOURNEY', 15));
    lines.push(finalizeFireRecord(bBuf, 'B', seq));
  }

  // 4. 'C' Record - End of Payer Summary Record
  seq += 1;
  const cBuf = makeBlankFireBuffer();
  putFireField(cBuf, 2, 8, padLeftDigits(records.length, 8));
  putFireField(cBuf, 16, 18, padLeftDigits(totalGrossCents, 18)); // Control Total 1 (18 digits)
  putFireField(cBuf, 34, 18, padLeftDigits(0, 18)); // Control Total 2
  putFireField(cBuf, 52, 18, padLeftDigits(0, 18)); // Control Total 3
  putFireField(cBuf, 70, 18, padLeftDigits(totalWithheldCents, 18)); // Control Total 4 (18 digits)
  for (let slot = 0; slot < 12; slot += 1) {
    putFireField(cBuf, 88 + slot * 18, 18, padLeftDigits(0, 18));
  }
  lines.push(finalizeFireRecord(cBuf, 'C', seq));

  // 5. 'F' Record - End of Transmission Record
  seq += 1;
  const fBuf = makeBlankFireBuffer();
  putFireField(fBuf, 2, 8, padLeftDigits(1, 8)); // Number of 'A' Records
  putFireField(fBuf, 10, 21, '0'.repeat(21)); // Required zeros Pos 10-30
  putFireField(fBuf, 50, 8, padLeftDigits(records.length, 8)); // Total Number of Payees
  lines.push(finalizeFireRecord(fBuf, 'F', seq));

  // Final defensive invariant: EVERY line MUST be strictly 750 characters
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (lines[idx].length !== IRS_FIRE_RECORD_LEN) {
      throw new Error(`IRS FIRE Pub. 1220 Invariant Violation On Line ${idx + 1}: Expected 750 Chars, Got ${lines[idx].length}`);
    }
  }

  return lines.join('\r\n');
}

// ---------------------------------------------------------------------------
// IRS Form 5754 Statement by Person(s) Receiving Gambling Winnings
// ---------------------------------------------------------------------------

/**
 * Build penny-exact multi-winner IRS Form 5754 allocation schedule & formula-safe CSV.
 *
 * `splits` is an array of backer/partner entries `{ name, backer_name, share_bps, tin_last4, member_id, buy_in_share_cents }`.
 * Primary winner retains `10000 - sum(backer.share_bps)`. Throws if `sum(share_bps) > 10000`.
 * @param {Record<string, any>} [opts]
 */
export function buildIrsForm5754SplitSchedule({
  tournament = {},
  primaryWinner = {},
  splits = [],
} = {}) {
  const grossPayoutCents = primaryWinner.gross_payout_cents !== undefined
    ? Math.max(0, Math.round(Number(primaryWinner.gross_payout_cents) || 0))
    : Math.max(0, Math.round((Number(primaryWinner.gross_amount || 0) || 0) * 100));
  const totalBuyInCents = primaryWinner.buy_in_cents !== undefined
    ? Math.max(0, Math.round(Number(primaryWinner.buy_in_cents) || 0))
    : Math.max(0, Math.round((Number(primaryWinner.buy_in || tournament.buyin_amount || 0) || 0) * 100));
  const totalWithholdingCents = primaryWinner.withholding_cents !== undefined
    ? Math.max(0, Math.round(Number(primaryWinner.withholding_cents) || 0))
    : Math.max(0, Math.round((Number(primaryWinner.withholding_amount || 0) || 0) * 100));

  if (grossPayoutCents <= 0) {
    throw new Error('Gross Payout Cents Must Be Greater Than Zero For IRS Form 5754 Split Schedule');
  }

  const cleanSplits = Array.isArray(splits) ? splits : [];
  let backerBpsTotal = 0;
  const parsedBackers = cleanSplits.map((s, idx) => {
    const bps = Math.trunc(Number(s?.share_bps) || 0);
    if (bps <= 0 || bps > 10000) {
      throw new Error(`Split Entry #${idx + 1} Must Have share_bps Between 1 And 10000`);
    }
    backerBpsTotal += bps;
    return {
      role: 'backer',
      recipient_name: String(s.backer_name || s.name || `Backer #${idx + 1}`).trim(),
      member_id: s.backer_member_id || s.member_id || null,
      player_id: s.backer_player_id || s.player_id || null,
      tin_last4: s.backer_tin_last4 || s.tin_last4 ? digitsOnly(s.backer_tin_last4 || s.tin_last4).slice(-4) : '',
      share_bps: bps,
    };
  });

  if (backerBpsTotal > 10000) {
    throw new Error(`Form 5754 Backer Shares Exceed 100% (${backerBpsTotal} Bps > 10000 Bps)`);
  }

  const primaryBps = 10000 - backerBpsTotal;
  const recipients = [];
  if (primaryBps > 0) {
    recipients.push({
      role: 'person_receiving_winnings',
      recipient_name: String(primaryWinner.name || primaryWinner.player_name || 'Primary Winner').trim(),
      member_id: primaryWinner.member_id || null,
      player_id: primaryWinner.player_id || null,
      tin_last4: primaryWinner.tin_last4 ? digitsOnly(primaryWinner.tin_last4).slice(-4) : '',
      share_bps: primaryBps,
    });
  }
  recipients.push(...parsedBackers);

  // Penny-exact pro-rata allocation with residual cent assigned to largest share (first recipient)
  let allocatedGrossSum = 0;
  let allocatedBuyInSum = 0;
  let allocatedWithholdingSum = 0;

  const allocations = recipients.map((r) => {
    const grossShare = Math.floor((grossPayoutCents * r.share_bps) / 10000);
    const buyInShare = Math.floor((totalBuyInCents * r.share_bps) / 10000);
    const withholdingShare = Math.floor((totalWithholdingCents * r.share_bps) / 10000);
    allocatedGrossSum += grossShare;
    allocatedBuyInSum += buyInShare;
    allocatedWithholdingSum += withholdingShare;
    return {
      ...r,
      ownership_percent: Number((r.share_bps / 100).toFixed(2)),
      gross_winnings_cents: grossShare,
      buy_in_allocated_cents: buyInShare,
      federal_withholding_cents: withholdingShare,
      net_winnings_cents: 0,
      w2g_reportable: false,
    };
  });

  if (allocations.length > 0) {
    // Reconcile any floor-division remainder pennies onto largest share recipient
    let maxIdx = 0;
    for (let i = 1; i < allocations.length; i += 1) {
      if (allocations[i].share_bps > allocations[maxIdx].share_bps) maxIdx = i;
    }
    allocations[maxIdx].gross_winnings_cents += grossPayoutCents - allocatedGrossSum;
    allocations[maxIdx].buy_in_allocated_cents += totalBuyInCents - allocatedBuyInSum;
    allocations[maxIdx].federal_withholding_cents += totalWithholdingCents - allocatedWithholdingSum;
  }

  for (const a of allocations) {
    a.net_winnings_cents = a.gross_winnings_cents - a.buy_in_allocated_cents;
    a.w2g_reportable = a.net_winnings_cents >= 500000; // Poker tournament W-2G net >= $5,000.00
  }

  const eventName = String(tournament.name || 'Poker Tournament').trim();
  const eventDate = String(tournament.event_date || businessDateKey(new Date()));

  const csvHeaders = [
    'Event Name',
    'Date Won',
    'Part',
    'Recipient Name',
    'TIN Last 4',
    'Share (%)',
    'Share (Bps)',
    'Gross Winnings ($)',
    'Allocated Buy-In ($)',
    'Net Winnings ($)',
    'Federal Tax Withheld ($)',
    'Separate W-2G Required',
  ];

  const csvRows = allocations.map((a) => [
    escapeCsvCell(eventName),
    escapeCsvCell(eventDate),
    escapeCsvCell(a.role === 'person_receiving_winnings' ? 'Part I - Person Receiving' : 'Part II - Actual Owner'),
    escapeCsvCell(a.recipient_name),
    escapeCsvCell(a.tin_last4 ? `***-**-${a.tin_last4}` : 'PENDING_W9'),
    escapeCsvCell(a.ownership_percent.toFixed(2)),
    escapeCsvCell(a.share_bps),
    escapeCsvCell((a.gross_winnings_cents / 100).toFixed(2)),
    escapeCsvCell((a.buy_in_allocated_cents / 100).toFixed(2)),
    escapeCsvCell((a.net_winnings_cents / 100).toFixed(2)),
    escapeCsvCell((a.federal_withholding_cents / 100).toFixed(2)),
    escapeCsvCell(a.w2g_reportable ? 'YES' : 'NO'),
  ].join(','));

  return {
    form: 'IRS_FORM_5754',
    tournament_id: tournament.id || null,
    tournament_name: eventName,
    event_date: eventDate,
    totals: {
      gross_payout_cents: grossPayoutCents,
      buy_in_cents: totalBuyInCents,
      net_winnings_cents: grossPayoutCents - totalBuyInCents,
      withholding_cents: totalWithholdingCents,
      total_share_bps: 10000,
    },
    allocations,
    csv: [csvHeaders.map(escapeCsvCell).join(','), ...csvRows].join('\r\n'),
  };
}
