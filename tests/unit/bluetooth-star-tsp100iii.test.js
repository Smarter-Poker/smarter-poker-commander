import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  BLUETOOTH_PRINTER_STORAGE_KEY,
  LAN_PRINTER_STORAGE_KEY,
  SYSTEM_PRINTER_STORAGE_KEY,
  probeLocalPrintBridge,
  resetLocalPrintBridgeState,
  isDesktopBluetoothPrintingAvailable,
  discoverBluetoothPrinters,
  connectBluetoothPrinter,
  tryReconnectThermalPrinter,
  disconnectThermalPrinter,
  getConnectedPrinterInfo,
  getLanPrinterStatus,
  kickLanCashDrawer,
  printEscPosReceipt,
  printReceiptsDirect,
  printHtmlSilentlyViaDesktop,
  getSavedSystemPrinter,
  setSavedSystemPrinter,
  getSavedLanPrinter,
  getSavedBluetoothPrinter,
} from '../../src/lib/commander/escposPrinter';

function makeLocalStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
}

const BT_STAR_DESCRIPTOR = {
  id: 'cups:Star_TSP100IIIBI',
  queueName: 'Star_TSP100IIIBI',
  deviceUri: 'starbluetooth://00-11-62-60-fb-99',
  address: '00:11:62:60:FB:99',
  name: 'Star TSP100III Bluetooth Receipt Printer',
  manufacturer: 'Star Micronics',
  model: 'TSP100IIIBI',
  transport: 'bluetooth',
  protocol: 'star-graphic',
  isStarTsp100: true,
  isThermalReceiptPrinter: true,
  online: true,
  offline: false,
  coverOpen: false,
  paperOut: false,
  paperLow: false,
  cutterError: false,
  statusSupported: true,
  statusSource: 'cups-starbluetooth',
};

describe('Star TSP100III Bluetooth receipt printing integration', () => {
  const originalWindow = globalThis.window;

  beforeEach(async () => {
    const ls = makeLocalStorage();
    globalThis.window = {
      localStorage: ls,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    resetLocalPrintBridgeState();
    await disconnectThermalPrinter({ forgetLan: true, forgetBluetooth: true });
    await disconnectThermalPrinter();
  });

  afterEach(async () => {
    await disconnectThermalPrinter({ forgetLan: true, forgetBluetooth: true });
    resetLocalPrintBridgeState();
    globalThis.window = originalWindow;
    vi.restoreAllMocks();
  });

  it('auto-switches from a dead saved LAN Wi-Fi Star IP to an online Bluetooth Star TSP100III and clears stale LAN config', async () => {
    const printedSingle = [];
    const printedBatch = [];
    const kickedQueues = [];

    window.localStorage.setItem(
      LAN_PRINTER_STORAGE_KEY,
      JSON.stringify({ host: '192.168.0.80', port: 9100, name: 'Star TSP100IIIW', protocol: 'star-graphic', isStarTsp100: true })
    );

    window.clubCommanderLanPrinter = {
      discover: vi.fn(async () => ({ ok: true, printers: [] })),
      probe: vi.fn(async () => ({ ok: false, reachable: false, error: 'Offline' })),
      printRaw: vi.fn(async () => ({ ok: false, printed: false, error: 'Offline' })),
      listSystemPrinters: vi.fn(async () => ({
        ok: true,
        printers: [{ name: 'Star_TSP100IIIBI', displayName: 'Star TSP100III Bluetooth Receipt Printer', isStarTsp100: true, isThermalReceiptPrinter: true }],
      })),
      printSilent: vi.fn(async (_html, deviceName) => ({ ok: true, printed: true, deviceName })),
      discoverBluetooth: vi.fn(async () => ({ ok: true, printers: [BT_STAR_DESCRIPTOR], pairedUnconfigured: [], durationMs: 25 })),
      probeBluetooth: vi.fn(async (queueName) => ({ ok: true, reachable: true, printer: BT_STAR_DESCRIPTOR, status: { ok: true, online: true, queueName } })),
      statusBluetooth: vi.fn(async (queueName) => ({
        ok: true,
        online: true,
        offline: false,
        coverOpen: false,
        paperOut: false,
        paperLow: false,
        cutterError: false,
        statusSupported: true,
        statusSource: 'cups-starbluetooth',
        queueName: queueName || 'Star_TSP100IIIBI',
        address: '00:11:62:60:FB:99',
      })),
      printRawBluetooth: vi.fn(async (queueName, bytes, opts) => {
        printedSingle.push({ queueName, len: bytes.length, head: Array.from(bytes.slice(0, 4)), opts });
        return { ok: true, printed: true, transport: 'bluetooth', queueName, bytesWritten: bytes.length };
      }),
      printRawBatchBluetooth: vi.fn(async (queueName, payloads, opts) => {
        printedBatch.push({ queueName, count: payloads.length, opts });
        return { ok: true, printed: true, batch: true, count: payloads.length, transport: 'bluetooth', queueName, bytesWritten: payloads.reduce((s, b) => s + b.length, 0) };
      }),
      kickDrawerBluetooth: vi.fn(async (queueName) => {
        kickedQueues.push(queueName);
        return { ok: true, kicked: true, transport: 'bluetooth', queueName };
      }),
    };

    expect(isDesktopBluetoothPrintingAvailable()).toBe(true);

    // Reconnect tries dead LAN IP -> seamlessly discovers & switches to Bluetooth Star TSP100III
    const reconn = await tryReconnectThermalPrinter();
    expect(reconn.connected).toBe(true);
    expect(reconn.transport).toBe('bluetooth');
    expect(reconn.protocol).toBe('star-graphic');
    expect(reconn.queueName).toBe('Star_TSP100IIIBI');
    expect(getSavedLanPrinter()).toBeNull();
    expect(getSavedBluetoothPrinter()?.queueName).toBe('Star_TSP100IIIBI');
    expect(getConnectedPrinterInfo()).toMatchObject({
      connected: true,
      transport: 'bluetooth',
      queueName: 'Star_TSP100IIIBI',
      address: '00:11:62:60:FB:99',
      protocol: 'star-graphic',
    });

    // Single receipt prints in native Star Graphic Mode (starts with ESC * r R = 1B 2A 72 52)
    const singleRes = await printEscPosReceipt(
      {
        venueName: 'Club JAQK',
        title: 'Cashier Buy-In Receipt',
        lines: [{ label: 'Player', value: 'Dan B.' }, { label: 'Buy-In', value: '$500.00' }],
        total: '$500.00',
      },
      { openDrawer: true, title: 'Cashier Buy-In Receipt' }
    );
    expect(singleRes.printed).toBe(true);
    expect(singleRes.transport).toBe('bluetooth');
    expect(singleRes.protocol).toBe('star-graphic');
    expect(printedSingle.length).toBe(1);
    expect(printedSingle[0].queueName).toBe('Star_TSP100IIIBI');
    expect(printedSingle[0].head).toEqual([0x1b, 0x2a, 0x72, 0x52]);
    expect(printedSingle[0].opts.openDrawer).toBe(true);

    // Multi-copy batch streams atomically over printRawBatchBluetooth
    const batchRes = await printReceiptsDirect([
      { venueName: 'Club JAQK', title: 'Tournament Seat Ticket', copyLabel: 'PLAYER COPY', total: '$250.00' },
      { venueName: 'Club JAQK', title: 'Tournament Seat Ticket', copyLabel: 'HOUSE COPY', total: '$250.00' },
    ], { openDrawer: true, title: 'Tournament Entry Dual Copy' });
    expect(batchRes.printed).toBe(true);
    expect(batchRes.batch).toBe(true);
    expect(batchRes.count).toBe(2);
    expect(batchRes.transport).toBe('bluetooth');
    expect(printedBatch.length).toBe(1);
    expect(printedBatch[0].count).toBe(2);
    expect(printedBatch[0].opts.openDrawerOnLast).toBe(true);

    // Live health status and cash drawer kick route cleanly to Bluetooth Star printer
    const st = await getLanPrinterStatus();
    expect(st.ok).toBe(true);
    expect(st.online).toBe(true);
    expect(st.transport).toBe('bluetooth');
    expect(st.queueName).toBe('Star_TSP100IIIBI');

    const kicked = await kickLanCashDrawer();
    expect(kicked.ok).toBe(true);
    expect(kicked.kicked).toBe(true);
    expect(kickedQueues).toEqual(['Star_TSP100IIIBI']);
  });

  it('auto-recovers from a stale removed OS printer (Star_TSP100IIIW) in printHtmlSilentlyViaDesktop to live Star_TSP100IIIBI', async () => {
    setSavedSystemPrinter('Star_TSP100IIIW');
    expect(getSavedSystemPrinter()).toBe('Star_TSP100IIIW');

    const silentCalls = [];
    window.clubCommanderLanPrinter = {
      discover: vi.fn(async () => ({ ok: true, printers: [] })),
      probe: vi.fn(async () => ({ ok: false, reachable: false })),
      printRaw: vi.fn(async () => ({ ok: false, printed: false })),
      listSystemPrinters: vi.fn(async () => ({
        ok: true,
        printers: [
          { name: 'Star_TSP100IIIBI', displayName: 'Star TSP100III Bluetooth Receipt Printer', isStarTsp100: true, isThermalReceiptPrinter: true },
          { name: 'Brother_QL_820NWB', displayName: 'Brother QL-820NWB', isStarTsp100: false, isThermalReceiptPrinter: false },
        ],
      })),
      printSilent: vi.fn(async (_html, deviceName) => {
        silentCalls.push(deviceName);
        return { ok: true, printed: true, deviceName };
      }),
    };

    const res = await printHtmlSilentlyViaDesktop('<html><body>Receipt</body></html>');
    expect(res.printed).toBe(true);
    expect(res.deviceName).toBe('Star_TSP100IIIBI');
    expect(silentCalls).toEqual(['Star_TSP100IIIBI']);
    expect(getSavedSystemPrinter()).toBe('');
  });

  it('supports Bluetooth discovery & connect over the localhost HTTP companion bridge (127.0.0.1:18100)', async () => {
    const fetchMock = vi.fn(async (url) => {
      const path = String(url).replace('http://127.0.0.1:18100', '');
      if (path === '/health') {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            service: 'club-commander-print-bridge',
            version: '1.1.9',
            capabilities: { lanDiscovery: true, rawTcp9100: true, silentOsPrint: true, bluetoothStar: true },
          }),
        };
      }
      if (path === '/bluetooth/discover') {
        return { ok: true, json: async () => ({ ok: true, printers: [BT_STAR_DESCRIPTOR], pairedUnconfigured: [], durationMs: 18 }) };
      }
      if (path === '/bluetooth/probe') {
        return { ok: true, json: async () => ({ ok: true, reachable: true, printer: BT_STAR_DESCRIPTOR, status: { ok: true, online: true } }) };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false, error: 'Not Found' }) };
    });
    vi.stubGlobal('fetch', fetchMock);

    const probe = await probeLocalPrintBridge({ force: true });
    expect(probe.available).toBe(true);
    expect(probe.capabilities.bluetoothStar).toBe(true);
    expect(isDesktopBluetoothPrintingAvailable()).toBe(true);

    const disc = await discoverBluetoothPrinters();
    expect(disc.ok).toBe(true);
    expect(disc.printers[0].queueName).toBe('Star_TSP100IIIBI');

    const conn = await connectBluetoothPrinter({ queueName: 'Star_TSP100IIIBI' });
    expect(conn.connected).toBe(true);
    expect(conn.transport).toBe('bluetooth');
    expect(JSON.parse(window.localStorage.getItem(BLUETOOTH_PRINTER_STORAGE_KEY)).queueName).toBe('Star_TSP100IIIBI');
  });
});
