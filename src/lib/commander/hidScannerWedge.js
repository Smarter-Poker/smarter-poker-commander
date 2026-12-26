/**
 * Focus-Proof HID Barcode / QR Keystroke-Burst Wedge & Offline Outbox
 *
 * Captures high-speed USB / Bluetooth 2D barcode and QR scanner bursts
 * (< 35ms inter-keystroke interval) at the window capture phase even when
 * focus has drifted away from text inputs on kiosk or tablet surfaces.
 */

export const HID_WEDGE_MAX_INTERVAL_MS = 35;
export const HID_WEDGE_MIN_BURST_LENGTH = 6;
export const HID_OFFLINE_OUTBOX_STORAGE_KEY = 'commander_hid_scan_outbox_v1';

const STRUCTURED_TOKEN_RE = /^(?:CMD-|SAT-|SAT1\.|STAFF-|DLR-|K-|TKT-|v1\.|https?:\/\/|@[\n\r]|ANSI\s)/i;

function isEditableElement(el) {
  if (!el || typeof el !== 'object') return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.isContentEditable);
}

/**
 * Attaches a global capture-phase keydown listener that detects hardware
 * barcode/QR bursts (<35ms between printable characters) regardless of DOM focus.
 */
export function attachHidScannerWedge({
  target = typeof window !== 'undefined' ? window : null,
  maxIntervalMs = HID_WEDGE_MAX_INTERVAL_MS,
  minLength = HID_WEDGE_MIN_BURST_LENGTH,
  idleFlushMs = 60,
  onScan,
  onOfflineQueued,
} = {}) {
  if (!target || typeof target.addEventListener !== 'function' || typeof onScan !== 'function') {
    return () => {};
  }

  let buffer = '';
  let firstKeyAt = 0;
  let lastKeyAt = 0;
  let rapidPairs = 0;
  let flushTimer = null;

  const clearBuffer = () => {
    buffer = '';
    firstKeyAt = 0;
    lastKeyAt = 0;
    rapidPairs = 0;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const emitScan = (rawToken) => {
    const token = String(rawToken || '').trim();
    clearBuffer();
    if (token.length < minLength) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false && typeof onOfflineQueued === 'function') {
      const queued = enqueueOfflineHidScan({ code: token });
      onOfflineQueued(queued);
      return true;
    }
    onScan(token);
    return true;
  };

  const scheduleIdleFlush = () => {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      if (buffer.length >= minLength && rapidPairs >= Math.max(2, buffer.length - 3) && STRUCTURED_TOKEN_RE.test(buffer)) {
        emitScan(buffer);
      } else {
        clearBuffer();
      }
    }, idleFlushMs);
  };

  const handleKeyDown = (event) => {
    if (!event || event.ctrlKey || event.metaKey || event.altKey) return;
    const now = typeof event.timeStamp === 'number' && event.timeStamp > 0 ? event.timeStamp : Date.now();
    const key = event.key;

    if (key === 'Shift' || key === 'CapsLock') return;

    if (key === 'Enter' || key === 'Tab') {
      const isHardwareBurst = buffer.length >= minLength
        && (rapidPairs >= Math.max(2, Math.floor(buffer.length * 0.5)) || ((now - firstKeyAt) / Math.max(1, buffer.length)) <= maxIntervalMs);
      if (isHardwareBurst) {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        emitScan(buffer);
        return;
      }
      clearBuffer();
      return;
    }

    if (typeof key !== 'string' || key.length !== 1) {
      return;
    }

    const delta = lastKeyAt > 0 ? (now - lastKeyAt) : 0;
    const editableFocused = isEditableElement(event.target);

    if (lastKeyAt > 0 && delta > maxIntervalMs) {
      // Human typing speed: reset prior partial buffer and start fresh from this char
      buffer = key;
      firstKeyAt = now;
      lastKeyAt = now;
      rapidPairs = 0;
      if (!editableFocused) scheduleIdleFlush();
      return;
    }

    if (!buffer) {
      firstKeyAt = now;
    } else if (delta <= maxIntervalMs) {
      rapidPairs += 1;
    }

    buffer += key;
    lastKeyAt = now;

    // When focus drifted outside inputs, prevent stray page shortcuts during an active rapid burst
    if (!editableFocused && rapidPairs >= 2 && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }

    scheduleIdleFlush();
  };

  target.addEventListener('keydown', handleKeyDown, true);
  return () => {
    clearBuffer();
    target.removeEventListener('keydown', handleKeyDown, true);
  };
}

export function readOfflineHidOutbox(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(HID_OFFLINE_OUTBOX_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineHidScan(
  item,
  storage = typeof window !== 'undefined' ? window.localStorage : null
) {
  const record = {
    id: `hid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    code: String(item?.code || '').trim(),
    mode: item?.mode || 'auto',
    queued_at: new Date().toISOString(),
  };
  if (!storage || !record.code) return record;
  try {
    const next = [...readOfflineHidOutbox(storage), record].slice(-50);
    storage.setItem(HID_OFFLINE_OUTBOX_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota failure
  }
  return record;
}

export async function flushOfflineHidOutbox(
  handler,
  storage = typeof window !== 'undefined' ? window.localStorage : null
) {
  const items = readOfflineHidOutbox(storage);
  if (items.length === 0 || typeof handler !== 'function') return { flushed: 0, remaining: items.length };
  const remaining = [];
  let flushed = 0;
  for (const item of items) {
    try {
      await handler(item);
      flushed += 1;
    } catch {
      remaining.push(item);
    }
  }
  if (storage) {
    try {
      if (remaining.length === 0) storage.removeItem(HID_OFFLINE_OUTBOX_STORAGE_KEY);
      else storage.setItem(HID_OFFLINE_OUTBOX_STORAGE_KEY, JSON.stringify(remaining));
    } catch {
      // Ignore storage error
    }
  }
  return { flushed, remaining: remaining.length };
}
