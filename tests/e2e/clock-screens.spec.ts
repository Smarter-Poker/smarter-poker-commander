import { test, expect, type BrowserContext, type Page } from '@playwright/test';
// Clock Builder Phase 4: multiple screens per preset, their triggers, forcing a screen, and the starter templates.
// Every feed is a local fixture; nothing reaches a real room, tournament or preset.
import { normalizeClockDisplayOptions } from '../../src/lib/commander/clockLayout';
import { addClockScreen, clockScreenList, clockScreenView, updateClockScreen } from '../../src/lib/commander/clockScreens';
import { CLOCK_STARTER_TEMPLATES } from '../../src/lib/commander/clockStarterTemplates';

test.use({ serviceWorkers: 'block', video: 'off' });
const eventId = 'c0000000-0000-4000-8000-000000000004';
const structure = [
  { small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
  { is_break: true, duration: 10, label: 'Color Up', color_up: 25 },
  { small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
  { small_blind: 300, big_blind: 600, ante: 600, duration: 20 },
  { small_blind: 400, big_blind: 800, ante: 800, duration: 20 },
  { is_break: true, duration: 15, label: 'Dinner' },
  { small_blind: 500, big_blind: 1000, ante: 1000, duration: 20 },
];
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const slides = [
  { id: 'sponsor-1', title: 'Felt Supply Co', sponsor_name: 'Felt Supply Co', category: 'sponsor', image_url: pixel, active: true, schedule_mode: 'always', duration_seconds: 5 },
  { id: 'sponsor-2', title: 'Card Room Cafe', sponsor_name: 'Card Room Cafe', category: 'sponsor', image_url: '', active: true, schedule_mode: 'always', duration_seconds: 5 },
];
const finalTable = [{ table_number: 1, players: Array.from({ length: 8 }, (_, i) => ({ seat_number: i + 1, player_name: ['Alex R.', 'Sam T.', 'Riley M.', 'Jordan P.', 'Casey L.', 'Morgan K.', 'Taylor B.', 'Drew N.'][i], current_chips: 420000 - i * 35000 })) }];

type Moment = 'before' | 'level' | 'break' | 'final' | 'money';
type Fixture = { moment: Moment; display: Record<string, any>; theme: Record<string, string>; saved: any[] };

async function room(context: BrowserContext, baseURL: string | undefined, display: Record<string, any>) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic clock fixtures require a local server.');
  const state: Fixture = { moment: 'level', display, theme: {}, saved: [] };
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ origin }) => {
    if (location.origin !== origin) return;
    const venue = { id: 990001, name: 'Screens Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'screens-fixture', role: 'owner', venue_id: venue.id, venue_name: venue.name, auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now() + 864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, { origin });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PATCH,POST,PUT,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (!url.pathname.startsWith('/api/')) return url.origin === origin ? route.continue() : route.fulfill({ headers, json: [] });
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const preset = { id: 'p4', name: 'Phase Four', is_default: true, theme: state.theme, display_options: state.display };
    let data: unknown = {};
    if (path === '/clock-presets') {
      if (req.method() === 'PUT' || req.method() === 'POST') {
        const body = req.postDataJSON();
        state.saved.push(body);
        if (body.display_options) state.display = normalizeClockDisplayOptions(body.display_options);
        data = { ...preset, display_options: state.display };
      } else data = [preset];
    }
    const at = state.moment;
    const tournament = { id: eventId, venue_id: 990001, name: 'Phase Four Open', status: at === 'before' ? 'scheduled' : at === 'final' ? 'final_table' : 'running',
      blind_structure: structure, starting_chips: 20000, buyin_amount: 150, buyin_fee: 25, guaranteed_pool: 10000, late_registration_levels: 4, allows_rebuys: true, allows_addon: true,
      bounty_amount: 50, scheduled_start: new Date(Date.now() + 25 * 60000).toISOString(), actual_start: at === 'before' ? null : new Date(Date.now() - 5400000).toISOString(),
      settings: { clock_preset_id: 'p4' }, payout_structure: Array.from({ length: 18 }, (_, i) => ({ place: i + 1, amount: 4000 - i * 180 })) };
    const level = at === 'break' ? 1 : at === 'final' || at === 'money' ? 6 : 0;
    const left = at === 'final' ? 8 : at === 'money' ? 15 : at === 'before' ? 64 : 40;
    if (path === '/tournaments') data = { tournaments: [tournament] };
    if (path === '/tournaments/' + eventId) data = { tournament };
    if (path === '/tournaments/' + eventId + '/clock') data = { extras: { seating: { tables: at === 'final' ? 1 : 5, seated: left, open_seats: 4 }, last_eliminated: { name: 'Pat Q.', place: left + 1 } } };
    if (path === '/displays/slides') data = { slides };
    if (path === '/announcements') return route.fulfill({ headers, json: { success: true, data: [{ id: 1, message: 'Dinner Break After Level 6' }, { id: 2, title: 'Bounty Chips Are Blue' }] } });
    if (path === '/settings') data = { venue_profile: { id: 990001, name: 'Screens Test Room' } };
    if (path === '/displays/live-clock') data = { venue_id: 990001, venue_name: 'Screens Test Room' };
    if (path === '/tournaments/' + eventId + '/floor-view') data = {
      tournament,
      ...(url.searchParams.get('include')?.split(',').includes('preset') ? { preset } : {}),
      clock: { current_level: level, current_blinds: structure[level], next_blinds: structure[level + 1], clock_state: { status: at === 'before' ? 'not_started' : 'running', remaining_seconds: 754 } },
      stats: { total_entries: 64, players_remaining: left, total_chips: 1280000, prize_pool: 48000, players_eliminated: 64 - left, total_rebuys: 12, total_addons: 20,
        tables_active: at === 'final' ? 1 : 5, overlay_amount: 0, bounty_pool: 3200,
        player_stacks: Array.from({ length: 10 }, (_, i) => ({ name: ['Alex R.', 'Sam T.', 'Riley M.', 'Jordan P.', 'Casey L.', 'Morgan K.', 'Taylor B.', 'Drew N.', 'Quinn S.', 'Avery J.'][i], chips: 160000 - i * 9000 })) },
      alerts: { on_break: at === 'break', final_table: at === 'final' },
      tables: at === 'final' ? finalTable : at === 'before' ? [] : [1, 2, 3, 4, 5].map(n => ({ table_number: n, players: Array.from({ length: 8 }, (_, i) => ({ seat_number: i + 1, player_name: 'Player ' + n + i, current_chips: 20000 })) })),
    };
    return route.fulfill({ headers, json: { success: true, data } });
  });
  return state;
}

// A preset with every trigger: pre-start, the Main Clock and Payouts in rotation, break, final table and in the money.
function sixScreens() {
  let options: Record<string, any> = {};
  for (const kind of ['pre_start', 'payouts', 'break', 'final_table', 'custom']) options = addClockScreen(options, kind)!.displayOptions;
  const ids = Object.fromEntries(clockScreenList(options).map(s => [s.kind, s.id]));
  options = updateClockScreen(options, ids.custom, { trigger: 'in_money', name: 'Money Bubble Burst' });
  options = updateClockScreen(options, ids.payouts, { seconds: 10 });
  options = updateClockScreen(options, 'main', { seconds: 30 });
  return { options: normalizeClockDisplayOptions(options), ids };
}

const screenNow = (page: Page) => page.locator('[data-clock-board]').first().getAttribute('data-clock-screen');
const refresh = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

test('a room builds a three-screen preset in the Screens strip, previews each moment, undoes and saves it', async ({ page, context, baseURL }) => {
  const state = await room(context, baseURL, {});
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const gallery = page.getByRole('region', { name: 'Preset Gallery' });
  await gallery.getByRole('button', { name: 'Phase Four', exact: true }).click();
  await gallery.getByRole('button', { name: 'Customize Preset' }).click();
  const editor = page.getByRole('region', { name: 'Preset Editor' });
  const strip = editor.getByRole('region', { name: 'Screens' });
  const tabs = strip.getByRole('group', { name: 'Preset Screens' }).getByRole('button');
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toHaveAccessibleName('Main Clock, Always In Rotation');

  await strip.getByLabel('New Screen Kind').selectOption('break');
  await strip.getByRole('button', { name: 'Add Screen' }).click();
  await strip.getByLabel('New Screen Kind').selectOption('payouts');
  await strip.getByRole('button', { name: 'Add Screen' }).click();
  await expect(tabs).toHaveText([/Main Clock/, /Break/, /Payouts/]);
  // The new screen is selected, previewed and named after its kind.
  await expect(tabs.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.locator('[data-clock-board]')).toHaveAttribute('data-clock-screen', 'payouts-1');
  await strip.getByLabel('Screen Name').fill('Prize Ladder');
  await strip.getByLabel('Screen Seconds').fill('15');
  await expect(tabs.nth(2)).toHaveAccessibleName('Prize Ladder, Always In Rotation');
  await expect(tabs.nth(2)).toContainText('15s');
  await strip.getByRole('button', { name: 'Move Screen Earlier' }).click();
  await expect(tabs).toHaveText([/Main Clock/, /Prize Ladder/, /Break/]);
  await strip.getByRole('button', { name: 'Duplicate Screen' }).click();
  await expect(tabs).toHaveText([/Main Clock/, /Prize Ladder/, /Prize Ladder \(Copy\)/, /Break/]);
  await strip.getByRole('button', { name: 'Delete Screen' }).click();
  await expect(tabs).toHaveCount(3);
  // The Main Clock cannot be deleted.
  await tabs.first().click();
  await expect(strip.getByRole('button', { name: 'Delete Screen' })).toHaveCount(0);

  // Each sample moment previews the screen the TV would show then.
  const moments = editor.getByRole('group', { name: 'Sample Scene' });
  await moments.getByRole('button', { name: 'Break', exact: true }).click();
  await expect(editor.locator('[data-clock-board]')).toHaveAttribute('data-clock-screen', 'break-1');
  await expect(tabs.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.locator('[data-clock-tile="color_up_notice"]')).toContainText('25 Chips');
  await moments.getByRole('button', { name: 'Level 1', exact: true }).click();
  await expect(editor.locator('[data-clock-board]')).toHaveAttribute('data-clock-screen', 'main');

  // A screen's elements are edited with the same builder, and only that screen changes.
  await tabs.nth(2).click();
  await editor.getByRole('group', { name: 'Preset Settings' }).getByRole('button', { name: 'Elements' }).click();
  const left = editor.getByRole('region', { name: 'Left Rail' });
  await expect(left.getByRole('listitem')).toHaveCount(3);
  await left.getByRole('button', { name: 'Remove Average Stack' }).click();
  await expect(editor.locator('[data-clock-tile="average_stack"]')).toHaveCount(0);
  // Undo and redo cover the whole preset, screens included.
  await editor.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(editor.locator('[data-clock-tile="average_stack"]')).toHaveCount(1);
  await editor.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(editor.locator('[data-clock-tile="average_stack"]')).toHaveCount(0);
  await tabs.first().click();
  await expect(editor.locator('[data-clock-board]')).toHaveAttribute('data-clock-screen', 'main');

  await editor.getByRole('button', { name: 'Save Preset' }).click();
  const anyway = editor.getByRole('button', { name: 'Save Anyway' });
  if (await anyway.isVisible().catch(() => false)) await anyway.click();
  await expect(page.getByText('Preset Saved.')).toBeVisible();
  const body = state.saved.at(-1);
  const list = body.display_options.screens.list;
  expect(list.map((s: any) => [s.kind, s.name, s.trigger, s.seconds ?? null])).toEqual([
    ['main', 'Main Clock', 'rotation', 20], ['payouts', 'Prize Ladder', 'rotation', 15], ['break', 'Break', 'on_break', null]]);
  expect(list[2].layout.zones.left).toEqual(['color_up_notice', 'players_remaining']);
  // The Main Clock is still the default board, and the saved version keeps the screens.
  expect(body.display_options.layout).toBeUndefined();
  expect(body.display_options.layout_history[0].screens.list).toHaveLength(3);
  expect(normalizeClockDisplayOptions(body.display_options).screens).toEqual(body.display_options.screens);
});

test('every trigger switches a running clock without a reload, by the stated precedence', async ({ page, context, baseURL }) => {
  const { options, ids } = sixScreens();
  const state = await room(context, baseURL, options);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.install({ time: new Date('2026-12-13T20:00:00.000Z') });
  state.moment = 'before';
  await page.goto('/commander/tournaments/' + eventId + '/clock-display');
  await page.evaluate(() => { (window as any).__sameLoad = 'phase-4'; });
  await expect.poll(() => screenNow(page)).toBe(ids.pre_start);
  await expect(page.locator('[data-clock-tile="starts_in"]')).toBeVisible();

  state.moment = 'level';
  await refresh(page);
  // The Main Clock (30s) and Payouts (10s) take turns on the wall clock.
  const seen = new Set<string | null>();
  for (let i = 0; i < 9; i++) { seen.add(await screenNow(page)); await page.clock.runFor(5000); }
  expect([...seen].sort()).toEqual(['main', ids.payouts].sort());

  state.moment = 'break';
  await refresh(page);
  await expect.poll(() => screenNow(page)).toBe(ids.break);
  await expect(page.locator('[data-clock-tile="color_up_notice"]')).toContainText('25 Chips');

  state.moment = 'money';
  await refresh(page);
  await expect.poll(() => screenNow(page)).toBe(ids.custom);

  state.moment = 'final';
  await refresh(page);
  await expect.poll(() => screenNow(page)).toBe(ids.final_table);
  await expect(page.locator('[data-clock-tile="seat_map"]')).toContainText('1. Alex R.420,000');

  state.moment = 'level';
  await refresh(page);
  await page.clock.runFor(1000);
  await expect.poll(async () => ['main', ids.payouts].includes(await screenNow(page) || '')).toBe(true);
  expect(await page.evaluate(() => (window as any).__sameLoad)).toBe('phase-4');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
  await expect(page.locator('[data-tv-error-boundary]')).toHaveCount(0);
});

test('staff force a screen from the clock controls and return to automatic', async ({ page, context, baseURL }) => {
  const { options, ids } = sixScreens();
  const state = await room(context, baseURL, options);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.install({ time: new Date('2026-12-13T20:00:00.000Z') });
  await page.goto('/commander/tournaments/' + eventId + '/clock-display');
  await expect.poll(() => screenNow(page)).toMatch(/^(main|payouts-1)$/);
  await page.getByRole('timer', { name: 'Tournament Countdown' }).click();
  const controls = page.getByRole('group', { name: 'Preset Screens' });
  await expect(controls.getByRole('button')).toHaveText(['Automatic', 'Main Clock', 'Pre-Start Countdown', 'Payouts', 'Break', 'Final Table', 'Money Bubble Burst']);
  await expect(controls.getByRole('button', { name: 'Automatic' })).toHaveAttribute('aria-pressed', 'true');
  // One rotation only: the older Auto-Rotate key is not offered for a multi-screen preset.
  await expect(page.getByRole('button', { name: /^Auto-Rotate/ })).toHaveCount(0);
  await controls.getByRole('button', { name: 'Break', exact: true }).click();
  await expect.poll(() => screenNow(page)).toBe(ids.break);
  await expect(controls.getByRole('button', { name: 'Break', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // A forced screen stays through the rotation and a change of moment.
  await page.clock.runFor(45000);
  state.moment = 'final';
  await refresh(page);
  await page.clock.runFor(1000);
  expect(await screenNow(page)).toBe(ids.break);
  // The controls hide themselves after a while; a tap on the timer brings them back.
  if (!(await controls.isVisible())) await page.getByRole('timer', { name: 'Tournament Countdown' }).click();
  await controls.getByRole('button', { name: 'Automatic' }).click();
  await expect.poll(() => screenNow(page)).toBe(ids.final_table);
  state.moment = 'level';
  await refresh(page);
  await expect.poll(async () => ['main', ids.payouts].includes(await screenNow(page) || '')).toBe(true);
});

// Every frame and its words stay on the screen and inside their own frame, with the bevelled face.
async function expectBoardFits(page: Page, label: string) {
  const report = await page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    // The Next Level band belongs to the blinds frame and is checked inside it.
    return [...document.querySelectorAll('[data-clock-tile]:not([data-clock-tile="next_level"]), [data-clock-section]')].map(el => {
      const box = el.getBoundingClientRect();
      const leaves = [...el.querySelectorAll('h2, h3, strong, span, small, b')].filter(t => t.children.length === 0 && (t.textContent || '').trim() && !t.closest('[data-scrolling], [data-ticker-track]'));
      const outside = leaves.filter(t => {
        const range = document.createRange(); range.selectNodeContents(t);
        const r = range.getBoundingClientRect();
        return r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1);
      }).map(t => t.textContent);
      return { id: el.getAttribute('data-clock-tile') || el.getAttribute('data-clock-section'), onScreen: box.left >= -1 && box.top >= -1 && box.right <= vw + 1 && box.bottom <= vh + 1 && box.width > 0,
        outside, raised: el.hasAttribute('data-clock-section') || (getComputedStyle(el).boxShadow.includes('inset') && getComputedStyle(el).backgroundImage.includes('radial-gradient')) };
    });
  });
  // The timer and blinds frames at least (the approved default board tags no tiles).
  expect(report.length, label).toBeGreaterThanOrEqual(2);
  for (const item of report) {
    expect(item.onScreen, `${label}: ${item.id} on screen`).toBe(true);
    expect(item.outside, `${label}: ${item.id} words inside its frame`).toEqual([]);
    expect(item.raised, `${label}: ${item.id} bevelled frame and glow`).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), label + ' no overflow').toBe(true);
}

const MOMENT_OF: Record<string, Moment> = { before_start: 'before', on_break: 'break', final_table: 'final', in_money: 'money', rotation: 'level', manual: 'level' };

for (const template of CLOCK_STARTER_TEMPLATES) {
  test(`starter template ${template.name}: every screen fits at 1280x720 and 1920x1080 and passes the readability check`, async ({ page, context, baseURL }) => {
    test.setTimeout(180_000);
    const screens = clockScreenList(template.display_options);
    const state = await room(context, baseURL, {});
    const shots = (process.env.CLOCK_TEMPLATE_SHOTS || 'test-results/clock-templates');
    for (const screen of screens) {
      // The TV draws one screen exactly as its view: the Main Clock is the preset, another screen its own layout.
      const { screens: _all, ...view } = clockScreenView(template.display_options, screen.id);
      state.display = normalizeClockDisplayOptions(view);
      state.theme = template.theme;
      state.moment = MOMENT_OF[screen.trigger];
      for (const [width, height] of [[1280, 720], [1920, 1080]]) {
        await page.setViewportSize({ width, height });
        await page.goto('/commander/tournaments/' + eventId + '/clock-display');
        await expect(page.getByRole('timer', { name: 'Tournament Countdown' })).toBeVisible();
        await page.waitForTimeout(300);
        await expectBoardFits(page, `${template.name} ${screen.name} ${width}x${height}`);
        if (width === 1920) await page.screenshot({ path: `${shots}/${template.name.replace(/\W+/g, '-')}-${screen.id}.png` });
      }
    }

    // The readability check in the editor, at its default 65 inch TV from 20 feet, for every screen.
    state.display = {};
    state.theme = {};
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/commander/displays?filter=clock&advanced=1');
    const gallery = page.getByRole('region', { name: 'Preset Gallery' });
    await gallery.getByRole('button', { name: 'Starter Themes' }).click();
    const card = gallery.getByRole('button', { name: template.name, exact: true });
    await expect(card.locator('[data-clock-screen-count]')).toHaveAttribute('data-clock-screen-count', String(screens.length));
    await card.click();
    await gallery.getByRole('button', { name: 'Customize Preset' }).click();
    const editor = page.getByRole('region', { name: 'Preset Editor' });
    await editor.getByRole('group', { name: 'Preset Settings' }).getByRole('button', { name: 'Elements' }).click();
    const tabs = editor.getByRole('region', { name: 'Screens' }).getByRole('group', { name: 'Preset Screens' }).getByRole('button');
    await expect(tabs).toHaveCount(screens.length);
    for (let i = 0; i < screens.length; i++) {
      await tabs.nth(i).click();
      await expect(editor.locator('[data-clock-board]')).toHaveAttribute('data-clock-screen', screens[i].id);
      await expect(editor.locator('[data-readability-count]'), `${template.name} ${screens[i].name}`).toHaveAttribute('data-readability-count', '0');
    }
  });
}
