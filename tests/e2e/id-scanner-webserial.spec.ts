import { test, expect, type BrowserContext } from '@playwright/test';
import bwipjs from 'bwip-js/node';

test.use({ serviceWorkers: 'block', video: 'off' });

type MockMember = {
  id: string;
  first_name: string;
  last_name: string;
  date_of_birth?: string;
  id_number?: string;
  id_type?: string;
  id_state?: string;
  id_front_storage_path?: string | null;
  id_back_storage_path?: string | null;
  id_images_captured_at?: string | null;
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

  const createdMembers: Array<Record<string, unknown>> = [];
  const uploadedIdImages: Array<{ memberId: string; body: Record<string, unknown> }> = [];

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
      if (path === '/membership-plans') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              plans: [
                { id: '11111111-1111-4111-8111-111111111111', venue_id: 990001, tier: 'daily', name: 'Daily Membership', description: 'One-Day Access Pass', price_daily: 5, is_active: true, sort_order: 0 },
                { id: '22222222-2222-4222-8222-222222222222', venue_id: 990001, tier: 'monthly', name: 'Monthly Membership', description: '30-Day Access Pass', price_monthly: 25, is_active: true, sort_order: 1 },
              ],
            },
          },
        });
      }
      if (path === '/members/enroll' && route.request().method() === 'POST') {
        const body = (route.request().postDataJSON?.() || {}) as Record<string, unknown>;
        createdMembers.push(body);
        const created: MockMember = {
          id: `mem-created-${createdMembers.length}`,
          first_name: String(body.first_name || ''),
          last_name: String(body.last_name || ''),
          date_of_birth: body.date_of_birth ? String(body.date_of_birth) : undefined,
          id_number: body.id_number ? String(body.id_number) : undefined,
          id_type: body.id_type ? String(body.id_type) : 'drivers_license',
          id_state: body.id_state ? String(body.id_state) : undefined,
          membership_status: 'active',
          membership_tier: 'monthly',
          member_number: `CMD-${2000 + createdMembers.length}`,
          time_balance_minutes: 0,
          comp_balance: 0,
        };
        rows.unshift(created);
        return route.fulfill({
          status: 201,
          headers,
          json: {
            success: true,
            data: {
              member: { ...created, qr_code: `CMD-990001-${createdMembers.length}` },
              transaction: {
                id: 'tx-enroll-1',
                venue_id: 990001,
                type: 'membership',
                amount: 25,
                payment_method: String(body.payment_method || 'cash'),
                created_at: new Date().toISOString(),
              },
              plan_name: 'Monthly Membership',
              expires_at: new Date(Date.now() + 30 * 864e5).toISOString(),
              amount_due: 25,
              amount_collected: Number(body.amount_collected || 25),
              change_due: Math.max(0, Number(body.amount_collected || 25) - 25),
              cashier_name: 'Desk Staff',
              venue_name: 'Fixture Poker Club',
              account_link: { status: 'invite_sent', email_sent: true },
            },
          },
        });
      }
      if (path === '/members/identify' && route.request().method() === 'POST') {
        const scan = route.request().postDataJSON();
        const member = rows.find(row => row.id_number === scan.id_number) || null;
        return route.fulfill({ headers, json: { success: true, data: { member } } });
      }
      if (path === '/members' && route.request().method() === 'POST') {
        const body = (route.request().postDataJSON?.() || {}) as Record<string, unknown>;
        createdMembers.push(body);
        const created: MockMember = {
          id: `mem-created-${createdMembers.length}`,
          first_name: String(body.first_name || ''),
          last_name: String(body.last_name || ''),
          date_of_birth: body.date_of_birth ? String(body.date_of_birth) : undefined,
          id_number: body.id_number ? String(body.id_number) : undefined,
          id_type: body.id_type ? String(body.id_type) : 'drivers_license',
          id_state: body.id_state ? String(body.id_state) : undefined,
          membership_status: 'active',
          membership_tier: String(body.membership_tier || 'standard'),
          member_number: `CMD-${2000 + createdMembers.length}`,
          time_balance_minutes: 0,
          comp_balance: 0,
        };
        rows.unshift(created);
        return route.fulfill({ headers, json: { success: true, data: { member: created } } });
      }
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
      const idImagesMatch = path.match(/^\/members\/([^/]+)\/id-images$/);
      if (idImagesMatch && route.request().method() === 'POST') {
        const memberId = decodeURIComponent(idImagesMatch[1]);
        const body = (route.request().postDataJSON?.() || {}) as Record<string, unknown>;
        uploadedIdImages.push({ memberId, body });
        const capturedAt = new Date().toISOString();
        const frontPath = body.front ? `venue-990001/${memberId}/front.jpg` : null;
        const backPath = body.back ? `venue-990001/${memberId}/back.jpg` : null;
        const target = rows.find((m) => m.id === memberId);
        if (target) {
          target.id_front_storage_path = frontPath;
          target.id_back_storage_path = backPath;
          target.id_images_captured_at = capturedAt;
        }
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              id_front_storage_path: frontPath,
              id_back_storage_path: backPath,
              id_images_captured_at: capturedAt,
            },
          },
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

  return { createdMembers, uploadedIdImages };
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

  // Barcode-only slot scan fills fields; Step 1 still requires Front+Back ID images or Supervisor Exception
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled();
  await dialog.getByTestId('supervisor-id-exception-toggle').click();
  await dialog.getByTestId('id-exception-reason-input').fill('Barcode Slot Only Scan');
  await dialog.getByTestId('id-exception-pin-input').fill('4321');
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeEnabled();

  // Verify Step 2 address fields were also populated
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.locator('input[placeholder="123 Main St"]')).toHaveValue('777 Poker Blvd');
  await expect(dialog.locator('input[placeholder="City"]')).toHaveValue('Las Vegas');
  await expect(dialog.locator('input[placeholder="40202"]')).toHaveValue('89109');

  // Close Add Member; shared port stays open (zero Port Is Busy on reopen)
  await dialog.getByRole('button', { name: 'Close Add Member' }).click();
  await expect(page.getByRole('heading', { name: 'New Club Member' })).toHaveCount(0);
  await page.getByRole('button', { name: 'More Tools' }).click();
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
  await page.getByRole('button', { name: 'More Tools' }).click();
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

  await page.getByRole('button', { name: 'More Tools' }).click();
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
  // An unsuccessful lookup must never open a registration for an existing member.
  await page.route('**/api/commander/members/identify', route => route.fulfill({
    status: 503, json: { success: false, error: 'Member Lookup Unavailable' },
  }), { times: 1 });
  await page.evaluate(() => {
    const emit = (window as unknown as { __mockScannerEmit: (s: string) => void }).__mockScannerEmit;
    emit('%NVLAS VEGAS^VARGAS$ELENA^777 STRIP BLVD?;636049554433=300919890912?\r');
  });
  await expect(page.getByText('Member Lookup Unavailable')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'New Club Member' })).toHaveCount(0);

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

test('one card typed into Members search sends one visit for Enter and auto-snap combined', async ({ page, context, baseURL }) => {
  await setupMembersScannerFixture(context, baseURL);
  const posts: string[] = [];
  let finishScan!: () => void;
  const pending = new Promise<void>(resolve => { finishScan = resolve; });
  await page.route('**/api/commander/members/scan', async route => {
    posts.push(route.request().postDataJSON().qr_code);
    await pending;
    await route.fulfill({ status: 503, json: { success: false, error: 'Visit Unconfirmed' } });
  });
  await page.goto('/commander/members');
  const input = page.getByPlaceholder(/^Search By Name/i);
  await input.fill('CMD-12-CARD123');
  // Allow idle detection to dispatch first, then introduce two Enter events while its response is pending.
  await expect.poll(() => posts.length).toBe(1);
  await input.press('Enter');
  await input.press('Enter');
  finishScan();
  await expect(page.getByText('Visit Unconfirmed')).toBeVisible();
  expect(posts).toEqual(['CMD-12-CARD123']);
});

test('Unsupported browser (Safari/iPad) falls back cleanly to Keyboard-Wedge scanner box', async ({ page, context, baseURL }) => {
  await setupMembersScannerFixture(context, baseURL, { withWebSerial: false });
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/commander/members');

  await page.getByRole('button', { name: 'More Tools' }).click();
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

test('iPad Scan ID (no native BarcodeDetector): decodes PDF417 via zxing-wasm, populates New Club Member fields, uploads Front & Back ID images to Club DB only, and never saves to device storage', async ({ page, context, baseURL }) => {
  const { createdMembers, uploadedIdImages } = await setupMembersScannerFixture(context, baseURL, {
    withWebSerial: false,
  });

  // Generate a real, scannable AAMVA PDF417 barcode PNG carrying all member fields.
  const aamvaPayload = '@\n\x1e\rANSI 636014080001DL00410160DLDAQNV8877665\nDCSRIVERA\nDACMAYA\nDBB04181992\nDBA04182030\nDAG420 FLAMINGO RD\nDAILAS VEGAS\nDAJNV\nDAK891090000\r';
  const barcodeOpts = {
    bcid: 'pdf417',
    text: aamvaPayload,
    scale: 3,
    columns: 8,
    paddingwidth: 12,
    paddingheight: 12,
    backgroundcolor: 'FFFFFF',
  } as unknown as Parameters<typeof bwipjs.toBuffer>[0];
  const barcodePng = await bwipjs.toBuffer(barcodeOpts);
  const barcodeDataUrl = `data:image/png;base64,${Buffer.from(barcodePng as Uint8Array).toString('base64')}`;

  // Track real /zxing/zxing_reader.wasm response from the local Next server.
  const wasmStatuses: number[] = [];
  page.on('response', (res) => {
    if (res.url().includes('/zxing/zxing_reader.wasm')) {
      wasmStatuses.push(res.status());
    }
  });

  // Simulate iPad Safari: no window.BarcodeDetector + mock getUserMedia canvas stream
  // serving Front Of ID on call #1 and the real PDF417 Back Of ID on call #2.
  await context.addInitScript(({ backBarcodeUrl }) => {
    try {
      delete (window as unknown as Record<string, unknown>).BarcodeDetector;
    } catch (_err) {
      // Fallback below when property is non-configurable.
    }
    try {
      Object.defineProperty(window, 'BarcodeDetector', {
        configurable: true,
        writable: true,
        value: undefined,
      });
    } catch (_err) { /* ignore */ }

    let cameraCall = 0;
    const barcodeImgPromise = new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = (e) => reject(e);
      img.src = backBarcodeUrl;
    });

    const mockMediaDevices = {
      enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'ipad-rear', label: 'Back Camera' }],
      getUserMedia: async () => {
        cameraCall += 1;
        const callIndex = cameraCall;
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 960;
        const ctx = canvas.getContext('2d')!;
        const barcodeImg = await barcodeImgPromise;

        const paintFrame = (tick: number) => {
          // Dark desk background + crisp white ID-1 card centered inside fallbackQuad.
          ctx.fillStyle = '#101820';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(100, 160, 1080, 640);

          if (callIndex === 1) {
            // Front of ID mockup
            ctx.fillStyle = '#0C55C0';
            ctx.fillRect(100, 160, 1080, 96);
            ctx.fillStyle = '#FFFFFF';
            ctx.font = 'bold 38px sans-serif';
            ctx.fillText('NEVADA DRIVER LICENSE', 140, 222);
            ctx.fillStyle = '#CBD5E1';
            ctx.fillRect(140, 290, 220, 280);
            ctx.fillStyle = '#0F172A';
            ctx.font = 'bold 30px sans-serif';
            ctx.fillText('1 RIVERA', 410, 340);
            ctx.fillText('2 MAYA', 410, 395);
            ctx.fillText('3 DOB 04/18/1992', 410, 460);
            ctx.fillText('4d NV8877665', 410, 520);
            ctx.fillText('4b EXP 04/18/2030', 410, 580);
          } else {
            // Back of ID with crisp real AAMVA PDF417 barcode
            ctx.imageSmoothingEnabled = false;
            const targetW = 960;
            const targetH = Math.min(460, Math.round((barcodeImg.height / barcodeImg.width) * targetW));
            const dx = Math.round((canvas.width - targetW) / 2);
            const dy = Math.round((canvas.height - targetH) / 2);
            ctx.drawImage(barcodeImg, dx, dy, targetW, targetH);
          }
          // Repaint a 1px corner tick so headless captureStream continuously produces video frames.
          ctx.fillStyle = tick % 2 === 0 ? '#101820' : '#111921';
          ctx.fillRect(0, 0, 2, 2);
        };

        paintFrame(0);
        let tick = 1;
        const interval = window.setInterval(() => paintFrame(tick++), 100);
        const stream = canvas.captureStream(30);
        for (const track of stream.getTracks()) {
          const origStop = track.stop.bind(track);
          track.stop = () => {
            window.clearInterval(interval);
            origStop();
          };
        }
        return stream;
      },
    };

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: mockMediaDevices,
    });
  }, { backBarcodeUrl: barcodeDataUrl });

  await page.setViewportSize({ width: 1024, height: 844 });
  await page.goto('/commander/members');

  // Confirm native BarcodeDetector is absent (iPad Safari behavior)
  expect(await page.evaluate(() => typeof (window as unknown as Record<string, unknown>).BarcodeDetector)).toBe('undefined');

  // Open New Club Member -> Scan ID
  await page.getByRole('button', { name: 'Add Member' }).click();
  const dialog = page.getByRole('dialog');
  await expect(page.getByRole('heading', { name: 'New Club Member' })).toBeVisible();
  await dialog.getByRole('button', { name: /Scan ID/i }).click();

  await expect(page.getByText('Front Of ID - Step 1 Of 2')).toBeVisible();
  await expect(page.getByText(/ID Images Are Never Saved To This Device/i)).toBeVisible();

  // Switch to Manual capture so test drives exact shutter timing cleanly
  const manualBtn = page.getByRole('button', { name: 'Manual', exact: true });
  if (await manualBtn.isVisible()) {
    await manualBtn.click();
  }
  await page.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && v.videoWidth > 0 && v.videoHeight > 0);
  });

  // Capture Front Of ID
  await page.getByRole('button', { name: 'Capture', exact: true }).click();
  await expect(page.getByText('Front Captured. Now Turn The ID Over To Read The Barcode.')).toBeVisible();

  // Advance to Back Of ID (PDF417)
  await page.getByRole('button', { name: /Scan The Back/i }).click();
  await expect(page.getByText('Back Of ID - Step 2 Of 2')).toBeVisible();
  await page.waitForFunction(() => {
    const v = document.querySelector('video');
    return Boolean(v && v.videoWidth > 0 && v.videoHeight > 0);
  });

  // Capture Back Of ID -> triggers lazy zxing-wasm WASM decode!
  await page.getByRole('button', { name: 'Capture', exact: true }).click();
  await expect(page.getByText('Details Read From The ID', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Maya Rivera')).toBeVisible();

  // Verify the real self-hosted WASM binary loaded with HTTP 200
  expect(wasmStatuses).toContain(200);

  // Confirm scanned details back into New Club Member
  await page.getByRole('button', { name: 'Use These Details', exact: true }).click();

  // Verify Step 1 fields populated accurately
  await expect(dialog.locator('input[placeholder="John"]')).toHaveValue('Maya');
  await expect(dialog.locator('input[placeholder="Smith"]')).toHaveValue('Rivera');
  await expect(dialog.locator('input[type="date"]').nth(0)).toHaveValue('1992-04-18');
  await expect(dialog.locator('input[placeholder="DL12345678"]')).toHaveValue('NV8877665');
  await expect(dialog.locator('select').nth(1)).toHaveValue('NV');
  await expect(dialog.locator('input[type="date"]').nth(1)).toHaveValue('2030-04-18');

  // Verify Satin private Club DB badge on Step 1
  const step1Badge = dialog.getByTestId('id-images-ready-badge');
  await expect(step1Badge).toBeVisible();
  await expect(step1Badge).toContainText('ID Images Ready (Club Database Only - Never Saved To Device)');
  await expect(step1Badge).toContainText('Front & Back');

  // Step 2: verify address fields populated + mandatory Email & 10-digit Phone gate
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.locator('input[placeholder="123 Main St"]')).toHaveValue('420 Flamingo Rd');
  await expect(dialog.locator('input[placeholder="City"]')).toHaveValue('Las Vegas');
  await expect(dialog.locator('select').first()).toHaveValue('NV');
  await expect(dialog.locator('input[placeholder="40202"]')).toHaveValue('89109');

  // Cannot advance until valid Email and complete 10-digit Phone are filled in
  const nextBtn = dialog.getByRole('button', { name: 'Next' });
  await expect(nextBtn).toBeDisabled();
  await dialog.locator('input[type="email"]').fill('maya.rivera@example.com');
  await dialog.locator('input[type="tel"]').fill('708');
  await expect(nextBtn).toBeDisabled();
  await dialog.locator('input[type="tel"]').fill('(708) 555-0199');
  await expect(nextBtn).toBeEnabled();

  // Step 3: No "No Plan" option; displays real prices; must select a paid plan AND sign Club Waiver
  await nextBtn.click();
  await expect(dialog.getByText('No Plan')).toHaveCount(0);
  await expect(dialog.getByText('$5.00')).toBeVisible();
  await expect(dialog.getByText('$25.00')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled();
  await dialog.getByTestId('membership-plan-option-monthly').click();
  // Waiver checkbox + signature still required before Next enables
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled();
  await dialog.getByTestId('waiver-agree-checkbox').check();
  const waiverCanvas = dialog.getByTestId('waiver-signature-canvas');
  await waiverCanvas.scrollIntoViewIfNeeded();
  const wBox = await waiverCanvas.boundingBox();
  if (!wBox) throw new Error('Waiver signature canvas missing bounding box');
  await page.mouse.move(wBox.x + 24, wBox.y + 40);
  await page.mouse.down();
  await page.mouse.move(wBox.x + 150, wBox.y + 64, { steps: 6 });
  await page.mouse.up();
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Next' }).click();

  // Step 4: Payment + Employee PIN confirmation
  const reviewBadge = dialog.getByTestId('review-id-images-ready-badge');
  await expect(reviewBadge).toBeVisible();
  await expect(reviewBadge).toContainText('ID Images Ready (Club Database Only - Never Saved To Device)');
  await expect(dialog.getByTestId('enrollment-amount-due')).toContainText('$25.00');

  const submitBtn = dialog.getByRole('button', { name: /Confirm Payment & Create Account/i });
  await expect(submitBtn).toBeDisabled();
  await dialog.getByLabel('Employee PIN').fill('4321');
  await expect(submitBtn).toBeEnabled();

  // Submit -> POST /api/commander/members/enroll AND POST /api/commander/members/:id/id-images
  await submitBtn.click();
  await expect(dialog.getByTestId('enrollment-complete-panel')).toBeVisible();
  await expect(dialog.getByText('Member Account Created')).toBeVisible();
  await expect(dialog.getByText('Signup & Profile Photo Link Emailed')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Reprint Receipt' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Reprint QR Sticker' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { name: 'New Club Member' })).toHaveCount(0);

  expect(createdMembers).toHaveLength(1);
  expect(createdMembers[0]).toMatchObject({
    first_name: 'Maya',
    last_name: 'Rivera',
    email: 'maya.rivera@example.com',
    phone: '(708) 555-0199',
    date_of_birth: '1992-04-18',
    id_number: 'NV8877665',
    id_state: 'NV',
    id_expiry: '2030-04-18',
    plan_id: '22222222-2222-4222-8222-222222222222',
    payment_method: 'cash',
    amount_collected: 25,
    staff_pin: '4321',
    address: {
      street: '420 Flamingo Rd',
      city: 'Las Vegas',
      state: 'NV',
      zip: '89109',
    },
  });
  expect(String(createdMembers[0].photo_url || '')).toMatch(/^data:image\/jpeg;base64,/);

  expect(uploadedIdImages).toHaveLength(1);
  expect(uploadedIdImages[0].memberId).toBe('mem-created-1');
  const frontPayload = uploadedIdImages[0].body.front as { data: string; contentType: string };
  const backPayload = uploadedIdImages[0].body.back as { data: string; contentType: string };
  expect(frontPayload?.contentType).toBe('image/jpeg');
  expect(backPayload?.contentType).toBe('image/jpeg');

  const frontBytes = Buffer.from(frontPayload.data, 'base64');
  const backBytes = Buffer.from(backPayload.data, 'base64');
  expect(frontBytes.length).toBeGreaterThan(500);
  expect(backBytes.length).toBeGreaterThan(500);
  expect([frontBytes[0], frontBytes[1], frontBytes[2]]).toEqual([0xFF, 0xD8, 0xFF]);
  expect([backBytes[0], backBytes[1], backBytes[2]]).toEqual([0xFF, 0xD8, 0xFF]);

  // Verify ZERO ID image bytes or base64 leaked to device storage
  const deviceStorageDump = await page.evaluate(() => {
    const dump: Record<string, Record<string, string | null>> = { localStorage: {}, sessionStorage: {} };
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)!;
      dump.localStorage[k] = localStorage.getItem(k);
    }
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i)!;
      dump.sessionStorage[k] = sessionStorage.getItem(k);
    }
    return JSON.stringify(dump);
  });
  expect(deviceStorageDump).not.toContain('/9j/');
  expect(deviceStorageDump).not.toContain('data:image/');
  expect(deviceStorageDump).not.toContain('id_front');
  expect(deviceStorageDump).not.toContain('id_back');
  expect(deviceStorageDump).not.toContain('pendingIdImages');
});
