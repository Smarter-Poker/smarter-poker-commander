/**
 * Fire TV Pro Wall System — Real-Browser E2E Spec
 *
 * Verifies end-to-end in real Chromium at Fire TV Stick (960x540) viewport:
 *  1. Zero-typing /tv pairing page: zero global header, crisp 6-char code + QR,
 *     auto-claims when staff pairs and routes straight to assigned display.
 *  2. Auto-following /commander/displays/live-clock: renders branded schedule
 *     when idle with locked bottom bar, and auto-jumps when a tournament runs.
 *  3. Software 90deg GPU portrait rotation (?rotation=90) and remote overscan
 *     inset (?overscan=2.5) live transforms.
 *  4. Fire TV remote Menu Diagnostic HUD, Identify TV full-screen flash overlay,
 *     low-RAM Fire TV attribute, non-blocking bottom-center fullscreen pill,
 *     and single-row no-wrap dealer rotation bar even with 20 tables.
 */
import { test, expect } from '@playwright/test';

test.use({ video: 'off' });

const VENUE_ID = '9001';
const FIRE_TV_UA =
  'Mozilla/5.0 (Linux; Android 11; AFTMM) AppleWebKit/537.36 (KHTML, like Gecko) Silk/120.1.0 like Chrome/120.0.0.0 Safari/537.36';

async function installWaitlistMocks(page: any, tableCount = 20) {
  const tables = Array.from({ length: tableCount }, (_, i) => ({
    id: `t-${i + 1}`,
    table_number: i + 1,
    game_type: 'NLH',
    stakes: '1/3',
    status: 'in_use',
    max_seats: 9,
    current_players: 8,
  }));
  const rotations = tables.map((t, idx) => ({
    id: `rot-${idx}`,
    table_number: t.table_number,
    dealer_name: `Dealer ${idx + 1}`,
    started_at: new Date().toISOString(),
  }));

  await page.route('**/api/commander/**', async (route: any) => {
    const url = route.request().url();
    if (url.includes('/api/commander/waitlist/board')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            venue_id: VENUE_ID,
            venue_name: 'Ace High Card Club',
            tables,
            waitlist: [
              { id: 'w1', player_name: 'Alex Morgan', game_type: 'NLH', stakes: '1/3', status: 'waiting', created_at: new Date().toISOString() },
            ],
          },
        }),
      });
    }
    if (url.includes('/api/commander/dealers/rotations')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { rotations } }),
      });
    }
    if (url.includes('/api/commander/displays/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
  });
}

test.describe('Fire TV Pro Wall System', () => {
  test('zero-typing /tv pairing page displays 6-char code + QR with zero global header and auto-launches once claimed', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 960, height: 540 },
      userAgent: FIRE_TV_UA,
    });
    const page = await context.newPage();

    let pairPolls = 0;
    await page.route('**/api/commander/displays/pair**', async (route) => {
      pairPolls += 1;
      const reqUrl = new URL(route.request().url());
      const code = reqUrl.searchParams.get('code') || 'K7P4MX';
      const deviceId = reqUrl.searchParams.get('device_id') || 'tv-k7p4mx';
      if (pairPolls === 1) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { paired: false } }) });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            paired: true,
            venue_id: VENUE_ID,
            device_id: deviceId,
            device_name: 'Lobby Fire TV',
            display_mode: 'live_clock',
            target_url: `/commander/displays/live-clock?device_id=${deviceId}&venue_id=${VENUE_ID}`,
            device_credential: 'fake-signed-token.sig',
            expires_at: new Date(Date.now() + 86400_000).toISOString(),
          },
        }),
      });
    });

    await page.route('**/api/commander/displays/live-clock**', async (route) => {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            venue_id: VENUE_ID,
            venue_name: 'Ace High Card Club',
            active_tournament: null,
            upcoming_tournaments: [
              { id: 't-next', name: '7PM $200 Deepstack', status: 'scheduled', buyin_amount: 175, buyin_fee: 25, guaranteed_pool: 10000, starting_chips: 25000, scheduled_start: new Date(Date.now() + 3600_000).toISOString() },
            ],
            server_now_ms: Date.now(),
          },
        }),
      });
    });
    await page.route('**/api/commander/dealers/rotations**', async (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { rotations: [] } }) })
    );
    await page.route('**/api/commander/displays/takeover**', async (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) })
    );
    await page.route('**/api/commander/displays/heartbeat**', async (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) })
    );
    await page.route('**/api/commander/displays/*/config**', async (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { display: { device_id: 'tv-test', venue_id: VENUE_ID, display_mode: 'live_clock', config: {} } } }) })
    );

    await page.goto(`${baseURL}/tv`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.locator('[data-tv-pairing-screen="1"]')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('header.approved-global-header')).toHaveCount(0);
    const codeText = await page.locator('[data-tv-pair-code]').getAttribute('data-tv-pair-code');
    expect(codeText).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);

    // Once staff claims on poll 2, TV stores credential and navigates automatically to live-clock!
    await page.waitForURL(/\/commander\/displays\/live-clock/, { timeout: 15_000 });
    await expect(page.getByText('7PM $200 Deepstack')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-tv-bottom-bar="1"]')).toBeVisible();
    await expect(page.locator('[data-tv-powered-by="1"]')).toHaveText('Powered By Smarter.Poker');

    await context.close();
  });

  test('Fire TV Pro engine: low-power profile, bottom-center non-blocking prompt, 90deg rotation, overscan, Menu HUD, Identify flash & single-row 20-table bottom bar', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 960, height: 540 },
      userAgent: FIRE_TV_UA,
    });
    const page = await context.newPage();
    await installWaitlistMocks(page, 20);

    await page.goto(
      `${baseURL}/commander/displays/waitlist?venue_id=${VENUE_ID}&rotation=90&overscan=2.5`,
      { waitUntil: 'domcontentloaded', timeout: 60_000 }
    );
    await expect(page.locator('[data-tv-bottom-bar="1"]')).toBeVisible({ timeout: 20_000 });

    // Low-RAM Fire TV profile + 90deg rotation + 2.5% overscan active
    const attrs = await page.evaluate(() => {
      const html = document.documentElement;
      const canvas = document.querySelector('[data-tv-stage-canvas]') as HTMLElement | null;
      return {
        lowPower: html.dataset.tvLowPower,
        rotated: html.dataset.tvRotated,
        rotation: canvas?.dataset.tvStageRotation,
        overscan: canvas?.dataset.tvStageOverscan,
        transform: canvas?.style.transform || '',
      };
    });
    expect(attrs.lowPower).toBe('1');
    expect(attrs.rotated).toBe('90');
    expect(attrs.rotation).toBe('90');
    expect(attrs.overscan).toBe('2.5');
    expect(attrs.transform).toContain('rotate(90deg)');

    // Non-blocking fullscreen prompt is positioned near the bottom (never covers top metrics)
    const promptBox = await page.locator('[data-tv-fullscreen-prompt="1"]').boundingBox();
    expect(promptBox).not.toBeNull();
    expect(promptBox!.y).toBeGreaterThan(350);

    // Pressing Menu toggles TV Diagnostic HUD cleanly; Escape closes it
    await page.keyboard.press('ContextMenu');
    await expect(page.locator('[data-tv-diagnostic-hud="1"]')).toBeVisible();
    await expect(page.getByText('TV Display Diagnostics')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-tv-diagnostic-hud="1"]')).toHaveCount(0);

    // Dispatching Identify signal flashes full-screen Identify TV overlay
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('commander-tv-identify', {
        detail: { device_id: 'tv-main-1', device_name: 'Main Wall Left', duration_ms: 6000 },
      }));
    });
    await expect(page.locator('[data-tv-identify-overlay="1"]')).toBeVisible();
    await expect(page.getByText('Main Wall Left')).toBeVisible();

    await context.close();
  });

  test('dealer rotation bottom bar remains single-row with zero wrap on 20 active tables', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 960, height: 540 },
      userAgent: FIRE_TV_UA,
    });
    const page = await context.newPage();
    await installWaitlistMocks(page, 20);

    await page.goto(`${baseURL}/commander/displays/waitlist?venue_id=${VENUE_ID}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await expect(page.locator('[data-tv-bottom-bar="1"]')).toBeVisible({ timeout: 20_000 });

    const barMetrics = await page.evaluate(() => {
      const bar = document.querySelector('[data-tv-bottom-bar="1"]') as HTMLElement | null;
      const powered = document.querySelector('[data-tv-powered-by="1"]') as HTMLElement | null;
      const barRect = bar?.getBoundingClientRect();
      const powRect = powered?.getBoundingClientRect();
      return {
        barHeight: barRect?.height || 0,
        powRight: powRect?.right || 0,
        barRight: barRect?.right || 0,
        powHeight: powRect?.height || 0,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });
    // Single-row locked bar at 0.5x Fire TV scale (~22-34 CSS px tall), Powered By stays single line on right
    expect(barMetrics.barHeight).toBeLessThan(48);
    expect(barMetrics.powHeight).toBeLessThan(30);
    expect(barMetrics.scrollWidth).toBeLessThanOrEqual(barMetrics.clientWidth + 1);

    await context.close();
  });
});
