import { test, expect, type BrowserContext } from '@playwright/test';

// Lane 2 (2026-12-11): Send To TV, offline TVs, Reset All TVs To Standard,
// the TV schedule editor and the dashboard offline alert, against synthetic
// API fixtures on a local server.
test.use({ serviceWorkers: 'block', video: 'off' });

type Dev = Record<string, unknown>;

async function fixtures(
  context: BrowserContext,
  baseURL: string | undefined,
  opts: {
    role?: string;
    tvs?: boolean;
    failSend?: boolean;
    failDelete?: boolean;
    extraDevices?: Dev[];
    tables?: Dev[];
    activity?: Dev[];
  } = {}
) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic fixtures require a local server.');
  const now = Date.now();
  const devices: Dev[] = opts.tvs === false ? [] : [
    { device_id: 'tv-rail', device_name: 'Rail TV', device_type: 'tv', venue_id: 990001, display_mode: 'rotation', rotation_screens: ['waitlist', 'high_hand'], rotation_interval: 30, is_online: true, last_heartbeat: new Date(now - 10000).toISOString(), config: {} },
    { device_id: 'tv-bar', device_name: 'Bar TV', device_type: 'tv', venue_id: 990001, display_mode: 'waitlist', rotation_screens: [], rotation_interval: 30, is_online: false, last_heartbeat: '2026-12-11T20:15:00.000Z', config: {} },
    ...(opts.extraDevices || []),
  ];
  const activityLog: Dev[] = opts.activity || [
    {
      id: 'act-1',
      action: 'tv_renamed',
      actor_name: 'Manager Alex',
      target_id: 'tv-rail',
      target_name: 'Rail TV',
      metadata: { previous_name: 'TV 1', new_name: 'Rail TV' },
      status: 'success',
      created_at: new Date(now - 120000).toISOString(),
    },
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
    let body: unknown = null;
    if (req.method() !== 'GET') {
      try { body = req.postDataJSON(); } catch { body = null; }
    }
    if (req.method() !== 'GET') writes.push({ method: req.method(), path, body });
    let data: unknown = {};
    if (path === '/displays') {
      if (req.method() === 'DELETE') {
        const b = (body || {}) as { device_ids?: string[] };
        const removeSet = new Set(Array.isArray(b.device_ids) ? b.device_ids : []);
        const removedIds: string[] = [];
        for (let i = devices.length - 1; i >= 0; i--) {
          const did = String(devices[i].device_id || '');
          if (removeSet.has(did)) {
            removedIds.push(did);
            devices.splice(i, 1);
          }
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { removed_ids: removedIds, removed_count: removedIds.length } }),
        });
      }
      if (req.method() === 'POST') {
        const b = (body || {}) as Record<string, unknown>;
        const restored: Dev = {
          device_id: b.device_id,
          device_name: b.device_name || b.device_id,
          device_type: b.device_type || 'tv',
          venue_id: 990001,
          display_mode: b.display_mode || 'rotation',
          rotation_screens: Array.isArray(b.rotation_screens) ? b.rotation_screens : ['waitlist'],
          rotation_interval: Number(b.rotation_interval) || 30,
          is_online: false,
          last_heartbeat: null,
          config: (b.restore_config && typeof b.restore_config === 'object') ? { ...(b.restore_config as object) } : {},
        };
        devices.push(restored);
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { display: restored } }),
        });
      }
      data = { displays: devices };
    }
    if (path === '/tables') data = { tables: opts.tables || [] };
    if (path === '/displays/status') data = devices;
    if (path === '/displays/activity') data = { activity: activityLog };
    if (path === '/displays/pair' && req.method() === 'POST') {
      const b = (body || {}) as Record<string, unknown>;
      const replaceId = typeof b.replace_device_id === 'string' ? b.replace_device_id : '';
      let replacedName = '';
      if (replaceId) {
        const idx = devices.findIndex((d) => d.device_id === replaceId);
        if (idx >= 0) {
          replacedName = String(devices[idx].device_name || '');
          devices.splice(idx, 1);
        }
      }
      const newDev: Dev = {
        device_id: `tv-paired-${String(b.code || 'NEW').toLowerCase()}`,
        device_name: String(b.device_name || replacedName || 'Paired TV'),
        device_type: 'tv',
        venue_id: 990001,
        display_mode: String(b.display_mode || 'waitlist'),
        rotation_screens: ['waitlist'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: new Date().toISOString(),
        config: {},
      };
      devices.push(newDev);
      data = { display: newDev, replaced_device_id: replaceId || null, redirect_url: '/commander/displays/waitlist' };
    }
    if (path === '/displays/takeover') {
      if (req.method() === 'POST') {
        const b = (body || {}) as Record<string, unknown>;
        if (b.action === 'identify_all') {
          data = { targeted: devices.filter((d) => d.device_type === 'tv').length };
        } else if (b.action === 'capture_all_proof') {
          data = { targeted: devices.filter((d) => d.device_type === 'tv' && d.is_online).length };
        } else {
          data = {
            active_takeover: null,
            reload_nonce: '9',
            failed: 1,
            devices: [
              { device_id: 'tv-rail', device_name: 'Rail TV', ok: true, standard: 'rotation' },
              { device_id: 'tv-bar', device_name: 'Bar TV', ok: false, standard: 'rotation', error: 'Could Not Be Reset' },
            ],
          };
        }
      } else {
        data = { active_takeover: null, reload_nonce: null, sponsor_slides: [], room_open: true };
      }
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
        const nextCfg = { ...(dev.config as Record<string, unknown>) };
        let cfgTouched = false;
        if (b.floor_table_id !== undefined) { nextCfg.floor_table_id = b.floor_table_id; cfgTouched = true; }
        if (b.tv_schedule !== undefined) { nextCfg.tv_schedule = b.tv_schedule; cfgTouched = true; }
        if (b.location_note !== undefined) { nextCfg.location_note = b.location_note; cfgTouched = true; }
        if (b.sort_order !== undefined) { nextCfg.sort_order = b.sort_order; cfgTouched = true; }
        if (cfgTouched) dev.config = nextCfg;
        if (b.assignment_locked !== undefined) dev.assignment_locked = b.assignment_locked;
        if (b.device_name !== undefined) dev.device_name = b.device_name;
        if (b.display_mode !== undefined) dev.display_mode = b.display_mode;
        if (b.rotation_screens !== undefined) dev.rotation_screens = b.rotation_screens;
        if (b.rotation_interval !== undefined) dev.rotation_interval = b.rotation_interval;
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
  await page.goto('/commander/displays?advanced=1');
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
  await page.goto('/commander/displays?advanced=1');
  const send = page.getByLabel('Send Leaderboard To TV');
  await expect(send).toBeEnabled({ timeout: 60000 });
  await send.selectOption('tv-rail');
  await expect(page.getByText('Not Sent: Changing A Display Is Not Allowed For Your Role', { exact: true })).toBeVisible();
});

test('with no paired TV, Send To TV is disabled with its reason', async ({ page, context, baseURL }) => {
  await fixtures(context, baseURL, { tvs: false });
  await page.goto('/commander/displays?advanced=1');
  await expect(page.getByText('No Paired TV Devices Yet')).toBeVisible({ timeout: 60000 });
  const send = page.getByLabel('Send Waitlist Board To TV');
  await expect(send).toBeDisabled();
  await expect(send).toHaveAttribute('title', 'Pair A TV Under Connected TVs & Devices First');
});

test('an offline TV shows Offline Since in venue time and the heading counts it; the dashboard links to it', async ({ page, context, baseURL }) => {
  await fixtures(context, baseURL);
  await page.goto('/commander/displays?advanced=1');
  await expect(page.getByTestId('tv-offline-count')).toHaveText('1 Offline', { timeout: 60000 });
  await expect(page.getByText('Offline Since Dec 11, 2:15 PM')).toBeVisible();
  await page.goto('/commander/dashboard');
  const alert = page.getByTestId('tv-offline-alert');
  await expect(alert).toContainText('1 Room TV Is Offline', { timeout: 60000 });
  await expect(alert.getByRole('link')).toHaveAttribute('href', /\/commander\/displays#display-devices$/);
});

test('Reset All TVs To Standard asks first, then lists each TV result', async ({ page, context, baseURL }) => {
  const { writes } = await fixtures(context, baseURL);
  await page.goto('/commander/displays?advanced=1');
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
  await page.goto('/commander/displays?advanced=1');
  await page.locator('summary', { hasText: 'Room-Wide TV Controls' }).click();
  await expect(page.getByText('Reset All TVs Is For Owners And Managers.')).toBeVisible({ timeout: 60000 });
  await expect(page.getByRole('button', { name: 'Reset All TVs To Standard' })).toBeDisabled();
});

test('the schedule editor saves time ranges and dimming into the TV config', async ({ page, context, baseURL }) => {
  const { writes } = await fixtures(context, baseURL);
  await page.goto('/commander/displays?advanced=1');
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
  await page.goto('/commander/displays?advanced=1#display-devices');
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
  await page.goto('/commander/displays?advanced=1#display-devices');
  await page.getByTestId('tv-tools').locator('summary').click();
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

test('15-second Undo Restore re-creates a removed TV with its saved settings', async ({ page, context, baseURL }) => {
  const { writes } = await fixtures(context, baseURL);
  await page.goto('/commander/displays?advanced=1#display-devices');
  await page.getByTestId('remove-device-btn-tv-bar').click();
  await page.getByRole('dialog', { name: 'Remove TV Device' }).getByRole('button', { name: 'Remove TV', exact: true }).click();
  await expect(page.locator('#tv-card-tv-bar')).toHaveCount(0);
  const undoBanner = page.getByTestId('tv-undo-remove-banner');
  await expect(undoBanner).toBeVisible();
  await page.getByTestId('tv-undo-remove-btn').click();
  await expect(page.getByText('Bar TV Restored')).toBeVisible();
  await expect(page.locator('#tv-card-tv-bar')).toBeVisible();
  expect(writes.some((w) => w.method === 'POST' && w.path === '/displays')).toBe(true);
});

test('Bulk Remove Offline TVs modal removes selected offline TVs in one batch', async ({ page, context, baseURL }) => {
  const { writes } = await fixtures(context, baseURL, {
    extraDevices: [
      { device_id: 'tv-lobby-old', device_name: 'Lobby TV Old', device_type: 'tv', venue_id: 990001, display_mode: 'waitlist', rotation_screens: [], rotation_interval: 30, is_online: false, last_heartbeat: '2026-12-01T12:00:00.000Z', config: {} },
    ],
  });
  await page.goto('/commander/displays?advanced=1#display-devices');
  await page.getByTestId('tv-tools').locator('summary').click();
  const list = page.getByRole('list', { name: 'Paired TVs' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(list.getByRole('button', { name: /Bar TV/ })).toContainText('Offline');
  const openBtn = page.getByTestId('open-bulk-remove-offline-btn');
  await expect(openBtn).toContainText('Remove Offline TVs (2)', { timeout: 60000 });
  await openBtn.click();
  const modal = page.getByTestId('tv-bulk-remove-modal');
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('confirm-bulk-remove-btn')).toBeDisabled();
  await page.getByTestId('bulk-remove-row-tv-bar').click();
  await page.getByTestId('bulk-remove-row-tv-lobby-old').click();
  await page.getByTestId('confirm-bulk-remove-btn').click();
  await expect(page.locator('#tv-card-tv-bar')).toHaveCount(0);
  await expect(page.locator('#tv-card-tv-lobby-old')).toHaveCount(0);
  await expect(page.locator('#tv-card-tv-rail')).toBeVisible();
  const bulkDel = writes.find((w) => w.method === 'DELETE' && w.path === '/displays');
  expect(bulkDel?.body).toMatchObject({ venue_id: 990001 });
});

test('Inline Rename, Location Note, Playlist Reorder, Wall Order, Search/Filters, Compact Cards, Fleet Diagnostics, Readiness, Activity & Duplicate-Free Pair', async ({ page, context, baseURL }) => {
  const { writes } = await fixtures(context, baseURL, {
    extraDevices: [
      { device_id: 'tablet-t1', device_name: 'Table 1 Tablet', device_type: 'tablet', venue_id: 990001, display_mode: 'tables', rotation_screens: [], rotation_interval: 30, is_online: true, last_heartbeat: new Date().toISOString(), config: {} },
    ],
  });
  await page.goto('/commander/displays?advanced=1#display-devices');

  // Pre-Shift TV Wall Readiness banner visible
  await expect(page.getByTestId('tv-readiness-banner')).toBeVisible({ timeout: 60000 });

  await page.getByTestId('tv-tools').locator('summary').click();
  // One-tap Identify All TVs & Capture All Proofs
  await page.getByTestId('identify-all-tvs-btn').click();
  await expect(page.getByText('Identify Flash Sent To 2 Room TVs')).toBeVisible();
  await page.getByTestId('capture-all-proofs-btn').click();
  await expect(page.getByText('Live Proof Requested From 1 Online TV')).toBeVisible();

  // Inline Rename TV
  await page.getByTestId('rename-tv-btn-tv-rail').click();
  await page.getByTestId('rename-tv-input-tv-rail').fill('North Wall TV');
  await page.getByTestId('save-rename-tv-btn-tv-rail').click();
  await expect(page.getByTestId('tv-card-name-tv-rail')).toHaveText('North Wall TV');

  // Physical Location / Hardware Note
  await page.getByTestId('location-note-btn-tv-rail').click();
  await page.getByTestId('location-note-input-tv-rail').fill('Above Table 4 · HDMI 2');
  await page.getByTestId('save-location-note-btn-tv-rail').click();
  await expect(page.getByTestId('location-note-text-tv-rail')).toHaveText('Above Table 4 · HDMI 2');

  // Playlist Slide Sequence Reorder
  await page.getByTestId('playlist-move-right-tv-rail-waitlist').click();
  const reorderPatch = writes.find((w) => w.path === '/displays/tv-rail/config' && Array.isArray((w.body as Record<string, unknown>)?.rotation_screens));
  expect((reorderPatch?.body as Record<string, unknown>)?.rotation_screens).toEqual(['high_hand', 'waitlist']);

  // Custom Wall Order Move Down
  await page.getByTestId('move-tv-down-tv-rail').click();
  await expect(page.getByText('TV Wall Order Saved')).toBeVisible();

  // Compact Cards toggle collapses & expands Display & Hardware Settings
  const hwDetails = page.getByTestId('tv-hardware-settings-tv-rail');
  await expect(hwDetails).toHaveAttribute('open', '');
  await page.getByTestId('toggle-compact-cards-btn').click();
  await expect(hwDetails).not.toHaveAttribute('open', '');
  await page.getByTestId('toggle-compact-cards-btn').click();
  await expect(hwDetails).toHaveAttribute('open', '');

  // Search, Device Type & Status filters
  await page.getByTestId('filter-type-tablet').click();
  await expect(page.locator('#tv-card-tablet-t1')).toBeVisible();
  await expect(page.locator('#tv-card-tv-rail')).toHaveCount(0);
  await page.getByTestId('filter-type-all').click();
  await page.getByTestId('filter-status-offline').click();
  await expect(page.locator('#tv-card-tv-bar')).toBeVisible();
  await expect(page.locator('#tv-card-tv-rail')).toHaveCount(0);
  await page.getByTestId('clear-device-filters-btn').click();
  await page.getByTestId('tv-search-input').fill('HDMI 2');
  await expect(page.locator('#tv-card-tv-rail')).toBeVisible();
  await expect(page.locator('#tv-card-tv-bar')).toHaveCount(0);
  await page.getByTestId('clear-device-filters-btn').click();

  // Duplicate-free Quick-Pair: duplicate-name warning + Replace Offline TV selector
  await expect(page.getByTestId('pair-tv-by-code-bar')).toHaveCount(0);
  await page.getByRole('button', { name: 'Pair TV Device', exact: true }).click();
  await page.getByRole('button', { name: 'Enter TV Code', exact: true }).click();
  await page.locator('#claim-tv-name').fill('Bar TV');
  await expect(page.getByTestId('pair-duplicate-offline-warning')).toBeVisible();
  await page.getByTestId('pair-use-replace-btn').click();
  await expect(page.getByTestId('claim-tv-replace-select')).toHaveValue('tv-bar');
  await page.locator('#claim-tv-code').fill('ABCDEF');
  await page.getByRole('button', { name: 'Pair TV Now', exact: true }).click();
  const pairCall = writes.find((w) => w.method === 'POST' && w.path === '/displays/pair');
  expect(pairCall?.body).toMatchObject({ code: 'ABCDEF', replace_device_id: 'tv-bar' });

  // Inline Recent TV Activity panel loads audit events on expand
  const activityPanel = page.getByTestId('tv-recent-activity-panel');
  await activityPanel.locator('summary').click();
  await expect(page.getByTestId('tv-activity-list')).toContainText('Manager Alex');
});

test('brush role sees supervisor fleet actions disabled and manager bulk remove hidden while keeping single Remove TV enabled', async ({ page, context, baseURL }) => {
  await fixtures(context, baseURL, { role: 'brush' });
  await page.goto('/commander/displays?advanced=1#display-devices');
  await expect(page.getByTestId('remove-device-btn-tv-bar')).toBeEnabled({ timeout: 60000 });
  await page.getByTestId('tv-tools').locator('summary').click();
  await expect(page.getByTestId('identify-all-tvs-btn')).toBeDisabled();
  await expect(page.getByTestId('capture-all-proofs-btn')).toBeDisabled();
  await expect(page.getByTestId('open-bulk-remove-offline-btn')).toHaveCount(0);
});

test('two paired receivers show independent reports and a manager can swap and lock assignments', async ({ context, page, baseURL }) => {
  const { writes, devices } = await fixtures(context, baseURL);
  for (const [i, dev] of devices.entries()) {
    const screen = i ? 'clock' : 'waitlist';
    Object.assign(dev, { id: '10000000-0000-0000-0000-00000000000' + i, assignment_version: i,
      display_mode: screen, reported_screen: screen, is_online: true, last_heartbeat: new Date().toISOString(),
      reported_at: new Date().toISOString(), ...(i ? { reported_event: { name: 'Evening Bounty' } } : {}) });
  }
  await page.goto('/commander/displays?advanced=1#display-devices');
  const rail = page.getByTestId('fleet-tv-rail');
  await expect(rail).toContainText('Reported · Waitlist Board');
  await expect(page.getByTestId('fleet-tv-bar')).toContainText('Reported · Tournament Clock · Evening Bounty');
  await rail.locator('summary').click();
  await rail.getByLabel('Swap Screens With Rail TV').selectOption(String(devices[1].id));
  await page.getByRole('button', { name: 'Swap Screens', exact: true }).click();
  await expect.poll(() => writes.find(w => w.path === '/displays/zones')?.body).toMatchObject({
    first: devices[0].id, second: devices[1].id, action: 'swap_screens', first_version: 0, second_version: 1,
  });
  await rail.getByRole('button', { name: 'Lock Screen', exact: true }).click();
  await expect(rail.getByLabel('Change Screen For Rail TV')).toBeDisabled();
  await rail.getByRole('button', { name: 'Unlock Screen', exact: true }).click();
  await rail.getByLabel('Change Screen For Rail TV').selectOption('live_clock');
  await expect(rail).toContainText('Different Screen Reported');
  await expect(rail).toContainText('Assigned · Live Tournament Clock');
});

test('map follows nearest table without changing table assignments and floor staff cannot swap or lock', async ({ context, page, baseURL }) => {
  const id = '30000000-0000-0000-0000-000000000003';
  const { writes } = await fixtures(context, baseURL, { role: 'floor', tables: [{ id, table_number: 7, position_x: 260, position_y: 120 }] });
  await page.goto('/commander/displays?advanced=1');
  const rail = page.getByTestId('fleet-tv-rail');
  await rail.locator('summary').click();
  await expect(rail.getByRole('button', { name: 'Lock Screen' })).toHaveCount(0);
  await expect(rail.getByLabel('Swap Screens With Rail TV')).toHaveCount(0);
  await rail.getByLabel('Nearest Table').selectOption(id);
  await expect(rail).toContainText('Table 7');
  expect(writes.find(w => w.method === 'PATCH' && w.path === '/displays/tv-rail/config')?.body).toEqual({ floor_table_id: id });
  await page.locator('summary', { hasText: 'TV Floor Map' }).click();
  await expect(page.getByRole('img', { name: 'TV Locations By Table' })).toContainText('TV 1');
});
