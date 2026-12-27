/**
 * Fire TV Stick / Amazon Silk Fullscreen & Real-Time Viewport Auto-Fit E2E
 *
 * Proves that on a Fire TV Stick (960x540 fullscreen AND 960x484 with Silk's
 * top browser bar visible), 720p TVs (1280x720), and live viewport resizes:
 *  1. Zero horizontal or vertical scrolling occurs on any TV display.
 *  2. 100% of Tournament Clock data (Total Entries, Players Remaining,
 *     Chips In Play, Average Stack, Prize Pool, Timer, Blinds, Next Level,
 *     Chip Leaders, Next Break, Payouts, Live Updates QR, Sports
 *     Ticker, Dealer Rotation, Powered By) stays completely visible inside the
 *     viewport with zero clipping.
 *  3. Real-time viewport changes (e.g. Silk browser bar hiding 960x484 -> 960x540
 *     -> 1920x1080) rescale immediately without a page reload.
 *  4. On Fire TV / Amazon Silk user agents, the auto-focused "Press OK For
 *     Fullscreen" prompt appears and pressing Enter (Fire TV remote OK/Select)
 *     invokes document.documentElement.requestFullscreen({ navigationUI: 'hide' })
 *     and clears the prompt once fullscreen activates.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { installTvRoom, screenUrl, TV_VENUE_ID } from './tvFixtures';

const FIRE_TV_SILK_UA =
  'Mozilla/5.0 (Linux; Android 9; AFTMM) AppleWebKit/537.36 (KHTML, like Gecko) Silk/120.1.0 like Chrome/120.0.0.0 Safari/537.36';
const TOURNAMENT_ID = 'tourn-firetv-1';
const qrWasm = resolve(__dirname, '../../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');
prepareZXingModule({ overrides: { locateFile: () => qrWasm, wasmBinary: Uint8Array.from(readFileSync(qrWasm)).buffer as ArrayBuffer } });

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120_000 });

async function installTournamentClockRoom(context: BrowserContext, baseURL: string | undefined, options: { payouts?: number; leaders?: number; defaultTheme?: boolean; tournamentId?: string; remainingSeconds?: number } = {}) {
  const tournamentId = options.tournamentId || TOURNAMENT_ID;
  await installTvRoom(context, baseURL);
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;

  const blindStructure = Array.from({ length: 16 }, (_, idx) => {
    if (idx === 4 || idx === 9) {
      return { is_break: true, label: 'Color Up Break', duration: 15, color_up: 'Color Up 100s' };
    }
    const base = (idx + 1) * 100;
    return { small_blind: base, big_blind: base * 2, ante: base * 2, duration: 20 };
  });

  const playerStacks = Array.from({ length: options.leaders ?? 16 }, (_, i) => ({
    id: `p-${i + 1}`,
    entry_id: `e-${i + 1}`,
    name: `Player ${i + 1} Name`,
    player_name: `Player ${i + 1} Name`,
    chips: 45000 - i * 1500,
    current_chips: 45000 - i * 1500,
    table_number: (i % 4) + 1,
    seat_number: (i % 8) + 1,
    status: 'active',
  }));

  const payload = {
    server_now_ms: Date.now(),
    tournament: {
      id: tournamentId,
      venue_id: TV_VENUE_ID,
      name: '4PM BOUNTY HUNT NLH',
      status: 'running',
      buyin_amount: 120,
      buyin_fee: 30,
      starting_chips: 20000,
      allows_rebuys: true,
      rebuy_end_level: 6,
      late_registration_levels: 6,
      clock_color: options.defaultTheme ? undefined : 'red',
      blind_structure: blindStructure,
      payout_structure: [
        { place: 1, pct: 45 },
        { place: 2, pct: 25 },
        { place: 3, pct: 15 },
        { place: 4, pct: 10 },
        { place: 5, pct: 5 },
      ],
    },
    clock: {
      current_level: 2,
      display_level: 3,
      current_blinds: { small_blind: 300, big_blind: 600, ante: 600 },
      next_blinds: { small_blind: 400, big_blind: 800, ante: 800 },
      clock_state: {
        status: 'running',
        remaining_seconds: options.remainingSeconds ?? 640,
        next_break_seconds: 1540,
      },
    },
    stats: {
      total_entries: 20,
      players_remaining: 16,
      total_rebuys: 4,
      total_chips: 400000,
      prize_pool: 2400,
      late_reg_open: true,
      player_stacks: playerStacks,
    },
    alerts: { on_break: false, hand_for_hand: false },
    tables: [1, 2, 3, 4].map((n) => ({
      table_number: n,
      players: playerStacks.filter((p) => p.table_number === n),
    })),
  };

  if (options.payouts !== undefined) payload.tournament.payout_structure = Array.from({ length: options.payouts }, (_, i) => ({ place:i + 1, pct:100 / Math.max(1, options.payouts || 1) }));
  await context.route(`${origin}/api/commander/tournaments/${tournamentId}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/floor-view') || url.pathname.endsWith('/clock')) {
      return route.fulfill({ status: 200, json: { success: true, data: payload } });
    }
    if (url.pathname.endsWith('/entries')) {
      return route.fulfill({ status: 200, json: { success: true, data: { entries: playerStacks } } });
    }
    return route.fulfill({ status: 200, json: { success: true, data: payload } });
  });

  await context.route(`${origin}/api/commander/tournaments/${tournamentId}`, async (route) => {
    return route.fulfill({ status: 200, json: { success: true, data: { tournament: payload.tournament } } });
  });
  return payload;
}

async function assertZeroDocumentScroll(page: Page, label: string) {
  const scroll = await page.evaluate(() => ({
    scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    scrollY: document.documentElement.scrollHeight - document.documentElement.clientHeight,
  }));
  expect(scroll.scrollX, `${label}: horizontal scroll`).toBeLessThanOrEqual(0);
  expect(scroll.scrollY, `${label}: vertical scroll`).toBeLessThanOrEqual(0);
}

test('Tournament Clock fits 100% inside Fire TV 960x540 and 960x484 (with Silk bar) and adapts in real time', async ({ page, context, baseURL }) => {
  await installTournamentClockRoom(context, baseURL);

  // Start at 960x484 (Fire TV Stick with Amazon Silk top browser bar still visible)
  await page.setViewportSize({ width: 960, height: 484 });
  await page.goto(`/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  });

  await expect(page.getByText('4PM BOUNTY HUNT NLH')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('timer', { name: 'Tournament Countdown' })).toBeVisible();
  await expect(page.locator('[data-artwork="approved-global-header"]')).toHaveCount(0);
  await expect(page.locator('[data-tv-stage-viewport="active"]')).toHaveCount(1);

  const checkAllClockSectionsInsideViewport = async (vw: number, vh: number, label: string) => {
    await page.waitForTimeout(250);
    await assertZeroDocumentScroll(page, label);

    const canvasState = await page.evaluate(() => {
      const vp = document.querySelector('[data-tv-stage-viewport]') as HTMLElement | null;
      const c = document.querySelector('[data-tv-stage-canvas]') as HTMLElement | null;
      const vr = vp?.getBoundingClientRect();
      const r = c?.getBoundingClientRect();
      return {
        mode: c?.dataset.tvStageCanvas || null,
        scale: Number(c?.dataset.tvStageScale || 0),
        vpW: vr?.width || 0,
        vpH: vr?.height || 0,
        w: r?.width || 0,
        h: r?.height || 0,
      };
    });
    expect(canvasState.w, `${label}: canvas width reserves the 4px orbit safe area`).toBeGreaterThanOrEqual(canvasState.vpW - 8.1);
    expect(canvasState.w, `${label}: canvas width does not exceed viewport`).toBeLessThanOrEqual(vw + 2);
    expect(canvasState.h, `${label}: canvas height reserves the 4px orbit safe area`).toBeGreaterThanOrEqual(canvasState.vpH - 8.1);
    expect(canvasState.h, `${label}: canvas height does not exceed viewport`).toBeLessThanOrEqual(vh + 2);

    // Every single section that was clipped in the Firestick screenshot must sit 100% inside [0, vw] x [0, vh]
    const requiredMarkers = [
      'Level 3', 'Total Entries', 'Players Remaining', 'Chips In Play',
      'Average Stack', 'Prize Pool', 'Current Blinds', '300 / 600',
      'Next Level', 'Chip Leaders', 'Next Break', 'Payouts',
      'Live Updates', 'Powered By Smarter Poker',
    ];
    for (const marker of requiredMarkers) {
      const loc = page.getByText(marker, { exact: false }).first();
      await expect(loc, `${label}: "${marker}" visible`).toBeVisible();
      const box = await loc.boundingBox();
      expect(box, `${label}: "${marker}" has bounding box`).not.toBeNull();
      expect(box!.x, `${label}: "${marker}" left >= 0`).toBeGreaterThanOrEqual(-1);
      expect(box!.y, `${label}: "${marker}" top >= 0`).toBeGreaterThanOrEqual(-1);
      expect(box!.x + box!.width, `${label}: "${marker}" right <= ${vw}`).toBeLessThanOrEqual(vw + 2);
      expect(box!.y + box!.height, `${label}: "${marker}" bottom <= ${vh}`).toBeLessThanOrEqual(vh + 2);
    }
  };

  // 1. Fire TV Stick WITH Silk browser bar still visible (960x484)
  await checkAllClockSectionsInsideViewport(960, 484, 'Fire TV 960x484 (with Silk bar)');
  if (process.env.FIRETV_SHOTS) {
    mkdirSync(process.env.FIRETV_SHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.FIRETV_SHOTS, 'clock-firetv-960x484.png') });
  }

  // 2. Real-time resize to Fire TV Stick fullscreen (960x540) without page reload
  await page.setViewportSize({ width: 960, height: 540 });
  await checkAllClockSectionsInsideViewport(960, 540, 'Fire TV 960x540 (fullscreen)');
  if (process.env.FIRETV_SHOTS) {
    await page.screenshot({ path: join(process.env.FIRETV_SHOTS, 'clock-firetv-960x540.png') });
  }

  // 3. Real-time resize to 720p TV (1280x720)
  await page.setViewportSize({ width: 1280, height: 720 });
  await checkAllClockSectionsInsideViewport(1280, 720, '720p TV 1280x720');

  // 4. Real-time resize back to 1080p native (1920x1080) -> mode switches back to native
  await page.setViewportSize({ width: 1920, height: 1080 });
  await checkAllClockSectionsInsideViewport(1920, 1080, '1080p Native 1920x1080');
  const nativeMode = await page.evaluate(
    () => (document.querySelector('[data-tv-stage-canvas]') as HTMLElement | null)?.dataset.tvStageCanvas
  );
  expect(nativeMode).toBe('scaled'); // The visible board retains a 4px orbit safe area at native TV resolution.
});

test('Fire TV Silk UA shows auto-focused fullscreen prompt and pressing Enter invokes requestFullscreen({ navigationUI: hide })', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    userAgent: FIRE_TV_SILK_UA,
    viewport: { width: 960, height: 484 },
    serviceWorkers: 'block',
  });
  try {
    await installTournamentClockRoom(context, baseURL);
    await context.addInitScript(() => {
      const calls: Array<{ args: unknown[]; gesture: boolean }> = [];
      let fsEl: Element | null = null;
      let recoveryNeedsEnter = false;
      (window as unknown as Record<string, unknown>).__fsCalls = calls;
      window.addEventListener('fixture-exit-fullscreen',()=>{
        recoveryNeedsEnter = true;
        fsEl = null;
        document.dispatchEvent(new Event('fullscreenchange'));
      });
      window.addEventListener('keydown', event => {
        if (event.isTrusted && event.key === 'Enter') recoveryNeedsEnter = false;
      }, true);
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        get: () => fsEl,
      });
      Element.prototype.requestFullscreen = function (opts?: FullscreenOptions) {
        const active = Boolean((navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation?.isActive);
        calls.push({ args: opts ? [opts] : [], gesture: active });
        if (recoveryNeedsEnter) return Promise.reject(new DOMException('A new user gesture is required', 'NotAllowedError'));
        fsEl = this;
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      };
    });

    const page = await context.newPage();
    await page.goto(`${baseURL}/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });

    const promptBtn = page.getByRole('button', { name: 'Press OK For Fullscreen' });
    await expect(promptBtn).toBeVisible({ timeout: 30_000 });

    // Fire TV remote OK / Select press -> Enter on focused button
    await page.keyboard.press('Enter');

    await expect(promptBtn).toBeHidden({ timeout: 10_000 });
    const result = await page.evaluate(() => ({
      calls: (window as unknown as { __fsCalls: Array<{ args: unknown[]; gesture: boolean }> }).__fsCalls,
      state: document.documentElement.dataset.tvFullscreenState,
    }));
    expect(result.state).toBe('fullscreen');
    expect(result.calls.some((c) => c.gesture && JSON.stringify(c.args).includes('hide'))).toBe(true);
    await page.evaluate(()=>window.dispatchEvent(new Event('fixture-exit-fullscreen')));
    const relockBtn = page.getByRole('button', { name: 'Press OK To Re-Lock Fullscreen', exact: true });
    await expect(relockBtn).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(relockBtn).toBeHidden();
    expect(await page.evaluate(()=>document.documentElement.dataset.tvFullscreenState)).toBe('fullscreen');
  } finally {
    await context.close();
  }
});

test('All major wall TV displays fit cleanly inside Fire TV 960x540 with zero scrolling', async ({ page, context, baseURL }) => {
  await installTournamentClockRoom(context, baseURL);
  await page.setViewportSize({ width: 960, height: 540 });

  const routes = [
    screenUrl('/commander/displays/waitlist'),
    screenUrl('/commander/displays/combined'),
    screenUrl('/commander/displays/promotions'),
    screenUrl('/commander/displays/tables'),
    screenUrl('/commander/displays/dealers'),
    screenUrl('/commander/displays/leaderboard'),
    screenUrl('/commander/displays/announcements'),
    screenUrl('/commander/displays/floor-wallboard'),
    `/commander/tournaments/${TOURNAMENT_ID}/seating-display?venue_id=${TV_VENUE_ID}`,
    `/commander/tournaments/${TOURNAMENT_ID}/structure-display?venue_id=${TV_VENUE_ID}`,
  ];

  for (const route of routes) {
    const errors: string[] = [];
    const onErr = (e: Error) => errors.push(e.message);
    page.on('pageerror', onErr);
    await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForTimeout(600);
    await assertZeroDocumentScroll(page, route);
    const stage = await page.evaluate(() => {
      const vp = document.querySelector('[data-tv-stage-viewport]') as HTMLElement | null;
      const c = document.querySelector('[data-tv-stage-canvas]') as HTMLElement | null;
      const vr = vp?.getBoundingClientRect();
      const expectedScale = vr ? Math.min((vr.width - 8) / 1920, (vr.height - 8) / 1080) : 0.5;
      return { mode: c?.dataset.tvStageCanvas, scale: Number(c?.dataset.tvStageScale || 0), expectedScale };
    });
    expect(stage.mode, `${route}: scaled on 960x540 Fire TV`).toBe('scaled');
    expect(stage.scale, `${route}: proportional scale on 960x540`).toBeCloseTo(stage.expectedScale, 2);
    expect(errors, `${route}: no page errors`).toEqual([]);
    page.off('pageerror', onErr);
  }
});

test('Dealer Rotation stays in a locked bottom frame and the Waiting List QR sits beside the announcements', async ({ page, context, baseURL }) => {
  await installTournamentClockRoom(context, baseURL);

  for (const [vw, vh] of [[960, 540], [1920, 1080]] as const) {
    await page.setViewportSize({ width: vw, height: vh });
    for (const [name, url] of [
      ['waitlist', screenUrl('/commander/displays/waitlist')],
      ['clock-display', `/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`],
    ] as const) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await expect(page.locator('[data-artwork="approved-global-header"]'), `${name} @ ${vw}x${vh}: zero global header`).toHaveCount(0);
      const bar = page.locator('[data-tv-bottom-bar="1"]');
      await expect(bar, `${name} @ ${vw}x${vh}: bottom bar visible`).toBeVisible({ timeout: 30_000 });
      const dealerStrip = bar.getByRole('complementary', { name: 'Dealer Rotation And Table Breaks' });
      await expect(dealerStrip, `${name} @ ${vw}x${vh}: dealer rotation inside bottom bar`).toContainText('Dealer Rotation');
      await expect(bar.locator('[data-tv-powered-by="1"]')).toHaveText(
        name === 'waitlist' ? 'Powered By Smarter.Poker' : 'Powered By Smarter Poker'
      );
      if (name === 'clock-display') {
        await expect(page.locator('[data-clock-qr-panel] svg')).toHaveAttribute('data-qr-grid-ready', 'true');
        // QR rasterization and the footer's ResizeObserver finish on different
        // frames. Measure only after the fitted panel width reaches the footer.
        // Keep the independent sub-2px centering check below at both resolutions.
        await expect.poll(() => page.locator('[data-clock-qr-panel]').evaluate(panel => {
          const style = getComputedStyle(panel);
          return style.getPropertyValue('--clock-qr-width').trim() === style.width;
        }), { message: 'Footer column tracks the fitted Live Updates panel' }).toBe(true);
      } else {
        const footer = page.getByLabel('Player Display Footer', { exact: true });
        await expect(footer.locator('[data-tv-bottom-bar="1"]')).toBeVisible();
        await expect(footer.getByLabel('Room Announcements', { exact: true })).toBeVisible();
        const mobile = footer.getByRole('group', { name: 'Mobile Waiting List' });
        await expect(mobile.getByRole('link').locator('svg')).toHaveAttribute('data-qr-grid-ready', 'true');
        await expect(page.locator('header [aria-label="Mobile Waiting List"]')).toHaveCount(0);
        await expect(page.locator('[data-tv-powered-by="1"]')).toHaveCount(1);
      }

      const geom = await page.evaluate(() => {
        const bar = document.querySelector('[data-tv-bottom-bar="1"]')!;
        const b = bar.getBoundingClientRect();
        const frame = bar.closest('main') || bar.parentElement!;
        const frameRect = frame.getBoundingClientRect();
        const frameStyle = getComputedStyle(frame);
        const scale = frameRect.width / (frame as HTMLElement).offsetWidth;
        const frameBottom = frameRect.bottom - (parseFloat(frameStyle.borderBottomWidth || '0') + parseFloat(frameStyle.paddingBottom || '0')) * scale;
        const footer = bar.closest('[aria-label="Player Display Footer"]');
        const qr = footer?.querySelector('[aria-label="Mobile Waiting List"] a')?.getBoundingClientRect();
        const ticker = footer?.querySelector('[aria-label="Room Announcements"]')?.getBoundingClientRect();
        const queues = frame.querySelector('[aria-label="Game Queues"]')?.getBoundingClientRect();
        const d = document.querySelector('[data-tv-bottom-bar="1"] aside')!.getBoundingClientRect();
        const powered = document.createRange();
        powered.selectNodeContents(document.querySelector('[data-tv-powered-by="1"]')!);
        const p = powered.getBoundingClientRect();
        const clockQr = frame.querySelector('[data-clock-qr-panel]')?.getBoundingClientRect();
        const nothingBelow = Array.from(document.querySelectorAll('main > *, [data-tv-stage-canvas] > *'))
          .filter((el) => !el.contains(document.querySelector('[data-tv-bottom-bar="1"]')))
          .every((el) => el.getBoundingClientRect().top < b.bottom - 1);
        return {
          frameBottom, qrRight: qr?.right, qrLeft: qr?.left, qrTop: qr?.top, qrBottom: qr?.bottom,
          queuesBottom: queues?.bottom, tickerRight: ticker?.right,
          tickerCenterY: ticker ? (ticker.top + ticker.bottom) / 2 : null,
          vh: window.innerHeight,
          vw: window.innerWidth,
          barBottom: b.bottom,
          barRight: b.right,
          dealerCenterY: d.top + d.height / 2,
          dealerRight: d.right,
          poweredCenterY: p.top + p.height / 2,
          poweredLeft: p.left,
          poweredRight: p.right,
          barTop: b.top,
          poweredTop: p.top,
          poweredBottom: p.bottom,
          clockQrCenterX: clockQr ? (clockQr.left + clockQr.right) / 2 : null,
          clockQrBottom: clockQr?.bottom,
          nothingBelow,
        };
      });

      // Locked to the very bottom edge of the viewport (nothing under it)
      expect(Math.abs(geom.barBottom - geom.frameBottom), `${name} @ ${vw}x${vh}: bottom bar flush with bottom edge`).toBeLessThanOrEqual(4);
      expect(geom.nothingBelow, `${name} @ ${vw}x${vh}: nothing appears under the bottom bar`).toBe(true);
      expect(geom.poweredTop).toBeGreaterThanOrEqual(geom.barTop - 1);
      expect(geom.poweredBottom).toBeLessThanOrEqual(geom.barBottom + 1);
      expect(geom.poweredLeft).toBeGreaterThanOrEqual(geom.dealerRight - 1);
      expect(Math.abs(geom.dealerCenterY - geom.poweredCenterY), `${name} @ ${vw}x${vh}: same row as Dealer Rotation`).toBeLessThanOrEqual(8);
      if (name === 'waitlist') {
        expect(Math.abs(geom.tickerCenterY! - (geom.qrTop! + geom.qrBottom!) / 2)).toBeLessThanOrEqual(4);
        expect(geom.qrLeft).toBeGreaterThanOrEqual(geom.tickerRight! - 1);
        expect(geom.barRight - geom.qrRight!).toBeLessThanOrEqual(30);
        expect(geom.qrRight).toBeLessThanOrEqual(geom.barRight + 1);
        expect(geom.qrTop).toBeGreaterThanOrEqual(geom.queuesBottom! - 1);
        expect(geom.qrBottom).toBeLessThan(geom.barTop);
      } else {
        expect(geom.clockQrCenterX, 'The clock has a Live Updates panel').not.toBeNull();
        expect(geom.poweredTop).toBeGreaterThanOrEqual(geom.clockQrBottom!);
        expect(Math.abs((geom.poweredLeft + geom.poweredRight) / 2 - geom.clockQrCenterX!)).toBeLessThan(2);
      }

      if (process.env.FIRETV_SHOTS && vw === 960) {
        mkdirSync(process.env.FIRETV_SHOTS, { recursive: true });
        await page.screenshot({ path: join(process.env.FIRETV_SHOTS, `${name}-bottom-bar-960x540.png`) });
      }
    }
  }
});

test('Never-sleep dual-layer keep-awake engine activates on live TV displays with HTTP 200 media and stays off in preview mode', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    userAgent: FIRE_TV_SILK_UA,
    viewport: { width: 960, height: 540 },
    serviceWorkers: 'block',
  });
  try {
    await installTournamentClockRoom(context, baseURL);

    // Verify both tiny keep-awake media files serve cleanly with 200 OK.
    const mp4Res = await context.request.get(`${baseURL}/media/tv-keepawake.mp4`);
    expect(mp4Res.status(), 'MP4 keep-awake asset HTTP 200').toBe(200);
    expect(mp4Res.headers()['content-type'] || '').toContain('video/mp4');
    const webmRes = await context.request.get(`${baseURL}/media/tv-keepawake.webm`);
    expect(webmRes.status(), 'WebM keep-awake asset HTTP 200').toBe(200);
    expect(webmRes.headers()['content-type'] || '').toContain('video/webm');

    // Instrument navigator.wakeLock so we verify real acquisition + auto-reacquisition on release.
    await context.addInitScript(() => {
      const sentinels: Array<{ release: () => Promise<void>; _fireRelease: () => void }> = [];
      (window as unknown as Record<string, unknown>).__wakeRequests = 0;
      (window as unknown as Record<string, unknown>).__releaseWakeSentinel = () => {
        sentinels[sentinels.length - 1]?._fireRelease();
      };
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: async (type: string) => {
            if (type !== 'screen') throw new Error('Expected screen wake lock');
            (window as unknown as Record<string, number>).__wakeRequests += 1;
            const listeners: Array<() => void> = [];
            const sentinel = {
              released: false,
              addEventListener: (evt: string, fn: () => void) => {
                if (evt === 'release') listeners.push(fn);
              },
              removeEventListener: (evt: string, fn: () => void) => {
                const idx = listeners.indexOf(fn);
                if (evt === 'release' && idx >= 0) listeners.splice(idx, 1);
              },
              release: async () => {
                sentinel.released = true;
              },
              _fireRelease: () => {
                sentinel.released = true;
                for (const fn of [...listeners]) fn();
              },
            };
            sentinels.push(sentinel);
            return sentinel;
          },
        },
      });
    });

    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseURL}/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await expect(page.getByText('4PM BOUNTY HUNT NLH')).toBeVisible({ timeout: 30_000 });

    const video = page.locator('video[data-tv-keep-awake-video="1"]');
    await expect(video).toHaveCount(1);

    await page.waitForFunction(
      () => document.documentElement.dataset.tvWakeLock === 'screen+video',
      null,
      { timeout: 15_000 }
    );

    const videoProps = await page.evaluate(() => {
      const v = document.querySelector('video[data-tv-keep-awake-video="1"]') as HTMLVideoElement | null;
      return {
        muted: v?.muted,
        loop: v?.loop,
        playsInline: v?.playsInline,
        ariaHidden: v?.getAttribute('aria-hidden'),
        paused: v?.paused,
        wakeLock: document.documentElement.dataset.tvWakeLock,
        wakeRequests: (window as unknown as Record<string, number>).__wakeRequests,
      };
    });
    expect(videoProps.muted).toBe(true);
    expect(videoProps.loop).toBe(true);
    expect(videoProps.playsInline).toBe(true);
    expect(videoProps.ariaHidden).toBe('true');
    expect(videoProps.paused).toBe(false);
    expect(videoProps.wakeLock).toBe('screen+video');
    expect(videoProps.wakeRequests).toBeGreaterThanOrEqual(1);

    // Simulate OS dropping the screen wake lock -> verify automatic re-acquisition while visible.
    const beforeRelease = videoProps.wakeRequests;
    await page.evaluate(() => (window as unknown as { __releaseWakeSentinel: () => void }).__releaseWakeSentinel());
    await page.waitForFunction(
      (prev) => (window as unknown as Record<string, number>).__wakeRequests > prev && document.documentElement.dataset.tvWakeLock === 'screen+video',
      beforeRelease,
      { timeout: 10_000 }
    );

    // Preview mode must NOT mount keep-awake video or hold wake locks inside staff preview iframes.
    await page.goto(`${baseURL}${screenUrl('/commander/displays/waitlist')}&preview=1`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    await page.waitForTimeout(400);
    await expect(page.locator('video[data-tv-keep-awake-video="1"]')).toHaveCount(0);
    expect(errors, 'zero page errors during keep-awake lifecycle').toEqual([]);
  } finally {
    await context.close();
  }
});

test('Silk visual viewport changes and every burn-in extreme keep all four board edges visible', async ({page,context,baseURL}) => {
  await installTournamentClockRoom(context,baseURL);
  await page.setViewportSize({width:960,height:540});
  await page.addInitScript(() => {
    const viewport=Object.assign(new EventTarget(),{width:960,height:484,offsetLeft:0,offsetTop:0,scale:1});
    Object.defineProperty(window,'visualViewport',{configurable:true,value:viewport});
  });
  await page.goto('/commander/displays/waitlist?venue_id='+TV_VENUE_ID);
  await expect(page.getByRole('heading',{name:'Waiting List',exact:true})).toBeVisible();
  for(const [height,offsetTop] of [[540,0],[484,0],[484,56],[484,0],[540,0]]) {
    await page.evaluate(({height,offsetTop})=>{
      Object.assign(window.visualViewport!,{height,offsetTop});
      window.visualViewport!.dispatchEvent(new Event('resize'));
    },{height,offsetTop});
    await expect.poll(()=>page.evaluate(()=>(window as unknown as {__commanderTvTelemetry?:Record<string,unknown>}).__commanderTvTelemetry?.viewport_h)).toBe(height);
    // Freeze each real CSS keyframe at its extreme; fresh-load screenshots miss the drift.
    for(const milliseconds of [0,180000,266400,360000,446400,540000,626400,676800]) {
      const box=await page.evaluate((milliseconds)=>{
        for(const animation of document.getAnimations()) {
          if((animation as CSSAnimation).animationName==='cmd-tv-burnin-orbit') {
            animation.pause();animation.currentTime=milliseconds;
          }
        }
        const rect=document.querySelector('[data-tv-stage-canvas] > [data-tv-orientation]')!.getBoundingClientRect();
        return {left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom};
      },milliseconds);
      expect(box.left).toBeGreaterThanOrEqual(-.1);
      expect(box.top).toBeGreaterThanOrEqual(offsetTop-.1);
      expect(box.right).toBeLessThanOrEqual(960.1);
      expect(box.bottom).toBeLessThanOrEqual(height+offsetTop+.1);
    }
  }
});

test('Lobby and Cashier Customer TV stage routes keep #__next > * visible with non-zero bounding height', async ({ page, context, baseURL }) => {
  await installTournamentClockRoom(context, baseURL);
  await page.setViewportSize({ width: 1280, height: 720 });

  for (const route of [
    `/commander/lobby?venue_id=${TV_VENUE_ID}`,
    `/commander/displays/cashier-customer?venue_id=${TV_VENUE_ID}`,
  ]) {
    await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const rootChild = page.locator('#__next > *').first();
    await expect(rootChild, `${route}: #__next > * must be visible`).toBeVisible({ timeout: 30_000 });
    const box = await rootChild.boundingBox();
    expect(box, `${route}: #__next > * must have a bounding box`).not.toBeNull();
    expect(box!.height, `${route}: #__next > * height must be > 0`).toBeGreaterThan(0);
    await expect(page.locator('.commander-public-screen--tv-stage')).toHaveCount(1);
  }
});

test('clock leader conveyor keeps moving while focused and through live polls', async ({ page, context, baseURL }) => {
  await installTournamentClockRoom(context, baseURL);
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto(`/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`);
  const viewport = page.getByLabel('Chip Leader List', { exact:true });
  await expect(viewport).toBeVisible();
  await viewport.focus();
  const positions = await viewport.evaluate(async (el) => {
    const track = el.firstElementChild as HTMLElement;
    const start = track.getBoundingClientRect().left;
    await new Promise(resolve => setTimeout(resolve, 1200));
    return { start, end: track.getBoundingClientRect().left };
  });
  expect(positions.start - positions.end).toBeGreaterThan(10);
});

test('clock conveyors retain motion across polls and fill short leader lists by default', async ({ page, context, baseURL }) => {
  const payload = await installTournamentClockRoom(context, baseURL, { payouts:12, leaders:1, defaultTheme:true });
  // Raw percentages put $200 in every slot. The cashier has rounded the ladder.
  Object.assign(payload.stats, { payouts: Array.from({length:12}, (_, i) => ({
    position:i + 1, amount:i === 0 ? 255 : 195,
  })) });
  await page.setViewportSize({ width:960, height:540 });
  await page.goto(`/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`);
  const leaders = page.getByLabel('Chip Leader List', { exact:true });
  const payouts = page.getByLabel('Payout List', { exact:true });
  await expect(leaders).toHaveAttribute('data-scrolling','true');
  await expect(payouts).toHaveAttribute('data-scrolling','true');
  await expect(payouts).toContainText('$255');
  await expect(payouts).toContainText('$195');
  // The scrolling attribute precedes compositor activation. Compare established
  // timelines across the poll, rather than a pending animation's null start.
  for (const viewport of [leaders, payouts]) {
    await expect.poll(() => viewport.evaluate(el => {
      const animation = el.firstElementChild!.getAnimations()[0];
      return !!animation && !animation.pending && animation.startTime !== null;
    })).toBe(true);
  }
  // Both tracks must move repeatedly BETWEEN changes of the big digits.
  // Sample real composited transforms, independent of the animation metadata.
  const samples = await page.evaluate(async () => {
    const timer = document.querySelector('[aria-label="Tournament Countdown"]')!;
    const x = document.querySelector('[aria-label="Chip Leader List"]')!.firstElementChild!;
    const y = document.querySelector('[aria-label="Payout List"]')!.firstElementChild!;
    const moved = new Map<string, Set<number>[]>();
    const start = performance.now();
    do {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const key = timer.textContent!;
      if (!moved.has(key)) moved.set(key, [new Set(), new Set()]);
      const [xs, ys] = moved.get(key)!;
      xs.add(new DOMMatrix(getComputedStyle(x).transform).m41);
      ys.add(new DOMMatrix(getComputedStyle(y).transform).m42);
    } while (performance.now() - start < 2400);
    return Array.from(moved.values(), ([xs,ys]) => Math.min(xs.size,ys.size));
  });
  expect(samples.length).toBeGreaterThan(1);
  expect(Math.max(...samples)).toBeGreaterThan(5);
  const initialAnimation = await leaders.evaluateHandle(el => el.firstElementChild!.getAnimations()[0]);
  const initial = await leaders.evaluate(el => {
    const track = el.firstElementChild as HTMLElement;
    return { start:track.getAnimations()[0].startTime, width:track.firstElementChild!.getBoundingClientRect().width, visible:el.getBoundingClientRect().width };
  });
  expect(initial.width).toBeGreaterThanOrEqual(initial.visible - 1);
  const seam = await leaders.evaluate(el => {
    const track = el.firstElementChild as HTMLElement;
    const groups = Array.from(track.children) as HTMLElement[];
    const end = new DOMMatrix(((track.getAnimations()[0].effect as KeyframeEffect).getKeyframes().at(-1) as Keyframe).transform as string);
    return { first:groups[0].textContent, second:groups[1].textContent,
      distance:Math.abs(end.m41), length:parseFloat(getComputedStyle(groups[0]).width) };
  });
  expect(seam.first).toBe(seam.second);
  expect(seam.distance).toBeCloseTo(seam.length, 1);
  const payoutAnimation = await payouts.evaluateHandle(el => el.firstElementChild!.getAnimations()[0]);
  payload.stats.player_stacks[0].chips = 44000;
  await page.waitForResponse(response => response.url().includes(`/tournaments/${TOURNAMENT_ID}/floor-view`));
  await expect(leaders.locator('[aria-hidden]').first()).toBeAttached();
  await expect(leaders).toContainText('44,000');
  expect(await leaders.evaluate((el, animation) => el.firstElementChild!.getAnimations()[0] === animation, initialAnimation)).toBe(true);
  expect(await leaders.evaluate(el => el.firstElementChild!.getAnimations()[0].startTime)).toBe(initial.start);
  expect(await payouts.evaluate((el, animation) => el.firstElementChild!.getAnimations()[0] === animation, payoutAnimation)).toBe(true);
  await payouts.focus();
  const loop = await payouts.evaluate(el => {
    const track = el.firstElementChild!;
    const rows = track.firstElementChild!.firstElementChild!;
    const animation = track.getAnimations()[0];
    animation.pause();
    const duration = Number(animation.effect!.getTiming().duration);
    const viewport = el.getBoundingClientRect();
    const positionAt = (time: number) => {
      animation.currentTime = time;
      const first = rows.firstElementChild!.getBoundingClientRect();
      const last = rows.lastElementChild!.getBoundingClientRect();
      return { first: first.top, lastTop: last.top, lastBottom: last.bottom };
    };
    return {
      copies: track.children.length, viewportTop: viewport.top, viewportBottom: viewport.bottom,
      start: positionAt(0), middle: positionAt(duration / 2), end: positionAt(duration - 1500),
      later: positionAt(duration - 500), restart: positionAt(duration),
      secondTop: track.children[1].getBoundingClientRect().top,
      sameRows: track.children[0].textContent === track.children[1].textContent,
    };
  });
  expect(loop.copies).toBe(2);
  expect(loop.sameRows).toBe(true);
  expect(Math.abs(loop.start.first - loop.viewportTop)).toBeLessThan(1);
  expect(loop.middle.first).toBeLessThan(loop.start.first);
  expect(loop.end.first).toBeLessThan(loop.middle.first);
  expect(loop.later.first).toBeLessThan(loop.end.first);
  expect(Math.abs(loop.middle.first - (loop.start.first - (loop.secondTop - loop.viewportTop) / 2))).toBeLessThan(1);
  expect(loop.restart).toEqual(loop.start);
  const geometry = await payouts.evaluate(el => ({ client:el.clientWidth, scroll:el.scrollWidth, hidden:getComputedStyle(el).overflow }));
  expect(geometry.hidden).toBe('hidden');
  expect(geometry.scroll).toBe(geometry.client);
});

test('clock empty lists remain readable and reduced motion exposes one static accessible copy', async ({ page, context, baseURL }) => {
  await installTournamentClockRoom(context, baseURL, { payouts:0, leaders:0, defaultTheme:true });
  await page.emulateMedia({ reducedMotion:'reduce' });
  await page.goto(`/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`);
  await expect(page.getByText('Awaiting Chip Counts',{exact:true}).first()).toBeVisible();
  for(const label of ['Chip Leader List','Payout List']) {
    const viewport=page.getByLabel(label,{exact:true});
    await expect(viewport).toHaveAttribute('data-scrolling','false');
    expect(await viewport.evaluate(el=>el.getAnimations({subtree:true}).length)).toBe(0);
  }
});

test('clock populated reduced-motion and manual payout inspection do not run hidden duplicate animations', async ({ page, context, baseURL }) => {
  await installTournamentClockRoom(context, baseURL, { payouts:12, leaders:2, defaultTheme:true });
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(`/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`);
  const payouts=page.getByLabel('Payout List',{exact:true});
  const leaders=page.getByLabel('Chip Leader List',{exact:true});
  for(const viewport of [payouts,leaders]) {
    await expect(viewport).toHaveAttribute('data-scrolling','false');
    expect(await viewport.evaluate(el=>el.getAnimations({subtree:true}).length)).toBe(0);
  }
  await page.emulateMedia({reducedMotion:'no-preference'});
  await expect(payouts).toHaveAttribute('data-scrolling','true');
  await expect(leaders).toHaveAttribute('data-scrolling','true');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('commander-tv-remote-nav',{detail:{direction:'next'}})));
  await expect(payouts).toHaveAttribute('data-manual','1');
  await expect(payouts).toHaveAttribute('data-scrolling','false');
  expect(await payouts.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('commander-tv-remote-nav',{detail:{direction:'prev'}})));
  await expect(payouts).toHaveAttribute('data-scrolling','true');
});

test('clock always places the official venue logo before its name and uses only room branding as fallback', async ({ page, context, baseURL }) => {
  const payload=await installTournamentClockRoom(context,baseURL,{defaultTheme:true});
  const origin=new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const official=`${origin}/test-official-logo.svg`, roomLogo=`${origin}/test-room-logo.svg`, eventArt=`${origin}/test-event-art.svg`;
  Object.assign(payload.tournament,{venue_name:'Charity Room',venue_logo_url:official});
  Object.assign(payload,{preset:{id:'saved',display_options:{logo_url:eventArt}}});
  for(const path of [official,roomLogo,eventArt])await context.route(path,route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#1054AE"/></svg>'}));
  await context.route(`${origin}/missing-logo.svg`,route=>route.fulfill({status:404,body:'missing'}));
  await context.route(`${origin}/api/commander/displays/live-clock?**`,route=>route.fulfill({json:{success:true,data:{venue_id:TV_VENUE_ID,venue_name:'Charity Room',venue_logo_url:official,venue_custom_logo_url:roomLogo}}}));
  await page.goto(`/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`);
  const image=page.getByRole('img',{name:'Charity Room Logo',exact:true});
  await expect(image).toHaveAttribute('src',official);
  expect(await image.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  expect(await image.evaluate(el=>el.nextElementSibling?.textContent)).toBe('Charity Room');
  Object.assign(payload.tournament,{venue_logo_url:`${origin}/missing-logo.svg`});
  await page.waitForResponse(response=>response.url().includes(`/tournaments/${TOURNAMENT_ID}/floor-view`));
  // A stale tournament image must not displace the room feed. If the
  // authoritative asset fails, only the room's own fallback is valid.
  await expect(image).toHaveAttribute('src',official);
  await image.dispatchEvent('error');
  await expect(image).toHaveAttribute('src',roomLogo);
  await expect(image).not.toHaveAttribute('src',eventArt);
});

test('cash Waiting List excludes tournament columns and names while keeping the venue logo first', async ({ page, context, baseURL }) => {
  await installTvRoom(context,baseURL);
  const origin=new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const official=`${origin}/test-cash-room-logo.svg`;
  await context.route(official,route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#1054AE"/></svg>'}));
  const tables=[{id:'cash-1',table_number:1,mode:'cash',status:'in_use',game_type:'NLH',stakes:'1/2',current_game_id:'cash-game',commander_games:[{id:'cash-game',table_id:'cash-1',game_type:'NLH',stakes:'1/2',status:'running'}]},
    {id:'tour-4',table_number:4,mode:'tournament',tournament_id:'tour-1',status:'in_use',game_type:'NLH',stakes:'5000/10000(10000a)',current_game_id:'tour-game',commander_games:[{id:'tour-game',table_id:'tour-4',game_type:'NLH',stakes:'5000/10000(10000a)',status:'running'}]}];
  const waitlist=[{id:'cash-row',player_name:'Cash Player',game_id:'cash-game',game_type:'NLH',stakes:'1/2',position:1,status:'waiting',created_at:new Date().toISOString()},
    {id:'tour-row',player_name:'Tournament Only',game_id:'tour-game',game_type:'NLH',stakes:'5000/10000(10000a)',position:1,status:'waiting',created_at:new Date().toISOString()}];
  await context.route(`${origin}/api/commander/tables?**`,route=>route.fulfill({json:{success:true,data:{tables}}}));
  await context.route(`${origin}/api/commander/waitlist?**`,route=>route.fulfill({json:{success:true,data:{waitlist}}}));
  await context.route(`${origin}/api/commander/settings`,route=>route.fulfill({json:{success:true,data:{venue_profile:{id:TV_VENUE_ID,name:'Cash Room',logo_url:official},show_player_names_on_display:true,desk_customization:{gameTypes:['NLH 1/2','NLH 5000/10000(10000a)']}}}}));
  await page.setViewportSize({width:960,height:540});
  await page.goto(`/commander/displays/waitlist?venue_id=${TV_VENUE_ID}`);
  await expect(page.getByText('Cash Player',{exact:true})).toBeVisible();
  await expect(page.getByText(/Tournament Only|5000\/10000/)).toHaveCount(0);
  const logo=page.getByRole('img',{name:'Cash Room Logo',exact:true});
  await expect(logo).toHaveAttribute('src',official);
  expect(await logo.evaluate(el=>el.nextElementSibling?.textContent)).toBe('Cash Room');
});

for (const dpr of [1, 2]) {
  test(`clock public QR decodes at physical module boundaries across fit changes DPR ${dpr}`, async ({ browser, baseURL }) => {
    const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
    const id = 'a0000000-0000-4000-8000-000000000001';
    const context = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: dpr, serviceWorkers: 'block' });
    await installTournamentClockRoom(context, origin, { tournamentId: id, remainingSeconds: 386, defaultTheme: true });
    const page = await context.newPage();
    await page.goto(`${origin}/commander/tournaments/${id}/clock-display?venue_id=${TV_VENUE_ID}`);
    const qr = page.getByRole('img', { name: 'Live Tournament Phone View QR Code', exact: true });
    await expect(qr).toBeVisible();
    await expect.poll(() => qr.evaluate(el => el instanceof HTMLImageElement ? el.complete && el.naturalWidth > 0 : el.getAttribute('data-qr-grid-ready') === 'true')).toBe(true);
    // Phase 5 (2026-12-13): the clock QR opens the phone view.
    const target = `${origin}/commander/tournaments/${id}/phone`;
    const svgGrid = page.locator('svg[aria-label="Live Tournament Phone View QR Code"]');
    await page.evaluate(async () => { await document.fonts.ready; window.dispatchEvent(new Event('resize')); });
    await expect.poll(() => svgGrid.evaluate(el => {
      const r=el.getBoundingClientRect();
      return Math.abs(r.left*devicePixelRatio-Math.round(r.left*devicePixelRatio))<.02 && Math.abs(r.top*devicePixelRatio-Math.round(r.top*devicePixelRatio))<.02;
    })).toBe(true);
    const priorSize = await svgGrid.evaluate(el => ({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}));
    await svgGrid.evaluate(el => { const parent=el.parentElement!; parent.style.minHeight=`${parent.offsetHeight+7.25}px`; });
    await expect.poll(() => svgGrid.evaluate(el => {
      const r=el.getBoundingClientRect();
      return Math.abs(r.left*devicePixelRatio-Math.round(r.left*devicePixelRatio))<.02 && Math.abs(r.top*devicePixelRatio-Math.round(r.top*devicePixelRatio))<.02;
    }), {message:'A position-affecting parent layout transition snaps the unchanged SVG grid again'}).toBe(true);
    const shiftedSize=await svgGrid.evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}));
    expect(Math.abs(shiftedSize.width-priorSize.width)).toBeLessThan(.1);
    expect(Math.abs(shiftedSize.height-priorSize.height)).toBeLessThan(.1);
    for (const viewport of [{ width: 960, height: 540 }, { width: 959, height: 539 }, { width: 960, height: 484 }, { width: 1280, height: 720 }]) {
      await page.setViewportSize(viewport);
      const svg = page.locator('svg[aria-label="Live Tournament Phone View QR Code"]');
      await expect.poll(() => svg.evaluate(el => {
        const r = el.getBoundingClientRect(), modules = (el as SVGSVGElement).viewBox.baseVal.width;
        const canvas = document.querySelector('[data-tv-stage-canvas]')!.getBoundingClientRect();
        const fitReady = canvas.height >= innerHeight - 8.1 && canvas.bottom <= innerHeight + .1 && canvas.width >= innerWidth - 8.1;
        const originReady = Math.abs(r.left * devicePixelRatio - Math.round(r.left * devicePixelRatio)) < .02 && Math.abs(r.top * devicePixelRatio - Math.round(r.top * devicePixelRatio)) < .02;
        const physicalModule = r.width * devicePixelRatio / modules;
        return fitReady && originReady && physicalModule >= 2.99 && Math.abs(physicalModule - Math.round(physicalModule)) < .02 && Math.abs(r.width - r.height) < .1;
      })).toBe(true);
      await expect(svg.locator('rect')).toHaveAttribute('x', '-4');
      await expect(svg.locator('rect')).toHaveAttribute('y', '-4');
      const grid = await svg.evaluate(el => { const r=el.getBoundingClientRect();return { x:r.x,y:r.y,w:r.width,h:r.height,dpr:devicePixelRatio,viewBox:(el as SVGSVGElement).viewBox.baseVal.width }; });
      // A repeated identical fit must retain the same physical origin.
      const sameFitDrift = await svg.evaluate(async el => {
        const stage=document.querySelector('[data-tv-stage-canvas]')!;
        const sameFit=stage.getAttribute('style') || '', before=el.getBoundingClientRect();
        const drift=[];
        for(let i=0;i<3;i++) {
          stage.setAttribute('style', sameFit);
          await Promise.resolve();
          const after=el.getBoundingClientRect();
          drift.push(Math.max(Math.abs(after.x-before.x),Math.abs(after.y-before.y)));
        }
        return Math.max(...drift);
      });
      expect(sameFitDrift, 'Identical affine fit callbacks never accumulate or toggle translation').toBeLessThan(.02);
      await expect.poll(() => svg.evaluate(el => { const r=el.getBoundingClientRect(); return Math.abs(r.left*devicePixelRatio-Math.round(r.left*devicePixelRatio)) < .02 && Math.abs(r.top*devicePixelRatio-Math.round(r.top*devicePixelRatio)) < .02; })).toBe(true);
      if (process.env.FIRETV_SHOTS) mkdirSync(process.env.FIRETV_SHOTS, { recursive: true });
      const wholePng = await page.screenshot(process.env.FIRETV_SHOTS ? { path: join(process.env.FIRETV_SHOTS, `clock-qr-${test.info().project.name}-dpr${dpr}-${viewport.width}x${viewport.height}.png`) } : {});
      const codes = await readBarcodes(wholePng, { formats: ['QRCode'] });
      expect(codes.map(code => code.text), `Unmodified whole PNG ${JSON.stringify({ viewport, grid })}`).toContain(target);
      expect((await readBarcodes(await svg.screenshot(), { formats: ['QRCode'] })).map(code => code.text)).toContain(target);
      const bounds = await svg.evaluate(el => {
        const r = el.getBoundingClientRect(), box = el.parentElement!.getBoundingClientRect();
        const frame = document.querySelector('[data-clock-section="timer"]')!;
        const f = frame.getBoundingClientRect();
        return { timerBox: { top:f.top,bottom:f.bottom }, timerChildren: Array.from(frame.children).map(child => {const b=child.getBoundingClientRect();return {text:child.textContent?.slice(0,30),top:b.top,bottom:b.bottom};}), qr: { x: r.x, y: r.y, right: r.right, bottom: r.bottom }, box: { x: box.x, y: box.y, right: box.right, bottom: box.bottom }, childrenInsideTimer: [...Array.from(frame.children), frame.querySelector('[role="timer"]')!].every(child => { const c = child.getBoundingClientRect(); return c.top >= f.top - .5 && c.bottom <= f.bottom + .5; }) };
      });
      expect(bounds.qr.x).toBeGreaterThanOrEqual(bounds.box.x - .5);
      expect(bounds.qr.y).toBeGreaterThanOrEqual(bounds.box.y - .5);
      expect(bounds.qr.right).toBeLessThanOrEqual(bounds.box.right + .5);
      expect(bounds.qr.bottom).toBeLessThanOrEqual(bounds.box.bottom + .5);
      expect(bounds.qr.right).toBeLessThanOrEqual(viewport.width);
      expect(bounds.qr.bottom).toBeLessThanOrEqual(viewport.height);
      await expect.poll(() => svg.evaluate(el => {
        const panel = el.parentElement!.getBoundingClientRect();
        const attribution = document.createRange();
        attribution.selectNodeContents(document.querySelector('[data-tv-powered-by="1"]')!);
        const text = attribution.getBoundingClientRect();
        return Math.abs((panel.left + panel.right - text.left - text.right) / 2);
      }), {message:'Attribution remains centered when the physical QR changes the panel width'}).toBeLessThan(2);
      const clippedStats = await page.getByRole('complementary', { name: 'Tournament Statistics' }).evaluate(aside => Array.from(aside.children).flatMap(frame => {
        const f=frame.getBoundingClientRect();
        return Array.from(frame.children).filter(el=>{const r=el.getBoundingClientRect(); return r.top<f.top-.5||r.bottom>f.bottom+.5||r.left<f.left-.5||r.right>f.right+.5;}).map(el=>el.textContent);
      }));
      expect(clippedStats, 'Statistic labels and values fit after the physical QR footer reserves its height').toEqual([]);
      const blindContents = await page.locator('[data-clock-section="blinds"]').evaluate(frame => { const f=frame.getBoundingClientRect(); return Array.from(frame.children).map(el=>{const r=el.getBoundingClientRect();return {text:el.textContent, inside:r.top>=f.top-.5&&r.bottom<=f.bottom+.5};}); });
      expect(blindContents.filter(child=>!child.inside), 'All current/next blinds text remains inside its34%frame').toEqual([]);
      expect(bounds.childrenInsideTimer, 'Larger physical QR must not clip timer contents: '+JSON.stringify({frame:bounds.timerBox,children:bounds.timerChildren})).toBe(true);
      await assertZeroDocumentScroll(page, `clock QR ${viewport.width}x${viewport.height} DPR${dpr}`);
    }
    for (const rotation of [90, 270]) {
      await page.goto(`${origin}/commander/tournaments/${id}/clock-display?venue_id=${TV_VENUE_ID}&rotation=${rotation}&orientation=portrait`);
      const svg = page.locator('svg[aria-label="Live Tournament Phone View QR Code"]');
      await expect.poll(() => svg.evaluate((el, expectedRotation) => {
        const r=el.getBoundingClientRect(), modules=(el as SVGSVGElement).viewBox.baseVal.width;
        return document.querySelector('[data-tv-stage-canvas]')?.getAttribute('data-tv-stage-rotation') === String(expectedRotation) && r.width*devicePixelRatio/modules >= 2.99 && Math.abs(r.left*devicePixelRatio-Math.round(r.left*devicePixelRatio)) < .02 && Math.abs(r.top*devicePixelRatio-Math.round(r.top*devicePixelRatio)) < .02;
      }, rotation)).toBe(true);
      expect((await readBarcodes(await page.screenshot(), {formats:['QRCode']})).map(code=>code.text)).toContain(target);
      expect((await readBarcodes(await svg.screenshot(), {formats:['QRCode']})).map(code=>code.text)).toContain(target);
    }
    await context.close();
  });
}

test('final table keeps short payouts and leader tracks moving across a countdown rollover', async ({ page, context, baseURL }, info) => {
  const payload = await installTournamentClockRoom(context, baseURL, { payouts: 3, leaders: 3, remainingSeconds: 61, defaultTheme: true });
  payload.stats.players_remaining = 3;
  await page.goto(`/commander/tournaments/${TOURNAMENT_ID}/clock-display?venue_id=${TV_VENUE_ID}`);
  const timer = page.getByRole('timer', { name: 'Tournament Countdown' });
  for (const label of ['Payout List', 'Chip Leader List']) {
    await expect(page.getByLabel(label, { exact: true })).toHaveAttribute('data-scrolling', 'true');
  }
  await expect.poll(() => timer.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(2);
  const sample = await timer.evaluate(async el => {
    const tracks = [...document.querySelectorAll('[data-clock-ticker]')].map(v => v.firstElementChild!.getAnimations()[0]);
    const start = performance.now();
    const times = new Set<string>();
    let stalled = false;
    do {
      const before = tracks.map(a => a.currentTime);
      await new Promise(resolve => requestAnimationFrame(resolve));
      times.add(el.textContent!);
      if (tracks.some((a, i) => a.playState !== 'running' || Number(a.currentTime) < Number(before[i]))) stalled = true;
    } while (performance.now() - start < 2300);
    return { stalled, ticks: times.size };
  });
  expect(sample.stalled).toBe(false);
  expect(sample.ticks).toBeGreaterThan(1);
  // Check pixels selected by the two strips against the accessible clock,
  // away from the instant that the media and JS clocks cross a second.
  await expect.poll(() => timer.evaluate(el => {
    const shown = Array.from(el.querySelectorAll('[aria-hidden] > span > span')).map((digit, i) => {
      const style = getComputedStyle(digit);
      const offset = Math.round(-new DOMMatrix(style.transform).m42 / parseFloat(style.lineHeight));
      const count = i ? 10 : 6;
      return (count - offset) % count;
    }).join('');
    return shown.length === 2 && el.textContent!.endsWith(shown);
  })).toBe(true);
  await page.screenshot({ path: info.outputPath('final-table-motion.png') });
});
