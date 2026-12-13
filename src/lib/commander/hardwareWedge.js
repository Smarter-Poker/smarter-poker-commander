/**
 * Global Hardware Barcode / MagStripe / AAMVA Driver's License Wedge Detector
 *
 * Detects rapid keyboard-wedge bursts from USB wired AND Bluetooth HID barcode/QR/RFID
 * scanners (including Socket Mobile S740 paired as a Bluetooth keyboard on macOS/iPadOS)
 * anywhere in Club Commander — even when staff haven't clicked a search input box.
 *
 * Bluetooth HID scanners transmit characters at connection-interval cadence (typically
 * 15–110ms, with Shift modifier packets interleaved before uppercase/punctuation chars).
 * Normal human typing (>= 200ms per char) is ignored completely.
 */

export const HARDWARE_SCAN_EVENT = 'commander-hardware-scan';
export const DEFAULT_MAX_INTERKEY_MS = 180;
export const DEFAULT_MIN_SCAN_LENGTH = 6;
export const DEFAULT_MAX_SCAN_LENGTH = 512;
export const DEFAULT_IDLE_FLUSH_MS = 220;

const STRUCTURED_SCAN_KINDS = new Set([
  'member_card',
  'satellite_voucher',
  'aamva_id',
  'magstripe',
]);

const MODIFIER_BRIDGE_KEYS = new Set(['Shift', 'CapsLock', 'Dead']);

/**
 * True when a parsed hardware scan represents a member card / QR / RFID code.
 * @param {object} parsed
 */
export function isMemberCardScan(parsed) {
  return Boolean(parsed && (parsed.kind === 'member_card' || parsed.kind === 'barcode_id'));
}

/**
 * Classify a scanned hardware payload into actionable member / card / ID types.
 * @param {string} raw
 */
export function classifyHardwareScan(raw) {
  const value = String(raw || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/g, '').trim();
  if (!value || value.length < DEFAULT_MIN_SCAN_LENGTH) {
    return { kind: 'unknown', raw: value, lookupQuery: '' };
  }

  // AAMVA PDF417 Driver's License header or field markers (ANSI / DCS / DAC)
  if (/^@\s*[\r\n]?.*ANSI\s+\d{6}/i.test(value) || (/\bDCS[A-Z]/i.test(value) && /\bDAC[A-Z]/i.test(value))) {
    const lastMatch = value.match(/DCS([^\r\n^]+)/i);
    const firstMatch = value.match(/DAC([^\r\n^]+)/i);
    const first = firstMatch ? firstMatch[1].trim() : '';
    const last = lastMatch ? lastMatch[1].trim() : '';
    const fullName = `${first} ${last}`.trim();
    return {
      kind: 'aamva_id',
      raw: value,
      firstName: first,
      lastName: last,
      fullName,
      lookupQuery: fullName || value.slice(0, 24),
    };
  }

  // MagStripe Track 1/2 (starts with %B or ;)
  if (/^%B\d{6,}\^([^/^]+)\/([^\^]+)\^/i.test(value)) {
    const m = value.match(/^%B\d{6,}\^([^/^]+)\/([^\^]+)\^/i);
    const last = m?.[1]?.trim() || '';
    const first = m?.[2]?.trim() || '';
    const fullName = `${first} ${last}`.trim();
    return {
      kind: 'magstripe',
      raw: value,
      firstName: first,
      lastName: last,
      fullName,
      lookupQuery: fullName,
    };
  }

  // Check-in URL QR codes (e.g. https://commander.smarter.poker/check-in/CMD-101-a1b2c3d4 or ?code=...)
  const checkInMatch = value.match(/\/check-in\/([^/?#]+)/i);
  if (checkInMatch && checkInMatch[1]) {
    let extracted = checkInMatch[1].trim();
    try { extracted = decodeURIComponent(extracted).trim(); } catch { /* keep raw */ }
    if (extracted) {
      return { kind: 'member_card', raw: value, code: extracted, lookupQuery: extracted };
    }
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      const qCode = u.searchParams.get('code') || u.searchParams.get('qr_code') || u.searchParams.get('member_number');
      if (qCode && qCode.trim()) {
        const extracted = qCode.trim();
        return { kind: 'member_card', raw: value, code: extracted, lookupQuery: extracted };
      }
    } catch { /* fall through */ }
  }

  // Club Commander member pass / staff badge / QR / satellite voucher codes
  if (/^SAT-[A-Z0-9-]{4,}$/i.test(value)) {
    return { kind: 'satellite_voucher', raw: value.toUpperCase(), code: value.toUpperCase(), lookupQuery: value.toUpperCase() };
  }

  // Preserve original case for CMD-/STAFF-/MBR-/SP- tokens so lowercase hex QR codes stay exact
  if (/^(CMD-|STAFF-|MBR-|SP-)[A-Za-z0-9-]{3,}$/i.test(value)) {
    return { kind: 'member_card', raw: value, code: value, lookupQuery: value };
  }

  // Pure hex/numeric RFID/NFC badge or barcode ID
  if (/^[A-Za-z0-9_-]{6,48}$/.test(value)) {
    return { kind: 'barcode_id', raw: value, code: value, lookupQuery: value };
  }

  return { kind: 'raw_scan', raw: value, lookupQuery: value.slice(0, 48) };
}

/**
 * Creates a stateful keydown detector for USB & Bluetooth HID wedge scanners.
 * Pure factory — easily testable in Vitest without DOM globals.
 */
export function createHardwareWedgeDetector({
  onScan,
  maxInterKeyMs = DEFAULT_MAX_INTERKEY_MS,
  minLength = DEFAULT_MIN_SCAN_LENGTH,
  maxLength = DEFAULT_MAX_SCAN_LENGTH,
  idleFlushMs = 0,
} = {}) {
  let buffer = '';
  let lastKeyTs = 0;
  let idleTimer = null;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const reset = () => {
    clearIdleTimer();
    buffer = '';
    lastKeyTs = 0;
  };

  const emitScan = (candidate) => {
    const parsed = classifyHardwareScan(candidate);
    if (parsed.kind === 'unknown') return false;
    if (typeof onScan === 'function') {
      onScan(parsed);
    }
    return true;
  };

  const flushIfStructured = () => {
    const candidate = buffer.trim();
    reset();
    if (candidate.length < minLength) return false;
    const parsed = classifyHardwareScan(candidate);
    if (!STRUCTURED_SCAN_KINDS.has(parsed.kind)) return false;
    if (typeof onScan === 'function') {
      onScan(parsed);
    }
    return true;
  };

  const scheduleIdleFlush = () => {
    clearIdleTimer();
    if (!idleFlushMs || idleFlushMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      flushIfStructured();
    }, idleFlushMs);
  };

  const handleKeyDown = (event, now = Date.now()) => {
    if (!event || event.ctrlKey || event.metaKey || event.altKey) return false;
    const key = String(event.key || '');
    const code = String(event.code || '');

    if (key === 'Enter' || key === 'Tab' || code === 'Enter' || code === 'NumpadEnter') {
      const candidate = buffer.trim();
      const elapsed = lastKeyTs > 0 ? now - lastKeyTs : Infinity;
      reset();
      if (candidate.length >= minLength && elapsed <= maxInterKeyMs * 3) {
        return emitScan(candidate);
      }
      return false;
    }

    // Bluetooth HID scanners (e.g. Socket Mobile S740) emit Shift packets before
    // uppercase letters and URL punctuation. Keep the burst timestamp alive across
    // modifier transitions so the scan buffer is never split mid-code.
    if (MODIFIER_BRIDGE_KEYS.has(key)) {
      if (buffer.length > 0 && lastKeyTs > 0 && now - lastKeyTs <= maxInterKeyMs) {
        lastKeyTs = now;
        scheduleIdleFlush();
      }
      return false;
    }

    if (key.length !== 1) return false;

    if (lastKeyTs > 0 && now - lastKeyTs > maxInterKeyMs) {
      buffer = key;
    } else {
      buffer = (buffer + key).slice(0, maxLength);
    }
    lastKeyTs = now;
    if (buffer.length >= minLength) {
      scheduleIdleFlush();
    } else {
      clearIdleTimer();
    }
    return false;
  };

  return {
    handleKeyDown,
    flushIfStructured,
    reset,
    getBuffer: () => buffer,
  };
}

/**
 * Default typing-target guard: skips inputs, textareas, selects, and contenteditable nodes.
 */
export function isEditableElement(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return false;
}

/**
 * Attach a capture-phase window keydown listener for Bluetooth/USB hardware wedge scanners.
 * Prevents the terminating Enter/Tab from accidentally re-clicking focused buttons, and
 * supports idle-flush for structured Commander QR tokens on scanners without a CR suffix.
 *
 * @returns {Function} cleanup disposer
 */
export function attachWindowHardwareWedge({
  onScan,
  shouldIgnoreTarget = isEditableElement,
  maxInterKeyMs = DEFAULT_MAX_INTERKEY_MS,
  idleFlushMs = DEFAULT_IDLE_FLUSH_MS,
} = {}) {
  if (typeof window === 'undefined') return () => {};
  const detector = createHardwareWedgeDetector({
    onScan,
    maxInterKeyMs,
    idleFlushMs,
  });

  const onKeyDown = (e) => {
    if (typeof shouldIgnoreTarget === 'function' && shouldIgnoreTarget(e.target)) {
      return;
    }
    const matched = detector.handleKeyDown(e);
    if (matched) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  window.addEventListener('keydown', onKeyDown, true);
  return () => {
    detector.reset();
    window.removeEventListener('keydown', onKeyDown, true);
  };
}

export default {
  HARDWARE_SCAN_EVENT,
  DEFAULT_MAX_INTERKEY_MS,
  DEFAULT_MIN_SCAN_LENGTH,
  DEFAULT_MAX_SCAN_LENGTH,
  DEFAULT_IDLE_FLUSH_MS,
  isMemberCardScan,
  classifyHardwareScan,
  createHardwareWedgeDetector,
  isEditableElement,
  attachWindowHardwareWedge,
};
