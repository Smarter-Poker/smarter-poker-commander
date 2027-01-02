import { test, expect, type BrowserContext, type Page } from '@playwright/test';
// Moment animations, per-TV layouts and portrait screens, live edits on open TVs and the blinds
// panel on a break (2026-12-14). Every feed is a local fixture; nothing reaches a real room.
import { normalizeClockDisplayOptions } from '../../src/lib/commander/clockLayout';
import { addClockScreen, applyClockScreenView, clockScreenList, clockScreenView, updateClockScreen } from '../../src/lib/commander/clockScreens';

test.use({ serviceWorkers: 'block', video: 'off' });
const eventId = 'c0000000-0000-4000-8000-000000000514';
const railPresetId = 'c0000000-0000-4000-8000-0000000005a1';
const structure = [
  { small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
  { is_break: true, duration: 15, label: 'Break' },
  { small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
  { small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
  { small_blind: 400, big_blind: 800, ante: 800, duration: 20 },
];

type Room = {
  level: number; players: number; eliminated: number; display: Record<string, any>; rail: Record<string, any>;
  tvView: Record<string, any> | null; orientation: string | null; feedHits: string[]; saved: any[];
};

async function room(context: BrowserContext, baseURL: string | undefined, display: Record<string, any> = {}) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic clock fixtures require a local server.');
  const state: Room = { level: 0, players: 40, eliminated: 24, display, rail: {}, tvView: null, orientation: null, feedHits: [], saved: [] };
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ origin }) => {
    if (location.origin !== origin) return;
    const venue = { id: 990514, name: 'Moments Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'moments-fixture', role: 'owner', venue_id: venue.id, venue_name: venue.name, auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, { origin });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PATCH,POST,PUT,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (!url.pathname.startsWith('/api/')) return url.origin === origin ? route.continue() : route.fulfill({ headers, json: [] });
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const main = { id: 'p-main', name: 'Main Wall', is_default: true, theme: {}, display_options: state.display };
    const rail = { id: railPresetId, name: 'Rail Timer', is_default: false, theme: {}, display_options: state.rail };
    let data: unknown = {};
    if (path === '/clock-presets') {
      if (req.method() === 'PUT' || req.method() === 'POST') {
        const body = req.postDataJSON();
        state.saved.push(body);
        if (body.display_options) state.display = normalizeClockDisplayOptions(body.display_options);
        data = { ...main, display_options: state.display };
      } else data = [main, rail];
    }
    const onBreak = structure[state.level]?.is_break === true;
    const tournament = { id: eventId, venue_id: 990514, name: 'Moments Open', status: 'running', blind_structure: structure, starting_chips: 20000,
      buyin_amount: 150, buyin_fee: 25, actual_start: new Date(Date.now() - 5400000).toISOString(), settings: { clock_preset_id: 'p-main' },
      payout_structure: Array.from({ length: 18 }, (_, i) => ({ place: i + 1, amount: 4000 - i * 180 })) };
    if (path === '/tournaments/' + eventId) data = { tournament };
    if (path === '/tournaments/' + eventId + '/clock') data = { extras: { last_eliminated: { name: 'Pat Q.', place: state.players + 1 } } };
    if (path === '/settings') data = { venue_profile: { id: 990514, name: 'Moments Test Room' } };
    if (path === '/displays/live-clock') data = { venue_id: 990514, venue_name: 'Moments Test Room' };
    if (path === '/displays/tv-moments-1/config') data = { display: { device_id: 'tv-moments-1', venue_id: 990514, display_mode: 'clock', clock_tournament_id: eventId,
      config: { ...(state.tvView ? { clock_view: state.tvView } : {}), ...(state.orientation ? { orientation: state.orientation } : {}) } } };
    if (path === '/tournaments/' + eventId + '/floor-view') {
      const tv = url.searchParams.get('tv_preset');
      state.feedHits.push(tv || '');
      const wantsPreset = url.searchParams.get('include')?.split(',').includes('preset');
      data = {
        tournament,
        ...(wantsPreset ? { preset: tv === railPresetId ? rail : main, preset_rule: { source: tv === railPresetId ? 'tv' : 'tournament' } } : {}),
        clock: { current_level: state.level, current_blinds: structure[state.level], next_blinds: structure[state.level + 1] || null,
          clock_state: { status: 'running', remaining_seconds: 754, levelStartedAt: 'level-' + state.level } },
        stats: { total_entries: 64, players_remaining: state.players, total_chips: 1280000, prize_pool: 48000, players_eliminated: state.eliminated, last_eliminated: 'Pat Q.',
          player_stacks: [{ name: 'Alex R.', chips: 160000 }] },
        alerts: { on_break: onBreak, final_table: false, hand_for_hand: false },
        tables: [], dealer_strings: [[5,6,7,9,10,11],[12,13,14,15,16,17]],
      };
    }
    return route.fulfill({ headers, json: { success: true, data } });
  });
  return state;
}

const clockUrl = (extra = '') => `/commander/tournaments/${eventId}/clock-display${extra}`;
const refresh = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));
const moment = (page: Page) => page.locator('[data-clock-moment]');
async function expectMoment(page: Page, kind: string, text: RegExp) {
  await expect(moment(page)).toHaveAttribute('data-clock-moment', kind);
  await expect(moment(page)).toContainText(text);
}

test('each moment plays once on a running clock, from real clock facts, and never again after a reload', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const state = await room(context, baseURL);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.install({ time: new Date('2026-12-14T20:00:00.000Z') });
  await page.goto(clockUrl());
  await expect(page.getByRole('timer', { name: 'Tournament Countdown' })).toBeVisible();
  await page.clock.runFor(4000);
  await expect(page.locator('[data-dealer-strings] b')).toHaveText(['B', 'B']);
  // The first reading never plays anything.
  await expect(moment(page)).toHaveCount(0);

  const step = async (change: Partial<Room>, kind: string, text: RegExp) => {
    Object.assign(state, change);
    await refresh(page);
    await expectMoment(page, kind, text);
    if (kind === 'knockout') {
      await expect(moment(page).locator('[data-clock-moment-hero]')).toHaveCount(0);
      await expect(page.getByLabel('Chip Leader List')).toContainText('Pat Q. Was Just Eliminated');
      const bounds = await moment(page).evaluate(el => {
        const header = el.parentElement!.querySelector('header')!.getBoundingClientRect();
        const badge = el.getBoundingClientRect();
        return badge.top >= header.top - 1 && badge.bottom <= header.bottom + 1;
      });
      expect(bounds).toBe(true);
    }
    await page.clock.runFor(3800);
    await expect(moment(page)).toHaveCount(0);
  };
  await step({ level: 1 }, 'break_start', /15 Minute Break/);
  // On the break the blinds panel shows the next level, not 0 / 0.
  const blinds = page.locator('[data-clock-section="blinds"]');
  await expect(blinds.locator('h2')).toHaveText('Next Level');
  await expect(blinds).toContainText('200 / 400');
  await expect(blinds).not.toContainText('0 / 0');
  await step({ level: 2 }, 'break_end', /Level 2/);
  await expect(blinds.locator('h2')).toHaveText('Current Blinds');
  await step({ level: 3 }, 'level_up', /300 \/ 600/);
  await step({ players: 39, eliminated: 25 }, 'knockout', /Player Eliminated[\s\S]*39 Players Remain/);
  await step({ players: 19, eliminated: 45 }, 'bubble', /The Bubble/);
  await step({ players: 18, eliminated: 46 }, 'in_money', /In The Money/);
  await step({ players: 9, eliminated: 55 }, 'final_table', /Final Table/);

  // Polls and reconnects with the same facts play nothing.
  for (let i = 0; i < 3; i++) { await refresh(page); await page.clock.runFor(3500); }
  await expect(moment(page)).toHaveCount(0);
  // A reload replays nothing either.
  await page.reload();
  await expect(page.getByRole('timer', { name: 'Tournament Countdown' })).toBeVisible();
  for (let i = 0; i < 3; i++) { await refresh(page); await page.clock.runFor(3500); }
  await expect(moment(page)).toHaveCount(0);
  // A new moment after the reload still plays once.
  await step({ level: 4 }, 'level_up', /400 \/ 800/);
});

test('Full leaves the timer within one and a half seconds, animates only transform and opacity, and keeps frames cheap', async ({ page, context, baseURL }, info) => {
  test.setTimeout(60_000);
  const state = await room(context, baseURL);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(clockUrl());
  const timer = page.getByRole('timer', { name: 'Tournament Countdown' });
  await expect(timer).toBeVisible();
  await page.waitForTimeout(3500);
  // Frame intervals from a bare animation-frame loop for 3.7 seconds: once with nothing playing (the
  // baseline), then from the moment a moment appears. Coverage of the timer is read separately every
  // 50ms, so the measuring does not add layout work to the frames being measured.
  const sample = (waitForMoment: boolean) => page.evaluate(waitFor => {
    const w = window as any;
    w.__frames = []; w.__cover = []; w.__sampled = false;
    const timerEl = document.querySelector('[role="timer"][aria-label="Tournament Countdown"]')!;
    let start = 0;
    const tick = (t: number) => {
      if (!start && (!waitFor || document.querySelector('[data-clock-moment]'))) {
        start = t;
        const began = performance.now();
        const probe = setInterval(() => {
          // Time since the moment's own animation started (it starts on the first frame after it is drawn).
          const anim = document.querySelector('[data-clock-moment-hero], [data-clock-moment-dock]')?.getAnimations()[0];
          const now = Number(document.timeline.currentTime);
          const at = anim && anim.startTime !== null ? now - Number(anim.startTime) : performance.now() - began;
          const tb = timerEl.getBoundingClientRect();
          const covering = [...document.querySelectorAll('[data-clock-moment-hero], [data-clock-moment-dock]')].some(el => {
            const r = el.getBoundingClientRect();
            return Number(getComputedStyle(el).opacity) > 0.05 && r.left < tb.right && r.right > tb.left && r.top < tb.bottom && r.bottom > tb.top;
          });
          w.__cover.push([at, covering]);
          if (performance.now() - began > 4200) clearInterval(probe);
        }, 50);
      }
      if (start) w.__frames.push(t);
      if (!start || t - start < 3700) requestAnimationFrame(tick); else w.__sampled = true;
    };
    requestAnimationFrame(tick);
  }, waitForMoment);
  const read = async () => {
    await page.waitForFunction(() => (window as any).__sampled === true, null, { timeout: 10_000 });
    return page.evaluate(() => ({ frames: (window as any).__frames as number[], cover: (window as any).__cover as [number, boolean][] }));
  };
  const stats = (frames: number[]) => {
    const gaps = frames.slice(1).map((t, i) => t - frames[i]).sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)];
    return { n: gaps.length, median, p95: gaps[Math.floor(gaps.length * 0.95)], long: gaps.filter(g => g > median * 2).length / gaps.length };
  };
  await sample(false);
  const base = stats((await read()).frames);

  await sample(true);
  state.level = 3;
  await refresh(page);
  await expect(moment(page)).toHaveAttribute('data-clock-moment-mode', 'full');
  // Only the moment's own animations: the board's tickers are not part of it.
  const props = await page.evaluate(() => [...new Set(document.getAnimations().flatMap(a => {
    const effect = a.effect as KeyframeEffect | null;
    if (!(effect?.target as Element | null)?.closest('[data-clock-moment]')) return [];
    return (effect?.getKeyframes() || []).flatMap(k => Object.keys(k).filter(key => !['offset', 'easing', 'composite', 'computedOffset'].includes(key)));
  }))]);
  expect(props.sort()).toEqual(['opacity', 'transform']);
  const { frames, cover } = await read();
  await expect(moment(page)).toHaveCount(0, { timeout: 4000 });
  // The band does cover the timer at first, and never after 1.5 seconds.
  expect(cover.some(([, c]) => c)).toBe(true);
  expect(cover.filter(([at, c]) => c && at > 1500)).toEqual([]);
  const run = stats(frames);
  info.annotations.push({ type: 'frame-cost', description: `baseline median ${base.median.toFixed(1)}ms p95 ${base.p95.toFixed(1)}ms; moment median ${run.median.toFixed(1)}ms p95 ${run.p95.toFixed(1)}ms over ${run.n} frames` });
  console.log('[frame-cost]', JSON.stringify({ base, run }));
  // Software rendering on a shared runner is noisy, so the moment is judged against the same page
  // with nothing playing: the typical frame stays the same and long frames stay rare.
  expect(run.n).toBeGreaterThanOrEqual(20);
  // One display refresh (16.7ms) of drift in the typical frame is allowed, nothing more.
  expect(run.median).toBeLessThanOrEqual(base.median + 20);
  expect(run.long).toBeLessThanOrEqual(Math.max(0.15, base.long + 0.1));

  // A short frame sequence of the next moment, for looking at.
  state.level = 4;
  await refresh(page);
  await expect(moment(page)).toBeVisible();
  for (const at of [150, 450, 900, 1400, 2200, 3000]) {
    await page.waitForTimeout(at === 150 ? 150 : 300);
    await page.screenshot({ path: info.outputPath(`moment-full-${at}.png`) });
  }
});

test('reduced motion and Subtle keep the timer clear and only fade a band along the top', async ({ page, context, baseURL }) => {
  const state = await room(context, baseURL, { moments: { intensity: 'subtle' } });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(clockUrl());
  await expect(page.getByRole('timer', { name: 'Tournament Countdown' })).toBeVisible();
  await page.waitForTimeout(3500);
  state.level = 3;
  await refresh(page);
  await expect(moment(page)).toHaveAttribute('data-clock-moment-mode', 'reduced');
  await expect(page.locator('[data-clock-moment-hero]')).toHaveCount(0);
  const props = await page.evaluate(() => [...new Set(document.getAnimations()
    .filter(a => ((a.effect as KeyframeEffect)?.target as Element | null)?.closest('[data-clock-moment]'))
    .flatMap(a => ((a.effect as KeyframeEffect)?.getKeyframes() || []).flatMap(k => Object.keys(k))))]);
  expect(props).toContain('opacity');
  expect(props).not.toContain('transform');
  const timerBox = await page.getByRole('timer', { name: 'Tournament Countdown' }).boundingBox();
  const dock = await page.locator('[data-clock-moment-dock]').boundingBox();
  expect(dock!.y + dock!.height).toBeLessThanOrEqual(timerBox!.y);
  await expect(moment(page)).toHaveCount(0, { timeout: 4000 });
});

function railScreens() {
  let options: Record<string, any> = addClockScreen({}, 'custom')!.displayOptions;
  const id = clockScreenList(options)[1].id;
  options = updateClockScreen(options, id, { name: 'Timer And Blinds', trigger: 'manual' });
  options = applyClockScreenView(options, id, { layout: { version: 1, zones: { left: [], center: ['next_level'], right: [], bottom: [] } } });
  return { options: normalizeClockDisplayOptions(options), id };
}

test('a paired TV shows its own preset and screen, then its portrait version at 1080x1920, without a reload', async ({ page, context, baseURL }, info) => {
  test.setTimeout(90_000);
  const state = await room(context, baseURL);
  const rail = railScreens();
  state.rail = rail.options;
  state.tvView = { preset_id: railPresetId, screen_id: rail.id };
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.install({ time: new Date('2026-12-14T20:00:00.000Z') });
  await page.goto(clockUrl('?device_id=tv-moments-1&venue_id=990514'));
  const board = page.locator('[data-clock-board]').first();
  await expect(board).toHaveAttribute('data-clock-screen', rail.id);
  expect(state.feedHits).toContain(railPresetId);
  // The timer-and-blinds screen: no rail tiles at all.
  await expect(page.locator('[data-clock-tile]:not([data-clock-tile="next_level"])')).toHaveCount(0);
  await page.evaluate(() => { (window as any).__sameLoad = 'per-tv'; });

  // The room changes this TV to the Main Clock and portrait: the TV follows on its next settings read.
  state.tvView = { preset_id: railPresetId, screen_id: 'main', portrait: 'always' };
  await page.setViewportSize({ width: 1080, height: 1920 });
  await page.clock.runFor(46_000);
  await expect(page.locator('[data-clock-orientation]').first()).toHaveAttribute('data-clock-orientation', 'portrait');
  await expect(page.locator('[data-clock-board]').first()).toHaveAttribute('data-clock-layout', 'grid');
  expect(await page.evaluate(() => (window as any).__sameLoad)).toBe('per-tv');
  const timer = await page.locator('[data-clock-section="timer"], [data-clock-board] [role="timer"]').first().boundingBox();
  const blinds = await page.locator('[data-clock-section="blinds"]').boundingBox();
  const boardBox = await page.locator('[data-clock-board]').first().boundingBox();
  expect(timer!.y + timer!.height).toBeLessThanOrEqual(blinds!.y + 2);
  expect(blinds!.width).toBeGreaterThan(boardBox!.width * 0.6);
  const fits = await page.evaluate(() => [...document.querySelectorAll('[data-clock-tile], [data-clock-section]')].every(el => {
    const r = el.getBoundingClientRect();
    return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
  }) && document.documentElement.scrollWidth <= innerWidth);
  expect(fits).toBe(true);
  await page.screenshot({ path: info.outputPath('portrait-1080x1920.png') });

  // Back to following the event: the room's own preset and landscape.
  state.tvView = null;
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.runFor(46_000);
  await expect(page.locator('[data-clock-orientation]').first()).toHaveAttribute('data-clock-orientation', 'landscape');
  await expect.poll(() => state.feedHits[state.feedHits.length - 1]).toBe('');
});

test('a portrait TV with no setting draws the portrait version of a multi-screen preset', async ({ page, context, baseURL }) => {
  let options: Record<string, any> = addClockScreen({}, 'break')!.displayOptions;
  options = normalizeClockDisplayOptions(options);
  const state = await room(context, baseURL, options);
  state.level = 1;
  await page.setViewportSize({ width: 1080, height: 1920 });
  await page.goto(clockUrl());
  await expect(page.locator('[data-clock-orientation]').first()).toHaveAttribute('data-clock-orientation', 'portrait');
  await expect(page.locator('[data-clock-board]').first()).toHaveAttribute('data-clock-screen', 'main');
  await expect(page.locator('[data-clock-board]').first()).toHaveAttribute('data-clock-layout', 'grid');
  await expect(page.locator('[data-clock-section="blinds"] h2')).toHaveText('Next Level');
  await expect(page.locator('[data-clock-section="blinds"]')).toContainText('200 / 400');
  // A moment on a portrait TV: the top band stays above the timer frame and the words fit the screen.
  await page.waitForTimeout(3500);
  state.level = 2;
  await refresh(page);
  await expect(moment(page)).toHaveAttribute('data-clock-moment', 'break_end');
  await page.waitForTimeout(1600);
  const dock = await page.locator('[data-clock-moment-dock]').boundingBox();
  const timerFrame = await page.locator('[data-clock-section="timer"]').first().boundingBox();
  expect(dock!.y + dock!.height).toBeLessThanOrEqual(timerFrame!.y);
  const words = await page.evaluate(() => [...document.querySelectorAll('[data-clock-moment-dock] strong, [data-clock-moment-dock] small, [data-clock-moment-dock] span')]
    .filter(el => (el.textContent || '').trim())
    .every(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }));
  expect(words).toBe(true);
  await page.screenshot({ path: test.info().outputPath('portrait-moment.png') });
});

test('a saved change to a multi-screen preset, its animations and a per-TV preset reaches open TVs without a reload', async ({ page, context, baseURL }) => {
  test.setTimeout(90_000);
  let options: Record<string, any> = addClockScreen({}, 'break')!.displayOptions;
  const breakId = clockScreenList(options)[1].id;
  options = normalizeClockDisplayOptions(options);
  const state = await room(context, baseURL, options);
  state.level = 1;
  // This TV is set to the Break screen; a clock never moves to it by itself.
  state.tvView = { screen_id: breakId };
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.install({ time: new Date('2026-12-14T20:00:00.000Z') });
  await page.goto(clockUrl('?device_id=tv-moments-1&venue_id=990514'));
  await expect(page.locator('[data-clock-board]').first()).toHaveAttribute('data-clock-screen', breakId);
  await expect(page.locator('[data-clock-tile="chip_counts"]')).toHaveCount(1);
  await page.evaluate(() => { (window as any).__sameLoad = 'live'; });

  // Another device saves: the Break screen loses Chip Counts and gains Players Remaining, and the moments go Subtle.
  const view = clockScreenView(options, breakId);
  const layout = { ...view.layout, zones: { ...view.layout.zones, right: ['sponsor_logos', 'total_entries'] } };
  state.display = normalizeClockDisplayOptions({ ...applyClockScreenView(options, breakId, { ...view, layout }), moments: { intensity: 'subtle' } });
  await page.clock.runFor(16_000);
  await expect(page.locator('[data-clock-tile="chip_counts"]')).toHaveCount(0);
  await expect(page.locator('[data-clock-tile="total_entries"]')).toHaveCount(1);
  state.level = 2;
  await refresh(page);
  await expect(moment(page)).toHaveAttribute('data-clock-moment-mode', 'subtle');
  await page.clock.runFor(4000);

  // A TV on its own preset receives edits to that preset too (the feed sends it on every read).
  const rail = railScreens();
  state.rail = rail.options;
  state.tvView = { preset_id: railPresetId };
  await page.goto(clockUrl('?device_id=tv-moments-1&venue_id=990514'));
  await expect.poll(() => state.feedHits.includes(railPresetId)).toBe(true);
  await page.evaluate(() => { (window as any).__sameLoad = 'rail'; });
  state.rail = normalizeClockDisplayOptions({ ...rail.options, layout: { version: 1, zones: { left: ['players_remaining'], center: ['next_level'], right: [], bottom: [] } } });
  await page.clock.runFor(16_000);
  await expect(page.locator('[data-clock-tile="players_remaining"]')).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).__sameLoad)).toBe('rail');
});

test('the editor switches moments, picks Subtle, plays one over the preview and edits a portrait version', async ({ page, context, baseURL }) => {
  const state = await room(context, baseURL);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const gallery = page.getByRole('region', { name: 'Preset Gallery' });
  await gallery.getByRole('button', { name: 'Main Wall', exact: true }).click();
  await gallery.getByRole('button', { name: 'Customize Preset' }).click();
  const editor = page.getByRole('region', { name: 'Preset Editor' });
  await editor.getByRole('button', { name: 'Moments', exact: true }).click();
  const panel = editor.getByRole('region', { name: 'Moments' });
  await expect(panel).toContainText('7 Of 7 On');
  const ticker = panel.getByRole('button', { name: 'Eliminated Player Name In Chip Leaders' });
  await expect(ticker).toHaveText('On');
  await ticker.click();
  await expect(ticker).toHaveText('Off');
  await panel.getByRole('button', { name: 'Player Knocked Out Animation' }).click();
  await panel.getByRole('group', { name: 'Moment Intensity' }).getByRole('button', { name: 'Subtle' }).click();
  await expect(panel).toContainText('6 Of 7 On');
  await panel.getByRole('button', { name: 'Play Final Table' }).click();
  await expect(editor.locator('[data-clock-moment="final_table"]')).toHaveAttribute('data-clock-moment-mode', 'subtle');
  await expect(editor.locator('[data-clock-moment]')).toHaveCount(0, { timeout: 4000 });

  const orientation = editor.getByRole('group', { name: 'Screen Orientation' });
  await orientation.getByRole('button', { name: 'Portrait' }).click();
  const stage = editor.locator('[data-clock-orientation]');
  await expect(stage).toHaveAttribute('data-clock-orientation', 'portrait');
  const box = await editor.getByRole('group', { name: 'Clock Theme Preview' }).boundingBox();
  expect(box!.height).toBeGreaterThan(box!.width * 1.6);
  await expect(editor.locator('[data-clock-board]')).toHaveAttribute('data-clock-layout', 'grid');
  await editor.getByRole('button', { name: 'Save Preset' }).click();
  await expect.poll(() => state.saved.length).toBe(1);
  expect(state.saved[0].display_options.moments).toEqual({ intensity: 'subtle', eliminationTicker: false, off: ['knockout'] });
  // Opening the portrait version alone stores nothing: it stays generated until the room edits it.
  expect(state.saved[0].display_options.portraits).toBeUndefined();
});

test('Rehearsal Mode plays the moments through the sample event', async ({ page, context, baseURL }) => {
  await room(context, baseURL);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const gallery = page.getByRole('region', { name: 'Preset Gallery' });
  await gallery.getByRole('button', { name: 'Main Wall', exact: true }).click();
  await page.getByRole('button', { name: 'Rehearse' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Rehearsal Mode' });
  await dialog.getByRole('button', { name: 'Pause' }).click();
  await dialog.getByRole('group', { name: 'Jump To Moment' }).getByRole('button', { name: 'Bubble' }).click();
  await expect(dialog.locator('[data-clock-moment]').first()).toHaveAttribute('data-clock-moment', 'bubble');
  await expect(dialog.locator('[data-clock-moment]')).toHaveCount(0, { timeout: 9000 });
  await dialog.getByRole('group', { name: 'Jump To Moment' }).getByRole('button', { name: 'Final Table' }).click();
  await expect(dialog.locator('[data-clock-moment]').first()).toHaveAttribute('data-clock-moment', /final_table|in_money/);
});
