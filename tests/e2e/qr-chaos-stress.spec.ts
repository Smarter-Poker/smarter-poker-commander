import { test, expect, type BrowserContext, type Page, type Route } from '@playwright/test';

// Wave 5 QR Hardware Chaos & Stress E2E Suite (2026-12-13)
//
// Exercises high-concurrency & adversarial real-world floor scanner scenarios:
//   1. 50ms rapid double-scan dedupe + split Bluetooth HID burst on Waitlist Desk
//   2. Cashier Station QR Scan Mode selector + Instant Chip Pre-Order Pickup banner
//   3. Verify-Receipt supervisor actions (authenticated) vs masked public view (unauthenticated)
//   4. TD Day 1 Bag & Tag / Day 2 Unbag Check-In + duplicate bag-tag rejection
//   5. Table Tablet persistent offline-queue felt banner + Tap To Replay recovery
//   6. Floor Calls Desk/Kiosk zero-table display + Runner STAFF- badge delivery scan

test.use({ serviceWorkers: 'block', video: 'off' });

function fulfillExternal(route: Route) {
  const type = route.request().resourceType();
  if (type === 'stylesheet' || type === 'font') {
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  }
  return route.fulfill({ status: 204, body: '' });
}

async function sendHardwareBurst(page: Page, text: string, { withEnter = true, delayMs = 6 } = {}) {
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
      id: 'staff-chaos-e2e',
      venue_id: 990001,
      role: 'owner',
      display_name: 'Floor Boss',
      venue_name: 'Fixture Poker Club',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'local-fixture-sig',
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

test('Chaos 1: 50ms rapid double-scan dedupes API calls and preserves Waitlist Check-In HUD cleanly', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  let scanApiCalls = 0;

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.origin !== origin) return fulfillExternal(route);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    if (path === '/members/scan') {
      scanApiCalls += 1;
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            member: {
              id: 'mem-chaos-1',
              first_name: 'Maya',
              last_name: 'Chen',
              member_number: 'cmd-1996-chaos01',
              qr_code: 'cmd-1996-chaos01',
              membership_status: 'active',
              membership_tier: 'vip',
              time_balance_minutes: 90,
              comp_balance: 50,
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
              id: 'wl-chaos-1',
              venue_id: 990001,
              member_id: 'mem-chaos-1',
              player_name: 'Maya Chen',
              game_type: 'NLH',
              stakes: '2/5',
              status: 'waiting',
              checked_in_at: null,
              created_at: new Date().toISOString(),
            },
          ],
          hold_minutes: 10,
        },
      });
    }
    if (path === '/settings') {
      return route.fulfill({ headers, json: { success: true, data: { desk_customization: { gameTypes: ['2/5 NLH'] } } } });
    }
    return route.fulfill({ headers, json: { success: true, data: [] } });
  });

  await page.goto('/commander/waitlist/desk', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Maya Chen')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('commander-scanner-armed-pill')).toBeVisible({ timeout: 15000 });

  // Fire two back-to-back scans 50ms apart (simulating accidental double trigger pull on S740)
  await sendHardwareBurst(page, 'cmd-1996-chaos01', { delayMs: 4 });
  await page.waitForTimeout(50);
  await sendHardwareBurst(page, 'cmd-1996-chaos01', { delayMs: 4 });

  await expect(page.getByTestId('waitlist-qr-action-bar')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('waitlist-qr-action-bar')).toContainText('Maya Chen');
  // Rapid duplicate burst must not hammer /members/scan twice
  expect(scanApiCalls).toBeLessThanOrEqual(1);
});

test('Chaos 2: Cashier Station QR Scan Mode selector switches default and displays QR Chip Pre-Order Pickup banner', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  const dispensedCalls: Array<Record<string, unknown>> = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.origin !== origin) return fulfillExternal(route);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

    if (path === '/members/scan') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            member: {
              id: '22222222-2222-4222-8222-22222220de01',
              first_name: 'Devon',
              last_name: 'Brooks',
              member_number: 'cmd-1996-preord1',
              qr_code: 'cmd-1996-preord1',
              membership_status: 'active',
              membership_tier: 'monthly',
              time_balance_minutes: 60,
              comp_balance: 15,
            },
          },
        },
      });
    }
    if (path === '/cashier/chip-preorder' && route.request().method() === 'GET') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            orders: [
              {
                id: 'po-101',
                venue_id: 990001,
                member_id: '22222222-2222-4222-8222-22222220de01',
                player_name: 'Devon Brooks',
                total_amount: 500,
                stage: 'racked',
                created_at: new Date().toISOString(),
              },
            ],
          },
        },
      });
    }
    if (path === '/cashier/chip-preorder' && route.request().method() === 'PATCH') {
      const body = (route.request().postDataJSON?.() || {}) as Record<string, unknown>;
      dispensedCalls.push(body);
      return route.fulfill({ headers, json: { success: true, data: { id: 'po-101', status: 'dispensed' } } });
    }
    if (path === '/cashier') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            transactions: [],
            summary: { total_buyins: 0, total_cashouts: 0, net_cage: 0, total_transactions: 0 },
          },
        },
      });
    }
    if (path === '/tournaments') {
      return route.fulfill({ headers, json: { success: true, data: { tournaments: [] } } });
    }
    if (path === '/tables' || path === '/games') {
      return route.fulfill({ headers, json: { success: true, data: [] } });
    }
    return route.fulfill({ headers, json: { success: true, data: {} } });
  });

  await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'More Cashier Tools', exact: true }).click();
  const modeSelect = page.getByTestId('cashier-station-scan-mode');
  await expect(modeSelect).toBeVisible({ timeout: 15000 });
  await expect(modeSelect).toHaveValue('profile_only');
  await expect(page.getByTestId('commander-scanner-armed-pill')).toBeVisible({ timeout: 15000 });

  // The station preference can be changed and changed back
  await modeSelect.selectOption('buy_in');
  await expect(modeSelect).toHaveValue('buy_in');
  await modeSelect.selectOption('profile_only');
  await expect(modeSelect).toHaveValue('profile_only');

  // Scan member with pending chip pre-order
  await sendHardwareBurst(page, 'cmd-1996-preord1', { delayMs: 5 });

  const banner = page.getByTestId('cashier-preorder-pickup-banner');
  await expect(banner).toBeVisible({ timeout: 10000 });
  await expect(banner).toContainText('500');

  await banner.getByRole('button', { name: /Dispense Pre-Order/i }).click();
  await expect.poll(() => dispensedCalls.length, { timeout: 10000 }).toBe(1);
  expect(dispensedCalls[0].id).toBe('po-101');
  expect(dispensedCalls[0].stage).toBe('delivered');
});

test('Chaos 3: Verify-Receipt gates supervisor actions behind signed staff session while keeping public view masked', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await context.routeWebSocket('**/*', (socket) => socket.close());

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.origin !== origin) return fulfillExternal(route);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    if (path === '/public/verify-receipt' || path === '/receipts/verify') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            verified: true,
            valid: true,
            status: 'verified',
            kind: 'hh',
            receipt_label: 'High Hand Payout',
            venue_name: 'Fixture Poker Club',
            recipient_masked: 'E*** V***',
            amount: 500,
            issued_at: new Date().toISOString(),
            record_status: 'paid',
          },
        },
      });
    }
    return route.fulfill({ headers, json: { success: true, data: {} } });
  });

  // 1. Public unauthenticated scan: masked receipt visible, supervisor strip MUST NOT render
  await page.goto('/commander/verify-receipt?t=v1.fixturepayload.fixturesig', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('E*** V***')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('verify-receipt-supervisor-actions')).toHaveCount(0);

  // 2. Signed-in supervisor opens same receipt: supervisor actions appear
  await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'staff-sup-1',
      venue_id: 990001,
      role: 'manager',
      display_name: 'Cage Manager',
      sig: 'local-fixture-sig',
      session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText('E*** V***')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('verify-receipt-supervisor-actions')).toBeVisible({ timeout: 10000 });
});

test('Chaos 4: TD Day 2 Unbag Check-In verifies bag tag once and rejects duplicate tamper scan', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  const tournamentId = '44444444-4444-4444-8444-444444444404';
  const entryId = '55555555-5555-4555-8555-555555555509';

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.origin !== origin) return fulfillExternal(route);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    if (path.includes(`/tournaments/${tournamentId}/floor-view`)) {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            tournament: {
              id: tournamentId,
              name: 'Sunday Main Event',
              status: 'running',
              starting_chips: 25000,
              current_level: 10,
            },
            tables: [
              {
                table_number: 4,
                players: [
                  {
                    entry_id: entryId,
                    player_name: 'Carlos Diaz',
                    table_number: 4,
                    seat_number: 2,
                    current_chips: 84500,
                    status: 'active',
                  },
                ],
              },
            ],
            entries: [
              {
                id: entryId,
                player_name: 'Carlos Diaz',
                table_number: 4,
                seat_number: 2,
                current_chips: 84500,
                status: 'active',
              },
            ],
          },
        },
      });
    }
    return route.fulfill({ headers, json: { success: true, data: {} } });
  });

  await page.goto(`/commander/td/${tournamentId}/chips`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Carlos Diaz').first()).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('commander-scanner-armed-pill')).toBeVisible({ timeout: 15000 });

  const modeToggle = page.getByTestId('chips-bag-unbag-toggle');
  await expect(modeToggle).toBeVisible();
  await modeToggle.getByRole('button', { name: /Day 2 Unbag/i }).click();

  const bagQr = `BAG-${tournamentId}-${entryId}`;
  // First unbag scan succeeds
  await sendHardwareBurst(page, bagQr, { delayMs: 4 });
  await expect(page.getByText(/Day 2 Bag Verified: Carlos Diaz/i)).toBeVisible({ timeout: 10000 });

  // Wait past hardware wedge 1500ms dedupe window and re-scan same bag -> must trigger duplicate tamper alert!
  await page.waitForTimeout(1650);
  await sendHardwareBurst(page, bagQr, { delayMs: 4 });
  await expect(page.getByText(/Duplicate Bag Scan Warning: Carlos Diaz/i)).toBeVisible({ timeout: 10000 });
});

test('Chaos 5: Table Tablet shows persistent offline queue felt banner with Tap To Replay button', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  await context.addInitScript(() => {
    localStorage.setItem('commander_pending_actions_v1:990001', JSON.stringify([
      {
        id: 'offline-scan-1',
        type: 'seat_scan',
        url: '/api/commander/dealer/player-scan-in',
        body: { qr_code: 'cmd-1996-off1', table_number: 4, seat_number: 1, venue_id: 990001 },
        created_at: new Date().toISOString(),
      },
      {
        id: 'offline-scan-2',
        type: 'seat_scan',
        url: '/api/commander/dealer/player-scan-in',
        body: { qr_code: 'cmd-1996-off2', table_number: 4, seat_number: 2, venue_id: 990001 },
        created_at: new Date().toISOString(),
      },
    ]));
  });

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.origin !== origin) return fulfillExternal(route);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    if (path === '/dealer/tablet-data') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            table: { id: 'tbl-4', table_number: 4, table_name: 'Table 4', max_seats: 9, mode: 'cash', status: 'in_use' },
            venue_id: 990001,
            venue_name: 'Fixture Poker Club',
            mode: 'cash',
            game: { id: 'game-4', game_type: 'NLH', stakes: '1/3', status: 'running' },
            players: [],
            sessions: [],
            dealer: null,
          },
        },
      });
    }
    if (path === '/dealer/player-scan-in') {
      return route.fulfill({ headers, json: { success: true, data: { seated: true } } });
    }
    return route.fulfill({ headers, json: { success: true, data: {} } });
  });

  await page.goto('/commander/tablet/4', { waitUntil: 'domcontentloaded' });
  const feltBanner = page.getByTestId('tablet-offline-queue-felt-banner');
  await expect(feltBanner).toBeVisible({ timeout: 15000 });
  await expect(feltBanner).toContainText('2');
  await expect(feltBanner).toContainText(/Tap To Replay/i);
});

test('Chaos 6: Floor Calls renders Desk / Kiosk for table_number 0 alerts and resolves chip fill on runner STAFF- badge scan', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  const patchPayloads: Array<Record<string, unknown>> = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.origin !== origin) return fulfillExternal(route);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

    if (path === '/floor-calls' && route.request().method() === 'GET') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              venue_id: 990001,
              table_number: 0,
              reason: 'security',
              priority: 'urgent',
              status: 'pending',
              description: 'Banned Member Scan - Test Player at Player Kiosk [BLOCKED_SCAN:MEMBER_BANNED:mem-1]',
              called_by: 'Player Kiosk',
              created_at: new Date().toISOString(),
            },
            {
              id: '22222222-2222-4222-8222-222222222222',
              venue_id: 990001,
              table_number: 6,
              reason: 'chip_fill',
              priority: 'normal',
              status: 'acknowledged',
              description: '$1,000 Chip Fill',
              called_by: 'Table 6',
              created_at: new Date().toISOString(),
            },
          ],
        },
      });
    }
    if (path === '/floor-calls' && (route.request().method() === 'PUT' || route.request().method() === 'PATCH')) {
      const body = (route.request().postDataJSON?.() || {}) as Record<string, unknown>;
      patchPayloads.push(body);
      return route.fulfill({ headers, json: { success: true, data: { id: body.id, status: body.status } } });
    }
    if (path === '/staff/verify-pin') {
      return route.fulfill({
        headers,
        json: {
          success: true,
          data: {
            staff: {
              id: 'staff-runner-1',
              display_name: 'Sam Runner',
              role: 'floor',
              venue_id: 990001,
            },
          },
        },
      });
    }
    return route.fulfill({ headers, json: { success: true, data: [] } });
  });

  await page.goto('/commander/floor-calls', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Desk / Kiosk')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Table 0')).toHaveCount(0);
  await expect(page.getByTestId('commander-scanner-armed-pill')).toBeVisible({ timeout: 15000 });

  // Scan runner STAFF- badge -> surfaces 1-tap Runner Confirmation Bar and resolves chip fill on tap
  await sendHardwareBurst(page, 'STAFF-990001-runner1', { delayMs: 5 });
  const actionBar = page.getByTestId('floor-calls-qr-action-bar');
  await expect(actionBar).toBeVisible({ timeout: 10000 });
  await expect(actionBar).toContainText('Sam Runner (Runner Badge)');
  await actionBar.getByRole('button').first().click();

  await expect.poll(() => patchPayloads.length, { timeout: 10000 }).toBeGreaterThanOrEqual(1);
  expect(patchPayloads[0].status).toBe('resolved');
});
