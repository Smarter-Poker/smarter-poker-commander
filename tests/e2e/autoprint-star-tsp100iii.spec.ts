import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

async function installStaffSession(context: BrowserContext, { withMockStarPrinter = false, withMockLanStarPrinter = false } = {}) {
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(({ mockStar, mockLanStar }) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'local-print-fixture',
      venue_id: 990001,
      role: 'owner',
      display_name: 'Fixture TD',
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
      city: 'Austin',
      state: 'TX',
      timezone: 'America/Chicago',
    }));

    (window as unknown as Record<string, unknown>).__commanderPrintFrames = [];
    const origAppendChild = Node.prototype.appendChild;
    Node.prototype.appendChild = function patchedAppendChild<T extends Node>(child: T): T {
      const res = origAppendChild.call(this, child) as T;
      if (child instanceof HTMLIFrameElement) {
        try {
          const cw = child.contentWindow;
          if (cw && !(cw as unknown as Record<string, unknown>).__printSpied) {
            (cw as unknown as Record<string, unknown>).__printSpied = true;
            cw.focus = () => {};
            cw.print = () => {
              const html = child.contentDocument?.documentElement?.innerHTML || '';
              ((window as unknown as Record<string, unknown>).__commanderPrintFrames as string[]).push(html);
            };
          }
        } catch { /* ignore */ }
      }
      return res;
    };

    if (mockStar) {
      const usbLog: Array<{ endpoint: number; headerHex: string; trailerHex: string; length: number }> = [];
      let currentChunks: Uint8Array[] = [];
      (window as unknown as Record<string, unknown>).__starUsbLog = usbLog;
      const starDevice = {
        vendorId: 0x0519,
        productId: 0x0003,
        manufacturerName: 'Star Micronics',
        productName: 'Star TSP100III (TSP143IIIU)',
        opened: false,
        configuration: null as unknown,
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
                      { endpointNumber: 2, direction: 'out', type: 'bulk' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        async open() { this.opened = true; },
        async close() { this.opened = false; },
        async selectConfiguration() { this.configuration = this.configurations[0]; },
        async claimInterface() {},
        async releaseInterface() {},
        async transferOut(endpoint: number, data: ArrayBufferView) {
          const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          currentChunks.push(new Uint8Array(bytes));
          const tail = bytes.slice(-7);
          const isQuit = tail.length === 7 && tail[0] === 0x1b && tail[1] === 0x0c && tail[2] === 0x04
            && tail[3] === 0x1b && tail[4] === 0x2a && tail[5] === 0x72 && tail[6] === 0x42;
          if (isQuit) {
            const total = currentChunks.reduce((s, c) => s + c.length, 0);
            const combined = new Uint8Array(total);
            let off = 0;
            for (const c of currentChunks) { combined.set(c, off); off += c.length; }
            currentChunks = [];
            const hex = (arr: Uint8Array) => Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
            usbLog.push({
              endpoint,
              headerHex: hex(combined.slice(0, 4)),
              trailerHex: hex(combined.slice(-7)),
              length: combined.length,
            });
          }
          return { status: 'ok', bytesWritten: bytes.length };
        },
      };

      Object.defineProperty(navigator, 'usb', {
        configurable: true,
        value: {
          async getDevices() { return [starDevice]; },
          async requestDevice() { return starDevice; },
          addEventListener() {},
        },
      });
    }

    if (mockLanStar) {
      const lanLog: Array<{ host: string; port: number; headerHex: string; trailerHex: string; length: number }> = [];
      const silentLog: Array<{ deviceName: string; htmlLen: number }> = [];
      (window as unknown as Record<string, unknown>).__starLanLog = lanLog;
      (window as unknown as Record<string, unknown>).__desktopSilentLog = silentLog;
      const starLanPrinter = {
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
      (window as unknown as Record<string, unknown>).clubCommanderDesktop = {
        isDesktopApp: true,
        platform: 'darwin',
        appVersion: '1.1.4',
        lanPrinterSupported: true,
        silentPrintSupported: true,
      };
      (window as unknown as Record<string, unknown>).clubCommanderLanPrinter = {
        async discover() {
          return {
            ok: true,
            printers: [starLanPrinter],
            scannedSubnets: ['192.168.1.0/24'],
            durationMs: 35,
          };
        },
        async probe(host: string, port = 9100) {
          return {
            ok: true,
            reachable: true,
            printer: {
              ...starLanPrinter,
              host,
              port: Number(port) || 9100,
            },
          };
        },
        async printRaw(host: string, port: number, bytes: Uint8Array) {
          const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
          const hex = (slice: Uint8Array) => Array.from(slice).map((b) => b.toString(16).padStart(2, '0')).join('');
          lanLog.push({
            host,
            port,
            headerHex: hex(arr.slice(0, 4)),
            trailerHex: hex(arr.slice(-7)),
            length: arr.length,
          });
          return { ok: true, printed: true, bytesWritten: arr.length, host, port };
        },
        async listSystemPrinters() {
          return {
            ok: true,
            printers: [
              { name: 'Star_TSP143III', displayName: 'Star TSP100III (System)', isDefault: false, isStarTsp100: true, isThermalReceiptPrinter: true },
              { name: 'Brother_QL_820NWB', displayName: 'Brother QL-820NWB', isDefault: true, isStarTsp100: false, isThermalReceiptPrinter: false },
            ],
          };
        },
        async printSilent(html: string, deviceName?: string) {
          silentLog.push({ deviceName: deviceName || '', htmlLen: String(html || '').length });
          return { ok: true, printed: true, deviceName: deviceName || '' };
        },
      };
    }
  }, { mockStar: withMockStarPrinter, mockLanStar: withMockLanStarPrinter });
}

test('Print Station skips manual cash seating and auto-prints queued tournament receipts with zero clicks', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await installStaffSession(context, { withMockStarPrinter: true });

  const job = {
    id: 'job-tsp100-1',
    venue_id: 990001,
    job_type: 'buyin',
    status: 'queued',
    title: 'Buy-In Receipt, Jordan Ace',
    receipt_count: 2,
    created_at: new Date().toISOString(),
    payload: {
      receipts: [
        {
          copyLabel: 'PLAYER COPY',
          venue_name: 'Fixture Poker Club',
          tournament_name: 'Evening Deepstack',
          player_name: 'Jordan Ace',
          buyin_amount: 150,
          buyin_fee: 25,
          table_number: 3,
          seat_number: 6,
          receipt_num: 'ABCD1234',
        },
        {
          copyLabel: 'DEALER COPY',
          venue_name: 'Fixture Poker Club',
          tournament_name: 'Evening Deepstack',
          player_name: 'Jordan Ace',
          buyin_amount: 150,
          buyin_fee: 25,
          table_number: 3,
          seat_number: 6,
          receipt_num: 'ABCD1234',
        },
      ],
    },
  };
  const manualJobs = ['cash_seat', 'seat_transfer'].map((kind, index) => ({
    id: `manual-cash-${index}`, venue_id: 990001, job_type: 'custom', status: 'queued',
    title: index === 0 ? 'Manual Cash Seat Fixture' : 'Manual Cash Transfer Fixture',
    receipt_count: 1, created_at: new Date(Date.now() - 60_000).toISOString(),
    payload: { receipts: [{
      receipt_kind: kind, venue_name: 'Fixture Poker Club', player_name: 'Jordan Ace',
      game_type: 'NLH', stakes: '$1/$2', table_number: 3, seat_number: 6, to_table: 3, to_seat: 6,
    }] },
  }));
  const allJobs = [...manualJobs, job];
  const actions: string[] = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/print-jobs') {
        const queued = allJobs.filter(entry => entry.status === 'queued');
        const statusParam = url.searchParams.get('status');
        return route.fulfill({ headers, json: { success: true, data: { jobs: statusParam === 'queued' ? queued : allJobs } } });
      }
      const selected = allJobs.find(entry => path === `/print-jobs/${entry.id}`);
      if (selected) {
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON() || {};
          actions.push(`${selected.id}:${body.action}`);
          if (body.action === 'claim') selected.status = 'printing';
          if (body.action === 'printed') selected.status = 'printed';
        }
        return route.fulfill({ headers, json: { success: true, data: { job: selected } } });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/print-station');

  // Star TSP100III auto-reconnected and identified in Star Graphic Mode
  await expect(page.getByTestId('thermal-printer-status')).toContainText('Star TSP100III (TSP143IIIU) Connected (Star Graphic)');

  // Both copies auto-printed straight to Star TSP100III via WebUSB without any manual click
  await expect.poll(async () => page.evaluate(() => ((window as unknown as Record<string, unknown>).__starUsbLog as unknown[]).length)).toBe(2);
  const logs = await page.evaluate(() => (window as unknown as Record<string, unknown>).__starUsbLog as Array<{ endpoint: number; headerHex: string; trailerHex: string; length: number }>);
  for (const entry of logs) {
    expect(entry.endpoint).toBe(2);
    expect(entry.headerHex).toBe('1b2a7252');       // ESC * r R (Star Graphic init)
    expect(entry.trailerHex).toBe('1b0c041b2a7242'); // ESC FF EOT + ESC * r B (partial cut & quit)
    expect(entry.length).toBeGreaterThan(2000);
  }
  await expect.poll(() => actions).toEqual(['job-tsp100-1:claim', 'job-tsp100-1:printed']);
  const cashSeatCard = page.getByText('Manual Cash Seat Fixture', { exact: true }).locator('xpath=../../..');
  await cashSeatCard.getByRole('button', { name: 'Print', exact: true }).click();
  await expect.poll(() => actions.slice(2)).toEqual(['manual-cash-0:claim', 'manual-cash-0:printed']);
  await expect(page.getByText('Manual Cash Transfer Fixture', { exact: true })).toBeVisible();
});

test('Tournament Registration auto-prints tournament buy-in receipts immediately without clicking Print', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  const TOURNAMENT_ID = '22222222-2222-4222-8222-222222222222';
  await installStaffSession(context, { withMockStarPrinter: true });

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path.endsWith('/floor-view')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tournament: {
                id: TOURNAMENT_ID,
                venue_id: 990001,
                name: 'Saturday Night Turbo',
                status: 'registering',
                buyin_amount: 100,
                buyin_fee: 20,
                starting_chips: 20000,
                settings: { receipts: { player: true, dealer: true, cage: true } },
              },
              stats: { total_entries: 1, late_reg_open: true },
              clock: { current_level: 0, clock_state: { remaining_seconds: 900 } },
              entries: [],
            },
          },
        });
      }
      if (path === '/members/search') {
        return route.fulfill({ headers, json: { success: true, data: { members: [] } } });
      }
      if (path.endsWith('/register') && route.request().method() === 'POST') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              entry: { id: '33333333-3333-4333-8333-333333333333', table_number: 5, seat_number: 2 },
              seat_assignment: { table_number: 5, seat_number: 2 },
              is_alternate: false,
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/commander/td/${TOURNAMENT_ID}/register`);

  await page.getByPlaceholder(/Scan Member Card/i).fill('Chris AutoPrint');
  await page.getByRole('button', { name: /Register "Chris AutoPrint" As A Walk-In/i }).click();
  await page.getByRole('button', { name: 'Register Player', exact: true }).click();

  await expect(page.getByText(/Buy-In And Seat Ticket Auto-Printed/i)).toBeVisible();
  // The player's and the dealer's copy, printed directly to the Star TSP100III: two until a desk chooses three
  await expect.poll(async () => page.evaluate(() => ((window as unknown as Record<string, unknown>).__starUsbLog as unknown[]).length)).toBe(2);
});

for (const copyCount of [1, 2, 3]) {
  test(`Tournament Registration with ${copyCount} selected prints ${Math.max(2, copyCount)} copies in the browser fallback`, async ({ page, context, baseURL }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
    const TOURNAMENT_ID = '44444444-4444-4444-8444-444444444444';
    await installStaffSession(context, { withMockStarPrinter: false });
    await context.addInitScript((tournament) => {
      localStorage.setItem('commander_pos_print_settings', JSON.stringify({
        receiptCopyCount: { tournament },
        dualCopyTournament: true,
        receiptLang: 'en',
      }));
    }, copyCount);

    const queuedCopies: { copyLabel: string; isReprint: boolean }[] = [];
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (url.pathname.startsWith('/api/')) {
        const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
        if (path.endsWith('/floor-view')) {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                tournament: {
                  id: TOURNAMENT_ID,
                  venue_id: 990001,
                  name: 'Sunday Freezeout',
                  status: 'registering',
                  buyin_amount: 200,
                  buyin_fee: 30,
                  starting_chips: 25000,
                  settings: { receipts: { player: true, dealer: false, cage: false } },
                },
                stats: { total_entries: 1, late_reg_open: true },
                clock: { current_level: 0, clock_state: { remaining_seconds: 900 } },
                entries: [],
              },
            },
          });
        }
        if (path === '/print-jobs' && route.request().method() === 'POST') {
          queuedCopies.push(...route.request().postDataJSON().receipts);
          return route.fulfill({ headers, json: { success: true, data: {} } });
        }
        if (path === '/members/search') {
          return route.fulfill({ headers, json: { success: true, data: { members: [] } } });
        }
        if (path.endsWith('/register') && route.request().method() === 'POST') {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                entry: { id: '55555555-5555-4555-8555-555555555555', table_number: 2, seat_number: 8 },
                seat_assignment: { table_number: 2, seat_number: 8 },
                is_alternate: false,
              },
            },
          });
        }
        return route.fulfill({ headers, json: { success: true, data: {} } });
      }
      if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
      if (url.origin !== origin) return route.abort('blockedbyclient');
      return route.continue();
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/commander/td/${TOURNAMENT_ID}/register`);

    await page.getByPlaceholder(/Scan Member Card/i).fill('Chris FallbackPrint');
    await page.getByRole('button', { name: /Register "Chris FallbackPrint" As A Walk-In/i }).click();
    await page.getByRole('button', { name: 'Register Player', exact: true }).click();

    await expect(page.getByText(/Buy-In And Seat Ticket Auto-Printed/i)).toBeVisible();
    await expect.poll(async () => page.evaluate(() => ((window as unknown as Record<string, unknown>).__commanderPrintFrames as string[]).length)).toBe(1);
    const printedHtml = await page.evaluate(() => ((window as unknown as Record<string, unknown>).__commanderPrintFrames as string[])[0] || '');
    expect(printedHtml).toContain('CHRIS FALLBACKPRINT');
    expect(printedHtml).toContain('TOURNAMENT BUY-IN RECEIPT');
    const copyLabels = await page.evaluate((html) => Array.from(
      new DOMParser().parseFromString(html, 'text/html').querySelectorAll('.copy-label'),
      (label) => label.textContent?.trim(),
    ), printedHtml);
    const expectedCopies = ['PLAYER COPY', 'DEALER COPY', 'CASHIER / CASINO COPY'].slice(0, Math.max(2, copyCount));
    expect(copyLabels).toEqual(expectedCopies);

    await page.evaluate(() => localStorage.setItem('commander_pos_print_settings', JSON.stringify({
      receiptCopyCount: { tournament: 1 },
    })));
    await page.getByRole('button', { name: 'Reprint Thermal Ticket' }).click();
    await expect.poll(() => queuedCopies.map(({ copyLabel, isReprint }) => ({ copyLabel, isReprint })))
      .toEqual(expectedCopies.map((copyLabel) => ({ copyLabel, isReprint: true })));
  });
}

test('Print Station in Desktop app auto-discovers router Star TSP100III (TSP143IIILAN) and auto-prints queued tournament receipts over TCP 9100 with zero clicks', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await installStaffSession(context, { withMockLanStarPrinter: true });

  const job = {
    id: 'job-lan-tsp100-1',
    venue_id: 990001,
    job_type: 'buyin',
    status: 'queued',
    title: 'Buy-In Receipt, Router Star Player',
    receipt_count: 2,
    created_at: new Date().toISOString(),
    payload: {
      receipts: [
        {
          copyLabel: 'PLAYER COPY',
          venue_name: 'Fixture Poker Club',
          tournament_name: 'Router LAN Deepstack',
          player_name: 'Router Star Player',
          buyin_amount: 150,
          buyin_fee: 25,
          table_number: 4,
          seat_number: 3,
          receipt_num: 'LAN91001',
        },
        {
          copyLabel: 'DEALER COPY',
          venue_name: 'Fixture Poker Club',
          tournament_name: 'Router LAN Deepstack',
          player_name: 'Router Star Player',
          buyin_amount: 150,
          buyin_fee: 25,
          table_number: 4,
          seat_number: 3,
          receipt_num: 'LAN91001',
        },
      ],
    },
  };
  const actions: string[] = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/print-jobs') {
        const queued = job.status === 'queued' ? [job] : [];
        const all = [job];
        const statusParam = url.searchParams.get('status');
        return route.fulfill({ headers, json: { success: true, data: { jobs: statusParam === 'queued' ? queued : all } } });
      }
      if (path === `/print-jobs/${job.id}`) {
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON() || {};
          actions.push(body.action);
          if (body.action === 'claim') job.status = 'printing';
          if (body.action === 'printed') job.status = 'printed';
        }
        return route.fulfill({ headers, json: { success: true, data: { job } } });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/print-station');

  // Auto-discovered router Star TSP100III over LAN 192.168.1.50:9100 in Star Graphic Mode
  await expect(page.getByTestId('thermal-printer-status')).toContainText(
    'Star TSP100III (TSP143IIILAN) Connected (LAN 192.168.1.50:9100, Star Graphic)'
  );
  await expect(page.getByTestId('scan-lan-printers-btn')).toBeVisible();

  // Both copies auto-printed straight to TCP 9100 with zero clicks
  await expect.poll(async () => page.evaluate(() => ((window as unknown as Record<string, unknown>).__starLanLog as unknown[]).length)).toBe(2);
  const lanLogs = await page.evaluate(() => (window as unknown as Record<string, unknown>).__starLanLog as Array<{ host: string; port: number; headerHex: string; trailerHex: string; length: number }>);
  for (const entry of lanLogs) {
    expect(entry.host).toBe('192.168.1.50');
    expect(entry.port).toBe(9100);
    expect(entry.headerHex).toBe('1b2a7252');
    expect(entry.trailerHex).toBe('1b0c041b2a7242');
    expect(entry.length).toBeGreaterThan(2000);
  }
  await expect.poll(() => actions).toEqual(['claim', 'printed']);

  // Manual IP override connects to another LAN IP cleanly
  await page.getByTestId('lan-printer-ip-input').fill('192.168.1.77');
  await page.getByTestId('connect-lan-printer-btn').click();
  await expect(page.getByTestId('thermal-printer-status')).toContainText('LAN 192.168.1.77:9100, Star Graphic');

  // Silent Desktop OS printer selector is visible and persists choice
  const silentSelect = page.getByTestId('desktop-silent-printer-select');
  await expect(silentSelect).toBeVisible();
  await silentSelect.selectOption('Star_TSP143III');
  await expect(silentSelect).toHaveValue('Star_TSP143III');
});

test('Regular web browser Print Station connects to localhost Companion Print Bridge (127.0.0.1:18100), shows Scan Router button, and ignores E-Seek M280v2 ID scanner', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await installStaffSession(context, { withMockStarPrinter: false, withMockLanStarPrinter: false });

  // Inject a paired E-Seek M280v2 WebUSB scanner (VID 0x28A6) to prove Print Station never claims it
  await context.addInitScript(() => {
    const fakeM280 = {
      vendorId: 0x28a6,
      productId: 0x0282,
      manufacturerName: 'E-Seek',
      productName: 'M280V2',
      opened: false,
      configurations: [{ configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 0xff, endpoints: [{ direction: 'in', type: 'bulk', endpointNumber: 6 }] }] }] }],
      async open() { throw new Error('M280V2 scanner must never be opened by receipt printer bridge'); },
    };
    Object.defineProperty(navigator, 'usb', {
      configurable: true,
      value: {
        async getDevices() { return [fakeM280]; },
        addEventListener() {},
        removeEventListener() {},
      },
    });
  });

  const bridgeRawCalls: Array<{ host: string; port: number; bytesBase64: string }> = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    // Simulate Club Commander Desktop v1.1.5 localhost companion print bridge on 127.0.0.1:18100
    if (url.origin === 'http://127.0.0.1:18100') {
      if (url.pathname === '/health') {
        return route.fulfill({ headers, json: { ok: true, service: 'club-commander-print-bridge', version: '1.1.5', capabilities: { lanDiscovery: true, rawTcp9100: true, silentOsPrint: true } } });
      }
      if (url.pathname === '/discover') {
        return route.fulfill({
          headers,
          json: {
            ok: true,
            printers: [
              { host: '192.168.0.210', port: 9100, name: 'Brother QL-820NWB', manufacturer: 'Brother', model: 'Office / Label Printer', protocol: 'escpos', isStarTsp100: false, isThermalReceiptPrinter: false },
              { host: '192.168.0.88', port: 9100, name: 'Star TSP100III (TSP143IIILAN)', manufacturer: 'Star Micronics', model: 'TSP143IIILAN', protocol: 'star-graphic', isStarTsp100: true, isThermalReceiptPrinter: true },
            ],
            scannedSubnets: ['192.168.0.0/24'],
          },
        });
      }
      if (url.pathname === '/system-printers') {
        return route.fulfill({
          headers,
          json: {
            ok: true,
            printers: [
              { name: 'Brother_QL_820NWB', displayName: 'Brother QL-820NWB', isDefault: true, isStarTsp100: false, isThermalReceiptPrinter: false },
            ],
          },
        });
      }
      if (url.pathname === '/print-raw') {
        const body = route.request().postDataJSON() || {};
        bridgeRawCalls.push({ host: body.host, port: body.port, bytesBase64: body.bytesBase64 });
        return route.fulfill({ headers, json: { ok: true, printed: true, bytesSent: 3000, host: body.host, port: body.port } });
      }
      return route.fulfill({ status: 404, headers, json: { ok: false } });
    }

    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/print-jobs') return route.fulfill({ headers, json: { success: true, data: { jobs: [] } } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/print-station');

  // Even in a regular web browser (zero Electron preload), Scan Router For Star TSP100III appears and connects Star TSP100III (never M280V2, never Brother)!
  await expect(page.getByTestId('scan-lan-printers-btn')).toBeVisible();
  await expect(page.getByTestId('thermal-printer-status')).toContainText('Star TSP100III (TSP143IIILAN) Connected (LAN 192.168.0.88:9100, Star Graphic)');
  await expect(page.getByTestId('thermal-printer-status')).not.toContainText('M280V2');

  // Clicking Print Test Receipt sends Star Graphic Mode bytes over the browser localhost bridge
  await page.getByRole('button', { name: /Print Test Receipt/i }).click();
  await expect.poll(() => bridgeRawCalls.length).toBe(1);
  expect(bridgeRawCalls[0].host).toBe('192.168.0.88');
  expect(bridgeRawCalls[0].port).toBe(9100);
});

test('Print Station keeps one tournament receipt standard and offers 3 print samples, checks Star ASB health, kicks cash drawer, logs audit reprints, and Downloads shows live Print Bridge Connected badge', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await installStaffSession(context, { withMockStarPrinter: false, withMockLanStarPrinter: false });

  const bridgeCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    if (url.origin === 'http://127.0.0.1:18100') {
      const body = route.request().method() === 'POST' ? (route.request().postDataJSON() || {}) : {};
      bridgeCalls.push({ path: url.pathname, body });
      if (url.pathname === '/health') {
        return route.fulfill({
          headers,
          json: {
            ok: true,
            service: 'club-commander-print-bridge',
            version: '1.1.6',
            capabilities: { lanDiscovery: true, rawTcp9100: true, silentOsPrint: true, starStatus: true, cashDrawerKick: true },
          },
        });
      }
      if (url.pathname === '/discover') {
        return route.fulfill({
          headers,
          json: {
            ok: true,
            printers: [
              { host: '192.168.0.80', port: 9100, name: 'Star TSP100III (TSP143IIIW)', manufacturer: 'Star Micronics', model: 'TSP143IIIW', protocol: 'star-graphic', isStarTsp100: true, isThermalReceiptPrinter: true },
            ],
            scannedSubnets: ['192.168.0.0/24'],
          },
        });
      }
      if (url.pathname === '/status') {
        return route.fulfill({
          headers,
          json: { ok: true, online: true, statusSupported: true, coverOpen: false, paperOut: false, paperLow: false, cutterError: false, host: '192.168.0.80', port: 9100 },
        });
      }
      if (url.pathname === '/kick-drawer') {
        return route.fulfill({ headers, json: { ok: true, kicked: true, host: '192.168.0.80', port: 9100 } });
      }
      if (url.pathname === '/print-raw') {
        return route.fulfill({ headers, json: { ok: true, printed: true, bytesWritten: 4096, host: body.host, port: body.port } });
      }
      if (url.pathname === '/system-printers') {
        return route.fulfill({ headers, json: { ok: true, printers: [] } });
      }
      return route.fulfill({ status: 404, headers, json: { ok: false } });
    }

    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/print-jobs') return route.fulfill({ headers, json: { success: true, data: { jobs: [] } } });
      if (path === '/desktop-release') {
        return route.fulfill({
          headers,
          json: {
            available: true,
            release: { version: '1.1.6', publishedAt: '2026-12-13T00:00:00Z', platforms: { mac: [], windows: [], linux: [] } },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/print-station');

  // All 3 casino tournament receipt templates render cleanly
  await expect(page.getByTestId('tournament-template-picker')).toBeVisible();
  await expect(page.getByTestId('template-card-classic-casino')).toBeVisible();
  await expect(page.getByTestId('template-card-championship-mspt')).toBeVisible();
  await expect(page.getByTestId('template-card-modern-high-contrast')).toBeVisible();

  // The production standard is fixed across workstations and reloads.
  await expect(page.getByTestId('standard-badge-classic-casino')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('standard-badge-classic-casino')).toBeVisible();

  // Live Star ASB diagnostic health check
  await page.getByTestId('check-star-health-btn').click();
  await expect(page.getByTestId('star-health-status-pill')).toContainText('Online And Ready');

  // Print sample receipt -> sends Star Graphic Mode bytes -> logs to Recent Print Audit Log -> 1-click Reprint works
  await page.getByTestId('print-sample-template-modern-high-contrast').click();
  await expect.poll(() => bridgeCalls.filter((c) => c.path === '/print-raw').length).toBe(1);
  await expect(page.getByTestId('print-audit-row').first()).toBeVisible();
  await page.getByTestId('reprint-audit-btn').first().click();
  await expect.poll(() => bridgeCalls.filter((c) => c.path === '/print-raw').length).toBe(2);

  // Cash Drawer DK Kick test fires POST /kick-drawer
  await page.getByTestId('test-cash-drawer-kick-btn').click();
  await expect.poll(() => bridgeCalls.filter((c) => c.path === '/kick-drawer').length).toBe(1);

  // First-time Star TSP100IIIW Wi-Fi setup guide expands cleanly
  await page.getByTestId('toggle-star-setup-guide-btn').click();
  await expect(page.getByText(/http:\/\/192\.168\.10\.1/i)).toBeVisible();

  // Downloads page shows live Print Bridge Connected (v1.1.6) status badge
  await page.goto('/commander/downloads');
  await expect(page.getByTestId('downloads-print-bridge-badge')).toContainText('Print Bridge Connected (v1.1.6)');
});

test('Phase 6 Hardening: rejects invalid Desk Routing IP, reprints Audit Log on browser-only stations with *** REPRINT ***, and detects Desktop appVersion on Downloads', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await installStaffSession(context, { withMockStarPrinter: false, withMockLanStarPrinter: false });

  await context.addInitScript(() => {
    (window as unknown as Record<string, unknown>).clubCommanderDesktop = { appVersion: '1.1.7' };
  });

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.origin === 'http://127.0.0.1:18100') return route.abort('connectionrefused');
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/print-jobs') return route.fulfill({ headers, json: { success: true, data: { jobs: [] } } });
      if (path === '/desktop-release') {
        return route.fulfill({
          headers,
          json: {
            available: true,
            release: { version: '1.1.7', publishedAt: '2026-12-13T00:00:00Z', platforms: { mac: [], windows: [], linux: [] } },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/print-station');

  // 1. Invalid Desk Routing IP shows clear validation toast instead of silently wiping input
  await page.locator('#desk-ip-cage').fill('192.168.999.999');
  await page.getByTestId('save-desk-routing-btn').click();
  await expect(page.getByText(/Enter A Valid Local Network IPv4 Address/i)).toBeVisible();
  await expect(page.locator('#desk-ip-cage')).toHaveValue('192.168.999.999');

  // 2. Browser-only sample print -> Audit Log entry -> 1-click Reprint works via fallback HTML with *** REPRINT ***
  await page.getByTestId('print-sample-template-classic-casino').click();
  await expect.poll(async () => page.evaluate(() => ((window as unknown as Record<string, unknown>).__commanderPrintFrames as string[]).length)).toBe(1);
  await expect(page.getByTestId('print-audit-row').first()).toBeVisible();

  await page.getByTestId('reprint-audit-btn').first().click();
  await expect.poll(async () => page.evaluate(() => ((window as unknown as Record<string, unknown>).__commanderPrintFrames as string[]).length)).toBe(2);
  const reprintHtml = await page.evaluate(() => ((window as unknown as Record<string, unknown>).__commanderPrintFrames as string[])[1] || '');
  expect(reprintHtml).toContain('data-fallback-receipt="1"');
  expect(reprintHtml).toContain('*** REPRINT ***');

  // 3. Downloads page reads window.clubCommanderDesktop.appVersion -> displays Up To Date (1.1.7)
  await page.goto('/commander/downloads');
  await expect(page.locator('[data-desktop-runtime]')).toContainText('Up To Date (1.1.7)');
});

test('Phase 7 POS v2.0: selectable 3 templates + venue cloud save, paper-roll gauge, calibration card, Desktop spool retry, firewall check, CloudPRNT, System Info fleet, and Members keyboard nav + Quick Reprint Strip', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await installStaffSession(context, { withMockStarPrinter: false, withMockLanStarPrinter: false });

  const bridgeCalls: Array<{ path: string; method: string; body: Record<string, unknown> }> = [];
  const apiCalls: Array<{ path: string; method: string; body: Record<string, unknown> }> = [];
  let spoolJobs = [
    { id: 'sp-e2e-1', title: 'Buy-In Slip (Offline)', host: '192.168.0.80', port: 9100, attempts: 1, lastError: 'ETIMEDOUT', createdAt: new Date().toISOString() },
  ];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    if (url.origin === 'http://127.0.0.1:18100') {
      const body = ['POST', 'PUT'].includes(route.request().method()) ? (route.request().postDataJSON() || {}) : {};
      bridgeCalls.push({ path: url.pathname, method: route.request().method(), body });
      if (url.pathname === '/health') {
        return route.fulfill({
          headers,
          json: {
            ok: true,
            service: 'club-commander-print-bridge',
            version: '1.1.8',
            updateStatus: 'up-to-date',
            capabilities: {
              lanDiscovery: true,
              rawTcp9100: true,
              rawTcp9100Batch: true,
              silentOsPrint: true,
              starStatus: true,
              starHttpStatus: true,
              cashDrawerKick: true,
              starBuzzer: true,
              diskSpool: true,
              networkDiagnostics: true,
            },
          },
        });
      }
      if (url.pathname === '/discover') {
        return route.fulfill({
          headers,
          json: {
            ok: true,
            printers: [
              { host: '192.168.0.80', port: 9100, mac: '00:1D:12:C9:4C:8E', firmware: 'V2.3', name: 'Star TSP100III (TSP143IIIW)', manufacturer: 'Star Micronics', model: 'TSP143IIIW', protocol: 'star-graphic', isStarTsp100: true, isThermalReceiptPrinter: true },
            ],
            scannedSubnets: ['192.168.0.0/24'],
          },
        });
      }
      if (url.pathname === '/status') {
        return route.fulfill({
          headers,
          json: { ok: true, online: true, statusSupported: true, statusSource: 'http-prnstas', coverOpen: false, paperOut: false, paperLow: false, cutterError: false, host: '192.168.0.80', port: 9100 },
        });
      }
      if (url.pathname === '/spool') {
        return route.fulfill({ headers, json: { ok: true, count: spoolJobs.length, items: spoolJobs } });
      }
      if (url.pathname === '/spool/retry') {
        const retried = spoolJobs.length;
        spoolJobs = [];
        return route.fulfill({ headers, json: { ok: true, succeeded: retried, remaining: 0 } });
      }
      if (url.pathname === '/diagnostics/network') {
        return route.fulfill({
          headers,
          json: {
            ok: true,
            platform: 'darwin',
            subnets: ['192.168.0.0/24'],
            udpBroadcastOk: true,
            udpError: null,
            target: {
              host: '192.168.0.80',
              port: 9100,
              tcpReachable: true,
              tcpLatencyMs: 9,
              statusSupported: true,
              statusSource: 'http-prnstas',
              online: true,
              coverOpen: false,
              paperOut: false,
              paperLow: false,
              cutterError: false,
            },
            firewallHint: null,
          },
        });
      }
      if (url.pathname === '/print-raw') {
        return route.fulfill({ headers, json: { ok: true, printed: true, bytesWritten: 4096, host: body.host, port: body.port } });
      }
      if (url.pathname === '/system-printers') {
        return route.fulfill({ headers, json: { ok: true, printers: [] } });
      }
      return route.fulfill({ status: 404, headers, json: { ok: false } });
    }

    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      const body = ['POST', 'PUT'].includes(route.request().method()) ? (route.request().postDataJSON() || {}) : {};
      apiCalls.push({ path, method: route.request().method(), body });
      if (path === '/print-jobs') return route.fulfill({ headers, json: { success: true, data: { jobs: [] } } });
      if (path === '/print-jobs/audit') return route.fulfill({ headers, json: { success: true, data: { logged: true, reprint_number: 1 } } });
      if (path === '/settings') {
        if (route.request().method() === 'POST' && body.action === 'rotate_cloudprnt_token') {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: { cloudprnt_url: 'https://commander.smarter.poker/api/commander/print-jobs/cloudprnt?venue_id=990001&token=test_token_1234567890' },
            },
          });
        }
        return route.fulfill({ headers, json: { success: true, data: { pos_print_settings: {} } } });
      }
      if (path === '/desktop-release') {
        return route.fulfill({ headers, json: { available: true, release: { version: '1.1.8', publishedAt: '2026-12-13T16:30:00Z', platforms: { mac: [], windows: [], linux: [] } } } });
      }
      if (path === '/system-info') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              version: '2.0.0',
              commit_sha: 'testsha',
              environment: 'production',
              venue: { id: 990001, name: 'Fixture Poker Club', timezone: 'America/Chicago', created_at: '2026-01-01T00:00:00Z' },
              counts: { tables: 10, active_staff: 4, active_games: 3, total_members: 120 },
              health: { database: 'ok' },
              displays: { total: 2, online: 2, offline: 0, devices: [] },
              print_queue: { pending: 0, failed: 0, last_printed_at: null },
              recent_log: [],
            },
          },
        });
      }
      if (path === '/members') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              total: 2,
              members: [
                { id: 'mem-kb-1', first_name: 'Alice', last_name: 'Alpha', member_number: 'M-101', membership_status: 'active', membership_tier: 'vip', time_balance_minutes: 120, comp_balance: 25 },
                { id: 'mem-kb-2', first_name: 'Bob', last_name: 'Beta', member_number: 'M-102', membership_status: 'active', membership_tier: 'monthly', time_balance_minutes: 60, comp_balance: 10 },
              ],
            },
          },
        });
      }
      if (path === '/members/mem-kb-2') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              member: { id: 'mem-kb-2', first_name: 'Bob', last_name: 'Beta', member_number: 'M-102', membership_status: 'active', membership_tier: 'monthly', time_balance_minutes: 60, comp_balance: 10 },
              receipts: [],
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/print-station');

  // 1. Desktop v1.1.8 Disk Spool banner surfaces waiting offline slip -> 1-click Retry All drains it
  await expect(page.getByTestId('desktop-print-spool-banner')).toBeVisible();
  await page.getByTestId('retry-all-desktop-spool-btn').click();
  await expect.poll(() => bridgeCalls.some((c) => c.path === '/spool/retry')).toBe(true);
  await expect(page.getByTestId('desktop-print-spool-banner')).toBeHidden();

  // 2. Selectable 3 templates -> switch standard to Championship MSPT -> Save As Venue Standard syncs PUT /api/settings
  await page.getByTestId('select-template-championship-mspt').click();
  await expect(page.getByTestId('standard-badge-championship-mspt')).toBeVisible();
  await page.getByTestId('save-venue-pos-profile-btn').click();
  await expect.poll(() => apiCalls.some((c) => c.path === '/settings' && c.method === 'PUT' && Boolean((c.body as Record<string, unknown>).pos_print_settings))).toBe(true);

  // 3. Calibration Card, Paper-Roll Fuel Gauge reset, Firewall Check, Cut Mode, Margin Trim, CloudPRNT
  await page.getByTestId('print-calibration-card-btn').click();
  await expect.poll(() => bridgeCalls.some((c) => c.path === '/print-raw')).toBe(true);
  await expect(page.getByTestId('paper-roll-fuel-gauge')).toBeVisible();
  await page.getByTestId('reset-paper-roll-btn').click();

  await page.getByTestId('run-network-diag-btn').click();
  await expect(page.getByTestId('network-diagnostics-output')).toContainText('9ms');

  await page.getByTestId('cut-mode-full').click();
  await page.getByTestId('margin-trim-compact').click();
  await page.getByTestId('toggle-star-buzzer').click();
  await page.getByTestId('toggle-1d-barcode').click();

  await page.getByTestId('generate-cloudprnt-url-btn').click();
  await expect(page.getByText(/cloudprnt\?venue_id=990001/i)).toBeVisible();

  // 4. System Info mounts Workstation Thermal Print Fleet card (owner PIN unlocked for SENSITIVE_ROUTES gate)
  await page.evaluate(() => {
    sessionStorage.setItem('pin_unlock_/commander/system-info', 'true');
  });
  await page.goto('/commander/system-info');
  await expect(page.getByTestId('system-print-fleet-card')).toBeVisible();
  await expect(page.getByTestId('system-print-fleet-card')).toContainText('v1.1.8');

  // 5. Members desktop row keyboard ArrowDown + Enter navigates directly to Bob Beta's profile with Quick Reprint Strip
  await page.goto('/commander/members');
  const firstRow = page.locator('tr[data-member-row="mem-kb-1"]');
  await expect(firstRow).toBeVisible();
  await firstRow.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/commander\/members\/mem-kb-2/);
  await expect(page.getByTestId('member-quick-reprint-strip')).toBeVisible();
});

test('Print Station holds an uncertain batch and queues only the selected missing copy', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await installStaffSession(context, { withMockStarPrinter: true });
  const actions: string[] = [];
  let suppliedCopies: Array<Record<string, unknown>> = [];
  type Job = {
    id: string, venue_id: number, job_type: string, status: string, title: string,
    receipt_count: number, created_at: string, payload: Record<string, unknown>,
    source?: string, error?: string,
  };
  const issued = new Date().toISOString();
  const parent: Job = {
    id: 'job-review-original', venue_id: 990001, job_type: 'buyin', status: 'queued',
    title: 'QA Tournament Receipt', receipt_count: 3, created_at: issued,
    payload: { receipts: ['PLAYER COPY', 'DEALER COPY', 'CASHIER / CASINO COPY'].map((copyLabel) => ({
      copyLabel, venue_name: 'Fixture Poker Club', tournament_name: 'QA Tournament',
      player_name: 'Sample Player', buyin_amount: 100, table_number: 12, seat_number: 4, timestamp: issued,
    })) },
  };
  let child: Job | null = null;
  let copyIndex: number | null = null;

  // The first copy is sent. Every transfer for the second copy fails until staff
  // selects the third copy for recovery. Fixture APIs are kept off the network.
  await context.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', async () => {
      const fixture = window as unknown as Record<string, any>;
      const usb = (navigator as unknown as Record<string, any>).usb;
      if (!usb) return;
      const devices = await usb.getDevices();
      const device = devices[0];
      if (!device) return;
      const send = device.transferOut.bind(device);
      device.transferOut = async (...args: unknown[]) => {
        if (!fixture.__allowRecovery && fixture.__starUsbLog?.length === 1) {
          throw new Error('Synthetic write timed out');
        }
        return send(...args);
      };
    }, { once: true });
  });

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    if (path === '/print-jobs') {
      const jobs = child ? [parent, child] : [parent];
      return route.fulfill({ json: { success: true, data: { jobs: jobs.filter((job) =>
        (url.searchParams.get('status') || 'queued').split(',').includes(job.status)
      ) } } });
    }
    if (path.startsWith('/print-jobs/')) {
      const job = path.endsWith(parent.id) ? parent : child;
      if (!job) return route.fulfill({ status: 404, json: { success: false } });
      if (route.request().method() === 'POST') {
        const request = route.request().postDataJSON();
        actions.push(`${job.id}:${request.action}`);
        if (request.action === 'claim') job.status = 'printing';
        if (request.action === 'printed') job.status = 'printed';
        if (request.action === 'review') {
          expect(request.copies).toBeUndefined();
          expect(request.copy_count).toBe(3);
          suppliedCopies = (parent.payload.receipts as Array<Record<string, unknown>>).map((receipt) => ({
            ...receipt, title: parent.title, lines: [{ label: 'Player', value: receipt.player_name }],
          }));
          expect(request.sent).toBe(1);
          expect(request.uncertain).toBe(true);
          job.error = 'Printer Delivery Needs Review';
          job.payload.print_delivery_review = { copies: suppliedCopies.map((receipt, index) => ({
            receipt, state: index === 0 ? 'sent' : index === 1 ? 'unknown' : 'unsent',
          })) };
        }
        if (request.action === 'recover_copy') {
          copyIndex = request.copy_index;
          child = {
            ...parent, id: 'job-review-child', status: 'queued', error: undefined,
            receipt_count: 1, source: 'print_recovery',
            payload: { receipts: [{ ...suppliedCopies[copyIndex!], receipt_kind: 'prepared_print_copy' }], print_role: 'tournament' },
          };
          return route.fulfill({ json: { success: true, data: { job: child } } });
        }
      }
      return route.fulfill({ json: { success: true, data: { job } } });
    }
    return route.fulfill({ json: { success: true, data: {} } });
  });

  await page.goto('/commander/print-station');
  const review = page.getByRole('region', { name: 'Receipt Copy Review' });
  await expect(review).toBeVisible();
  await expect(review.getByText('Delivery Unknown', { exact: true })).toBeVisible();
  await expect(review.getByText('Not Sent', { exact: true })).toBeVisible();
  expect(actions).toEqual(['job-review-original:claim', 'job-review-original:review']);
  await page.evaluate(() => { (window as unknown as Record<string, unknown>).__allowRecovery = true; });
  await review.getByRole('button', { name: 'Queue Missing Copy' }).click();
  await expect.poll(() => copyIndex).toBe(2);
  await expect.poll(() => actions).toContain('job-review-child:printed');
  expect(actions).not.toContain('job-review-original:printed');
  expect(actions).not.toContain('job-review-original:requeue');
});

test('Director reprints one verified original ticket on the browser printer without a new sale',async ({page,context,baseURL})=>{
  const origin=new URL(baseURL || 'http://127.0.0.1:3199').origin;
  const id='44444444-4444-4444-8444-444444444444';
  const entry={entry_id:'55555555-5555-4555-8555-555555555555',player_name:'Chris Receipt',status:'active',table_number:4,seat_number:3};
  const tournament={id,name:'Sunday Freezeout',venue_id:990001,status:'running',buyin_amount:200,buyin_fee:30};
  let sales=0;
  await installStaffSession(context,{withMockStarPrinter:false});
  await context.addInitScript(()=>{
    localStorage.setItem('commander_pos_print_settings',JSON.stringify({receiptCopyCount:{tournament:1},receiptLang:'en'}));
  });
  await context.route('**/*',async route=>{
    const req=route.request();
    const u=new URL(req.url());
    const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET, POST, OPTIONS'};
    if(req.method()==='OPTIONS') return route.fulfill({status:204,headers});
    if(u.pathname.startsWith('/api/')){
      let data:unknown={};
      if(u.pathname.endsWith('/settings')) data={venue_id:990001,venue_profile:{id:990001,name:'Lakeside Poker Room'}};
      if(u.pathname.endsWith('/floor-view')) data={tournament,stats:{},tables:[],entries:[entry],
        entries_page:{offset:0,returned:1,total:1,has_more:false,next_offset:null}};
      if(u.pathname.endsWith('/register') && req.method()==='POST') sales++;
      if(u.pathname.endsWith('/entries/'+entry.entry_id+'/receipt')) data={...entry,isReprint:true,receipt_num:'55555555',
        tournament_name:tournament.name,entry_number:'55555555',buyin_amount:45,buyin_fee:5,buyin_method:'cash',timestamp:'2026-12-01T16:00:00Z'};
      return route.fulfill({headers,json:{success:true,data}});
    }
    if(u.pathname.startsWith('/rest/v1/')) return route.fulfill({headers,json:[]});
    if(u.origin!==origin) return route.fulfill({status:204,body:''});
    return route.continue();
  });
  await page.goto('/commander/td/'+id+'/register');
  await page.getByRole('button',{name:'Print Receipt',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Print Receipt'});
  await dialog.getByRole('button',{name:/Chris Receipt/}).click();
  await expect(dialog.getByText('$45')).toBeVisible();
  await dialog.getByRole('button',{name:'Reprint Buy-In Receipt'}).click();
  await expect(dialog.getByText('Reprint Sent For Ticket 55555555')).toBeVisible();
  const frames=await page.evaluate(()=>((window as unknown as Record<string,unknown>).__commanderPrintFrames as string[]));
  expect(frames).toHaveLength(1);
  expect(frames[0].toUpperCase()).toContain('LAKESIDE POKER ROOM');
  expect(frames[0]).toContain('CHRIS RECEIPT');
  expect(frames[0]).toContain('REPRINT');
  expect(frames[0]).toContain('55555555');
  expect(sales).toBe(0);
});
