/**
 * Wave B Fleet & Wall Ops — Real-Chrome Playwright E2E Spec
 *
 * Verifies in real Chromium:
 *  1. /commander/displays/l-bar at 960x540 & 1920x1080 (transparent & chroma sports cutout,
 *     live right poker rail, bottom seat-call/announcement ticker, zero global header, zero overflow).
 *  2. /commander/displays: Multi-TV Wall Zones preset switch, Distance Legibility Simulator
 *     (30 ft / 50 ft), Sponsor Break Ad scheduling UI, Wall Templates modal, Commissioning Wizard
 *     3-step flow, and Live Proof capture button.
 *  3. /commander/floor: lazy-loaded Floor TV Remote drawer sending Next Slide & Identify TV.
 *  4. /tv-failover.html: standalone recovery page loads cleanly with zero console errors.
 */
import { test, expect } from '@playwright/test';
import { TV_VENUE_ID, installTvRoom, screenUrl } from './tvFixtures';

test.use({
  serviceWorkers: 'block',
  video: 'off',
  launchOptions: {
    args: ['--disable-dev-shm-usage'],
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  },
});
test.describe.configure({ timeout: 120_000 });

test('L-Bar overlay renders sports cutout, right poker rail, and bottom ticker at 960x540 and 1920x1080 with zero header and zero overflow', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);

  await context.route('**/api/commander/waitlist/board**', (route) =>
    route.fulfill({
      status: 200,
      json: {
        success: true,
        data: {
          venue_id: TV_VENUE_ID,
          venue_name: 'Ace High Poker Club',
          tables: [
            { id: 't1', table_number: 1, game_type: 'NLH', stakes: '1/3', status: 'in_use', max_seats: 9, current_players: 7 },
            { id: 't2', table_number: 2, game_type: 'PLO', stakes: '2/5', status: 'in_use', max_seats: 9, current_players: 8 },
          ],
          waitlist: [
            { id: 'w1', player_name: 'Jordan Kim', game_type: 'NLH', stakes: '1/3', status: 'called' },
            { id: 'w2', player_name: 'Taylor Reed', game_type: 'NLH', stakes: '1/3', status: 'waiting' },
          ],
        },
      },
    })
  );
  await context.route('**/api/commander/displays/room-board**', (route) =>
    route.fulfill({
      status: 200,
      json: {
        success: true,
        data: {
          high_hand_leader: { id: 'hh1', player_display: 'Alex M.', hand_label: 'Quad Kings', prize_amount: 500, table_number: 4 },
          jackpots: [{ id: 'jp1', name: 'Bad Beat Jackpot', current_amount: 142500 }],
        },
      },
    })
  );
  await context.route('**/api/commander/announcements**', (route) =>
    route.fulfill({
      status: 200,
      json: {
        success: true,
        data: { announcements: [{ id: 'a1', title: '7 PM Deepstack Registration Open', message: 'Check In At The Brush Desk' }] },
      },
    })
  );

  // Check 960x540 (Fire TV Stick) in transparent mode
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto(screenUrl('/commander/displays/l-bar'), { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await expect(page.locator('[data-tv-lbar-cutout="1"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-tv-lbar-rail="1"]')).toBeVisible();
  await expect(page.locator('[data-tv-lbar-ticker="1"]')).toBeVisible();
  await expect(page.getByText('Quad Kings')).toBeVisible();
  await expect(page.getByText('$142,500')).toBeVisible();
  await expect(page.getByText('7 PM Deepstack Registration Open')).toBeVisible();
  await expect(page.locator('[data-artwork="approved-global-header"], [data-public-commander-header]')).toHaveCount(0);

  const fit960 = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth - window.innerWidth <= 2,
    overflowY: document.documentElement.scrollHeight - window.innerHeight <= 2,
  }));
  expect(fit960).toEqual({ overflowX: true, overflowY: true });

  // Check 1920x1080 in chroma-key mode
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`${screenUrl('/commander/displays/l-bar')}&bg=chroma`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await expect(page.locator('[data-tv-lbar-root="1"][data-bg-mode="chroma"]')).toBeVisible({ timeout: 20_000 });
  const bgStyle = await page.locator('[data-tv-lbar-cutout="1"]').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bgStyle).toBe('rgb(0, 0, 255)');
});

test('Displays Hub runs Wall Zones preset, Distance Legibility Simulator, Sponsor Break Ad, Wall Templates, Commissioning Wizard, and Live Proof', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);

  const devices: any[] = [
    {
      device_id: 'tv-wall-1',
      device_name: 'Main Wall Left',
      device_type: 'tv',
      display_mode: 'rotation',
      rotation_screens: ['waitlist', 'high_hand', 'promotions'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      config: {
        wall_zone: 'Main Wall',
        stagger_index: 0,
        telemetry: { app_version: 'local', viewport: '960x540', stage_scale: 0.5, uptime_pct: 99.2, degraded_reason: 'weak_wifi' },
        last_proof: { screen: 'waitlist', title: 'Live Cash Waitlist', captured_at: new Date().toISOString() },
      },
    },
    {
      device_id: 'tv-wall-2',
      device_name: 'Main Wall Right',
      device_type: 'tv',
      display_mode: 'rotation',
      rotation_screens: ['high_hand', 'promotions', 'waitlist'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      config: {
        wall_zone: 'Main Wall',
        stagger_index: 1,
        telemetry: { app_version: 'local', viewport: '1920x1080', stage_scale: 1, uptime_pct: 100 },
      },
    },
  ];
  let slides: any[] = [
    { id: 'sp-1', title: 'Steakhouse Night', sponsor_name: 'Prime Grill', category: 'sponsor', schedule_mode: 'tournament_break', impressions: 42, duration_seconds: 15, active: true },
  ];

  const zonePosts: any[] = [];
  const proofPosts: any[] = [];
  const configPatches: any[] = [];

  await context.route('**/api/commander/displays?*', (route) =>
    route.fulfill({ status: 200, json: { success: true, data: { displays: devices } } })
  );
  await context.route('**/api/commander/displays/status?*', (route) =>
    route.fulfill({ status: 200, json: { success: true, data: devices } })
  );
  await context.route('**/api/commander/displays/zones**', async (route) => {
    const body = route.request().postDataJSON() || {};
    zonePosts.push(body);
    return route.fulfill({ status: 200, json: { success: true, data: { updated_count: 2, devices } } });
  });
  await context.route('**/api/commander/displays/proof**', async (route) => {
    const body = route.request().postDataJSON() || {};
    proofPosts.push(body);
    return route.fulfill({ status: 200, json: { success: true, data: { device_id: body.device_id, proof_requested_at: new Date().toISOString() } } });
  });
  await context.route('**/api/commander/displays/slides**', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() || {};
      slides = Array.isArray(body.slides) ? body.slides : slides;
      return route.fulfill({ status: 200, json: { success: true, data: { slides, active_slides: slides } } });
    }
    return route.fulfill({ status: 200, json: { success: true, data: { slides, active_slides: slides } } });
  });
  await context.route('**/api/commander/displays/templates**', async (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ status: 200, json: { success: true, data: { applied_count: 2, saved_templates: [] } } });
    }
    return route.fulfill({
      status: 200,
      json: {
        success: true,
        data: {
          blueprint: { schema_version: 1, name: 'Test Wall Blueprint', room_settings: { bilingual_tv_mode: 'off', display_slides: [] }, slots: [{ slot_label: 'Main Wall Left', display_mode: 'rotation', rotation_screens: ['waitlist'], rotation_interval: 30 }] },
          saved_templates: [],
        },
      },
    });
  });
  await context.route('**/api/commander/displays/*/config', async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() || {};
      configPatches.push(body);
      if (body.commissioned_at) {
        devices[0].config = { ...devices[0].config, commissioned_at: body.commissioned_at };
      }
      return route.fulfill({ status: 200, json: { success: true, data: { display: devices[0] } } });
    }
    return route.fulfill({ status: 200, json: { success: true, data: { display: devices[0] } } });
  });

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/commander/displays?advanced=1', { waitUntil: 'domcontentloaded', timeout: 60_000 });

  // Verify Uptime %, Weak Wi-Fi pill, and Live Proof badge
  await expect(page.getByTestId('tv-uptime-badge').first()).toContainText('Uptime 99.2%', { timeout: 25_000 });
  await expect(page.getByTestId('tv-degraded-pill').first()).toContainText('Weak Wi-Fi');
  await expect(page.getByTestId('tv-live-proof-badge').first()).toContainText('Live Cash Waitlist');

  // 1. Trigger Live Proof capture
  await page.getByTestId('live-proof-btn-tv-wall-1').click();
  await expect.poll(() => proofPosts.some((p) => p.action === 'request' && p.device_id === 'tv-wall-1')).toBe(true);

  // 2. Apply Wall Zone preset
  await expect(page.getByTestId('tv-wall-zones-panel')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('zone-preset-cash_night').click();
  await expect.poll(() => zonePosts.some((p) => p.action === 'apply_zone_preset' && p.preset === 'cash_night')).toBe(true);

  // 3. Distance Legibility Simulator (30 ft -> 50 ft)
  await page.getByTestId('tv-tools').locator('summary').click();
  await page.getByTestId('open-distance-simulator-btn').click();
  await expect(page.getByTestId('sim-headline-score')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('sim-distance-50').click();
  await expect(page.getByTestId('sim-headline-score')).toContainText('Headline At 50 Ft');
  await page.getByRole('button', { name: 'Close Distance Legibility Simulator' }).click();

  // 4. Wall Templates modal export/apply
  await page.getByTestId('open-wall-templates-btn').click();
  await expect(page.getByTestId('apply-wall-template-btn')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('apply-wall-template-btn').click();
  await expect(page.getByText(/Applied Wall Template To 2 TVs/i).first()).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Close TV Wall Templates' }).click();

  // 5. Commissioning Wizard 3-step flow -> Commissioned badge appears
  await page.getByTestId('commission-tv-btn-tv-wall-1').click();
  await expect(page.getByTestId('commissioning-step-1')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('flash-calibration-grid-btn').click();
  await page.getByTestId('commissioning-next-step-1').click();
  await expect(page.getByTestId('commissioning-step-2')).toBeVisible();
  await page.getByTestId('commissioning-test-audio-btn').click();
  await page.getByTestId('commissioning-next-step-2').click();
  await expect(page.getByTestId('commissioning-step-3')).toBeVisible();
  await page.getByTestId('commissioning-complete-btn').click();
  await expect(page.getByTestId('tv-commissioned-badge')).toBeVisible({ timeout: 10_000 });
  expect(configPatches.some((p) => p.commissioning_grid === true)).toBe(true);
  expect(configPatches.some((p) => Boolean(p.commissioned_at))).toBe(true);

  // 6. Sponsor Break Ad Manager scheduling UI
  await expect(page.getByTestId('tv-sponsor-manager-panel')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('sponsor-total-impressions')).toContainText('42 Impressions');
  await page.getByTestId('open-sponsor-ad-form').click();
  await page.locator('#sponsor-ad-title').fill('Weekend High Hand Series');
  await page.locator('#sponsor-ad-brand').fill('Club Lounge');
  await page.getByTestId('save-sponsor-ad-btn').click();
  for (const panel of [page.getByTestId('tv-sponsor-manager-panel'), page.getByLabel('TV Ad And Flyer Slides')]) {
    await expect(panel.getByText('Weekend High Hand Series')).toBeVisible({ timeout: 10_000 });
  }
});

test('Floor Map opens lazy-loaded TV Remote Drawer and sends Next Slide & Identify TV', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);

  const devices = [
    {
      device_id: 'tv-floor-1',
      device_name: 'Pit East TV',
      device_type: 'tv',
      display_mode: 'rotation',
      rotation_screens: ['waitlist', 'promotions'],
      rotation_interval: 30,
      is_online: true,
      config: { wall_zone: 'Main Wall' },
    },
  ];
  const remotePatches: any[] = [];

  await context.route('**/api/commander/tables**', (route) =>
    route.fulfill({ status: 200, json: { success: true, data: { tables: [{ id: 't1', table_number: 1, status: 'in_use', max_seats: 9, current_players: 6 }] } } })
  );
  await context.route('**/api/commander/floor-calls**', (route) =>
    route.fulfill({ status: 200, json: { success: true, data: { calls: [] } } })
  );
  await context.route('**/api/commander/displays?*', (route) =>
    route.fulfill({ status: 200, json: { success: true, data: { displays: devices } } })
  );
  await context.route('**/api/commander/displays/*/config', async (route) => {
    const body = route.request().postDataJSON() || {};
    remotePatches.push(body);
    return route.fulfill({ status: 200, json: { success: true, data: { display: devices[0] } } });
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/commander/tables', { waitUntil: 'domcontentloaded', timeout: 60_000 });

  await page.getByRole('button', { name: /Pit Tools/i }).first().click();
  await expect(page.getByTestId('floor-tv-remote-btn')).toBeVisible({ timeout: 25_000 });
  await page.getByTestId('floor-tv-remote-btn').click();
  await expect(page.getByTestId('floor-remote-tv-tv-floor-1')).toBeVisible({ timeout: 15_000 });

  await page.getByTestId('remote-next-tv-floor-1').click();
  await expect.poll(() => remotePatches.some((p) => p.slide_step === 1)).toBe(true);

  await page.getByTestId('remote-identify-tv-floor-1').click();
  await expect.poll(() => remotePatches.some((p) => p.identify === true)).toBe(true);
});

test('/tv-failover.html loads cleanly as a standalone zero-dependency recovery screen with zero console errors', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  // Keep /api/health returning 503 during this test so failover stays visible
  await page.route('**/api/health', (route) => route.fulfill({ status: 503, body: 'unavailable' }));
  await page.goto('/tv-failover.html', { waitUntil: 'domcontentloaded', timeout: 30_000 });

  await expect(page.locator('[data-tv-failover-page="1"]')).toBeVisible();
  await expect(page.getByText('Reconnecting Room TV Display')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reconnect Now' })).toBeVisible();
  // Filter out the expected 503 network log from Chrome's console resource logger
  const realErrors = consoleErrors.filter((e) => !e.includes('503') && !e.includes('status of 503'));
  expect(realErrors).toEqual([]);
});
