/**
 * Global Hardware Barcode / MagStripe / AAMVA Driver's License Wedge Detector
 *
 * Detects rapid keyboard-wedge bursts from USB wired AND Bluetooth HID barcode/QR/RFID
 * scanners (including Socket Mobile S740 paired as a Bluetooth keyboard on macOS/iPadOS)
 * anywhere in Club Commander - even when staff haven't clicked a search input box.
 *
 * Supports:
 * - Member QR cards & check-in URLs (CMD-, MBR-, SP-, /check-in/..., ?code=...)
 * - Staff / Dealer QR badges (STAFF-..., DLR-..., EMP-...)
 * - Multi-line AAMVA PDF417 Driver's Licenses scanned by 2D imagers like Socket S740
 * - AAMVA & payment MagStripe tracks
 * - Bluetooth HID inter-keystroke jitter, Shift/CapsLock bridges, Caps-Lock / prefix
 *   normalization, duplicate-scan cooldown, and live diagnostic timing stats.
 */

import {
  HARDWARE_SCAN_EVENT,
  isHardwareWedgeBurstActive,
  markHardwareWedgeBurstUntil,
  resetHardwareWedgeBurstStateForTests,
} from './hardwareWedgeState';

export {
  HARDWARE_SCAN_EVENT,
  isHardwareWedgeBurstActive,
  resetHardwareWedgeBurstStateForTests,
};
export const DEFAULT_MAX_INTERKEY_MS = 180;
export const DEFAULT_MIN_SCAN_LENGTH = 6;
export const DEFAULT_MAX_SCAN_LENGTH = 2048;
export const DEFAULT_IDLE_FLUSH_MS = 220;
export const DEFAULT_AAMVA_IDLE_FLUSH_MS = 320;
export const DEFAULT_DUPLICATE_WINDOW_MS = 1500;

const STRUCTURED_SCAN_KINDS = new Set([
  'member_card',
  'staff_badge',
  'bag_tag',
  'receipt_verify',
  'satellite_voucher',
  'aamva_id',
  'magstripe',
]);

const MODIFIER_BRIDGE_KEYS = new Set(['Shift', 'CapsLock', 'Dead']);
const STAFF_BADGE_PREFIX_RE = /^(?:STAFF|DLR|EMP)-[A-Za-z0-9-]{2,}$/i;

/**
 * True when a parsed hardware scan represents a member card / QR / RFID code.
 * Explicitly excludes staff badges so STAFF-... scans never collide with member listeners.
 * @param {object} parsed
 */
export function isMemberCardScan(parsed) {
  if (!parsed || isStaffBadgeScan(parsed)) return false;
  return parsed.kind === 'member_card' || parsed.kind === 'barcode_id';
}

/**
 * True when a parsed hardware scan represents a staff / dealer badge QR code.
 * Recognizes STAFF-, DLR-, and EMP- prefixes.
 * @param {object} parsed
 */
export function isStaffBadgeScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'staff_badge') return true;
  const code = String(parsed.code || parsed.raw || '').trim();
  return STAFF_BADGE_PREFIX_RE.test(code);
}

/**
 * True when a parsed hardware scan represents a multi-day tournament Bag & Tag QR code.
 * @param {object} parsed
 */
export function isBagTagScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'bag_tag') return true;
  const code = String(parsed.code || parsed.raw || '').trim();
  return /^BAG-[A-Za-z0-9-]{4,128}$/i.test(code);
}

/**
 * True when a parsed hardware scan represents a driver's license (PDF417 or MagStripe).
 * @param {object} parsed
 */
export function isDriverLicenseScan(parsed) {
  return Boolean(parsed && (parsed.kind === 'aamva_id' || parsed.kind === 'magstripe'));
}

const SIGNED_RECEIPT_TOKEN_RE = /^v1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}$/;

/**
 * Extract a signed receipt/voucher verification token (`v1.<payload>.<sig>`) from
 * either a full `/commander/verify-receipt?t=...` URL or a raw token string.
 */
export function extractReceiptVerifyToken(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  if (SIGNED_RECEIPT_TOKEN_RE.test(value)) return value;
  const queryMatch = value.match(/\/verify-receipt\b[^#]*?[?&](?:t|token)=([^&#]+)/i);
  if (queryMatch && queryMatch[1]) {
    let tok = queryMatch[1].trim();
    try { tok = decodeURIComponent(tok).trim(); } catch { /* keep raw */ }
    if (SIGNED_RECEIPT_TOKEN_RE.test(tok)) return tok;
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      if (/\/verify-receipt\/?$/i.test(u.pathname)) {
        const tok = String(u.searchParams.get('t') || u.searchParams.get('token') || '').trim();
        if (SIGNED_RECEIPT_TOKEN_RE.test(tok)) return tok;
      }
    } catch { /* ignore */ }
  }
  return '';
}

/**
 * True when a parsed hardware scan represents a signed Club Commander receipt / voucher QR.
 * @param {object} parsed
 */
export function isReceiptVerifyScan(parsed) {
  return Boolean(parsed && parsed.kind === 'receipt_verify' && parsed.token);
}

/**
 * Normalize minor hardware-wedge quirks (STX/ETX wrappers, stray leading/trailing
 * prefix characters on structured prefixes, and Caps-Lock prefix inversion).
 */
export function normalizeHardwareToken(raw) {
  let value = String(raw || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  // Strip stray leading '?' or ']' prefix some scanners inject before structured tokens
  const strippedNoise = value.replace(/^[?\]~]+(?=(?:https?:\/\/|CMDV2\.|CMD-|STAFF-|DLR-|EMP-|MBR-|SP-|SAT-|BAG-|v1\.))/i, '');
  if (strippedNoise !== value) {
    value = strippedNoise.replace(/[?~]+$/, '').trim();
  }
  // Normalize rotating mobile pass prefix casing ("cmdv2." -> "CMDV2.")
  if (/^cmdv2\./i.test(value)) {
    value = `CMDV2.${value.slice(6)}`;
  }
  // Normalize known structured prefix casing (e.g. "cmd-1996-abc" -> "CMD-1996-abc")
  // while preserving the suffix case so lowercase hex QR codes stay exact.
  const prefixMatch = value.match(/^(cmd|staff|dlr|emp|mbr|sp|sat|bag)-([A-Za-z0-9-]{2,})$/i);
  if (prefixMatch) {
    value = `${prefixMatch[1].toUpperCase()}-${prefixMatch[2]}`;
  }
  return value;
}

/**
 * True when a partial buffer looks like the beginning of a multi-line AAMVA PDF417 scan.
 * Prevents embedded Enter keys inside AAMVA payloads from splitting the scan on line 1.
 */
function isAamvaMultiLineBuffer(buf) {
  if (!buf) return false;
  const trimmed = buf.replace(/^[\x00-\x1F]+/, '');
  if (!trimmed) return false;
  if (trimmed === '@' || trimmed.startsWith('@\n') || trimmed.startsWith('@\r')) return true;
  if (/^@?[\r\n\s]*ANSI\s*\d{0,6}/i.test(trimmed)) return true;
  if (/^@?[\r\n\s]*AAMVA/i.test(trimmed)) return true;
  if (/\bANSI\s+\d{6}/i.test(trimmed) || (/\bDCS[A-Z]/i.test(trimmed) && trimmed.length >= 12)) {
    return true;
  }
  return false;
}

/**
 * Classify a scanned hardware payload into actionable member / card / staff / ID types.
 * @param {string} raw
 */
export function classifyHardwareScan(raw) {
  const value = normalizeHardwareToken(raw);
  if (!value || value.length < DEFAULT_MIN_SCAN_LENGTH) {
    return { kind: 'unknown', raw: value, lookupQuery: '' };
  }

  // AAMVA PDF417 Driver's License header or field markers (ANSI / AAMVA / DCS + DAC)
  if (
    /^@\s*[\r\n]?.*(?:ANSI|AAMVA)\s+\d{6}/i.test(value) ||
    /\bANSI\s+\d{6}/i.test(value) ||
    (/\bDCS[A-Z]/i.test(value) && (/\bDAC[A-Z]/i.test(value) || /\bDCT[A-Z]/i.test(value) || /\bDAQ[A-Z0-9]/i.test(value)))
  ) {
    const lastMatch = value.match(/DCS([^\r\n^]+)/i);
    const firstMatch = value.match(/(?:DAC|DCT)([^\r\n^]+)/i);
    const idMatch = value.match(/DAQ([^\r\n^]+)/i);
    const first = firstMatch ? firstMatch[1].trim() : '';
    const last = lastMatch ? lastMatch[1].trim() : '';
    const idNumber = idMatch ? idMatch[1].trim() : '';
    const fullName = `${first} ${last}`.trim();
    return {
      kind: 'aamva_id',
      raw: value,
      firstName: first,
      lastName: last,
      idNumber,
      fullName,
      lookupQuery: fullName || idNumber || value.slice(0, 24),
    };
  }

  // AAMVA MagStripe (e.g. %NVLAS VEGAS^VARGAS$ELENA^...?;636049...=...) or Track 1/2 (%B...^LAST/FIRST^)
  if (/^%[A-Z]{2}[^^]{1,20}\^([A-Z'-]+)\$([A-Z'-]+)/i.test(value)) {
    const m = value.match(/^%[A-Z]{2}[^^]{1,20}\^([A-Z'-]+)\$([A-Z'-]+)/i);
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

  // Signed Receipt / Voucher Verification QR URLs or raw v1 tokens
  const receiptToken = extractReceiptVerifyToken(value);
  if (receiptToken) {
    return {
      kind: 'receipt_verify',
      raw: value,
      token: receiptToken,
      code: receiptToken,
      lookupQuery: receiptToken,
    };
  }

  // Rotating Signed Mobile Pass QR (`CMDV2.<venueId>.<memberId>.<window>.<sig>`)
  if (/^CMDV2\.[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9-]{4,64}\.\d{5,14}\.[a-f0-9]{16}$/i.test(value)) {
    return { kind: 'member_card', raw: value, code: value, lookupQuery: value };
  }

  // Check-in URL QR codes (e.g. https://commander.smarter.poker/check-in/CMD-101-a1b2c3d4 or ?code=...)
  const checkInMatch = value.match(/\/check-in\/([^/?#]+)/i);
  if (checkInMatch && checkInMatch[1]) {
    let extracted = checkInMatch[1].trim();
    try { extracted = decodeURIComponent(extracted).trim(); } catch { /* keep raw */ }
    extracted = normalizeHardwareToken(extracted);
    if (extracted) {
      const kind = STAFF_BADGE_PREFIX_RE.test(extracted) ? 'staff_badge' : 'member_card';
      return { kind, raw: value, code: extracted, lookupQuery: extracted };
    }
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      const qCode = u.searchParams.get('code') || u.searchParams.get('qr_code') || u.searchParams.get('member_number');
      if (qCode && qCode.trim()) {
        const extracted = normalizeHardwareToken(qCode.trim());
        const kind = STAFF_BADGE_PREFIX_RE.test(extracted) ? 'staff_badge' : 'member_card';
        return { kind, raw: value, code: extracted, lookupQuery: extracted };
      }
    } catch { /* fall through */ }
  }

  // Club Commander satellite voucher codes
  if (/^SAT-[A-Z0-9-]{4,}$/i.test(value)) {
    const up = value.toUpperCase();
    return { kind: 'satellite_voucher', raw: up, code: up, lookupQuery: up };
  }

  // Multi-day tournament Bag & Tag QR codes (`BAG-<tournamentId>-<entryId>` or `BAG-<entryId>`)
  if (/^BAG-[A-Za-z0-9-]{4,128}$/i.test(value)) {
    return { kind: 'bag_tag', raw: value, code: value, lookupQuery: value };
  }

  // Staff / dealer QR badges (STAFF-, DLR-, EMP-) preserve original suffix case (classified strictly as 'staff_badge', never 'member_card')
  if (STAFF_BADGE_PREFIX_RE.test(value)) {
    return { kind: 'staff_badge', raw: value, code: value, lookupQuery: value };
  }

  // Preserve original suffix case for CMD-/MBR-/SP- member tokens so lowercase hex QR codes stay exact
  if (/^(CMD-|MBR-|SP-)[A-Za-z0-9-]{3,}$/i.test(value)) {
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
 * Pure factory - easily testable in Vitest without DOM globals.
 */
export function createHardwareWedgeDetector({
  onScan,
  onDuplicate,
  onKeystroke,
  maxInterKeyMs = DEFAULT_MAX_INTERKEY_MS,
  minLength = DEFAULT_MIN_SCAN_LENGTH,
  maxLength = DEFAULT_MAX_SCAN_LENGTH,
  idleFlushMs = 0,
  aamvaIdleFlushMs = DEFAULT_AAMVA_IDLE_FLUSH_MS,
  duplicateWindowMs = 0,
} = {}) {
  let buffer = '';
  let firstKeyTs = 0;
  let lastKeyTs = 0;
  let gapSum = 0;
  let gapCount = 0;
  let idleTimer = null;
  let lastEmittedRaw = '';
  let lastEmittedAt = 0;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const reset = () => {
    clearIdleTimer();
    buffer = '';
    firstKeyTs = 0;
    lastKeyTs = 0;
    gapSum = 0;
    gapCount = 0;
  };

  const buildStats = (endedWithEnter, now) => {
    const durationMs = firstKeyTs > 0 && now >= firstKeyTs ? Math.round(now - firstKeyTs) : 0;
    const avgInterKeyMs = gapCount > 0 ? Math.round(gapSum / gapCount) : 0;
    return {
      charCount: buffer.length,
      avgInterKeyMs,
      durationMs,
      endedWithEnter: Boolean(endedWithEnter),
    };
  };

  const deliverParsed = (parsed, stats, now) => {
    const key = parsed.code || parsed.raw;
    const isDuplicate = Boolean(
      duplicateWindowMs > 0 &&
      key &&
      key === lastEmittedRaw &&
      lastEmittedAt > 0 &&
      now - lastEmittedAt <= duplicateWindowMs
    );
    const enriched = { ...parsed, stats, isDuplicate };
    if (isDuplicate) {
      if (typeof onDuplicate === 'function') {
        onDuplicate(enriched);
      }
      return true;
    }
    lastEmittedRaw = key;
    lastEmittedAt = now;
    if (typeof onScan === 'function') {
      onScan(enriched);
    }
    return true;
  };

  const emitScan = (candidate, endedWithEnter, now) => {
    const stats = buildStats(endedWithEnter, now);
    const parsed = classifyHardwareScan(candidate);
    if (parsed.kind === 'unknown') return false;
    return deliverParsed(parsed, stats, now);
  };

  const flushIfStructured = (now = Date.now()) => {
    const candidate = buffer.trim();
    const stats = buildStats(false, lastKeyTs > 0 ? lastKeyTs : now);
    reset();
    if (candidate.length < minLength) return false;
    const parsed = classifyHardwareScan(candidate);
    if (!STRUCTURED_SCAN_KINDS.has(parsed.kind)) return false;
    return deliverParsed(parsed, stats, now);
  };

  const scheduleIdleFlush = () => {
    clearIdleTimer();
    const isAamva = isAamvaMultiLineBuffer(buffer);
    const delay = isAamva ? Math.max(idleFlushMs || 0, aamvaIdleFlushMs) : idleFlushMs;
    if (!delay || delay <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      flushIfStructured(Date.now());
    }, delay);
  };

  const handleKeyDown = (event, now = Date.now()) => {
    if (!event || event.ctrlKey || event.metaKey || event.altKey) return false;
    const key = String(event.key || '');
    const code = String(event.code || '');

    if (typeof onKeystroke === 'function') {
      const delta = lastKeyTs > 0 ? Math.round(now - lastKeyTs) : null;
      onKeystroke({ key, code, deltaMs: delta, bufferLength: buffer.length, now });
    }

    if (key === 'Enter' || key === 'Tab' || code === 'Enter' || code === 'NumpadEnter') {
      const elapsed = lastKeyTs > 0 ? now - lastKeyTs : Infinity;
      // Multi-line AAMVA PDF417 barcode: embedded newlines arrive rapidly between fields.
      // Preserve '\n' in buffer and let idle flush deliver the complete license payload.
      if (key === 'Enter' && isAamvaMultiLineBuffer(buffer) && elapsed <= maxInterKeyMs * 3) {
        buffer = (buffer + '\n').slice(0, maxLength);
        lastKeyTs = now;
        scheduleIdleFlush();
        return true;
      }

      const candidate = buffer.trim();
      const matched = candidate.length >= minLength && elapsed <= maxInterKeyMs * 3
        ? emitScan(candidate, true, now)
        : false;
      reset();
      return matched;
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
      firstKeyTs = now;
      gapSum = 0;
      gapCount = 0;
    } else {
      if (firstKeyTs === 0) firstKeyTs = now;
      if (lastKeyTs > 0) {
        gapSum += (now - lastKeyTs);
        gapCount += 1;
      }
      buffer = (buffer + key).slice(0, maxLength);
    }
    lastKeyTs = now;
    if (buffer.length >= minLength || isAamvaMultiLineBuffer(buffer)) {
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
 * supports idle-flush for structured Commander QR & AAMVA tokens without a CR suffix.
 *
 * @returns {Function} cleanup disposer
 */
export function attachWindowHardwareWedge({
  onScan,
  onDuplicate,
  onKeystroke,
  shouldIgnoreTarget = isEditableElement,
  maxInterKeyMs = DEFAULT_MAX_INTERKEY_MS,
  idleFlushMs = DEFAULT_IDLE_FLUSH_MS,
  duplicateWindowMs = DEFAULT_DUPLICATE_WINDOW_MS,
} = {}) {
  if (typeof window === 'undefined') return () => {};
  const detector = createHardwareWedgeDetector({
    onScan,
    onDuplicate,
    onKeystroke,
    maxInterKeyMs,
    idleFlushMs,
    duplicateWindowMs,
  });

  let badgeOverrideActive = false;
  let badgeOverrideLastTs = 0;

  const isBadgePrefixCandidate = (buf) => {
    const clean = String(buf || '').replace(/^[?\]~]+/, '').toUpperCase();
    if (!clean) return true;
    const target = 'STAFF-';
    if (clean.length <= target.length) {
      return target.startsWith(clean);
    }
    return clean.startsWith(target);
  };

  const onKeyDown = (e) => {
    const now = Date.now();
    const ignored = typeof shouldIgnoreTarget === 'function' && shouldIgnoreTarget(e.target);
    if (ignored) {
      const allowBadge = Boolean(
        e.target &&
        typeof e.target.getAttribute === 'function' &&
        e.target.getAttribute('data-wedge-allow-badge') === 'true'
      );
      if (!allowBadge) {
        badgeOverrideActive = false;
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) {
        badgeOverrideActive = false;
        return;
      }
      const key = String(e.key || '');
      if (badgeOverrideActive && badgeOverrideLastTs > 0 && now - badgeOverrideLastTs > maxInterKeyMs * 2) {
        badgeOverrideActive = false;
        detector.reset();
      }
      if (!badgeOverrideActive) {
        // Only hijack a focused numeric PIN input when a hardware badge scan begins with
        // 'S' (or scanner prefix noise like '?'/']'/'~') - never interfere with typed digits!
        if (MODIFIER_BRIDGE_KEYS.has(key)) {
          return;
        }
        if (key === 'S' || key === 's' || key === '?' || key === ']' || key === '~') {
          badgeOverrideActive = true;
          badgeOverrideLastTs = now;
          detector.reset();
          detector.handleKeyDown(e, now);
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      // Continue capturing an active STAFF-... burst inside a focused PIN input
      if (MODIFIER_BRIDGE_KEYS.has(key)) {
        badgeOverrideLastTs = now;
        detector.handleKeyDown(e, now);
        return;
      }
      const matched = detector.handleKeyDown(e, now);
      badgeOverrideLastTs = now;
      const curBuf = detector.getBuffer();
      if (matched) {
        badgeOverrideActive = false;
        markHardwareWedgeBurstUntil(now + 260);
        e.preventDefault();
        e.stopPropagation();
      } else if (curBuf.length > 0 && isBadgePrefixCandidate(curBuf)) {
        markHardwareWedgeBurstUntil(now + Math.max(maxInterKeyMs + 80, 260));
        e.preventDefault();
        e.stopPropagation();
      } else {
        badgeOverrideActive = false;
        detector.reset();
      }
      return;
    }

    badgeOverrideActive = false;
    const matched = detector.handleKeyDown(e, now);
    if (matched) {
      markHardwareWedgeBurstUntil(now + 260);
      e.preventDefault();
      e.stopPropagation();
    } else if (detector.getBuffer().length >= 2) {
      markHardwareWedgeBurstUntil(now + Math.max(maxInterKeyMs + 80, 260));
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
  DEFAULT_AAMVA_IDLE_FLUSH_MS,
  DEFAULT_DUPLICATE_WINDOW_MS,
  isMemberCardScan,
  isStaffBadgeScan,
  isBagTagScan,
  isDriverLicenseScan,
  extractReceiptVerifyToken,
  isReceiptVerifyScan,
  isHardwareWedgeBurstActive,
  resetHardwareWedgeBurstStateForTests,
  normalizeHardwareToken,
  classifyHardwareScan,
  createHardwareWedgeDetector,
  isEditableElement,
  attachWindowHardwareWedge,
};
