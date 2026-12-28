// @ts-check
/**
 * IRS Publication 1220 FIRE Fixed-Width 750-Character Form W-2G Batch Generator (P2-25).
 *
 * Emits exact 750-character ASCII records separated by CRLF (`\r\n`):
 *   - `T` Record: Transmitter header
 *   - `A` Record: Payer Form W-2G (`W `) header with Amount Codes `12` (Box 1 & Box 4)
 *   - `B` Record: Payee Form W-2G record with decrypted 9-digit Payee TIN (cols 12-20),
 *                 12-digit cents amounts, wager type code (col 547), and Date Won `YYYYMMDD` (cols 548-555)
 *   - `C` Record: End of Payer 18-digit control totals
 *   - `F` Record: End of Transmission summary
 */

/**
 * @typedef {object} IrsFireTaxEventInput
 * @property {string | number | null} [id]
 * @property {number | string | null} [gross_amount]
 * @property {number | string | null} [buy_in]
 * @property {number | string | null} [net_amount]
 * @property {boolean} [withholding_required]
 * @property {number | string | null} [withholding_amount]
 * @property {string | null} [player_name]
 * @property {string | null} [recipient_tin]
 * @property {string | null} [tin_type]
 * @property {string | null} [event_date]
 * @property {string | null} [event_type]
 * @property {string | null} [transaction_label]
 * @property {string | null} [winner_address]
 * @property {string | null} [winner_city]
 * @property {string | null} [winner_state]
 * @property {string | null} [winner_zip]
 */

/**
 * @typedef {object} IrsFirePayerInput
 * @property {string | null} [name]
 * @property {string | null} [payer_name]
 * @property {string | null} [ein]
 * @property {string | null} [payer_ein]
 * @property {string | null} [address]
 * @property {string | null} [street]
 * @property {string | null} [city]
 * @property {string | null} [state]
 * @property {string | null} [zip]
 * @property {string | null} [phone]
 * @property {string | null} [tcc]
 */

/**
 * @typedef {object} GenerateIrsFireBatchOptions
 * @property {ReadonlyArray<IrsFireTaxEventInput>} [events]
 * @property {IrsFirePayerInput} [payer]
 * @property {number | string} [taxYear]
 * @property {boolean} [testFile]
 */

/**
 * @typedef {object} IrsFireBatchResult
 * @property {string} content
 * @property {string[]} lines
 * @property {number} recordCount
 * @property {number} payeeCount
 * @property {number} totalBox1Cents
 * @property {number} totalBox4Cents
 */

export const IRS_PUB1220_RECORD_LEN = 750;

/**
 * @param {unknown} raw
 * @returns {string}
 */
function asciiClean(raw) {
  return String(raw ?? '')
    .replace(/[\r\n\t]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[^\x20-\x7E]/g, ' ')
    .trim();
}

/**
 * @param {unknown} raw
 * @param {number} len
 * @returns {string}
 */
function padRight(raw, len) {
  const s = asciiClean(raw);
  return s.length >= len ? s.slice(0, len) : s.padEnd(len, ' ');
}

/**
 * @param {unknown} raw
 * @param {number} len
 * @returns {string}
 */
function padZero(raw, len) {
  const digits = String(raw ?? '').replace(/[^0-9]/g, '');
  return digits.length >= len ? digits.slice(-len) : digits.padStart(len, '0');
}

/**
 * @param {unknown} amount
 * @returns {number}
 */
function toCents(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

/**
 * @param {unknown} fullName
 * @returns {string}
 */
function deriveNameControl(fullName) {
  const parts = asciiClean(fullName).toUpperCase().split(/\s+/).filter(Boolean);
  const last = parts.length > 1 ? parts[parts.length - 1] : (parts[0] || '');
  return padRight(last.replace(/[^A-Z0-9]/g, ''), 4);
}

/**
 * @param {unknown} eventType
 * @returns {string}
 */
function wagerCodeForType(eventType) {
  return String(eventType || '').toLowerCase() === 'tournament_win' ? '5' : '8';
}

/**
 * @param {string} rawRecord
 * @returns {string}
 */
function exact750(rawRecord) {
  const s = rawRecord.length > IRS_PUB1220_RECORD_LEN
    ? rawRecord.slice(0, IRS_PUB1220_RECORD_LEN)
    : rawRecord.padEnd(IRS_PUB1220_RECORD_LEN, ' ');
  return s;
}

/**
 * @param {IrsFirePayerInput} [payer]
 * @returns {{ street: string, city: string, state: string, zip: string }}
 */
function splitAddress(payer = {}) {
  if (payer.city || payer.state || payer.zip) {
    return {
      street: asciiClean(payer.address || payer.street || '').toUpperCase(),
      city: asciiClean(payer.city || '').toUpperCase(),
      state: asciiClean(payer.state || '').toUpperCase().slice(0, 2),
      zip: String(payer.zip || '').replace(/[^0-9]/g, '').slice(0, 9),
    };
  }
  const parts = asciiClean(payer.address || '').split(',').map((p) => p.trim()).filter(Boolean);
  const street = (parts[0] || '').toUpperCase();
  const city = (parts[1] || '').toUpperCase();
  const stZip = parts[2] || '';
  const m = stZip.match(/^([A-Za-z]{2})\s*(\d{5}(?:-?\d{4})?)?/);
  return {
    street,
    city,
    state: m ? m[1].toUpperCase() : '',
    zip: m && m[2] ? m[2].replace(/[^0-9]/g, '').slice(0, 9) : '',
  };
}

/**
 * Generate IRS Publication 1220 Form W-2G FIRE fixed-width file.
 *
 * @param {GenerateIrsFireBatchOptions} [params]
 * @returns {IrsFireBatchResult}
 */
export function generateIrsFireW2gBatch({
  events = [],
  payer = {},
  taxYear = new Date().getFullYear(),
  testFile = false,
} = {}) {
  const safeEvents = Array.isArray(events) ? events.filter((e) => e && typeof e === 'object') : [];
  const yearStr = padZero(taxYear, 4);
  const payerName = asciiClean(payer.name || payer.payer_name || 'CLUB COMMANDER VENUE').toUpperCase();
  const payerEin = padZero(payer.ein || payer.payer_ein || '000000000', 9);
  const tcc = padRight(String(payer.tcc || '00000').toUpperCase(), 5);
  const addr = splitAddress(payer);
  const testFlag = testFile ? 'T' : ' ';

  /** @type {string[]} */
  const lines = [];
  let seq = 1;

  // 1. T Record (Transmitter)
  lines.push(exact750([
    'T',
    yearStr,
    ' ',
    payerEin,
    tcc,
    ' '.repeat(7),
    testFlag,
    ' ',
    padRight(payerName, 40),
    padRight('', 40),
    padRight(payerName, 40),
    padRight('', 40),
    padRight(addr.street, 40),
    padRight(addr.city, 40),
    padRight(addr.state, 2),
    padRight(addr.zip, 9),
    ' '.repeat(15),
    padZero(safeEvents.length, 8),
    ' '.repeat(196),
    padZero(seq++, 8),
    ' '.repeat(10),
    'I',
  ].join('')));

  // 2. A Record (Payer - Return Type 'W ' for Form W-2G)
  lines.push(exact750([
    'A',
    yearStr,
    ' ',
    ' '.repeat(5),
    payerEin,
    deriveNameControl(payerName),
    ' ',
    'W ',
    padRight('12', 16),
    ' '.repeat(8),
    ' ',
    padRight(payerName, 40),
    padRight('', 40),
    '0',
    padRight(addr.street, 40),
    padRight(addr.city, 40),
    padRight(addr.state, 2),
    padRight(addr.zip, 9),
    padRight(payer.phone || '', 15),
    ' '.repeat(260),
    padZero(seq++, 8),
  ].join('')));

  // 3. B Records (Payee Form W-2G)
  let totalBox1Cents = 0;
  let totalBox4Cents = 0;

  for (const evt of safeEvents) {
    const grossCents = toCents(evt.gross_amount);
    const wagerCents = toCents(evt.buy_in);
    const box1Cents = evt.net_amount !== null && evt.net_amount !== undefined && evt.net_amount !== ''
      ? toCents(evt.net_amount)
      : Math.max(0, grossCents - wagerCents);
    const box4Cents = evt.withholding_required === false ? 0 : toCents(evt.withholding_amount);

    totalBox1Cents += box1Cents;
    totalBox4Cents += box4Cents;

    const winnerName = asciiClean(evt.player_name || 'UNKNOWN WINNER').toUpperCase();
    const rawTinDigits = String(evt.recipient_tin || '').replace(/[^0-9]/g, '');
    const hasValidTin = /^\d{9}$/.test(rawTinDigits) && rawTinDigits !== '000000000';
    const payeeTin = hasValidTin ? rawTinDigits : '000000000';
    const tinTypeIndicator = hasValidTin ? (evt.tin_type === 'ein' ? '1' : '2') : ' ';
    const dateWon = padZero(String(evt.event_date || `${yearStr}0101`).replace(/[^0-9]/g, '').slice(0, 8), 8);
    const payeeAddr = splitAddress({
      address: evt.winner_address || '',
      city: evt.winner_city || '',
      state: evt.winner_state || '',
      zip: evt.winner_zip || '',
    });

    lines.push(exact750([
      'B',
      yearStr,
      ' ',
      deriveNameControl(winnerName),
      tinTypeIndicator,
      payeeTin,
      padRight(evt.id || '', 20),
      ' '.repeat(4),
      ' '.repeat(10),
      padZero(box1Cents, 12),
      padZero(box4Cents, 12),
      padZero(0, 12),
      padZero(0, 12),
      '0'.repeat(12 * 12),
      ' ',
      padRight(winnerName, 40),
      padRight('', 40),
      ' '.repeat(40),
      padRight(payeeAddr.street, 40),
      ' '.repeat(40),
      padRight(payeeAddr.city, 40),
      padRight(payeeAddr.state, 2),
      padRight(payeeAddr.zip, 9),
      ' ',
      padZero(seq++, 8),
      ' '.repeat(36),
      ' ',
      '  ',
      wagerCodeForType(evt.event_type),
      dateWon,
      padRight(evt.transaction_label || evt.event_type || 'POKER TOURN', 15),
    ].join('')));
  }

  // 4. C Record (End of Payer Control Totals)
  lines.push(exact750([
    'C',
    padZero(safeEvents.length, 8),
    ' '.repeat(6),
    padZero(totalBox1Cents, 18),
    padZero(totalBox4Cents, 18),
    padZero(0, 18),
    padZero(0, 18),
    '0'.repeat(12 * 18),
    ' '.repeat(196),
    padZero(seq++, 8),
  ].join('')));

  // 5. F Record (End of Transmission)
  lines.push(exact750([
    'F',
    padZero(1, 8),
    '0'.repeat(21),
    ' '.repeat(19),
    padZero(safeEvents.length, 8),
    ' '.repeat(442),
    padZero(seq++, 8),
  ].join('')));

  return {
    content: lines.join('\r\n'),
    lines,
    recordCount: lines.length,
    payeeCount: safeEvents.length,
    totalBox1Cents,
    totalBox4Cents,
  };
}

export default {
  IRS_PUB1220_RECORD_LEN,
  generateIrsFireW2gBatch,
};
