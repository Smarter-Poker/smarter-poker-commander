/**
 * NFC / RFID Badge Reader & Payload Normalizer (2026-12-15)
 *
 * Supports:
 *   1. Web NFC (`window.NDEFReader`) on Android Chrome / supported kiosk tablets
 *   2. Normalization of NDEF text/URL records and USB keyboard-wedge RFID/NFC
 *      payloads (`STAFF-`, `CLUB-`, `CMD-`, `CMDV2.`, `GUEST-DEALER.`, `NFC-`)
 *
 * Pure browser-safe module (zero Node imports, safe under SSR).
 */

export function isWebNfcSupported(win = typeof window !== 'undefined' ? window : null) {
  return Boolean(win && typeof win.NDEFReader === 'function');
}

/**
 * Normalize a raw NFC/RFID tag text or URL into a clean Club Commander scan code.
 */
export function normalizeNfcPayload(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^nfc:/i.test(trimmed)) {
    return trimmed.replace(/^nfc:/i, '').trim();
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const qCode = parsed.searchParams.get('qr')
        || parsed.searchParams.get('code')
        || parsed.searchParams.get('badge')
        || parsed.searchParams.get('token');
      if (qCode && qCode.trim()) return qCode.trim();
    } catch {
      // fall through to raw string
    }
  }
  return trimmed;
}

/**
 * Decode the first usable text/URL string from a Web NFC `NDEFMessage`.
 */
export function extractTextFromNdefMessage(message) {
  const records = Array.isArray(message?.records) ? message.records : [];
  const decoder = typeof TextDecoder === 'function' ? new TextDecoder() : null;
  for (const record of records) {
    if (!record) continue;
    if (typeof record.data === 'string' && record.data.trim()) {
      return normalizeNfcPayload(record.data);
    }
    if (record.data && decoder) {
      try {
        const text = decoder.decode(record.data);
        const normalized = normalizeNfcPayload(text);
        if (normalized) return normalized;
      } catch {
        // try next record
      }
    }
  }
  return '';
}

/**
 * Start a best-effort Web NFC listener if supported by the current kiosk browser.
 * Returns `{ supported, stop }`. Never throws on unsupported devices (iPadOS Safari).
 */
export async function startNfcBadgeListener({ onScan, onError, win = typeof window !== 'undefined' ? window : null } = {}) {
  if (!isWebNfcSupported(win)) {
    return { supported: false, stop: () => {} };
  }
  let controller = null;
  try {
    controller = typeof AbortController === 'function' ? new AbortController() : null;
    const reader = new win.NDEFReader();
    reader.onreading = (event) => {
      const code = extractTextFromNdefMessage(event?.message)
        || normalizeNfcPayload(event?.serialNumber ? `NFC-${event.serialNumber}` : '');
      if (code && typeof onScan === 'function') {
        onScan(code, { source: 'web_nfc', serialNumber: event?.serialNumber || null });
      }
    };
    reader.onreadingerror = (err) => {
      onError?.(err);
    };
    await reader.scan(controller ? { signal: controller.signal } : undefined);
    return {
      supported: true,
      stop: () => {
        try { controller?.abort(); } catch { /* ignore */ }
      },
    };
  } catch (err) {
    onError?.(err);
    return { supported: true, stop: () => {} };
  }
}
