import { test, expect, type BrowserContext, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

async function sendHardwareBurst(page: Page, text: string, { withEnter = true, delayMs = 8 } = {}) {
  for (const ch of text) {
    if (ch === '\n') {
      await page.keyboard.press('Enter');
    } else {
      await page.keyboard.down(ch);
      await page.keyboard.up(ch);
    }
    if (delayMs > 0) await page.waitForTimeout(delayMs);
  }
  if (withEnter) {
    await page.keyboard.press('Enter');
  }
}

async function setupStaffSession(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'staff-qr-e2e',
      venue_id: 990001,
      role: 'owner',
      display_name: 'Desk Owner',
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
    localStorage.setItem('commander_scan_sound_enabled', 'false');
  });
  return origin;
}

test('Socket S740 Bluetooth HID QR scan on Waitlist Desk opens 1-Tap Check-In Bar without navigating away', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  const patchedWaitlist: Array<Record<string, unknown>> = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/members/scan') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              member: {
                id: 'mem-qr-1',
                first_name: 'Elena',
                last_name: 'Vargas',
                member_number: 'CMD-1996-ELENA1',
                qr_code: 'CMD-1996-ELENA1',
                membership_status: 'active',
                membership_tier: 'vip',
                time_balance_minutes: 10,
                comp_balance: 35,
              },
            },
          },
        });
      }
      if (path === '/waitlist' && route.request().method() === 'GET') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: [
              {
                id: 'wl-elena-1',
                venue_id: 990001,
                member_id: 'mem-qr-1',
                player_name: 'Elena Vargas',
                game_type: 'NLH',
                stakes: '1/3',
                status: 'waiting',
                checked_in_at: null,
                created_at: new Date().toISOString(),
              },
            ],
            hold_minutes: 10,
          },
        });
      }
      if (path === '/waitlist/wl-elena-1' && route.request().method() === 'PATCH') {
        const body = (route.request().postDataJSON?.() || {}) as Record<string, unknown>;
        patchedWaitlist.push(body);
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: { id: 'wl-elena-1', player_name: 'Elena Vargas', checked_in_at: body.checked_in_at },
          },
        });
      }
      if (path === '/settings') {
        return route.fulfill({ headers, json: { success: true, data: { desk_customization: { gameTypes: ['1/3 NLH'] } } } });
      }
      if (path === '/tables' || path === '/game-types') {
        return route.fulfill({ headers, json: { success: true, data: [] } });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/commander/waitlist/desk');
  await expect(page.getByText('Elena Vargas')).toBeVisible();

  // Trigger a realistic Socket S740 Bluetooth HID burst while unfocused
  await sendHardwareBurst(page, 'CMD-1996-ELENA1');

  const qrBar = page.getByTestId('waitlist-qr-action-bar');
  await expect(qrBar).toBeVisible();
  await expect(qrBar).toContainText('Elena Vargas');
  await expect(qrBar).toContainText('Low Time: 10m');
  await expect(qrBar).toContainText('Comps: $35.00');
  // Must stay on Waitlist Desk (did not navigate away)
  expect(page.url()).toContain('/commander/waitlist/desk');

  await qrBar.getByRole('button', { name: /Check In Player/i }).click();
  await expect.poll(() => patchedWaitlist.length).toBeGreaterThan(0);
  expect(patchedWaitlist[0].checked_in_at).toBeTruthy();
});

test('Cashier S740 QR scan offers the live event on the player card, then the Title 31 MTL alert and one-press registration', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  const regPayloads: Array<Record<string, unknown>> = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/members/scan') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              member: {
                id: '11111111-1111-4111-8111-1111111c0a51',
                first_name: 'Marcus',
                last_name: 'Vance',
                member_number: 'CMD-1996-MARCUS',
                qr_code: 'CMD-1996-MARCUS',
                membership_status: 'active',
                time_balance_minutes: 90,
                comp_balance: 15,
              },
            },
          },
        });
      }
      if (path === '/cashier') {
        return route.fulfill({
          headers,
          json: { success: true, business_date: '2026-12-12', data: [], summary: {} },
        });
      }
      if (path === '/cashier/title31') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              business_date: '2026-12-12',
              ctr_count: 0,
              mtl_count: 1,
              watch_count: 0,
              // Real member ids are uuids; the dialog asks for this one member by id.
              member_id: '11111111-1111-4111-8111-1111111c0a51',
              member: { player_id: '11111111-1111-4111-8111-1111111c0a51', player_name: 'Marcus Vance', cash_in: 4200, cash_out: 0, tier: 'mtl', structuring_review: false, matched_by: 'member' },
              players: [
                {
                  player_id: '11111111-1111-4111-8111-1111111c0a51',
                  player_name: 'Marcus Vance',
                  cash_in: 4200,
                  cash_out: 0,
                  tier: 'mtl',
                  structuring_review: false,
                },
              ],
            },
          },
        });
      }
      if (path === '/tournaments/live-today') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tournaments: [
                {
                  id: 'tourn-nightly-1',
                  name: 'Saturday Night Deepstack',
                  status: 'registration',
                  buyin_amount: 150,
                  buyin_fee: 25,
                  registration_open: true,
                },
              ],
            },
          },
        });
      }
      if (path === '/tournaments/player-entries') {
        return route.fulfill({ headers, json: { success: true, data: { entries: {}, tournaments: {} } } });
      }
      if (path === '/tournaments/tourn-nightly-1/register' && route.request().method() === 'POST') {
        regPayloads.push((route.request().postDataJSON?.() || {}) as Record<string, unknown>);
        return route.fulfill({
          status: 201,
          headers,
          json: {
            success: true,
            data: { entry: { id: 'ent-1', table_number: 4, seat_number: 2 } },
          },
        });
      }
      if (path === '/settings') {
        return route.fulfill({ headers, json: { success: true, data: { time_billing_rate: 12 } } });
      }
      if (path === '/membership-plans') {
        return route.fulfill({ headers, json: { success: true, data: { plans: [] } } });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/commander/cashier');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  await sendHardwareBurst(page, 'CMD-1996-MARCUS');

  // The scan shows the player with a Register key for the live event; nothing opens by itself.
  await expect(page.getByRole('region', { name: 'Selected Player Status' })).toContainText('Marcus Vance');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Register For Saturday Night Deepstack · $175', exact: true }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('cashier-title31-scan-alert')).toContainText('Title 31 MTL Threshold Reached');
  const regBtn = dialog.getByRole('button', { name: 'Register Player · $175' });
  await expect(regBtn).toBeVisible();
  await regBtn.click();

  await expect.poll(() => regPayloads.length).toBe(1);
  expect(regPayloads[0]).toMatchObject({
    member_id: '11111111-1111-4111-8111-1111111c0a51',
    player_name: 'Marcus Vance',
    qr_code: 'CMD-1996-MARCUS',
  });
  // Unlinked walk-ins must NEVER send commander_members.id as Supabase auth player_id
  expect(regPayloads[0].player_id).toBeUndefined();
});

test('Table Tablet handles ALREADY_SEATED with 1-Tap Table-to-Table Move preserving active session', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  const scanInRequests: Array<Record<string, unknown>> = [];

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => { throw new DOMException('No Camera', 'NotFoundError'); },
        enumerateDevices: async () => [],
      },
    });
  });

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/dealer/tablet-data') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              table: { id: 'tbl-1', table_number: 1, max_seats: 9, stakes: '1/3', game_type: 'NLH', status: 'in_use' },
              players: [],
              dealer: null,
              access: 'staff',
              venue_type: 'texas',
              venue_name: 'Fixture Poker Club',
            },
          },
        });
      }
      if (path === '/dealer/player-scan-in' && route.request().method() === 'POST') {
        const body = (route.request().postDataJSON?.() || {}) as Record<string, unknown>;
        scanInRequests.push(body);
        if (!body.move_existing) {
          return route.fulfill({
            status: 400,
            headers,
            json: {
              success: false,
              error: 'Already Seated At Table 3 Seat 4',
              error_code: 'ALREADY_SEATED',
              member_name: 'Devon Cross',
              current_session_id: 'sess-devon-1',
              current_table_number: 3,
              current_seat_number: 4,
              same_table: false,
            },
          });
        }
        return route.fulfill({
          status: 200,
          headers,
          json: {
            success: true,
            data: {
              moved: true,
              from_table: 3,
              from_seat: 4,
              session_id: 'sess-devon-1',
              player_name: 'Devon Cross',
              table_number: 1,
              seat_number: 1,
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/commander/tablet/1');
  await page.getByRole('button', { name: /Sit Player/i }).first().click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[placeholder*="CMD-1996"]').fill('CMD-1996-DEVON1');
  // A whole card code submits itself, so there is no button left to press.

  const transferBox = dialog.getByTestId('tablet-transfer-prompt');
  await expect(transferBox).toBeVisible();
  await expect(transferBox).toContainText('Currently Seated At Table 3 Seat 4');
  await transferBox.getByRole('button', { name: /Move From Table 3 Seat 4 To Seat 1/i }).click();

  await expect.poll(() => scanInRequests.length).toBe(2);
  expect(scanInRequests[1].move_existing).toBe(true);
  await expect(dialog).toContainText('Devon Cross Seated');
  await expect(dialog).toContainText('Moved From Table 3 Seat 4 To Table 1 Seat 1');
});

test('Settings Hardware Panel renders all 4 Socket Mobile S740 Code 128B barcodes and verifies Live Test QR burst', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/settings') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_id: 990001,
              room_open: true,
              security_gate_enabled: false,
              venue_profile: { id: 990001, name: 'Fixture Poker Club', timezone: 'America/Chicago' },
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/settings#more');

  const panel = page.getByTestId('scanner-hardware-panel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-s740-command="factory-reset"]')).toBeVisible();
  await expect(panel.locator('[data-s740-command="basic-hid"]')).toBeVisible();
  await expect(panel.locator('[data-s740-command="mobile-trigger"]')).toBeVisible();
  await expect(panel.locator('[data-s740-command="auto-stand"]')).toBeVisible();

  await sendHardwareBurst(page, 'CMD-DIAG-TEST-0001');
  await expect(panel.getByTestId('scanner-diag-results')).toContainText('Scanner Verified (Test QR Matched)');
  await expect(panel.getByTestId('scanner-bench-checklist')).toBeVisible();
});

test('Signed Receipt QR scan shows instant verification HUD and Scanner Armed pill on desktop staff routes', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/public/verify-receipt') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              authentic: true,
              kind: 'comp',
              status: 'redeem',
              amount: 25,
              amount_cents: 2500,
              voided: false,
              recipient_masked: 'Elena V.',
              receipt_label: 'Food & Beverage Comp Voucher',
              venue_name: 'Fixture Poker Club',
              audit_chain_seq: 42,
              audit_chained: true,
            },
          },
        });
      }
      if (path === '/settings') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_id: 990001,
              room_open: true,
              security_gate_enabled: false,
              venue_profile: { id: 990001, name: 'Fixture Poker Club', timezone: 'America/Chicago' },
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/settings');
  await expect(page.getByTestId('commander-scanner-armed-pill')).toBeVisible();

  await sendHardwareBurst(
    page,
    'https://commander.smarter.poker/commander/verify-receipt?t=v1.eyJrIjoiY29tcCJ9.abcdef0123456789ABCDEF'
  );
  const hud = page.getByTestId('commander-scan-result-hud');
  await expect(hud).toBeVisible();
  await expect(hud).toContainText('Authentic Receipt $25.00');
  await expect(hud).toContainText('Open Full Receipt Audit');
});

test('Table Tablet flags Wrong Tournament Table (409) and queues offline QR scans with manual Retry replay', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  let scanMode: 'wrong_table' | 'offline' | 'ok' = 'wrong_table';

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/dealer/tablet-data') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_id: 990001,
              venue_name: 'Fixture Poker Club',
              venue_type: 'texas',
              access: 'staff',
              table: { id: 'tbl-4', table_number: 4, max_seats: 9, mode: 'tournament', tournament_id: 'nightly-freezeout', status: 'in_use' },
              players: [],
              dealer: null,
              announcements: [],
            },
          },
        });
      }
      if (path === '/dealer/player-scan-in' && req.method() === 'POST') {
        if (scanMode === 'wrong_table') {
          return route.fulfill({
            status: 409,
            headers,
            json: {
              success: false,
              mode: 'tournament',
              member_name: 'Devon Cross',
              tournament_name: 'Nightly Freezeout',
              current_table_number: 8,
              current_seat_number: 3,
              error: {
                code: 'ALREADY_SEATED_OTHER_TABLE',
                message: 'Devon Cross Is Already Seated At Table 8, Seat 3.',
              },
            },
          });
        }
        if (scanMode === 'offline') {
          return route.abort('internetdisconnected');
        }
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              mode: 'tournament',
              player_name: 'Devon Cross',
              member_id: 'mem-devon',
              table_number: 4,
              seat_number: 1,
              current_chips: 20000,
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/commander/tablet/4');

  await page.getByRole('button', { name: 'Verify Player', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const manualInput = dialog.locator('input[placeholder*="CMD-1996"]');
  await expect(manualInput).toBeVisible();

  // 1. Wrong tournament table -> loud alert showing assigned Table 8 Seat 3 (and hides scan form while active)
  await manualInput.fill('CMD-990001-DEVON1');
  // A whole card code submits itself, so there is no button left to press.
  const wrongAlert = dialog.getByTestId('tablet-wrong-tournament-table-alert');
  await expect(wrongAlert).toBeVisible();
  await expect(wrongAlert).toContainText('Table 8 · Seat 3');
  await expect(manualInput).toHaveCount(0);
  await wrongAlert.getByRole('button', { name: /Scan Next Player/i }).click();
  await expect(wrongAlert).toHaveCount(0);
  await expect(manualInput).toBeVisible();

  // 2. Network drop -> queues offline scan cleanly, then explicit Retry succeeds
  scanMode = 'offline';
  await manualInput.fill('CMD-990001-DEVON2');
  // A whole card code submits itself, so there is no button left to press.
  const queueBox = dialog.getByTestId('tablet-offline-scan-queue');
  await expect(queueBox).toBeVisible();
  await expect(queueBox).toContainText('Queued Offline Scans (1)');

  scanMode = 'ok';
  await queueBox.getByRole('button', { name: /Retry Queued Scans/i }).click();
  await expect(queueBox).toHaveCount(0);
});

test('Public /commander/verify-receipt verifies signed receipt QR via standalone hardware wedge without PowerHost', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3000').origin;
  const fixtureReceiptCode = 'v1.fixture_receipt_payload.fixture_sig_00000000';
  let verifiedTokens: string[] = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/public/verify-receipt') {
        const tok = url.searchParams.get('t') || '';
        verifiedTokens.push(tok);
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              authentic: true,
              kind: 'comp',
              status: 'authentic',
              amount: 25,
              amount_cents: 2500,
              voided: false,
              amount_mismatch: false,
              recipient_masked: 'E. V.',
              receipt_label: 'Comp Voucher',
              venue_name: 'Fixture Poker Club',
              issued_at: '2026-12-13T05:00:00Z',
              audit_chain_seq: 42,
              audit_chained: true,
              audit_hash_prefix: 'a1b2c3d4',
              verified_at: '2026-12-13T05:01:00Z',
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/commander/verify-receipt');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/Receipt Verification/i);

  // Scan signed receipt URL via standalone Socket S740 hardware wedge (no PowerHost mounted on public route)
  await sendHardwareBurst(page, `https://commander.smarter.poker/commander/verify-receipt?t=${fixtureReceiptCode}`);

  await expect.poll(() => verifiedTokens.length).toBeGreaterThanOrEqual(1);
  expect(verifiedTokens[0]).toBe(fixtureReceiptCode);
  await expect(page.getByText(/Authentic/i).first()).toBeVisible();
});
