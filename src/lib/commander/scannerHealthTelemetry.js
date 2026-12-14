/**
 * Scanner Health Telemetry (per desk computer).
 *
 * Every ID scan attempt on this computer (M280 flatbed, USB serial scanner,
 * keyboard-wedge scanner or camera) records one small event in a local
 * 100-event ring buffer. Each event is tagged with the desk station this
 * computer is set to (see deskStationProfiles.js), so managers can read a
 * per-station summary: success rate, average capture time and recent
 * hardware errors.
 *
 * Kept separate from deskStationProfiles.js so the Members page and the Add
 * Member dialog only pull in this tiny module. No personal data is stored:
 * only the time, method, outcome, capture time and a short error code.
 */

export const ACTIVE_DESK_STATION_KEY = 'commander_active_desk_station_v1';
export const SCANNER_TELEMETRY_KEY = 'commander_scanner_telemetry_v1';
export const SCANNER_TELEMETRY_EVENT = 'commander-scanner-telemetry';
export const MAX_TELEMETRY_EVENTS = 100;
export const STATION_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const UNASSIGNED_STATION_ID = 'unassigned';

export const SCAN_METHODS = Object.freeze(['barcode', 'mrz', 'ocr', 'manual']);
export const SCANNER_TYPES = Object.freeze(['camera', 'eseek_m280', 'usb_serial', 'hid_wedge']);
const VALID_SCAN_METHODS = new Set(SCAN_METHODS);
const VALID_SCANNER_TYPES = new Set(SCANNER_TYPES);
const MAX_CAPTURE_MS = 120000;

function safeStorage(storage) {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

export function getActiveDeskStationId(storage) {
  const ls = safeStorage(storage);
  if (!ls) return null;
  try {
    const val = String(ls.getItem(ACTIVE_DESK_STATION_KEY) || '').trim();
    return val && STATION_ID_RE.test(val) ? val : null;
  } catch {
    return null;
  }
}

export function readScannerTelemetryEvents(storage) {
  const ls = safeStorage(storage);
  if (!ls) return [];
  try {
    const raw = ls.getItem(SCANNER_TELEMETRY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((e) => e && typeof e === 'object' && !Array.isArray(e)) : [];
  } catch {
    return [];
  }
}

export function clearScannerTelemetry(stationId = null, storage) {
  const ls = safeStorage(storage);
  if (!ls) return false;
  try {
    if (!stationId) {
      ls.removeItem(SCANNER_TELEMETRY_KEY);
    } else {
      const keep = readScannerTelemetryEvents(ls).filter((e) => String(e.station_id) !== String(stationId));
      ls.setItem(SCANNER_TELEMETRY_KEY, JSON.stringify(keep));
    }
    return true;
  } catch {
    return false;
  }
}

/** Build a clean telemetry event (pure: no storage). */
export function buildScannerTelemetryEvent(event = {}, activeStationId = null) {
  const src = event && typeof event === 'object' ? event : {};
  const rawMethod = typeof src.method === 'string' ? src.method.trim().toLowerCase() : '';
  const method = VALID_SCAN_METHODS.has(rawMethod) ? rawMethod : 'barcode';
  const rawMs = src.capture_ms ?? src.captureMs;
  const parsedMs = rawMs === null || rawMs === undefined || rawMs === '' ? NaN : Number(rawMs);
  const capture_ms = Number.isFinite(parsedMs) && parsedMs >= 0 && parsedMs <= MAX_CAPTURE_MS
    ? Math.round(parsedMs)
    : null;
  const stationRaw = String(src.station_id ?? src.stationId ?? activeStationId ?? '').trim();
  const station_id = STATION_ID_RE.test(stationRaw) ? stationRaw : UNASSIGNED_STATION_ID;
  const typeRaw = String(src.scanner_type ?? src.scannerType ?? '').trim().toLowerCase();
  const scanner_type = VALID_SCANNER_TYPES.has(typeRaw) ? typeRaw : null;
  const errRaw = src.error_code ?? src.errorCode;
  const error_code = errRaw === null || errRaw === undefined || String(errRaw).trim() === ''
    ? null
    : String(errRaw).trim().replace(/[^A-Za-z0-9_.:\- ]/g, '').slice(0, 64) || null;
  const hardware_error = Boolean(src.hardware_error ?? src.hardwareError);
  // A hardware error is never a successful scan.
  const success = hardware_error ? false : src.success === true;
  const tsRaw = typeof src.ts === 'string' ? src.ts.trim() : '';
  const ts = tsRaw && !Number.isNaN(Date.parse(tsRaw)) ? new Date(tsRaw).toISOString() : new Date().toISOString();
  return { ts, station_id, method, success, capture_ms, error_code, hardware_error, scanner_type };
}

/** Append one event to this computer's ring buffer (newest last, max 100). Never throws. */
export function recordScannerTelemetryEvent(event = {}, storage) {
  const ls = safeStorage(storage);
  const entry = buildScannerTelemetryEvent(event, getActiveDeskStationId(ls));
  if (ls) {
    try {
      const next = [...readScannerTelemetryEvents(ls), entry].slice(-MAX_TELEMETRY_EVENTS);
      ls.setItem(SCANNER_TELEMETRY_KEY, JSON.stringify(next));
    } catch {
      // Storage full or private mode: telemetry is best-effort.
    }
  }
  if (storage === undefined && typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(SCANNER_TELEMETRY_EVENT, { detail: entry }));
    } catch { /* ignore */ }
  }
  return entry;
}

/** Summarise a list of events (pure). */
export function summarizeScannerTelemetry(events, stationId = null) {
  const list = Array.isArray(events) ? events.filter((e) => e && typeof e === 'object') : [];
  const filterId = stationId !== null && stationId !== undefined && String(stationId).trim() ? String(stationId).trim() : null;
  const rows = filterId ? list.filter((e) => String(e.station_id) === filterId) : list;

  let successCount = 0;
  let barcodeCount = 0;
  let mrzCount = 0;
  let ocrCount = 0;
  let manualCount = 0;
  let hardwareErrorCount = 0;
  let captureSum = 0;
  let captureSamples = 0;
  const byScannerType = {};

  for (const ev of rows) {
    if (ev.success === true && ev.hardware_error !== true) successCount += 1;
    if (ev.method === 'barcode') barcodeCount += 1;
    else if (ev.method === 'mrz') mrzCount += 1;
    else if (ev.method === 'ocr') ocrCount += 1;
    else if (ev.method === 'manual') manualCount += 1;
    if (ev.hardware_error === true) hardwareErrorCount += 1;
    // Average capture time counts successful captures only: a failed read
    // that timed out would otherwise make a healthy scanner look slow.
    if (ev.success === true && typeof ev.capture_ms === 'number' && Number.isFinite(ev.capture_ms) && ev.capture_ms >= 0) {
      captureSum += ev.capture_ms;
      captureSamples += 1;
    }
    if (ev.scanner_type) byScannerType[ev.scanner_type] = (byScannerType[ev.scanner_type] || 0) + 1;
  }

  const totalScans = rows.length;
  const failedCount = totalScans - successCount;
  const pct = (n) => (totalScans > 0 ? Math.round((n / totalScans) * 1000) / 10 : 0);
  const recentHardwareErrors = rows.filter((e) => e.hardware_error === true).slice(-5).reverse();

  return {
    stationId: filterId,
    totalScans,
    successCount,
    failedCount,
    successRatePct: pct(successCount),
    barcodeCount,
    mrzCount,
    ocrCount,
    manualCount,
    ocrRatePct: pct(ocrCount),
    avgCaptureMs: captureSamples > 0 ? Math.round(captureSum / captureSamples) : null,
    captureSamples,
    hardwareErrorCount,
    recentHardwareErrors,
    byScannerType,
    lastScanAt: totalScans > 0 ? (rows[rows.length - 1].ts || null) : null,
    recentEvents: rows.slice(-20).reverse(),
  };
}

/** Summary for one station (or all) from this computer's ring buffer. */
export function getScannerTelemetrySummary(stationId = null, storage) {
  return summarizeScannerTelemetry(readScannerTelemetryEvents(storage), stationId);
}

/** Milliseconds since `startedAt` (performance.now based when available). */
export function scanClockNow() {
  try {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  } catch { /* ignore */ }
  return Date.now();
}
