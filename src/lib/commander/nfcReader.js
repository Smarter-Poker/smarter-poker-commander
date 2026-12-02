/**
 * Web NFC & USB HID Keyboard-Wedge RFID Card Helper
 * Normalizes check-in URLs, Club Commander member QR/NFC payloads, and raw hex RFID serials.
 */

/**
 * Returns true when the browser exposes the Web NFC API (`window.NDEFReader`).
 */
export function isWebNfcSupported() {
  return typeof window !== 'undefined' && 'NDEFReader' in window;
}

/**
 * Normalizes a scanned card payload into a clean trimmed lookup code.
 * Handles:
 *  - `/check-in/<code>` and `/commander/check-in/<code>` URLs (relative or absolute)
 *  - `CMD-...` member QR/NFC strings (even if embedded in a URL or query string)
 *  - Raw hex RFID serials (`04:A1:2B:3C...`, `04-A1-2B-3C`, `04 A1 2B 3C`) -> uppercase compact hex
 *  - Plain trimmed member/card codes
 *
 * @param {string} raw
 * @returns {string}
 */
export function parseCardPayload(raw) {
  if (raw === null || raw === undefined) return '';
  const cleaned = String(raw).replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!cleaned) return '';

  // 1. Check-in URL path: https://.../check-in/<code> or /check-in/<code>
  const checkInMatch = cleaned.match(/\/check-in\/([^/?#]+)/i);
  if (checkInMatch && checkInMatch[1]) {
    try {
      return decodeURIComponent(checkInMatch[1]).trim();
    } catch {
      return checkInMatch[1].trim();
    }
  }

  // 2. Embedded CMD-... member code
  const cmdMatch = cleaned.match(/\b(CMD-[A-Za-z0-9_-]+)\b/i);
  if (cmdMatch && cmdMatch[1]) {
    return cmdMatch[1].trim();
  }

  // 3. Colon/dash/space-delimited hex RFID serial (e.g. "04:A1:2B:3C:4D:5E:6F")
  if (/^(?:[0-9a-f]{2}[:\-\s]){2,}[0-9a-f]{2}$/i.test(cleaned)) {
    return cleaned.replace(/[:\-\s]+/g, '').toUpperCase();
  }

  return cleaned;
}

function extractRawFromNdefEvent(event) {
  const records = event?.message?.records;
  if (Array.isArray(records) && records.length > 0) {
    for (const record of records) {
      if (!record) continue;
      if (typeof record.data === 'string' && record.data.trim()) {
        return record.data.trim();
      }
      if (record.data && typeof TextDecoder !== 'undefined') {
        try {
          const decoder = new TextDecoder(record.encoding || 'utf-8');
          const decoded = decoder.decode(record.data).trim();
          if (decoded) return decoded;
        } catch {
          /* continue to next record or serialNumber */
        }
      }
    }
  }
  if (typeof event?.serialNumber === 'string' && event.serialNumber.trim()) {
    return event.serialNumber.trim();
  }
  return '';
}

/**
 * Starts listening for NFC cards using `new window.NDEFReader().scan()` with an AbortController.
 * Returns a clean `stop()` function (safe no-op when Web NFC is unsupported).
 *
 * @param {(code: string, meta?: { raw: string, serialNumber: string }) => void} onTag
 * @param {(err: Error) => void} [onError]
 * @returns {() => void}
 */
export function startNfcScan(onTag, onError) {
  if (!isWebNfcSupported()) {
    return () => {};
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let stopped = false;

  try {
    const reader = new window.NDEFReader();

    const handleReading = (event) => {
      if (stopped) return;
      const raw = extractRawFromNdefEvent(event);
      const code = parseCardPayload(raw);
      if (code && typeof onTag === 'function') {
        onTag(code, { raw, serialNumber: String(event?.serialNumber || '') });
      }
    };

    const handleReadingError = () => {
      if (stopped) return;
      if (typeof onError === 'function') {
        onError(new Error('Could Not Read NFC Card. Hold Card Steady And Try Again.'));
      }
    };

    if (typeof reader.addEventListener === 'function') {
      reader.addEventListener('reading', handleReading, controller ? { signal: controller.signal } : undefined);
      reader.addEventListener('readingerror', handleReadingError, controller ? { signal: controller.signal } : undefined);
    } else {
      reader.onreading = handleReading;
      reader.onreadingerror = handleReadingError;
    }

    const scanPromise = reader.scan(controller ? { signal: controller.signal } : undefined);
    if (scanPromise && typeof scanPromise.catch === 'function') {
      scanPromise.catch((err) => {
        if (stopped || err?.name === 'AbortError') return;
        if (typeof onError === 'function') {
          onError(err instanceof Error ? err : new Error('NFC Scan Failed.'));
        }
      });
    }
  } catch (err) {
    if (typeof onError === 'function') {
      onError(err instanceof Error ? err : new Error('NFC Scan Failed.'));
    }
    return () => {};
  }

  return function stop() {
    if (stopped) return;
    stopped = true;
    try {
      controller?.abort();
    } catch {
      /* ignore abort errors */
    }
  };
}
