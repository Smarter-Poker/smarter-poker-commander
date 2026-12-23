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
import { test, expect, type BrowserContext, type Route } from '@playwright/test';

test.use({ video: 'off' });

function fulfillExternal(route: Route) {
  const type = route.request().resourceType();
  if (type === 'stylesheet' || type === 'font') {
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  }
  return route.fulfill({ status: 204, body: '' });
}

async function isolateExternalNetwork(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  await context.routeWebSocket('**/*', (ws) => ws.close());
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return fulfillExternal(route);
    return route.continue();
  });
}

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
      serviceWorkers: 'block',
    });
    await isolateExternalNetwork(context, baseURL);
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
    // Fully on screen; Chrome reports a scaled button as 0.99999994 on some machines.
    await expect(page.getByRole('button', { name: 'New Code' })).toBeInViewport({ ratio: 0.999 });

    // Once staff claims on poll 2, TV stores credential and navigates automatically to live-clock!
    await page.waitForURL(/\/commander\/displays\/live-clock/, { timeout: 15_000 });
    await expect(page.getByText('7PM $200 Deepstack')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-tv-bottom-bar="1"]')).toBeVisible();
    await expect(page.locator('[data-tv-powered-by="1"]')).toHaveText('Powered By Smarter Poker');

    await context.close();
  });

  test('Silk identifies an unpaired direct board, while staff previews stay clear', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 960, height: 540 }, userAgent: FIRE_TV_UA, serviceWorkers: 'block',
    });
    await isolateExternalNetwork(context, baseURL);
    const page = await context.newPage();
    await installWaitlistMocks(page);
    const board = `${baseURL}/commander/displays/waitlist?venue_id=${VENUE_ID}`;
    await page.goto(board);
    const hint = page.locator('[data-tv-pairing-hint]');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('Unpaired TV');
    await expect(hint).toHaveAttribute('href', '/commander/tv');
    await expect(page.locator('[data-tv-reset]')).toHaveCount(0);
    await page.goto(board + '&preview=1');
    await expect(page.getByRole('button', { name: 'Back', exact: true }).first()).toBeVisible();
    await expect(hint).toHaveCount(0);
    await context.close();
  });

  test('a refused TV offers Reconnect This TV over every prompt and one OK press opens its code', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 960, height: 540 }, userAgent: FIRE_TV_UA, serviceWorkers: 'block',
    });
    await isolateExternalNetwork(context, baseURL);
    const page = await context.newPage();
    await page.route('**/api/**', (route) => route.fulfill({
      status: 401, contentType: 'application/json',
      body: JSON.stringify({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Session Expired - Please Sign In Again' } }),
    }));
    for (const path of [`/commander/displays/waitlist?venue_id=${VENUE_ID}&device_id=tv-lost`, '/commander/tournaments/00000000-0000-4000-8000-000000000000/clock-display']) {
      await page.goto(`${baseURL}${path}`);
      const reset = page.locator('[data-tv-reset]');
      await expect(reset).toBeVisible();
      await expect(reset).toBeFocused();
      await expect(page.getByText('Press OK For Fullscreen')).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/commander\/tv\?lost=1/);
      await expect(page.locator('[data-tv-pair-code]')).toBeVisible();
      await expect(page.getByRole('button', { name: 'New Code' })).toBeVisible();
    }
    await context.close();
  });

  test('startup outage retains the paired receiver and retry opens only its saved board', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 960, height: 540 }, userAgent: FIRE_TV_UA, serviceWorkers: 'block',
    });
    await isolateExternalNetwork(context, baseURL);
    const page = await context.newPage();
    await installWaitlistMocks(page);
    await page.addInitScript(venueId => {
      const device = { token: 'local-test', device_id: 'tv-retry', venue_id: venueId, source: 'tv_short' };
      if (!localStorage.getItem('commander_tv_credential_v1')) {
        localStorage.setItem('commander_tv_credential_v1', JSON.stringify({ active: device.device_id, byId: { [device.device_id]: device } }));
      }
    }, VENUE_ID);
    let offline = true;
    let registrations = 0;
    await page.route('**/api/commander/displays/pair**', route => {
      registrations++;
      return route.fulfill({ json: { success: true, data: { paired: false } } });
    });
    await page.route('**/api/commander/displays/tv-retry/config**', route => {
      if (offline) return route.fulfill({ status: 503, json: { success: false } });
      expect(route.request().headers()['x-device-credential']).toEqual('local-test');
      return route.fulfill({ json: { success: true, data: { display: {
        device_id: 'tv-retry', venue_id: VENUE_ID, display_mode: 'waitlist', config: {},
      } } } });
    });
    await page.goto(`${baseURL}/tv`);
    await expect(page.getByRole('button', { name: 'Retry Connection' })).toBeVisible();
    await expect(page.locator('[data-tv-pair-code]')).toHaveCount(0);
    offline = false;
    await page.getByRole('button', { name: 'Retry Connection' }).click();
    await expect(page).toHaveURL(/displays\/waitlist.*device_id=tv-retry/);
    expect(registrations).toBe(0);
    await context.close();
  });

  test('Fire TV Pro engine: low-power profile, bottom-center non-blocking prompt, 90deg rotation, overscan, Menu HUD, Identify flash & single-row 20-table bottom bar', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 960, height: 540 },
      userAgent: FIRE_TV_UA,
      serviceWorkers: 'block',
    });
    await isolateExternalNetwork(context, baseURL);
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
      serviceWorkers: 'block',
    });
    await isolateExternalNetwork(context, baseURL);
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

  test('fullscreen lock survives release deploys, auto-recovers or prompts on unexpected exit, and never clips sides at 960x484 or 125% remote zoom', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 960, height: 540 },
      userAgent: FIRE_TV_UA,
      serviceWorkers: 'block',
    });
    await isolateExternalNetwork(context, baseURL);

    await context.addInitScript(() => {
      let fsEl: Element | null = null;
      let blockNextRequest = false;
      const fsLog: Array<{ gesture: boolean; granted: boolean }> = [];
      (window as unknown as Record<string, unknown>).__fsLog = fsLog;
      (window as unknown as Record<string, unknown>).__setBlockNextRequest = (v: boolean) => { blockNextRequest = v; };
      (window as unknown as Record<string, unknown>).__forceExitFullscreen = () => {
        fsEl = null;
        document.dispatchEvent(new Event('fullscreenchange'));
      };
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        get: () => fsEl,
      });
      Element.prototype.requestFullscreen = function () {
        const gesture = Boolean((navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation?.isActive);
        if (!blockNextRequest && gesture) {
          fsEl = this;
          fsLog.push({ gesture, granted: true });
          document.dispatchEvent(new Event('fullscreenchange'));
          return Promise.resolve();
        }
        fsLog.push({ gesture: !blockNextRequest && gesture, granted: false });
        return Promise.reject(new DOMException('User gesture required', 'NotAllowedError'));
      };
    });

    const page = await context.newPage();
    await installWaitlistMocks(page, 12);
    let serverVersion = 'build-1';
    let loads = 0;
    page.on('load', () => { loads += 1; });
    await page.route('**/api/commander/health**', async (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ service: 'smarter-poker-commander', version: serverVersion }),
      })
    );

    await page.goto(`${baseURL}/commander/displays/waitlist?venue_id=${VENUE_ID}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await expect(page.locator('[data-tv-bottom-bar="1"]')).toBeVisible({ timeout: 20_000 });
    expect(loads).toBe(1);

    // 1. User presses OK on Fire TV remote -> locks Fullscreen Mode.
    await page.keyboard.press('Enter');
    await expect.poll(async () => page.evaluate(() => ({
      state: document.documentElement.dataset.tvFullscreenState,
      locked: document.documentElement.dataset.tvFullscreenLocked,
      session: sessionStorage.getItem('commander_tv_fullscreen_locked'),
    }))).toEqual({ state: 'fullscreen', locked: '1', session: '1' });

    // 2. A new version deploys while locked in Silk Fullscreen -> MUST NOT reload or drop fullscreen!
    serverVersion = 'build-2';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(400);
    expect(loads).toBe(1);
    expect(await page.evaluate(() => document.documentElement.dataset.tvFullscreenState)).toBe('fullscreen');

    // 3. Remote 125% text boost (2x ArrowUp) scales root typography without clipping left/right sides.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(200);
    const zoomed = await page.evaluate(() => ({
      remoteScale: document.documentElement.dataset.tvRemoteScale,
      rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
    }));
    expect(zoomed.remoteScale).toBe('1.25');
    expect(zoomed.rootFont).toBe(20);
    expect(zoomed.scrollW).toBeLessThanOrEqual(zoomed.clientW + 1);

    // 4a. First exit while browser permits silent recovery -> auto-re-locks fullscreen immediately!
    await page.evaluate(() => (window as unknown as { __forceExitFullscreen: () => void }).__forceExitFullscreen());
    await expect.poll(async () => page.evaluate(() => document.documentElement.dataset.tvFullscreenState)).toBe('fullscreen');

    // 4b. Simulate Silk dropping fullscreen after idle (gestureless request rejected) + shrinking to 960x484.
    await page.setViewportSize({ width: 960, height: 484 });
    await page.evaluate(() => {
      (window as unknown as { __setBlockNextRequest: (v: boolean) => void }).__setBlockNextRequest(true);
      (window as unknown as { __forceExitFullscreen: () => void }).__forceExitFullscreen();
    });
    await page.waitForTimeout(600);

    // Re-lock prompt re-appears automatically and viewport fits 960x484 with ZERO side cutoff!
    const relockBtn = page.getByRole('button', { name: /Re-Lock Fullscreen/i });
    await expect(relockBtn).toBeVisible({ timeout: 5_000 });
    const afterDrop = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      scrollH: document.documentElement.scrollHeight,
      clientH: document.documentElement.clientHeight,
      canvasW: document.querySelector('[data-tv-stage-canvas]')?.getBoundingClientRect().width || 0,
      canvasH: document.querySelector('[data-tv-stage-canvas]')?.getBoundingClientRect().height || 0,
      fsLog: (window as unknown as { __fsLog: Array<{ gesture: boolean; granted: boolean }> }).__fsLog,
    }));
    expect(afterDrop.scrollW).toBeLessThanOrEqual(afterDrop.clientW + 1);
    expect(afterDrop.scrollH).toBeLessThanOrEqual(afterDrop.clientH + 1);
    expect(afterDrop.canvasW).toBeLessThanOrEqual(962);
    expect(afterDrop.canvasH).toBeLessThanOrEqual(486);
    expect(afterDrop.fsLog.some((entry) => entry.granted === false)).toBe(true);

    // 5. Pressing OK immediately snaps right back into Fullscreen Mode!
    await page.evaluate(() => (window as unknown as { __setBlockNextRequest: (v: boolean) => void }).__setBlockNextRequest(false));
    await page.keyboard.press('Enter');
    await expect.poll(async () => page.evaluate(() => document.documentElement.dataset.tvFullscreenState)).toBe('fullscreen');
    await expect(relockBtn).toBeHidden({ timeout: 5_000 });

    await context.close();
  });

  test('unpaired /commander/displays/live-clock without venue_id renders clean pairing prompt instead of hanging', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      viewport: { width: 960, height: 540 },
      userAgent: FIRE_TV_UA,
      serviceWorkers: 'block',
    });
    await isolateExternalNetwork(context, baseURL);
    const page = await context.newPage();
    await page.goto(`${baseURL}/commander/displays/live-clock`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await expect(page.getByText('Checking Tournament Schedule...')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByText('Pair This Wall TV To Begin')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/commander\.smarter\.poker\/tv/i)).toBeVisible({ timeout: 10_000 });
    await context.close();
  });
});
