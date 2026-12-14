/**
 * Tournament Clock Builder Phase 5 (2026-12-13): the phone view behind the
 * clock QR (390 x 844, live updates, no sign-in) and the clock tiles stream
 * overlay (1920 x 1080, transparent, title-safe placements). Every /api request
 * is answered here; nothing leaves the browser.
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120_000 });

const T = 'c1a0b000-0000-4000-8000-000000000001';
const PRESET = 'a0000000-0000-4000-8000-0000000000a1';

function clockPayload(state: { players: number; remaining: number }) {
  const places = Array.from({ length: 12 }, (_, i) => ({ position: i + 1, amount: Math.round(6000 / (i + 1.5)) }));
  return {
    server_now_ms: Date.now(), is_bba: true,
    tournament: { id: T, venue_id: 990001, name: 'Friday Night Deepstack Championship', status: 'running', current_level: 6, current_entries: 120,
      players_remaining: state.players, average_stack: 45000, total_chips_in_play: 1800000, venue_name: 'Riverside Card Room', venue_logo_url: null },
    clock: { isRunning: true, isPaused: false, handForHand: false, timeRemaining: state.remaining, onBreak: false },
    currentBlind: { level: 7, smallBlind: 4000, bigBlind: 8000, ante: 8000, duration: 20, isBreak: false },
    nextBlind: { level: 8, smallBlind: 5000, bigBlind: 10000, ante: 10000, duration: 20, isBreak: false },
    blindStructure: [{ level: 7, smallBlind: 4000, bigBlind: 8000, ante: 8000, duration: 20 }, { level: 8, smallBlind: 5000, bigBlind: 10000, ante: 10000, duration: 20 }],
    payouts: { prize_pool: 24000, places, players_eliminated: 120 - state.players, total_rebuys: 0, tables_active: 5 },
    preset: { id: PRESET, theme: { accent: '#1054AE' }, display_options: { layout: { version: 1,
      zones: { left: ['players_remaining', 'players_eliminated', 'last_eliminated'], center: [], right: ['payouts', 'first_place', 'sponsor_logos'], bottom: ['chip_leaders'] } } } },
    extras: { last_eliminated: { name: 'Jordan P.', place: state.players + 1 } },
    chips: { players: [{ player_name: 'Alex R.', chips: 120000 }, { player_name: 'Sam T.', chips: 90000 }, { player_name: 'Riley N.', chips: 80000 }] },
    meta: { game_variant: 'nlh' },
  };
}

async function installFeeds(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic fixtures require a local server.');
  const state = { players: 40, remaining: 754 };
  const seen: Array<{ path: string; headers: Record<string, string> }> = [];
  await context.routeWebSocket(url => !url.pathname.startsWith('/_next/'), s => s.close());
  // A signed-in staff session on the same browser must never reach the public feeds from these pages.
  await context.addInitScript(() => {
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'p5-staff', role: 'owner', venue_id: 990001, auth_type: 'pin', pin_verified: true,
      sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
  });
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    seen.push({ path: path + url.search, headers: req.headers() });
    if (path === `/tournaments/${T}/clock`) return route.fulfill({ status: 200, json: { success: true, data: clockPayload(state) } });
    if (path === `/tournaments/${T}`) return route.fulfill({ status: 200, json: { success: true, data: { tournament: { id: T, buyin_amount: 200, guaranteed_pool: 20000 } } } });
    if (path === '/tournaments') return route.fulfill({ status: 200, json: { success: true, data: { tournaments: [{ id: T, name: 'Friday Night Deepstack Championship', status: 'running' }] } } });
    if (path === '/clock-presets') return route.fulfill({ status: 200, json: { success: true, data: [{ id: PRESET, name: 'Friday Stream' }] } });
    return route.fulfill({ status: 200, json: { success: true, data: {} } });
  });
  return { state, seen };
}

async function noOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

test('phone view at 390 x 844: readable, single column, no overflow, live updates, no sign-in and aliases only', async ({ page, context, baseURL }) => {
  const feeds = await installFeeds(context, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/commander/tournaments/${T}/phone`);
  const timer = page.locator('[data-phone-timer]');
  await expect(timer).toBeVisible({ timeout: 60000 });
  await expect(page.getByRole('heading', { name: 'Friday Night Deepstack Championship' })).toBeVisible();
  await expect(page.locator('[data-phone-blinds]')).toHaveText('4,000 / 8,000');
  await expect(page.locator('[data-phone-next]')).toContainText('5,000 / 10,000');
  await expect(page.locator('[data-phone-stat="players_remaining"] strong')).toHaveText('40');
  await expect(page.locator('[data-phone-stat="average_stack"]')).toContainText('45,000');
  await expect(page.locator('[data-phone-payouts] li')).toHaveCount(9);
  await page.getByRole('button', { name: 'Show All Payouts (12)' }).click();
  await expect(page.locator('[data-phone-payouts] li')).toHaveCount(12);
  await expect(page.locator('[data-phone-tile="last_eliminated"]')).toContainText('Jordan P.');
  await expect(page.locator('[data-phone-tile="chip_leaders"]')).toContainText('1. Alex R.');
  await expect(page.locator('[data-phone-tile="sponsor_logos"]')).toHaveCount(0);

  expect(await noOverflow(page)).toBeLessThanOrEqual(0);
  const sizes = await page.evaluate(() => ({
    timer: parseFloat(getComputedStyle(document.querySelector('[data-phone-timer]')!).fontSize),
    blinds: parseFloat(getComputedStyle(document.querySelector('[data-phone-blinds]')!).fontSize),
    smallest: Math.min(...[...document.querySelectorAll('[data-clock-phone] h2, [data-clock-phone] li, [data-clock-phone] strong')]
      .map(el => parseFloat(getComputedStyle(el).fontSize))),
    columns: [...document.querySelectorAll('[data-clock-phone] > section')].every(el => Math.round(el.getBoundingClientRect().width) >= 340),
  }));
  expect(sizes.timer).toBeGreaterThanOrEqual(64);
  expect(sizes.blinds).toBeGreaterThanOrEqual(32);
  expect(sizes.smallest).toBeGreaterThanOrEqual(11);
  expect(sizes.columns).toBe(true);
  await page.screenshot({ path: test.info().outputPath('phone-390.png'), fullPage: true });

  // The countdown runs between reads, and the next read brings the room's change.
  const before = await timer.textContent();
  await page.waitForTimeout(2200);
  expect(await timer.textContent()).not.toBe(before);
  feeds.state.players = 39;
  feeds.state.remaining = 600;
  await expect(page.locator('[data-phone-stat="players_remaining"] strong')).toHaveText('39', { timeout: 20000 });
  await expect(timer).toHaveText(/^(10:00|09:5\d)$/);

  // The app shell may still talk to its own routes; the public feeds this page reads carry no credential.
  const feedCalls = feeds.seen.filter(c => c.path.startsWith(`/tournaments/${T}`));
  expect(feedCalls.length).toBeGreaterThan(2);
  for (const call of feedCalls) {
    expect(call.headers['x-staff-session'], call.path).toBeUndefined();
    expect(call.headers['x-device-credential'], call.path).toBeUndefined();
  }
  expect(feeds.seen.some(c => c.path.includes('include=payouts,preset,chips,extras&tiles=last_eliminated'))).toBe(true);
  expect(await page.content()).not.toMatch(/Rivera|Taylor|Patel/);
});

test('phone view follows a Spanish phone', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ locale: 'es-MX', viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await installFeeds(context, baseURL);
  const page = await context.newPage();
  await page.goto(`${baseURL}/commander/tournaments/${T}/phone`);
  await expect(page.locator('[data-phone-stat="players_remaining"] h2')).toHaveText(/Jugadores Restantes/i, { timeout: 60000 });
  await expect(page.locator('[data-clock-phone]')).toContainText('Nivel 7');
  await context.close();
});

for (const position of ['lower_third', 'top_bar', 'corner'] as const) {
  test(`clock overlay ${position} at 1920 x 1080: transparent, inside the title-safe area, clock frames`, async ({ page, context, baseURL }) => {
    const feeds = await installFeeds(context, baseURL);
    await page.setViewportSize({ width: 1920, height: 1080 });
    const tiles = position === 'corner' ? '' : '&tiles=players_remaining,average_stack,prize_pool,next_blinds,chip_leaders';
    await page.goto(`/commander/displays/stream-overlay?mode=clock&tournamentId=${T}&position=${position}${position === 'corner' ? `&corner=bottom_right&preset=${PRESET}` : ''}${tiles}`);
    const stage = page.locator('[data-clock-overlay]');
    await expect(stage.locator('[data-overlay-card="clock"]')).toBeVisible({ timeout: 60000 });
    await expect(stage).toHaveAttribute('data-overlay-position', position);
    await expect(stage.locator('[data-overlay-card="blinds"]')).toContainText('4,000 / 8,000');
    const cards = await stage.locator('[data-overlay-card]').evaluateAll(els => els.map(el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      // Nothing clipped or cut short: the card, and every line of text in it, fits its box.
      const clipped = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
        || [...el.querySelectorAll('span, strong, b')].some(t => t.scrollWidth > t.clientWidth + 1 || t.getBoundingClientRect().right > r.right + 1 || t.getBoundingClientRect().left < r.left - 1);
      return { id: el.getAttribute('data-overlay-card'), x: r.left, y: r.top, r: r.right, b: r.bottom, shadow: cs.boxShadow, border: cs.borderTopWidth, overflow: clipped };
    }));
    expect(cards.length).toBeGreaterThanOrEqual(position === 'corner' ? 4 : 6);
    for (const c of cards) {
      expect(c.x, c.id!).toBeGreaterThanOrEqual(96 - 1);
      expect(c.r, c.id!).toBeLessThanOrEqual(1920 - 96 + 1);
      expect(c.y, c.id!).toBeGreaterThanOrEqual(54 - 1);
      expect(c.b, c.id!).toBeLessThanOrEqual(1080 - 54 + 1);
      expect(c.border, c.id!).toBe('3px');
      expect(c.shadow, c.id!).toMatch(/inset/);
      expect(c.overflow, c.id!).toBe(false);
    }
    if (position === 'lower_third') expect(Math.min(...cards.map(c => c.y))).toBeGreaterThan(700);
    if (position === 'top_bar') expect(Math.max(...cards.map(c => c.b))).toBeLessThan(380);
    if (position === 'corner') {
      expect(Math.min(...cards.map(c => c.x))).toBeGreaterThan(1100);
      expect(Math.min(...cards.map(c => c.y))).toBeGreaterThan(400);
      expect(feeds.seen.some(c => c.path.includes(`preset_id=${PRESET}`))).toBe(true);
    }
    const bg = await page.evaluate(() => [getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor]);
    expect(bg).toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
    // A transparent PNG: the frame corners stay fully see-through.
    const shot = await page.screenshot({ omitBackground: true, path: test.info().outputPath(`overlay-${position}.png`) });
    const alpha = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width; canvas.height = img.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return [ctx.getImageData(5, 5, 1, 1).data[3], ctx.getImageData(img.width - 5, 5, 1, 1).data[3], ctx.getImageData(960, 540, 1, 1).data[3]];
    }, shot.toString('base64'));
    expect(alpha).toEqual([0, 0, 0]);
    for (const call of feeds.seen.filter(c => c.path.startsWith(`/tournaments/${T}`))) {
      expect(call.headers['x-staff-session'], call.path).toBeUndefined();
      expect(call.headers['x-device-credential'], call.path).toBeUndefined();
    }
    expect(await page.content()).not.toMatch(/Rivera|Taylor|Patel/);
  });
}

test('clock overlay on chroma blue and in Spanish', async ({ page, context, baseURL }) => {
  await installFeeds(context, baseURL);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/commander/displays/stream-overlay?mode=clock&tournamentId=${T}&bg=chroma&lang=es`);
  await expect(page.locator('[data-overlay-card="clock"]')).toContainText('Nivel 7', { timeout: 60000 });
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(0, 0, 255)');
});

test('streaming page builds the clock overlay link', async ({ page, context, baseURL }) => {
  await installFeeds(context, baseURL);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/streaming');
  const panel = page.getByTestId('clock-overlay-link-panel');
  await expect(panel).toBeVisible({ timeout: 60000 });
  await panel.getByLabel('Clock Overlay Tournament').selectOption(T);
  await panel.getByRole('button', { name: 'Corner', exact: true }).click();
  await panel.getByRole('button', { name: 'Bottom Left', exact: true }).click();
  await panel.getByLabel('Clock Overlay Preset').selectOption(PRESET);
  await panel.getByRole('button', { name: 'Chroma Blue', exact: true }).click();
  await expect(panel.getByTestId('clock-overlay-url')).toHaveValue(new RegExp(`/commander/displays/stream-overlay\\?mode=clock&tournamentId=${T}&position=corner&corner=bottom_left&preset=${PRESET}&bg=chroma$`));
  await panel.getByRole('button', { name: 'Choose Tiles', exact: true }).click();
  await panel.getByRole('button', { name: 'Payouts', exact: true }).click();
  await expect(panel.getByTestId('clock-overlay-url')).toHaveValue(/tiles=next_blinds%2Cplayers_remaining%2Caverage_stack%2Cprize_pool%2Cpayouts&bg=chroma$/);
  await panel.screenshot({ path: test.info().outputPath('overlay-link-1440.png') });
});
