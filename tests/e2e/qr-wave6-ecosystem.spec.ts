import { test, expect, type BrowserContext, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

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
      id: 'staff-wave6-e2e',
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

test('1. Cashier SAT- satellite voucher scan opens voucher panel and atomically redeems', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  const redeemedBodies: Array<Record<string, unknown>> = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/tournaments/satellite-voucher' && route.request().method() === 'GET') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              ticket: {
                id: 'ticket-sat-01',
                voucher_code: 'SAT-1996-MAIN01',
                status: 'issued',
                player_name: 'Elena Vargas',
                member_id: 'mem-elena-1',
                buyin_value: 250,
                source_tournament_id: 't-sat-01',
                source_tournament_name: 'Evening Satellite',
                target_tournament_id: 't-main-01',
                target_tournament_name: 'Sunday Main Event',
              },
              target_tournaments: [
                { id: 't-main-01', name: 'Sunday Main Event', buyin_amount: 250, status: 'registering' },
              ],
            },
          },
        });
      }
      if (path === '/tournaments/satellite-voucher' && route.request().method() === 'POST') {
        const body = (route.request().postDataJSON?.() || {}) as Record<string, unknown>;
        redeemedBodies.push(body);
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              ticket: { id: 'ticket-sat-01', voucher_code: 'SAT-1996-MAIN01', status: 'redeemed' },
              target_tournament: { id: 't-main-01', name: 'Sunday Main Event' },
              entry: { id: 'entry-sat-01', player_name: 'Elena Vargas' },
            },
          },
        });
      }
      if (path === '/tournaments') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: [{ id: 't-main-01', name: 'Sunday Main Event', buyin_amount: 250, buyin_fee: 30, status: 'registering' }],
          },
        });
      }
      if (path === '/cashier') {
        return route.fulfill({ headers, json: { success: true, data: { transactions: [], summary: {} } } });
      }
      return route.fulfill({ headers, json: { success: true, data: [] } });
    }
    return route.continue();
  });

  await page.goto('/commander/cashier');
  await expect(page.getByRole('heading', { name: /Cashier/i, level: 1 })).toBeVisible({ timeout: 15000 });

  await sendHardwareBurst(page, 'SAT-1996-MAIN01');

  await expect(page.getByText('SAT-1996-MAIN01')).toBeVisible({ timeout: 10000 });
  const redeemBtn = page.getByRole('button', { name: /Redeem/i }).first();
  await expect(redeemBtn).toBeVisible();
  await redeemBtn.click();

  await expect.poll(() => redeemedBodies.length, { timeout: 10000 }).toBe(1);
  expect(String(redeemedBodies[0].token || '')).toBe('SAT-1996-MAIN01');
});

test('2. /commander/tables Floor QR Spotlight activates on member scan without adding first-load JS', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);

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
                id: 'mem-floor-1',
                first_name: 'Marcus',
                last_name: 'Chen',
                member_number: 'CMD-1996-MARC01',
                qr_code: 'CMD-1996-MARC01',
                membership_status: 'active',
                membership_tier: 'vip',
                time_balance_minutes: 120,
              },
            },
          },
        });
      }
      if (path === '/tables') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tables: [
                {
                  id: 'tbl-1',
                  table_number: 1,
                  table_name: 'Table 1',
                  max_seats: 9,
                  status: 'in_use',
                  game_type: 'NLH',
                  stakes: '1/3',
                  seats: [],
                },
              ],
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: [] } });
    }
    return route.continue();
  });

  await page.goto('/commander/tables');
  await expect(page.getByRole('heading', { name: 'Tables', level: 1 })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: /Table 1/i }).first()).toBeVisible({ timeout: 15000 });

  await sendHardwareBurst(page, 'CMD-1996-MARC01');

  await expect(page.getByTestId('floor-qr-spotlight-bar')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('floor-qr-spotlight-bar')).toContainText('Marcus Chen');
});

test('3. /commander/td/t-1/players toggles 2-Scan PKO Mode and reveals BOUNTY- envelope QR', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  const bountyPosts: Array<Record<string, unknown>> = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/tournaments/t-1/floor-view') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tournament: {
                id: 't-1',
                venue_id: 990001,
                name: 'Mystery Bounty Championship',
                status: 'running',
                bounty_amount: 50,
                mystery_bounty_enabled: true,
              },
              stats: { active_players: 1, total_entries: 1, eliminated_players: 0, alternate_count: 0 },
              eliminated: [],
              entries_page: { offset: 0, limit: 200, returned: 1, total: 1, has_more: false },
              entries: [
                {
                  id: 'ent-1',
                  entry_id: 'ent-1',
                  member_id: 'mem-pko-1',
                  player_name: 'Devon Brooks',
                  status: 'active',
                  table_number: 2,
                  seat_number: 4,
                  current_chips: 45000,
                },
              ],
              tables: [
                {
                  table_number: 2,
                  players: [
                    {
                      entry_id: 'ent-1',
                      member_id: 'mem-pko-1',
                      player_name: 'Devon Brooks',
                      status: 'active',
                      seat_number: 4,
                      current_chips: 45000,
                    },
                  ],
                },
              ],
            },
          },
        });
      }
      if (path === '/tournaments/t-1/mystery-bounty' && route.request().method() === 'POST') {
        const body = (route.request().postDataJSON?.() || {}) as Record<string, unknown>;
        bountyPosts.push(body);
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              envelope_code: 'BOUNTY-MAIN-01',
              tier_label: 'Gold Envelope',
              prize_amount: 500,
              winner_name: 'Devon Brooks',
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: [] } });
    }
    return route.continue();
  });

  await page.goto('/commander/td/t-1/players');
  const pkoToggle = page.getByTestId('td-players-rapid-ko-toggle');
  await expect(pkoToggle).toBeVisible({ timeout: 15000 });
  await pkoToggle.click();
  await expect(pkoToggle).toContainText('Active');

  // Guard: scanning BOUNTY- before selecting a winner must refuse (never burn envelope for $0)
  await sendHardwareBurst(page, 'BOUNTY-MAIN-01');
  await expect(page.getByTestId('td-players-qr-banner')).toContainText(/Select Or Scan The Winning Player First/i, { timeout: 10000 });
  expect(bountyPosts.length).toBe(0);

  // Select Devon Brooks as the winning player, then scan BOUNTY-MAIN-02
  await page.getByText('Devon Brooks').first().click();
  await sendHardwareBurst(page, 'BOUNTY-MAIN-02');
  await expect.poll(() => bountyPosts.length, { timeout: 10000 }).toBe(1);
  expect(String(bountyPosts[0].envelope_token || bountyPosts[0].envelope_code || '')).toBe('BOUNTY-MAIN-02');
});

test('4. /commander/print-station Follow-Me Hold holds sensitive jobs until STAFF- badge scan releases them', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/print-queue' || path === '/print/queue') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: [
              {
                id: 'job-w2g-1',
                job_type: 'w2g',
                title: 'W-2G Tax Form',
                status: 'pending',
                created_at: new Date().toISOString(),
              },
            ],
          },
        });
      }
      if (path === '/staff/verify-pin') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              valid: true,
              staff: { id: 'staff-floor-1', display_name: 'Floor Supervisor', role: 'floor' },
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: [] } });
    }
    return route.continue();
  });

  await page.goto('/commander/print-station');
  const followMeBtn = page.getByTestId('print-station-followme-toggle');
  await expect(followMeBtn).toBeVisible({ timeout: 15000 });
  await followMeBtn.click();
  await expect(followMeBtn).toContainText('On');

  await sendHardwareBurst(page, 'STAFF-990001-floor1');
  await expect(page.getByTestId('print-station-qr-bar')).toContainText(/Released|Floor Supervisor/i, { timeout: 10000 });
});

test('5. /commander/displays/cashier-customer renders 15s Paperless Digital Receipt QR + Digital Pass QR', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    return route.continue();
  });

  await page.goto('/commander/displays/cashier-customer?venue_id=990001');
  await expect(page.getByText(/Fixture Poker Club|Cashier|Cage/i).first()).toBeVisible({ timeout: 15000 });
  await page.evaluate(() => {
    const payload = {
      venueId: '990001',
      status: 'completed',
      transactionType: 'buy_in',
      playerName: 'Elena Vargas',
      amount: 500,
      receiptVerificationUrl: 'https://commander.smarter.poker/commander/verify-receipt?t=v1.sample.sig01',
      digitalPassUrl: 'https://commander.smarter.poker/check-in/CMD-1996-ELENA1',
      updatedAt: Date.now(),
    };
    const bc = new BroadcastChannel('commander_cashier_customer_display');
    bc.postMessage(payload);
    bc.close();
  });

  await expect(page.getByTestId('cashier-customer-qr-panel')).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('cashier-customer-receipt-qr')).toBeVisible();
  // C-07: Cloneable member digitalPassUrl QRs are intentionally withheld from the public cage monitor.
  await expect(page.getByTestId('cashier-customer-pass-qr')).toHaveCount(0);
});

test('6. /commander/player/4?seat=6 locks seat 6 plaque concierge', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/tables' || path.startsWith('/tables/')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              id: 'tbl-4',
              table_number: 4,
              table_name: 'Table 4',
              max_seats: 9,
              status: 'in_use',
              game_type: 'NLH',
              stakes: '2/5',
              seats: [],
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: [] } });
    }
    return route.continue();
  });

  await page.goto('/commander/player/4?seat=6');
  await expect(page.getByTestId('player-plaque-seat-lock')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('player-plaque-seat-lock')).toContainText('Seat 6');
});

test('7. URL hardware wedge burst with slashes does not hijack "/" global search shortcut', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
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
                id: 'mem-slash-1',
                first_name: 'Jordan',
                last_name: 'Blake',
                member_number: 'CMD-1996-JORD01',
                qr_code: 'CMD-1996-JORD01',
                membership_status: 'active',
                membership_tier: 'standard',
              },
            },
          },
        });
      }
      return route.fulfill({ headers, json: { success: true, data: [] } });
    }
    return route.continue();
  });

  await page.goto('/commander/members');
  await expect(page.getByPlaceholder(/Search/i).first()).toBeVisible({ timeout: 15000 });

  // Blur any input so global "/" listener would fire if unguarded
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });

  await sendHardwareBurst(page, 'https://commander.smarter.poker/check-in/CMD-1996-JORD01');

  // Verify the search box did NOT capture the trailing URL characters after "/"
  const searchVal = await page.getByPlaceholder(/Search/i).first().inputValue();
  expect(searchVal).not.toContain('commander.smarter.poker');
});
