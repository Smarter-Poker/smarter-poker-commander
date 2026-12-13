/**
 * Hardware-Agnostic USB-HID / Bluetooth RFID, NFC & Barcode Card Wedge Scanner
 *
 * Works with any standard keyboard-wedge RFID/NFC tap reader or 2D QR/barcode
 * scanner at Table Tablets, Waitlist Desk, Kiosk, and Cashier without proprietary
 * casino hardware.
 */
import { useEffect, useRef, useState } from 'react';

const DEFAULT_MAX_KEY_INTERVAL_MS = 55;
const DEFAULT_MIN_LENGTH = 4;
const DEFAULT_MAX_LENGTH = 160;

/**
 * Pure parser for raw keyboard-wedge scans (QR URLs, member numbers, RFID UIDs,
 * or MagStripe Track 1/2 payloads).
 */
export function parseCardWedgeInput(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw || raw.length < DEFAULT_MIN_LENGTH) {
    return { valid: false, kind: 'unknown', value: '', raw };
  }

  // 1. Smarter.Poker / Commander QR URL (e.g. https://.../check-in/MEM-1234 or ?qr=...)
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      const qCode = url.searchParams.get('qr') || url.searchParams.get('code') || url.searchParams.get('member');
      if (qCode && qCode.trim()) {
        return { valid: true, kind: 'qr_url', value: qCode.trim(), raw };
      }
      const segments = url.pathname.split('/').filter(Boolean);
      const last = segments[segments.length - 1] || '';
      if (last && last.length >= 3) {
        return { valid: true, kind: 'qr_url', value: decodeURIComponent(last), raw };
      }
    } catch {
      // fall through
    }
  }

  // 2. MagStripe Track 1/2 (starts with %B or ;)
  if (raw.startsWith('%B') || raw.startsWith(';')) {
    const cleaned = raw.replace(/^%B|^;/, '').split(/[=?^]/)[0].trim();
    if (cleaned.length >= 4) {
      return { valid: true, kind: 'magstripe', value: cleaned, raw };
    }
  }

  // 2b. Signed rotating mobile pass token (`CMDV2.<venue>.<member>.<window>.<sig>`)
  if (/^CMDV2\.[A-Za-z0-9._-]{8,122}$/i.test(raw)) {
    return { valid: true, kind: 'member_code', value: raw, raw };
  }

  // 3. Explicit member/staff prefix: preserve original case for case-sensitive QR tokens (CMD-, STAFF-, MBR-, SP-)
  if (/^(CMD|STAFF|MBR|SP)[-_][A-Za-z0-9-]+$/i.test(raw)) {
    return { valid: true, kind: 'member_code', value: raw, raw };
  }
  if (/^MEM[-_][A-Za-z0-9-]+$/i.test(raw)) {
    return { valid: true, kind: 'member_code', value: raw.toUpperCase(), raw };
  }

  // 4. UUID member/QR identifier
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    return { valid: true, kind: 'uuid', value: raw.toLowerCase(), raw };
  }

  // 5. RFID / NFC numeric or hex UID (6-24 hex/decimal chars)
  if (/^[0-9A-Fa-f]{6,24}$/.test(raw)) {
    return { valid: true, kind: 'rfid_uid', value: raw.toUpperCase(), raw };
  }

  // 6. Generic alphanumeric barcode
  if (/^[A-Za-z0-9._:-]{4,80}$/.test(raw)) {
    return { valid: true, kind: 'barcode', value: raw, raw };
  }

  return { valid: false, kind: 'unknown', value: '', raw };
}

/**
 * React hook that listens for rapid keyboard-wedge card swipes globally while
 * safely ignoring normal human typing inside inputs/textareas.
 */
export function useCardWedgeScanner({
  enabled = true,
  onScan,
  maxIntervalMs = DEFAULT_MAX_KEY_INTERVAL_MS,
  minLength = DEFAULT_MIN_LENGTH,
  allowInInputs = false,
} = {}) {
  const bufferRef = useRef('');
  const lastKeyAtRef = useRef(0);
  const onScanRef = useRef(onScan);
  const [lastScan, setLastScan] = useState(null);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;

    function handleKeyDown(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const target = e.target;
      const tag = target && target.tagName ? target.tagName.toUpperCase() : '';
      const isEditable =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target && target.isContentEditable);

      if (isEditable && !allowInInputs) return;

      const now = Date.now();
      const gap = now - lastKeyAtRef.current;

      if (e.key === 'Enter' || e.key === 'Tab') {
        const raw = bufferRef.current;
        bufferRef.current = '';
        lastKeyAtRef.current = 0;
        if (raw.length >= minLength && gap <= maxIntervalMs * 2) {
          const parsed = parseCardWedgeInput(raw);
          if (parsed.valid) {
            e.preventDefault();
            const eventPayload = { ...parsed, scannedAt: new Date(now).toISOString() };
            setLastScan(eventPayload);
            if (typeof onScanRef.current === 'function') {
              onScanRef.current(eventPayload);
            }
          }
        }
        return;
      }

      if (e.key.length === 1) {
        if (lastKeyAtRef.current > 0 && gap > maxIntervalMs) {
          bufferRef.current = '';
        }
        if (bufferRef.current.length < DEFAULT_MAX_LENGTH) {
          bufferRef.current += e.key;
        }
        lastKeyAtRef.current = now;
      }
    }

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [enabled, maxIntervalMs, minLength, allowInInputs]);

  return { lastScan };
}
