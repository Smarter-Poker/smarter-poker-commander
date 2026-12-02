/**
 * ESC/POS Thermal Receipt Encoder & WebSerial/WebUSB Direct Print Bridge
 * Zero-dependency 80mm thermal receipt generator + direct hardware print helper.
 */

export const SILENT_AUTOPRINT_KEY = 'commander_silent_autoprint';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;
const LINE_WIDTH = 42;

let _connectedPort = null;

function sanitizeAscii(text) {
  return String(text ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u00B7|\u2022/g, '*')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function pushText(bytes, text) {
  const clean = sanitizeAscii(text);
  for (let i = 0; i < clean.length; i++) {
    bytes.push(clean.charCodeAt(i) & 0x7f);
  }
}

function pushLine(bytes, text = '') {
  if (text) pushText(bytes, text);
  bytes.push(LF);
}

function formatKeyValueLine(label, value, width = LINE_WIDTH) {
  const left = sanitizeAscii(label).trim();
  const right = sanitizeAscii(value).trim();
  if (!right) return left;
  if (!left) return right;
  const gap = width - left.length - right.length;
  if (gap >= 1) {
    return `${left}${' '.repeat(gap)}${right}`;
  }
  const maxLeft = Math.max(4, width - right.length - 1);
  return `${left.slice(0, maxLeft)} ${right}`;
}

/**
 * Encode a structured receipt into raw ESC/POS bytes.
 *
 * Includes:
 *  - ESC @ printer initialization
 *  - Centered bold venue header & receipt title
 *  - Left-aligned key/value or string detail lines
 *  - Optional emphasized total row
 *  - Centered footer, paper feed, and GS V partial cut
 *
 * @param {object} receipt
 * @param {string} [receipt.venueName]
 * @param {string} [receipt.title]
 * @param {Array<string|{label?:string,value?:string|number}>} [receipt.lines]
 * @param {string|number} [receipt.total]
 * @param {string|string[]} [receipt.footer]
 * @returns {Uint8Array}
 */
export function buildEscPosReceipt({
  venueName = '',
  title = '',
  lines = [],
  total = '',
  footer = '',
} = {}) {
  const bytes = [];
  const divider = '-'.repeat(LINE_WIDTH);
  const doubleDivider = '='.repeat(LINE_WIDTH);

  // ESC @ — Initialize printer
  bytes.push(ESC, 0x40);

  // Centered bold header
  bytes.push(ESC, 0x61, 0x01); // Align center
  bytes.push(ESC, 0x45, 0x01); // Bold ON

  if (venueName) {
    bytes.push(GS, 0x21, 0x11); // Double width & height
    pushLine(bytes, String(venueName).trim());
    bytes.push(GS, 0x21, 0x00); // Normal character size
  }

  if (title) {
    pushLine(bytes, String(title).trim());
  }

  bytes.push(ESC, 0x45, 0x00); // Bold OFF
  if (venueName || title) {
    pushLine(bytes, doubleDivider);
  }

  // Left-aligned body lines
  bytes.push(ESC, 0x61, 0x00); // Align left
  const safeLines = Array.isArray(lines) ? lines : [];
  for (const item of safeLines) {
    if (item === null || item === undefined) continue;
    if (typeof item === 'object') {
      const label = item.label ?? item.key ?? '';
      const value = item.value ?? '';
      pushLine(bytes, formatKeyValueLine(label, value));
    } else {
      pushLine(bytes, String(item));
    }
  }

  // Optional total row
  const totalText = total !== null && total !== undefined ? String(total).trim() : '';
  if (totalText) {
    pushLine(bytes, divider);
    bytes.push(ESC, 0x45, 0x01); // Bold ON
    pushLine(bytes, formatKeyValueLine('TOTAL', totalText));
    bytes.push(ESC, 0x45, 0x00); // Bold OFF
  }

  // Optional centered footer
  const footerLines = Array.isArray(footer)
    ? footer.filter(Boolean)
    : (footer ? String(footer).split('\n').filter(Boolean) : []);
  if (footerLines.length > 0) {
    pushLine(bytes, divider);
    bytes.push(ESC, 0x61, 0x01); // Align center
    for (const fl of footerLines) {
      pushLine(bytes, String(fl).trim());
    }
  }

  // Feed 4 lines before partial cut
  bytes.push(LF, LF, LF, LF);

  // GS V 1 — Partial cut
  bytes.push(GS, 0x56, 0x01);

  return new Uint8Array(bytes);
}

/**
 * Returns true if the current browser exposes WebSerial or WebUSB.
 */
export function isDirectPrintSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.serial || navigator.usb);
}

/**
 * Returns true when Silent Auto-Print is enabled in localStorage.
 */
export function isSilentAutoPrintEnabled() {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    const val = window.localStorage.getItem(SILENT_AUTOPRINT_KEY);
    return val === '1' || val === 'true' || val === 'on';
  } catch {
    return false;
  }
}

/**
 * Persists the Silent Auto-Print preference in localStorage.
 * @param {boolean} enabled
 * @returns {boolean}
 */
export function setSilentAutoPrintEnabled(enabled) {
  const next = Boolean(enabled);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SILENT_AUTOPRINT_KEY, next ? 'true' : 'false');
    } catch {
      /* ignore storage quota/privacy errors */
    }
  }
  return next;
}

/**
 * Returns true when a WebSerial thermal printer port is currently connected.
 */
export function isThermalPrinterConnected() {
  return Boolean(_connectedPort && _connectedPort.writable);
}

/**
 * Disconnect and clear the cached thermal printer port handle.
 */
export async function disconnectThermalPrinter() {
  const port = _connectedPort;
  _connectedPort = null;
  if (port && typeof port.close === 'function') {
    try {
      await port.close();
    } catch {
      /* ignore close errors */
    }
  }
}

/**
 * Request and open a WebSerial thermal printer port (defaults to 9600 baud,
 * with automatic 115200 baud fallback if the device rejects 9600).
 *
 * @param {{ baudRate?: number }} [options]
 * @returns {Promise<{ connected: boolean, port?: object, baudRate?: number, error?: string }>}
 */
export async function connectThermalPrinter(options = {}) {
  if (typeof navigator === 'undefined' || !navigator.serial || typeof navigator.serial.requestPort !== 'function') {
    return {
      connected: false,
      error: 'Direct WebSerial Printing Is Not Supported In This Browser.',
    };
  }

  try {
    const port = await navigator.serial.requestPort();
    if (!port) {
      return { connected: false, error: 'No Printer Port Selected.' };
    }

    const preferredBaud = Number(options.baudRate) === 115200 ? 115200 : (Number(options.baudRate) || 9600);
    const fallbackBaud = preferredBaud === 9600 ? 115200 : 9600;
    let activeBaud = preferredBaud;

    if (!port.writable) {
      try {
        await port.open({ baudRate: preferredBaud });
      } catch (openErr) {
        if (openErr?.name === 'InvalidStateError') {
          // Port already open
        } else {
          await port.open({ baudRate: fallbackBaud });
          activeBaud = fallbackBaud;
        }
      }
    }

    _connectedPort = port;
    return { connected: true, port, baudRate: activeBaud };
  } catch (err) {
    if (err?.name === 'NotFoundError') {
      return { connected: false, error: 'Printer Selection Cancelled.' };
    }
    return {
      connected: false,
      error: err?.message || 'Could Not Connect To Thermal Printer.',
    };
  }
}

/**
 * Write ESC/POS bytes directly to the connected WebSerial printer.
 * Accepts either a pre-encoded Uint8Array or a receipt config object.
 * Returns `{ printed: false, fallback: true }` when no direct printer is connected
 * so callers can seamlessly fall back to browser printing.
 *
 * @param {Uint8Array|object} receipt
 * @returns {Promise<{ printed: boolean, fallback: boolean, bytesWritten?: number, error?: string }>}
 */
export async function printEscPosReceipt(receipt) {
  if (!_connectedPort || !_connectedPort.writable) {
    return { printed: false, fallback: true };
  }

  const bytes = receipt instanceof Uint8Array
    ? receipt
    : buildEscPosReceipt(receipt && typeof receipt === 'object' ? receipt : {});

  let writer = null;
  try {
    writer = _connectedPort.writable.getWriter();
    await writer.write(bytes);
    return { printed: true, fallback: false, bytesWritten: bytes.length };
  } catch (err) {
    _connectedPort = null;
    return {
      printed: false,
      fallback: true,
      error: err?.message || 'Thermal Printer Write Failed.',
    };
  } finally {
    if (writer) {
      try { writer.releaseLock(); } catch { /* ignore */ }
    }
  }
}
