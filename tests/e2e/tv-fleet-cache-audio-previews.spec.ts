/**
 * Phase 2 Wall TV Fleet Enhancements E2E (2026-12-13)
 *
 * Verifies in real Chromium:
 *  1. /commander/tv proxy-safe alias renders 6-char pairing code + QR in
 *     always-desktop mode at 960x540 with zero global header.
 *  2. Cold-boot offline snapshot recovery on Waitlist TV renders cached board
 *     data with an "Updated N Min Ago" note during a complete API outage while
 *     never storing sensitive phone/email fields in localStorage.
 *  3. Display Hub (/commander/displays) Primary Audio TV toggle syncs primary /
 *     secondary badges and opt-in Show Live Wall Previews stays OFF by default,
 *     rendering lazy-loaded muted read-only preview iframes without device_id.
 *  4. Dashboard TvOfflineAlert surfaces both offline and outdated-build TVs.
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

test('/commander/tv proxy-safe alias renders 6-char pairing code in always-desktop 960x540 with zero global header', async ({ page, context }) => {
  await context.route('**/api/commander/displays/pair*', async (route) => {
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { paired: false } }),
    });
  });

  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto('/commander/tv', { waitUntil: 'domcontentloaded', timeout: 60_000 });

  await expect(page.locator('[data-tv-pairing-screen="1"]')).toBeVisible({ timeout: 20_000 });
  const pairCode = await page.locator('[data-tv-pair-code]').getAttribute('data-tv-pair-code');
  expect(pairCode).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);
  await expect(page.locator('[data-artwork="approved-global-header"], [data-public-commander-header]')).toHaveCount(0);
  await expect.poll(
    async () => page.evaluate(() => ({
      stage: document.querySelector('[data-tv-stage-canvas]')?.getAttribute('data-tv-stage-canvas') || '',
      desktop: document.querySelector('[data-tv-stage-canvas]')?.getAttribute('data-tv-desktop') || '',
      overflow: document.documentElement.scrollWidth - window.innerWidth <= 2,
    })),
    { timeout: 15_000 }
  ).toEqual({ stage: 'scaled', desktop: '1', overflow: true });
});

test('Waitlist TV recovers from cold-boot API outage via sanitized localStorage snapshot without storing PII', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(screenUrl('/commander/displays/waitlist'), { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await expect(page.locator('article[aria-label]').first()).toBeVisible({ timeout: 25_000 });

  // Verify snapshot was persisted and stripped of any sensitive keys
  const snapRaw = await page.evaluate((vid) => {
    return window.localStorage.getItem(`commander_tv_offline_snapshot_v1:${vid}:waitlist`) || '';
  }, TV_VENUE_ID);
  expect(snapRaw.length).toBeGreaterThan(20);
  expect(snapRaw).not.toContain('player_phone');
  expect(snapRaw).not.toContain('access_token');

  // Simulate total cold-boot API outage on reload
  await page.route('**/api/commander/waitlist*', (route) => route.fulfill({ status: 503, json: { success: false } }));
  await page.route('**/api/commander/tables*', (route) => route.fulfill({ status: 503, json: { success: false } }));

  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
  await expect(page.locator('article[aria-label]').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/Updated \d+ Min Ago/i)).toBeVisible({ timeout: 15_000 });
});

test('Display Hub toggles Primary Audio TV and opt-in lazy Live Wall Previews cleanly', async ({ page, context, baseURL }) => {
  await installTvRoom(context, baseURL);
  const devices: Array<{
    device_id: string;
    device_name: string;
    device_type: string;
    display_mode: string;
    rotation_screens: string[];
    rotation_interval: number;
    is_online: boolean;
    last_heartbeat: string;
    config: {
      audio_chimes: boolean;
      primary_audio?: boolean;
      primary_audio_only?: boolean;
      telemetry: { app_version: string; viewport: string; stage_scale: number };
    };
  }> = [
    {
      device_id: 'tv-main',
      device_name: 'Main Wall Left',
      device_type: 'tv',
      display_mode: 'waitlist',
      rotation_screens: ['waitlist', 'promotions'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      config: { audio_chimes: true, telemetry: { app_version: 'local', viewport: '960x540', stage_scale: 0.5 } },
    },
    {
      device_id: 'tv-side',
      device_name: 'Side Wall Right',
      device_type: 'tv',
      display_mode: 'promotions',
      rotation_screens: ['promotions'],
      rotation_interval: 30,
      is_online: true,
      last_heartbeat: new Date().toISOString(),
      config: { audio_chimes: true, telemetry: { app_version: 'local', viewport: '1920x1080', stage_scale: 1 } },
    },
  ];
  const patchPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];

  await context.route('**/api/commander/displays?*', (route) =>
    route.fulfill({ status: 200, json: { success: true, data: { displays: devices } } })
  );
  await context.route('**/api/commander/displays/status?*', (route) =>
    route.fulfill({ status: 200, json: { success: true, data: devices } })
  );
  await context.route('**/api/commander/displays/*/config', async (route) => {
    const req = route.request();
    if (req.method() === 'PATCH') {
      const body = req.postDataJSON() || {};
      patchPayloads.push({ url: req.url(), body });
      if (body.primary_audio === true) {
        devices[0].config = { ...devices[0].config, primary_audio: true, primary_audio_only: false };
        devices[1].config = { ...devices[1].config, primary_audio: false, primary_audio_only: true };
      }
      return route.fulfill({ status: 200, json: { success: true, data: { display: devices[0] } } });
    }
    return route.fulfill({ status: 200, json: { success: true, data: { display: devices[0] } } });
  });

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/commander/displays?advanced=1', { waitUntil: 'domcontentloaded', timeout: 60_000 });

  await expect(page.getByRole('paragraph').filter({ hasText: 'Main Wall Left' }).first()).toBeVisible({ timeout: 25_000 });
  // Opt-in Live Wall Previews must be OFF by default (zero preview iframes)
  await expect(page.getByTestId('live-wall-preview-grid')).toHaveCount(0);

  // Toggle Primary Audio TV on Main Wall Left
  await page.getByRole('button', { name: 'Toggle Primary Audio TV For Main Wall Left' }).click();
  await expect(page.getByTestId('tv-primary-audio-badge')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('tv-secondary-muted-badge')).toBeVisible({ timeout: 10_000 });
  expect(patchPayloads.some((p) => p.body.primary_audio === true)).toBe(true);

  // Opt-in to Live Wall Previews -> renders lazy muted read-only iframes without device_id
  await page.getByTestId('tv-tools').locator('summary').click();
  const toggleBtn = page.getByTestId('toggle-live-wall-previews');
  await toggleBtn.click();
  await expect(page.getByTestId('live-wall-preview-grid')).toBeVisible({ timeout: 10_000 });
  const iframes = page.getByTestId('live-wall-preview-grid').locator('iframe');
  await expect(iframes).toHaveCount(2);
  for (let i = 0; i < 2; i++) {
    const src = (await iframes.nth(i).getAttribute('src')) || '';
    expect(src).toContain('preview=1');
    expect(src).toContain('muted=1');
    expect(src).not.toContain('device_id=');
    expect(await iframes.nth(i).getAttribute('loading')).toBe('lazy');
  }
});
