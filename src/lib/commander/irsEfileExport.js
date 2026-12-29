/**
 * IRS IRIS CSV & FIRE Publication 1220 Fixed-Width W-2G Batch Export + Delivery Receipt Helpers
 * (Round 4 - Item #11)
 *
 * Pure, zero-dependency generators for:
 *  - buildIrsIrisW2gCsv(events, venue):
 *      Formula-safe CSV matching IRS IRIS W-2G batch upload columns.
 *  - buildIrsFireW2gText(events, venue, options):
 *      IRS Publication 1220 FIRE exact 750-character T/A/B/C/F fixed-width file
 *      for Form W-2G gambling winnings.
 *  - W-2G player delivery & acknowledgment receipt tagging/parsing stored in
 *    existing production columns of `commander_tax_events` (`player_acknowledged`,
 *    `acknowledged_at`, `notes`) + chained audit entries in `commander_audit_logs`.
 */
import { csvSafeCell as escapeCsvCell } from './csvSafe';
import { yearOfKey } from './businessDate';

export const W2G_DELIVERY_METHODS = Object.freeze(['printed', 'handed', 'emailed']);
export const IRS_FIRE_RECORD_LENGTH = 750;

const DELIVERY_TAG_RE = /\s*\[W2G-DELIVERY:\s*([^\]]+)\]/i;
const DELIVERY_TAG_GLOBAL_RE = /\s*\[W2G-DELIVERY:\s*[^\]]*\]/gi;
const DELIVERY_PREFIX_RE = /\[\s*W2G-DELIVERY\s*:[^\]]*\]?/gi;
const PLAYER_TAG_RE = /\s*\[Player:\s*[^\]]*\]/gi;
const PLAYER_PREFIX_RE = /\[\s*Player\s*:[^\]]*\]?/gi;

/**
 * Extract raw `[W2G-DELIVERY: ...]` tag from a notes string (or empty string).
 * @param {unknown} notes
 */
export function extractW2gDeliveryTag(notes) {
  const m = String(notes || '').match(/\[W2G-DELIVERY:\s*[^\]]+\]/i);
  return m ? m[0].trim() : '';
}

/**
 * Strip ALL `[W2G-DELIVERY: ...]` tags (including arbitrarily deep nested or
 * malformed reconstruction attempts) to a true fixed point. Fails closed by
 * removing all `[`/`]` brackets if the loop cap is hit or any directive remains.
 */
/** @param {unknown} notes */
export function stripW2gDeliveryTags(notes) {
  let current = String(notes || '');
  let prev = null;
  let guard = 0;
  while (current !== prev && guard < 64) {
    prev = current;
    current = current
      .replace(DELIVERY_TAG_GLOBAL_RE, '')
      .replace(DELIVERY_PREFIX_RE, '');
    guard += 1;
  }
  if (current !== prev || /\[\s*W2G-DELIVERY\s*:/i.test(current)) {
    current = current.replace(/[\[\]]/g, '');
  }
  return current.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Strip ALL internal `[Player: ...]` and `[W2G-DELIVERY: ...]` tags (including
 * arbitrarily deep nested reconstruction attempts) to a true fixed point. Fails
 * closed by removing all `[`/`]` brackets if the cap is hit or any directive remains.
 */
/** @param {unknown} notes */
export function stripW2gInternalTags(notes) {
  let current = String(notes || '');
  let prev = null;
  let guard = 0;
  while (current !== prev && guard < 64) {
    prev = current;
    current = current
      .replace(PLAYER_TAG_RE, '')
      .replace(DELIVERY_TAG_GLOBAL_RE, '')
      .replace(PLAYER_PREFIX_RE, '')
      .replace(DELIVERY_PREFIX_RE, '');
    guard += 1;
  }
  if (current !== prev || /\[\s*(?:Player|W2G-DELIVERY)\s*:/i.test(current)) {
    current = current.replace(/[\[\]]/g, '');
  }
  return current.replace(/\s{2,}/g, ' ').trim();
}

/** @param {unknown} v */
function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** @param {any} eventType */
function wagerTypeLabel(eventType) {
  switch (eventType) {
    case 'high_hand': return 'High Hand Promotion';
    case 'bad_beat_jackpot': return 'Bad Beat Jackpot';
    case 'promotion': return 'Poker Room Promotion';
    case 'cash_jackpot': return 'Cash Game Jackpot';
    case 'other': return 'Gambling Winnings';
    case 'tournament_win':
    default:
      return 'Poker Tournament';
  }
}

/**
 * IRS Pub 1220 W-2G Type of Wager single-digit code (5 = Poker Tournament, 8 = Other).
 * @param {any} eventType
 */
function fireWagerTypeCode(eventType) {
  if (eventType === 'tournament_win') return '5';
  return '8';
}

/** @param {any} evt */
function resolveNetAmount(evt) {
  const gross = Math.max(0, roundMoney(evt?.gross_amount));
  const buyIn = Math.max(0, roundMoney(evt?.buy_in));
  if (evt?.net_amount !== null && evt?.net_amount !== undefined && evt?.net_amount !== '') {
    return Math.max(0, roundMoney(evt.net_amount));
  }
  return Math.max(0, roundMoney(gross - buyIn));
}

/** @param {any} evt */
function resolveWithholdingAmount(evt) {
  if (evt?.withholding_required === false) return 0;
  return Math.max(0, roundMoney(evt?.withholding_amount));
}

/**
 * Parse delivery receipt metadata from a `commander_tax_events` row.
 * @param {any} event
 */
export function parseW2gDeliveryReceipt(event) {
  const notes = String(event?.notes || '');
  // Use the last [W2G-DELIVERY: ...] tag if a legacy row contains multiple,
  // so an authoritative server-appended tag always supersedes older prefixes.
  const allMatches = [...notes.matchAll(/\s*\[W2G-DELIVERY:\s*([^\]]+)\]/gi)];
  const match = allMatches.length > 0 ? allMatches[allMatches.length - 1] : null;
  /** @type {Record<string, string>} */
  const fields = {};
  if (match && match[1]) {
    for (const part of match[1].split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim().toLowerCase();
      const v = part.slice(idx + 1).trim();
      if (k) fields[k] = v;
    }
  }
  const method = W2G_DELIVERY_METHODS.includes(fields.method) ? fields.method : null;
  const acknowledged = Boolean(event?.player_acknowledged);
  return {
    acknowledged,
    acknowledged_at: event?.acknowledged_at || fields.at || null,
    delivery_method: method,
    delivered_by: fields.by_id || null,
    delivered_by_name: fields.by || null,
    delivered_at: fields.at || event?.acknowledged_at || null,
  };
}

/**
 * Stamp or update the `[W2G-DELIVERY: ...]` tag in `commander_tax_events.notes`,
 * preserving any `[Player: ...]` prefix and existing user compliance notes.
 * @param {unknown} existingNotes
 * @param {Record<string, any>} [opts]
 */
export function stampW2gDeliveryNotes(
  existingNotes,
  { deliveryMethod = 'handed', deliveredById = null, deliveredByName = null, deliveredAt = null } = {}
) {
  const cleanMethod = W2G_DELIVERY_METHODS.includes(deliveryMethod) ? deliveryMethod : 'handed';
  /** @param {unknown} s */
  const sanitizeVal = (s) => String(s || '').replace(/[\[\];\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
  const base = stripW2gDeliveryTags(existingNotes);
  const parts = [`method=${cleanMethod}`];
  if (deliveredByName) parts.push(`by=${sanitizeVal(deliveredByName).slice(0, 80)}`);
  if (deliveredById) parts.push(`by_id=${sanitizeVal(deliveredById).slice(0, 80)}`);
  if (deliveredAt) parts.push(`at=${sanitizeVal(deliveredAt).slice(0, 40)}`);
  const tag = `[W2G-DELIVERY: ${parts.join('; ')}]`;
  return base ? `${base} ${tag}` : tag;
}

/**
 * Build an IRS IRIS W-2G CSV batch file with formula-injection protection.
 * @param {any[]} [events]
 * @param {Record<string, any>} [venue]
 */
export function buildIrsIrisW2gCsv(events = [], venue = {}) {
  const list = Array.isArray(events) ? events.filter((e) => e && typeof e === 'object') : [];
  const payerName = String(venue?.name || venue?.payer_name || 'Venue').trim();
  const payerEin = String(venue?.payer_ein || venue?.ein || '').trim();
  const payerAddress = String(venue?.address || venue?.payer_address || '').trim();

  const headers = [
    'Tax Year',
    'Form Type',
    'Payer Name',
    'Payer TIN (EIN)',
    'Payer Address',
    'Recipient Name',
    'Recipient TIN Status',
    'Box 1 Reportable Winnings',
    'Box 2 Date Won',
    'Box 3 Type Of Wager',
    'Box 4 Federal Income Tax Withheld',
    'Box 5 Transaction',
    'Box 7 Identical Wagers',
    'Gross Proceeds',
    'Buy-In / Wager',
    'W-2G Generated',
    'Player Receipt Acknowledged',
    'Delivery Method',
    'Acknowledged At',
    'Event ID',
  ];

  const rows = [headers.map(escapeCsvCell).join(',')];

  for (const evt of list) {
    const gross = Math.max(0, roundMoney(evt.gross_amount));
    const buyIn = Math.max(0, roundMoney(evt.buy_in));
    const net = resolveNetAmount(evt);
    const withheld = resolveWithholdingAmount(evt);
    const wagerLabel = wagerTypeLabel(evt.event_type);
    const taxYear = yearOfKey(evt.event_date) || '';
    const receipt = parseW2gDeliveryReceipt(evt);
    const tinLabel = evt.tin_status === 'on_file'
      ? 'Furnished'
      : evt.tin_status === 'refused'
        ? 'Refused (24% Backup Withholding)'
        : 'Unrecorded';

    rows.push([
      taxYear,
      'W-2G',
      payerName,
      payerEin,
      payerAddress,
      evt.player_name || 'Unknown Player',
      tinLabel,
      net.toFixed(2),
      evt.event_date || '',
      wagerLabel,
      withheld.toFixed(2),
      `${wagerLabel} - Proceeds $${gross.toFixed(2)} Less Wager $${buyIn.toFixed(2)}`,
      '0.00',
      gross.toFixed(2),
      buyIn.toFixed(2),
      evt.w2g_generated ? 'Yes' : 'No',
      evt.player_acknowledged ? 'Yes' : 'No',
      receipt.delivery_method || '',
      receipt.acknowledged_at || '',
      evt.id || '',
    ].map(escapeCsvCell).join(','));
  }

  return rows.join('\r\n');
}

/** @param {unknown} str */
function cleanFireText(str) {
  return String(str ?? '')
    .replace(/[\r\n\t]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[^\x20-\x7E]/g, ' ')
    .trim();
}

/**
 * @param {unknown} str
 * @param {number} len
 */
function padRight(str, len) {
  const s = cleanFireText(str);
  if (s.length >= len) return s.slice(0, len);
  return s.padEnd(len, ' ');
}

/**
 * @param {unknown} val
 * @param {number} len
 */
function padZero(val, len) {
  const digits = String(val ?? '').replace(/[^0-9]/g, '');
  if (digits.length >= len) return digits.slice(digits.length - len);
  return digits.padStart(len, '0');
}

/**
 * @param {unknown} amount
 * @param {number} [len]
 */
function centsField(amount, len = 12) {
  const cents = Math.max(0, Math.round(roundMoney(amount) * 100));
  return padZero(cents, len);
}

/** @param {unknown} name */
function nameControl(name) {
  const parts = cleanFireText(name).toUpperCase().split(/\s+/).filter(Boolean);
  const basis = parts.length > 1 ? parts[parts.length - 1] : (parts[0] || '');
  const alnum = basis.replace(/[^A-Z0-9]/g, '');
  return padRight(alnum, 4);
}

/** @param {Record<string, any>} [venue] */
function parseAddressParts(venue = {}) {
  if (venue.city || venue.state || venue.zip) {
    return {
      street: cleanFireText(venue.address || venue.payer_address || ''),
      city: cleanFireText(venue.city || ''),
      state: cleanFireText(venue.state || '').toUpperCase().slice(0, 2),
      zip: String(venue.zip || '').replace(/[^0-9]/g, '').slice(0, 9),
    };
  }
  const raw = cleanFireText(venue.address || venue.payer_address || '');
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const street = parts[0] || '';
  const city = parts[1] || '';
  const stateZip = parts[2] || '';
  const m = stateZip.match(/^([A-Za-z]{2})\s*(\d{5}(?:-?\d{4})?)?/);
  return {
    street,
    city,
    state: m ? m[1].toUpperCase() : '',
    zip: m && m[2] ? m[2].replace(/[^0-9]/g, '').slice(0, 9) : '',
  };
}

/** @param {string} body */
function finishFireRecord(body) {
  const s = body.length > IRS_FIRE_RECORD_LENGTH
    ? body.slice(0, IRS_FIRE_RECORD_LENGTH)
    : body.padEnd(IRS_FIRE_RECORD_LENGTH, ' ');
  return s;
}

/**
 * Build an IRS Publication 1220 FIRE fixed-width 750-character batch file
 * containing T (Transmitter), A (Payer), B (Payee W-2G), C (End of Payer),
 * and F (End of Transmission) records.
 * @param {any[]} [events]
 * @param {Record<string, any>} [venue]
 * @param {Record<string, any>} [options]
 */
export function buildIrsFireW2gText(events = [], venue = {}, options = {}) {
  const list = Array.isArray(events) ? events.filter((e) => e && typeof e === 'object') : [];
  const firstEventYear = list.length > 0 ? yearOfKey(list[0].event_date) : NaN;
  const taxYear = String(
    Number.isFinite(Number(options.year))
      ? Number(options.year)
      : (Number.isFinite(firstEventYear) ? firstEventYear : new Date().getFullYear())
  ).slice(0, 4).padStart(4, '0');

  const payerName = cleanFireText(venue?.name || venue?.payer_name || 'VENUE').toUpperCase();
  const payerEin = padZero(venue?.payer_ein || venue?.ein || '000000000', 9);
  const addr = parseAddressParts(venue);
  const tcc = padRight(options.tcc || '00000', 5);
  const testIndicator = options.testFile ? 'T' : ' ';

  const records = [];
  let seq = 1;

  // T Record -- Transmitter (750 chars)
  const tRec = [
    'T',                                   // 1
    taxYear,                               // 2-5
    ' ',                                   // 6 Prior Year Indicator
    payerEin,                              // 7-15 Transmitter TIN
    tcc,                                   // 16-20 TCC
    ' '.repeat(7),                         // 21-27 Blanks
    testIndicator,                         // 28 Test File Indicator
    ' ',                                   // 29 Foreign Entity Indicator
    padRight(payerName, 40),               // 30-69 Transmitter Name
    padRight('', 40),                      // 70-109 Transmitter Name Cont.
    padRight(payerName, 40),               // 110-149 Company Name
    padRight('', 40),                      // 150-189 Company Name Cont.
    padRight(addr.street, 40),             // 190-229 Company Mailing Address
    padRight(addr.city, 40),               // 230-269 Company City
    padRight(addr.state, 2),               // 270-271 Company State
    padRight(addr.zip, 9),                 // 272-280 Company ZIP
    ' '.repeat(15),                        // 281-295 Blanks
    padZero(list.length, 8),               // 296-303 Total Number of Payees
    ' '.repeat(196),                       // 304-499 Contact Info / Blanks
    padZero(seq++, 8),                     // 500-507 Record Sequence Number
    ' '.repeat(10),                        // 508-517 Blanks
    'I',                                   // 518 Vendor Indicator (In-house)
  ].join('');
  records.push(finishFireRecord(tRec));

  // A Record -- Payer (750 chars)
  const aRec = [
    'A',                                   // 1
    taxYear,                               // 2-5 Payment Year
    ' ',                                   // 6 Combined Fed/State Filer
    ' '.repeat(5),                         // 7-11 Blanks
    payerEin,                              // 12-20 Payer TIN
    nameControl(payerName),                // 21-24 Payer Name Control
    ' ',                                   // 25 Last Filing Indicator
    'W ',                                  // 26-27 Type of Return (W = Form W-2G)
    padRight('12', 16),                    // 28-43 Amount Codes per IRS Pub 1220 (1=Box 1 Reportable Winnings, 2=Box 4 Fed Tax Withheld)
    ' '.repeat(8),                         // 44-51 Blanks
    ' ',                                   // 52 Foreign Entity Indicator
    padRight(payerName, 40),               // 53-92 First Payer Name Line
    padRight('', 40),                      // 93-132 Second Payer Name Line
    '0',                                   // 133 Transfer Agent Indicator
    padRight(addr.street, 40),             // 134-173 Payer Shipping Address
    padRight(addr.city, 40),               // 174-213 Payer City
    padRight(addr.state, 2),               // 214-215 Payer State
    padRight(addr.zip, 9),                 // 216-224 Payer ZIP
    padRight(venue?.phone || '', 15),      // 225-239 Payer Telephone
    ' '.repeat(260),                       // 240-499 Blanks
    padZero(seq++, 8),                     // 500-507 Record Sequence Number
  ].join('');
  records.push(finishFireRecord(aRec));

  // B Records -- Payees (750 chars each)
  let totalNet = 0;
  let totalWithholding = 0;

  for (const evt of list) {
    const net = resolveNetAmount(evt);
    const withheld = resolveWithholdingAmount(evt);
    totalNet = roundMoney(totalNet + net);
    totalWithholding = roundMoney(totalWithholding + withheld);

    const winnerName = cleanFireText(evt.player_name || 'UNKNOWN PLAYER').toUpperCase();
    const tinType = evt.tin_status === 'on_file' ? '2' : ' ';
    const dateWon = String(evt.event_date || '').replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
    const wagerLabel = wagerTypeLabel(evt.event_type).toUpperCase();

    const bRec = [
      'B',                                 // 1
      taxYear,                             // 2-5 Payment Year
      ' ',                                 // 6 Corrected Return Indicator
      nameControl(winnerName),             // 7-10 Name Control
      tinType,                             // 11 Type of TIN (2=SSN/ITIN)
      '000000000',                         // 12-20 Payee TIN (not stored in DB; populate at filing)
      padRight(evt.id || '', 20),          // 21-40 Payer Account Number For Payee
      ' '.repeat(4),                       // 41-44 Payer Office Code
      ' '.repeat(10),                      // 45-54 Blanks
      centsField(net, 12),                 // 55-66 Payment Amount 1 (Box 1 Reportable Winnings)
      centsField(withheld, 12),            // 67-78 Payment Amount 2 (Box 4 Federal Income Tax Withheld per IRS Pub 1220)
      centsField(0, 12),                   // 79-90 Payment Amount 3
      centsField(0, 12),                   // 91-102 Payment Amount 4
      '0'.repeat(12 * 12),                 // 103-246 Payment Amounts 5-16
      ' ',                                 // 247 Foreign Country Indicator
      padRight(winnerName, 40),            // 248-287 First Payee Name Line
      padRight('', 40),                    // 288-327 Second Payee Name Line
      ' '.repeat(40),                      // 328-367 Blanks
      padRight('', 40),                    // 368-407 Payee Mailing Address
      ' '.repeat(40),                      // 408-447 Blanks
      padRight('', 40),                    // 448-487 Payee City
      '  ',                                // 488-489 Payee State
      ' '.repeat(9),                       // 490-498 Payee ZIP
      ' ',                                 // 499 Blank
      padZero(seq++, 8),                   // 500-507 Record Sequence Number
      ' '.repeat(36),                      // 508-543 Blanks
      ' ',                                 // 544 Second TIN Notice
      '  ',                                // 545-546 Blanks
      fireWagerTypeCode(evt.event_type),   // 547 Type of Wager Code
      dateWon,                             // 548-555 Date Won (YYYYMMDD)
      padRight(wagerLabel, 15),            // 556-570 Transaction
    ].join('');
    records.push(finishFireRecord(bRec));
  }

  // C Record -- End of Payer (750 chars)
  const cRec = [
    'C',                                   // 1
    padZero(list.length, 8),               // 2-9 Number of Payees
    ' '.repeat(6),                         // 10-15 Blanks
    centsField(totalNet, 18),              // 16-33 Control Total 1 (Box 1 Reportable Winnings)
    centsField(totalWithholding, 18),      // 34-51 Control Total 2 (Box 4 Federal Income Tax Withheld per IRS Pub 1220)
    centsField(0, 18),                     // 52-69 Control Total 3
    centsField(0, 18),                     // 70-87 Control Total 4
    '0'.repeat(12 * 18),                   // 88-303 Control Totals 5-16
    ' '.repeat(196),                       // 304-499 Blanks
    padZero(seq++, 8),                     // 500-507 Record Sequence Number
  ].join('');
  records.push(finishFireRecord(cRec));

  // F Record -- End of Transmission (750 chars)
  const fRec = [
    'F',                                   // 1
    padZero(1, 8),                         // 2-9 Number of 'A' Records
    '0'.repeat(21),                        // 10-30 Zeroes
    ' '.repeat(19),                        // 31-49 Blanks
    padZero(list.length, 8),               // 50-57 Total Number of Payees
    ' '.repeat(442),                       // 58-499 Blanks
    padZero(seq++, 8),                     // 500-507 Record Sequence Number
  ].join('');
  records.push(finishFireRecord(fRec));

  return records.join('\r\n');
}

export default {
  W2G_DELIVERY_METHODS,
  IRS_FIRE_RECORD_LENGTH,
  extractW2gDeliveryTag,
  stripW2gInternalTags,
  parseW2gDeliveryReceipt,
  stampW2gDeliveryNotes,
  buildIrsIrisW2gCsv,
  buildIrsFireW2gText,
};
