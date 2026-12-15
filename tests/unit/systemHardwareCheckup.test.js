// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const probes = vi.hoisted(() => ({
  health: vi.fn(),
  printer: vi.fn(),
  stats: vi.fn(),
  connectPrinter: vi.fn(),
  printReceipt: vi.fn(),
}));
vi.mock('next/link', () => ({ default: ({ children, ...props }) => h('a', props, children) }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: probes.health }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ broadcastChange: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { channel: () => ({ subscribe: (callback) => callback('SUBSCRIBED') }), removeChannel: vi.fn() },
}));
vi.mock('../../src/lib/commander/escposPrinter', () => ({
  isThermalPrinterConnected: probes.printer,
  connectThermalPrinter: probes.connectPrinter,
  printEscPosReceipt: probes.printReceipt,
}));
vi.mock('../../src/lib/commander/offlineQueue', () => ({ getOfflineQueueStats: probes.stats }));
vi.mock('@smarter-poker/commander-shared/lib/commander/themeMode', () => ({
  THEME_CHANGE_EVENT: 'fixture-theme-change',
  getThemeDiagnosticsSnapshot: () => null,
  clearStoredThemeOverride: vi.fn(),
  syncCurrentDocumentTheme: vi.fn(),
}));

import SystemDiagnosticsPanels from '../../src/components/commander/system/SystemDiagnosticsPanels.jsx';
import { evaluateHardwareCheckup } from '../../src/lib/commander/hardwareCheckup.js';

const healthyObservedChecks = {
  network_realtime: { ok: true, latencyMs: 85 },
  display_tv_sync: { totalDisplays: 2, onlineCount: 2, offlineCount: 0, realtimeStatus: 'healthy' },
};
const capabilities = {
  thermal_printer: { webUsb: true, webSerial: true, browserPrint: true },
  barcode_nfc_scanner: { webNfc: true, mediaDevices: true, keyboardInput: true },
  offline_idb_storage: { idbAvailable: true, localStorageAvailable: true, pendingCount: 2 },
};
const info = {
  venue: { id: 12 }, health: {},
  displays: { total: 2, online: 2, offline: 0, devices: [] },
  print_queue: { pending: 0, failed: 0 },
};
let requestDevice;
let requestPort;
let getUserMedia;
let nfcReader;
let browserPrint;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  probes.health.mockResolvedValue({ ok: true, json: async () => ({ status: 'ok' }) });
  probes.printer.mockReturnValue(false);
  probes.stats.mockResolvedValue({ idbAvailable: true, localStorageAvailable: true, pendingCount: 2 });
  requestDevice = vi.fn();
  requestPort = vi.fn();
  getUserMedia = vi.fn();
  nfcReader = vi.fn();
  browserPrint = vi.spyOn(window, 'print').mockImplementation(() => {});
  vi.stubGlobal('navigator', { usb: { requestDevice }, serial: { requestPort }, mediaDevices: { getUserMedia } });
  vi.stubGlobal('NDEFReader', nfcReader);
});

afterEach(() => {
  cleanup();
  expect(requestDevice).not.toHaveBeenCalled();
  expect(requestPort).not.toHaveBeenCalled();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(nfcReader).not.toHaveBeenCalled();
  expect(browserPrint).not.toHaveBeenCalled();
  expect(probes.connectPrinter).not.toHaveBeenCalled();
  expect(probes.printReceipt).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Hardware checkup evidence and capability scoring', () => {
  it('does not award physical-device or writable-storage passes for browser API presence', () => {
    const result = evaluateHardwareCheckup({ ...healthyObservedChecks, ...capabilities });
    expect(result).toMatchObject({ readinessScore: 73, status: 'degraded', passedCount: 2, warnCount: 3, failedCount: 0 });
    for (const id of Object.keys(capabilities)) {
      expect(result.items.find(item => item.id === id).status).toBe('warn');
    }
    expect(result.items.find(item => item.id === 'thermal_printer').detail).toContain('Connection Not Verified');
    expect(result.items.find(item => item.id === 'barcode_nfc_scanner').detail).toContain('Scanner Not Verified');
    expect(result.items.find(item => item.id === 'offline_idb_storage').detail).toContain('Writes Not Verified');
  });

  it('distinguishes a reported printer connection from remembered configuration and a test print', () => {
    const result = evaluateHardwareCheckup({
      ...healthyObservedChecks, ...capabilities,
      thermal_printer: { connected: true, webUsb: false, webSerial: false, browserPrint: false },
    });
    expect(result.readinessScore).toBe(83);
    expect(result.items.find(item => item.id === 'thermal_printer')).toMatchObject({
      status: 'pass', detail: 'Printer Connection Reported; Test Print Not Performed',
    });
  });

  it('keeps unreachable network and disconnected displays actionable despite available APIs', () => {
    const result = evaluateHardwareCheckup({
      ...capabilities,
      network_realtime: { ok: false, latencyMs: 85 },
      display_tv_sync: { totalDisplays: 2, onlineCount: 0, offlineCount: 2 },
    });
    expect(result).toMatchObject({ status: 'action_required', failedCount: 2, passedCount: 0, readinessScore: 28 });
  });
});

async function runCheckup() {
  const changed = vi.fn();
  render(h(SystemDiagnosticsPanels, { info, venueId: 12, onHardwareCheckupChange: changed }));
  fireEvent.click(screen.getByRole('button', { name: 'Run 5-Minute Checkup' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Re-Run Hardware Checkup' })).toBeTruthy());
  return changed.mock.calls.at(-1)[0];
}

describe('System Info hardware probe wiring', () => {
  it('reports unverified capabilities without connecting devices, printing, scanning, or writing the queue', async () => {
    const result = await runCheckup();
    expect(result).toMatchObject({ readinessScore: 73, passedCount: 2, warnCount: 3 });
    expect(probes.printer).toHaveBeenCalledTimes(1);
    expect(probes.stats).toHaveBeenCalledWith({ readOnly: true });
    expect(screen.queryByText('Room Ready')).toBeNull();
    expect(screen.getByText(/Scanner Not Verified/)).toBeTruthy();
  });

  it('uses the existing connection reader without claiming successful paper output', async () => {
    probes.printer.mockReturnValue(true);
    const result = await runCheckup();
    expect(result.items.find(item => item.id === 'thermal_printer').status).toBe('pass');
    expect(screen.getByText('Printer Connection Reported; Test Print Not Performed')).toBeTruthy();
  });

  it('retains a storage diagnostic failure instead of converting API presence into a pass', async () => {
    probes.stats.mockRejectedValue(new Error('Storage Access Refused'));
    vi.stubGlobal('indexedDB', { open: vi.fn() });
    const result = await runCheckup();
    expect(result.status).toBe('action_required');
    expect(result.items.find(item => item.id === 'offline_idb_storage')).toMatchObject({ status: 'fail' });
    expect(screen.getByText(/Offline Queue Check Failed/)).toBeTruthy();
  });

  it('retains a printer status-read failure without attempting a connection', async () => {
    probes.printer.mockImplementation(() => { throw new Error('Printer Status Unavailable'); });
    const result = await runCheckup();
    expect(result.items.find(item => item.id === 'thermal_printer')).toMatchObject({ status: 'fail' });
    expect(screen.getByText(/Printer Connection Check Failed/)).toBeTruthy();
  });
});

describe('Read-only offline diagnostics', () => {
  it('leaves expired and malformed fallback records untouched while normal queue reads still prune them', async () => {
    const queue = await vi.importActual('../../src/lib/commander/offlineQueue.js');
    const valid = { id: 'valid', url: '/api/commander/waitlist', queuedAt: Date.now() };
    const expired = { id: 'expired', url: '/api/commander/waitlist', queuedAt: Date.now() - queue.QUEUE_TTL_MS - 1000 };
    const stored = JSON.stringify([valid, expired, { malformed: true }]);
    window.localStorage.setItem(queue.STORAGE_KEY, stored);
    window.localStorage.setItem(queue.IDB_FALLBACK_KEY, stored);
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    const stats = await queue.getOfflineQueueStats({ readOnly: true });
    expect(stats.pendingCount).toBe(1);
    expect(window.localStorage.getItem(queue.STORAGE_KEY)).toBe(stored);
    expect(window.localStorage.getItem(queue.IDB_FALLBACK_KEY)).toBe(stored);
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    await queue.getOfflineQueueStats();
    expect(JSON.parse(window.localStorage.getItem(queue.STORAGE_KEY))).toEqual([valid]);
    expect(JSON.parse(window.localStorage.getItem(queue.IDB_FALLBACK_KEY))).toEqual([valid]);
  });

  it('reads an existing IndexedDB queue using a readonly transaction and closes it', async () => {
    const queue = await vi.importActual('../../src/lib/commander/offlineQueue.js');
    const valid = { id: 'idb-valid', queuedAt: Date.now() };
    const getAll = vi.fn(() => {
      const request = {};
      queueMicrotask(() => { request.result = [valid]; request.onsuccess(); });
      return request;
    });
    const objectStore = vi.fn(() => ({ getAll }));
    const db = { transaction: vi.fn(() => ({ objectStore })), close: vi.fn() };
    const open = vi.fn(() => {
      const request = { result: db };
      queueMicrotask(() => request.onsuccess());
      return request;
    });
    vi.stubGlobal('indexedDB', { open });
    const stats = await queue.getOfflineQueueStats({ readOnly: true });
    expect(stats.idbCount).toBe(1);
    expect(open).toHaveBeenCalledWith(queue.IDB_DB_NAME);
    expect(db.transaction).toHaveBeenCalledWith(queue.IDB_STORE_NAME, 'readonly');
    expect(objectStore).toHaveBeenCalledWith(queue.IDB_STORE_NAME);
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(db.close).toHaveBeenCalledTimes(1);
  });

  it('aborts initialization when a diagnostic opens a queue database that does not exist', async () => {
    const queue = await vi.importActual('../../src/lib/commander/offlineQueue.js');
    const abort = vi.fn();
    const createObjectStore = vi.fn();
    const db = { objectStoreNames: { contains: () => false }, createObjectStore };
    const open = vi.fn(() => {
      const request = { result: db, transaction: { abort } };
      queueMicrotask(() => request.onupgradeneeded({ target: request }));
      return request;
    });
    vi.stubGlobal('indexedDB', { open });
    await queue.getOfflineQueueStats({ readOnly: true });
    expect(open).toHaveBeenCalledWith(queue.IDB_DB_NAME);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(createObjectStore).not.toHaveBeenCalled();
  });
});

it('does not mistake a saved printer configuration for a connection or rewrite it during inspection', async () => {
  const printer = await vi.importActual('../../src/lib/commander/escposPrinter.js');
  const saved = JSON.stringify({ name: 'Remembered Printer', transport: 'usb', vendorId: 0x0519 });
  window.localStorage.setItem(printer.PRINTER_INFO_KEY, saved);
  const set = vi.spyOn(Storage.prototype, 'setItem');
  const remove = vi.spyOn(Storage.prototype, 'removeItem');
  expect(printer.isThermalPrinterConnected()).toBe(false);
  expect(window.localStorage.getItem(printer.PRINTER_INFO_KEY)).toBe(saved);
  expect(set).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});
