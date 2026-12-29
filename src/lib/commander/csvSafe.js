// @ts-check
/**
 * Formula-Safe CSV Cell Escaping Utility (P6-11 / P6-24)
 *
 * Neutralizes spreadsheet formula injection triggers (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * across Microsoft Excel, LibreOffice Calc, and Google Sheets while preserving
 * RFC 4180 double-quote escaping.
 *
 * Rule 0: Zero em-dashes, zero en-dashes, zero emojis.
 */

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@]|^[\t\r]/;

/**
 * Escape a single CSV cell value against RFC 4180 delimiters and spreadsheet formula injection.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function csvEscape(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '0';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  const raw = String(value);
  let safe = raw;
  if (FORMULA_TRIGGER_RE.test(safe)) {
    safe = `'${safe}`;
  }
  if (
    safe.includes(',')
    || safe.includes('"')
    || safe.includes('\n')
    || safe.includes('\r')
    || safe !== raw
  ) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Encode a 2D array of rows into an RFC 4180 formula-safe CSV string.
 *
 * @param {Array<Array<unknown>>} rows
 * @param {{ includeBom?: boolean, lineEnding?: string }} [options]
 * @returns {string}
 */
export function encodeSafeCsvRows(rows, options = {}) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const lineEnding = typeof options?.lineEnding === 'string' ? options.lineEnding : '\r\n';
  const body = safeRows
    .map((row) => (Array.isArray(row) ? row : [row]).map(csvEscape).join(','))
    .join(lineEnding);
  const prefix = options?.includeBom ? '\uFEFF' : '';
  return body ? `${prefix}${body}${lineEnding}` : prefix;
}

export const csvSafeCell = csvEscape;

export default {
  csvEscape,
  csvSafeCell,
  encodeSafeCsvRows,
};
