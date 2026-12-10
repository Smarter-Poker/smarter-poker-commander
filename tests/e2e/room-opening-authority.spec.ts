import { test, expect, type Page, type BrowserContext } from '@playwright/test';

// Real local application and wizard, synthetic API responses only. The staff
// session deliberately cannot authenticate with any real server.
test.use({ serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago' });
test.describe.configure({ retries: 0 });

const preset = { id: 'fixture-opening-preset', name: 'Fixture Morning', tables: [{ game_type: 'nlh', stakes: '1/2', count: 1 }], promotions: [], tournaments: [] };

async function fixture(page: Page, context: BrowserContext, baseURL: string | undefined, rejectOpen = false, unconfirmedPreset = false, openingReply: 'acknowledged' | 'server-unknown' | 'transport-lost' | 'invalid-success' | 'malformed-json' = 'acknowledged') {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error('Opening tests require an isolated local app');
  const writes: { path: string; method: string; body: Record<string, unknown> | null }[] = [];
  const uncaught: string[] = [];
  let open = false;
  page.on('pageerror', e => uncaught.push(e.message));
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, PATCH, OPTIONS' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      // Screen-view telemetry is unrelated to opening or mutating the room.
      if (path === '/usage') return route.fulfill({ status: 200, headers, json: { success: true } });
      if (request.method() !== 'GET') {
        writes.push({ path, method: request.method(), body: request.postData() ? request.postDataJSON() : null });
        if (path === '/members/scan') return route.fulfill({ status: 403, headers, json: { success: false, error: 'Fixture Card Refused' } });
        if (path === '/room-presets') return route.fulfill({ status: 409, headers, json: { success: false, error: { code: 'OPEN_DAY_REQUIRED', message: 'Use Open Day' } } });
        if (path === '/open-day') {
          if (rejectOpen) return route.fulfill({ status: 500, headers, json: { success: false, error: { code: 'SETTINGS_UPDATE_FAILED', outcome: 'rolled_back', message: 'Opening Record Could Not Be Saved' } } });
          open = true;
          if (openingReply === 'transport-lost') return route.abort('connectionreset');
          if (openingReply === 'server-unknown') return route.fulfill({ status: 503, headers, json: { success: false, error: { code: 'OPEN_DAY_OUTCOME_UNCONFIRMED', outcome: 'unconfirmed', message: 'Opening Result Could Not Be Confirmed. Refresh Room State Before Trying Again.' } } });
          if (openingReply === 'invalid-success') return route.fulfill({ status: 200, headers, json: { success: true, data: {} } });
          if (openingReply === 'malformed-json') return route.fulfill({ status: 200, headers, contentType: 'application/json', body: '{' });
          return route.fulfill({ status: 200, headers, json: { success: true, data: { business_date: '2026-12-10', opened_at: '2026-12-10T15:00:00Z', ...request.postDataJSON(), opening_bank: Math.round((Number(request.postDataJSON().opening_bank) + Number.EPSILON) * 100) / 100, summary: { room_open: true, ...(unconfirmedPreset ? { games_opened: null, preset_application_unconfirmed: true, warnings: ['Room Opened. Preset Launch Could Not Be Confirmed. Check Tables And Events Before Launching It Again.'] } : {}) } } } });
        }
      }
      const data = path === '/settings' ? { venue_id: 990001, room_open: open, venue_profile: { id: 990001, name: 'Opening Fixture Room' } }
        : path === '/open-day' ? { business_date: '2026-12-10', opening_bank_status: { recorded: false }, active_presets: [preset], devices: [], active_promotions: [], clocked_in_staff: [], already_opened_today: false }
          : path === '/room-presets' ? [preset]
            : path === '/tables' ? { tables: [{ id: 'fixture-table', table_number: 1, status: 'available', max_seats: 9 }] }
              : path === '/social/pages' ? [] : {};
      return route.fulfill({ status: 200, headers, json: { success: true, ok: true, data } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ status: 200, headers, json: url.pathname.endsWith('/poker_venues') ? { timezone: 'America/Chicago', state: 'IL' } : [] });
    if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ status: 200, headers, json: { user: null, session: null } });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  await context.addInitScript(({ origin }) => {
    if (window.location.origin !== origin) return;
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'local-opening-owner', venue_id: 990001, role: 'owner', display_name: 'Local Owner', venue_name: 'Opening Fixture Room', auth_type: 'pin', pin_verified: true, sig: 'local-fixture-never-valid-on-server', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Opening Fixture Room', timezone: 'America/Chicago' }));
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: 990001, time_zone: 'America/Chicago' }));
    sessionStorage.removeItem('commander_explicit_logout');
  }, { origin });
  return { writes, uncaught };
}

async function completeWizard(page: Page, amount = '1250') {
  const dialog = page.getByRole('dialog', { name: 'Open Room Morning Pre-Flight Wizard' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Opening Cage Bank Amount (USD)').fill(amount);
  for (const step of ['3. Fleet Health', '4. Promos', '5. Staff Check']) {
    await dialog.getByRole('tab', { name: step, exact: true }).click();
    await dialog.getByRole('checkbox').click();
  }
  await dialog.getByRole('tab', { name: '6. Open Room', exact: true }).click();
  await dialog.getByRole('button', { name: 'Flip Room Open', exact: true }).click();
  return dialog;
}

test('Poker Room requires the wizard, cancellation writes nothing, successful Open Day refreshes the flag', async ({ page, context, baseURL }) => {
  const state = await fixture(page, context, baseURL);
  await page.goto('/commander/poker-room');
  await page.getByRole('button', { name: /Room Closed Tap To Open The Room/ }).click();
  await expect(page.getByRole('dialog', { name: 'Open Room Morning Pre-Flight Wizard' })).toBeVisible();
  await page.getByRole('button', { name: 'Close Open Room Wizard', exact: true }).click();
  expect(state.writes).toEqual([]);
  await page.getByRole('button', { name: /Room Closed Tap To Open The Room/ }).click();
  await completeWizard(page);
  await expect(page.getByRole('heading', { name: 'Room Open', exact: true })).toBeVisible();
  expect(state.writes).toEqual([{ path: '/open-day', method: 'POST', body: { venue_id: 990001, opening_bank: 1250, preset_id: null, verified_devices: true, verified_promos: true, verified_staff: true, notes: '' } }]);
  expect(state.uncaught).toEqual([]);
});

test('a closed-room preset launches through Open Day with the originally selected preset', async ({ page, context, baseURL }) => {
  const state = await fixture(page, context, baseURL);
  await page.goto('/commander/room-presets');
  await page.getByRole('button', { name: 'Launch Now', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Launch Now', exact: true }).click();
  const dialog = await completeWizard(page);
  await expect(dialog.getByRole('heading', { name: 'Poker Room Is Open', exact: true })).toBeVisible();
  expect(state.writes.map(w => w.path)).toEqual(['/room-presets', '/open-day']);
  expect(state.writes[1].body).toMatchObject({ opening_bank: 1250, preset_id: preset.id });
  expect(state.uncaught).toEqual([]);
});

test('extra bank precision is normalized to cents before submission and confirmation', async ({ page, context, baseURL }) => {
  const state = await fixture(page, context, baseURL);
  await page.goto('/commander/poker-room');
  await page.getByRole('button', { name: /Room Closed Tap To Open The Room/ }).click();
  await completeWizard(page, '1.234');
  await expect(page.getByRole('heading', { name: 'Room Open', exact: true })).toBeVisible();
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].body?.opening_bank).toBe(1.23);
  expect(state.uncaught).toEqual([]);
});

test('a rejected opening record cannot display room-open success', async ({ page, context, baseURL }) => {
  const state = await fixture(page, context, baseURL, true);
  await page.goto('/commander/poker-room');
  await page.getByRole('button', { name: /Room Closed Tap To Open The Room/ }).click();
  const dialog = await completeWizard(page);
  await expect(dialog.getByText('Opening Record Could Not Be Saved', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Room Closed', exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Poker Room Is Open', exact: true })).toHaveCount(0);
  expect(state.writes.map(w => w.path)).toEqual(['/open-day']);
  expect(state.uncaught).toEqual([]);
});

test('a committed opening with unconfirmed preset shows its warning without claiming zero games', async ({ page, context, baseURL }) => {
  const state = await fixture(page, context, baseURL, false, true);
  await page.goto('/commander/room-presets');
  await page.getByRole('button', { name: 'Launch Now', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Launch Now', exact: true }).click();
  const dialog = await completeWizard(page);
  await expect(dialog.getByRole('heading', { name: 'Poker Room Is Open', exact: true })).toBeVisible();
  await expect(dialog.getByText('Not Confirmed', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Room Opened. Preset Launch Could Not Be Confirmed. Check Tables And Events Before Launching It Again.', { exact: true })).toBeVisible();
  expect(state.writes.map(w => w.path)).toEqual(['/room-presets', '/open-day']);
  expect(state.uncaught).toEqual([]);
});

for (const outcome of ['server-unknown', 'transport-lost', 'invalid-success', 'malformed-json'] as const) {
  test(`a ${outcome} opening requires a room-state refresh before any further submission`, async ({ page, context, baseURL }) => {
    const state = await fixture(page, context, baseURL, false, false, outcome);
    await page.goto('/commander/poker-room');
    await page.getByRole('button', { name: /Room Closed Tap To Open The Room/ }).click();
    const dialog = await completeWizard(page);
    await expect(dialog.getByText('Opening Result Could Not Be Confirmed. Refresh Room State Before Trying Again.', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Flip Room Open', exact: true })).toBeDisabled();
    expect(state.writes.map(w => w.path)).toEqual(['/open-day']);
    await dialog.getByRole('button', { name: 'Refresh Room State', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Room Open', exact: true })).toBeVisible();
    expect(state.writes.map(w => w.path)).toEqual(['/open-day']);
    expect(state.uncaught).toEqual([]);
  });
}

test('cashier lazy card parsing preserves canonical card lookup and a compliance refusal', async ({ page, context, baseURL }) => {
  const state = await fixture(page, context, baseURL);
  await page.goto('/commander/cashier');
  await page.getByRole('button', { name: 'Scan Or Find Player', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Search By Name Or Phone', exact: true });
  await input.fill('https://local.invalid/check-in/QR%20CODE?source=card');
  await input.press('Enter');
  await expect(page.getByText('Fixture Card Refused', { exact: true })).toBeVisible();
  expect(state.writes).toEqual([{ path: '/members/scan', method: 'POST', body: { qr_code: 'QR CODE', venue_id: 990001, record_visit: false } }]);
  expect(state.uncaught).toEqual([]);
});
