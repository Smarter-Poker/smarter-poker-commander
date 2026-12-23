/**
 * Always-Desktop TV Displays & Universal TvDisplayShell E2E (2026-12-12)
 *
 * Proves that Smart TV browsers running at DPR=2 (960x540 / 960x484 Roku/Fire TV)
 * and DPR=3 (640x360 4K TVs) ALWAYS render full 1920x1080 desktop layouts with:
 *  - 4-column desktop Waitlist (never 2-column mobile pagination on 7 games),
 *  - cover viewport meta (`width=device-width, initial-scale=1, viewport-fit=cover`) so live Silk/HDMI resize events stay active,
 *  - zero global header and zero horizontal overflow,
 *  - zero direct-TV management/nav chrome on announcements, floor-wallboard, leaderboard,
 *  - uniform preview Back button on ?preview=1,
 *  - live Identify TV overlay via BroadcastChannel / Realtime.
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
test.describe.configure({ timeout: 180_000 });

test('Waitlist TV with 7 games renders 4 desktop columns on Roku/Fire TV (960x540, 960x484, 640x360, 1280x720, 1920x1080)', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);

  // Override /api/commander/settings with 7 games matching Dan's Hisense Roku TV scenario
  await context.route('**/api/commander/settings*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          venue_profile: { id: TV_VENUE_ID, name: 'Club JAQK', public_waitlist_available: true },
          venue_name: 'Club JAQK',
          show_player_names_on_display: true,
          room_open: true,
          desk_customization: {
            gameTypes: ['NLH 1/2', 'NLH 2/5', 'NLH 5/10', 'PLO 1/2', 'PLO 2/5', 'PLO 5/5', 'NLH 150/300'],
            tickerMessage: 'Live Waitlist - Desktop Mode Verified',
          },
        },
      }),
    });
  });

  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto(screenUrl('/commander/displays/waitlist'), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.locator('article[aria-label]').first()).toBeVisible({ timeout: 25_000 });

  // Viewport meta must keep width=device-width + viewport-fit=cover (never fixed width=1920,
  // which causes Blink/Chromium to suppress resize & ResizeObserver events on Silk/HDMI changes).
  await expect.poll(
    async () => (await page.locator('meta[name="viewport"]').last().getAttribute('content')) || '',
    { timeout: 15_000 }
  ).toMatch(/width=device-width.*viewport-fit=cover/);
  const viewportMetaContent = (await page.locator('meta[name="viewport"]').last().getAttribute('content')) || '';
  expect(viewportMetaContent).not.toContain('width=1920');

  // Live TV stages reserve a 4px OLED burn-in orbit safe inset at 1920x1080 as well,
  // keeping the 1920x1080 desktop canvas inside the safe viewport with mode='scaled'.
  for (const [w, h, expectMode] of [
    [960, 540, 'scaled'],
    [960, 484, 'scaled'],
    [640, 360, 'scaled'],
    [1280, 720, 'scaled'],
    [1920, 1080, 'scaled'],
  ] as Array<[number, number, string]>) {
    await page.setViewportSize({ width: w, height: h });

    await expect.poll(
      async () =>
        page.evaluate((expectedW) => {
          const canvas = document.querySelector('[data-tv-stage-canvas]') as HTMLElement | null;
          const grid = document.querySelector('section[aria-label="Game Queues"] [data-queue-page="shown"]') as HTMLElement | null;
          const cards = document.querySelectorAll('section[aria-label="Game Queues"] [data-queue-page="shown"] article').length;
          const header = document.querySelector('[data-artwork="approved-global-header"], [data-public-commander-header]');
          const canvasRectW = canvas?.getBoundingClientRect()?.width || 0;
          return {
            mode: canvas?.dataset?.tvStageCanvas || '',
            desktop: canvas?.dataset?.tvDesktop || '',
            columnsVar: grid ? getComputedStyle(grid).getPropertyValue('--columns').trim() : '',
            cardsOk: cards >= 3 && cards <= 4,
            canvasWidthOk: canvasRectW >= expectedW - 10 && canvasRectW <= expectedW + 2,
            overflowOk: document.documentElement.scrollWidth - window.innerWidth <= 2,
            hasGlobalHeader: Boolean(header),
          };
        }, w),
      { timeout: 15_000, message: `${w}x${h} always-desktop waitlist stage` }
    ).toEqual({
      mode: expectMode,
      desktop: '1',
      columnsVar: '4',
      cardsOk: true,
      canvasWidthOk: true,
      overflowOk: true,
      hasGlobalHeader: false,
    });
    await expect(page.getByText(/^Page [12]\/2$/)).toBeVisible({ timeout: 10_000 });
  }
});

test('Direct TV displays stay read-only desktop at 960x540 & 640x360 while ?preview=1 keeps Back & controls', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);

  // Direct announcements TV: zero Manage / mute chrome, desktop stage active
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto(screenUrl('/commander/displays/announcements'), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.getByText('Kitchen Open Late')).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole('button', { name: /Manage/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Urgent Chime/i })).toHaveCount(0);
  await expect(page.locator('[data-tv-stage-canvas="scaled"][data-tv-desktop="1"]')).toHaveCount(1, { timeout: 15_000 });

  // Direct floor-wallboard TV at 640x360 (DPR=3): zero Back To Floor Map, 12-col desktop grid intact
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto(screenUrl('/commander/displays/floor-wallboard'), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.getByText('PIT BOSS COMMAND WALLBOARD')).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole('button', { name: /Back To Floor Map/i })).toHaveCount(0);
  await expect(page.locator('[data-tv-stage-canvas="scaled"][data-tv-desktop="1"]')).toHaveCount(1, { timeout: 15_000 });
  await expect.poll(
    async () =>
      page.locator('main.cmd-tv-desktop-wallboard').evaluate((el) =>
        getComputedStyle(el).gridTemplateColumns.split(/\s+/).filter(Boolean).length
      ),
    { timeout: 10_000 }
  ).toBe(12);

  // Direct leaderboard TV: zero Room Boards / POY Standings mode buttons
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto(screenUrl('/commander/displays/leaderboard'), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.locator('[data-tv-stage-canvas="scaled"][data-tv-desktop="1"]')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Room Boards' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'POY Standings' })).toHaveCount(0);

  // Dealers TV at 640x360: horizontal flex-row desktop layout preserved
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto(screenUrl('/commander/displays/dealers'), { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.getByText('DEALER ROTATION')).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('[data-tv-stage-canvas="scaled"][data-tv-desktop="1"]')).toHaveCount(1, { timeout: 15_000 });
  await expect.poll(
    async () => page.locator('.cmd-tv-desktop-row').first().evaluate((el) => getComputedStyle(el).flexDirection),
    { timeout: 10_000 }
  ).toBe('row');

  // Preview mode on lobby & cashier shows DisplayPreviewBackButton
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const previewRoute of [
    screenUrl('/commander/lobby') + '&preview=1',
    screenUrl('/commander/displays/cashier-customer') + '&preview=1',
  ]) {
    await page.goto(previewRoute, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page.getByRole('button', { name: 'Back' })).toBeVisible({ timeout: 20_000 });
  }
});

test('Identify TV broadcast displays 5-second high-contrast screen identifier overlay', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(screenUrl('/commander/displays/waitlist') + '&device_id=room-tv', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.locator('article[aria-label]').first()).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('[data-tv-stage-canvas="scaled"][data-tv-desktop="1"]')).toHaveCount(1, { timeout: 15_000 });

  await page.evaluate((venueId) => {
    const ch = new BroadcastChannel('commander-tv-realtime');
    ch.postMessage({
      venue_id: String(venueId),
      event: 'identify',
      device_id: 'room-tv',
      device_name: 'Main Wall Left',
      ts: Date.now(),
    });
    ch.close();
  }, TV_VENUE_ID);

  const overlay = page.locator('[data-tv-identify-overlay="1"]');
  await expect(overlay).toBeVisible({ timeout: 10_000 });
  await expect(overlay).toContainText('THIS IS: Main Wall Left');
  await expect(overlay).toContainText('room-tv');
});

test('Waitlist pre-fits 1920x1080 stage synchronously before async TvViewportFitController chunk arrives (zero pagination jump)', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);
  const longEntries = Array.from({ length: 18 }, (_, i) => ({
    id: `long-${i}`,
    player_name: `Guest${i + 1} Surname`,
    game_type: 'NLH',
    stakes: '1/2',
    position: i + 1,
    status: 'waiting',
    created_at: new Date().toISOString(),
  }));
  await page.route('**/api/commander/waitlist?**', route => route.fulfill({ json: { success: true, data: longEntries } }));
  await page.route('**/_next/static/chunks/*', async route => {
    const res = await route.fetch();
    const body = await res.text();
    if (body.includes('data-tv-fullscreen-prompt')) {
      await new Promise(resolve => setTimeout(resolve, 450));
    }
    return route.fulfill({ response: res, body });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(screenUrl('/commander/displays/waitlist') + '&preview=1&scale=large', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await expect(page.locator('article[aria-label]').first()).toBeVisible({ timeout: 20_000 });

  const initial = await page.evaluate(() => ({
    stage: document.querySelector('[data-tv-stage-canvas]')?.getAttribute('data-tv-stage-canvas'),
    desktop: document.querySelector('[data-tv-stage-canvas]')?.getAttribute('data-tv-desktop'),
    nav: document.body.innerText.match(/Page \d+\/\d+/i)?.[0] || '',
  }));
  expect(initial.stage).toBe('scaled');
  expect(initial.desktop).toBe('1');
  expect(initial.nav).toMatch(/^Page 1\/\d+$/);

  await page.waitForTimeout(650);
  const afterChunk = await page.evaluate(() => ({
    stage: document.querySelector('[data-tv-stage-canvas]')?.getAttribute('data-tv-stage-canvas'),
    nav: document.body.innerText.match(/Page \d+\/\d+/i)?.[0] || '',
  }));
  expect(afterChunk.stage).toBe('scaled');
  expect(afterChunk.nav).toBe(initial.nav);
});
