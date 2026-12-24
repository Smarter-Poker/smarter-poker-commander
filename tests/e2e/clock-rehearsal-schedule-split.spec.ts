import { test, expect, type BrowserContext, type Page } from '@playwright/test';

// Tournament Clock Builder (2026-12-13): Rehearsal Mode, Scheduled Layouts,
// Split Clock and the Dealer And Floor View. Rules: tests/unit/clockRehearsalSim.test.js,
// clockPresetSchedule.test.js, splitClock.test.js.
test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE = 990001;
const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';
const blinds = [
  { small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
  { is_break: true, duration: 15, label: 'Break' },
  { small_blind: 400, big_blind: 800, ante: 800, duration: 20 },
];

type Preset = { id: string; name: string; is_default: boolean; theme: Record<string, string>; display_options: Record<string, any> };

async function room(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic fixtures require a local server.');
  const presets: Preset[] = [
    { id: 'p-friday', name: 'Friday Main', is_default: false, theme: { background: '#000000', accent: '#1054AE', text: '#FFFFFF' },
      display_options: { layout: { version: 2, zones: { left: ['players_remaining', 'players_to_money', 'places_paid'], center: ['next_level'], right: ['prize_pool', 'payouts', 'hand_for_hand'], bottom: ['chip_leaders'] },
        options: { players_to_money: { when: 'near_bubble' }, places_paid: { when: 'in_money' } } } } },
    { id: 'p-house', name: 'House Default', is_default: true, theme: { background: '#2A0A0A', accent: '#EF4444', text: '#FFFFFF' }, display_options: {} },
  ];
  const state = { presetFor: { [A]: 'p-house', [B]: 'p-friday' } as Record<string, string>, boundary: null as number | null, failB: false };
  const requests: { path: string; method: string; body?: any }[] = [];
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ origin, venueId }) => {
    if (location.origin !== origin) return;
    const venue = { id: venueId, name: 'Schedule Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'clock-fixture', role: 'floor', venue_id: venue.id, venue_name: venue.name, auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, { origin, venueId: VENUE });
  const feed = (id: string) => {
    const preset = presets.find(p => p.id === state.presetFor[id]) || null;
    const isA = id === A;
    return {
      tournament: { id, venue_id: VENUE, name: isA ? 'Friday Main Event' : 'Turbo Satellite', status: 'running', current_level: 0, players_remaining: isA ? 87 : 12, current_entries: isA ? 120 : 30, average_stack: isA ? 41379 : 25000 },
      server_now_ms: Date.now(),
      clock: { isRunning: true, isPaused: false, timeRemaining: isA ? 754 : 99, levelDuration: 20, onBreak: false },
      currentBlind: isA ? { level: 4, smallBlind: 300, bigBlind: 600, ante: 600, duration: 20 } : { level: 9, smallBlind: 1000, bigBlind: 2000, ante: 250, duration: 10 },
      nextBlind: isA ? { isBreak: true, duration: 15 } : { smallBlind: 1500, bigBlind: 3000, ante: 3000, duration: 10 },
      payouts: { prize_pool: isA ? 24000 : 3000, places: [] },
      preset: preset && { id: preset.id, theme: preset.theme, display_options: {} },
      preset_rule: { source: 'schedule', next_change_ms: state.boundary },
    };
  };
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PUT,POST,PATCH,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (!url.pathname.startsWith('/api/')) return url.origin === origin ? route.continue() : route.fulfill({ headers, json: [] });
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const body = req.method() === 'GET' ? undefined : req.postDataJSON();
    requests.push({ path, method: req.method(), body });
    let data: unknown = {};
    if (path === '/clock-presets') {
      if (req.method() === 'PUT') {
        const preset = presets.find(p => p.id === url.searchParams.get('id'))!;
        if (body.schedule !== undefined) {
          const windows = Array.isArray(body.schedule) ? body.schedule : [];
          preset.display_options = { ...preset.display_options, ...(windows.length ? { schedule: { windows } } : {}) };
          if (!windows.length) delete preset.display_options.schedule;
        }
        data = preset;
      } else return route.fulfill({ headers, json: { success: true, data: presets, time_zone: 'America/Chicago' } });
    }
    if (path === '/tournaments') data = { tournaments: [A, B].map(id => ({ id, venue_id: VENUE, name: feed(id).tournament.name, status: 'running', blind_structure: blinds, settings: {} })) };
    for (const id of [A, B]) {
      if (path === `/tournaments/${id}/clock`) {
        if (id === B && state.failB) return route.fulfill({ status: 503, headers, json: { success: false } });
        data = feed(id);
      }
      if (path === `/tournaments/${id}`) data = { tournament: { id, venue_id: VENUE, name: feed(id).tournament.name, status: 'running', blind_structure: blinds, settings: {} } };
      if (path === `/tournaments/${id}/floor-view`) {
        const preset = presets.find(p => p.id === state.presetFor[id]) || null;
        data = {
          server_now_ms: Date.now(), tournament: { id, venue_id: VENUE, name: feed(id).tournament.name, status: 'running', blind_structure: blinds, settings: {} },
          ...(url.searchParams.get('include')?.split(',').includes('preset') ? { preset, preset_rule: { source: 'schedule', next_change_ms: state.boundary } } : {}),
          clock: { current_level: 0, display_level: 4, current_blinds: blinds[0], next_blinds: blinds[1], clock_state: { status: 'running', remaining_seconds: 754 } },
          alerts: { on_break: false }, stats: { players_remaining: 87, total_entries: 120 },
        };
      }
    }
    if (path === '/settings') data = { venue_profile: { id: VENUE, name: 'Schedule Test Room' } };
    return route.fulfill({ headers, json: { success: true, data } });
  });
  return { presets, state, requests };
}

async function gallery(page: Page) {
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const region = page.getByRole('region', { name: 'Preset Gallery' });
  await region.getByRole('button', { name: /My Presets/ }).click();
  return region;
}

const bg = (page: Page, selector: string) => page.locator(selector).first().evaluate(el => getComputedStyle(el).getPropertyValue('--clock-bg').trim());

test('Rehearsal Mode plays a preset through the sample tournament with play, pause, speed and moments, and writes nothing', async ({ page, context, baseURL }) => {
  const { requests } = await room(context, baseURL);
  const region = await gallery(page);
  await region.getByRole('button', { name: 'Friday Main', exact: true }).click();
  await region.getByTestId('clock-rehearse').click();
  const dialog = page.getByRole('dialog', { name: 'Rehearsal Mode' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('rehearsal-sample-badge')).toHaveText('Sample Data');
  const before = requests.length;
  const clock = dialog.getByRole('group', { name: 'Rehearsal Clock' });
  await expect(clock).toHaveAttribute('data-rehearsal-moment', 'start');
  expect(await bg(page, '[aria-label="Rehearsal Clock"]')).toBe('#000000');

  // 60x by default: a few real seconds move the sample clock minutes.
  const elapsed = dialog.getByTestId('rehearsal-elapsed');
  await expect(dialog.getByRole('button', { name: '60x' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await elapsed.textContent()) || '', { timeout: 8000 }).not.toBe('0:00 / 5:10');
  await dialog.getByTestId('rehearsal-play').click(); // Pause
  await expect(dialog.getByTestId('rehearsal-play')).toHaveText(/Play/);
  const paused = await elapsed.textContent();
  await page.waitForTimeout(1500);
  expect(await elapsed.textContent()).toBe(paused);
  await dialog.getByRole('button', { name: '10x' }).click();
  await expect(dialog.getByRole('button', { name: '10x' })).toHaveAttribute('aria-pressed', 'true');

  const moments = dialog.getByRole('group', { name: 'Jump To Moment' });
  await moments.getByRole('button', { name: 'First Break' }).click();
  await expect(clock).toHaveAttribute('data-rehearsal-moment', 'break');
  await expect(clock.getByText('BREAK', { exact: true })).toBeVisible();

  // Show When rules react: Players To The Money near the bubble, Places Paid in the money.
  await moments.getByRole('button', { name: 'Bubble' }).click();
  await expect(clock.getByText('HAND FOR HAND', { exact: true })).toBeVisible();
  await expect(clock.locator('[data-clock-tile="players_to_money"]')).toBeVisible();
  await expect(clock.locator('[data-clock-tile="places_paid"]')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/clock-rehearsal-bubble.png' });
  await moments.getByRole('button', { name: 'In The Money' }).click();
  await expect(clock.locator('[data-clock-tile="places_paid"]')).toBeVisible();
  await expect(clock.locator('[data-clock-tile="players_to_money"]')).toHaveCount(0);
  await moments.getByRole('button', { name: 'Final Table' }).click();
  await expect(clock.getByText('FINAL TABLE', { exact: true })).toBeVisible();
  await expect(clock.getByRole('timer')).toBeVisible();
  // Resume at 10x, then let it run.
  await dialog.getByTestId('rehearsal-play').click();
  await expect(dialog.getByTestId('rehearsal-play')).toHaveText(/Pause/);
  await page.screenshot({ path: 'test-results/clock-rehearsal-final-table.png' });
  // Entirely client-side: not one request while rehearsing.
  expect(requests.slice(before).filter(r => r.method !== 'GET' || /usage|clock$|floor-view/.test(r.path))).toEqual([]);
  await dialog.getByRole('button', { name: 'Close Rehearsal' }).click();
  await expect(dialog).toHaveCount(0);
});

test('a room schedules a preset by day and time, sees the active rule, and removes it', async ({ page, context, baseURL }) => {
  const { requests, presets } = await room(context, baseURL);
  await gallery(page);
  const panel = page.getByTestId('clock-schedule');
  await expect(panel.getByTestId('clock-schedule-active')).toContainText(/Active Now: (House Default · Room Default)/);
  await panel.getByLabel('Preset').selectOption('p-friday');
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']) {
    const chip = panel.getByRole('button', { name: day, exact: true });
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click();
  }
  await panel.getByLabel('Start').fill('00:00');
  await panel.getByLabel('End').fill('00:00');
  await panel.getByRole('button', { name: 'Add Window' }).click();
  await expect(page.getByText('Schedule Saved.', { exact: true })).toBeVisible();
  expect(requests.filter(r => r.method === 'PUT').at(-1)).toMatchObject({ path: '/clock-presets', body: { id: 'p-friday', schedule: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '00:00' }] } });
  await expect(panel.getByTestId('clock-schedule-window')).toHaveText(/Friday Main\s*Every Day All Day/);
  await expect(panel.getByTestId('clock-schedule-active')).toContainText('Active Now: Friday Main · Schedule Every Day All Day');
  await page.screenshot({ path: 'test-results/clock-schedule-panel.png', fullPage: true });
  // The editor shows the active rule and when this preset runs.
  await page.getByRole('region', { name: 'Preset Gallery' }).getByRole('button', { name: 'Friday Main', exact: true }).click();
  await page.getByRole('button', { name: 'Customize Preset' }).click();
  const editor = page.getByRole('region', { name: 'Preset Editor' });
  await expect(editor.getByTestId('clock-schedule-active')).toContainText('Friday Main · Schedule');
  await expect(editor.getByTestId('clock-schedule-own')).toHaveText('Runs Every Day All Day');
  await editor.getByRole('button', { name: /Gallery/ }).click();
  await panel.getByRole('button', { name: /^Remove Friday Main/ }).click();
  await expect(page.getByText('Schedule Window Removed.', { exact: true })).toBeVisible();
  expect(presets[0].display_options.schedule).toBeUndefined();
  await expect(panel.getByTestId('clock-schedule-window')).toHaveCount(0);
});

test('a clock screen switches preset at the schedule boundary without a reload', async ({ page, context, baseURL }) => {
  const { state } = await room(context, baseURL);
  state.boundary = Date.now() + 4000;
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`/commander/tournaments/${A}/clock-display?venue_id=${VENUE}`);
  await expect(page.getByRole('timer')).toBeVisible();
  await page.evaluate(() => { (window as any).__sameDocument = true; });
  const frame = '[data-clock-board="premium"]';
  const boardBg = () => page.locator(frame).evaluate(el => getComputedStyle(el).getPropertyValue('--clock-bg').trim());
  await expect.poll(boardBg).toBe('#2A0A0A');
  // At the boundary the schedule picks Friday Main; the next read after it must carry the new preset.
  state.presetFor[A] = 'p-friday';
  state.boundary = null;
  await expect.poll(boardBg, { timeout: 9000 }).toBe('#000000');
  expect(await page.evaluate(() => (window as any).__sameDocument)).toBe(true);
});

for (const [name, size] of [['1920x1080', { width: 1920, height: 1080 }], ['portrait 1080x1920', { width: 1080, height: 1920 }]] as const) {
  test(`Split Clock shows two tournaments, each in its own preset, at ${name}`, async ({ page, context, baseURL }) => {
    const { state } = await room(context, baseURL);
    await page.setViewportSize(size);
    await page.goto(`/commander/displays/combined?layout=split&tournaments=${A},${B}&venue_id=${VENUE}`);
    const left = page.getByTestId(`split-clock-${A}`), right = page.getByTestId(`split-clock-${B}`);
    await expect(left).toBeVisible();
    await expect(right).toBeVisible();
    await expect(left.getByRole('heading', { name: 'Friday Main Event' })).toBeVisible();
    await expect(right.getByRole('heading', { name: 'Turbo Satellite' })).toBeVisible();
    await expect(left).toContainText('300 / 600');
    await expect(right).toContainText('1,000 / 2,000');
    await expect(left).not.toContainText('1,000 / 2,000');
    expect(await left.evaluate(el => getComputedStyle(el).getPropertyValue('--clock-bg').trim())).toBe('#2A0A0A');
    expect(await right.evaluate(el => getComputedStyle(el).getPropertyValue('--clock-bg').trim())).toBe('#000000');
    const [l, r] = [await left.boundingBox(), await right.boundingBox()];
    if (size.width > size.height) { expect(r!.x).toBeGreaterThan(l!.x + l!.width - 2); expect(Math.abs(r!.y - l!.y)).toBeLessThan(2); }
    else { expect(r!.y).toBeGreaterThan(l!.y + l!.height - 2); expect(Math.abs(r!.x - l!.x)).toBeLessThan(2); }
    for (const pane of [left, right]) {
      const box = (await pane.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height + 1);
      expect(await pane.evaluate(el => [...el.querySelectorAll('*')].every(child => {
        const c = child.getBoundingClientRect(), p = el.getBoundingClientRect();
        return c.width === 0 || (c.left >= p.left - 1 && c.right <= p.right + 1 && c.bottom <= p.bottom + 1);
      }))).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/split-clock-${size.width}x${size.height}.png` });
    // One side failing keeps the other on screen.
    state.failB = true;
    await page.waitForTimeout(5600);
    await expect(left).toContainText('300 / 600');
  });
}

for (const size of [{ width: 1024, height: 768 }, { width: 800, height: 1280 }]) {
  test(`Dealer And Floor View shows level, time, blinds and ante in the preset colours at ${size.width}x${size.height}`, async ({ page, context, baseURL }) => {
    const { requests } = await room(context, baseURL);
    await page.setViewportSize(size);
    await page.goto(`/commander/tournaments/${A}/clock-display?view=dealer&venue_id=${VENUE}`);
    const clock = page.getByTestId('dealer-clock');
    await expect(clock).toBeVisible();
    await expect(clock.getByText('Level 4', { exact: true })).toBeVisible();
    await expect(clock.getByRole('timer')).toHaveText(/^1[0-2]:\d\d$/);
    await expect(clock).toContainText('300 / 600');
    await expect(clock).toContainText('Big Blind Ante 600');
    await expect(clock).toContainText('Break · 15 Min');
    await expect(clock.locator('[data-compact-stat]')).toHaveCount(0);
    await expect(page.locator('[data-clock-board="premium"]')).toHaveCount(0);
    expect(await clock.evaluate(el => getComputedStyle(el).getPropertyValue('--clock-bg').trim())).toBe('#2A0A0A');
    const box = (await clock.boundingBox())!;
    expect(box.width).toBeGreaterThan(size.width * 0.9);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight + 1)).toBe(true);
    await page.screenshot({ path: `test-results/dealer-clock-${size.width}x${size.height}.png` });
    expect(requests.filter(r => r.path === '/clock-preset-usage')).toEqual([]);
  });
}
