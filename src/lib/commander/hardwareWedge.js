/**
 * Global Hardware Barcode / MagStripe / AAMVA Driver's License Wedge Detector
 *
 * Detects rapid keyboard-wedge bursts (typically < 45ms inter-keystroke delay,
 * terminated by Enter/Tab, length >= 6 chars) from USB or Bluetooth barcode/RFID
 * scanners anywhere in Club Commander — even when staff haven't clicked a search
 * input box. Normal human typing (> 80ms per char) is ignored completely.
 */

export const HARDWARE_SCAN_EVENT = 'commander-hardware-scan';
export const DEFAULT_MAX_INTERKEY_MS = 55;
export const DEFAULT_MIN_SCAN_LENGTH = 6;
export const DEFAULT_MAX_SCAN_LENGTH = 512;

/**
 * Classify a scanned hardware payload into actionable member / card / ID types.
 * @param {string} raw
 */
export function classifyHardwareScan(raw) {
  const value = String(raw || '').trim();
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
 * Creates a stateful keydown detector for hardware wedge scanners.
 * Pure factory — easily testable in Vitest without DOM globals.
 */
export function createHardwareWedgeDetector({
  onScan,
  maxInterKeyMs = DEFAULT_MAX_INTERKEY_MS,
  minLength = DEFAULT_MIN_SCAN_LENGTH,
  maxLength = DEFAULT_MAX_SCAN_LENGTH,
} = {}) {
  let buffer = '';
  let lastKeyTs = 0;

  const reset = () => {
    buffer = '';
    lastKeyTs = 0;
  };

  const handleKeyDown = (event, now = Date.now()) => {
    if (!event || event.ctrlKey || event.metaKey || event.altKey) return false;
    const key = String(event.key || '');

    if (key === 'Enter' || key === 'Tab') {
      const candidate = buffer.trim();
      const elapsed = lastKeyTs > 0 ? now - lastKeyTs : Infinity;
      reset();
      if (candidate.length >= minLength && elapsed <= maxInterKeyMs * 3) {
        const parsed = classifyHardwareScan(candidate);
        if (typeof onScan === 'function') {
          onScan(parsed);
        }
        return true;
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
    return false;
  };

  return { handleKeyDown, reset, getBuffer: () => buffer };
}

export default {
  HARDWARE_SCAN_EVENT,
  classifyHardwareScan,
  createHardwareWedgeDetector,
};
