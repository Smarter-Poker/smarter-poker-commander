import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

type MockMember = {
  id: string;
  first_name: string;
  last_name: string;
  date_of_birth?: string;
  id_number?: string;
  id_type?: string;
  id_state?: string;
  membership_status: string;
  membership_tier: string;
  member_number: string;
  time_balance_minutes: number;
  comp_balance: number;
};

async function setupMembersScannerFixture(
  context: BrowserContext,
  baseURL: string | undefined,
  opts: { withWebSerial?: boolean; noCamera?: boolean; members?: MockMember[] } = {},
) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw Error('ID scanner browser tests require a local application');
  }
  const withWebSerial = opts.withWebSerial !== false;
  const noCamera = opts.noCamera === true;
  const rows: MockMember[] = opts.members || [
    {
      id: 'mem-elena-1',
      first_name: 'Elena',
      last_name: 'Vargas',
      date_of_birth: '1989-09-12',
      id_number: '554433',
      id_type: 'drivers_license',
      id_state: 'NV',
      membership_status: 'active',
      membership_tier: 'monthly',
      member_number: 'CMD-1001',
      time_balance_minutes: 120,
      comp_balance: 25,
    },
  ];

  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(({ enableSerial, simulateNoCamera }) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'local-scanner-fixture',
      venue_id: 990001,
      role: 'owner',
      display_name: 'Desk Staff',
      venue_name: 'Fixture Poker Club',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'invalid-local-only',
      session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({
      venue_id: 990001,
      tier: 'enterprise',
      status: 'active',
      created_at: new Date(now).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify({
      id: 990001,
      name: 'Fixture Poker Club',
      timezone: 'America/Chicago',
    }));
    localStorage.removeItem('commander_id_scanner_baud');

    if (simulateNoCamera) {
      const mockMediaDevices = {
        getUserMedia: async () => {
          throw new DOMException('Requested device not found', 'NotFoundError');
        },
        enumerateDevices: async () => [],
      };
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: mockMediaDevices,
      });
    }

    if (enableSerial) {
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      let isOpen = false;
      let authorized = false;
      const stats = { openCount: 0, closeCount: 0, openedBaudRates: [] as number[] };
      const encoder = new TextEncoder();

      const mockPort = {
        getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
        readable: null as ReadableStream<Uint8Array> | null,
        open: async (options: { baudRate?: number } = {}) => {
          if (isOpen) {
            throw new DOMException('The port is already open.', 'InvalidStateError');
          }
          isOpen = true;
          stats.openCount += 1;
          stats.openedBaudRates.push(options.baudRate || 0);
          mockPort.readable = new ReadableStream<Uint8Array>({
            start(c) { controller = c; },
            cancel() { controller = null; },
          });
        },
        close: async () => {
          if (!isOpen) return;
          isOpen = false;
          stats.closeCount += 1;
          controller = null;
          mockPort.readable = null;
        },
      };

      const listeners = new Map<string, Set<(ev: Event) => void>>();
      const mockSerial = {
        requestPort: async () => {
          authorized = true;
          return mockPort;
        },
        getPorts: async () => (authorized ? [mockPort] : []),
        addEventListener: (type: string, fn: (ev: Event) => void) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: (ev: Event) => void) => {
          listeners.get(type)?.delete(fn);
        },
      };

      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: mockSerial,
      });

      (window as unknown as Record<string, unknown>).__mockScannerEmit = (text: string) => {
        if (!controller) throw new Error('Mock serial port is not open');
        controller.enqueue(encoder.encode(text));
      };
      (window as unknown as Record<string, unknown>).__mockScannerEmitBytes = (bytes: number[]) => {
        if (!controller) throw new Error('Mock serial port is not open');
        controller.enqueue(new Uint8Array(bytes));
      };
      (window as unknown as Record<string, unknown>).__mockScannerStats = () => ({
        ...stats,
        isOpen,
        authorized,
      });
    } else {
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: undefined,
      });
      Object.defineProperty(navigator, 'usb', {
        configurable: true,
        value: undefined,
      });
    }
  }, { enableSerial: withWebSerial, simulateNoCamera: noCamera });

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/members') {
        const q = (url.searchParams.get('search') || '').trim().toLowerCase();
        const filtered = q
          ? rows.filter((m) =>
              `${m.first_name} ${m.last_name} ${m.member_number}`.toLowerCase().includes(q)
            )
          : rows;
        return route.fulfill({
          headers,
          json: { success: true, data: { members: filtered, total: filtered.length } },
        });
      }
      if (path.startsWith('/members/')) {
        const id = path.slice('/members/'.length);
        const found = rows.find((m) => m.id === id) || null;
        return route.fulfill({ headers, json: { success: true, data: { member: found } } });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
}

test('Scan ID paints above AddMemberModal (z-index 100000) and switches to USB ID Scanner on no-camera desktop', async ({ page, context, baseURL }) => {
  await setupMembersScannerFixture(context, baseURL, { withWebSerial: true, noCamera: true });
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/commander/members');

  await page.getByRole('button', { name: 'Add Member' }).click();
  await expect(page.getByRole('heading', { name: 'New Club Member' })).toBeVisible();

  await page.getByRole('button', { name: /Scan ID/i }).click();
  const noCameraTitle = page.getByText('No Camera Found', { exact: true });
  await expect(noCameraTitle).toBeVisible();

  const zIndex = await noCameraTitle.evaluate((el) => {
    let cur: HTMLElement | null = el as HTMLElement;
    while (cur && cur.parentElement && cur.parentElement !== document.body) {
      cur = cur.parentElement;
    }
    return cur ? getComputedStyle(cur).zIndex : '';
  });
  expect(Number(zIndex)).toBe(100000);

  const fallbackBtn = page.getByRole('button', { name: 'Use USB ID Scanner', exact: true });
  await expect(fallbackBtn).toBeVisible();
  const clickableTop = await fallbackBtn.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const topEl = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return Boolean(topEl && (topEl === el || el.contains(topEl)));
  });
  expect(clickableTop).toBe(true);

  await fallbackBtn.click();
  await expect(noCameraTitle).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Connect USB Scanner' })).toBeVisible();
});

test('Web Serial scanner connects in AddMemberModal, fills PDF417 fields, flags wrong baud, and stays open across reopen', async ({ page, context, baseURL }) => {
  await setupMembersScannerFixture(context, baseURL, { withWebSerial: true });
  page.on('dialog', (dialog) => dialog.accept());

  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/commander/members');

  await page.getByRole('button', { name: 'Add Member' }).click();
  await expect(page.getByRole('heading', { name: 'New Club Member' })).toBeVisible();

  // Open ID Scanner controls inside Add Member dialog
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /ID Scanner/i }).click();
  await dialog.getByRole('button', { name: 'Connect USB Scanner' }).click();

  await expect(dialog.getByText('Connected: E-Seek / FTDI ID Scanner')).toBeVisible();
  const initialStats = await page.evaluate(() => (window as unknown as { __mockScannerStats: () => { openCount: number; closeCount: number; openedBaudRates: number[] } }).__mockScannerStats());
  expect(initialStats.openCount).toBe(1);
  expect(initialStats.openedBaudRates).toEqual([9600]);

  // Garbled wrong-baud UART framing bytes (0x80..0xFF) surface actionable diagnostic notice without exposing raw PII
  await page.evaluate(() => (window as unknown as { __mockScannerEmitBytes: (b: number[]) => void }).__mockScannerEmitBytes(
    [0xFE, 0xE0, 0x80, 0xFC, 0x9B, 0xA2, 0xFF, 0xC1, 0xD3, 0xE4, 0xF5, 0x88, 0x99, 0xAA]
  ));
  await expect(dialog.getByTestId('usb-scanner-activity')).toContainText('Last Signal: 14 Bytes - Unreadable (Check Baud Rate)');
  await expect(dialog.getByText(/Baud Rate Likely Does Not Match/i)).toBeVisible();

  // Chunked STX/ETX-framed AAMVA PDF417 scan populates Step 1 & Step 2 fields
  await page.evaluate(() => {
    const emit = (window as unknown as { __mockScannerEmit: (s: string) => void }).__mockScannerEmit;
    emit('\x02@\n\x1e\rANSI 636014080001DL00410099DLDAQD9876543\nDCSMORGAN\nDACCHLOE\n');
    emit('DBB06151991\nDBA06152029\nDAG777 POKER BLVD\nDAILAS VEGAS\nDAJNV\nDAK891090000\r\x03');
  });

  await expect(dialog.locator('input[placeholder="John"]')).toHaveValue('Chloe');
  await expect(dialog.locator('input[placeholder="Smith"]')).toHaveValue('Morgan');
  await expect(dialog.locator('input[placeholder="DL12345678"]')).toHaveValue('D9876543');

  // Verify Step 2 address fields were also populated
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.locator('input[placeholder="123 Main St"]')).toHaveValue('777 Poker Blvd');
  await expect(dialog.locator('input[placeholder="City"]')).toHaveValue('Las Vegas');
  await expect(dialog.locator('input[placeholder="40202"]')).toHaveValue('89109');

  // Close Add Member; shared port stays open (zero Port Is Busy on reopen)
  await dialog.getByRole('button', { name: 'Close Add Member' }).click();
  await expect(page.getByRole('heading', { name: 'New Club Member' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ID Scanner Connected' })).toContainText('Scanner Ready');

  await page.getByRole('button', { name: 'Add Member' }).click();
  await expect(page.getByTestId('usb-scanner-connected-banner')).toContainText('E-Seek / FTDI ID Scanner Ready (9600 Baud)');
  const reopenStats = await page.evaluate(() => (window as unknown as { __mockScannerStats: () => { openCount: number; closeCount: number } }).__mockScannerStats());
  expect(reopenStats.openCount).toBe(1);
  expect(reopenStats.closeCount).toBe(0);
});

test('E-Seek M280v2 WebUSB flatbed connects, hides wedge box, scans on button click, and triggers on physical button press', async ({ page, context, baseURL }) => {
  await setupMembersScannerFixture(context, baseURL, { withWebSerial: true });
  page.on('dialog', (dialog) => dialog.accept());

  await context.addInitScript(() => {
    let statusWord = 0x0011;
    let sentOffset = 0;
    let captureCount = 0;
    let authorized = false;
    const totalBytes = 1024 * 768 * 2;
    const calHex = '00310069037c0234018e0000017c011000000000';
    const calBytes = new Uint8Array(calHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)));
    let nextBarcodePayload = '@\n\x1e\rANSI 636014080001DL00410099DLDAQM280FLAT1\nDCSHARPER\nDACNINA\nDBB08201993\nDBA08202031\nDAG500 GLASS AVE\nDAIRENO\nDAJNV\nDAK895010000\r';

    const mockDevice = {
      vendorId: 0x28A6,
      productId: 0x0282,
      productName: 'M280V2',
      opened: false,
      configuration: null as { configurationValue: number } | null,
      open: async () => { mockDevice.opened = true; },
      close: async () => { mockDevice.opened = false; },
      selectConfiguration: async () => { mockDevice.configuration = { configurationValue: 1 }; },
      claimInterface: async () => {},
      releaseInterface: async () => {},
      controlTransferIn: async (setup: { request: number }) => {
        if (setup.request === 0xEE) return { status: 'ok', data: new DataView(calBytes.buffer.slice(0)) };
        if (setup.request === 0xEA) {
          const st = new Uint8Array([statusWord & 0xFF, (statusWord >> 8) & 0xFF]);
          return { status: 'ok', data: new DataView(st.buffer) };
        }
        return { status: 'ok', data: new DataView(new ArrayBuffer(2)) };
      },
      controlTransferOut: async (setup: { request: number }) => {
        if (setup.request === 0xDA) {
          captureCount += 1;
          sentOffset = 0;
        }
        return { status: 'ok' };
      },
      transferIn: async (_ep: number, want: number) => {
        const len = Math.min(want, totalBytes - sentOffset);
        const buf = new Uint8Array(len).fill(0xFF);
        sentOffset += len;
        return { status: 'ok', data: new DataView(buf.buffer) };
      },
    };

    Object.defineProperty(navigator, 'usb', {
      configurable: true,
      value: {
        requestDevice: async () => { authorized = true; return mockDevice; },
        getDevices: async () => (authorized ? [mockDevice] : []),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });

    // Deterministic native BarcodeDetector mock for flatbed canvas verification
    (window as unknown as Record<string, unknown>).BarcodeDetector = class MockBarcodeDetector {
      static async getSupportedFormats() { return ['pdf417']; }
      async detect() { return [{ rawValue: nextBarcodePayload }]; }
    };

    (window as unknown as Record<string, unknown>).__setFlatbedPayload = (p: string) => { nextBarcodePayload = p; };
    (window as unknown as Record<string, unknown>).__pressPhysicalFlatbedButton = () => {
      statusWord = 0x0019;
      setTimeout(() => { statusWord = 0x0011; }, 400);
    };
    (window as unknown as Record<string, unknown>).__flatbedCaptureCount = () => captureCount;
  });

  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/commander/members');

  await page.getByRole('button', { name: 'Add Member' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /ID Scanner/i }).click();

  await dialog.getByRole('button', { name: 'Connect M280 Flatbed Glass' }).click();
  await expect(dialog.getByText('Connected: E-Seek M280v2 Flatbed')).toBeVisible();
  // Confusing keyboard-wedge textarea is hidden once flatbed is connected
  await expect(dialog.getByLabel('ID Scanner Input')).toHaveCount(0);

  // Click prominent "Scan ID On Flatbed" button -> captures 1024x768 RGB565 & populates member fields
  await dialog.getByTestId('scan-flatbed-button').click();
  await expect(dialog.locator('input[placeholder="John"]')).toHaveValue('Nina');
  await expect(dialog.locator('input[placeholder="Smith"]')).toHaveValue('Harper');
  await expect(dialog.locator('input[placeholder="DL12345678"]')).toHaveValue('M280FLAT1');
  expect(await page.evaluate(() => (window as unknown as { __flatbedCaptureCount: () => number }).__flatbedCaptureCount())).toBe(1);

  // Close Add Member -> Members toolbar shows "Scan Flatbed" + "Scanner Ready"
  await dialog.getByRole('button', { name: 'Close Add Member' }).click();
  await expect(page.getByRole('button', { name: 'Scan Flatbed' })).toBeVisible();

  // Press the physical button on the M280v2 housing -> auto-scans and opens AddMemberModal pre-filled!
  await page.evaluate(() => {
    (window as unknown as { __setFlatbedPayload: (p: string) => void }).__setFlatbedPayload(
      '@\n\x1e\rANSI 636015080001DL00410099DLDAQM280BTN2\nDCSCROSS\nDACDEVON\nDBB02141987\nDBA02142030\nDAJTX\r'
    );
    (window as unknown as { __pressPhysicalFlatbedButton: () => void }).__pressPhysicalFlatbedButton();
  });
  await expect(page.getByRole('heading', { name: 'New Club Member' })).toBeVisible();
  const dialog2 = page.getByRole('dialog');
  await expect(dialog2.locator('input[placeholder="John"]')).toHaveValue('Devon');
  await expect(dialog2.locator('input[placeholder="Smith"]')).toHaveValue('Cross');
  await expect(dialog2.locator('input[placeholder="DL12345678"]')).toHaveValue('M280BTN2');
});

test('Members toolbar ID Scanner connects, opens existing member on MagStripe swipe, and pre-fills Add Member on new ID', async ({ page, context, baseURL }) => {
  await setupMembersScannerFixture(context, baseURL, { withWebSerial: true });
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/commander/members');

  const toolbarBtn = page.getByRole('button', { name: 'Connect USB ID Scanner' });
  await expect(toolbarBtn).toContainText('ID Scanner');
  await toolbarBtn.click();
  await expect(page.getByRole('button', { name: 'ID Scanner Connected' })).toHaveAttribute('aria-pressed', 'true');

  // Swipe existing member Elena Vargas (AAMVA MagStripe) -> opens Member Profile detail panel
  await page.evaluate(() => {
    const emit = (window as unknown as { __mockScannerEmit: (s: string) => void }).__mockScannerEmit;
    emit('%NVLAS VEGAS^VARGAS$ELENA^777 STRIP BLVD?;636049554433=300919890912?\r');
  });
  const detailHeading = page.getByRole('heading', { name: 'Member Profile', exact: true });
  await expect(detailHeading).toBeVisible();
  await expect(page.getByText('Found Member: Elena Vargas')).toBeVisible();

  // Close detail panel and scan a brand-new player -> opens AddMemberModal pre-filled
  await detailHeading.locator('..').getByRole('button').last().click();
  await expect(detailHeading).toHaveCount(0);

  await page.evaluate(() => {
    const emit = (window as unknown as { __mockScannerEmit: (s: string) => void }).__mockScannerEmit;
    emit('\x02@\n\x1e\rANSI 636015080001DL00410099DLDAQTX998877\nDCSVANCE\nDACMARCUS\nDBB04101985\nDBA04102030\nDAJTX\r\x03');
  });
  const dialog = page.getByRole('dialog');
  await expect(page.getByRole('heading', { name: 'New Club Member' })).toBeVisible();
  await expect(dialog.locator('input[placeholder="John"]')).toHaveValue('Marcus');
  await expect(dialog.locator('input[placeholder="Smith"]')).toHaveValue('Vance');
  await expect(dialog.locator('input[placeholder="DL12345678"]')).toHaveValue('TX998877');
});

test('Unsupported browser (Safari/iPad) falls back cleanly to Keyboard-Wedge scanner box', async ({ page, context, baseURL }) => {
  await setupMembersScannerFixture(context, baseURL, { withWebSerial: false });
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/commander/members');

  await page.getByRole('button', { name: 'Connect USB ID Scanner' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Require Chrome Or Edge On Mac Or Windows/i)).toBeVisible();

  const wedgeBox = dialog.getByLabel('ID Scanner Input');
  await expect(wedgeBox).toBeVisible();
  await wedgeBox.fill('@\n\x1e\rANSI 636014080001DL00410099DLDAQCA112233\nDCSRIVERA\nDACSOPHIA\nDBB03221992\nDAJCA');

  await expect(dialog.locator('input[placeholder="John"]')).toHaveValue('Sophia');
  await expect(dialog.locator('input[placeholder="Smith"]')).toHaveValue('Rivera');
  await expect(dialog.locator('input[placeholder="DL12345678"]')).toHaveValue('CA112233');
});
