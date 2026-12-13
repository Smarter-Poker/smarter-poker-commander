/**
 * Regression & Law Tests (2026-12-12):
 *  1. Members page framed-box click opens player data page (/commander/members/[id])
 *  2. Star Micronics TSP100III WebUSB recognition & Star Graphic Mode raster encoder
 *  3. Universal Auto-Print standard across Print Station, Tournaments, Cashier,
 *     Comps, Time Billing, and Kiosk (zero extra print clicks, hidden-iframe fallback)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  STAR_VENDOR_ID,
  USB_PRINTER_FILTERS,
  SILENT_AUTOPRINT_KEY,
  LAN_PRINTER_STORAGE_KEY,
  SYSTEM_PRINTER_STORAGE_KEY,
  LOCAL_PRINT_BRIDGE_URL,
  EXCLUDED_USB_VENDOR_IDS,
  identifyThermalPrinter,
  isExcludedNonPrinterUsbDevice,
  isThermalPrinterUsbDevice,
  probeLocalPrintBridge,
  resetLocalPrintBridgeState,
  buildEscPosReceipt,
  buildStarGraphicReceipt,
  isSilentAutoPrintEnabled,
  setSilentAutoPrintEnabled,
  isDesktopLanPrintingAvailable,
  isDesktopSilentPrintAvailable,
  discoverLanPrinters,
  connectLanPrinter,
  getSavedLanPrinter,
  clearSavedLanPrinter,
  getSavedSystemPrinter,
  setSavedSystemPrinter,
  listDesktopSystemPrinters,
  printHtmlSilentlyViaDesktop,
  connectThermalPrinter,
  tryReconnectThermalPrinter,
  disconnectThermalPrinter,
  isThermalPrinterConnected,
  getConnectedPrinterInfo,
  printEscPosReceipt,
  printReceiptsDirect,
  setPrinterProtocolOverride,
  getTournamentReceiptTemplate,
  setTournamentReceiptTemplate,
  getPosPrintSettings,
  setPosPrintSettings,
  getPrintHistory,
  clearPrintHistory,
  getFailedPrintQueue,
  dismissFailedPrint,
  resetPrintDedupeCache,
  getLanPrinterStatus,
  kickLanCashDrawer,
} from '../../src/lib/commander/escposPrinter.js';
import {
  TOURNAMENT_RECEIPT_TEMPLATES,
  getReceiptLabels,
  buildBuyinReceiptHtml,
  buildBuyinThermalPayload,
  buildSampleTournamentReceipt,
  buildThermalReceiptsForJob,
  buildSeatChangeCardsHtml,
  printHtml,
  autoPrintReceipt,
} from '../../src/lib/commander/receiptTemplates.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function createStorageMock() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
}

function createMockStarTsp100UsbDevice({ productName = 'Star TSP100III (TSP143IIIU)', vendorId = 0x0519, productId = 0x0003 } = {}) {
  const transfers = [];
  const dev = {
    vendorId,
    productId,
    manufacturerName: 'Star Micronics',
    productName,
    opened: false,
    configuration: null,
    configurations: [
      {
        configurationValue: 1,
        interfaces: [
          {
            interfaceNumber: 0,
            alternates: [
              {
                alternateSetting: 0,
                interfaceClass: 7,
                endpoints: [
                  { endpointNumber: 1, direction: 'in', type: 'bulk' },
                  { endpointNumber: 2, direction: 'out', type: 'bulk' },
                ],
              },
            ],
          },
        ],
      },
    ],
    open: vi.fn(async () => { dev.opened = true; }),
    close: vi.fn(async () => { dev.opened = false; }),
    selectConfiguration: vi.fn(async (v) => { dev.configuration = dev.configurations.find((c) => c.configurationValue === v) || dev.configurations[0]; }),
    claimInterface: vi.fn(async () => {}),
    releaseInterface: vi.fn(async () => {}),
    transferOut: vi.fn(async (endpointNumber, data) => {
      const copy = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      transfers.push({ endpointNumber, bytes: new Uint8Array(copy) });
      return { status: 'ok', bytesWritten: copy.length };
    }),
    _transfers: transfers,
  };
  return dev;
}

describe('Star TSP100III WebUSB recognition & Star Graphic Mode encoder', () => {
  let origWindow;
  let origNavDesc;
  let origDocument;

  const setMockNavigator = (value) => {
    Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  };

  beforeEach(async () => {
    origWindow = globalThis.window;
    origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    origDocument = globalThis.document;
    globalThis.window = { localStorage: createStorageMock() };
    await disconnectThermalPrinter();
    setPrinterProtocolOverride('auto');
  });

  afterEach(async () => {
    await disconnectThermalPrinter();
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
    if (origNavDesc) Object.defineProperty(globalThis, 'navigator', origNavDesc);
    else delete globalThis.navigator;
    if (origDocument === undefined) delete globalThis.document;
    else globalThis.document = origDocument;
  });

  it('keeps club branding and the destination on both table-break copies', () => {
    const receipt = {
      venue_name: 'Example Cardroom',
      venue_logo_url: 'https://example.com/logo.png',
      player_name: 'Example Player',
      tournament_name: 'Sunday Main',
      from_table: 4,
      from_seat: 6,
      to_table: 12,
      to_seat: 3,
      chips: 25000,
    };
    const html = buildSeatChangeCardsHtml([receipt]);
    const cards = buildThermalReceiptsForJob({ job_type: 'table_break', payload: { receipts: [receipt] } });
    expect(html.match(/src="https:\/\/example.com\/logo.png"/g)).toHaveLength(2);
    expect(html.indexOf(receipt.venue_logo_url)).toBeLessThan(html.indexOf(receipt.venue_name));
    expect(cards.map((card) => card.footer[0])).toEqual(["Dealer's Copy", "Player's Copy"]);
    for (const card of cards) {
      expect(card.venueLogoUrl).toBe(receipt.venue_logo_url);
      expect(card.highlightBoxes).toEqual([{ label: 'Table', value: 12 }, { label: 'Seat', value: 3 }]);
      expect(card.lines).toContainEqual({ label: 'Chip Count', value: '25,000' });
    }
  });

  it('writes the logo raster before receipt text in Star and ESC/POS', () => {
    const logo = Uint8Array.from({ length: 48 }, () => 0xa5);
    const receipt = { venueName: 'Example Cardroom', paperWidth: '58mm' };
    const star = buildStarGraphicReceipt(receipt, [logo]);
    const escpos = buildEscPosReceipt(receipt, [logo]);
    expect(Array.from(star.slice(21, 72))).toEqual([0x62, 48, 0, ...logo]);
    expect(Array.from(escpos.slice(0, 58))).toEqual([0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 48, 0, 1, 0, ...logo]);
  });

  it('includes Star Micronics VID 0x0519, TSP100III PID 0x0003, and USB Printer Class 7 in USB_PRINTER_FILTERS', () => {
    expect(STAR_VENDOR_ID).toBe(0x0519);
    expect(USB_PRINTER_FILTERS).toEqual(
      expect.arrayContaining([
        { vendorId: 0x0519, productId: 0x0003 },
        { vendorId: 0x0519 },
        { classCode: 7 },
      ])
    );
  });

  it('identifies Star TSP100III (0x0519:0x0003) as Star Graphic Mode and Epson/generic as ESC/POS', () => {
    const tsp = identifyThermalPrinter({ vendorId: 0x0519, productId: 0x0003, productName: '' }, 'usb');
    expect(tsp.isStarTsp100).toBe(true);
    expect(tsp.name).toBe('Star TSP100III');
    expect(tsp.manufacturer).toBe('Star Micronics');
    expect(tsp.protocol).toBe('star-graphic');

    const tspNamed = identifyThermalPrinter({ vendorId: 0x0519, productId: 0x0017, productName: 'Star TSP143IIIU' }, 'usb');
    expect(tspNamed.isStarTsp100).toBe(true);
    expect(tspNamed.protocol).toBe('star-graphic');

    const epson = identifyThermalPrinter({ vendorId: 0x04b8, productId: 0x0202, productName: 'TM-T88V' }, 'usb');
    expect(epson.isStarTsp100).toBe(false);
    expect(epson.manufacturer).toBe('Epson');
    expect(epson.protocol).toBe('escpos');
  });

  it('buildStarGraphicReceipt emits spec-compliant Star Raster header, 72-byte dot rows, EOT partial cut, and quit sequence', () => {
    const bytes = buildStarGraphicReceipt({
      venueName: 'Smarter Poker Club',
      title: 'TOURNAMENT BUY-IN RECEIPT',
      highlightBoxes: [
        { label: 'Table', value: '4' },
        { label: 'Seat', value: '7' },
      ],
      lines: [
        { label: 'Player', value: 'ALEXANDER ACE' },
        { label: 'Buy-In', value: '$150.00' },
      ],
      total: '$175.00',
      footer: ['CUSTOMER COPY', 'Smarter.Poker'],
    });

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBeGreaterThan(2000);

    // Header: ESC * r R (init), ESC * r A (enter), ESC * r P 0 NUL, ESC * r E 13 NUL
    const expectedHeader = [
      0x1b, 0x2a, 0x72, 0x52,
      0x1b, 0x2a, 0x72, 0x41,
      0x1b, 0x2a, 0x72, 0x50, 0x30, 0x00,
      0x1b, 0x2a, 0x72, 0x45, 0x31, 0x33, 0x00,
    ];
    expect(Array.from(bytes.slice(0, expectedHeader.length))).toEqual(expectedHeader);

    // First raster data row starts with 'b' (0x62), nL=72 (0x48), nH=0 (0x00)
    expect(bytes[expectedHeader.length]).toBe(0x62);
    expect(bytes[expectedHeader.length + 1]).toBe(0x48);
    expect(bytes[expectedHeader.length + 2]).toBe(0x00);

    // Non-blank ink dots exist in the raster payload
    const rasterBody = bytes.slice(expectedHeader.length, bytes.length - 7);
    expect(rasterBody.some((b, idx) => (idx % 75) >= 3 && b !== 0)).toBe(true);

    // Trailer: ESC FF EOT (partial cut) + ESC * r B (quit raster mode)
    const expectedTrailer = [0x1b, 0x0c, 0x04, 0x1b, 0x2a, 0x72, 0x42];
    expect(Array.from(bytes.slice(bytes.length - expectedTrailer.length))).toEqual(expectedTrailer);
  });

  it('connects Star TSP100III via WebUSB, auto-translates receipts to Star Graphic Mode, and silently reconnects', async () => {
    const dev = createMockStarTsp100UsbDevice();
    const requestDevice = vi.fn(async () => dev);
    const getDevices = vi.fn(async () => [dev]);
    setMockNavigator({
      usb: {
        requestDevice,
        getDevices,
        addEventListener: vi.fn(),
      },
    });

    const conn = await connectThermalPrinter();
    expect(conn.connected).toBe(true);
    expect(conn.transport).toBe('usb');
    expect(conn.protocol).toBe('star-graphic');
    expect(conn.printer.name).toContain('TSP100III');
    expect(requestDevice).toHaveBeenCalledWith({ filters: USB_PRINTER_FILTERS });
    expect(dev.open).toHaveBeenCalledTimes(1);
    expect(dev.claimInterface).toHaveBeenCalledWith(0);
    expect(isThermalPrinterConnected()).toBe(true);
    expect(getConnectedPrinterInfo().protocol).toBe('star-graphic');

    // Even callers passing buildEscPosReceipt(cfg) get Star Graphic Mode bytes on TSP100III!
    const escBytes = buildEscPosReceipt({
      venueName: 'Club Commander',
      title: 'TOURNAMENT BUY-IN RECEIPT',
      lines: [{ label: 'Player', value: 'Sam Player' }],
      total: '$100.00',
    });
    const res = await printEscPosReceipt(escBytes);
    expect(res.printed).toBe(true);
    expect(res.transport).toBe('usb');
    expect(res.protocol).toBe('star-graphic');
    expect(dev._transfers.length).toBeGreaterThan(0);

    // Reassemble chunked transferOut bytes and verify Star Graphic Mode header + cut trailer
    const totalLen = dev._transfers.reduce((s, t) => s + t.bytes.length, 0);
    const full = new Uint8Array(totalLen);
    let pos = 0;
    for (const t of dev._transfers) {
      expect(t.endpointNumber).toBe(2);
      expect(t.bytes.length).toBeLessThanOrEqual(4096);
      full.set(t.bytes, pos);
      pos += t.bytes.length;
    }
    expect(Array.from(full.slice(0, 4))).toEqual([0x1b, 0x2a, 0x72, 0x52]);
    expect(Array.from(full.slice(full.length - 7))).toEqual([0x1b, 0x0c, 0x04, 0x1b, 0x2a, 0x72, 0x42]);

    // Disconnect and prove tryReconnectThermalPrinter silently reconnects via getDevices()
    await disconnectThermalPrinter();
    expect(isThermalPrinterConnected()).toBe(false);
    const reconn = await tryReconnectThermalPrinter();
    expect(reconn.connected).toBe(true);
    expect(reconn.printer.isStarTsp100).toBe(true);
    expect(requestDevice).toHaveBeenCalledTimes(1); // NEVER re-prompted
  });

  it('defaults Silent Auto-Print ON unless explicitly turned off', () => {
    expect(isSilentAutoPrintEnabled()).toBe(true);
    setSilentAutoPrintEnabled(false);
    expect(isSilentAutoPrintEnabled()).toBe(false);
    expect(globalThis.window.localStorage.getItem(SILENT_AUTOPRINT_KEY)).toBe('false');
    setSilentAutoPrintEnabled(true);
    expect(isSilentAutoPrintEnabled()).toBe(true);
  });

  it('printReceiptsDirect prints multi-copy tournament buy-in receipts sequentially with one cut per copy', async () => {
    const dev = createMockStarTsp100UsbDevice();
    setMockNavigator({
      usb: {
        requestDevice: vi.fn(async () => dev),
        getDevices: vi.fn(async () => [dev]),
        addEventListener: vi.fn(),
      },
    });
    const job = {
      job_type: 'buyin',
      payload: {
        receipts: [
          { copyLabel: 'PLAYER COPY', player_name: 'Alice', tournament_name: 'Nightly NLH', buyin_amount: 100, buyin_fee: 20, table_number: 2, seat_number: 5 },
          { copyLabel: 'DEALER COPY', player_name: 'Alice', tournament_name: 'Nightly NLH', buyin_amount: 100, buyin_fee: 20, table_number: 2, seat_number: 5 },
          { copyLabel: 'CASHIER COPY', player_name: 'Alice', tournament_name: 'Nightly NLH', buyin_amount: 100, buyin_fee: 20, table_number: 2, seat_number: 5 },
        ],
      },
    };
    const payloads = buildThermalReceiptsForJob(job, { venueName: 'Club Commander' });
    expect(payloads).toHaveLength(3);
    expect(payloads[0].highlightBoxes).toEqual([
      { label: 'Table', value: 2 },
      { label: 'Seat', value: 5 },
    ]);

    const res = await printReceiptsDirect(payloads);
    expect(res.printed).toBe(true);
    expect(res.count).toBe(3);
    expect(res.protocol).toBe('star-graphic');
  });

  it('autoPrintReceipt dispatches direct Star TSP100III first and falls back to hidden-iframe browser print without window.open', async () => {
    vi.useFakeTimers();
    try {
      const printSpy = vi.fn();
      const focusSpy = vi.fn();
      const removeSpy = vi.fn();
      const docWrite = vi.fn();
      const docOpen = vi.fn();
      const docClose = vi.fn();
      const openPopupSpy = vi.fn();
      globalThis.window.open = openPopupSpy;
      setMockNavigator({});
      globalThis.document = {
        body: { appendChild: vi.fn() },
        createElement: vi.fn(() => ({
          style: {},
          setAttribute: vi.fn(),
          remove: removeSpy,
          contentWindow: {
            print: printSpy,
            focus: focusSpy,
            addEventListener: vi.fn(),
          },
          contentDocument: {
            open: docOpen,
            write: docWrite,
            close: docClose,
            title: '',
          },
        })),
      };

      const res = await autoPrintReceipt({
        html: '<!DOCTYPE html><html><body><div>Receipt</div></body></html>',
        thermalReceipts: [{ venueName: 'Club', title: 'Receipt', lines: ['Test'] }],
        title: 'Receipt',
      });
      expect(res.printed).toBe(true);
      expect(res.method).toBe('browser');
      expect(openPopupSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(200);
      expect(focusSpy).toHaveBeenCalledTimes(1);
      expect(printSpy).toHaveBeenCalledTimes(1);

      // Sync printHtml also routes via hidden iframe
      expect(printHtml('<html><body>Ok</body></html>', { title: 'Test' })).toBe(true);
      expect(openPopupSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-discovers router Star TSP100III (TSP143IIILAN) via Desktop bridge, prints Star Graphic Mode bytes to TCP 9100, and reconnects silently', async () => {
    const rawWrites = [];
    const discoveredPrinter = {
      host: '192.168.1.50',
      port: 9100,
      transport: 'lan',
      name: 'Star TSP100III (TSP143IIILAN)',
      manufacturer: 'Star Micronics',
      model: 'TSP143IIILAN',
      protocol: 'star-graphic',
      isStarTsp100: true,
      isThermalReceiptPrinter: true,
    };
    const discover = vi.fn(async () => ({
      ok: true,
      printers: [discoveredPrinter],
      scannedSubnets: ['192.168.1.0/24'],
      durationMs: 42,
    }));
    const probe = vi.fn(async (host, port) => ({
      ok: true,
      reachable: true,
      printer: { ...discoveredPrinter, host, port },
    }));
    const printRaw = vi.fn(async (host, port, bytes) => {
      rawWrites.push({ host, port, bytes: new Uint8Array(bytes) });
      return { ok: true, printed: true, bytesWritten: bytes.length, host, port };
    });
    globalThis.window.clubCommanderLanPrinter = { discover, probe, printRaw };
    setMockNavigator({});

    expect(isDesktopLanPrintingAvailable()).toBe(true);

    // First auto-reconnect discovers the router Star TSP100III automatically with zero user clicks
    const first = await tryReconnectThermalPrinter();
    expect(first.connected).toBe(true);
    expect(first.transport).toBe('lan');
    expect(first.protocol).toBe('star-graphic');
    expect(first.host).toBe('192.168.1.50');
    expect(first.port).toBe(9100);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(getSavedLanPrinter()?.host).toBe('192.168.1.50');
    expect(globalThis.window.localStorage.getItem(LAN_PRINTER_STORAGE_KEY)).toContain('192.168.1.50');

    // autoPrintReceipt routes directly to TCP 9100 in Star Graphic Mode without touching browser print
    const printRes = await autoPrintReceipt({
      html: '<html><body>Fallback</body></html>',
      thermalReceipts: [
        {
          venueName: 'Club Commander',
          title: 'TOURNAMENT BUY-IN RECEIPT',
          highlightBoxes: [{ label: 'Table', value: 1 }, { label: 'Seat', value: 9 }],
          lines: [{ label: 'Player', value: 'Router Player' }],
          total: '$200.00',
        },
      ],
      title: 'Tournament Receipt',
    });
    expect(printRes.printed).toBe(true);
    expect(printRes.method).toBe('direct');
    expect(rawWrites).toHaveLength(1);
    expect(rawWrites[0].host).toBe('192.168.1.50');
    expect(rawWrites[0].port).toBe(9100);
    expect(Array.from(rawWrites[0].bytes.slice(0, 4))).toEqual([0x1b, 0x2a, 0x72, 0x52]);
    expect(Array.from(rawWrites[0].bytes.slice(-7))).toEqual([0x1b, 0x0c, 0x04, 0x1b, 0x2a, 0x72, 0x42]);

    // Disconnect without forgetting -> reconnects via saved IP probe without re-scanning whole subnet
    await disconnectThermalPrinter();
    expect(isThermalPrinterConnected()).toBe(false);
    const second = await tryReconnectThermalPrinter();
    expect(second.connected).toBe(true);
    expect(probe).toHaveBeenCalledWith('192.168.1.50', 9100);
    expect(discover).toHaveBeenCalledTimes(1);

    // Explicit forgetLan clears saved IP and does not immediately auto-reattach
    await disconnectThermalPrinter({ forgetLan: true });
    expect(getSavedLanPrinter()).toBeNull();
    const afterForget = await tryReconnectThermalPrinter();
    expect(afterForget.connected).toBe(false);

    // Manual IP connection validates port range and connects cleanly
    const badPort = await connectLanPrinter({ host: '192.168.1.50', port: 80 });
    expect(badPort.connected).toBe(false);
    const manual = await connectLanPrinter({ host: '192.168.1.77', port: 9100 });
    expect(manual.connected).toBe(true);
    expect(manual.host).toBe('192.168.1.77');
    expect(manual.protocol).toBe('star-graphic');

    const scanRes = await discoverLanPrinters();
    expect(scanRes.ok).toBe(true);
    expect(scanRes.printers[0].host).toBe('192.168.1.50');
    clearSavedLanPrinter();
    expect(getSavedLanPrinter()).toBeNull();
  });

  it('connectThermalPrinter auto-uses Router/LAN discovery inside Desktop (skipping office printers) and autoPrintReceipt uses zero-dialog printSilent fallback', async () => {
    const discover = vi.fn(async () => ({
      ok: true,
      printers: [
        {
          host: '192.168.0.210',
          port: 9100,
          name: 'Brother QL-820NWB',
          manufacturer: 'Brother',
          protocol: 'escpos',
          isStarTsp100: false,
          isThermalReceiptPrinter: false,
        },
        {
          host: '192.168.0.88',
          port: 9100,
          name: 'Star TSP100III (TSP143IIILAN)',
          manufacturer: 'Star Micronics',
          protocol: 'star-graphic',
          isStarTsp100: true,
          isThermalReceiptPrinter: true,
        },
      ],
      scannedSubnets: ['192.168.0.0/24', '10.1.10.0/24'],
      durationMs: 31,
    }));
    const probe = vi.fn(async (host, port) => ({
      ok: true,
      reachable: true,
      printer: { host, port, name: 'Star TSP100III (TSP143IIILAN)', protocol: 'star-graphic', isStarTsp100: true, isThermalReceiptPrinter: true },
    }));
    const printRaw = vi.fn(async () => ({ ok: true, printed: true, bytesWritten: 4000 }));
    const listSystemPrinters = vi.fn(async () => ({
      ok: true,
      printers: [
        { name: 'Star_TSP143III', displayName: 'Star TSP100III', isDefault: false, isStarTsp100: true, isThermalReceiptPrinter: true },
        { name: 'Brother_QL_820NWB', displayName: 'Brother QL-820NWB', isDefault: true, isStarTsp100: false, isThermalReceiptPrinter: false },
      ],
    }));
    const printSilent = vi.fn(async (html, deviceName) => ({
      ok: true,
      printed: true,
      deviceName: deviceName || '',
    }));
    globalThis.window.clubCommanderLanPrinter = { discover, probe, printRaw, listSystemPrinters, printSilent };
    setMockNavigator({});

    expect(isDesktopSilentPrintAvailable()).toBe(true);

    // Calling connectThermalPrinter() with no args (as Cashier/Kiosk/Members/PrintStation do) picks Star LAN over Brother!
    const conn = await connectThermalPrinter({ extraSubnets: ['10.1.10'] });
    expect(conn.connected).toBe(true);
    expect(conn.transport).toBe('lan');
    expect(conn.host).toBe('192.168.0.88');
    expect(conn.protocol).toBe('star-graphic');
    expect(discover).toHaveBeenCalledWith({ extraSubnets: ['10.1.10'] });

    // Disconnect & forget LAN -> HTML-only autoPrintReceipt (e.g. QR Member Card / W-2G) uses Desktop zero-dialog printSilent targeting Star OS printer!
    await disconnectThermalPrinter({ forgetLan: true });
    const osList = await listDesktopSystemPrinters();
    expect(osList.printers).toHaveLength(2);
    const silentRes = await autoPrintReceipt({
      html: '<!DOCTYPE html><html><body><div>QR Member Card</div></body></html>',
      thermalReceipts: [],
      title: 'Member Club Card',
    });
    expect(silentRes.printed).toBe(true);
    expect(silentRes.method).toBe('desktop-silent');
    expect(silentRes.deviceName).toBe('Star_TSP143III');
    expect(printSilent).toHaveBeenCalledWith(
      '<!DOCTYPE html><html><body><div>QR Member Card</div></body></html>',
      'Star_TSP143III'
    );

    // Saved system printer override persists and is honored
    setSavedSystemPrinter('Brother_QL_820NWB');
    expect(getSavedSystemPrinter()).toBe('Brother_QL_820NWB');
    expect(globalThis.window.localStorage.getItem(SYSTEM_PRINTER_STORAGE_KEY)).toBe('Brother_QL_820NWB');
    const overrideRes = await printHtmlSilentlyViaDesktop('<html><body>Override</body></html>');
    expect(overrideRes.printed).toBe(true);
    expect(overrideRes.deviceName).toBe('Brother_QL_820NWB');
    setSavedSystemPrinter('');
    expect(getSavedSystemPrinter()).toBe('');
  });

  it('connects regular web browsers to the localhost Companion Print Bridge (127.0.0.1:18100), refuses non-thermal Brother default auto-hijack, and strictly excludes E-Seek M280v2 ID scanners from WebUSB/WebSerial', async () => {
    delete globalThis.window.clubCommanderLanPrinter;
    delete globalThis.window.clubCommanderDesktop;
    resetLocalPrintBridgeState();

    // 1. E-Seek M280v2 ID scanner (VID 0x28A6 / M280V2) must NEVER be attached as a thermal printer
    const fakeM280 = {
      vendorId: 0x28a6,
      productId: 0x0282,
      manufacturerName: 'E-Seek',
      productName: 'M280V2',
      opened: false,
      configurations: [{ configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 0xff, endpoints: [{ direction: 'in', type: 'bulk', endpointNumber: 6 }] }] }] }],
      open: vi.fn(async () => {}),
      claimInterface: vi.fn(async () => {}),
    };
    expect(EXCLUDED_USB_VENDOR_IDS).toContain(0x28a6);
    expect(isExcludedNonPrinterUsbDevice(fakeM280)).toBe(true);
    expect(isThermalPrinterUsbDevice(fakeM280)).toBe(false);
    expect(isThermalPrinterUsbDevice({ vendorId: STAR_VENDOR_ID, productId: 0x0003, productName: 'TSP143IIIU' })).toBe(true);

    // Pre-populate stale M280V2 entry in localStorage and verify reconnect ignores it AND skips fakeM280
    globalThis.window.localStorage.setItem('commander_thermal_printer_info', JSON.stringify({ name: 'M280V2', vendorId: 0x28a6, productId: 0x0282, transport: 'usb', protocol: 'escpos' }));
    setMockNavigator({
      usb: {
        getDevices: vi.fn(async () => [fakeM280]),
        addEventListener: vi.fn(),
      },
      serial: {
        getPorts: vi.fn(async () => [{ getInfo: () => ({ usbVendorId: 0x28a6, usbProductId: 0x0282 }), open: vi.fn() }]),
      },
    });

    // Mock localhost companion bridge at 127.0.0.1:18100 (regular Chrome/Safari browser with NO Electron preload!)
    const fetchCalls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      fetchCalls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      const u = String(url);
      if (u === `${LOCAL_PRINT_BRIDGE_URL}/health`) {
        return { ok: true, status: 200, json: async () => ({ ok: true, service: 'club-commander-print-bridge', version: '1.1.5' }) };
      }
      if (u === `${LOCAL_PRINT_BRIDGE_URL}/discover`) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            printers: [{ host: '192.168.0.55', port: 9100, name: 'Star TSP100III (TSP143IIILAN)', protocol: 'star-graphic', isStarTsp100: true, isThermalReceiptPrinter: true }],
            scannedSubnets: ['192.168.0.0/24'],
          }),
        };
      }
      if (u === `${LOCAL_PRINT_BRIDGE_URL}/print-raw`) {
        return { ok: true, status: 200, json: async () => ({ ok: true, printed: true, bytesSent: 4200, host: '192.168.0.55', port: 9100 }) };
      }
      if (u === `${LOCAL_PRINT_BRIDGE_URL}/system-printers`) {
        // Only Brother QL-820NWB (non-thermal default!) is installed in OS CUPS
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            printers: [
              { name: 'Brother_QL_820NWB', displayName: 'Brother QL-820NWB', isDefault: true, isStarTsp100: false, isThermalReceiptPrinter: false },
            ],
          }),
        };
      }
      if (u === `${LOCAL_PRINT_BRIDGE_URL}/print-silent`) {
        const parsed = init.body ? JSON.parse(init.body) : {};
        return { ok: true, status: 200, json: async () => ({ ok: true, printed: true, deviceName: parsed.deviceName || '' }) };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    });

    try {
      const probe = await probeLocalPrintBridge({ force: true });
      expect(probe.available).toBe(true);
      expect(probe.mode).toBe('http');
      expect(isDesktopLanPrintingAvailable()).toBe(true);
      expect(isDesktopSilentPrintAvailable()).toBe(true);

      // Auto-reconnect discovers Star TSP100III over 127.0.0.1:18100 and NEVER opens M280V2
      const reconnected = await tryReconnectThermalPrinter();
      expect(reconnected.connected).toBe(true);
      expect(reconnected.transport).toBe('lan');
      expect(reconnected.host).toBe('192.168.0.55');
      expect(fakeM280.open).not.toHaveBeenCalled();

      // Printing sends base64 Star Graphic Mode bytes to 127.0.0.1:18100/print-raw
      const printRes = await autoPrintReceipt({
        html: '<html><body>Test</body></html>',
        thermalReceipts: [{ venueName: 'Club Commander', title: 'TEST SLIP', lines: ['Browser Bridge OK'] }],
        title: 'Test Slip',
      });
      expect(printRes.printed).toBe(true);
      expect(printRes.method).toBe('direct');
      const rawCall = fetchCalls.find((c) => c.url === `${LOCAL_PRINT_BRIDGE_URL}/print-raw`);
      expect(rawCall).toBeTruthy();
      expect(rawCall.body.host).toBe('192.168.0.55');
      expect(rawCall.body.bytesBase64).toBeTruthy();
      const decoded = Buffer.from(rawCall.body.bytesBase64, 'base64');
      expect(Array.from(decoded.slice(0, 4))).toEqual([0x1b, 0x2a, 0x72, 0x52]);

      // In Auto mode when ONLY Brother QL-820NWB is in OS printers, printHtmlSilentlyViaDesktop
      // MUST refuse to hijack the Brother label printer!
      await disconnectThermalPrinter({ forgetLan: true });
      setSavedSystemPrinter('');
      const autoSkipped = await printHtmlSilentlyViaDesktop('<html><body>Receipt</body></html>');
      expect(autoSkipped.printed).toBe(false);
      expect(autoSkipped.skippedNonThermalDefault).toBe(true);
      expect(fetchCalls.filter((c) => c.url === `${LOCAL_PRINT_BRIDGE_URL}/print-silent`)).toHaveLength(0);
    } finally {
      globalThis.fetch = origFetch;
      resetLocalPrintBridgeState();
    }
  });
});

describe('Source contracts: Members framed-box click & Universal Auto-Print Standard', () => {
  it('pages/commander/members.js opens /commander/members/[id] when clicking anywhere in desktop row or mobile card', () => {
    const src = read('pages/commander/members.js');
    expect(src).toContain('const openMemberProfile = useCallback');
    expect(src).toContain('router.push(`/commander/members/${m.id}`)');
    expect(src).toContain('data-member-row={m.id}');
    expect(src).toContain('data-member-card={m.id}');
    expect(src).toContain('onClick={() => openMemberProfile(m)}');
    // Table cells must not hijack clicks away from the member data page
    expect(src).not.toContain('router.push(`/commander/cashier?action=membership');
    expect(src).not.toContain('router.push(`/commander/comps?member=');
    expect(src).not.toContain('onClick={event => openMemberDetail(m, event.currentTarget)}');
  });

  it('pages/commander/print-station.js defaults Auto Print and Silent Auto-Print ON and supports Star TSP100III', () => {
    const src = read('pages/commander/print-station.js');
    expect(src).toContain('const [autoPrint, setAutoPrint] = useState(true);');
    expect(src).toContain('const [silentAutoPrint, setSilentAutoPrint] = useState(true);');
    expect(src).toContain("savedAuto !== 'off'");
    expect(src).toContain('tryReconnectThermalPrinter');
    expect(src).toContain('buildThermalReceiptsForJob');
    expect(src).toContain('printReceiptsDirect');
    expect(src).toContain('discoverLanPrinters');
    expect(src).toContain('connectLanPrinter');
    expect(src).toContain('scan-lan-printers-btn');
    expect(src).toContain('lan-printer-ip-input');
    expect(src).toContain('Star TSP100III');
  });

  it('every receipt-producing Commander screen routes through universal autoPrintReceipt / autoPrintThermalReceipt / autoPrintSeatChangeCards', () => {
    expect(read('pages/commander/td/[tournamentId]/register.js')).toContain('autoPrintReceipt');
    expect(read('pages/commander/td/[tournamentId]/players.js')).toContain('autoPrintReceipt');
    expect(read('pages/commander/td/[tournamentId]/players.js')).toContain('autoPrintSeatChangeCards');
    expect(read('pages/commander/td/[tournamentId]/results.js')).toContain('autoPrintReceipt');
    expect(read('pages/commander/td/[tournamentId]/reports.js')).toContain('autoPrintReceipt');
    expect(read('pages/commander/td/[tournamentId]/color-up.js')).toContain('autoPrintReceipt');
    expect(read('src/components/commander/tournaments/PayoutPaySheet.jsx')).toContain('autoPrintReceipt');
    expect(read('src/components/commander/tournaments/CagePayoutsCard.jsx')).toContain('autoPrintReceipt');
    expect(read('pages/commander/cashier.js')).toContain('autoPrintThermalReceipt');
    expect(read('src/components/commander/cashier/ThermalReceiptModal.jsx')).toContain('autoPrintThermalReceipt');
    expect(read('pages/commander/comps.js')).toContain('autoPrintReceipt');
    expect(read('pages/commander/time-billing.js')).toContain('autoPrintReceipt');
    expect(read('pages/commander/kiosk.js')).toContain('autoPrintReceipt');
    expect(read('pages/commander/kiosk.js')).toContain('forceDirect: true');
    expect(read('src/components/commander/kiosk/KioskCompRedemptionPanel.jsx')).toContain('autoPrintReceipt');
    expect(read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx')).toContain('buildBuyinThermalPayload');
    expect(read('src/components/commander/td/TdQrActionBar.jsx')).toContain('buildBuyinThermalPayload');
    expect(read('pages/commander/print-station.js')).toContain('PrintStationPosControls');
    expect(read('pages/commander/downloads.js')).toContain('downloads-print-bridge-badge');
  });
});

describe('Phase 5: 3 Standard Casino Tournament Templates & Full Casino POS Printing Suite', () => {
  let prevWindow;
  let prevNavigator;

  beforeEach(async () => {
    prevWindow = globalThis.window;
    prevNavigator = globalThis.navigator;
    globalThis.window = { localStorage: createStorageMock() };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: { userAgent: 'Mozilla/5.0' },
    });
    resetLocalPrintBridgeState();
    resetPrintDedupeCache();
    await disconnectThermalPrinter({ forgetLan: true });
  });

  afterEach(async () => {
    await disconnectThermalPrinter({ forgetLan: true });
    resetLocalPrintBridgeState();
    resetPrintDedupeCache();
    globalThis.window = prevWindow;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: prevNavigator,
    });
  });

  it('renders all 3 selectable standard casino tournament buy-in templates (HTML + 80mm/58mm Star Graphic Mode) and bilingual ES labels', () => {
    expect(TOURNAMENT_RECEIPT_TEMPLATES.map((t) => t.id)).toEqual([
      'classic-casino',
      'championship-mspt',
      'modern-high-contrast',
    ]);

    const potawatomi = {
      venue_name: 'POTAWATOMI HOTEL & CASINO',
      venue_city: 'Milwaukee',
      venue_state: 'WI',
      tournament_name: 'MSPT $265 Milestone Satellite',
      scheduled_start: '2026-05-01T20:00:00.000Z',
      player_name: 'Daniel B (Daniel Bekavac Jr)',
      member_number: '1039684',
      buyin_amount: 222,
      buyin_fee: 33,
      dealer_addon: 10,
      table_number: '51',
      seat_number: '3',
      staff_name: 'C Everson',
      receipt_num: '88',
      starting_chips: 20000,
    };

    const classicHtml = buildBuyinReceiptHtml(potawatomi, 'CUSTOMER COPY', { templateId: 'classic-casino' });
    expect(classicHtml).toContain('data-receipt-template="classic-casino"');
    expect(classicHtml).toContain('POTAWATOMI HOTEL &amp; CASINO');
    expect(classicHtml).toContain('Dealer Add On:');
    expect(classicHtml).toContain('$ 10.00');
    expect(classicHtml).toContain('Total Buy In Amount:');
    expect(classicHtml).toContain('$ 265.00');
    expect(classicHtml).toContain('51');
    expect(classicHtml).toContain('CUSTOMER COPY');

    const firekeepers = {
      venue_name: 'FIREKEEPERS CASINO HOTEL',
      venue_city: 'Battle Creek',
      venue_state: 'MI',
      tournament_name: '2025 October MSPT Main Event',
      flight_name: 'Day 1 Flights',
      scheduled_start: '2025-10-09T17:00:00.000Z',
      player_name: 'Daniel Bekavac',
      member_number: '964959',
      entry_number: '471',
      buyin_amount: 970,
      dealer_addon: 40,
      buyin_fee: 100,
      buyin_method: 'CHIPS',
      is_alternate: true,
      alternate_number: '162',
      staff_name: '10921',
    };

    const msptHtml = buildBuyinReceiptHtml(firekeepers, 'CUSTOMER COPY', { templateId: 'championship-mspt' });
    expect(msptHtml).toContain('data-receipt-template="championship-mspt"');
    expect(msptHtml).toContain('Day 1 Flights');
    expect(msptHtml).toContain('Entry Number:');
    expect(msptHtml).toContain('471');
    expect(msptHtml).toContain('House Fee:');
    expect(msptHtml).toContain('Buy In Method:');
    expect(msptHtml).toContain('CHIPS');
    expect(msptHtml).toContain('Alternate');
    expect(msptHtml).toContain('162');
    expect(msptHtml).toContain('image or likeness');
    expect(msptHtml).toContain('Floor / Player Initials');

    const proHtml = buildBuyinReceiptHtml(
      { ...potawatomi, verification_url: '/commander/verify-receipt?t=v1.abc.def' },
      'CUSTOMER COPY',
      { templateId: 'modern-high-contrast', isReprint: true }
    );
    expect(proHtml).toContain('data-receipt-template="modern-high-contrast"');
    expect(proHtml).toContain('*** REPRINT ***');
    expect(proHtml).toContain('20,000');
    expect(proHtml).toContain('/commander/verify-receipt?t=v1.abc.def');

    // Bilingual Spanish labels & 58mm narrow roll support
    const esLabels = getReceiptLabels('es');
    expect(esLabels.receiptTitle).toBe('RECIBO DE INSCRIPCIÓN');
    const esHtml = buildBuyinReceiptHtml(potawatomi, 'CUSTOMER COPY', {
      templateId: 'classic-casino',
      paperWidth: '58mm',
      lang: 'es',
    });
    expect(esHtml).toContain('size: 58mm auto');
    expect(esHtml).toContain('RECIBO DE INSCRIPCIÓN');
    expect(esHtml).toContain('COPIA DEL CLIENTE');

    // Star Graphic Mode rasterizer encodes 80mm (72 bytes/row) and 58mm (48 bytes/row) cleanly for all 3 templates
    for (const tpl of TOURNAMENT_RECEIPT_TEMPLATES) {
      const sample = buildSampleTournamentReceipt({ venueName: 'Club Commander', templateId: tpl.id });
      const payload80 = buildBuyinThermalPayload(sample, 'CUSTOMER COPY', { templateId: tpl.id, paperWidth: '80mm' });
      const bytes80 = buildStarGraphicReceipt(payload80);
      expect(Array.from(bytes80.slice(0, 4))).toEqual([0x1b, 0x2a, 0x72, 0x52]);
      expect(Array.from(bytes80.slice(-7))).toEqual([0x1b, 0x0c, 0x04, 0x1b, 0x2a, 0x72, 0x42]);
      // Raster row command 'b' 72 0 (0x62 0x48 0x00) for 80mm
      const has72ByteRow = bytes80.some((v, idx) => v === 0x62 && bytes80[idx + 1] === 72 && bytes80[idx + 2] === 0);
      expect(has72ByteRow).toBe(true);

      const payload58 = buildBuyinThermalPayload(sample, 'CUSTOMER COPY', { templateId: tpl.id, paperWidth: '58mm', density: 'extra-dark' });
      const bytes58 = buildStarGraphicReceipt(payload58);
      const has48ByteRow = bytes58.some((v, idx) => v === 0x62 && bytes58[idx + 1] === 48 && bytes58[idx + 2] === 0);
      expect(has48ByteRow).toBe(true);
    }
  });

  it('persists template & POS settings, suppresses 5s duplicates (bypassing on Reprint), routes desk printers, kicks drawer on Cashier only, auto-heals mid-shift DHCP IP, and logs audit history', async () => {
    setTournamentReceiptTemplate('championship-mspt');
    expect(getTournamentReceiptTemplate()).toBe('championship-mspt');

    setPosPrintSettings({
      paperWidth: '80mm',
      density: 'dark',
      dualCopyCashier: true,
      cashDrawerKickCashier: true,
      rolePrinters: { cage: '192.168.0.81', tournament: '', floor: '' },
    });
    expect(getPosPrintSettings().rolePrinters.cage).toBe('192.168.0.81');
    clearPrintHistory();
    resetPrintDedupeCache();

    const rawCalls = [];
    let failFirstPrimaryHost = true;
    const statusCalls = [];
    const drawerCalls = [];

    window.clubCommanderLanPrinter = {
      discover: vi.fn(async (opts) => ({
        ok: true,
        fastPath: Boolean(opts?.fastStarOnly),
        printers: [
          {
            host: '192.168.0.95',
            port: 9100,
            name: 'Star TSP100III (TSP143IIIW)',
            manufacturer: 'Star Micronics',
            model: 'TSP143IIIW',
            protocol: 'star-graphic',
            isStarTsp100: true,
            isThermalReceiptPrinter: true,
          },
        ],
      })),
      probe: vi.fn(async (host, port = 9100) => ({
        ok: true,
        reachable: true,
        printer: { host, port, name: 'Star TSP100III', protocol: 'star-graphic', isStarTsp100: true },
      })),
      status: vi.fn(async (host, port = 9100) => {
        statusCalls.push({ host, port });
        return { ok: true, online: true, statusSupported: true, coverOpen: false, paperOut: false, paperLow: true, cutterError: false };
      }),
      kickDrawer: vi.fn(async (host, port = 9100) => {
        drawerCalls.push({ host, port });
        return { ok: true, kicked: true, host, port };
      }),
      printRaw: vi.fn(async (host, port, bytes, opts) => {
        rawCalls.push({ host, port, len: bytes.length, openDrawer: Boolean(opts?.openDrawer) });
        if (host === '192.168.0.80' && failFirstPrimaryHost) {
          failFirstPrimaryHost = false;
          return { ok: false, printed: false, error: 'ETIMEDOUT' };
        }
        return { ok: true, printed: true, bytesWritten: bytes.length, host, port };
      }),
    };

    try {
      // Connect primary Star at old IP 192.168.0.80
      await connectLanPrinter({ host: '192.168.0.80', port: 9100 });

      // 1. Live Star ASB status check
      const st = await getLanPrinterStatus();
      expect(st.online).toBe(true);
      expect(st.paperLow).toBe(true);
      expect(statusCalls[0].host).toBe('192.168.0.80');

      // 2. Cashier receipt routes to Cage desk IP (192.168.0.81), expands to 2 copies (dualCopyCashier), and kicks drawer ONLY on final copy!
      const cageRes = await autoPrintReceipt({
        thermalReceipts: [{ venueName: 'Club', title: 'CASHIER RECEIPT', lines: ['Buy-In $300'], total: '$300.00' }],
        title: 'Cashier Buy-In',
        role: 'cage',
        receiptKind: 'cashier',
        dedupeKey: 'cage-tx-1',
      });
      expect(cageRes.printed).toBe(true);
      expect(rawCalls).toHaveLength(2);
      expect(rawCalls[0]).toMatchObject({ host: '192.168.0.81', openDrawer: false });
      expect(rawCalls[1]).toMatchObject({ host: '192.168.0.81', openDrawer: true });

      // 3. Duplicate within 5s is suppressed; explicit Reprint bypasses dedupe!
      const dupRes = await autoPrintReceipt({
        thermalReceipts: [{ venueName: 'Club', title: 'CASHIER RECEIPT', lines: ['Buy-In $300'] }],
        title: 'Cashier Buy-In',
        role: 'cage',
        dedupeKey: 'cage-tx-1',
      });
      expect(dupRes.deduplicated).toBe(true);
      expect(rawCalls).toHaveLength(2);

      const reprintRes = await autoPrintReceipt({
        thermalReceipts: [{ venueName: 'Club', title: 'CASHIER RECEIPT', lines: ['Buy-In $300'] }],
        title: 'Cashier Buy-In',
        role: 'cage',
        dedupeKey: 'cage-tx-1',
        isReprint: true,
      });
      expect(reprintRes.printed).toBe(true);
      expect(rawCalls).toHaveLength(3);

      // 4. Mid-shift DHCP IP auto-heal: tournament print targets primary 192.168.0.80 -> fails once -> fastStarOnly discovers 192.168.0.95 -> succeeds without drawer kick!
      const tournRes = await autoPrintReceipt({
        thermalReceipts: [buildBuyinThermalPayload(buildSampleTournamentReceipt(), 'CUSTOMER COPY')],
        title: 'Tournament Buy-In',
        role: 'tournament',
        receiptKind: 'buyin',
      });
      expect(tournRes.printed).toBe(true);
      expect(tournRes.dhcpAutoHealed).toBe(true);
      expect(getSavedLanPrinter()?.host).toBe('192.168.0.95');
      expect(rawCalls.at(-1)).toMatchObject({ host: '192.168.0.95', openDrawer: false });

      // 5. Audit history recorded prints cleanly and manual drawer kick works
      expect(getPrintHistory().length).toBeGreaterThanOrEqual(3);
      const kick = await kickLanCashDrawer('192.168.0.81', 9100);
      expect(kick.kicked).toBe(true);
      expect(drawerCalls[0]).toEqual({ host: '192.168.0.81', port: 9100 });
      expect(getFailedPrintQueue()).toEqual([]);
      dismissFailedPrint('none');
    } finally {
      delete window.clubCommanderLanPrinter;
    }
  });
});
