import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

async function installStaffSession(context: BrowserContext, { withMockStarPrinter = false } = {}) {
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(({ mockStar }) => {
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
  }, { mockStar: withMockStarPrinter });
}

test('Print Station auto-prints queued tournament receipts directly to recognized Star TSP100III with zero clicks', async ({ page, context, baseURL }) => {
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
  await expect.poll(() => actions).toEqual(['claim', 'printed']);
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
  // All 3 enabled copies (Player, Dealer, Cage) auto-printed directly to Star TSP100III
  await expect.poll(async () => page.evaluate(() => ((window as unknown as Record<string, unknown>).__starUsbLog as unknown[]).length)).toBe(3);
});

test('Tournament Registration falls back to zero-popup hidden-iframe auto-print when no USB printer is paired', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  const TOURNAMENT_ID = '44444444-4444-4444-8444-444444444444';
  await installStaffSession(context, { withMockStarPrinter: false });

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
  expect(printedHtml).toContain('CUSTOMER COPY');
});
