import { test, expect, type BrowserContext } from '@playwright/test';

// Lane 2 (2026-12-11): Send To TV, offline TVs, Reset All TVs To Standard,
// the TV schedule editor and the dashboard offline alert, against synthetic
// API fixtures on a local server.
test.use({ serviceWorkers: 'block', video: 'off' });

type Dev = Record<string, unknown>;

async function fixtures(context: BrowserContext, baseURL: string | undefined, opts: { role?: string; tvs?: boolean; failSend?: boolean; failDelete?: boolean } = {}) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic fixtures require a local server.');
  const now = Date.now();
  const devices: Dev[] = opts.tvs === false ? [] : [
    { device_id: 'tv-rail', device_name: 'Rail TV', device_type: 'tv', venue_id: 990001, display_mode: 'rotation', rotation_screens: ['waitlist'], rotation_interval: 30, is_online: true, last_heartbeat: new Date(now - 10000).toISOString(), config: {} },
    { device_id: 'tv-bar', device_name: 'Bar TV', device_type: 'tv', venue_id: 990001, display_mode: 'waitlist', rotation_screens: [], rotation_interval: 30, is_online: false, last_heartbeat: '2026-12-11T20:15:00.000Z', config: {} },
  ];
  const writes: { method: string; path: string; body: unknown }[] = [];
  await context.routeWebSocket('**/*', s => s.close());
  await context.addInitScript(({ role }) => {
    const venue = { id: 990001, name: 'Screen Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'tv-fixture', role, venue_id: venue.id, venue_name: venue.name, auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: venue.id, time_zone: 'America/Chicago' }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, { role: opts.role || 'owner' });
  await context.route('**/*', async route => {
    const req = route.request(); const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const body = req.method() === 'GET' || req.method() === 'DELETE' ? null : req.postDataJSON();
    if (req.method() !== 'GET') writes.push({ method: req.method(), path, body });
    let data: unknown = {};
    if (path === '/displays') data = { displays: devices };
    if (path === '/displays/status') data = devices;
    if (path === '/displays/takeover') {
      data = req.method() === 'POST'
        ? { active_takeover: null, reload_nonce: '9', failed: 1, devices: [
          { device_id: 'tv-rail', device_name: 'Rail TV', ok: true, standard: 'rotation' },
          { device_id: 'tv-bar', device_name: 'Bar TV', ok: false, standard: 'rotation', error: 'Could Not Be Reset' }] }
        : { active_takeover: null, reload_nonce: null, sponsor_slides: [] };
    }
    const m = path.match(/^\/displays\/([^/]+)\/config$/);
    if (m) {
      if (opts.failSend && req.method() === 'PATCH') return route.fulfill({ status: 403, json: { success: false, error: { message: 'Changing A Display Is Not Allowed For Your Role' } } });
      if (opts.failDelete && req.method() === 'DELETE') return route.fulfill({ status: 403, json: { success: false, error: { message: 'Changing A Display Is Not Available For Your Role' } } });
      const targetId = decodeURIComponent(m[1]);
      const devIdx = devices.findIndex(d => d.device_id === targetId);
      const dev = devIdx >= 0 ? devices[devIdx] : undefined;
      if (req.method() === 'DELETE') {
        if (!dev) return route.fulfill({ status: 404, json: { success: false, error: { code: 'NOT_FOUND', message: 'Display Not Found' } } });
        devices.splice(devIdx, 1);
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { message: 'Display Removed', device_id: targetId } }) });
      }
      if (dev && req.method() === 'PATCH') {
        const b = body as Record<string, unknown>;
        if (b.tv_schedule !== undefined) dev.config = { ...(dev.config as object), tv_schedule: b.tv_schedule };
        else Object.assign(dev, b);
      }
      data = { display: dev };
    }
    const json = Array.isArray(data) ? { success: true, data } : { success: true, ...(data as object), data };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) });
  });
  return { writes, devices };
}

test('Send To TV assigns a screen to the chosen TV in one step and reports it', async ({ page, context, baseURL }) => {
  const { writes } = await fixtures(context, baseURL);
  await page.goto('/commander/displays');
  const send = page.getByLabel('Send Waitlist Board To TV');
  await expect(send).toBeEnabled({ timeout: 60000 });
  await send.selectOption('tv-bar');
  await expect(page.getByText('Sent To Bar TV', { exact: true })).toBeVisible();
  const patch = writes.find(w => w.path === '/displays/tv-bar/config');
  expect(patch?.body).toEqual({ display_mode: 'waitlist' });
  expect(writes.filter(w => w.path.endsWith('/config'))).toHaveLength(1);
  // A link-only screen has no TV mode.
  await expect(page.getByLabel('Send Lobby Display To TV')).toBeDisabled();
});

test('Send To TV shows the failure when the server refuses', async ({ page, context, baseURL }) => {
  await fixtures(context, baseURL, { failSend: true });
  await page.goto('/commander/displays');
  const send = page.getByLabel('Send Leaderboard To TV');
  await expect(send).toBeEnabled({ timeout: 60000 });
  await send.selectOption('tv-rail');
  await expect(page.getByText('Not Sent: Changing A Display Is Not Allowed For Your Role', { exact: true })).toBeVisible();
});

test('with no paired TV, Send To TV is disabled with its reason', async ({ page, context, baseURL }) => {
  await fixtures(context, baseURL, { tvs: false });
  await page.goto('/commander/displays');
  await expect(page.getByText('No Paired TV Devices Yet')).toBeVisible({ timeout: 60000 });
  const send = page.getByLabel('Send Waitlist Board To TV');
  await expect(send).toBeDisabled();
  await expect(send).toHaveAttribute('title', 'Pair A TV Under Connected TVs & Devices First');
});

test('an offline TV shows Offline Since in venue time and the heading counts it; the dashboard links to it', async ({ page, context, baseURL }) => {
  await fixtures(context, baseURL);
  await page.goto('/commander/displays');
  await expect(page.getByTestId('tv-offline-count')).toHaveText('1 Offline', { timeout: 60000 });
  await expect(page.getByText('Offline Since Dec 11, 2:15 PM')).toBeVisible();
  await page.goto('/commander/dashboard');
  const alert = page.getByTestId('tv-offline-alert');
  await expect(alert).toContainText('1 Room TV Is Offline', { timeout: 60000 });
  await expect(alert.getByRole('link')).toHaveAttribute('href', /\/commander\/displays#display-devices$/);
});

test('Reset All TVs To Standard asks first, then lists each TV result', async ({ page, context, baseURL }) => {
  const { writes } = await fixtures(context, baseURL);
  await page.goto('/commander/displays');
  await page.locator('summary', { hasText: 'Room-Wide TV Controls' }).click();
  const reset = page.getByRole('button', { name: 'Reset All TVs To Standard' });
  await expect(reset).toBeEnabled({ timeout: 60000 });
  await reset.click();
  await page.getByRole('button', { name: 'Reset All TVs', exact: true }).click();
  const results = page.getByRole('status', { name: 'TV Reset Results' });
  await expect(results).toContainText('Rail TV: Reset To Auto-Rotate Playlist');
  await expect(results).toContainText('Bar TV: Could Not Be Reset');
  expect(writes.filter(w => w.path === '/displays/takeover')).toEqual([{ method: 'POST', path: '/displays/takeover', body: { venue_id: 990001, action: 'reset_all_tvs' } }]);
});

test('a floor role sees Reset All TVs disabled with its reason', async ({ page, context, baseURL }) => {
  await fixtures(context, baseURL, { role: 'floor' });
  await page.goto('/commander/displays');
  await page.locator('summary', { hasText: 'Room-Wide TV Controls' }).click();
  await expect(page.getByText('Reset All TVs Is For Owners And Managers.')).toBeVisible({ timeout: 60000 });
  await expect(page.getByRole('button', { name: 'Reset All TVs To Standard' })).toBeDisabled();
});

test('the schedule editor saves time ranges and dimming into the TV config', async ({ page, context, baseURL }) => {
  const { writes } = await fixtures(context, baseURL);
  await page.goto('/commander/displays');
  await page.locator('summary', { hasText: 'Time-Of-Day Schedule' }).first().click();
  const form = page.getByRole('form', { name: 'Time-Of-Day Schedule For Rail TV' });
  await form.getByRole('button', { name: 'Add Time Range' }).click();
  await form.getByLabel('Time Range 1 Name').fill('Morning');
  await form.getByLabel('Dim When Room Is Closed').check();
  await form.getByRole('button', { name: 'Save Schedule' }).click();
  await expect(page.getByText('TV Schedule Saved')).toBeVisible();
  const w = writes.find(x => x.path === '/displays/tv-rail/config');
  expect(w?.body).toEqual({ tv_schedule: {
    enabled: true,
    slots: [{ label: 'Morning', start: '08:00', end: '17:00', display_mode: 'waitlist', rotation_screens: [] }],
    dim_when_closed: true,
    closed: { start: '04:00', end: '10:00' },
  } });
});

test('Remove TV button on paired TV card confirms, sends DELETE, and removes the TV immediately', async ({ page, context, baseURL }) => {
  const { writes } = await fixtures(context, baseURL);
  await page.goto('/commander/displays#display-devices');
  const removeBtn = page.getByTestId('remove-device-btn-tv-bar');
  await expect(removeBtn).toBeVisible({ timeout: 60000 });
  await expect(removeBtn).toContainText('Remove TV');

  // Cancel keeps the TV intact with zero DELETE requests
  await removeBtn.click();
  const dialog = page.getByRole('dialog', { name: 'Remove TV Device' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('#tv-card-tv-bar')).toBeVisible();
  expect(writes.filter(w => w.method === 'DELETE')).toHaveLength(0);

  // Confirm sends DELETE and removes the card and wall tile immediately
  await removeBtn.click();
  const confirmDialog = page.getByRole('dialog', { name: 'Remove TV Device' });
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole('button', { name: 'Remove TV', exact: true }).click();
  await expect(page.getByText('Bar TV Removed')).toBeVisible();
  await expect(page.locator('#tv-card-tv-bar')).toHaveCount(0);
  await expect(page.locator('#tv-card-tv-rail')).toBeVisible();
  expect(writes.filter(w => w.method === 'DELETE')).toEqual([{ method: 'DELETE', path: '/displays/tv-bar/config', body: null }]);
});

test('Remove TV shows server errors honestly and keeps the TV when DELETE is refused', async ({ page, context, baseURL }) => {
  await fixtures(context, baseURL, { failDelete: true });
  await page.goto('/commander/displays#display-devices');
  const tileRemoveBtn = page.getByTestId('tv-wall-remove-btn-tv-rail');
  await expect(tileRemoveBtn).toBeVisible({ timeout: 60000 });
  await expect(tileRemoveBtn).toContainText('Remove TV');
  await tileRemoveBtn.click();
  const confirmDialog = page.getByRole('dialog', { name: 'Remove TV Device' });
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole('button', { name: 'Remove TV', exact: true }).click();
  await expect(page.getByText('Changing A Display Is Not Available For Your Role')).toBeVisible();
  await expect(page.locator('#tv-card-tv-rail')).toBeVisible();
});
