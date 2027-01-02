/**
 * Thermal Receipt Encoder & Direct Hardware Print Bridge (Router LAN + WebUSB + WebSerial)
 *
 * Zero-dependency 80mm thermal receipt engine supporting:
 *  - Star Micronics TSP100III LAN / Wi-Fi (TSP143IIILAN / TSP143IIIW) over router
 *    TCP port 9100 via Club Commander Desktop in native Star Graphic Mode
 *  - Star Micronics TSP100III / TSP143IIIU (USB VID 0x0519) via WebUSB in native
 *    Star Graphic Mode (576-dot / 72-byte raster stream with partial cut)
 *  - Standard ESC/POS LAN (TCP 9100), USB (Printer Class 7, Epson, Bixolon, Citizen,
 *    Generic POS), and WebSerial thermal printers
 *  - Automatic silent discovery & reconnect of router/USB/Serial printers
 *  - Auto-Print enabled by default as the Club Commander receipt standard
 */

import { JAQK_INK } from './jaqkReceiptInk';
import { isClubJaqkDemoBrowserSession } from './clubJaqkDemoSession';
import { solidReceiptLogo } from './receiptInk';
import { capitalizeReceiptLine, capitalizeReceiptText } from './receiptText';
import { receiptArtwork, configuredReceiptLogo, DEFAULT_RECEIPT_LOGO_URL } from './receiptBrand';
import { normalizeReceiptCopyCount, POS_PRINT_SETTINGS_KEY } from './receiptCopyPolicy';
import {
  normalizeVenuePosPrintSettings,
  sanitizeSavedVlanPrinters,
} from './posSettingsSchema';
import {
  ESC,
  GS,
  LF,
  LINE_WIDTH,
  STAR_RASTER_WIDTH,
  STAR_ROW_BYTES,
  VALID_TOURNAMENT_TEMPLATES,
  DEFAULT_TOURNAMENT_TEMPLATE,
  escposPayloads as _escposPayloads,
  setReceiptSettingsProvider,
  sanitizeAscii,
  pushText,
  pushLine,
  formatKeyValueLine,
  sanitizeCanvasText,
  normalizeReceipt,
  buildQrMatrix,
  pushEscPosQrCode,
  wrapAsciiLines,
  resolveRasterMetrics,
  buildEscPosReceipt,
  decodeStarGraphicRasterStats,
  buildStarGraphicReceipt,
  extractFallbackReceiptFromEscPos,
  ditherImageDataToMonoRows,
} from './escposReceiptBuilders';
export {
  VALID_TOURNAMENT_TEMPLATES,
  DEFAULT_TOURNAMENT_TEMPLATE,
  buildEscPosReceipt,
  decodeStarGraphicRasterStats,
  buildStarGraphicReceipt,
  ditherImageDataToMonoRows,
};

export const SILENT_AUTOPRINT_KEY = 'commander_silent_autoprint';
export const PRINTER_PROTOCOL_KEY = 'commander_thermal_printer_protocol';
export const PRINTER_INFO_KEY = 'commander_thermal_printer_info';
export const LAN_PRINTER_STORAGE_KEY = 'commander_lan_printer_config';
export const BLUETOOTH_PRINTER_STORAGE_KEY = 'commander_bluetooth_printer_config';
export const SYSTEM_PRINTER_STORAGE_KEY = 'commander_desktop_system_printer';
export const LABEL_PRINTER_STORAGE_KEY = 'commander_desktop_label_printer';
export const BROTHER_QL_LAN_STORAGE_KEY = 'commander_brother_ql_lan_config';
export const RECEIPT_TEMPLATE_STORAGE_KEY = 'commander_tournament_receipt_template';
export { POS_PRINT_SETTINGS_KEY };
export const VENUE_POS_DEFAULTS_KEY = 'commander_venue_pos_print_defaults';
export const PAPER_ROLL_STORAGE_KEY = 'commander_paper_roll_usage';
export const REPRINT_COUNTER_STORAGE_KEY = 'commander_reprint_counters';
export const OFFLINE_AUDIT_QUEUE_KEY = 'commander_offline_print_audit_queue';
export const PRINT_HISTORY_STORAGE_KEY = 'commander_print_history';
export const FAILED_PRINT_QUEUE_KEY = 'commander_failed_print_queue';
export const PRINTER_SYNC_CHANNEL_NAME = 'commander_printer_sync';
export const LOCAL_PRINT_BRIDGE_URL = 'http://127.0.0.1:18100';
export const DEFAULT_PAPER_ROLL_METERS = 70; // Standard 80mm x 230ft (~70m) thermal roll
export const DEFAULT_PAPER_ROLL_CAPACITY_DOTS = 560000; // 70,000mm * 8 dots/mm at 203 DPI
const PRINT_DEDUPE_WINDOW_MS = 5000;
const MAX_PRINT_HISTORY = 50;
const MAX_FAILED_PRINT_QUEUE = 20;
const MAX_OFFLINE_AUDIT_QUEUE = 50;
const MAX_LOGO_CACHE_ENTRIES = 16;

function getSafeLocalStorage() {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

export function isValidPrivateLanIpv4(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!m) return false;
  const octets = [];
  for (let i = 1; i <= 4; i++) {
    const part = m[i];
    if (part.length > 1 && part.startsWith('0')) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    octets.push(n);
  }
  const [a, b, c, d] = octets;
  if (a === 192 && b === 168) return d >= 1 && d <= 254;
  if (a === 10) {
    if (b === 0 && c === 0 && d === 0) return false;
    if (b === 255 && c === 255 && d === 255) return false;
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    if (b === 16 && c === 0 && d === 0) return false;
    if (b === 31 && c === 255 && d === 255) return false;
    return true;
  }
  return false;
}

export const DEFAULT_POS_PRINT_SETTINGS = Object.freeze({
  paperWidth: '80mm',
  density: 'normal',
  receiptLang: 'auto',
  receiptCopyCount: Object.freeze({ tournament: null, cashier: null }),
  dualCopyTournament: false,
  dualCopyCashier: false,
  cashDrawerKickCashier: false,
  cutMode: 'partial',
  marginTrim: 'standard',
  buzzerOnQueue: false,
  show1dBarcode: false,
  customDisclaimer: '',
  customMediaRelease: '',
  failoverHost: '',
  savedVlanPrinters: Object.freeze([]),
  cloudPrntEnabled: false,
  rolePrinters: Object.freeze({
    cage: '',
    tournament: '',
    floor: '',
  }),
});

export const STAR_VENDOR_ID = 0x0519;
export const STAR_TSP100III_PRODUCT_IDS = [0x0003, 0x0001, 0x0002, 0x000b, 0x0017, 0x0023, 0x0033];
export const EXCLUDED_USB_VENDOR_IDS = Object.freeze([0x28a6]); // E-Seek M280 / M280v2 flatbed ID scanner
const SUPPORTED_PRINTER_VENDOR_IDS = new Set([
  STAR_VENDOR_ID,
  0x04b8, // Epson
  0x1504, // Bixolon
  0x1d90, // Citizen
  0x0dd4, // Custom Engineering
  0x0fe6, // ICS / Generic POS
  0x0416, // Winbond / Generic POS
  0x0483, // STMicro / Generic POS
  0x1fc9, // NXP / Generic POS
  0x28e9, // GigaDevice / Generic POS
  0x6868, // Generic 80mm POS
]);
const NON_PRINTER_DEVICE_RE = /\b(m280|m280v2|e-?seek|scanner|imager|barcode|camera|webcam|magtek|honeywell|zebra|socket|niimbot|brother\s*ql|ql-?820|dymo|rollo)\b/i;

export const USB_PRINTER_FILTERS = [
  { vendorId: STAR_VENDOR_ID, productId: 0x0003 }, // Star TSP100III / TSP143IIIU / TSP100
  { vendorId: STAR_VENDOR_ID },                    // All Star Micronics thermal printers
  { vendorId: 0x04b8 },                            // Epson TM series
  { vendorId: 0x1504 },                            // Bixolon
  { vendorId: 0x1d90 },                            // Citizen
  { vendorId: 0x0dd4 },                            // Custom Engineering
  { vendorId: 0x0fe6 },                            // ICS / Generic POS
  { vendorId: 0x0416 },                            // Winbond / Generic POS
  { vendorId: 0x0483 },                            // STMicro / Generic POS
  { vendorId: 0x1fc9 },                            // NXP / Generic POS
  { vendorId: 0x28e9 },                            // GigaDevice / Generic POS
  { vendorId: 0x6868 },                            // Generic 80mm POS
  { classCode: 7 },                                // Standard USB Printer Class
];

const VENDOR_NAMES = {
  [STAR_VENDOR_ID]: 'Star Micronics',
  0x04b8: 'Epson',
  0x1504: 'Bixolon',
  0x1d90: 'Citizen',
  0x0dd4: 'Custom',
};

const USB_CHUNK_SIZE = 4096;

let _connectedPort = null;
let _connectedUsb = null; // { device, interfaceNumber, endpointNumber, info }
let _connectedLan = null; // { host, port, info }
let _connectedBluetooth = null; // { queueName, address, info }
let _connectedInfo = null;
let _reconnectPromise = null;
let _lanAutoDiscoveryTried = false;
let _bluetoothAutoDiscoveryTried = false;
let _localHttpBridge = null;
let _localBridgeMeta = { available: false, mode: 'none', version: '', capabilities: null };
let _localBridgeProbePromise = null;
let _localBridgeProbeFailedAt = 0;
let _writeQueue = Promise.resolve();
let _usbListenersBound = false;
let _crossTabSyncBound = false;
let _onlineAuditSyncBound = false;
let _syncChannel = null;
const _recentPrintDedupe = new Map();
const _logoBitmapCache = new Map();
const _listeners = new Set();
const _settingsListeners = new Set();

function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
  }
  let binary = '';
  const chunk = 0x2000;
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode(...u8.subarray(i, Math.min(i + chunk, u8.length)));
  }
  return btoa(binary);
}

function createLocalHttpPrintBridge(baseUrl = LOCAL_PRINT_BRIDGE_URL) {
  async function requestJson(path, method, payload, timeoutMs = 15000) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const init = {
        method,
        mode: 'cors',
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      };
      if (payload !== undefined) {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify(payload);
      }
      const res = await fetch(`${baseUrl}${path}`, init);
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        return {
          ok: false,
          printed: false,
          reachable: false,
          printers: [],
          error: json?.error || `Local Print Bridge HTTP ${res.status}`,
        };
      }
      return json || { ok: false };
    } catch (err) {
      if (path !== '/health') {
        _localHttpBridge = null;
        _localBridgeProbeFailedAt = Date.now();
      }
      return {
        ok: false,
        printed: false,
        reachable: false,
        printers: [],
        error: err?.message || 'Local Print Bridge Unreachable.',
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return Object.freeze({
    transportKind: 'local-http',
    discover: (options) => requestJson('/discover', 'POST', options && typeof options === 'object' ? options : {}, 15000),
    probe: (host, port) => requestJson('/probe', 'POST', { host, port }, 6000),
    status: (host, port) => requestJson('/status', 'POST', { host, port }, 4000),
    kickDrawer: (host, port) => requestJson('/kick-drawer', 'POST', { host, port }, 4000),
    printRaw: (host, port, bytes, opts) => requestJson(
      '/print-raw',
      'POST',
      {
        host,
        port,
        bytesBase64: bytesToBase64(bytes),
        ...(opts?.openDrawer ? { openDrawer: true } : {}),
        ...(opts?.buzzer ? { buzzer: true } : {}),
        ...(opts?.spoolOnFailure ? { spoolOnFailure: true } : {}),
        ...(opts?.title ? { title: String(opts.title).slice(0, 120) } : {}),
      },
      30000
    ),
    printRawBatch: (host, port, payloads, opts) => requestJson(
      '/print-raw-batch',
      'POST',
      {
        host,
        port,
        payloadsBase64: (Array.isArray(payloads) ? payloads : []).map((b) => bytesToBase64(b)),
        ...(opts?.openDrawerOnLast ? { openDrawerOnLast: true } : {}),
        ...(opts?.buzzer ? { buzzer: true } : {}),
        ...(opts?.spoolOnFailure ? { spoolOnFailure: true } : {}),
        ...(opts?.title ? { title: String(opts.title).slice(0, 120) } : {}),
      },
      16000
    ),
    listSpool: () => requestJson('/spool', 'GET', undefined, 5000),
    retrySpool: (id) => requestJson('/spool/retry', 'POST', id ? { id } : {}, 15000),
    dismissSpool: (id) => requestJson('/spool/dismiss', 'POST', { id }, 5000),
    networkDiagnostics: (host, port) => requestJson(
      '/diagnostics/network',
      'POST',
      { ...(host ? { host } : {}), ...(port ? { port } : {}) },
      8000
    ),
    discoverBluetooth: () => requestJson('/bluetooth/discover', 'POST', {}, 8000),
    probeBluetooth: (queueName) => requestJson(
      '/bluetooth/probe',
      'POST',
      typeof queueName === 'string' && queueName.trim() ? { queueName: queueName.trim() } : {},
      6000
    ),
    statusBluetooth: (queueName) => requestJson(
      '/bluetooth/status',
      'POST',
      typeof queueName === 'string' && queueName.trim() ? { queueName: queueName.trim() } : {},
      5000
    ),
    kickDrawerBluetooth: (queueName) => requestJson(
      '/bluetooth/kick-drawer',
      'POST',
      typeof queueName === 'string' && queueName.trim() ? { queueName: queueName.trim() } : {},
      5000
    ),
    printRawBluetooth: (queueName, bytes, opts) => requestJson(
      '/bluetooth/print-raw',
      'POST',
      {
        ...(typeof queueName === 'string' && queueName.trim() ? { queueName: queueName.trim() } : {}),
        bytesBase64: bytesToBase64(bytes),
        ...(opts?.openDrawer ? { openDrawer: true } : {}),
        ...(opts?.buzzer ? { buzzer: true } : {}),
        ...(opts?.spoolOnFailure ? { spoolOnFailure: true } : {}),
        ...(opts?.title ? { title: String(opts.title).slice(0, 120) } : {}),
      },
      30000
    ),
    printRawBatchBluetooth: (queueName, payloads, opts) => requestJson(
      '/bluetooth/print-raw-batch',
      'POST',
      {
        ...(typeof queueName === 'string' && queueName.trim() ? { queueName: queueName.trim() } : {}),
        payloadsBase64: (Array.isArray(payloads) ? payloads : []).map((b) => bytesToBase64(b)),
        ...(opts?.openDrawerOnLast ? { openDrawerOnLast: true } : {}),
        ...(opts?.buzzer ? { buzzer: true } : {}),
        ...(opts?.spoolOnFailure ? { spoolOnFailure: true } : {}),
        ...(opts?.title ? { title: String(opts.title).slice(0, 120) } : {}),
      },
      30000
    ),
    listSystemPrinters: () => requestJson('/system-printers', 'GET', undefined, 5000),
    printSilent: (html, deviceName, options) => {
      const opts = typeof deviceName === 'object' && deviceName !== null
        ? deviceName
        : { ...(options && typeof options === 'object' ? options : {}), ...(deviceName ? { deviceName } : {}) };
      return requestJson('/print-silent', 'POST', {
        html,
        ...(opts.deviceName ? { deviceName: opts.deviceName } : {}),
        ...(opts.pageSizeMicrons ? { pageSizeMicrons: opts.pageSizeMicrons } : {}),
        ...(opts.copies ? { copies: opts.copies } : {}),
        ...(typeof opts.landscape === 'boolean' ? { landscape: opts.landscape } : {}),
      }, 45000);
    },
    printBrotherQl: (payload) => requestJson('/print-brother-ql', 'POST', payload && typeof payload === 'object' ? payload : {}, 45000),
    getBrotherRollStatus: (host) => {
      const cleanHost = typeof host === 'string' ? host.trim() : String(host?.host || '').trim();
      const qs = cleanHost ? `?host=${encodeURIComponent(cleanHost)}` : '';
      return requestJson(`/brother-roll-status${qs}`, 'GET', undefined, 5000);
    },
  });
}

function getElectronAppVersion() {
  if (typeof window !== 'undefined') {
    const direct = String(window.clubCommanderDesktop?.appVersion || '').trim();
    if (direct) return direct;
    try {
      const legacy = typeof window.electronAPI?.getVersion === 'function'
        ? String(window.electronAPI.getVersion() || '').trim()
        : '';
      if (legacy) return legacy;
    } catch { /* ignore */ }
  }
  return (typeof navigator !== 'undefined' && (navigator.userAgent || '').match(/ClubCommander\/([\d.]+)/i)?.[1]) || '';
}

/** The practice cashier is open in this tab (practiceWall.js): no printer, drawer or print record is touched. */
const practiceOn = () => typeof window !== 'undefined' && Boolean(window.__cashierPractice);
const demoSandboxOn = () => typeof window !== 'undefined' && isClubJaqkDemoBrowserSession();

function getElectronPreloadLanBridge() {
  if (typeof window === 'undefined') return null;
  const bridge = window.clubCommanderLanPrinter || window.clubCommanderDesktop?.lanPrinter || null;
  if (
    bridge &&
    typeof bridge.discover === 'function' &&
    typeof bridge.probe === 'function' &&
    typeof bridge.printRaw === 'function'
  ) {
    return bridge;
  }
  return null;
}

function getDesktopLanBridge() {
  if (practiceOn() || demoSandboxOn()) return null;
  return getElectronPreloadLanBridge() || _localHttpBridge || null;
}

/**
 * Probe the origin-locked Club Commander Desktop localhost companion print bridge
 * (`http://127.0.0.1:18100/health`) so regular web browsers (Chrome / Safari / Edge)
 * get the same router Star TSP100III discovery, raw TCP 9100 printing, and zero-dialog
 * silent OS printing whenever Club Commander Desktop v1.1.5+ is running locally.
 */
export async function probeLocalPrintBridge(options = {}) {
  if (practiceOn() || demoSandboxOn()) return { available: false, mode: 'none', version: '', capabilities: null };
  const force = Boolean(options?.force);
  if (getElectronPreloadLanBridge()) {
    const pre = getElectronPreloadLanBridge();
    const version = getElectronAppVersion();
    _localBridgeMeta = {
      available: true,
      mode: 'electron',
      version,
      capabilities: {
        lanDiscovery: true,
        rawTcp9100: true,
        bluetoothStar: typeof pre?.discoverBluetooth === 'function' && typeof pre?.printRawBluetooth === 'function',
        silentOsPrint: typeof pre?.printSilent === 'function',
        silentPrintPageSize: typeof pre?.printSilent === 'function',
        brotherQlRaster: typeof pre?.printBrotherQl === 'function',
        brotherRollStatus: typeof pre?.getBrotherRollStatus === 'function',
        starStatus: typeof pre?.status === 'function',
        cashDrawerKick: typeof pre?.kickDrawer === 'function',
        fifoQueue: true,
        trayPersistence: true,
      },
    };
    return { ..._localBridgeMeta };
  }
  if (_localHttpBridge && !force) {
    return { ..._localBridgeMeta, available: true, mode: 'http' };
  }
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return { available: false, mode: 'none', version: '', capabilities: null };
  }
  if (!force && _localBridgeProbeFailedAt && (Date.now() - _localBridgeProbeFailedAt) < 15000) {
    return { available: false, mode: 'none', version: '', capabilities: null };
  }
  if (_localBridgeProbePromise && !force) {
    return _localBridgeProbePromise;
  }

  const timeoutMs = Math.max(200, Math.min(4000, Number(options?.timeoutMs) || 800));
  const run = (async () => {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(`${LOCAL_PRINT_BRIDGE_URL}/health`, {
        method: 'GET',
        mode: 'cors',
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if (!res.ok) {
        _localHttpBridge = null;
        _localBridgeMeta = { available: false, mode: 'none', version: '', capabilities: null };
        _localBridgeProbeFailedAt = Date.now();
        return { ..._localBridgeMeta };
      }
      const json = await res.json().catch(() => null);
      if (json?.ok && json?.service === 'club-commander-print-bridge') {
        _localHttpBridge = createLocalHttpPrintBridge(LOCAL_PRINT_BRIDGE_URL);
        _localBridgeProbeFailedAt = 0;
        _localBridgeMeta = {
          available: true,
          mode: 'http',
          version: typeof json.version === 'string' ? json.version : '',
          capabilities: json.capabilities && typeof json.capabilities === 'object' ? json.capabilities : null,
        };
        notifyListeners();
        return { ..._localBridgeMeta };
      }
      _localHttpBridge = null;
      _localBridgeMeta = { available: false, mode: 'none', version: '', capabilities: null };
      _localBridgeProbeFailedAt = Date.now();
      return { ..._localBridgeMeta };
    } catch {
      _localHttpBridge = null;
      _localBridgeMeta = { available: false, mode: 'none', version: '', capabilities: null };
      _localBridgeProbeFailedAt = Date.now();
      return { ..._localBridgeMeta };
    } finally {
      if (timer) clearTimeout(timer);
    }
  })();

  _localBridgeProbePromise = run;
  run.finally(() => {
    if (_localBridgeProbePromise === run) _localBridgeProbePromise = null;
  });
  return run;
}

/**
 * Return metadata from the most recent Localhost Companion Print Bridge probe
 * (mode, Desktop app version, and capabilities).
 */
export function getLocalPrintBridgeInfo() {
  if (getElectronPreloadLanBridge() && !_localBridgeMeta.available) {
    const pre = getElectronPreloadLanBridge();
    const version = getElectronAppVersion();
    return {
      available: true,
      mode: 'electron',
      version,
      capabilities: {
        lanDiscovery: true,
        rawTcp9100: true,
        bluetoothStar: typeof pre?.discoverBluetooth === 'function' && typeof pre?.printRawBluetooth === 'function',
        silentOsPrint: typeof pre?.printSilent === 'function',
        silentPrintPageSize: typeof pre?.printSilent === 'function',
        brotherQlRaster: typeof pre?.printBrotherQl === 'function',
        brotherRollStatus: typeof pre?.getBrotherRollStatus === 'function',
        starStatus: typeof pre?.status === 'function',
        cashDrawerKick: typeof pre?.kickDrawer === 'function',
        fifoQueue: true,
        trayPersistence: true,
      },
    };
  }
  return { ..._localBridgeMeta };
}

/**
 * Reset cached localhost bridge probe state (primarily for tests / explicit retry).
 */
export function resetLocalPrintBridgeState() {
  _localHttpBridge = null;
  _localBridgeMeta = { available: false, mode: 'none', version: '', capabilities: null };
  _localBridgeProbePromise = null;
  _localBridgeProbeFailedAt = 0;
  _recentPrintDedupe.clear();
}

export function resetPrintDedupeCache() {
  _recentPrintDedupe.clear();
}

/* ─── POS Settings, Template Choice, Cross-Tab Sync & Audit History ──────── */

function broadcastPrinterSync(kind = 'printer') {
  if (typeof window === 'undefined') return;
  try {
    if (typeof BroadcastChannel === 'function') {
      if (!_syncChannel) _syncChannel = new BroadcastChannel(PRINTER_SYNC_CHANNEL_NAME);
      _syncChannel.postMessage({ kind, ts: Date.now() });
    }
  } catch { /* ignore unsupported BroadcastChannel */ }
}

function notifySettingsListeners() {
  const payload = {
    templateId: getTournamentReceiptTemplate(),
    settings: getPosPrintSettings(),
    printer: getConnectedPrinterInfo(),
    history: getPrintHistory(),
    failedQueue: getFailedPrintQueue(),
  };
  for (const fn of _settingsListeners) {
    try { fn(payload); } catch { /* ignore subscriber errors */ }
  }
}

function bindCrossTabSyncListeners() {
  if (_crossTabSyncBound || typeof window === 'undefined') return;
  _crossTabSyncBound = true;
  const syncFromStorage = () => {
    const savedBt = getSavedBluetoothPrinter();
    const savedLan = getSavedLanPrinter();
    if (savedBt?.queueName && isDesktopBluetoothPrintingAvailable()) {
      const normalized = normalizeBluetoothPrinterInfo(savedBt, savedBt.queueName, savedBt.protocol);
      _connectedBluetooth = { queueName: normalized.queueName, address: normalized.address, info: normalized };
      _connectedLan = null;
      _connectedInfo = normalized;
    } else if (savedLan?.host && isDesktopLanPrintingAvailable()) {
      const normalized = normalizeLanPrinterInfo(savedLan, savedLan.host, savedLan.port, savedLan.protocol);
      _connectedLan = { host: normalized.host, port: normalized.port, info: normalized };
      _connectedBluetooth = null;
      _connectedInfo = normalized;
    } else {
      if (!savedLan && _connectedLan) {
        _connectedLan = null;
        if (_connectedInfo?.transport === 'lan') _connectedInfo = null;
      }
      if (!savedBt && _connectedBluetooth) {
        _connectedBluetooth = null;
        if (_connectedInfo?.transport === 'bluetooth') _connectedInfo = null;
      }
    }
    notifyListeners();
    notifySettingsListeners();
  };

  try {
    window.addEventListener('storage', (ev) => {
      if (!ev || !ev.key) return;
      if (
        ev.key === LAN_PRINTER_STORAGE_KEY ||
        ev.key === BLUETOOTH_PRINTER_STORAGE_KEY ||
        ev.key === PRINTER_INFO_KEY ||
        ev.key === RECEIPT_TEMPLATE_STORAGE_KEY ||
        ev.key === POS_PRINT_SETTINGS_KEY ||
        ev.key === VENUE_POS_DEFAULTS_KEY ||
        ev.key === PAPER_ROLL_STORAGE_KEY ||
        ev.key === REPRINT_COUNTER_STORAGE_KEY ||
        ev.key === PRINT_HISTORY_STORAGE_KEY ||
        ev.key === FAILED_PRINT_QUEUE_KEY ||
        ev.key === SILENT_AUTOPRINT_KEY ||
        ev.key === SYSTEM_PRINTER_STORAGE_KEY ||
        ev.key === LABEL_PRINTER_STORAGE_KEY ||
        ev.key === BROTHER_QL_LAN_STORAGE_KEY
      ) {
        syncFromStorage();
      }
    });
  } catch { /* ignore */ }

  try {
    if (typeof BroadcastChannel === 'function') {
      if (!_syncChannel) _syncChannel = new BroadcastChannel(PRINTER_SYNC_CHANNEL_NAME);
      _syncChannel.addEventListener('message', () => {
        syncFromStorage();
      });
    }
  } catch { /* ignore */ }
}

export function subscribePosPrintSettings(listener) {
  if (typeof listener !== 'function') return () => {};
  bindCrossTabSyncListeners();
  _settingsListeners.add(listener);
  return () => { _settingsListeners.delete(listener); };
}

export function getTournamentReceiptTemplate() {
  const ls = getSafeLocalStorage();
  if (!ls) return DEFAULT_TOURNAMENT_TEMPLATE;
  try {
    const val = String(ls.getItem(RECEIPT_TEMPLATE_STORAGE_KEY) || '').trim();
    return VALID_TOURNAMENT_TEMPLATES.includes(val) ? val : DEFAULT_TOURNAMENT_TEMPLATE;
  } catch {
    return DEFAULT_TOURNAMENT_TEMPLATE;
  }
}

export function setTournamentReceiptTemplate(templateId) {
  const next = VALID_TOURNAMENT_TEMPLATES.includes(templateId)
    ? templateId
    : DEFAULT_TOURNAMENT_TEMPLATE;
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      ls.setItem(RECEIPT_TEMPLATE_STORAGE_KEY, next);
    } catch { /* ignore */ }
  }
  broadcastPrinterSync('template');
  notifySettingsListeners();
  return next;
}

function sanitizeRoleHost(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  return isValidPrivateLanIpv4(raw) ? raw : '';
}

function sanitizeLegalText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 280);
}

function readVenuePosDefaults() {
  const ls = getSafeLocalStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem(VENUE_POS_DEFAULTS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? normalizeVenuePosPrintSettings(parsed) : null;
  } catch {
    return null;
  }
}

export function getPosPrintSettings() {
  const venueDef = readVenuePosDefaults();
  const base = {
    ...DEFAULT_POS_PRINT_SETTINGS,
    savedVlanPrinters: [...(venueDef?.savedVlanPrinters || [])],
    rolePrinters: {
      ...DEFAULT_POS_PRINT_SETTINGS.rolePrinters,
      ...(venueDef?.rolePrinters || {}),
    },
    ...(venueDef ? {
      paperWidth: venueDef.paperWidth,
      density: venueDef.density,
      receiptLang: venueDef.receiptLang,
      dualCopyTournament: venueDef.dualCopyTournament,
      dualCopyCashier: venueDef.dualCopyCashier,
      cashDrawerKickCashier: venueDef.cashDrawerKickCashier,
      cutMode: venueDef.cutMode,
      marginTrim: venueDef.marginTrim,
      buzzerOnQueue: venueDef.buzzerOnQueue,
      show1dBarcode: venueDef.show1dBarcode,
      customDisclaimer: venueDef.customDisclaimer,
      customMediaRelease: venueDef.customMediaRelease,
      failoverHost: venueDef.failoverHost,
      cloudPrntEnabled: venueDef.cloudPrntEnabled,
    } : {}),
  };
  const ls = getSafeLocalStorage();
  if (!ls) return base;
  try {
    const raw = ls.getItem(POS_PRINT_SETTINGS_KEY);
    if (!raw) return base;
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object') return base;
    return {
      paperWidth: p.paperWidth === '58mm' ? '58mm' : (p.paperWidth === '80mm' ? '80mm' : base.paperWidth),
      density: p.density === 'dark' || p.density === 'extra-dark' || p.density === 'normal' ? p.density : base.density,
      receiptLang: p.receiptLang === 'en' || p.receiptLang === 'es' || p.receiptLang === 'auto' ? p.receiptLang : base.receiptLang,
      receiptCopyCount: {
        tournament: normalizeReceiptCopyCount(p.receiptCopyCount?.tournament),
        cashier: normalizeReceiptCopyCount(p.receiptCopyCount?.cashier),
      },
      dualCopyTournament: typeof p.dualCopyTournament === 'boolean' ? p.dualCopyTournament : base.dualCopyTournament,
      dualCopyCashier: typeof p.dualCopyCashier === 'boolean' ? p.dualCopyCashier : base.dualCopyCashier,
      cashDrawerKickCashier: typeof p.cashDrawerKickCashier === 'boolean' ? p.cashDrawerKickCashier : base.cashDrawerKickCashier,
      cutMode: p.cutMode === 'full' ? 'full' : (p.cutMode === 'partial' ? 'partial' : base.cutMode),
      marginTrim: p.marginTrim === 'compact' ? 'compact' : (p.marginTrim === 'standard' ? 'standard' : base.marginTrim),
      buzzerOnQueue: typeof p.buzzerOnQueue === 'boolean' ? p.buzzerOnQueue : base.buzzerOnQueue,
      show1dBarcode: typeof p.show1dBarcode === 'boolean' ? p.show1dBarcode : base.show1dBarcode,
      customDisclaimer: typeof p.customDisclaimer === 'string' ? sanitizeLegalText(p.customDisclaimer) : base.customDisclaimer,
      customMediaRelease: typeof p.customMediaRelease === 'string' ? sanitizeLegalText(p.customMediaRelease) : base.customMediaRelease,
      failoverHost: typeof p.failoverHost === 'string' ? sanitizeRoleHost(p.failoverHost) : base.failoverHost,
      savedVlanPrinters: Array.isArray(p.savedVlanPrinters)
        ? sanitizeSavedVlanPrinters(p.savedVlanPrinters)
        : base.savedVlanPrinters,
      cloudPrntEnabled: typeof p.cloudPrntEnabled === 'boolean' ? p.cloudPrntEnabled : base.cloudPrntEnabled,
      rolePrinters: {
        cage: p.rolePrinters && 'cage' in p.rolePrinters ? sanitizeRoleHost(p.rolePrinters.cage) : base.rolePrinters.cage,
        tournament: p.rolePrinters && 'tournament' in p.rolePrinters ? sanitizeRoleHost(p.rolePrinters.tournament) : base.rolePrinters.tournament,
        floor: p.rolePrinters && 'floor' in p.rolePrinters ? sanitizeRoleHost(p.rolePrinters.floor) : base.rolePrinters.floor,
      },
    };
  } catch {
    return base;
  }
}
setReceiptSettingsProvider(getPosPrintSettings);

export function setPosPrintSettings(patch = {}) {
  const prev = getPosPrintSettings();
  const nextRoles = {
    cage: patch?.rolePrinters && 'cage' in patch.rolePrinters
      ? sanitizeRoleHost(patch.rolePrinters.cage)
      : prev.rolePrinters.cage,
    tournament: patch?.rolePrinters && 'tournament' in patch.rolePrinters
      ? sanitizeRoleHost(patch.rolePrinters.tournament)
      : prev.rolePrinters.tournament,
    floor: patch?.rolePrinters && 'floor' in patch.rolePrinters
      ? sanitizeRoleHost(patch.rolePrinters.floor)
      : prev.rolePrinters.floor,
  };
  const next = {
    paperWidth: patch.paperWidth === '58mm' ? '58mm' : (patch.paperWidth === '80mm' ? '80mm' : prev.paperWidth),
    density: patch.density === 'normal' || patch.density === 'dark' || patch.density === 'extra-dark'
      ? patch.density
      : prev.density,
    receiptLang: patch.receiptLang === 'auto' || patch.receiptLang === 'en' || patch.receiptLang === 'es'
      ? patch.receiptLang
      : prev.receiptLang,
    receiptCopyCount: {
      tournament: normalizeReceiptCopyCount(patch.receiptCopyCount?.tournament) ?? prev.receiptCopyCount.tournament,
      cashier: normalizeReceiptCopyCount(patch.receiptCopyCount?.cashier) ?? prev.receiptCopyCount.cashier,
    },
    dualCopyTournament: typeof patch.dualCopyTournament === 'boolean' ? patch.dualCopyTournament : prev.dualCopyTournament,
    dualCopyCashier: typeof patch.dualCopyCashier === 'boolean' ? patch.dualCopyCashier : prev.dualCopyCashier,
    cashDrawerKickCashier: typeof patch.cashDrawerKickCashier === 'boolean' ? patch.cashDrawerKickCashier : prev.cashDrawerKickCashier,
    cutMode: patch.cutMode === 'full' ? 'full' : (patch.cutMode === 'partial' ? 'partial' : prev.cutMode),
    marginTrim: patch.marginTrim === 'compact' ? 'compact' : (patch.marginTrim === 'standard' ? 'standard' : prev.marginTrim),
    buzzerOnQueue: typeof patch.buzzerOnQueue === 'boolean' ? patch.buzzerOnQueue : prev.buzzerOnQueue,
    show1dBarcode: typeof patch.show1dBarcode === 'boolean' ? patch.show1dBarcode : prev.show1dBarcode,
    customDisclaimer: 'customDisclaimer' in patch ? sanitizeLegalText(patch.customDisclaimer) : prev.customDisclaimer,
    customMediaRelease: 'customMediaRelease' in patch ? sanitizeLegalText(patch.customMediaRelease) : prev.customMediaRelease,
    failoverHost: 'failoverHost' in patch ? sanitizeRoleHost(patch.failoverHost) : prev.failoverHost,
    savedVlanPrinters: Array.isArray(patch.savedVlanPrinters)
      ? sanitizeSavedVlanPrinters(patch.savedVlanPrinters)
      : prev.savedVlanPrinters,
    cloudPrntEnabled: typeof patch.cloudPrntEnabled === 'boolean' ? patch.cloudPrntEnabled : prev.cloudPrntEnabled,
    rolePrinters: nextRoles,
  };
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      ls.setItem(POS_PRINT_SETTINGS_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
  }
  broadcastPrinterSync('settings');
  notifySettingsListeners();
  return next;
}

/**
 * Hydrate venue-level POS defaults downloaded from `/api/commander/settings`
 * so newly onboarded cage PCs inherit room settings automatically while still
 * allowing local workstation overrides unless `overrideLocal: true` is passed.
 */
export function hydrateVenuePosPrintSettings(venuePosSettings, options = {}) {
  if (!venuePosSettings || typeof venuePosSettings !== 'object') return getPosPrintSettings();
  const normalized = normalizeVenuePosPrintSettings(venuePosSettings);
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      ls.setItem(VENUE_POS_DEFAULTS_KEY, JSON.stringify(normalized));
      if (options.overrideLocal === true) {
        ls.setItem(POS_PRINT_SETTINGS_KEY, JSON.stringify({
          ...getPosPrintSettings(),
          ...normalized,
        }));
      }
      const existingTpl = ls.getItem(RECEIPT_TEMPLATE_STORAGE_KEY);
      if (options.overrideLocal === true || !existingTpl) {
        ls.setItem(RECEIPT_TEMPLATE_STORAGE_KEY, normalized.tournamentTemplate);
      }
    } catch { /* ignore */ }
  }
  broadcastPrinterSync('settings');
  notifySettingsListeners();
  return getPosPrintSettings();
}

async function resolveStaffFetcher(customFetcher) {
  if (typeof customFetcher === 'function') return customFetcher;
  try {
    const mod = await import('./commanderFetch');
    if (typeof mod?.commanderFetch === 'function') return mod.commanderFetch;
  } catch { /* fall back to global fetch */ }
  return typeof fetch === 'function' ? fetch : null;
}

/**
 * Persist current or patched POS settings as the venue's shared cloud default in
 * Supabase (`PUT /api/commander/settings`).
 */
export async function saveVenuePosPrintSettings(patch = {}, fetcher = null) {
  const current = getPosPrintSettings();
  const templateId = patch.tournamentTemplate || getTournamentReceiptTemplate();
  const payload = normalizeVenuePosPrintSettings({
    ...current,
    ...patch,
    tournamentTemplate: templateId,
  });
  const doFetch = await resolveStaffFetcher(fetcher);
  if (!doFetch) return { ok: false, error: 'Fetch Unavailable.' };
  try {
    const res = await doFetch('/api/commander/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pos_print_settings: payload }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success === false) {
      return { ok: false, error: json?.error?.message || json?.error || 'Could Not Save Venue Print Profile.' };
    }
    hydrateVenuePosPrintSettings(payload, { overrideLocal: true });
    return { ok: true, settings: payload };
  } catch (err) {
    return { ok: false, error: err?.message || 'Network Error Saving Venue Print Profile.' };
  }
}

/* ─── Software Paper-Roll Fuel Gauge (230 ft / 70 m Roll at 203 DPI) ──────── */

function readPaperRollMap() {
  const ls = getSafeLocalStorage();
  if (!ls) return {};
  try {
    const raw = ls.getItem(PAPER_ROLL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function resolveRollKey(hostArg) {
  const savedLan = getSavedLanPrinter();
  const savedBt = getSavedBluetoothPrinter();
  return String(
    hostArg ||
    _connectedBluetooth?.queueName ||
    _connectedLan?.host ||
    savedBt?.queueName ||
    savedLan?.host ||
    'default'
  ).trim() || 'default';
}

export function getPaperRollStatus(hostArg) {
  const key = resolveRollKey(hostArg);
  const map = readPaperRollMap();
  const entry = map[key] || { dotsPrinted: 0, capacityDots: DEFAULT_PAPER_ROLL_CAPACITY_DOTS, updatedAt: null };
  const dotsPrinted = Math.max(0, Number(entry.dotsPrinted) || 0);
  const capacityDots = Math.max(10000, Number(entry.capacityDots) || DEFAULT_PAPER_ROLL_CAPACITY_DOTS);
  const metersPrinted = Number(((dotsPrinted / 8) / 1000).toFixed(2));
  const totalMeters = Number(((capacityDots / 8) / 1000).toFixed(1));
  const remainingPct = Math.max(0, Math.min(100, Math.round((1 - dotsPrinted / capacityDots) * 100)));
  return {
    host: key,
    dotsPrinted,
    capacityDots,
    metersPrinted,
    totalMeters,
    remainingPct,
    lowWarning: remainingPct <= 15,
    updatedAt: entry.updatedAt || null,
  };
}

export function recordPaperRollUsage(hostArg, dotRows) {
  const rows = Math.max(0, Math.round(Number(dotRows) || 0));
  if (rows <= 0) return getPaperRollStatus(hostArg);
  const key = resolveRollKey(hostArg);
  const map = readPaperRollMap();
  const prev = map[key] || { dotsPrinted: 0, capacityDots: DEFAULT_PAPER_ROLL_CAPACITY_DOTS };
  map[key] = {
    dotsPrinted: (Number(prev.dotsPrinted) || 0) + rows,
    capacityDots: Number(prev.capacityDots) || DEFAULT_PAPER_ROLL_CAPACITY_DOTS,
    updatedAt: new Date().toISOString(),
  };
  const ls = getSafeLocalStorage();
  if (ls) {
    try { ls.setItem(PAPER_ROLL_STORAGE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
  }
  broadcastPrinterSync('paper-roll');
  notifySettingsListeners();
  return getPaperRollStatus(key);
}

export function resetPaperRollCounter(hostArg, rollMeters = DEFAULT_PAPER_ROLL_METERS) {
  const key = resolveRollKey(hostArg);
  const map = readPaperRollMap();
  const safeMeters = Math.max(10, Math.min(200, Number(rollMeters) || DEFAULT_PAPER_ROLL_METERS));
  map[key] = {
    dotsPrinted: 0,
    capacityDots: Math.round(safeMeters * 1000 * 8),
    updatedAt: new Date().toISOString(),
  };
  const ls = getSafeLocalStorage();
  if (ls) {
    try { ls.setItem(PAPER_ROLL_STORAGE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
  }
  broadcastPrinterSync('paper-roll');
  notifySettingsListeners();
  return getPaperRollStatus(key);
}

/* ─── Monotonic Reprint Counter & Offline-First Server Audit Sync ────────── */

function readReprintCounterMap() {
  const ls = getSafeLocalStorage();
  if (!ls) return {};
  try {
    const raw = ls.getItem(REPRINT_COUNTER_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function getLocalReprintCount(receiptKey) {
  const key = String(receiptKey || '').trim();
  if (!key) return 0;
  return Math.max(0, Number(readReprintCounterMap()[key]) || 0);
}

export function incrementLocalReprintCounter(receiptKey, serverCount = null) {
  const key = String(receiptKey || '').trim();
  if (!key) return 1;
  const map = readReprintCounterMap();
  const localPrev = Math.max(0, Number(map[key]) || 0);
  const next = Number.isInteger(serverCount) && serverCount > localPrev ? serverCount : (localPrev + 1);
  map[key] = next;
  // Bound stored map size to latest 200 receipt keys
  const keys = Object.keys(map);
  if (keys.length > 200) {
    for (const oldKey of keys.slice(0, keys.length - 200)) delete map[oldKey];
  }
  const ls = getSafeLocalStorage();
  if (ls) {
    try { ls.setItem(REPRINT_COUNTER_STORAGE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
  }
  broadcastPrinterSync('reprint-counter');
  return next;
}

export function getOfflinePrintAuditQueue() {
  const ls = getSafeLocalStorage();
  if (!ls) return [];
  try {
    const raw = ls.getItem(OFFLINE_AUDIT_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveOfflinePrintAuditQueue(list) {
  const ls = getSafeLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(OFFLINE_AUDIT_QUEUE_KEY, JSON.stringify(list.slice(0, MAX_OFFLINE_AUDIT_QUEUE)));
  } catch { /* ignore */ }
}

function bindOnlineAuditFlush() {
  if (_onlineAuditSyncBound || typeof window === 'undefined') return;
  _onlineAuditSyncBound = true;
  try {
    window.addEventListener('online', () => {
      flushOfflinePrintAuditQueue().catch(() => {});
    });
  } catch { /* ignore */ }
}

/**
 * Flush queued local-LAN print audit events to `/api/commander/print-jobs/audit`
 * once internet connectivity returns after an ISP drop.
 */
export async function flushOfflinePrintAuditQueue(fetcher = null) {
  const queue = getOfflinePrintAuditQueue();
  if (practiceOn()) return { flushed: 0, remaining: queue.length };
  if (queue.length === 0) return { flushed: 0, remaining: 0 };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { flushed: 0, remaining: queue.length };
  }
  const doFetch = await resolveStaffFetcher(fetcher);
  if (!doFetch) return { flushed: 0, remaining: queue.length };

  const remaining = [];
  let flushed = 0;
  for (const item of queue) {
    try {
      const res = await doFetch('/api/commander/print-jobs/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      });
      if (res && res.ok) {
        flushed += 1;
      } else {
        remaining.push(item);
      }
    } catch {
      remaining.push(item);
    }
  }
  saveOfflinePrintAuditQueue(remaining);
  return { flushed, remaining: remaining.length };
}

/**
 * Record a print, reprint, void slip, no-sale drawer kick, or Cage Z-Tape into
 * the server-side tamper-evident audit ledger. Automatically queues locally for
 * flush on reconnect if the room's ISP is temporarily down while local LAN stays up.
 */
export async function recordServerPrintAudit(entry = {}, fetcher = null) {
  if (practiceOn()) return { ok: false, queuedOffline: false, reprintNumber: 0 };
  bindOnlineAuditFlush();
  const payload = {
    action_type: entry.actionType || (entry.isReprint ? 'reprint' : 'print'),
    receipt_key: String(entry.receiptKey || entry.dedupeKey || `${entry.actionType || 'print'}:${Date.now()}`).slice(0, 120),
    title: String(entry.title || 'Thermal Receipt').slice(0, 140),
    player_name: entry.playerName ? String(entry.playerName).slice(0, 100) : '',
    member_id: entry.memberId ? String(entry.memberId).slice(0, 80) : '',
    amount: entry.amount ? String(entry.amount).slice(0, 40) : '',
    printer_name: entry.printerName ? String(entry.printerName).slice(0, 100) : '',
    transport: entry.transport ? String(entry.transport).slice(0, 40) : '',
    failover_used: Boolean(entry.failoverUsed),
    reason: entry.reason ? String(entry.reason).slice(0, 200) : '',
    offline_queued_at: entry.offlineQueuedAt || new Date().toISOString(),
  };
  const doFetch = await resolveStaffFetcher(fetcher);
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

  if (!doFetch || isOffline) {
    const next = [...getOfflinePrintAuditQueue(), payload].slice(-MAX_OFFLINE_AUDIT_QUEUE);
    saveOfflinePrintAuditQueue(next);
    return { ok: false, queuedOffline: true, reprintNumber: payload.action_type === 'reprint' ? getLocalReprintCount(payload.receipt_key) : 0 };
  }

  try {
    const res = await doFetch('/api/commander/print-jobs/audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => null);
    if (!res || !res.ok || json?.success === false) {
      const next = [...getOfflinePrintAuditQueue(), payload].slice(-MAX_OFFLINE_AUDIT_QUEUE);
      saveOfflinePrintAuditQueue(next);
      return { ok: false, queuedOffline: true, reprintNumber: 0 };
    }
    const serverReprintNum = Number(json?.data?.reprint_number) || 0;
    if (payload.action_type === 'reprint' && serverReprintNum > 0) {
      incrementLocalReprintCounter(payload.receipt_key, serverReprintNum);
    }
    return { ok: true, queuedOffline: false, reprintNumber: serverReprintNum };
  } catch {
    const next = [...getOfflinePrintAuditQueue(), payload].slice(-MAX_OFFLINE_AUDIT_QUEUE);
    saveOfflinePrintAuditQueue(next);
    return { ok: false, queuedOffline: true, reprintNumber: 0 };
  }
}

export function resolveEffectiveReceiptLang(explicitLang) {
  if (explicitLang === 'es' || explicitLang === 'en') return explicitLang;
  const pref = getPosPrintSettings().receiptLang;
  if (pref === 'es' || pref === 'en') return pref;
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      const staffLang = String(ls.getItem('commander_staff_lang') || '').toLowerCase();
      if (staffLang === 'es') return 'es';
    } catch { /* ignore */ }
  }
  return 'en';
}

export function getPrintHistory() {
  const ls = getSafeLocalStorage();
  if (!ls) return [];
  try {
    const raw = ls.getItem(PRINT_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordPrintAudit(entry = {}) {
  const item = {
    id: entry.id || `pr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
    kind: String(entry.kind || 'receipt'),
    title: String(entry.title || 'Receipt').slice(0, 120),
    playerName: String(entry.playerName || '').slice(0, 80),
    amount: String(entry.amount || '').slice(0, 32),
    templateId: entry.templateId || '',
    printerName: String(entry.printerName || '').slice(0, 80),
    host: String(entry.host || '').slice(0, 64),
    transport: String(entry.transport || ''),
    ok: entry.ok !== false,
    isReprint: Boolean(entry.isReprint),
    error: entry.error ? String(entry.error).slice(0, 160) : '',
    receiptPayload: entry.receiptPayload && typeof entry.receiptPayload === 'object' ? entry.receiptPayload : null,
  };
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      const next = [item, ...getPrintHistory()].slice(0, MAX_PRINT_HISTORY);
      ls.setItem(PRINT_HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
  }
  notifySettingsListeners();
  return item;
}

export function clearPrintHistory() {
  const ls = getSafeLocalStorage();
  if (ls) {
    try { ls.removeItem(PRINT_HISTORY_STORAGE_KEY); } catch { /* ignore */ }
  }
  broadcastPrinterSync('history');
  notifySettingsListeners();
}

export function getFailedPrintQueue() {
  const ls = getSafeLocalStorage();
  if (!ls) return [];
  try {
    const raw = ls.getItem(FAILED_PRINT_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function enqueueFailedPrint(entry = {}) {
  const item = {
    id: entry.id || `fp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
    title: String(entry.title || 'Receipt').slice(0, 120),
    playerName: String(entry.playerName || '').slice(0, 80),
    error: String(entry.error || 'Printer Offline Or Paper Out.').slice(0, 180),
    role: entry.role || '',
    receiptPayload: entry.receiptPayload || null,
    deliveryUnknown: entry.deliveryUnknown === true,
    html: typeof entry.html === 'string' ? entry.html.slice(0, 48000) : '',
  };
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      const next = [item, ...getFailedPrintQueue().filter((x) => x.id !== item.id)].slice(0, MAX_FAILED_PRINT_QUEUE);
      ls.setItem(FAILED_PRINT_QUEUE_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
  }
  broadcastPrinterSync('failed-queue');
  notifySettingsListeners();
  return item;
}

export function dismissFailedPrint(id) {
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      const next = getFailedPrintQueue().filter((x) => x.id !== id);
      ls.setItem(FAILED_PRINT_QUEUE_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
  }
  broadcastPrinterSync('failed-queue');
  notifySettingsListeners();
}

export function clearPrintDedupeKey(dedupeKey) {
  const key = String(dedupeKey || '').trim();
  if (key) _recentPrintDedupe.delete(key);
}

export function shouldSuppressDuplicatePrint(dedupeKey, { isReprint = false, nowMs = Date.now() } = {}) {
  if (isReprint) return false;
  const key = String(dedupeKey || '').trim();
  if (!key) return false;
  for (const [k, ts] of _recentPrintDedupe.entries()) {
    if (nowMs - ts > PRINT_DEDUPE_WINDOW_MS) {
      _recentPrintDedupe.delete(k);
    }
  }
  const prev = _recentPrintDedupe.get(key);
  if (prev && (nowMs - prev) < PRINT_DEDUPE_WINDOW_MS) {
    return true;
  }
  _recentPrintDedupe.set(key, nowMs);
  return false;
}

/**
 * Query live Star TSP100III ASB status (online, paper out, paper low, cover open,
 * cutter error) via Club Commander Desktop v1.1.6+ `/status` endpoint, with
 * graceful probe fallback on Desktop v1.1.5.
 */
export async function getLanPrinterStatus(hostArg, portArg = 9100) {
  if (!isDesktopLanPrintingAvailable()) {
    await probeLocalPrintBridge();
  }
  const bridge = getDesktopLanBridge();
  const savedLan = getSavedLanPrinter();
  const savedBt = getSavedBluetoothPrinter();
  const explicitHost = String(hostArg || '').trim();
  const btQueue = !explicitHost
    ? String(_connectedBluetooth?.queueName || (!_connectedLan?.host && !savedLan?.host ? (savedBt?.queueName || '') : '')).trim()
    : '';
  if (btQueue && isDesktopBluetoothPrintingAvailable() && typeof bridge?.statusBluetooth === 'function') {
    try {
      const res = await bridge.statusBluetooth(btQueue);
      if (res && typeof res.online === 'boolean') {
        return {
          ok: res.ok !== false,
          online: Boolean(res.online),
          statusSupported: Boolean(res.statusSupported),
          statusSource: res.statusSource || 'cups-starbluetooth',
          coverOpen: Boolean(res.coverOpen),
          paperOut: Boolean(res.paperOut),
          paperLow: Boolean(res.paperLow),
          cutterError: Boolean(res.cutterError),
          drawerOpen: Boolean(res.drawerOpen),
          transport: 'bluetooth',
          queueName: res.queueName || btQueue,
          address: res.address || _connectedBluetooth?.address || savedBt?.address || '',
          host: '',
          port: 0,
          error: res.error || '',
        };
      }
    } catch (err) {
      return {
        ok: false,
        online: false,
        statusSupported: false,
        coverOpen: false,
        paperOut: false,
        paperLow: false,
        cutterError: false,
        transport: 'bluetooth',
        queueName: btQueue,
        host: '',
        port: 0,
        error: err?.message || 'Could Not Query Bluetooth Printer Status.',
      };
    }
  }
  const host = String(explicitHost || _connectedLan?.host || savedLan?.host || '').trim();
  const port = Number(portArg || _connectedLan?.port || savedLan?.port || 9100) || 9100;
  if (!bridge || !host) {
    return {
      ok: false,
      online: false,
      statusSupported: false,
      coverOpen: false,
      paperOut: false,
      paperLow: false,
      cutterError: false,
      host,
      port,
      error: !bridge ? 'Desktop Print Bridge Not Detected.' : 'No Star LAN Printer Configured.',
    };
  }
  try {
    if (typeof bridge.status === 'function') {
      const res = await bridge.status(host, port);
      if (res && typeof res.online === 'boolean') {
        return {
          ok: res.ok !== false,
          online: Boolean(res.online),
          statusSupported: Boolean(res.statusSupported),
          statusSource: res.statusSource || (res.statusSupported ? 'tcp-star-asb' : 'tcp-only'),
          coverOpen: Boolean(res.coverOpen),
          paperOut: Boolean(res.paperOut),
          paperLow: Boolean(res.paperLow),
          cutterError: Boolean(res.cutterError),
          drawerOpen: Boolean(res.drawerOpen),
          rawHex: res.rawHex || '',
          host,
          port,
          error: res.error || '',
        };
      }
    }
    const probe = await bridge.probe(host, port);
    return {
      ok: Boolean(probe?.ok),
      online: Boolean(probe?.reachable),
      statusSupported: false,
      coverOpen: false,
      paperOut: false,
      paperLow: false,
      cutterError: false,
      host,
      port,
      error: probe?.reachable ? '' : (probe?.error || 'Printer Offline.'),
    };
  } catch (err) {
    return {
      ok: false,
      online: false,
      statusSupported: false,
      coverOpen: false,
      paperOut: false,
      paperLow: false,
      cutterError: false,
      host,
      port,
      error: err?.message || 'Could Not Query Printer Status.',
    };
  }
}

/**
 * Send a Star cash drawer DK kick pulse (BEL 0x07) to the configured Star LAN
 * printer via Club Commander Desktop v1.1.6+ `/kick-drawer` (with raw fallback).
 */
export async function kickLanCashDrawer(hostArg, portArg = 9100) {
  if (practiceOn()) return window.__cashierPractice.printOff();
  if (!isDesktopLanPrintingAvailable()) {
    await probeLocalPrintBridge();
  }
  const bridge = getDesktopLanBridge();
  const savedLan = getSavedLanPrinter();
  const savedBt = getSavedBluetoothPrinter();
  const explicitHost = String(hostArg || '').trim();
  const btQueue = !explicitHost
    ? String(_connectedBluetooth?.queueName || (!_connectedLan?.host && !savedLan?.host ? (savedBt?.queueName || '') : '')).trim()
    : '';
  if (btQueue && isDesktopBluetoothPrintingAvailable() && typeof bridge?.kickDrawerBluetooth === 'function') {
    try {
      const res = await bridge.kickDrawerBluetooth(btQueue);
      return {
        ok: Boolean(res?.ok && res?.kicked !== false),
        kicked: Boolean(res?.ok && res?.kicked !== false),
        transport: 'bluetooth',
        queueName: res?.queueName || btQueue,
        error: res?.ok ? '' : (res?.error || 'Bluetooth Cash Drawer Kick Failed.'),
      };
    } catch (err) {
      return { ok: false, kicked: false, transport: 'bluetooth', queueName: btQueue, error: err?.message || 'Bluetooth Cash Drawer Kick Failed.' };
    }
  }
  const host = String(explicitHost || _connectedLan?.host || savedLan?.host || '').trim();
  const port = Number(portArg || _connectedLan?.port || savedLan?.port || 9100) || 9100;
  if (!bridge || !host) {
    return { ok: false, kicked: false, error: 'No Star LAN Printer Connected For Cash Drawer Kick.' };
  }
  try {
    if (typeof bridge.kickDrawer === 'function') {
      const res = await bridge.kickDrawer(host, port);
      if (res?.ok && res?.kicked !== false) {
        return { ok: true, kicked: true, host, port };
      }
    }
    const fallback = await bridge.printRaw(host, port, new Uint8Array([0x07]));
    return {
      ok: Boolean(fallback?.ok && fallback?.printed),
      kicked: Boolean(fallback?.ok && fallback?.printed),
      host,
      port,
      error: fallback?.ok ? '' : (fallback?.error || 'Cash Drawer Kick Failed.'),
    };
  } catch (err) {
    return { ok: false, kicked: false, host, port, error: err?.message || 'Cash Drawer Kick Failed.' };
  }
}

/**
 * Query failed raw print jobs persisted inside Club Commander Desktop v1.1.8+
 * disk-backed print spool (`GET /spool` or IPC `listSpool`).
 */
export async function getDesktopPrintSpool() {
  if (!isDesktopLanPrintingAvailable()) await probeLocalPrintBridge();
  const bridge = getDesktopLanBridge();
  if (!bridge || typeof bridge.listSpool !== 'function') {
    return { ok: false, supported: false, count: 0, items: [] };
  }
  try {
    const res = await bridge.listSpool();
    const items = Array.isArray(res?.items) ? res.items : (Array.isArray(res?.jobs) ? res.jobs : []);
    return { ok: res?.ok !== false, supported: true, count: Number(res?.count) || items.length, items };
  } catch (err) {
    return { ok: false, supported: true, count: 0, items: [], error: err?.message || 'Could Not Read Print Spool.' };
  }
}

export async function retryDesktopPrintSpool(id) {
  if (!isDesktopLanPrintingAvailable()) await probeLocalPrintBridge();
  const bridge = getDesktopLanBridge();
  if (!bridge || typeof bridge.retrySpool !== 'function') {
    return { ok: false, retried: 0, succeeded: 0, failed: 0, remaining: 0, error: 'Desktop Disk Spool Requires Club Commander Desktop v1.1.8+.' };
  }
  try {
    return await bridge.retrySpool(id);
  } catch (err) {
    return { ok: false, retried: 0, succeeded: 0, failed: 0, remaining: 0, error: err?.message || 'Retry Failed.' };
  }
}

export async function dismissDesktopPrintSpool(id) {
  if (!isDesktopLanPrintingAvailable()) await probeLocalPrintBridge();
  const bridge = getDesktopLanBridge();
  if (!bridge || typeof bridge.dismissSpool !== 'function') {
    return { ok: false, removed: 0, remaining: 0 };
  }
  try {
    return await bridge.dismissSpool(id);
  } catch {
    return { ok: false, removed: 0, remaining: 0 };
  }
}

/**
 * Run Windows/macOS local firewall & LAN reachability diagnostics via Club
 * Commander Desktop v1.1.8+ (`POST /diagnostics/network`).
 */
export async function runLanNetworkDiagnostics(hostArg, portArg = 9100) {
  if (!isDesktopLanPrintingAvailable()) await probeLocalPrintBridge();
  const bridge = getDesktopLanBridge();
  const saved = getSavedLanPrinter();
  const host = String(hostArg || _connectedLan?.host || saved?.host || '').trim();
  const port = Number(portArg || _connectedLan?.port || saved?.port || 9100) || 9100;
  if (!bridge || typeof bridge.networkDiagnostics !== 'function') {
    return {
      ok: false,
      supported: false,
      error: 'Network Diagnostics Require Club Commander Desktop v1.1.8+.',
    };
  }
  try {
    const res = await bridge.networkDiagnostics(host || undefined, host ? port : undefined);
    return { supported: true, ...(res && typeof res === 'object' ? res : { ok: false }) };
  } catch (err) {
    return { ok: false, supported: true, error: err?.message || 'Network Diagnostic Check Failed.' };
  }
}

/**
 * Build a clean, PII-free diagnostic JSON snapshot (no player names, phone numbers,
 * dollar amounts, or secrets) for 1-click support troubleshooting.
 */
export async function buildSanitizedPrintDiagnostics(options = {}) {
  const bridge = getLocalPrintBridgeInfo();
  const printer = getConnectedPrinterInfo();
  const settings = getPosPrintSettings();
  const roll = getPaperRollStatus(printer?.host || printer?.queueName);
  const failed = getFailedPrintQueue();
  const history = getPrintHistory();
  const offlineAudit = getOfflinePrintAuditQueue();
  const [statusRes, spoolRes, netDiag] = await Promise.all([
    options?.includeLiveProbe !== false && (printer?.host || printer?.queueName)
      ? getLanPrinterStatus(printer.host, printer.port || 9100).catch(() => null)
      : Promise.resolve(null),
    options?.includeLiveProbe !== false
      ? getDesktopPrintSpool().catch(() => null)
      : Promise.resolve(null),
    options?.includeNetworkDiag === true
      ? runLanNetworkDiagnostics(printer?.host, printer?.port || 9100).catch(() => null)
      : Promise.resolve(null),
  ]);

  return {
    schema: 'commander-print-diagnostics-v2',
    generatedAt: new Date().toISOString(),
    online: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
    userAgent: typeof navigator !== 'undefined' ? String(navigator.userAgent || '').slice(0, 180) : 'server',
    bridge: {
      available: Boolean(bridge?.available),
      mode: bridge?.mode || 'none',
      version: bridge?.version || '',
      capabilities: bridge?.capabilities || null,
    },
    printer: {
      connected: Boolean(printer?.connected),
      name: printer?.name || null,
      transport: printer?.transport || null,
      protocol: printer?.protocol || null,
      host: printer?.host || null,
      port: printer?.port || null,
      queueName: printer?.queueName || null,
      address: printer?.address || null,
      mac: printer?.mac || printer?.address || null,
      firmware: printer?.firmware || null,
    },
    liveStatus: statusRes ? {
      online: Boolean(statusRes.online),
      statusSupported: Boolean(statusRes.statusSupported),
      statusSource: statusRes.statusSource || null,
      coverOpen: Boolean(statusRes.coverOpen),
      paperOut: Boolean(statusRes.paperOut),
      paperLow: Boolean(statusRes.paperLow),
      cutterError: Boolean(statusRes.cutterError),
      drawerOpen: Boolean(statusRes.drawerOpen),
      error: statusRes.error || '',
    } : null,
    settings: {
      templateId: getTournamentReceiptTemplate(),
      silentAutoPrint: isSilentAutoPrintEnabled(),
      paperWidth: settings.paperWidth,
      density: settings.density,
      receiptLang: settings.receiptLang,
      cutMode: settings.cutMode,
      marginTrim: settings.marginTrim,
      dualCopyTournament: settings.dualCopyTournament,
      dualCopyCashier: settings.dualCopyCashier,
      cashDrawerKickCashier: settings.cashDrawerKickCashier,
      buzzerOnQueue: settings.buzzerOnQueue,
      show1dBarcode: settings.show1dBarcode,
      hasCustomDisclaimer: Boolean(settings.customDisclaimer),
      hasCustomMediaRelease: Boolean(settings.customMediaRelease),
      failoverHost: settings.failoverHost || null,
      savedVlanPrintersCount: (settings.savedVlanPrinters || []).length,
      rolePrintersConfigured: {
        cage: Boolean(settings.rolePrinters?.cage),
        tournament: Boolean(settings.rolePrinters?.tournament),
        floor: Boolean(settings.rolePrinters?.floor),
      },
      cloudPrntEnabled: Boolean(settings.cloudPrntEnabled),
    },
    paperRoll: {
      remainingPct: roll.remainingPct,
      metersPrinted: roll.metersPrinted,
      totalMeters: roll.totalMeters,
      lowWarning: roll.lowWarning,
    },
    queues: {
      browserFailedCount: failed.length,
      desktopSpoolCount: Number(spoolRes?.count) || 0,
      offlineAuditPendingCount: offlineAudit.length,
      recentHistoryCount: history.length,
      recentErrors: failed.slice(0, 5).map((f) => ({
        timestamp: f.timestamp,
        role: f.role || '',
        deliveryUnknown: Boolean(f.deliveryUnknown),
        error: String(f.error || '').slice(0, 120),
      })),
    },
    networkDiagnostics: netDiag || null,
  };
}

/**
 * Returns true when running inside Club Commander Desktop with the origin-gated
 * local-network (TCP port 9100) thermal printer bridge available.
 */
export function isDesktopLanPrintingAvailable() {
  return Boolean(getDesktopLanBridge());
}

/**
 * Returns true when Club Commander Desktop v1.1.9+ exposes native Bluetooth
 * Star TSP100III discovery and raw Star Graphic Mode printing.
 */
export function isDesktopBluetoothPrintingAvailable() {
  const pre = getElectronPreloadLanBridge();
  if (pre) {
    return typeof pre.discoverBluetooth === 'function' && typeof pre.printRawBluetooth === 'function';
  }
  return Boolean(
    _localHttpBridge &&
    _localBridgeMeta?.capabilities?.bluetoothStar === true &&
    typeof _localHttpBridge.discoverBluetooth === 'function' &&
    typeof _localHttpBridge.printRawBluetooth === 'function'
  );
}

/**
 * Returns true when Club Commander Desktop exposes zero-dialog silent OS
 * receipt printing (`window.clubCommanderLanPrinter.printSilent`, v1.1.4+).
 */
export function isDesktopSilentPrintAvailable() {
  const bridge = getDesktopLanBridge();
  return Boolean(bridge && typeof bridge.printSilent === 'function');
}

/**
 * Read the saved OS/system printer name used for zero-dialog silent fallback
 * inside Club Commander Desktop (empty string = auto-pick Star or OS default).
 */
export function getSavedSystemPrinter() {
  const ls = getSafeLocalStorage();
  if (!ls) return '';
  try {
    return String(ls.getItem(SYSTEM_PRINTER_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

/**
 * Persist the preferred OS/system printer name for zero-dialog Desktop fallback.
 */
export function setSavedSystemPrinter(deviceName) {
  const next = typeof deviceName === 'string' ? deviceName.trim().slice(0, 200) : '';
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      if (next) ls.setItem(SYSTEM_PRINTER_STORAGE_KEY, next);
      else ls.removeItem(SYSTEM_PRINTER_STORAGE_KEY);
    } catch { /* ignore storage errors */ }
  }
  return next;
}

/**
 * Read the saved dedicated Member Sticker Printer (Brother QL / label printer)
 * completely separate from the 80mm receipt printer (`SYSTEM_PRINTER_STORAGE_KEY`).
 */
export function getSavedLabelPrinter() {
  if (typeof window === 'undefined' || !window.localStorage) return '';
  try {
    return String(window.localStorage.getItem(LABEL_PRINTER_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

/**
 * Persist the dedicated Member Sticker Printer (Brother QL / label printer) name.
 */
export function setSavedLabelPrinter(deviceName) {
  const next = typeof deviceName === 'string' ? deviceName.trim().slice(0, 200) : '';
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      if (next) window.localStorage.setItem(LABEL_PRINTER_STORAGE_KEY, next);
      else window.localStorage.removeItem(LABEL_PRINTER_STORAGE_KEY);
    } catch { /* ignore storage errors */ }
  }
  broadcastPrinterSync('printer');
  notifySettingsListeners();
  return next;
}

/**
 * Read / persist the saved Brother QL-820NWB LAN IP address for zero-driver
 * native ESC i TCP 9100 raster sticker printing & IPP 62mm roll-width checks.
 */
export function getSavedBrotherQlHost() {
  if (typeof window === 'undefined' || !window.localStorage) return '';
  try {
    return String(window.localStorage.getItem(BROTHER_QL_LAN_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setSavedBrotherQlHost(host) {
  const next = typeof host === 'string' ? host.trim().slice(0, 120) : '';
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      if (next) window.localStorage.setItem(BROTHER_QL_LAN_STORAGE_KEY, next);
      else window.localStorage.removeItem(BROTHER_QL_LAN_STORAGE_KEY);
    } catch { /* ignore storage errors */ }
  }
  broadcastPrinterSync('printer');
  notifySettingsListeners();
  return next;
}

/**
 * Query Brother QL loaded media / roll width status via Club Commander Desktop
 * RFC 8010 IPP probe (`/brother-roll-status?host=<RFC1918_IPv4>`) so staff are
 * warned immediately if a non-62mm tape roll is installed.
 */
export async function checkBrotherQlRollStatus(options = {}) {
  if (!getDesktopLanBridge()) {
    await probeLocalPrintBridge();
  }
  const bridge = getDesktopLanBridge();
  if (!bridge || typeof bridge.getBrotherRollStatus !== 'function') {
    return { ok: false, supported: false, mediaWidthMm: null, is62mm: null, warning: '' };
  }
  const host = typeof options === 'string'
    ? options.trim()
    : String(options?.host || getSavedBrotherQlHost() || '').trim();
  if (!host) {
    return { ok: false, supported: true, mediaWidthMm: null, is62mm: null, warning: '', error: 'Enter Brother QL IP To Check Roll Width.' };
  }
  try {
    const res = await bridge.getBrotherRollStatus(host);
    if (!res || res.ok === false) {
      return { ok: false, supported: true, mediaWidthMm: null, is62mm: null, warning: res?.warning || '', error: res?.error || '' };
    }
    const rawWidth = res.loadedWidthMm ?? res.mediaWidthMm;
    const widthMm = Number.isFinite(Number(rawWidth)) ? Number(rawWidth) : null;
    const is62mm = typeof res.is62mm === 'boolean' ? res.is62mm : (widthMm !== null ? Math.abs(widthMm - 62) <= 2 : null);
    const warning = res.warning || (is62mm === false ? `Wrong Label Roll Detected (${widthMm}mm Loaded — Load 62mm DK-2205 Continuous Tape)` : '');
    return {
      ok: true,
      supported: true,
      host: res.host || host,
      printerModel: res.printerModel || '',
      mediaReady: Array.isArray(res.mediaReady) ? res.mediaReady : (res.mediaReady ? [res.mediaReady] : []),
      mediaWidthMm: widthMm,
      loadedWidthMm: widthMm,
      isContinuousRoll: typeof res.isContinuousRoll === 'boolean' ? res.isContinuousRoll : null,
      is62mm,
      warning,
    };
  } catch (err) {
    return { ok: false, supported: true, mediaWidthMm: null, is62mm: null, warning: '', error: err?.message || 'Roll Status Check Failed.' };
  }
}

/**
 * Send a zero-driver native Brother QL ESC i raster sticker directly over LAN
 * TCP 9100 via Club Commander Desktop (`/print-brother-ql`).
 */
export async function printBrotherQlViaDesktop(payload = {}) {
  if (!getDesktopLanBridge()) {
    await probeLocalPrintBridge();
  }
  const bridge = getDesktopLanBridge();
  if (!bridge || typeof bridge.printBrotherQl !== 'function') {
    return { printed: false, fallback: true };
  }
  try {
    const res = await bridge.printBrotherQl(payload);
    if (res?.ok && res?.printed) {
      return {
        printed: true,
        fallback: false,
        method: 'brother-ql-raster',
        host: res.host || payload.host || '',
        bytesWritten: res.bytesWritten || 0,
      };
    }
    return { printed: false, fallback: true, error: res?.error };
  } catch (err) {
    return { printed: false, fallback: true, error: err?.message || 'Brother QL Direct Print Failed.' };
  }
}

/**
 * List OS/CUPS/Windows system printers inside Club Commander Desktop (v1.1.4+).
 */
export async function listDesktopSystemPrinters() {
  if (!getDesktopLanBridge()) {
    await probeLocalPrintBridge();
  }
  const bridge = getDesktopLanBridge();
  if (!bridge || typeof bridge.listSystemPrinters !== 'function') {
    return { ok: false, printers: [] };
  }
  try {
    const res = await bridge.listSystemPrinters();
    return {
      ok: res?.ok !== false,
      printers: Array.isArray(res?.printers) ? res.printers : [],
      error: res?.error,
    };
  } catch (err) {
    return { ok: false, printers: [], error: err?.message || 'Could Not List System Printers.' };
  }
}

const LABEL_STICKER_PRINTER_RE = /\b(brother(?:\s*ql)?|ql-?(?:820|810|800|700)[a-z0-9-]*|dymo|rollo|zebra|niimbot|label)\b/i;
const THERMAL_RECEIPT_PRINTER_RE = /\b(star\s*tsp|tsp\s*100|tsp\s*143|epson\s*tm|tm-?t88|bixolon|munbyn|thermal\s*receipt|pos-?80|rp-?80)\b/i;

/**
 * Print an HTML receipt document silently via Club Commander Desktop (v1.1.4+)
 * with zero OS print dialogs and zero clicks. Auto-selects a saved OS printer
 * or any installed Star TSP100III OS printer if none was explicitly chosen.
 * When `options.preferLabelPrinter === true` (member card stickers), strictly
 * selects an installed Brother QL / label sticker printer and refuses to fall
 * back to a Star TSP100III receipt printer when none is installed.
 * When `options.requireLabelPrinter === true`, prints ONLY if a label sticker
 * printer is installed (otherwise returns `{ printed: false, fallback: true, noLabelPrinter: true, reason: 'no_label_printer' }`).
 * When `options.avoidThermalReceipt === true` (CR80 plastic cards), skips
 * Star/thermal receipt and label printers so 86x54mm CR80 cards never hijack
 * 62mm tape or 80mm receipt paper.
 */
export async function printHtmlSilentlyViaDesktop(html, options = {}) {
  const bridge = getDesktopLanBridge();
  if (!bridge || typeof bridge.printSilent !== 'function' || typeof html !== 'string' || !html.trim()) {
    return { printed: false, fallback: true };
  }
  try {
    let deviceName = typeof options?.deviceName === 'string' ? options.deviceName.trim() : '';
    const preferLabelPrinter = options?.preferLabelPrinter === true;
    const requireLabelPrinter = options?.requireLabelPrinter === true;
    const avoidThermalReceipt = options?.avoidThermalReceipt === true;

    if (requireLabelPrinter) {
      if (!deviceName) {
        deviceName = getSavedLabelPrinter();
      }
      if (!deviceName) {
        if (typeof bridge.listSystemPrinters !== 'function') {
          return { printed: false, fallback: true, noLabelPrinter: true, reason: 'no_label_printer' };
        }
        const listed = await listDesktopSystemPrinters();
        if (!listed.ok) {
          return { printed: false, fallback: true, noLabelPrinter: true, reason: 'no_label_printer' };
        }
        const labelOs = listed.printers.find((p) => {
          const label = `${p?.name || ''} ${p?.displayName || ''}`;
          return LABEL_STICKER_PRINTER_RE.test(label);
        });
        if (!labelOs?.name) {
          return { printed: false, fallback: true, noLabelPrinter: true, reason: 'no_label_printer' };
        }
        deviceName = labelOs.name;
      }
      const hasRichLabelOpts = Boolean(options?.pageSizeMicrons || (Number(options?.copies) > 1));
      const res = hasRichLabelOpts
        ? await bridge.printSilent(html, deviceName, {
            ...(options?.pageSizeMicrons ? { pageSizeMicrons: options.pageSizeMicrons } : {}),
            ...(Number(options?.copies) > 1 ? { copies: Math.min(5, Math.round(Number(options.copies))) } : {}),
          })
        : await bridge.printSilent(html, deviceName);
      if (res?.ok && res?.printed) {
        return { printed: true, fallback: false, deviceName: res.deviceName || deviceName };
      }
      return { printed: false, fallback: true, error: res?.error };
    }

    if (!deviceName && preferLabelPrinter) {
      deviceName = getSavedLabelPrinter();
    }
    const explicitDeviceName = Boolean(deviceName);
    let savedOsCandidate = '';
    if (!deviceName && !preferLabelPrinter) {
      const savedOs = getSavedSystemPrinter();
      const savedIsThermalOrLabel = Boolean(
        savedOs && (LABEL_STICKER_PRINTER_RE.test(savedOs) || THERMAL_RECEIPT_PRINTER_RE.test(savedOs))
      );
      if (savedOs && !(avoidThermalReceipt && savedIsThermalOrLabel)) {
        savedOsCandidate = savedOs;
        if (typeof bridge.listSystemPrinters !== 'function') {
          deviceName = savedOs;
        }
      }
    }
    if (!deviceName && typeof bridge.listSystemPrinters === 'function') {
      const listed = await listDesktopSystemPrinters();
      if (listed.ok) {
        if (preferLabelPrinter) {
          const labelOs = listed.printers.find((p) => {
            const label = `${p?.name || ''} ${p?.displayName || ''}`;
            return LABEL_STICKER_PRINTER_RE.test(label);
          });
          if (labelOs?.name) {
            deviceName = labelOs.name;
          } else {
            return {
              printed: false,
              fallback: true,
              reason: 'no_label_printer',
              error: 'No Label Printer Found In OS Printers.',
            };
          }
        }
        if (!deviceName) {
          const savedOs = savedOsCandidate || getSavedSystemPrinter();
          if (savedOs) {
            const savedMeta = listed.printers.find((p) => p?.name === savedOs);
            if (!savedMeta && listed.printers.length > 0 && !explicitDeviceName) {
              // Stale saved OS printer (e.g., replaced Wi-Fi Star_TSP100IIIW) is no longer installed:
              // clear it so auto-selection routes to the active installed Star TSP100III queue.
              setSavedSystemPrinter('');
            } else {
              const isSavedThermalOrLabel =
                LABEL_STICKER_PRINTER_RE.test(savedOs) ||
                THERMAL_RECEIPT_PRINTER_RE.test(savedOs) ||
                Boolean(savedMeta?.isStarTsp100 || savedMeta?.isThermalReceiptPrinter);
              if (!avoidThermalReceipt || !isSavedThermalOrLabel) {
                deviceName = savedOs;
              }
            }
          }
        }
        if (!deviceName) {
          if (avoidThermalReceipt) {
            return {
              printed: false,
              fallback: true,
              skippedThermalReceipt: true,
              error: 'Skipped Thermal Receipt Printer For CR80 Card.',
            };
          }
          const thermalOs =
            listed.printers.find((p) => p?.isStarTsp100) ||
            listed.printers.find((p) => p?.isThermalReceiptPrinter === true);
          if (thermalOs?.name) {
            deviceName = thermalOs.name;
          } else {
            // Never silently dump receipts onto a Brother label printer or office
            // inkjet just because it happens to be the OS default printer.
            return {
              printed: false,
              fallback: true,
              skippedNonThermalDefault: true,
              error: 'No Star TSP100III Or Thermal Receipt Printer Found In OS Printers.',
            };
          }
        }
      } else if (preferLabelPrinter) {
        return {
          printed: false,
          fallback: true,
          reason: 'no_label_printer',
          error: 'Could Not Verify Installed Label Printers.',
        };
      }
    } else if (preferLabelPrinter && !deviceName) {
      return {
        printed: false,
        fallback: true,
        reason: 'no_label_printer',
        error: 'No Label Printer Found In OS Printers.',
      };
    }
    const hasRichOpts = Boolean(options?.pageSizeMicrons || (Number(options?.copies) > 1));
    const res = hasRichOpts
      ? await bridge.printSilent(html, deviceName || undefined, {
          ...(options?.pageSizeMicrons ? { pageSizeMicrons: options.pageSizeMicrons } : {}),
          ...(Number(options?.copies) > 1 ? { copies: Math.min(5, Math.round(Number(options.copies))) } : {}),
        })
      : await bridge.printSilent(html, deviceName || undefined);
    if (res?.ok && res?.printed) {
      return { printed: true, fallback: false, deviceName: res.deviceName || deviceName || '' };
    }
    return { printed: false, fallback: true, error: res?.error };
  } catch (err) {
    return { printed: false, fallback: true, error: err?.message || 'Desktop Silent Print Failed.' };
  }
}

/**
 * Read the saved router/LAN thermal printer configuration from localStorage.
 */
export function getSavedLanPrinter() {
  const ls = getSafeLocalStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem(LAN_PRINTER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.host !== 'string' || !parsed.host.trim()) return null;
    const port = Number(parsed.port) || 9100;
    return {
      host: parsed.host.trim(),
      port: Number.isInteger(port) && port >= 9100 && port <= 9109 ? port : 9100,
      name: typeof parsed.name === 'string' ? parsed.name : `LAN Thermal Printer (${parsed.host.trim()})`,
      manufacturer: typeof parsed.manufacturer === 'string' ? parsed.manufacturer : 'LAN',
      model: typeof parsed.model === 'string' ? parsed.model : 'TCP 9100',
      protocol: parsed.protocol === 'star-graphic' ? 'star-graphic' : 'escpos',
      isStarTsp100: Boolean(parsed.isStarTsp100),
    };
  } catch {
    return null;
  }
}

function saveLanPrinterConfig(info) {
  const ls = getSafeLocalStorage();
  if (!ls) return;
  try {
    if (info && info.host) {
      ls.setItem(LAN_PRINTER_STORAGE_KEY, JSON.stringify({
        host: info.host,
        port: info.port || 9100,
        name: info.name,
        manufacturer: info.manufacturer,
        model: info.model || info.productName || '',
        protocol: info.protocol,
        isStarTsp100: Boolean(info.isStarTsp100),
      }));
    } else {
      ls.removeItem(LAN_PRINTER_STORAGE_KEY);
    }
  } catch { /* ignore storage errors */ }
}

/**
 * Remove any saved router/LAN printer IP from localStorage.
 */
export function clearSavedLanPrinter() {
  saveLanPrinterConfig(null);
}

/**
 * Read the saved Bluetooth Star TSP100III printer configuration from localStorage.
 */
export function getSavedBluetoothPrinter() {
  const ls = getSafeLocalStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem(BLUETOOTH_PRINTER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.queueName !== 'string' || !parsed.queueName.trim()) return null;
    return {
      queueName: parsed.queueName.trim(),
      address: typeof parsed.address === 'string' ? parsed.address.trim() : '',
      name: typeof parsed.name === 'string' ? parsed.name : `Star TSP100III Bluetooth (${parsed.queueName.trim()})`,
      manufacturer: typeof parsed.manufacturer === 'string' ? parsed.manufacturer : 'Star Micronics',
      model: typeof parsed.model === 'string' ? parsed.model : 'TSP100IIIBI',
      protocol: parsed.protocol === 'escpos' ? 'escpos' : 'star-graphic',
      isStarTsp100: parsed.isStarTsp100 !== false,
    };
  } catch {
    return null;
  }
}

function saveBluetoothPrinterConfig(info) {
  const ls = getSafeLocalStorage();
  if (!ls) return;
  try {
    if (info && info.queueName) {
      ls.setItem(BLUETOOTH_PRINTER_STORAGE_KEY, JSON.stringify({
        queueName: info.queueName,
        address: info.address || '',
        name: info.name,
        manufacturer: info.manufacturer,
        model: info.model || 'TSP100IIIBI',
        protocol: info.protocol,
        isStarTsp100: Boolean(info.isStarTsp100),
      }));
    } else {
      ls.removeItem(BLUETOOTH_PRINTER_STORAGE_KEY);
    }
  } catch { /* ignore storage errors */ }
}

export function clearSavedBluetoothPrinter() {
  saveBluetoothPrinterConfig(null);
}

function normalizeBluetoothPrinterInfo(descriptor = {}, queueNameArg, explicitProtocol) {
  const queueName = String(queueNameArg || descriptor?.queueName || '').trim();
  const address = String(descriptor?.address || descriptor?.mac || '').trim();
  const rawName = String(descriptor?.name || '').trim();
  const rawModel = String(descriptor?.model || '').trim();
  const rawManufacturer = String(descriptor?.manufacturer || '').trim();
  const combined = `${queueName} ${rawName} ${rawModel} ${rawManufacturer}`;
  const isStarTsp100 = Boolean(
    descriptor?.isStarTsp100 ||
    /TSP\s*100|TSP\s*143|Star\s*TSP|Star_TSP|Star\s*Micronics|StarPRNT/i.test(combined)
  );
  const override = getPrinterProtocolOverride();
  let protocol = (isStarTsp100 || descriptor?.protocol === 'star-graphic') ? 'star-graphic' : 'escpos';
  if (explicitProtocol === 'star-graphic' || explicitProtocol === 'escpos') {
    protocol = explicitProtocol;
  }
  if (override === 'star-graphic' || override === 'escpos') {
    protocol = override;
  }
  return {
    name: rawName || (isStarTsp100 ? `Star TSP100III Bluetooth (${queueName})` : `Bluetooth Thermal Printer (${queueName})`),
    manufacturer: rawManufacturer || (isStarTsp100 ? 'Star Micronics' : 'Bluetooth'),
    productName: rawModel || rawName || 'TSP100IIIBI',
    model: rawModel || (isStarTsp100 ? 'TSP100IIIBI' : 'Bluetooth Thermal'),
    vendorId: null,
    productId: null,
    host: '',
    port: 0,
    queueName,
    address,
    mac: address,
    isStarTsp100,
    isThermalReceiptPrinter: descriptor?.isThermalReceiptPrinter !== false,
    online: descriptor?.online !== false,
    transport: 'bluetooth',
    protocol,
  };
}

function normalizeLanPrinterInfo(descriptor = {}, host, port = 9100, explicitProtocol) {
  const safeHost = String(host || descriptor?.host || '').trim();
  const numericPort = Number(port ?? descriptor?.port);
  const safePort = Number.isInteger(numericPort) && numericPort >= 9100 && numericPort <= 9109 ? numericPort : 9100;
  const rawName = String(descriptor?.name || descriptor?.productName || '').trim();
  const rawModel = String(descriptor?.model || '').trim();
  const rawManufacturer = String(descriptor?.manufacturer || '').trim();
  const combined = `${rawName} ${rawModel} ${rawManufacturer}`;
  const isStarTsp100 = Boolean(
    descriptor?.isStarTsp100 ||
    /TSP\s*100|TSP\s*143|Star\s*Micronics|StarPRNT/i.test(combined)
  );
  const override = getPrinterProtocolOverride();
  let protocol = (isStarTsp100 || descriptor?.protocol === 'star-graphic') ? 'star-graphic' : 'escpos';
  if (explicitProtocol === 'star-graphic' || explicitProtocol === 'escpos') {
    protocol = explicitProtocol;
  }
  if (override === 'star-graphic' || override === 'escpos') {
    protocol = override;
  }
  return {
    name: rawName || (isStarTsp100 ? 'Star TSP100III (LAN)' : `LAN Thermal Printer (${safeHost})`),
    manufacturer: rawManufacturer || (isStarTsp100 ? 'Star Micronics' : 'LAN'),
    productName: rawModel || rawName || `TCP ${safePort}`,
    model: rawModel || `TCP ${safePort}`,
    vendorId: null,
    productId: null,
    host: safeHost,
    port: safePort,
    isStarTsp100,
    isThermalReceiptPrinter: descriptor?.isThermalReceiptPrinter !== false,
    transport: 'lan',
    protocol,
  };
}

function notifyListeners() {
  const snapshot = getConnectedPrinterInfo();
  for (const fn of _listeners) {
    try { fn(snapshot); } catch { /* ignore subscriber errors */ }
  }
}

function savePrinterInfo(info) {
  const ls = getSafeLocalStorage();
  if (!ls) return;
  try {
    if (info) {
      ls.setItem(PRINTER_INFO_KEY, JSON.stringify({
        name: info.name,
        manufacturer: info.manufacturer,
        productName: info.productName,
        vendorId: info.vendorId ?? null,
        productId: info.productId ?? null,
        host: info.host ?? null,
        port: info.port ?? null,
        queueName: info.queueName ?? null,
        address: info.address ?? null,
        isStarTsp100: Boolean(info.isStarTsp100),
        transport: info.transport,
        protocol: info.protocol,
      }));
    } else {
      ls.removeItem(PRINTER_INFO_KEY);
    }
  } catch { /* ignore storage errors */ }
}

function loadSavedPrinterInfo() {
  const ls = getSafeLocalStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem(PRINTER_INFO_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (isExcludedNonPrinterUsbDevice(parsed)) {
      try { ls.removeItem(PRINTER_INFO_KEY); } catch { /* ignore */ }
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Returns true when a USB/Serial descriptor belongs to an ID scanner, barcode
 * reader, camera, or shipping-label device (such as the E-Seek M280 / M280v2
 * USB flatbed ID imager, VID 0x28A6) that must NEVER be claimed as a thermal
 * receipt printer.
 */
export function isExcludedNonPrinterUsbDevice(descriptor = {}) {
  if (!descriptor || typeof descriptor !== 'object') return false;
  const vendorId = Number(descriptor.vendorId ?? descriptor.usbVendorId);
  if (Number.isFinite(vendorId) && EXCLUDED_USB_VENDOR_IDS.includes(vendorId)) {
    return true;
  }
  const combined = `${descriptor.manufacturerName || descriptor.manufacturer || ''} ${descriptor.productName || descriptor.name || ''}`.trim();
  if (combined && NON_PRINTER_DEVICE_RE.test(combined)) {
    return true;
  }
  return false;
}

/**
 * Returns true when a paired WebUSB device is an actual thermal receipt printer
 * (known POS printer vendor ID, USB Printer Class 7 interface, or thermal printer
 * model name) and NOT an excluded scanner/camera/label device.
 */
export function isThermalPrinterUsbDevice(device) {
  if (!device || typeof device !== 'object') return false;
  if (isExcludedNonPrinterUsbDevice(device)) return false;
  const vendorId = Number(device.vendorId ?? device.usbVendorId);
  if (Number.isFinite(vendorId) && SUPPORTED_PRINTER_VENDOR_IDS.has(vendorId)) {
    return true;
  }
  const configs = Array.isArray(device.configurations) ? device.configurations : [];
  const activeConfig = device.configuration || configs[0] || null;
  const interfaces = Array.isArray(activeConfig?.interfaces) ? activeConfig.interfaces : [];
  for (const iface of interfaces) {
    const alts = Array.isArray(iface?.alternates) ? iface.alternates : [iface?.alternate].filter(Boolean);
    if (alts.some((alt) => alt?.interfaceClass === 7)) {
      return true;
    }
  }
  const combined = `${device.manufacturerName || ''} ${device.productName || ''}`.trim();
  return /\b(star|tsp\s*100|tsp\s*143|epson|bixolon|citizen|receipt|thermal|pos\s*printer)\b/i.test(combined);
}

/* ─── Printer Identification (Star TSP100III & POS Registry) ────────────── */

/**
 * Identify a USB or Serial printer from its descriptors and choose the native
 * wire protocol. Star TSP100 / TSP100III / TSP143III printers operate in native
 * Star Graphic Mode (576-dot raster) rather than ESC/POS text mode.
 *
 * @param {object} descriptor  WebUSB USBDevice or WebSerial port info
 * @param {'usb'|'serial'} [transport='usb']
 */
export function identifyThermalPrinter(descriptor = {}, transport = 'usb') {
  const vendorId = Number(descriptor?.vendorId ?? descriptor?.usbVendorId);
  const productId = Number(descriptor?.productId ?? descriptor?.usbProductId);
  const validVid = Number.isFinite(vendorId) && vendorId > 0 ? vendorId : null;
  const validPid = Number.isFinite(productId) && productId > 0 ? productId : null;
  const rawManufacturer = String(descriptor?.manufacturerName || '').trim();
  const rawProduct = String(descriptor?.productName || '').trim();
  const combined = `${rawManufacturer} ${rawProduct}`.toLowerCase();

  const isStarVendor = validVid === STAR_VENDOR_ID || /\bstar\b/.test(combined);
  const isTsp100Model =
    (validVid === STAR_VENDOR_ID && validPid === 0x0003) ||
    /tsp\s*100|tsp\s*143|futureprnt/i.test(combined);

  const isStarTsp100 = Boolean(isTsp100Model || (isStarVendor && STAR_TSP100III_PRODUCT_IDS.includes(validPid) && !/tsp\s*[6789]00|mc-?print|sp\s*700/i.test(combined)));

  let manufacturer = rawManufacturer || (validVid ? VENDOR_NAMES[validVid] : '') || 'Thermal Printer';
  let name = rawProduct || '';
  if (isStarTsp100) {
    manufacturer = 'Star Micronics';
    name = rawProduct && /tsp\s*100|tsp\s*143/i.test(rawProduct)
      ? rawProduct
      : 'Star TSP100III';
  } else if (isStarVendor) {
    manufacturer = 'Star Micronics';
    name = rawProduct || 'Star Micronics Printer';
  } else if (!name) {
    name = validVid && VENDOR_NAMES[validVid]
      ? `${VENDOR_NAMES[validVid]} Thermal Printer`
      : (transport === 'usb' ? 'USB Thermal Printer' : 'Serial Thermal Printer');
  }

  const override = getPrinterProtocolOverride();
  let protocol = isStarTsp100 ? 'star-graphic' : 'escpos';
  if (override === 'star-graphic' || override === 'escpos') {
    protocol = override;
  }

  return {
    name,
    manufacturer,
    productName: rawProduct || name,
    vendorId: validVid,
    productId: validPid,
    isStarTsp100,
    transport,
    protocol,
  };
}

/**
 * Get optional protocol override ('auto' | 'star-graphic' | 'escpos').
 */
export function getPrinterProtocolOverride() {
  const ls = getSafeLocalStorage();
  if (!ls) return 'auto';
  try {
    const v = ls.getItem(PRINTER_PROTOCOL_KEY);
    if (v === 'star-graphic' || v === 'escpos') return v;
    return 'auto';
  } catch {
    return 'auto';
  }
}

/**
 * Persist protocol override ('auto' | 'star-graphic' | 'escpos').
 */
export function setPrinterProtocolOverride(mode) {
  const next = mode === 'star-graphic' || mode === 'escpos' ? mode : 'auto';
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      ls.setItem(PRINTER_PROTOCOL_KEY, next);
    } catch { /* ignore */ }
  }
  if (_connectedInfo) {
    if (_connectedInfo.transport === 'bluetooth' && _connectedBluetooth) {
      const refreshedBt = normalizeBluetoothPrinterInfo(_connectedInfo, _connectedBluetooth.queueName);
      _connectedInfo = refreshedBt;
      _connectedBluetooth.info = refreshedBt;
      saveBluetoothPrinterConfig(refreshedBt);
    } else if (_connectedInfo.transport === 'lan' && _connectedLan) {
      const refreshedLan = normalizeLanPrinterInfo(_connectedInfo, _connectedLan.host, _connectedLan.port);
      _connectedInfo = refreshedLan;
      _connectedLan.info = refreshedLan;
      saveLanPrinterConfig(refreshedLan);
    } else {
      const refreshed = identifyThermalPrinter(_connectedInfo, _connectedInfo.transport);
      _connectedInfo = { ..._connectedInfo, protocol: refreshed.protocol };
      if (_connectedUsb) _connectedUsb.info = _connectedInfo;
    }
    savePrinterInfo(_connectedInfo);
    notifyListeners();
  }
  return next;
}

/* ─── Support & Preferences (Auto-Print Standard = ON) ──────────────────── */

/**
 * Returns true if the current environment supports direct thermal printing via
 * Club Commander Desktop router/LAN TCP 9100, WebUSB, or WebSerial.
 */
export function isDirectPrintSupported() {
  return Boolean(
    isDesktopLanPrintingAvailable() ||
    (typeof navigator !== 'undefined' && (navigator.usb || navigator.serial))
  );
}

/**
 * Returns true when Auto-Print is enabled.
 * Standard policy: Auto-Print is ON by default unless explicitly turned off.
 */
export function isSilentAutoPrintEnabled() {
  const ls = getSafeLocalStorage();
  if (!ls) return true;
  try {
    const val = ls.getItem(SILENT_AUTOPRINT_KEY);
    if (val === null || val === undefined || val === '') return true;
    if (val === '0' || val === 'false' || val === 'off') return false;
    return val === '1' || val === 'true' || val === 'on';
  } catch {
    return true;
  }
}

/**
 * Persists the Silent Auto-Print preference in localStorage.
 * @param {boolean} enabled
 * @returns {boolean}
 */
export function setSilentAutoPrintEnabled(enabled) {
  const next = Boolean(enabled);
  const ls = getSafeLocalStorage();
  if (ls) {
    try {
      ls.setItem(SILENT_AUTOPRINT_KEY, next ? 'true' : 'false');
    } catch {
      /* ignore storage quota/privacy errors */
    }
  }
  return next;
}

/**
 * Returns true when a Router/LAN, WebUSB, or WebSerial thermal printer is connected.
 */
export function isThermalPrinterConnected() {
  if (_connectedBluetooth && _connectedBluetooth.queueName && isDesktopBluetoothPrintingAvailable()) {
    return true;
  }
  if (_connectedLan && _connectedLan.host && isDesktopLanPrintingAvailable()) {
    return true;
  }
  if (_connectedUsb && _connectedUsb.device && _connectedUsb.device.opened) {
    return true;
  }
  return Boolean(_connectedPort && _connectedPort.writable);
}

/**
 * Return metadata about the connected (or last remembered) thermal printer.
 */
export function getConnectedPrinterInfo() {
  if (isThermalPrinterConnected() && _connectedInfo) {
    return { ..._connectedInfo, connected: true };
  }
  const saved = loadSavedPrinterInfo();
  return saved ? { ...saved, connected: false } : { connected: false, name: null, transport: null, protocol: null };
}

/**
 * Subscribe to thermal printer connection state changes.
 * Returns an unsubscribe function.
 */
export function subscribeThermalPrinter(listener) {
  if (typeof listener !== 'function') return () => {};
  bindCrossTabSyncListeners();
  _listeners.add(listener);
  return () => { _listeners.delete(listener); };
}

/* ─── WebUSB Interface / Endpoint Setup ─────────────────────────────────── */

function bindUsbHotplugListeners() {
  if (_usbListenersBound) return;
  if (typeof navigator === 'undefined' || !navigator.usb || typeof navigator.usb.addEventListener !== 'function') return;
  _usbListenersBound = true;

  navigator.usb.addEventListener('disconnect', (event) => {
    if (_connectedUsb && event?.device === _connectedUsb.device) {
      _connectedUsb = null;
      _connectedInfo = null;
      notifyListeners();
    }
  });

  navigator.usb.addEventListener('connect', (event) => {
    if (!isThermalPrinterConnected() && event?.device && isThermalPrinterUsbDevice(event.device)) {
      openUsbDevice(event.device).catch(() => {});
    }
  });
}

function findUsbPrinterInterface(device) {
  const configs = Array.isArray(device?.configurations) ? device.configurations : [];
  const activeConfig = device?.configuration || configs[0] || null;
  const interfaces = Array.isArray(activeConfig?.interfaces) ? activeConfig.interfaces : [];

  // Pass 1: Prefer USB Printer Class (classCode 7) with an OUT endpoint
  for (const iface of interfaces) {
    const alternates = Array.isArray(iface?.alternates) ? iface.alternates : [iface?.alternate].filter(Boolean);
    for (const alt of alternates) {
      if (alt?.interfaceClass === 7) {
        const endpoints = Array.isArray(alt.endpoints) ? alt.endpoints : [];
        const bulkOut = endpoints.find((ep) => ep.direction === 'out' && ep.type === 'bulk')
          || endpoints.find((ep) => ep.direction === 'out');
        if (bulkOut) {
          return {
            interfaceNumber: iface.interfaceNumber,
            alternateSetting: alt.alternateSetting ?? 0,
            endpointNumber: bulkOut.endpointNumber,
          };
        }
      }
    }
  }

  // Pass 2: Any interface exposing a bulk-OUT (or any OUT) endpoint
  for (const iface of interfaces) {
    const alternates = Array.isArray(iface?.alternates) ? iface.alternates : [iface?.alternate].filter(Boolean);
    for (const alt of alternates) {
      const endpoints = Array.isArray(alt?.endpoints) ? alt.endpoints : [];
      const bulkOut = endpoints.find((ep) => ep.direction === 'out' && ep.type === 'bulk')
        || endpoints.find((ep) => ep.direction === 'out');
      if (bulkOut) {
        return {
          interfaceNumber: iface.interfaceNumber,
          alternateSetting: alt.alternateSetting ?? 0,
          endpointNumber: bulkOut.endpointNumber,
        };
      }
    }
  }

  return { interfaceNumber: 0, alternateSetting: 0, endpointNumber: 2 };
}

async function openUsbDevice(device) {
  if (!device) return { connected: false, error: 'No USB Printer Selected.' };
  if (isExcludedNonPrinterUsbDevice(device)) {
    return {
      connected: false,
      error: 'Selected USB Device Is An ID Scanner Or Non-Receipt Device, Not A Thermal Receipt Printer.',
    };
  }
  bindUsbHotplugListeners();

  if (!device.opened) {
    await device.open();
  }
  if (!device.configuration && typeof device.selectConfiguration === 'function') {
    const configVal = device.configurations?.[0]?.configurationValue ?? 1;
    await device.selectConfiguration(configVal);
  }

  const target = findUsbPrinterInterface(device);
  if (typeof device.claimInterface === 'function') {
    await device.claimInterface(target.interfaceNumber);
  }
  if (target.alternateSetting && typeof device.selectAlternateInterface === 'function') {
    try {
      await device.selectAlternateInterface(target.interfaceNumber, target.alternateSetting);
    } catch { /* default alternate already active */ }
  }

  const info = identifyThermalPrinter(device, 'usb');
  _connectedUsb = {
    device,
    interfaceNumber: target.interfaceNumber,
    endpointNumber: target.endpointNumber,
    info,
  };
  _connectedPort = null;
  _connectedLan = null;
  _connectedInfo = info;
  savePrinterInfo(info);
  notifyListeners();

  return {
    connected: true,
    device,
    transport: 'usb',
    protocol: info.protocol,
    printer: info,
  };
}

/* ─── Connect / Auto-Reconnect / Disconnect ─────────────────────────────── */

function activateLanPrinter(info) {
  _connectedLan = { host: info.host, port: info.port, info };
  _connectedBluetooth = null;
  _connectedUsb = null;
  _connectedPort = null;
  _connectedInfo = info;
  saveLanPrinterConfig(info);
  savePrinterInfo(info);
  broadcastPrinterSync('lan-printer');
  notifyListeners();
  notifySettingsListeners();
  return {
    connected: true,
    transport: 'lan',
    protocol: info.protocol,
    host: info.host,
    port: info.port,
    printer: info,
  };
}

function activateBluetoothPrinter(info) {
  _connectedBluetooth = { queueName: info.queueName, address: info.address || '', info };
  _connectedLan = null;
  _connectedUsb = null;
  _connectedPort = null;
  _connectedInfo = info;
  saveBluetoothPrinterConfig(info);
  savePrinterInfo(info);
  broadcastPrinterSync('bluetooth-printer');
  notifyListeners();
  notifySettingsListeners();
  return {
    connected: true,
    transport: 'bluetooth',
    protocol: info.protocol,
    queueName: info.queueName,
    address: info.address || '',
    printer: info,
  };
}

/**
 * Discover paired & configured Star TSP100III Bluetooth printers via
 * Club Commander Desktop v1.1.9+.
 */
export async function discoverBluetoothPrinters() {
  if (!isDesktopLanPrintingAvailable()) {
    await probeLocalPrintBridge();
  }
  const bridge = getDesktopLanBridge();
  if (!bridge || !isDesktopBluetoothPrintingAvailable()) {
    return {
      ok: false,
      printers: [],
      pairedUnconfigured: [],
      error: 'Bluetooth Star Printer Discovery Requires Club Commander Desktop v1.1.9+.',
    };
  }
  try {
    const res = await bridge.discoverBluetooth();
    const rawList = Array.isArray(res?.printers) ? res.printers : [];
    const printers = rawList
      .filter((p) => p && typeof p.queueName === 'string' && p.queueName.trim())
      .map((p) => normalizeBluetoothPrinterInfo(p, p.queueName));
    return {
      ok: res?.ok !== false,
      printers,
      pairedUnconfigured: Array.isArray(res?.pairedUnconfigured) ? res.pairedUnconfigured : [],
      durationMs: Number(res?.durationMs) || 0,
      error: res?.error,
    };
  } catch (err) {
    return {
      ok: false,
      printers: [],
      pairedUnconfigured: [],
      error: err?.message || 'Could Not Discover Bluetooth Thermal Printers.',
    };
  }
}

/**
 * Connect to a paired & configured Star TSP100III Bluetooth printer via
 * Club Commander Desktop v1.1.9+.
 */
export async function connectBluetoothPrinter(params = {}) {
  if (!isDesktopLanPrintingAvailable()) {
    await probeLocalPrintBridge();
  }
  const bridge = getDesktopLanBridge();
  if (!bridge || !isDesktopBluetoothPrintingAvailable()) {
    return {
      connected: false,
      error: 'Bluetooth Star Printer Direct Printing Requires Club Commander Desktop v1.1.9+.',
    };
  }
  const queueName = String(params?.queueName || '').trim();
  try {
    const probe = await bridge.probeBluetooth(queueName || undefined);
    if (!probe?.ok || !probe?.reachable || !probe?.printer?.queueName) {
      return {
        connected: false,
        error: probe?.error || 'Could Not Reach Bluetooth Star TSP100III Printer.',
      };
    }
    const info = normalizeBluetoothPrinterInfo(
      {
        ...probe.printer,
        name: probe.printer.name || params?.name,
      },
      probe.printer.queueName,
      params?.protocol
    );
    return activateBluetoothPrinter(info);
  } catch (err) {
    return {
      connected: false,
      error: err?.message || 'Could Not Connect To Bluetooth Star TSP100III Printer.',
    };
  }
}

/**
 * Scan the local router / LAN subnets on TCP port 9100 (and Star UDP 22222)
 * via Club Commander Desktop to discover Star TSP100III (TSP143IIILAN /
 * TSP143IIIW) and ESC/POS LAN printers.
 *
 * @param {{ extraSubnets?: string[] }} [options]
 */
export async function discoverLanPrinters(options = {}) {
  const bridge = getDesktopLanBridge();
  if (!bridge) {
    return {
      ok: false,
      printers: [],
      scannedSubnets: [],
      error: 'Router Printer Discovery Requires Club Commander Desktop.',
    };
  }
  try {
    const extraSubnets = Array.isArray(options?.extraSubnets)
      ? options.extraSubnets.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 4)
      : [];
    const savedHosts = Array.isArray(options?.savedHosts)
      ? sanitizeSavedVlanPrinters(options.savedHosts)
      : sanitizeSavedVlanPrinters(getPosPrintSettings().savedVlanPrinters);
    const payload = {
      ...(extraSubnets.length > 0 ? { extraSubnets } : {}),
      ...(savedHosts.length > 0 ? { savedHosts } : {}),
      ...(options?.fastStarOnly ? { fastStarOnly: true } : {}),
    };
    const res = Object.keys(payload).length > 0
      ? await bridge.discover(payload)
      : await bridge.discover();
    const rawList = Array.isArray(res?.printers) ? res.printers : [];
    const printers = rawList
      .filter((p) => p && typeof p.host === 'string' && p.host.trim())
      .map((p) => normalizeLanPrinterInfo(p, p.host, p.port));
    return {
      ok: res?.ok !== false,
      printers,
      scannedSubnets: Array.isArray(res?.scannedSubnets) ? res.scannedSubnets : [],
      durationMs: Number(res?.durationMs) || 0,
      error: res?.error,
    };
  } catch (err) {
    return {
      ok: false,
      printers: [],
      scannedSubnets: [],
      error: err?.message || 'Could Not Scan Router For LAN Printers.',
    };
  }
}

/**
 * Connect to a router / LAN thermal receipt printer by private IPv4 address and
 * TCP port (9100-9109, default 9100) via Club Commander Desktop.
 *
 * @param {{ host: string, port?: number, protocol?: 'star-graphic'|'escpos', name?: string }} params
 */
export async function connectLanPrinter(params = {}) {
  const bridge = getDesktopLanBridge();
  if (!bridge) {
    return {
      connected: false,
      error: 'Router / LAN Direct Printing Requires Club Commander Desktop.',
    };
  }
  const host = String(params?.host || '').trim();
  if (!host) {
    return {
      connected: false,
      error: 'Enter The Printer IP Address On Your Router (Example: 192.168.1.50).',
    };
  }
  const numericPort = params?.port === undefined || params?.port === null || params?.port === ''
    ? 9100
    : Number(params.port);
  if (!Number.isInteger(numericPort) || numericPort < 9100 || numericPort > 9109) {
    return {
      connected: false,
      error: 'Printer Port Must Be Between 9100 And 9109.',
    };
  }

  try {
    const probe = await bridge.probe(host, numericPort);
    if (!probe?.ok || !probe?.reachable) {
      return {
        connected: false,
        error: probe?.error || `Could Not Reach Printer At ${host}:${numericPort}.`,
      };
    }
    const baseDescriptor = probe.printer && typeof probe.printer === 'object'
      ? probe.printer
      : { name: params?.name, protocol: params?.protocol };
    const info = normalizeLanPrinterInfo(
      {
        ...baseDescriptor,
        name: baseDescriptor.name || params?.name,
      },
      host,
      numericPort,
      params?.protocol
    );
    return activateLanPrinter(info);
  } catch (err) {
    return {
      connected: false,
      error: err?.message || `Could Not Connect To LAN Printer At ${host}:${numericPort}.`,
    };
  }
}

/**
 * Disconnect and release any active Router/LAN, WebUSB, or WebSerial printer handle.
 * Pass `{ forgetLan: true }` to clear the saved LAN printer IP so silent auto-reconnect
 * does not immediately re-attach it.
 */
export async function disconnectThermalPrinter(options = {}) {
  const usb = _connectedUsb;
  const port = _connectedPort;
  _connectedLan = null;
  _connectedBluetooth = null;
  _connectedUsb = null;
  _connectedPort = null;
  _connectedInfo = null;
  _reconnectPromise = null;
  if (options && options.forgetLan) {
    clearSavedLanPrinter();
    _lanAutoDiscoveryTried = true;
  } else {
    _lanAutoDiscoveryTried = false;
  }
  if (options && (options.forgetBluetooth || options.forgetLan)) {
    clearSavedBluetoothPrinter();
    _bluetoothAutoDiscoveryTried = true;
  } else {
    _bluetoothAutoDiscoveryTried = false;
  }

  if (usb?.device) {
    try {
      if (typeof usb.device.releaseInterface === 'function') {
        await usb.device.releaseInterface(usb.interfaceNumber);
      }
    } catch { /* ignore */ }
    try {
      if (typeof usb.device.close === 'function') {
        await usb.device.close();
      }
    } catch { /* ignore */ }
  }

  if (port && typeof port.close === 'function') {
    try {
      await port.close();
    } catch { /* ignore */ }
  }

  broadcastPrinterSync('disconnect');
  notifyListeners();
  notifySettingsListeners();
}

/**
 * Silently reconnect a previously authorized Star TSP100III / USB / Serial printer
 * without prompting the user. Safe to call on page mount and before every print.
 *
 * @returns {Promise<{ connected: boolean, printer?: object, transport?: string, protocol?: string }>}
 */
export async function tryReconnectThermalPrinter() {
  if (practiceOn() || demoSandboxOn()) return { connected: false };
  if (isThermalPrinterConnected()) {
    return {
      connected: true,
      printer: _connectedInfo,
      transport: _connectedInfo?.transport,
      protocol: _connectedInfo?.protocol,
    };
  }
  if (_reconnectPromise) return _reconnectPromise;

  const run = (async () => {
    try {
      // 0. Check Electron Desktop preload or Localhost Companion Print Bridge (127.0.0.1:18100)
      if (!isDesktopLanPrintingAvailable()) {
        await probeLocalPrintBridge();
      }
      if (isDesktopLanPrintingAvailable()) {
        // Prefer an already-saved Bluetooth Star TSP100III first (instant local probe)
        if (isDesktopBluetoothPrintingAvailable()) {
          const savedBt = getSavedBluetoothPrinter();
          if (savedBt?.queueName) {
            const btRes = await connectBluetoothPrinter({
              queueName: savedBt.queueName,
              protocol: savedBt.protocol,
              name: savedBt.name,
            });
            if (btRes.connected) return btRes;
          }
        }

        const savedLan = getSavedLanPrinter();
        if (savedLan?.host) {
          const lanRes = await connectLanPrinter({
            host: savedLan.host,
            port: savedLan.port,
            protocol: savedLan.protocol,
            name: savedLan.name,
          });
          if (lanRes.connected) return lanRes;
        }

        // Auto-discover online Bluetooth Star TSP100III before slow LAN subnet sweep.
        // If an old LAN IP was saved and is now unreachable (e.g. Wi-Fi printer replaced
        // by a Bluetooth TSP100III), seamlessly switch to Bluetooth and clear the stale IP.
        if (isDesktopBluetoothPrintingAvailable() && !_bluetoothAutoDiscoveryTried) {
          _bluetoothAutoDiscoveryTried = true;
          const btScan = await discoverBluetoothPrinters();
          const starBt = Array.isArray(btScan?.printers)
            ? (btScan.printers.find((p) => p.online && p.isStarTsp100 && p.isThermalReceiptPrinter !== false)
              || btScan.printers.find((p) => p.online && p.isThermalReceiptPrinter !== false))
            : null;
          if (starBt) {
            if (savedLan?.host) clearSavedLanPrinter();
            return activateBluetoothPrinter(starBt);
          }
        }

        if (!_lanAutoDiscoveryTried) {
          _lanAutoDiscoveryTried = true;
          const scan = await discoverLanPrinters();
          const starLan = Array.isArray(scan?.printers)
            ? scan.printers.find((p) => p.isStarTsp100 && p.isThermalReceiptPrinter !== false)
            : null;
          if (starLan) {
            return activateLanPrinter(starLan);
          }
        }
      }

      // 1. Check previously authorized WebUSB thermal printers (excluding ID scanners like E-Seek M280v2)
      if (typeof navigator !== 'undefined' && navigator.usb && typeof navigator.usb.getDevices === 'function') {
        const rawDevices = await navigator.usb.getDevices();
        const devices = Array.isArray(rawDevices)
          ? rawDevices.filter((dev) => isThermalPrinterUsbDevice(dev))
          : [];
        if (devices.length > 0) {
          const saved = loadSavedPrinterInfo();
          const sorted = [...devices].sort((a, b) => {
            const score = (d) => {
              if (saved?.vendorId && d.vendorId === saved.vendorId && (!saved.productId || d.productId === saved.productId)) return 0;
              if (d.vendorId === STAR_VENDOR_ID && d.productId === 0x0003) return 1;
              if (d.vendorId === STAR_VENDOR_ID) return 2;
              return 3;
            };
            return score(a) - score(b);
          });
          for (const dev of sorted) {
            try {
              const res = await openUsbDevice(dev);
              if (res.connected) return res;
            } catch { /* try next authorized USB device */ }
          }
        }
      }

      // 2. Check previously authorized WebSerial thermal printers (excluding ID scanners)
      if (typeof navigator !== 'undefined' && navigator.serial && typeof navigator.serial.getPorts === 'function') {
        const rawPorts = await navigator.serial.getPorts();
        const ports = Array.isArray(rawPorts)
          ? rawPorts.filter((p) => !isExcludedNonPrinterUsbDevice(typeof p?.getInfo === 'function' ? p.getInfo() : {}))
          : [];
        if (ports.length > 0) {
          const saved = loadSavedPrinterInfo();
          const port = ports.find((p) => {
            const info = typeof p.getInfo === 'function' ? p.getInfo() : {};
            return saved?.vendorId && info.usbVendorId === saved.vendorId;
          }) || ports[0];

          if (port) {
            if (!port.writable) {
              try {
                await port.open({ baudRate: 9600 });
              } catch (openErr) {
                if (openErr?.name !== 'InvalidStateError') {
                  await port.open({ baudRate: 115200 });
                }
              }
            }
            const rawInfo = typeof port.getInfo === 'function' ? port.getInfo() : {};
            const info = identifyThermalPrinter(rawInfo, 'serial');
            _connectedPort = port;
            _connectedUsb = null;
            _connectedLan = null;
            _connectedInfo = info;
            savePrinterInfo(info);
            notifyListeners();
            return { connected: true, port, transport: 'serial', protocol: info.protocol, printer: info };
          }
        }
      }
      return { connected: false };
    } catch {
      return { connected: false };
    }
  })();

  _reconnectPromise = run;
  run.finally(() => {
    if (_reconnectPromise === run) _reconnectPromise = null;
  });

  return run;
}

/**
 * Request and open a thermal receipt printer.
 * Uses WebUSB first (recognizing Star Micronics TSP100III VID 0x0519 and all
 * USB Printer Class 7 thermal printers), with WebSerial support as well.
 *
 * @param {{ transport?: 'auto'|'usb'|'serial', baudRate?: number }} [options]
 * @returns {Promise<{ connected: boolean, printer?: object, device?: object, port?: object, transport?: string, protocol?: string, baudRate?: number, error?: string }>}
 */
export async function connectThermalPrinter(options = {}) {
  if (practiceOn()) return window.__cashierPractice.printOff();
  const transport = options.transport || 'auto';
  if (!isDesktopLanPrintingAvailable() && (transport === 'auto' || transport === 'lan')) {
    await probeLocalPrintBridge({ force: true });
  }
  const hasDesktopLan = isDesktopLanPrintingAvailable();
  const hasUsb = typeof navigator !== 'undefined' && Boolean(navigator.usb && typeof navigator.usb.requestDevice === 'function');
  const hasSerial = typeof navigator !== 'undefined' && Boolean(navigator.serial && typeof navigator.serial.requestPort === 'function');

  // Inside Club Commander Desktop, automatically discover & connect Bluetooth or Router/LAN Star TSP100III first.
  if ((transport === 'auto' || transport === 'bluetooth') && hasDesktopLan && isDesktopBluetoothPrintingAvailable()) {
    if (options.queueName) {
      return connectBluetoothPrinter({
        queueName: options.queueName,
        protocol: options.protocol,
        name: options.name,
      });
    }
    const btScan = await discoverBluetoothPrinters();
    const btList = Array.isArray(btScan?.printers) ? btScan.printers : [];
    const btMatch =
      btList.find((p) => p.online && p.isStarTsp100 && p.isThermalReceiptPrinter !== false) ||
      btList.find((p) => p.online && p.isThermalReceiptPrinter !== false);
    if (btMatch) {
      return activateBluetoothPrinter(btMatch);
    }
    if (transport === 'bluetooth') {
      return {
        connected: false,
        error: 'No Paired Star TSP100III Bluetooth Printer Found. Pair The Printer In Bluetooth Settings And Ensure Its Star Queue Is Enabled.',
      };
    }
  }

  if ((transport === 'auto' || transport === 'lan') && hasDesktopLan) {
    if (options.host) {
      return connectLanPrinter({
        host: options.host,
        port: options.port,
        protocol: options.protocol,
        name: options.name,
      });
    }
    const savedLan = getSavedLanPrinter();
    if (savedLan?.host) {
      const savedRes = await connectLanPrinter({
        host: savedLan.host,
        port: savedLan.port,
        protocol: savedLan.protocol,
        name: savedLan.name,
      });
      if (savedRes.connected) return savedRes;
    }
    const scan = await discoverLanPrinters({ extraSubnets: options.extraSubnets });
    const found = Array.isArray(scan?.printers) ? scan.printers : [];
    const match =
      found.find((p) => p.isStarTsp100 && p.isThermalReceiptPrinter !== false) ||
      found.find((p) => p.isThermalReceiptPrinter !== false);
    if (match) {
      return activateLanPrinter(match);
    }
    if (transport === 'lan' || (!hasUsb && !hasSerial)) {
      return {
        connected: false,
        error: 'No Star TSP100III Found On Router. Open Print Station To Enter Its IP (Hold FEED While Powering On For IP Slip).',
      };
    }
  }

  if (!hasUsb && !hasSerial) {
    return {
      connected: false,
      error: 'Direct USB / Serial Printing Requires Chrome Or Edge. Browser Auto-Print Remains Active.',
    };
  }

  // Prefer WebUSB for Star TSP100III and modern USB receipt printers
  if ((transport === 'usb' || transport === 'auto') && hasUsb) {
    try {
      const device = await navigator.usb.requestDevice({ filters: USB_PRINTER_FILTERS });
      if (!device) {
        return { connected: false, error: 'No USB Printer Selected.' };
      }
      return await openUsbDevice(device);
    } catch (err) {
      if (err?.name === 'NotFoundError') {
        return { connected: false, error: 'Printer Selection Cancelled.' };
      }
      if (err?.name === 'SecurityError' || err?.name === 'NetworkError' || /claim|access denied/i.test(String(err?.message || ''))) {
        return {
          connected: false,
          error: 'Star TSP100III / USB Printer Interface Is Held By The OS Print Driver. Use Browser Auto-Print Or Release The OS Driver.',
        };
      }
      // Only fall through to WebSerial if explicitly auto and WebUSB is blocked by policy
      if (transport === 'usb' || !hasSerial) {
        return {
          connected: false,
          error: err?.message || 'Could Not Connect To USB Thermal Printer.',
        };
      }
    }
  }

  // WebSerial path (serial / virtual COM receipt printers)
  if (!hasSerial) {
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
        if (openErr?.name !== 'InvalidStateError') {
          await port.open({ baudRate: fallbackBaud });
          activeBaud = fallbackBaud;
        }
      }
    }

    const rawInfo = typeof port.getInfo === 'function' ? port.getInfo() : {};
    const info = identifyThermalPrinter(rawInfo, 'serial');
    _connectedPort = port;
    _connectedUsb = null;
    _connectedLan = null;
    _connectedInfo = info;
    savePrinterInfo(info);
    notifyListeners();
    return {
      connected: true,
      port,
      baudRate: activeBaud,
      transport: 'serial',
      protocol: info.protocol,
      printer: info,
    };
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

/* ─── Direct Print Execution (Star Graphic Mode + ESC/POS) ──────────────── */

async function writeBytesToConnectedPrinter(bytes, options = {}) {
  const settings = getPosPrintSettings();
  const openDrawer = Boolean(options?.openDrawer);
  const buzzer = Boolean(options?.buzzer || (options?.isRemoteQueue && settings.buzzerOnQueue));
  const title = options?.title ? String(options.title).slice(0, 120) : '';
  const roleHost = options?.role ? sanitizeRoleHost(settings.rolePrinters?.[options.role]) : '';
  const failoverHost = sanitizeRoleHost(settings.failoverHost);
  const bridge = getDesktopLanBridge();

  const tryFailoverLan = async (primaryHost, primaryErr) => {
    if (!bridge || !failoverHost || failoverHost === primaryHost) return null;
    const foRes = await bridge.printRaw(failoverHost, 9100, bytes, {
      openDrawer,
      buzzer,
      spoolOnFailure: true,
      title,
    });
    if (foRes && foRes.ok && foRes.printed) {
      return {
        bytesWritten: Number(foRes.bytesWritten) || bytes.length,
        transport: 'lan',
        host: failoverHost,
        port: 9100,
        failoverUsed: true,
        failoverHost,
        primaryError: primaryErr || '',
      };
    }
    return { failedFailover: foRes };
  };

  // Multi-desk role printer override (e.g., dedicated Cage or Tournament Desk Star printer)
  if (roleHost && bridge) {
    const res = await bridge.printRaw(roleHost, 9100, bytes, {
      openDrawer,
      buzzer,
      spoolOnFailure: !failoverHost || failoverHost === roleHost,
      title,
    });
    if (res?.ok && res?.printed) {
      return {
        bytesWritten: Number(res.bytesWritten) || bytes.length,
        transport: 'lan',
        host: roleHost,
        port: 9100,
      };
    }
    const fo = await tryFailoverLan(roleHost, res?.error);
    if (fo && !fo.failedFailover) return fo;
    const err = new Error(res?.error || `Desk Printer Print Failed (${roleHost}:9100).`);
    if (res?.spooled || fo?.failedFailover?.spooled) {
      err.spooled = true;
      err.spoolId = res?.spoolId || fo?.failedFailover?.spoolId || '';
    }
    throw err;
  }

  if (_connectedBluetooth && _connectedBluetooth.queueName) {
    if (!bridge || !isDesktopBluetoothPrintingAvailable()) {
      throw new Error('Desktop Bluetooth Printer Bridge Unavailable.');
    }
    const res = await bridge.printRawBluetooth(_connectedBluetooth.queueName, bytes, {
      openDrawer,
      buzzer,
      spoolOnFailure: !failoverHost,
      title,
    });
    if (res && res.ok && res.printed) {
      return {
        bytesWritten: Number(res.bytesWritten) || bytes.length,
        transport: 'bluetooth',
        queueName: res.queueName || _connectedBluetooth.queueName,
        address: res.address || _connectedBluetooth.address || '',
        host: '',
        port: 0,
      };
    }

    const fo = await tryFailoverLan('', res?.error);
    if (fo && !fo.failedFailover) return fo;

    const err = new Error(res?.error || `Bluetooth Print Failed (${_connectedBluetooth.queueName}).`);
    if (res?.spooled || fo?.failedFailover?.spooled) {
      err.spooled = true;
      err.spoolId = res?.spoolId || fo?.failedFailover?.spoolId || '';
    }
    throw err;
  }

  if (_connectedLan && _connectedLan.host) {
    if (!bridge) {
      throw new Error('Desktop LAN Printer Bridge Unavailable.');
    }
    const res = await bridge.printRaw(_connectedLan.host, _connectedLan.port, bytes, {
      openDrawer,
      buzzer,
      spoolOnFailure: !failoverHost || failoverHost === _connectedLan.host,
      title,
    });
    if (res && res.ok && res.printed) {
      return {
        bytesWritten: Number(res.bytesWritten) || bytes.length,
        transport: 'lan',
        host: _connectedLan.host,
        port: _connectedLan.port,
      };
    }

    // Mid-shift DHCP IP auto-heal: if the Star TSP100III got a new router IP
    // mid-shift, run one quick Star discovery and retry this receipt once.
    if (!options._dhcpRetryAttempted && res?.safeToRetry === true) {
      const scan = await discoverLanPrinters({ fastStarOnly: true }).catch(() => null);
      const relocatedStar = Array.isArray(scan?.printers)
        ? scan.printers.find((p) => p.isStarTsp100 && p.isThermalReceiptPrinter !== false)
        : null;
      if (relocatedStar && relocatedStar.host) {
        activateLanPrinter(relocatedStar);
        const retryRes = await bridge.printRaw(relocatedStar.host, relocatedStar.port || 9100, bytes, {
          openDrawer,
          buzzer,
          spoolOnFailure: !failoverHost,
          title,
        });
        if (retryRes && retryRes.ok && retryRes.printed) {
          return {
            bytesWritten: Number(retryRes.bytesWritten) || bytes.length,
            transport: 'lan',
            host: relocatedStar.host,
            port: relocatedStar.port || 9100,
            dhcpAutoHealed: true,
          };
        }
      }
    }

    const fo = await tryFailoverLan(_connectedLan.host, res?.error);
    if (fo && !fo.failedFailover) return fo;

    const err = new Error(res?.error || `LAN Print Failed (${_connectedLan.host}:${_connectedLan.port}).`);
    if (res?.spooled || fo?.failedFailover?.spooled) {
      err.spooled = true;
      err.spoolId = res?.spoolId || fo?.failedFailover?.spoolId || '';
    }
    throw err;
  }

  if (_connectedUsb && _connectedUsb.device && _connectedUsb.device.opened) {
    const { device, endpointNumber } = _connectedUsb;
    const usbPayload = openDrawer ? new Uint8Array([...bytes, 0x07]) : bytes;
    for (let offset = 0; offset < usbPayload.length; offset += USB_CHUNK_SIZE) {
      const chunk = usbPayload.subarray(offset, Math.min(offset + USB_CHUNK_SIZE, usbPayload.length));
      const res = await device.transferOut(endpointNumber, chunk);
      if (Number.isInteger(res?.bytesWritten) && res.bytesWritten !== chunk.length) {
        throw new Error('USB Receipt Transfer Was Incomplete.');
      }
      if (res && res.status && res.status !== 'ok') {
        throw new Error(`USB Transfer Failed (${res.status}).`);
      }
    }
    return { bytesWritten: usbPayload.length, transport: 'usb' };
  }

  if (_connectedPort && _connectedPort.writable) {
    let writer = null;
    try {
      const serialPayload = openDrawer ? new Uint8Array([...bytes, 0x07]) : bytes;
      writer = _connectedPort.writable.getWriter();
      await writer.write(serialPayload);
      return { bytesWritten: serialPayload.length, transport: 'serial' };
    } finally {
      if (writer) {
        try { writer.releaseLock(); } catch { /* ignore */ }
      }
    }
  }

  throw new Error('Thermal Printer Not Connected.');
}

/**
 * Write a receipt directly to the connected thermal printer (Star TSP100III over
 * Router LAN / WebUSB Star Graphic Mode, or ESC/POS over LAN/WebUSB/WebSerial).
 *
 * Automatically attempts silent reconnect, supports mid-shift DHCP auto-heal,
 * multi-desk role routing, cash drawer DK kick, and 5-second dedupe protection.
 *
 * @param {Uint8Array|object} receipt
 * @param {object} [options]
 */
/**
 * Clear the in-memory pre-dithered 1-bit club logo bitmap cache.
 */
export function clearReceiptLogoCache() {
  _logoBitmapCache.clear();
}

// Decode + Atkinson-dither + cache once per URL/width/density so repeat prints
// skip image fetches and canvas dithering entirely.
async function loadReceiptLogo(url, rowBytes, density = 'normal') {
  if (!url || typeof Image === 'undefined' || typeof document === 'undefined') return [];
  if (!/^(https?:\/\/|\/(?!\/)|data:image\/)/i.test(url)) return [];

  const cacheKey = `${url}|${rowBytes}|${density}`;
  if (_logoBitmapCache.has(cacheKey)) {
    const cached = _logoBitmapCache.get(cacheKey);
    _logoBitmapCache.delete(cacheKey);
    _logoBitmapCache.set(cacheKey, cached);
    return cached;
  }

  const image = new Image();
  image.crossOrigin = 'anonymous';
  let timeout;
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = url;
      }),
      new Promise((_, reject) => {
        timeout = setTimeout(reject, 2000);
      }),
    ]);
    const natW = Math.max(1, Math.min(1024, image.naturalWidth || 1));
    const natH = Math.max(1, Math.min(1024, image.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = natW;
    canvas.height = natH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return [];
    ctx.drawImage(image, 0, 0, natW, natH);
    const { data } = ctx.getImageData(0, 0, natW, natH);
    const ink = solidReceiptLogo(data, natW, natH);
    const rows = ditherImageDataToMonoRows(ink, natW, natH, rowBytes, { autoInvertDarkBg: false });
    if (_logoBitmapCache.size >= MAX_LOGO_CACHE_ENTRIES) {
      const oldestKey = _logoBitmapCache.keys().next().value;
      _logoBitmapCache.delete(oldestKey);
    }
    _logoBitmapCache.set(cacheKey, rows);
    return rows;
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
    image.onload = null;
    image.onerror = null;
  }
}

async function loadBrandedReceiptLogo(url, rowBytes, density) {
  const source = configuredReceiptLogo(url);
  const rows = await loadReceiptLogo(source, rowBytes, density);
  if (source === JAQK_INK || rows.some((row) => row.some(Boolean)) || source === DEFAULT_RECEIPT_LOGO_URL) return rows;
  return loadReceiptLogo(DEFAULT_RECEIPT_LOGO_URL, rowBytes, density);
}

function createBatchLogoLoader() {
  const cache = new Map();
  return (url, rowBytes, density) => {
    const key = JSON.stringify([url, rowBytes, density]);
    if (!cache.has(key)) cache.set(key, loadBrandedReceiptLogo(url, rowBytes, density));
    return cache.get(key);
  };
}

function encodeReceiptForTarget(receipt, info, isReprint, logoRows) {
  const original = receipt instanceof Uint8Array
    ? _escposPayloads.get(receipt)
    : receipt;
  const payload = normalizeReceipt(original);
  const { paperWidth } = resolveRasterMetrics(payload);

  if (info.protocol === 'star-graphic') {
    const obj = original || (receipt instanceof Uint8Array ? extractFallbackReceiptFromEscPos(receipt) : {});
    return buildStarGraphicReceipt({ ...obj, paperWidth, isReprint }, logoRows);
  }
  if (receipt instanceof Uint8Array && !logoRows.length) {
    return receipt;
  }
  return buildEscPosReceipt(isReprint ? { ...payload, isReprint: true } : payload, logoRows);
}

export async function printEscPosReceipt(receipt, options = {}) {
  if (practiceOn()) return window.__cashierPractice.printOff();
  const dedupeKey = options?.dedupeKey || (receipt && typeof receipt === 'object' ? receipt.dedupeKey : '');
  const isReprint = Boolean(options?.isReprint || (receipt && typeof receipt === 'object' && receipt.isReprint));
  if (dedupeKey && shouldSuppressDuplicatePrint(dedupeKey, { isReprint })) {
    return {
      printed: true,
      fallback: false,
      deduplicated: true,
      bytesWritten: 0,
      printer: _connectedInfo,
    };
  }

  const roleHost = options?.role ? sanitizeRoleHost(getPosPrintSettings().rolePrinters?.[options.role]) : '';
  if (roleHost && !getDesktopLanBridge()) {
    await probeLocalPrintBridge();
  }
  if (!roleHost && !isThermalPrinterConnected()) {
    await tryReconnectThermalPrinter();
  }
  if ((roleHost && !getDesktopLanBridge()) || (!roleHost && !isThermalPrinterConnected())) {
    if (dedupeKey) clearPrintDedupeKey(dedupeKey);
    return { printed: false, fallback: true };
  }

  const info = roleHost
    ? normalizeLanPrinterInfo({ host: roleHost, port: 9100, isStarTsp100: true, protocol: 'star-graphic' }, roleHost, 9100)
    : (_connectedInfo || {
        protocol: _connectedBluetooth ? 'star-graphic' : 'escpos',
        transport: _connectedBluetooth ? 'bluetooth' : (_connectedLan ? 'lan' : (_connectedUsb ? 'usb' : 'serial')),
      });
  const original = receipt instanceof Uint8Array
    ? _escposPayloads.get(receipt)
    : receipt;
  const payload = normalizeReceipt(original);
  const { rowBytes, density } = resolveRasterMetrics(payload);
  const logoRows = original ? await (options?.loadLogo || loadBrandedReceiptLogo)(payload.venueLogoUrl, rowBytes, density) : [];
  const bytes = encodeReceiptForTarget(receipt, info, isReprint, logoRows);

  // Serialize writes so multi-copy tournament receipts never interleave transfers
  const runWrite = _writeQueue.then(() => writeBytesToConnectedPrinter(bytes, {
    openDrawer: Boolean(options?.openDrawer),
    buzzer: Boolean(options?.buzzer),
    isRemoteQueue: Boolean(options?.isRemoteQueue),
    title: options?.title || payload.title || 'Thermal Receipt',
    role: options?.role || '',
  }));
  _writeQueue = runWrite.catch(() => {});

  try {
    const written = await runWrite;
    const effectivePrinter = written.failoverUsed
      ? normalizeLanPrinterInfo({ host: written.failoverHost, port: 9100, isStarTsp100: true, protocol: 'star-graphic', name: `Failover Printer (${written.failoverHost})` }, written.failoverHost, 9100)
      : (written.dhcpAutoHealed && _connectedInfo ? _connectedInfo : info);
    if (effectivePrinter.protocol === 'star-graphic') {
      const stats = decodeStarGraphicRasterStats(bytes);
      recordPaperRollUsage(written.host || written.queueName || effectivePrinter.host || effectivePrinter.queueName, stats.totalDotRows || 640);
    } else {
      recordPaperRollUsage(written.host || written.queueName || effectivePrinter.host || effectivePrinter.queueName, 560);
    }
    return {
      printed: true,
      fallback: false,
      bytesWritten: written.bytesWritten,
      transport: written.transport,
      protocol: effectivePrinter.protocol,
      printer: effectivePrinter,
      dhcpAutoHealed: Boolean(written.dhcpAutoHealed),
      failoverUsed: Boolean(written.failoverUsed),
      failoverHost: written.failoverHost || '',
    };
  } catch (err) {
    if (dedupeKey) clearPrintDedupeKey(dedupeKey);
    if (!roleHost) {
      _connectedLan = null;
      _connectedBluetooth = null;
      _connectedUsb = null;
      _connectedPort = null;
      _connectedInfo = null;
      notifyListeners();
    }
    return {
      printed: false,
      fallback: true,
      deliveryUnknown: true,
      spooled: Boolean(err?.spooled),
      spoolId: err?.spoolId || '',
      error: err?.message || 'Thermal Printer Write Failed.',
    };
  }
}

/**
 * Print an array of structured receipts directly to the connected Star TSP100III
 * or ESC/POS thermal printer (one cut per receipt copy).
 *
 * Uses Club Commander Desktop v1.1.8+ single-socket batch TCP 9100 streaming
 * (`printRawBatch`) when printing 2+ slips to a LAN printer so table breaks and
 * dual-copy bursts avoid N-1 TCP handshakes, with automatic failover printer and
 * disk-spool recovery.
 *
 * @param {Array<object>} receipts
 * @param {object} [options]
 */
export async function printReceiptsDirect(receipts, options = {}) {
  if (practiceOn()) return window.__cashierPractice.printOff();
  const list = Array.isArray(receipts) ? receipts.filter(Boolean) : [receipts].filter(Boolean);
  if (list.length === 0) return { printed: false, fallback: true };

  if (options?.dedupeKey && shouldSuppressDuplicatePrint(options.dedupeKey, { isReprint: Boolean(options?.isReprint) })) {
    return {
      printed: true,
      fallback: false,
      deduplicated: true,
      count: 0,
      bytesWritten: 0,
      printer: _connectedInfo,
    };
  }

  const loadLogo = createBatchLogoLoader();
  const settings = getPosPrintSettings();
  const roleHost = options?.role ? sanitizeRoleHost(settings.rolePrinters?.[options.role]) : '';
  if (roleHost && !getDesktopLanBridge()) {
    await probeLocalPrintBridge();
  }
  if (!roleHost && !isThermalPrinterConnected()) {
    await tryReconnectThermalPrinter();
  }
  if ((roleHost && !getDesktopLanBridge()) || (!roleHost && !isThermalPrinterConnected())) {
    if (options?.dedupeKey) clearPrintDedupeKey(options.dedupeKey);
    return { printed: false, fallback: true };
  }

  // Fast-path: Atomic batch raw Bluetooth Star Graphic Mode streaming (Desktop v1.1.9+)
  const bridge = getDesktopLanBridge();
  if (
    !roleHost &&
    list.length >= 2 &&
    list.length <= 20 &&
    _connectedBluetooth?.queueName &&
    bridge &&
    isDesktopBluetoothPrintingAvailable() &&
    typeof bridge.printRawBatchBluetooth === 'function'
  ) {
    const btQueue = _connectedBluetooth.queueName;
    const info = _connectedInfo || normalizeBluetoothPrinterInfo({ queueName: btQueue, isStarTsp100: true, protocol: 'star-graphic' }, btQueue);
    const encodedList = [];
    let totalDotRows = 0;
    for (const item of list) {
      const norm = normalizeReceipt(item);
      const { rowBytes, density } = resolveRasterMetrics(norm);
      const logoRows = item instanceof Uint8Array && !_escposPayloads.has(item)
        ? [] : await loadLogo(norm.venueLogoUrl, rowBytes, density);
      const encoded = encodeReceiptForTarget(item, info, Boolean(options?.isReprint || item?.isReprint), logoRows);
      encodedList.push(encoded);
      totalDotRows += info.protocol === 'star-graphic'
        ? (decodeStarGraphicRasterStats(encoded).totalDotRows || 640)
        : 560;
    }

    const failoverHost = sanitizeRoleHost(settings.failoverHost);
    const buzzer = Boolean(options?.buzzer || (options?.isRemoteQueue && settings.buzzerOnQueue));
    const batchOpts = {
      openDrawerOnLast: Boolean(options?.openDrawer),
      buzzer,
      spoolOnFailure: !failoverHost,
      title: options?.title || `Batch (${list.length} Slips)`,
    };

    const runBatch = _writeQueue.then(async () => {
      const res = await bridge.printRawBatchBluetooth(btQueue, encodedList, batchOpts);
      if (res && res.ok && res.printed) {
        return { ok: true, res, queueName: btQueue, failoverUsed: false, failoverHost: '' };
      }
      if (failoverHost && typeof bridge.printRawBatch === 'function') {
        const foRes = await bridge.printRawBatch(failoverHost, 9100, encodedList, {
          ...batchOpts,
          spoolOnFailure: true,
        });
        if (foRes && foRes.ok && foRes.printed) {
          return { ok: true, res: foRes, host: failoverHost, failoverUsed: true, failoverHost };
        }
        return { ok: false, res: foRes || res };
      }
      return { ok: false, res };
    });
    _writeQueue = runBatch.catch(() => {});

    const outcome = await runBatch;
    if (outcome.ok) {
      recordPaperRollUsage(outcome.failoverUsed ? outcome.failoverHost : btQueue, totalDotRows);
      const effectivePrinter = outcome.failoverUsed
        ? normalizeLanPrinterInfo({ host: outcome.failoverHost, port: 9100, isStarTsp100: true, protocol: 'star-graphic', name: `Failover Printer (${outcome.failoverHost})` }, outcome.failoverHost, 9100)
        : info;
      return {
        printed: true,
        fallback: false,
        batch: true,
        count: list.length,
        bytesWritten: Number(outcome.res.bytesWritten) || encodedList.reduce((s, b) => s + b.length, 0),
        printer: effectivePrinter,
        protocol: effectivePrinter.protocol,
        transport: outcome.failoverUsed ? 'lan' : 'bluetooth',
        failoverUsed: outcome.failoverUsed,
        failoverHost: outcome.failoverHost,
      };
    }

    if (options?.dedupeKey) clearPrintDedupeKey(options.dedupeKey);
    return {
      printed: false,
      fallback: true,
      deliveryUnknown: true,
      count: 0,
      bytesWritten: 0,
      spooled: Boolean(outcome.res?.spooled),
      spoolId: outcome.res?.spoolId || '',
      error: outcome.res?.error || 'Batch Bluetooth Print Failed.',
    };
  }

  // Fast-path: Single-socket batch TCP 9100 via Desktop v1.1.8+ for 2..20 LAN slips
  const targetLanHost = roleHost || (_connectedLan?.host || '');
  const targetLanPort = roleHost ? 9100 : (_connectedLan?.port || 9100);
  if (
    list.length >= 2 &&
    list.length <= 20 &&
    targetLanHost &&
    bridge &&
    typeof bridge.printRawBatch === 'function'
  ) {
    const info = roleHost
      ? normalizeLanPrinterInfo({ host: roleHost, port: 9100, isStarTsp100: true, protocol: 'star-graphic' }, roleHost, 9100)
      : (_connectedInfo || normalizeLanPrinterInfo({ host: targetLanHost, port: targetLanPort, protocol: 'star-graphic', isStarTsp100: true }, targetLanHost, targetLanPort));
    const encodedList = [];
    let totalDotRows = 0;
    for (const item of list) {
      const norm = normalizeReceipt(item);
      const { rowBytes, density } = resolveRasterMetrics(norm);
      const logoRows = item instanceof Uint8Array && !_escposPayloads.has(item)
        ? [] : await loadLogo(norm.venueLogoUrl, rowBytes, density);
      const encoded = encodeReceiptForTarget(item, info, Boolean(options?.isReprint || item?.isReprint), logoRows);
      encodedList.push(encoded);
      totalDotRows += info.protocol === 'star-graphic'
        ? (decodeStarGraphicRasterStats(encoded).totalDotRows || 640)
        : 560;
    }

    const failoverHost = sanitizeRoleHost(settings.failoverHost);
    const buzzer = Boolean(options?.buzzer || (options?.isRemoteQueue && settings.buzzerOnQueue));
    const batchOpts = {
      openDrawerOnLast: Boolean(options?.openDrawer),
      buzzer,
      spoolOnFailure: !failoverHost || failoverHost === targetLanHost,
      title: options?.title || `Batch (${list.length} Slips)`,
    };

    const runBatch = _writeQueue.then(async () => {
      const res = await bridge.printRawBatch(targetLanHost, targetLanPort, encodedList, batchOpts);
      if (res && res.ok && res.printed) {
        return { ok: true, res, host: targetLanHost, failoverUsed: false, failoverHost: '' };
      }
      if (failoverHost && failoverHost !== targetLanHost) {
        const foRes = await bridge.printRawBatch(failoverHost, 9100, encodedList, {
          ...batchOpts,
          spoolOnFailure: true,
        });
        if (foRes && foRes.ok && foRes.printed) {
          return { ok: true, res: foRes, host: failoverHost, failoverUsed: true, failoverHost };
        }
        return { ok: false, res: foRes || res };
      }
      return { ok: false, res };
    });
    _writeQueue = runBatch.catch(() => {});

    const outcome = await runBatch;
    if (outcome.ok) {
      recordPaperRollUsage(outcome.host, totalDotRows);
      const effectivePrinter = outcome.failoverUsed
        ? normalizeLanPrinterInfo({ host: outcome.failoverHost, port: 9100, isStarTsp100: true, protocol: 'star-graphic', name: `Failover Printer (${outcome.failoverHost})` }, outcome.failoverHost, 9100)
        : info;
      return {
        printed: true,
        fallback: false,
        batch: true,
        count: list.length,
        bytesWritten: Number(outcome.res.bytesWritten) || encodedList.reduce((s, b) => s + b.length, 0),
        printer: effectivePrinter,
        protocol: effectivePrinter.protocol,
        transport: 'lan',
        failoverUsed: outcome.failoverUsed,
        failoverHost: outcome.failoverHost,
      };
    }

    if (options?.dedupeKey) clearPrintDedupeKey(options.dedupeKey);
    return {
      printed: false,
      fallback: true,
      deliveryUnknown: true,
      count: 0,
      bytesWritten: 0,
      spooled: Boolean(outcome.res?.spooled),
      spoolId: outcome.res?.spoolId || '',
      error: outcome.res?.error || 'Batch LAN Print Failed.',
    };
  }

  let totalBytes = 0;
  let lastResult = null;
  for (let idx = 0; idx < list.length; idx++) {
    const item = list[idx];
    const isLast = idx === list.length - 1;
    const res = await printEscPosReceipt(item, {
      loadLogo,
      isReprint: Boolean(options?.isReprint || item?.isReprint),
      role: options?.role || '',
      title: options?.title || item?.title || '',
      buzzer: Boolean(options?.buzzer && isLast),
      isRemoteQueue: Boolean(options?.isRemoteQueue && isLast),
      // Fire cash drawer kick pulse once at the end of the final receipt copy
      openDrawer: Boolean(options?.openDrawer && isLast),
    });
    if (!res.printed) {
      if (options?.dedupeKey) clearPrintDedupeKey(options.dedupeKey);
      return { ...res, count: idx, bytesWritten: totalBytes };
    }
    totalBytes += Number(res.bytesWritten) || 0;
    lastResult = res;
  }

  return {
    printed: true,
    fallback: false,
    count: list.length,
    bytesWritten: totalBytes,
    printer: lastResult?.printer || _connectedInfo,
    protocol: lastResult?.protocol,
    transport: lastResult?.transport,
    dhcpAutoHealed: Boolean(lastResult?.dhcpAutoHealed),
    failoverUsed: Boolean(lastResult?.failoverUsed),
    failoverHost: lastResult?.failoverHost || '',
  };
}
