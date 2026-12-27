import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
// The fixture stores presets through the same validator the clock-presets API uses.
import { cloneClockLayout, convertClockLayoutToGrid, normalizeClockDisplayOptions, setClockLook, setClockTileOptions } from '../../src/lib/commander/clockLayout';

test.use({ serviceWorkers: 'block', video: 'off' });
const a = 'a0000000-0000-4000-8000-000000000001';
const b = 'b0000000-0000-4000-8000-000000000002';
const blinds = [
  { small_blind: 75, big_blind: 150, ante: 150, duration: 12 },
  { is_break: true, duration: 7, label: 'Color up' },
  { small_blind: 100, big_blind: 200, ante: 200, duration: 14 },
];
const events = [a, b].map((id, i) => ({ id, venue_id: 990001, name: ['Thursday Open', 'Night Flight'][i], status: 'running', blind_structure: blinds, settings: { clock_preset_id: 'navy' } }));

// Room TVs are Fire Sticks. A check-in without the TV's own credential counts only from one,
// so a page standing in for the TV identifies as Silk (a desktop browser is a staff preview).
const asFireStick = (page: Page) => page.addInitScript(() => {
  Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (Linux; Android 11; AFTMA08C15) AppleWebKit/537.36 (KHTML, like Gecko) Silk/130.4.1 like Chrome/130.0.6723.102 Safari/537.36' });
});

async function screens(context: BrowserContext, baseURL?: string, publicScreen = false) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic screen fixtures require a local server.');
  const device = { device_id: 'rail-tv', device_type: 'tv', device_name: 'Rail TV', venue_id: 990001, display_mode: 'clock', clock_tournament_id: a, reported_screen: 'clock', reported_tournament_id: b as string | null, reported_at: new Date().toISOString(), is_online: true, last_heartbeat: new Date().toISOString() };
  const observedEvents: string[] = [];
  const state = { eventStatus: 'running', publicResults: true, liveEvent: null as typeof events[number] | null, offline: false, feedUnavailable: false, floorUnavailable: false, status: 'running', seconds: 105, level: 0, breakEnd: null as string | null, presetId: 'navy', presetColor: '#86DAFF', presetTheme: {} as Record<string, string>, presetDisplay: {} as Record<string, any>, cycle: false, floor: { dealer_rotation_tables: [] as number[], table_breaks: [] as number[] } };
  const writes: string[] = [];
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ origin, publicScreen }) => {
    if (location.origin !== origin || publicScreen) return;
    const venue = { id: 990001, name: 'Screen Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'screen-fixture', role: 'owner', venue_id: venue.id, venue_name: venue.name, auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: Date.now(), expires_at: new Date(Date.now()+864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, status: 'active', tier: 'enterprise' }));
  }, {origin, publicScreen});
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    const headers = {'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,PATCH,POST,OPTIONS'};
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      if (state.offline) return route.abort('internetdisconnected');
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      let data: unknown = {};
      if (req.method() !== 'GET') writes.push(path);
      if (path === '/tournaments') data = { tournaments: events };
      const currentPreset = { id: state.presetId, name: 'Screen Theme', is_default: true, theme: { ...state.presetTheme, text: state.presetColor }, display_options: { screen_cycle_enabled: state.cycle, screen_cycle_interval: 5, ...state.presetDisplay } };
      if (path === '/clock-presets') {
        if (req.method() === 'PUT') {
          const body = req.postDataJSON();
          if (body.theme) {
            state.presetTheme = body.theme;
            state.presetColor = state.presetTheme.text;
          }
          if (body.display_options) state.presetDisplay = normalizeClockDisplayOptions(body.display_options);
          data = { ...currentPreset, theme: { ...state.presetTheme, text: state.presetColor }, display_options: { ...currentPreset.display_options, ...state.presetDisplay } };
        } else data = [currentPreset];
      }
      if (state.feedUnavailable && (path === '/displays' || path === '/displays/status')) {
        return route.fulfill({status:503, headers, json:{success:false}});
      }
      if (path === '/displays') data = { displays: [device] };
      if (path === '/displays/status') data = [device];
      if (path === '/settings') data = { venue_profile: { id: 990001, name: 'Screen Test Room' } };
      if (path === '/displays/live-clock') {
        expect(url.searchParams.get('venue_id')).toBe('990001');
        data = { venue_id:990001, venue_name:'Screen Test Room', venue_logo_url:'/fixture-venue-logo.svg', active_tournament: state.liveEvent };
      }
      if (path === '/displays/room-board' && url.searchParams.get('section') === 'floor') {
        if (publicScreen) return route.fulfill({status:401,headers,json:{success:false}});
        data = state.floor;
      }
      if (path === '/displays/rail-tv/config') {
        if (req.method() === 'PATCH') Object.assign(device, req.postDataJSON());
        data = { display: device };
      }
      if (path === '/displays/heartbeat') {
        const body = req.postDataJSON();
        if (body.screen === 'clock') observedEvents.push(body.tournament_id);
        Object.assign(device, { reported_tournament_id: body.tournament_id, reported_screen: body.screen, reported_at: new Date().toISOString() });
      }
      const event = events.find(t => path === '/tournaments/' + t.id || path === '/tournaments/' + t.id + '/floor-view');
      if (state.floorUnavailable && path.endsWith('/floor-view')) return route.fulfill({status:503, headers, json:{success:false}});
      if (publicScreen && path.endsWith('/floor-view')) return route.fulfill({status:403,headers,json:{success:false}});
      if (publicScreen && path === '/tournaments/' + b + '/clock' && url.searchParams.get('include')?.includes('preset')) {
        data = {tournament:{...events[1],venue_name:'Screen Test Room'},server_now_ms:Date.now(),clock:{isPaused:true,timeRemaining:43},
          currentBlind:{smallBlind:75,bigBlind:150,ante:150,duration:12},
          preset:{id:'navy',theme:{text:'#86DAFF'},display_options:{}}};
      }
      if (event) data = path.endsWith('/floor-view') ? {
        server_now_ms: Date.now(), tournament: { ...event, public_results: state.publicResults, status: event.id === a ? state.eventStatus : event.status, settings: { clock_preset_id: state.presetId } },
        ...(url.searchParams.get('include')?.split(',').includes('preset') ? { preset: currentPreset } : {}),
        clock: { current_level: state.level, current_blinds: blinds[state.level], next_blinds: blinds[state.level+1], clock_state: { status: state.status, remaining_seconds: state.seconds } },
        alerts: { on_break: Boolean(state.breakEnd), break_ends_at: state.breakEnd }, stats: {},
      } : { tournament: event };
      return route.fulfill({ headers, json: { success:true, data } });
    }
    if (url.pathname === '/fixture-venue-logo.svg') return route.fulfill({ contentType:'image/svg+xml', body:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="blue"/></svg>' });
    if (url.origin !== origin) return route.fulfill({ headers, json: [] });
    return route.continue();
  });
  return { device, state, writes, observedEvents };
}

for (const contrast of ['standard', 'high']) test(`the light clock for slow TVs keeps every title readable (${contrast} contrast)`, async ({ page, context, baseURL }) => {
  const { state } = await screens(context, baseURL);
  if (contrast === 'high') state.presetDisplay = normalizeClockDisplayOptions({ layout: setClockLook(cloneClockLayout(), { contrast: 'high' }) });
  await asFireStick(page);
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto('/commander/tournaments/' + a + '/clock-display?venue_id=990001');
  await expect(page.getByRole('timer').first()).toBeVisible();
  // Only the light switch changes between the two readings, so a title that loses its band or its words shows here.
  const faces = (lite: boolean) => page.evaluate((on) => {
    if (on) document.documentElement.dataset.tvLite = '1'; else delete document.documentElement.dataset.tvLite;
    const board = document.querySelector('[class*="TournamentClockBoard_main"]')!.parentElement!;
    return [...board.querySelectorAll('h2, [class*="_compact"] > span, [class*="_progress"] span')].map((el) => {
      const style = getComputedStyle(el);
      return { text: el.textContent, face: style.backgroundImage, base: style.backgroundColor, color: style.color };
    });
  }, lite);
  const full = await faces(false);
  expect(full.filter((f) => f.face.includes('gradient')).length).toBeGreaterThan(3);
  expect(await faces(true)).toEqual(full);
});

for (const paired of [true, false]) test(`the chip leaders scroll ${paired ? 'full first and last names on a paired TV' : 'aliases on an unpaired screen'}`, async ({ page, context, baseURL }) => {
  const { device } = await screens(context, baseURL, true);
  device.clock_tournament_id = b;
  if (paired) await context.addInitScript(() => localStorage.setItem('commander_tv_credential_v1', JSON.stringify({
    active: 'rail-tv', byId: { 'rail-tv': { token: 'paired-tv-token', source: 'tv_pair', device_id: 'rail-tv', venue_id: '990001', expires_at: null } } })));
  // The server's rule (clockCallerSeesFullNames): the room's own device credential earns full names.
  await page.route('**/tournaments/' + b + '/clock?*', route => {
    const full = route.request().headers()['x-device-credential'] === 'paired-tv-token';
    const names = full ? ['Maximiliano Featherstonehaugh', 'Naomi Walsh', 'Lucas Rivera'] : ['Maximiliano F.', 'Naomi W.', 'Lucas R.'];
    return route.fulfill({ json: { success: true, data: { tournament: { ...events[1], venue_name: 'Screen Test Room' }, server_now_ms: Date.now(),
      clock: { isPaused: true, timeRemaining: 43 }, currentBlind: { smallBlind: 75, bigBlind: 150, ante: 150, duration: 12 },
      preset: { id: 'navy', theme: { text: '#86DAFF' }, display_options: {} },
      chips: { players: names.map((player_name, i) => ({ player_name, chips: 85200 - i * 1000 })) } } } });
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/commander/tournaments/' + b + '/clock-display?venue_id=990001&device_id=rail-tv');
  const first = page.locator('[data-clock-ticker="x"] strong').first();
  await expect(first).toHaveText(paired ? 'Maximiliano Featherstonehaugh' : 'Maximiliano F.');
  // The whole name is drawn: nothing clips or ellipsizes it.
  expect(await first.evaluate(el => el.scrollWidth <= el.clientWidth + 1 || getComputedStyle(el).overflow === 'visible')).toBe(true);
});

test('a Fire TV that measures itself slow still scrolls both lists without page jumps', async ({ page, context, baseURL }) => {
  test.setTimeout(90000);
  await asFireStick(page);
  await page.addInitScript(() => {
    // The state an earlier version saved on the TV, plus a TV that really is slow.
    sessionStorage.setItem('commander_tv_paged_motion', '1');
    window.requestAnimationFrame = (cb) => window.setTimeout(() => cb(performance.now()), 300) as unknown as number;
  });
  await page.setViewportSize({ width: 960, height: 540 });
  await screens(context, baseURL);
  await page.route('**/tournaments/' + a + '/floor-view?*', route => route.fulfill({ json: { success: true, data: {
    tournament: { ...events[0], payout_structure: Array.from({ length: 30 }, (_, i) => ({ place: i + 1, amount: 1000 - i * 20 })) },
    clock: { current_level: 0, current_blinds: blinds[0], next_blinds: blinds[1], clock_state: { status: 'running', remaining_seconds: 700 } },
    stats: { total_entries: 128, players_remaining: 64, total_chips: 1920000, prize_pool: 10000,
      player_stacks: Array.from({ length: 12 }, (_, i) => ({ name: 'Stack ' + (i + 1), chips: 100000 - i * 1000 })) }, alerts: {}, tables: [] } } }));
  await page.goto('/commander/tournaments/' + a + '/clock-display?venue_id=990001');
  await expect(page.locator('html')).toHaveAttribute('data-tv-lite', '1', { timeout: 45000 });
  await expect(page.locator('[data-tv-stage-canvas="scaled"]')).toHaveCSS('will-change', 'auto');
  for (const axis of ['x', 'y']) {
    const steps = await page.locator(`[data-clock-ticker="${axis}"] > div`).evaluate(async (track, along) => {
      const [motion] = track.getAnimations();
      // Away from the payouts' pause at each end.
      if (along === 'y') motion.currentTime = 6000;
      const at = () => { const m = new DOMMatrix(getComputedStyle(track).transform); return along === 'x' ? m.e : m.f; };
      const seen = [at()];
      for (let i = 0; i < 12; i += 1) { await new Promise((r) => setTimeout(r, 150)); seen.push(at()); }
      return seen.slice(1).map((v, i) => seen[i] - v);
    }, axis);
    // Every look finds it a little further on: never still, never a jump of a whole page.
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(Math.max(...steps)).toBeLessThan(60);
  }
});

test('the chip leader strip scrolls on a TV that measured itself slow; it never stands in fixed positions', async ({ page, context, baseURL }) => {
  await screens(context, baseURL);
  await asFireStick(page);
  await page.addInitScript(() => sessionStorage.setItem('commander_tv_paged_motion', '1'));
  await page.route('**/tournaments/' + a + '/floor-view?*', route => route.fulfill({ json: { success: true, data: {
    tournament: events[0],
    clock: { current_level: 0, current_blinds: blinds[0], next_blinds: blinds[1], clock_state: { status: 'paused', remaining_seconds: 900 } },
    stats: { total_entries: 14, players_remaining: 14, total_chips: 211400, prize_pool: 980,
      player_stacks: ['Naomi Walsh', 'Nathan Webb', 'Lucas Rivera'].map((name, i) => ({ name, chips: 85200 - i * 1000 })) }, alerts: {}, tables: [],
  } } }));
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto('/commander/tournaments/' + a + '/clock-display?venue_id=990001');
  const strip = page.getByLabel('Chip Leader List', { exact: true });
  await expect(strip).toHaveAttribute('data-scrolling', 'true');
  await expect(strip).not.toHaveAttribute('data-paged', 'true');
  const left = () => strip.evaluate((el) => el.firstElementChild!.getBoundingClientRect().left);
  const before = await left();
  await page.waitForTimeout(1500);
  expect(before - await left()).toBeGreaterThan(20);
});

test('premium clock keeps translated labels after the material and bilingual integration', async ({ page, context, baseURL }) => {
  await screens(context, baseURL);
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto('/commander/tournaments/' + a + '/clock-display?venue_id=990001&bilingual=es');
  await expect(page.getByRole('heading', { name: 'Ciegas Actuales', exact: true })).toBeVisible();
  await expect(page.getByText('Entradas Totales', { exact: true })).toBeVisible();
  await expect(page.getByText('Jugadores Restantes', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Top 10 Lideres En Fichas' })).toBeVisible();
  await expect(page.getByRole('timer')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('director controls share the right header column without moving the venue or tournament title', async ({ page, context, baseURL }) => {
  const { writes } = await screens(context, baseURL);
  await page.setViewportSize({ width: 960, height: 540 });
  await page.goto('/commander/tournaments/' + a + '/clock-display?venue_id=990001');
  const title = page.getByRole('heading', { name: 'Thursday Open', exact: true });
  const header = page.locator('header').filter({ has: title });
  const logo = header.getByRole('img', { name: 'Screen Test Room Logo' });
  const pause = header.getByRole('button', { name: 'Pause Clock', exact: true });
  const label = header.getByText('Tournament Clock', { exact: true });
  await expect(logo).toBeVisible();
  await expect(pause).toBeVisible();
  await expect(label).toBeVisible();
  const box = (locator: typeof title) => locator.boundingBox().then(result => {
    if (!result) throw new Error('Expected a visible clock header element');
    return result;
  });
  const [headerBox, titleBox, logoBox, pauseBox, labelBox] = await Promise.all([header, title, logo, pause, label].map(box));
  expect(logoBox.x).toBeLessThan(titleBox.x);
  expect(Math.abs(titleBox.x + titleBox.width / 2 - (headerBox.x + headerBox.width / 2))).toBeLessThan(2);
  expect(pauseBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width);
  expect(labelBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width);
  expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(headerBox.x + headerBox.width);

  await page.goto('/commander/tournaments/' + a + '/clock-display?device_id=rail-tv&venue_id=990001');
  await expect(page.getByRole('timer')).toBeVisible();
  await expect(page.locator('[data-clock-staff-controls]')).toHaveCount(0);
  expect(writes.filter(path => path.endsWith('/clock'))).toEqual([]);
});

test('a selected event and saved preset render the level and scheduled break without clock writes', async ({ page, context, baseURL }) => {
  const { writes } = await screens(context, baseURL);
  await page.goto('/commander/clock-setup');
  await expect(page).toHaveURL(/\/commander\/displays\?filter=clock$/);
  const panel = page.getByRole('region', { name: 'Clock Preview' });
  await panel.getByRole('combobox', {name:'Event', exact:true}).selectOption(b);
  for (const scene of ['level','break']) {
    await panel.getByRole('combobox', {name:'Preview', exact:true}).selectOption(scene);
    const opened = context.waitForEvent('page');
    await panel.getByRole('button', {name:'Preview Clock'}).click();
    const clock = await opened;
    await expect(clock).toHaveURL(new RegExp(b + '.*preset=navy'));
    expect(new URL(clock.url()).searchParams.get('venue_id')).toBe('990001');
    await expect(clock.getByRole('img', {name:'Screen Test Room Logo'})).toBeVisible();
    await expect(clock.getByText('Screen Test Room', {exact:true})).toBeVisible();
    await expect(clock.getByText('Night Flight · Preview', {exact:true})).toBeVisible();
    if (scene === 'level') {
      await expect(clock.getByText('75 / 150', {exact:true})).toBeVisible();
      await expect(clock.getByText(/Big Blind Ante 150/).first()).toBeVisible();
      await expect(clock.getByText(/Break \(7 Min\)/)).toBeVisible();
    } else {
      await expect(clock.getByText('BREAK', {exact:true})).toBeVisible();
      await expect(clock.getByText(/^(7:00|6:5\d)$/)).toBeVisible();
    }
    await expect(clock.getByText(/^(12:00|11:5\d|7:00|6:5\d)$/).first()).toHaveCSS('color', 'rgb(16, 84, 174)');
    await clock.close();
  }
  expect(writes.filter(p => p.endsWith('/clock') || p.includes('/displays/heartbeat'))).toEqual([]);
});

test('legacy rehearsal deep links recover branding from the authoritative tournament room', async ({ page, context, baseURL }) => {
  const { writes } = await screens(context, baseURL);
  await page.goto('/commander/tournaments/' + b + '/clock-display?preview=1&muted=1&scene=level');
  await expect(page.getByText('Night Flight · Preview', {exact:true})).toBeVisible();
  await expect(page.getByRole('img', {name:'Screen Test Room Logo'})).toBeVisible();
  await expect(page.getByText('Screen Test Room', {exact:true})).toBeVisible();
  expect(writes.filter(p => p.endsWith('/clock') || p.includes('/displays/heartbeat'))).toEqual([]);
});

test('a paired TV reports the rendered event and recovers pause, resume and break after a disconnect', async ({ page, context, baseURL }) => {
  const { device, state, writes, observedEvents } = await screens(context, baseURL);
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const card = page.getByRole('region', {name:'Paired Clock Screens'});
  await expect(card.getByText(/TV Is Showing A Different Event/)).toBeVisible();
  await expect(card.getByText(/Last Reported Screen: Night Flight/)).toBeVisible();
  const reportedAt = device.reported_at;
  device.reported_at = new Date(Date.now() - 130000).toISOString();
  await page.reload();
  await expect(card.getByText(/Screen Report Is Stale/)).toBeVisible();
  state.feedUnavailable = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(card.getByRole('alert')).toContainText('Screen Status Unavailable');
  await expect(card.getByText(/Last Successful Update/)).toBeVisible();
  await expect(card.getByText(/Event Could Not Be Verified/)).toBeVisible();
  state.feedUnavailable = false;
  device.reported_at = reportedAt;
  await card.getByRole('button', {name:'Retry Status'}).click();
  await expect(card.getByText(/TV Is Showing A Different Event/)).toBeVisible();
  await card.getByLabel('Assigned Event For Rail TV').selectOption(b);
  await expect.poll(() => device.clock_tournament_id).toBe(b);
  const tv = await context.newPage();
  await asFireStick(tv);
  await tv.goto('/commander/tournaments/' + a + '/clock-display?device_id=rail-tv&venue_id=990001');
  await expect(tv).toHaveURL(new RegExp(b + '/clock-display'));
  await expect(tv.getByText('Night Flight', {exact:true})).toBeVisible();
  await expect.poll(() => observedEvents).toContain(b);
  await page.reload();
  await expect(card.getByText(/Showing Assigned Event/)).toBeVisible();
  state.offline = true;
  await context.setOffline(true);
  await expect(tv.getByText(/Connection Interrupted.*Last Confirmed/)).toBeVisible();
  const countdown = tv.getByRole('timer', {name:'Tournament Countdown'});
  await expect(countdown).toHaveText('1:45');
  // Advance the kiosk clock while disconnected. A live extrapolation would now be 1:40.
  await tv.clock.install();
  await tv.clock.fastForward(5000);
  await expect(countdown).toHaveText('1:45');
  Object.assign(state, {status:'paused',seconds:43,level:2});
  state.offline = false;
  await context.setOffline(false);
  await expect(tv.getByText('PAUSED',{exact:true})).toBeVisible();
  await expect(tv.getByText('0:43',{exact:true})).toBeVisible();
  // The blinds panel itself: the level reached while offline also plays its Level Up moment once (2026-12-14).
  await expect(tv.getByLabel('Clock And Current Blinds').getByText('100 / 200',{exact:true})).toBeVisible();
  await tv.reload();
  await expect(tv.getByText('0:43',{exact:true})).toBeVisible();
  state.offline = true;
  await context.setOffline(true);
  Object.assign(state, {status:'running',seconds:83});
  state.offline = false;
  await context.setOffline(false);
  await expect(tv.getByText('PAUSED',{exact:true})).toHaveCount(0);
  await expect(tv.getByText(/^1:2[0-3]$/)).toBeVisible();
  state.offline = true;
  await context.setOffline(true);
  Object.assign(state, {status:'paused',seconds:35,breakEnd:new Date(Date.now()+79000).toISOString()});
  state.offline = false;
  await context.setOffline(false);
  await expect(tv.getByText(/BREAK - PLAY RESUMES IN/)).toBeVisible();
  await expect(tv.getByText(/^1:1\d$/)).toBeVisible();
  await tv.reload();
  await expect(tv.getByText(/BREAK - PLAY RESUMES IN/)).toBeVisible();
  expect(writes.filter(p => p.endsWith('/clock'))).toEqual([]);
});

test('an unauthenticated wall clock renders the assigned public preset from the event clock response', async ({page,context,baseURL}) => {
  const { writes } = await screens(context, baseURL, true);
  await page.goto('/commander/tournaments/' + b + '/clock-display');
  await expect(page.getByText('Night Flight',{exact:true})).toBeVisible();
  await expect(page.getByText('Screen Test Room',{exact:true})).toBeVisible();
  const timer = page.getByRole('timer', {name:'Tournament Countdown'});
  await expect(timer).toHaveText('0:43');
  await expect(timer).toHaveCSS('color','rgb(16, 84, 174)');
  expect(writes.filter(path => path.endsWith('/clock'))).toEqual([]);
});

test('reload during a clock service outage recovers only the last confirmed event', async ({page,context,baseURL}) => {
  const {state} = await screens(context, baseURL);
  const path = (eventId:string) => '/commander/tournaments/' + eventId + '/clock-display';
  await page.goto(path(b));
  await expect(page.getByText('Night Flight',{exact:true})).toBeVisible();
  state.offline = true;
  await page.reload();
  await expect(page.getByText(/Night Flight · Last Confirmed/)).toBeVisible();
  await expect(page.getByRole('timer',{name:'Last Confirmed Countdown'})).toHaveText('1:45');
  await page.goto(path(a));
  await expect(page.getByText('Clock Display Unavailable')).toBeVisible();
  await expect(page.getByText(/Night Flight/)).toHaveCount(0);
  state.offline = false;
  await page.getByRole('button', {name:'Try Again'}).click();
  await expect(page.getByText('Thursday Open',{exact:true})).toBeVisible();
});

test('changing the assigned preset in place updates an already open staff clock', async ({page,context,baseURL}) => {
  const {state} = await screens(context, baseURL);
  await page.goto('/commander/tournaments/' + a + '/clock-display');
  const countdown = page.getByRole('timer', {name:'Tournament Countdown'});
  await expect(countdown).toHaveCSS('color','rgb(16, 84, 174)');
  state.presetColor = '#FFFFFF';
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(countdown).toHaveCSS('color','rgb(255, 255, 255)');
});

test('turning off preset rotation returns an already rotating screen to the clock', async ({page,context,baseURL}) => {
  const {state} = await screens(context, baseURL);
  state.cycle = true;
  await page.clock.install();
  await page.goto('/commander/tournaments/' + a + '/clock-display');
  const countdown = page.getByRole('timer', {name:'Tournament Countdown'});
  await expect(countdown).toHaveCSS('color','rgb(16, 84, 174)');
  await page.clock.runFor(5100);
  await expect(countdown).toHaveCount(0);
  state.presetId = 'silver';
  state.presetColor = '#FFFFFF';
  state.cycle = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(countdown).toHaveCSS('color','rgb(255, 255, 255)');
  await page.clock.runFor(5100);
  await expect(countdown).toBeVisible();
});

test('a cold paired clock automatically recovers after the clock feed returns', async ({page,context,baseURL}) => {
  const {state, observedEvents, writes} = await screens(context, baseURL);
  await asFireStick(page);
  state.floorUnavailable = true;
  await page.goto('/commander/tournaments/' + a + '/clock-display?device_id=rail-tv&venue_id=990001');
  await expect(page.getByText('Clock Display Unavailable')).toBeVisible();
  expect(observedEvents).toEqual([]);
  state.floorUnavailable = false;
  await expect(page.getByRole('timer', {name:'Tournament Countdown'})).toBeVisible();
  await expect.poll(() => observedEvents).toContain(a);
  expect(writes.filter(path => path.endsWith('/clock'))).toEqual([]);
});

test('TD clock mirror fits the whole broadcast board at phone and desktop widths', async ({ page, context, baseURL }) => {
  const { writes } = await screens(context, baseURL);
  await page.goto('/commander/td/' + a + '/clock');
  const mirror = page.getByTitle('Clock Mirror');
  const countdown = page.frameLocator('iframe[title="Clock Mirror"]').getByRole('timer', { name: 'Tournament Countdown' });
  await expect(countdown).toBeVisible();
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await expect.poll(() => mirror.evaluate(frame => {
      const bounds = frame.getBoundingClientRect(), parent = frame.parentElement!.getBoundingClientRect();
      return bounds.width > 0 && bounds.left >= parent.left - 1 && bounds.right <= parent.right + 1 &&
        bounds.top >= parent.top - 1 && bounds.bottom <= parent.bottom + 1;
    })).toBe(true);
    expect(await countdown.evaluate(timer => {
      const r = timer.getBoundingClientRect();
      return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1;
    })).toBe(true);
  }
  expect(writes.filter(path => path.endsWith('/clock') || path.includes('/displays/heartbeat'))).toEqual([]);
});

test('the room clock shows dealer rotation and table breaks along its bottom edge, and only for a staff screen', async ({ page, context, baseURL }) => {
  const { state } = await screens(context, baseURL);
  state.floor = { dealer_rotation_tables: [3, 5], table_breaks: [2] };
  await page.goto('/commander/tournaments/' + b + '/clock-display?venue_id=990001');
  await expect(page.getByText('Night Flight', { exact: true })).toBeVisible();
  const strip = page.getByRole('complementary', { name: 'Dealer Rotation And Table Breaks' });
  await expect(strip).toContainText('Dealer Rotation · T3, T5');
  await expect(strip).toContainText('Table Break · T2');
  state.floor = { dealer_rotation_tables: [], table_breaks: [] };
  await page.reload();
  await expect(page.getByText('Night Flight', { exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Dealer Rotation And Table Breaks' })).toHaveCount(0);
});

for (const size of [{width:1920,height:1080},{width:1280,height:720}]) {
  test('premium clock proportions, payouts and top-ten ticker at '+size.width, async ({page,context,baseURL}) => {
    await page.setViewportSize(size);
    await screens(context,baseURL);
    await page.route('**/tournaments/'+a+'/floor-view?*', route => route.fulfill({json:{success:true,data:{
      tournament:{...events[0],payout_structure:Array.from({length:30},(_,i)=>({place:i+1,amount:1000-i*20}))},
      clock:{current_level:0,current_blinds:blinds[0],next_blinds:blinds[1],clock_state:{status:'paused',remaining_seconds:900}},
      stats:{total_entries:128,players_remaining:64,total_chips:1920000,prize_pool:10000,
        player_stacks:Array.from({length:12},(_,i)=>({name:'Stack '+(i+1),chips:100000-i*1000}))},alerts:{},tables:[]
    }}}));
    await page.goto('/commander/tournaments/'+a+'/clock-display');
    const board=page.locator('[data-clock-board="premium"]');
    await expect(board).toBeVisible();
    const timer=await page.locator('[data-clock-section="timer"]').boundingBox();
    const blind=await page.locator('[data-clock-section="blinds"]').boundingBox();
    expect(timer!.height/(timer!.height+blind!.height)).toBeCloseTo(.66,1);
    const stats=page.getByRole('complementary',{name:'Tournament Statistics'});
    await expect(stats).toContainText('Total Entries128Players Remaining64Average Stack30,000Chips In Play1,920,000');
    await expect(stats.getByText('Rebuys',{exact:true})).toHaveCount(0);
    const payouts=page.getByRole('region',{name:'Remaining Payouts'});
    await expect(payouts.locator('[data-scrolling="true"]')).toHaveCount(1);
    const leaders=page.getByRole('region',{name:'Top 10 Chip Leaders'});
    const heading=leaders.getByRole('heading',{name:'Top 10 Chip Leaders'});
    await expect(heading).toHaveCSS('clip-path', 'none');
    await expect(heading).toHaveCSS('border-right-style', 'solid');
    const topTen=await heading.locator('small').boundingBox();
    const chipLeaders=await heading.locator('span').boundingBox();
    expect(topTen!.y + topTen!.height).toBeLessThanOrEqual(chipLeaders!.y);
    expect(Math.abs(topTen!.x + topTen!.width / 2 - chipLeaders!.x - chipLeaders!.width / 2)).toBeLessThan(1);
    for (const entry of ['Stack 1','100,000']) {
      const typography=await leaders.getByText(entry,{exact:true}).first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
      expect(typography).toBeGreaterThanOrEqual(size.width * .019);
    }
    const prize = page.getByText('Prize Pool', { exact: true });
    await expect(prize).toBeVisible();
    const centering = await prize.evaluate(label => {
      const frame = label.parentElement!.getBoundingClientRect();
      const value = label.nextElementSibling!;
      const text = document.createRange();
      text.selectNodeContents(value);
      const amount = text.getBoundingClientRect();
      return {
        offset: Math.abs((frame.left + frame.right - amount.left - amount.right) / 2),
        fits: amount.left >= frame.left && amount.right <= frame.right,
      };
    });
    expect(centering.offset).toBeLessThan(2);
    expect(centering.fits).toBe(true);
    await expect(leaders.getByText('Stack 10',{exact:true}).first()).toBeAttached();
    await expect(leaders.getByText('Stack 11',{exact:true})).toHaveCount(0);
    const footer=await page.locator('[data-tv-bottom-bar]').boundingBox();
    expect(footer!.y+footer!.height).toBeLessThanOrEqual(size.height+1);
    await page.screenshot({path:'test-results/premium-clock-'+size.width+'.png'});
  });
}

for (const width of [960, 1920]) {
  test('premium clock chrome, raised materials and readable type at ' + width, async ({page,context,baseURL}) => {
    await page.setViewportSize({width,height:width * 9 / 16});
    await page.clock.setFixedTime(new Date('2026-12-13T07:40:00Z'));
    const { state } = await screens(context,baseURL);
    await page.route('**/displays/live-clock?*', route => route.fulfill({json:{success:true,data:{venue_id:990001,venue_name:'Club JAQK',venue_logo_url:'/fixture-jaqk-logo.png'}}}));
    state.presetTheme = {background:'#10264A',accent:'#1054AE'};
    state.presetColor = '#FFFFFF';
    await page.route('**/fixture-jaqk-logo.png', route => route.fulfill(process.env.CLOCK_MATERIAL_LOGO ? {path:process.env.CLOCK_MATERIAL_LOGO,contentType:'image/png'} : {body:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><path d="M20 2L4 22Q0 34 16 32L12 39H28L24 32Q40 34 36 22Z" fill="silver"/></svg>',contentType:'image/svg+xml'}));
    await page.route('**/tournaments/'+a+'/floor-view?*', route => route.fulfill({json:{success:true,data:{
      tournament:{...events[0],name:'10PM Late Night Hyper NLH',venue_name:'Club JAQK',starting_chips:12000,late_registration_levels:6,blind_structure:Array.from({length:10},()=>({small_blind:5000,big_blind:10000,ante:10000,duration:10}))},server_now_ms:Date.now(),
      preset:{id:'navy',theme:{background:'#10264A',text:'#FFFFFF',accent:'#1054AE'},display_options:{}},
      clock:{current_level:9,current_blinds:{small_blind:5000,big_blind:10000,ante:10000},clock_state:{status:'running',remaining_seconds:386}},
      stats:{late_reg_open:false,total_entries:17,players_remaining:17,total_chips:204000,average_stack:12000,prize_pool:850,
        payouts:[{place:1,amount:425},{place:2,amount:255},{place:3,amount:170}],
        player_stacks:[{name:'Alexander C.',chips:12000},{name:'Test C.',chips:12000},{name:'Dylan E.',chips:12000}]},alerts:{},tables:[]
    }}}));
    state.floor={dealer_rotation_tables:[1,2,3,4,5],table_breaks:[]};
    await page.goto('/commander/tournaments/'+a+'/clock-display?venue_id=990001');
    const board=page.locator('[data-clock-board="premium"]');
    await expect(board).toBeVisible();
    await expect(page.getByRole('timer')).toContainText('6:26');
    await expect(page.getByRole('complementary',{name:'Tournament Statistics'})).toContainText('Average Stack12,000Chips In Play204,000');
    await expect(page.getByText('Late Reg Closed',{exact:true})).toBeVisible();
    await expect(page.getByText('Big Blind Ante 10,000',{exact:true})).toBeVisible();
    await expect(page.getByRole('complementary',{name:'Dealer Rotation And Table Breaks'})).toContainText('T1, T2, T3, T4, T5');
    await page.keyboard.press('Enter'); // Accept only the local fixture fullscreen prompt before the screenshot.
    await page.screenshot({path:(process.env.CLOCK_MATERIAL_SHOTS || 'test-results')+'/clock-material-'+width+'.png'});
    const material=await board.evaluate(el=>{
      const frame=el.parentElement!, timer=el.querySelector('[data-clock-section="timer"]')!, stat=el.querySelector('aside > div')!;
      const heading=timer.firstElementChild!;
      return {rim:getComputedStyle(frame).borderImageSource,well:getComputedStyle(stat).backgroundImage,
        shadow:getComputedStyle(stat).boxShadow,badge:getComputedStyle(heading).clipPath,
        timerFont:parseFloat(getComputedStyle(timer.querySelector('[role="timer"]')!).fontSize),
        targetTimerFont:parseFloat(getComputedStyle(timer.querySelector('[role="timer"]')!.parentElement!).fontSize),
        timerAvailableHeight:parseFloat(getComputedStyle(timer.querySelector('[role="timer"]')!.parentElement!).height),
        width:frame.clientWidth,bg:getComputedStyle(frame).getPropertyValue('--clock-bg').trim()};
    });
    expect(material.rim).toContain('gradient');
    expect(material.well).toContain('gradient');
    expect(material.shadow.match(/inset/g)?.length).toBeGreaterThanOrEqual(2);
    expect(material.badge).toContain('polygon');
    expect(material.targetTimerFont/material.width).toBeGreaterThan(.18);
    expect(material.timerFont, 'Countdown retains the approved width target and caps only to its actual available height').toBeCloseTo(Math.min(material.targetTimerFont, material.timerAvailableHeight), 0);
    expect(material.bg).toBe('#10264A'); // Explicit saved palette remains authoritative.
    const clipped=await board.evaluate(el=>Array.from(el.querySelectorAll('aside > div > strong, [role="timer"], [data-clock-section="blinds"] > strong')).filter(child=>{
      const a=child.getBoundingClientRect(),b=child.parentElement!.getBoundingClientRect();
      return a.left<b.left-1 || a.right>b.right+1 || a.top<b.top-1 || a.bottom>b.bottom+1;
    }).map(el=>el.textContent));
    expect(clipped).toEqual([]);
    const timer=await page.locator('[data-clock-section="timer"]').boundingBox();
    const blinds=await page.locator('[data-clock-section="blinds"]').boundingBox();
    expect(timer!.height/(timer!.height+blinds!.height)).toBeCloseTo(.66,1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  });
}

test('reference clock shows the approved sample with large payouts', async ({page,context,baseURL}) => {
  await page.setViewportSize({width:1920,height:1080});
  await page.clock.setFixedTime(new Date('2026-12-13T07:40:00Z'));
  const {state} = await screens(context,baseURL);
  state.presetTheme = {background:'#10264A',accent:'#1054AE'};
  state.floor = {dealer_rotation_tables:[1,2,3,4,5],table_breaks:[]};
  await page.route('**/displays/live-clock?*', route => route.fulfill({json:{success:true,data:{venue_id:990001,venue_name:'Club JAQK',venue_logo_url:process.env.CLOCK_MATERIAL_LOGO ? '/fixture-reference-logo.png' : undefined}}}));
  if(process.env.CLOCK_MATERIAL_LOGO) {
    await page.route('**/fixture-reference-logo.png', route => route.fulfill({path:process.env.CLOCK_MATERIAL_LOGO,contentType:'image/png'}));
  }
  await page.route('**/tournaments/'+a+'/floor-view?*', route => route.fulfill({json:{success:true,data:{
    tournament:{...events[0],name:'6PM REBUY SPECIAL NLH',status:'registration',venue_name:'Club JAQK',starting_chips:15000,late_registration_levels:6,blind_structure:[
      {small_blind:100,big_blind:200,ante:200,duration:16},
      {small_blind:150,big_blind:300,ante:300,duration:16},
    ]},server_now_ms:Date.now(),
    preset:{id:'navy',theme:{background:'#10264A',text:'#FFFFFF',accent:'#1054AE'},display_options:{}},
    clock:{current_level:0,current_blinds:{small_blind:100,big_blind:200,ante:200},next_blinds:{small_blind:150,big_blind:300,ante:300},clock_state:{status:'paused',remaining_seconds:900,next_break_seconds:3600}},
    stats:{late_reg_open:true,total_entries:13,players_remaining:13,total_chips:195000,average_stack:15000,prize_pool:2000,
      payouts:[600,400,300,220,160,120,90,60,30,20].map((amount,index)=>({place:index+1,amount})),
      player_stacks:['Bishop Nightingale','Mace Huntington','Mustafa Celikoglu','Beatrice Lockwood'].map(name=>({name,chips:15000}))},alerts:{},tables:[]
  }}}));
  await page.goto('/commander/tournaments/'+a+'/clock-display?venue_id=990001');
  const title=page.getByRole('heading',{name:'6PM REBUY SPECIAL NLH',exact:true});
  await expect(title).toBeVisible();
  const titleOffset=await title.evaluate(el=>{
    const title=el.getBoundingClientRect();
    const header=el.parentElement!.getBoundingClientRect();
    return Math.abs((title.left+title.right-header.left-header.right)/2);
  });
  expect(titleOffset,'The event title is centered across the entire board').toBeLessThan(2);
  const countdown=page.getByRole('timer');
  await expect(countdown).toHaveText('15:00');
  const textFits=await countdown.evaluate(el=>{
    const text=document.createRange();
    text.selectNodeContents(el);
    const ink=text.getBoundingClientRect();
    const slot=el.parentElement!.getBoundingClientRect();
    return ink.left>=slot.left-1 && ink.right<=slot.right+1;
  });
  expect(textFits,'The full five-character countdown must fit inside its panel').toBe(true);
  await expect(page.getByRole('heading',{name:'Next Level',exact:true})).toBeVisible();
  const registration=page.getByText('Registration Open',{exact:true});
  await expect(registration).toHaveCSS('background-image',/rgb\(3, 81, 240\).*rgb\(1, 38, 168\)/);
  const board=page.locator('[data-clock-board="premium"]');
  await expect(board.getByRole('heading',{name:'Payouts',exact:true}))
    .toHaveCSS('background-image',/rgb\(1, 67, 185\).*rgb\(0, 36, 105\)/);
  await expect(page.getByRole('region',{name:'Top 10 Chip Leaders'}).getByRole('heading'))
    .toHaveCSS('background-image',/rgb\(1, 67, 185\).*rgb\(0, 36, 105\)/);
  // Seven large rows; the last three scroll into view (owner ruling 2026-12-22: the payouts were too small to read).
  const payouts=page.getByLabel('Payout List',{exact:true});
  await expect(payouts).toHaveAttribute('data-scrolling','true');
  const rows=await payouts.evaluate(el=>{
    const view=el.getBoundingClientRect();
    return [...el.querySelectorAll('[class*="payoutRow"]')].map(row=>{
      const box=row.getBoundingClientRect();
      return {height:box.height,size:parseFloat(getComputedStyle(row).fontSize),wide:row.scrollWidth-row.clientWidth,shown:box.top>=view.top-1&&box.bottom<=view.bottom+1};
    });
  });
  expect(rows).toHaveLength(20); // one full duplicate for seamless travel
  await expect(payouts.locator('[aria-hidden="true"] [class*="payoutRow"]')).toHaveCount(10);
  expect(rows.filter(row=>row.shown).length).toBeGreaterThanOrEqual(6);
  for(const row of rows){ expect(row.size).toBeGreaterThanOrEqual(1920*.025); expect(row.wide).toBeLessThanOrEqual(0); }
  await page.keyboard.press('Enter');
  await page.screenshot({path:(process.env.CLOCK_MATERIAL_SHOTS || 'test-results')+'/clock-reference-sample.png'});
});

test('a room without saved clocks starts with the original board and can customize a copy', async ({page,context,baseURL}) => {
  const {writes} = await screens(context,baseURL);
  await page.route('**/api/commander/clock-presets*', route => {
    if (route.request().method() !== 'GET') writes.push('/clock-presets');
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const gallery = page.getByRole('region', {name:'Preset Gallery'});
  await expect(gallery.getByRole('button',{name:'My Presets'})).toHaveAttribute('aria-pressed','true');
  const original = gallery.getByRole('button',{name:/Tournament Clock/});
  await expect(original).toHaveAttribute('aria-pressed','true');
  await expect(original).toContainText('Default');
  await expect(gallery.locator('[data-clock-board="premium"]')).toBeVisible();
  await expect(gallery.getByRole('timer')).toHaveText('15:00');
  await expect(gallery.getByRole('progressbar',{name:'Level Progress'})).toHaveAttribute('aria-valuenow','25');
  await expect(gallery.getByRole('button',{name:'Delete Preset'})).toHaveCount(0);
  await gallery.getByRole('button',{name:'Break',exact:true}).click();
  await expect(gallery.getByText('BREAK',{exact:true})).toBeVisible();
  await gallery.getByRole('button',{name:'Customize Preset'}).click();
  const editor = page.getByRole('region',{name:'Preset Editor'});
  await expect(editor.getByLabel('Preset Name')).toHaveValue('Tournament Clock (Copy)');
  await expect(editor.getByLabel('Set As Default Preset')).not.toBeChecked();
  await editor.getByRole('button',{name:'Gallery',exact:true}).click();
  await expect(original).toContainText('Default');
  expect(writes.filter(path => path === '/clock-presets' || path.endsWith('/clock'))).toEqual([]);
});

test('clock gallery and editor preview both scenes without writing the event or preset', async ({page,context,baseURL}) => {
  const {writes} = await screens(context,baseURL);
  await page.setViewportSize({width:850,height:1100});
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const gallery = page.getByRole('region', {name:'Preset Gallery'});
  await expect(gallery.getByRole('button',{name:'Screen Theme'})).toHaveAttribute('aria-pressed','true');
  await expect(gallery.getByRole('button',{name:'Tournament Clock',exact:true})).toHaveAttribute('aria-pressed','false');
  await gallery.getByRole('button',{name:'Starter Themes'}).click();
  const artwork = gallery.locator('img[src$="/clock-studio.webp"]');
  // Six colour themes and eight multi-screen templates (Clock Builder Phase 4).
  await expect(artwork).toHaveCount(14);
  await expect(page.locator('[data-header-art="clock-studio"]')).toBeVisible();
  await expect.poll(() => artwork.evaluateAll(images => images.every(img => (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await expect(gallery.getByRole('button',{name:'Royal Blue'})).toHaveAttribute('aria-pressed','true');
  for (const width of [390, 1366, 850]) {
    await page.setViewportSize({width, height:1100});
    const layout = await gallery.evaluate(el => {
      const cards = Array.from(el.querySelectorAll('[data-variant="card"]'));
      const rects = cards.map(card => card.getBoundingClientRect());
      const photos = cards.map(card => card.querySelector('img')!.getBoundingClientRect());
      const tabs = el.querySelector('[role="group"]')!.getBoundingClientRect();
      return {
        columns: new Set(rects.map(r => Math.round(r.left))).size,
        rows: new Set(rects.map(r => Math.round(r.top))).size,
        covered: photos.every((photo,i) => photo.width >= rects[i].width - 6 && photo.height > rects[i].height * .55),
        fullTabs: tabs.width > el.clientWidth * .85 && tabs.bottom < rects[0].top,
        fits: el.scrollWidth <= el.clientWidth + 1 && rects.every(r => r.left >= 0 && r.right <= window.innerWidth + 1),
      };
    });
    expect(layout, 'Two columns of full-width artwork at ' + width).toEqual({columns:2, rows:7, covered:true, fullTabs:true, fits:true});
  }
  // Allow the entire staff panel to fit under the fixed Commander navigation.
  await page.setViewportSize({width:850,height:1650});
  await page.evaluate(() => window.scrollTo(0, 0));
  await gallery.screenshot({path:(process.env.CLOCK_MATERIAL_SHOTS || 'test-results')+'/clock-gallery.png',animations:'disabled'});
  await gallery.getByRole('button',{name:'Royal Blue'}).click();
  await gallery.getByRole('button',{name:'Preview Clock'}).click();
  await expect(gallery.locator('[data-clock-board="premium"]')).toBeVisible();
  await gallery.getByRole('button',{name:'Break',exact:true}).click();
  await expect(gallery.getByText('BREAK',{exact:true})).toBeVisible();
  await gallery.getByRole('button',{name:'Customize Preset'}).click();
  const editor = page.getByRole('region',{name:'Preset Editor'});
  await expect(editor.getByLabel('Preset Name')).toHaveValue('Royal Blue');
  await editor.getByRole('button',{name:'Level 1'}).click();
  await expect(editor.getByRole('timer')).toHaveText('15:00');
  const rows = editor.locator('[data-tour="cs-colors"] button[aria-expanded="false"]');
  await expect(rows).toHaveCount(4);
  await expect(editor.locator('.sd-swatch-picker')).toHaveCount(0);
  const order = await editor.evaluate(el => [
    '#clock-preset-name', '[data-clock-board]', '[aria-label="Sample Scene"]',
    '[aria-label="Preset Settings"]', '[data-tour="cs-colors"]', '[data-tour="cs-save"]',
  ].map(selector => el.querySelector(selector)!.getBoundingClientRect().top));
  expect(order.every((top,i) => i === 0 || top > order[i-1])).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await editor.screenshot({path:(process.env.CLOCK_MATERIAL_SHOTS || 'test-results')+'/clock-editor.png',animations:'disabled'});
  await editor.getByLabel('Preset Name').fill('Draft Only');
  await editor.getByRole('button',{name:'Reset',exact:true}).click();
  await expect(editor.getByLabel('Preset Name')).toHaveValue('Royal Blue');
  await editor.getByRole('button',{name:'Gallery',exact:true}).click();
  await expect(gallery.getByRole('button',{name:'Royal Blue'})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('region',{name:'Paired Clock Screens'})).toBeVisible();
  expect(await page.locator('#display-clocks').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(writes.filter(path => path === '/clock-presets' || path.endsWith('/clock'))).toEqual([]);
});

test('Displays colors persist through the existing preset API and are used by the clock', async ({page,context,baseURL}) => {
  const {state,writes}=await screens(context,baseURL);
  const openClocks = await Promise.all([context.newPage(), context.newPage()]);
  for (const [index, clock] of openClocks.entries()) {
    await clock.clock.install();
    await clock.goto('/commander/tournaments/'+a+'/clock-display'+(index ? '?preset=navy' : ''));
    await expect(clock.locator('[data-clock-board="premium"]')).toBeVisible();
    // Stop polling timers so only the real cross-tab notification can update these clocks.
    await clock.clock.pauseAt(new Date(Date.now()+1000));
  }
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const editor=page.getByRole('region',{name:'Preset Editor'});
  const editSaved = async () => {
    const gallery=page.getByRole('region',{name:'Preset Gallery'});
    await gallery.getByRole('button',{name:/My Presets/}).click();
    await gallery.getByRole('button',{name:'Screen Theme',exact:true}).click();
    await gallery.getByRole('button',{name:'Customize Preset'}).click();
    await expect(editor.getByLabel('Preset Name')).toHaveValue('Screen Theme');
  };
  await editSaved();
  await editor.getByRole('button',{name:'Background',exact:true}).click();
  await editor.getByRole('button',{name:'Background: Deep Red',exact:true}).click();
  await editor.getByRole('button',{name:'Accent And Level Info',exact:true}).click();
  await expect(editor.locator('.sd-swatch-picker')).toHaveCount(1);
  await editor.getByRole('button',{name:'Accent And Level Info: Red',exact:true}).click();
  await editor.getByRole('button',{name:'Save Preset',exact:true}).click();
  await expect(page.getByText('Preset Saved.',{exact:true})).toBeVisible();
  expect(state.presetTheme.background).toBe('#2A0A0A');
  expect(state.presetTheme.accent).toBe('#EF4444');
  expect(writes.filter(p=>p==='/clock-presets')).toHaveLength(1);
  await expect(editor.getByRole('heading',{name:'Payouts',exact:true}))
    .toHaveCSS('background-image',/rgb\(239, 68, 68\)/);
  for (const clock of openClocks) {
    await expect(clock.getByRole('heading',{name:'Payouts',exact:true}))
      .toHaveCSS('background-image',/rgb\(239, 68, 68\)/);
    await expect.poll(()=>clock.locator('[data-clock-section="timer"]').evaluate(el=>getComputedStyle(el).getPropertyValue('--clock-bg').trim()),{timeout:2000}).toBe('#2A0A0A');
    await clock.close();
  }
  await page.reload();
  await editSaved();
  await editor.getByRole('button',{name:'Background',exact:true}).click();
  await expect(editor.getByRole('button',{name:'Background: Deep Red',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.goto('/commander/tournaments/'+a+'/clock-display');
  await expect(page.locator('[data-clock-board="premium"]')).toBeVisible();
  await expect.poll(()=>page.locator('[data-clock-section="timer"]').evaluate(el=>getComputedStyle(el).getPropertyValue('--clock-bg').trim())).toBe('#2A0A0A');
});

// ---- Clock Builder Phase 1: a room builds what its clock shows ----
const richFloor = (extra: Record<string, unknown> = {}) => ({ json: { success: true, data: {
  server_now_ms: Date.now(),
  tournament: { ...events[0], status: 'running', starting_chips: 15000, allows_rebuys: true, allows_addon: true, buyin_amount: 100, buyin_fee: 20,
    guaranteed_pool: 1500000, bounty_amount: 25, late_registration_levels: 2, actual_start: new Date(Date.now() - 3723000).toISOString(),
    settings: { clock_preset_id: 'navy', game_variant: 'plo' },
    payout_structure: Array.from({ length: 30 }, (_, i) => ({ place: i + 1, amount: 1000000 - i * 20000 })) },
  clock: { current_level: 0, current_blinds: blinds[0], next_blinds: blinds[1], clock_state: { status: 'paused', remaining_seconds: 600 } },
  stats: { total_entries: 1280, players_remaining: 640, total_chips: 19200000, prize_pool: 12345678, players_eliminated: 640, total_rebuys: 312,
    total_addons: 208, tables_active: 71, overlay_amount: 0, bounty_pool: 32000, late_reg_open: true,
    player_stacks: Array.from({ length: 12 }, (_, i) => ({ name: 'Stack ' + (i + 1), chips: 100000 - i * 1000 })) },
  alerts: {}, tables: [], ...extra } } });

// Every tile sits inside its rail, its label and value sit inside the tile, and nothing is clipped.
async function expectTilesFit(page: Page, rail: Locator, count: number) {
  const tiles = rail.locator(':scope > [data-clock-tile]');
  await expect(tiles).toHaveCount(count);
  const report = await rail.evaluate(node => {
    const outer = node.getBoundingClientRect();
    return [...node.querySelectorAll(':scope > [data-clock-tile]')].map(tile => {
      const box = tile.getBoundingClientRect();
      const inside = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect();
        return text.width > 0 && text.left >= box.left - .5 && text.right <= box.right + .5 && text.top >= box.top - .5 && text.bottom <= box.bottom + .5;
      };
      const parts = [...tile.querySelectorAll(':scope > span, :scope > strong, :scope > h2')];
      const value = tile.querySelector(':scope > strong');
      return { id: tile.getAttribute('data-clock-tile'), height: box.height, stat: Boolean(value && tile.querySelector(':scope > span') && !tile.querySelector(':scope > small') && getComputedStyle(tile).flexGrow === '1'),
        inRail: box.top >= outer.top - .5 && box.bottom <= outer.bottom + .5 && box.left >= outer.left - .5 && box.right <= outer.right + .5,
        fits: parts.length > 0 && parts.every(inside), valuePx: value ? parseFloat(getComputedStyle(value).fontSize) : null,
        labelPx: parseFloat(getComputedStyle(tile.querySelector(':scope > span, :scope > h2')!).fontSize),
        raised: getComputedStyle(tile).boxShadow.includes('inset') && getComputedStyle(tile).backgroundImage.includes('radial-gradient') };
    });
  });
  // The board (TV frame or editor preview) sets the scale; type is measured against its
  // layout width, because a 4K TV stage is the 1080p layout under a transform.
  const node = { width: await rail.evaluate(el => (el.closest('[data-clock-board]') as HTMLElement).offsetWidth) };
  for (const tile of report) {
    expect(tile.inRail, tile.id + ' stays inside its rail').toBe(true);
    expect(tile.fits, tile.id + ' text stays inside its frame').toBe(true);
    expect(tile.raised, tile.id + ' keeps the bevelled frame and glow').toBe(true);
    // A full tile leads with its number: never smaller than its own label, and readable from the rail.
    if (tile.stat) {
      expect(tile.valuePx!, tile.id + ' value leads its label').toBeGreaterThanOrEqual(tile.labelPx);
      expect(tile.valuePx!, tile.id + ' value is readable').toBeGreaterThanOrEqual(node.width * .015);
      expect(tile.labelPx, tile.id + ' label is readable').toBeGreaterThanOrEqual(node.width * .008);
    }
  }
  const stats = report.filter(tile => tile.stat).map(tile => tile.height);
  if (stats.length > 1) expect(Math.max(...stats) - Math.min(...stats), 'equal tiles share the rail evenly').toBeLessThan(2);
  return report;
}

const sixAndSix = { version: 1, zones: {
  left: ['total_entries', 'players_remaining', 'players_eliminated', 'rebuys', 'add_ons', 'chips_in_play'],
  center: ['next_level'],
  right: ['prize_pool', 'payouts', 'first_place', 'guarantee', 'late_registration', 'game_type'],
  bottom: ['chip_leaders'] } };
const twoAndTwo = { version: 1, zones: { left: ['chips_in_play', 'average_big_blinds'], center: ['next_level'], right: ['prize_pool', 'buy_in'], bottom: ['chip_leaders'] } };

for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }, { width: 3840, height: 2160 }]) {
  test('custom clock layouts with six and two tiles per rail fit at ' + size.width, async ({ page, context, baseURL }) => {
    await page.setViewportSize(size);
    const { state } = await screens(context, baseURL);
    await page.route('**/tournaments/' + a + '/floor-view?*', route => route.fulfill(richFloor({ preset: { id: 'navy', theme: {}, display_options: state.presetDisplay } })));
    const left = page.getByRole('complementary', { name: 'Tournament Statistics' });
    const right = page.getByRole('complementary', { name: 'Tournament Payouts And Break' });
    const frameFits = async () => {
      const timer = await page.locator('[data-clock-section="timer"]').boundingBox();
      const blind = await page.locator('[data-clock-section="blinds"]').boundingBox();
      expect(timer!.height / (timer!.height + blind!.height)).toBeCloseTo(.66, 1);
      const footer = await page.locator('[data-tv-bottom-bar]').boundingBox();
      expect(footer!.y + footer!.height).toBeLessThanOrEqual(size.height + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
    };

    state.presetDisplay = { layout: sixAndSix };
    await page.goto('/commander/tournaments/' + a + '/clock-display');
    await expect(page.locator('[data-clock-layout="custom"]')).toBeVisible();
    await expect(left).toContainText('Total Entries1,280Players Remaining640Players Eliminated640Rebuys312Add-Ons208Chips In Play19,200,000');
    await expectTilesFit(page, left, 6);
    const six = await expectTilesFit(page, right, 6);
    expect(six.map(tile => tile.id)).toEqual(sixAndSix.zones.right);
    await expect(right.locator('[data-clock-tile="prize_pool"]')).toContainText('$12,345,678');
    await expect(right.locator('[data-clock-tile="first_place"]')).toHaveText('First Place$1,000,000');
    await expect(right.locator('[data-clock-tile="guarantee"]')).toHaveText('Guarantee$1,500,000');
    await expect(right.locator('[data-clock-tile="late_registration"]')).toContainText('Late Registration');
    await expect(right.locator('[data-clock-tile="game_type"]')).toContainText('Game Type');
    await expect(right.getByRole('region', { name: 'Remaining Payouts' }).locator('[data-scrolling="true"]')).toHaveCount(1);
    await frameFits();
    await page.screenshot({ path: 'test-results/clock-builder-six-' + size.width + '.png' });

    state.presetDisplay = { layout: twoAndTwo };
    await page.reload();
    await expect(left.locator('[data-clock-tile="average_big_blinds"]')).toHaveText('Average Big Blinds200');
    await expectTilesFit(page, left, 2);
    const two = await expectTilesFit(page, right, 2);
    // Without a list beside them, Prize Pool stands as a full tile instead of a slim band.
    expect(two.every(tile => tile.stat)).toBe(true);
    await expect(right.locator('[data-clock-tile="buy_in"]')).toHaveText('Buy-In$100 + $20');
    await frameFits();
    await page.screenshot({ path: 'test-results/clock-builder-two-' + size.width + '.png' });
  });
}

test('a preset without a layout, and one with a broken layout, draw the unchanged default board', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { state } = await screens(context, baseURL);
  await page.route('**/tournaments/' + a + '/floor-view?*', route => route.fulfill(richFloor({ preset: { id: 'navy', theme: {}, display_options: state.presetDisplay } })));
  const board = page.locator('[data-clock-board="premium"]');
  const signature = () => board.evaluate(node => ({
    layout: node.getAttribute('data-clock-layout'), columns: (node as HTMLElement).style.gridTemplateColumns, tagged: node.parentElement!.querySelectorAll('[data-clock-tile]').length,
    left: node.querySelector('aside')!.outerHTML,
    right: [...node.querySelectorAll('aside')[1].children].map(el => el.tagName + '.' + el.className + '|' + (el.getAttribute('style') || '')),
    rails: [...node.querySelectorAll('aside')].map(el => Math.round(el.getBoundingClientRect().width)),
  }));
  await page.goto('/commander/tournaments/' + a + '/clock-display');
  await expect(board).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Tournament Statistics' })).toContainText('Total Entries1,280Players Remaining640Average Stack30,000Chips In Play19,200,000');
  const original = await signature();
  expect(original).toMatchObject({ layout: null, columns: '', tagged: 0 });
  expect(original.right).toHaveLength(3);
  for (const layout of ['not-a-layout', { zones: { left: ['rebuys'] } }, { version: 1, zones: { left: 'x', center: [], right: [], bottom: [] } }]) {
    state.presetDisplay = { layout };
    await page.reload();
    await expect(board).toBeVisible();
    await expect(page.getByRole('region', { name: 'Remaining Payouts' })).toBeVisible();
    expect(await signature(), JSON.stringify(layout)).toEqual(original);
    await expect(page.locator('[data-tv-error-boundary]')).toHaveCount(0);
  }
});

test('Clock Elements builds a layout, saves it through the preset API, reaches open clocks and persists', async ({ page, context, baseURL }) => {
  const { state, writes } = await screens(context, baseURL);
  const clock = await context.newPage();
  await clock.route('**/tournaments/' + a + '/floor-view?*', route => route.fulfill(richFloor({ preset: { id: 'navy', theme: { text: state.presetColor }, display_options: state.presetDisplay } })));
  await clock.clock.install();
  await clock.goto('/commander/tournaments/' + a + '/clock-display');
  await expect(clock.getByRole('complementary', { name: 'Tournament Statistics' })).toContainText('Total Entries1,280Players Remaining640Average Stack30,000Chips In Play19,200,000');
  // Stop polling timers so only the real cross-tab notification can update this clock.
  await clock.clock.pauseAt(new Date(Date.now() + 1000));

  await page.setViewportSize({ width: 1100, height: 1400 });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const editor = page.getByRole('region', { name: 'Preset Editor' });
  const openBuilder = async () => {
    const gallery = page.getByRole('region', { name: 'Preset Gallery' });
    await gallery.getByRole('button', { name: /My Presets/ }).click();
    await gallery.getByRole('button', { name: 'Screen Theme', exact: true }).click();
    await gallery.getByRole('button', { name: 'Customize Preset' }).click();
    await editor.getByRole('button', { name: 'Elements', exact: true }).click();
  };
  await openBuilder();
  const builder = editor.getByRole('region', { name: 'Clock Elements' });
  const zone = (name: string) => builder.getByRole('region', { name, exact: true });
  // The tile's name; its settings (Phase 2) sit beside it in the same row.
  const listed = (name: string) => zone(name).getByRole('listitem').locator(':scope > span').allInnerTexts().then(rows => rows.map(row => row.trim()));
  const preview = editor.getByRole('group', { name: 'Clock Theme Preview' });
  const previewLeft = preview.getByRole('complementary', { name: 'Tournament Statistics' });
  expect(await listed('Left Rail')).toEqual(['Total Entries', 'Players Remaining', 'Average Stack', 'Chips In Play']);
  expect(await listed('Blinds Panel')).toEqual(['Next Level']);
  expect(await listed('Right Rail')).toEqual(['Prize Pool', 'Payouts', 'Next Break']);
  expect(await listed('Bottom Strip')).toEqual(['Chip Leaders']);
  await expect(builder.getByRole('button', { name: 'Reset To Default Layout' })).toBeDisabled();
  await expect(builder.locator('p')).toHaveCount(0);

  // Add: the picker is grouped by category and offers only tiles not already placed.
  await zone('Left Rail').getByRole('button', { name: 'Add Element To Left Rail' }).click();
  const picker = zone('Left Rail').getByRole('group', { name: 'Elements For Left Rail' });
  for (const category of ['Time', 'Blinds', 'Players', 'Chips', 'Prizes', 'Room']) await expect(picker.getByRole('group', { name: category, exact: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Total Entries', exact: true })).toHaveCount(0);
  await expect(picker.getByRole('button', { name: 'Chip Leaders', exact: true })).toHaveCount(0);
  await picker.getByRole('group', { name: 'Players', exact: true }).getByRole('button', { name: 'Rebuys', exact: true }).click();
  await expect(previewLeft.locator('[data-clock-tile="rebuys"]')).toHaveText('Rebuys12');
  // Reorder and remove.
  await zone('Left Rail').getByRole('button', { name: 'Move Rebuys Up' }).click();
  await zone('Left Rail').getByRole('button', { name: 'Move Rebuys Up' }).click();
  await zone('Left Rail').getByRole('button', { name: 'Move Total Entries Down' }).click();
  await zone('Left Rail').getByRole('button', { name: 'Remove Chips In Play' }).click();
  expect(await listed('Left Rail')).toEqual(['Players Remaining', 'Total Entries', 'Rebuys', 'Average Stack']);
  await expect(previewLeft).toHaveText('Players Remaining64Total Entries128Rebuys12Average Stack30,000');
  await zone('Right Rail').getByRole('button', { name: 'Add Element To Right Rail' }).click();
  await zone('Right Rail').getByRole('button', { name: 'First Place', exact: true }).click();
  await zone('Right Rail').getByRole('button', { name: 'Upcoming Levels', exact: true }).click();
  await zone('Right Rail').getByRole('button', { name: 'Remove Payouts' }).click();
  await expect(preview.getByRole('region', { name: 'Remaining Payouts' })).toHaveCount(0);
  await expect(preview.locator('[data-clock-tile="first_place"]')).toHaveText('First Place$2,500');
  await expect(preview.getByRole('region', { name: 'Upcoming Levels' })).toContainText('Level 2150 / 300');
  await zone('Bottom Strip').getByRole('button', { name: 'Remove Chip Leaders' }).click();
  await expect(preview.getByRole('region', { name: 'Top 10 Chip Leaders' })).toHaveCount(0);
  await expect(zone('Bottom Strip').getByRole('button', { name: 'Add Element To Bottom Strip' })).toBeEnabled();
  await expectTilesFit(page, previewLeft, 4);
  await page.screenshot({ path: 'test-results/clock-builder-editor.png', fullPage: true });

  await editor.getByRole('button', { name: 'Save Preset', exact: true }).click();
  await expect(page.getByText('Preset Saved.', { exact: true })).toBeVisible();
  const expected = { version: 1, zones: {
    left: ['players_remaining', 'total_entries', 'rebuys', 'average_stack'], center: ['next_level'],
    right: ['prize_pool', 'next_break', 'first_place', 'upcoming_levels'], bottom: [] } };
  expect(state.presetDisplay.layout).toEqual(expected);
  expect(state.presetDisplay).toMatchObject({ show_payouts: false, show_prize_pool: true, show_next_round: true });
  expect(writes.filter(path => path === '/clock-presets')).toHaveLength(1);

  // The already open clock receives the layout through the same broadcast saved colours use.
  const liveLeft = clock.getByRole('complementary', { name: 'Tournament Statistics' });
  await expect(liveLeft).toHaveText('Players Remaining640Total Entries1,280Rebuys312Average Stack30,000');
  await expect(clock.locator('[data-clock-tile="first_place"]')).toHaveText('First Place$1,000,000');
  await expect(clock.getByRole('region', { name: 'Upcoming Levels' })).toContainText('Break7 Min');
  await expect(clock.getByRole('region', { name: 'Remaining Payouts' })).toHaveCount(0);
  await expect(clock.getByRole('region', { name: 'Top 10 Chip Leaders' })).toHaveCount(0);
  await clock.close();

  // Reload: the saved layout is what the editor and a fresh clock start from.
  await page.reload();
  await openBuilder();
  expect(await listed('Left Rail')).toEqual(['Players Remaining', 'Total Entries', 'Rebuys', 'Average Stack']);
  expect(await listed('Right Rail')).toEqual(['Prize Pool', 'Next Break', 'First Place', 'Upcoming Levels']);
  expect(await listed('Bottom Strip')).toEqual([]);
  await expect(previewLeft).toHaveText('Players Remaining64Total Entries128Rebuys12Average Stack30,000');

  // Reset To Default Layout returns the approved board and stores no layout at all.
  await builder.getByRole('button', { name: 'Reset To Default Layout' }).click();
  expect(await listed('Left Rail')).toEqual(['Total Entries', 'Players Remaining', 'Average Stack', 'Chips In Play']);
  await expect(preview.locator('[data-clock-tile]')).toHaveCount(0);
  await expect(previewLeft).toHaveText('Total Entries128Players Remaining64Average Stack30,000Chips In Play1,920,000');
  await expect(preview.getByRole('region', { name: 'Remaining Payouts' })).toBeVisible();
  await editor.getByRole('button', { name: 'Save Preset', exact: true }).click();
  await expect(page.getByText('Preset Saved.', { exact: true })).toBeVisible();
  expect(state.presetDisplay).not.toHaveProperty('layout');
  expect(state.presetDisplay).toMatchObject({ show_payouts: true, show_prize_pool: true });
});

// ---- Clock Builder Phase 2: room tiles, tile settings and Show When rules ----
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const roomSlides = [
  { id: 'sponsor-1', title: 'Felt Supply Co', sponsor_name: 'Felt Supply Co', category: 'sponsor', image_url: pixel, active: true, schedule_mode: 'always', duration_seconds: 5 },
  { id: 'sponsor-2', title: 'Card Room Cafe', sponsor_name: 'Card Room Cafe', category: 'sponsor', image_url: '', active: true, schedule_mode: 'always', duration_seconds: 5 },
  { id: 'break-only', title: 'Break Sponsor', sponsor_name: 'Break Sponsor', category: 'sponsor', image_url: '', active: true, schedule_mode: 'tournament_break' },
  { id: 'img-1', title: 'Series Poster', category: 'flyer', image_url: pixel, active: false },
];
const roomExtras = {
  reentries: 47, last_eliminated: { name: 'Jordan P.', place: 641 }, seating: { tables: 71, seated: 640, open_seats: 12 },
  league: { name: 'Winter League', standings: [{ rank: 1, name: 'Alex R.', points: 1250 }, { rank: 2, name: 'Sam T.', points: 1100 }, { rank: 3, name: 'Riley M.', points: 975 }] },
  mystery_bounty: { tiers: [{ amount: 10000, remaining: 1 }, { amount: 2500, remaining: 2 }, { amount: 500, remaining: 6 }] },
  next_tournament: { name: 'Saturday Deepstack', scheduled_start: '2026-12-19T19:00:00-06:00', buyin_amount: 100, buyin_fee: 20, time_zone: 'America/Chicago' },
};
const roomLayout = { version: 2, zones: {
  left: ['re_entries', 'last_eliminated', 'hand_for_hand', 'seating', 'custom_text', 'late_registration'], center: ['next_level'],
  right: ['sponsor_logos', 'custom_image', 'league_standings', 'mystery_bounties', 'next_tournament'], bottom: ['announcements_ticker'] },
  options: { custom_text: { text: 'Welcome: {players_remaining} Of {total_entries} Left' }, custom_image: { image: 'img-1' } } };

// Room records the Phase 2 tiles read: the clock feed's extras, the display slides and the announcements.
async function roomRecords(page: Page, event: string, over: { extras?: unknown; slides?: unknown[]; notices?: unknown[]; status?: number } = {}) {
  const asked: string[] = [];
  await page.route(url => url.pathname.endsWith('/tournaments/' + event + '/clock') && (url.searchParams.get('include') || '').split(',').includes('extras'), route => {
    asked.push(new URL(route.request().url()).searchParams.get('tiles') || '');
    return over.status ? route.fulfill({ status: over.status, json: { success: false } }) : route.fulfill({ json: { success: true, data: { extras: over.extras ?? roomExtras } } });
  });
  await page.route('**/displays/slides?*', route => route.fulfill({ json: { success: true, data: { slides: over.slides ?? roomSlides } } }));
  await page.route('**/announcements?*', route => route.fulfill({ json: { success: true, data: over.notices ?? [
    { id: 1, message: 'Dinner Break After Level 6' }, { id: 2, title: 'Bounty Chips Are Blue' }, { id: 3, message: 'Expired Notice', expires_at: '2020-01-01T00:00:00Z' }] } }));
  return asked;
}

// Added tile forms: inside the rail, the shared bevelled frame, and nothing clipped or spilling out.
async function expectRoomTilesFit(rail: Locator, ids: string[]) {
  const report = await rail.evaluate(node => {
    const outer = node.getBoundingClientRect();
    return [...node.querySelectorAll(':scope > [data-clock-tile]')].map(tile => {
      const box = tile.getBoundingClientRect(), style = getComputedStyle(tile);
      const texts = [...tile.querySelectorAll('h2, strong, span, small')].filter(el => el.children.length === 0 && el.textContent);
      const inside = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect();
        return text.width > 0 && text.left >= box.left - .5 && text.right <= box.right + .5 && text.top >= box.top - .5 && text.bottom <= box.bottom + .5;
      };
      const image = tile.querySelector('img');
      const picture = image?.getBoundingClientRect();
      return { id: tile.getAttribute('data-clock-tile'), height: box.height,
        inRail: box.top >= outer.top - .5 && box.bottom <= outer.bottom + .5 && box.left >= outer.left - .5 && box.right <= outer.right + .5,
        fits: texts.every(inside) && (!picture || (picture.width > 8 && picture.height > 8 && picture.top >= box.top && picture.bottom <= box.bottom + .5)),
        smallest: Math.min(...texts.map(el => parseFloat(getComputedStyle(el).fontSize)), 999),
        raised: style.boxShadow.includes('inset') && style.backgroundImage.includes('radial-gradient') && style.borderTopWidth === '2px' };
    });
  });
  expect(report.map(tile => tile.id)).toEqual(ids);
  const width = await rail.evaluate(el => (el.closest('[data-clock-board]') as HTMLElement).offsetWidth);
  for (const tile of report) {
    expect(tile.inRail, tile.id + ' stays inside its rail').toBe(true);
    expect(tile.fits, tile.id + ' content stays inside its frame').toBe(true);
    expect(tile.raised, tile.id + ' keeps the bevelled frame and glow').toBe(true);
    expect(tile.smallest, tile.id + ' text is readable').toBeGreaterThanOrEqual(width * .0078);
  }
  return report;
}

for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
  test('room tiles show the room records, fit and keep the frame at ' + size.width, async ({ page, context, baseURL }) => {
    await page.setViewportSize(size);
    const { state } = await screens(context, baseURL);
    state.presetDisplay = { layout: roomLayout };
    await page.route('**/tournaments/' + a + '/floor-view?*', route => route.fulfill(richFloor({
      alerts: { hand_for_hand: true }, preset: { id: 'navy', theme: {}, display_options: state.presetDisplay },
      clock: { current_level: 0, current_blinds: blinds[0], next_blinds: blinds[1], clock_state: { status: 'paused', remaining_seconds: 600 },
        late_registration: { open: true, seconds_left: 2015, counting: false, at_ms: Date.now() } } })));
    const asked = await roomRecords(page, a);
    await page.goto('/commander/tournaments/' + a + '/clock-display');
    const left = page.getByRole('complementary', { name: 'Tournament Statistics' });
    const right = page.getByRole('complementary', { name: 'Tournament Payouts And Break' });
    const tile = (id: string) => page.locator('[data-clock-tile="' + id + '"]');
    await expect(tile('re_entries')).toHaveText('Re-Entries47');
    await expect(tile('last_eliminated')).toHaveText('Last Player EliminatedJordan P.');
    await expect(tile('hand_for_hand')).toHaveText('Hand For HandIn Progress');
    await expect(tile('seating')).toHaveText('SeatingTables71Seats Filled640Open Seats12');
    await expect(tile('custom_text')).toHaveText('Welcome: 640 Of 1,280 Left');
    // The feed's own countdown: 33:35 with the unscheduled break included, held while the clock is stopped.
    await expect(tile('late_registration')).toHaveText('Late Registration33:35');
    await expect(tile('sponsor_logos')).toContainText('Sponsored By');
    await expect(tile('sponsor_logos').locator('img')).toHaveAttribute('alt', 'Felt Supply Co');
    await expect(tile('custom_image').locator('img')).toHaveAttribute('src', pixel);
    await expect(tile('league_standings')).toHaveText('Winter League1. Alex R.1,2502. Sam T.1,1003. Riley M.975');
    await expect(tile('mystery_bounties')).toHaveText('Mystery Bounties$10,0001 Left$2,5002 Left$5006 Left');
    await expect(tile('next_tournament')).toHaveText('Next TournamentSaturday DeepstackSat 7:00 PM · $100 + $20');
    const ticker = page.getByRole('region', { name: 'Announcements Ticker' });
    await expect(ticker).toContainText('Dinner Break After Level 6');
    await expect(ticker).toContainText('Bounty Chips Are Blue');
    await expect(ticker).not.toContainText('Expired Notice');
    await expect(page.getByRole('region', { name: 'Top 10 Chip Leaders' })).toHaveCount(0);
    // Only the tiles the layout places are asked of the clock feed.
    expect(asked[0].split(',').sort()).toEqual(['last_eliminated', 'league_standings', 'mystery_bounties', 'next_tournament', 're_entries', 'seating']);
    await expectRoomTilesFit(left, roomLayout.zones.left);
    await expectRoomTilesFit(right, roomLayout.zones.right);
    const footer = await page.locator('[data-tv-bottom-bar]').boundingBox();
    expect(footer!.y + footer!.height).toBeLessThanOrEqual(size.height + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
    await page.screenshot({ path: 'test-results/clock-builder-room-' + size.width + '.png' });
    // The second sponsor has no logo: its name takes the frame when its turn comes. A break-only sponsor is not shown.
    await expect(tile('sponsor_logos')).toContainText('Card Room Cafe', { timeout: 9000 });
    await expect(tile('sponsor_logos')).not.toContainText('Break Sponsor');
  });
}

// Custom Text and a sponsor with no logo fill their tile: the words grow with the room left, wrap when long and never spill.
const wordings = { short: 'Good Luck', medium: 'Welcome: {players_remaining} Of {total_entries} Left',
  long: 'Welcome To Thursday Open: {players_remaining} Players Left, {places_paid} Places Paid, Good Luck Everyone' };
for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
  test('custom text and name-only sponsors fill their tile at short, medium and long lengths at ' + size.width, async ({ page, context, baseURL }) => {
    await page.setViewportSize(size);
    const { state } = await screens(context, baseURL);
    await page.route('**/tournaments/' + a + '/floor-view?*', route => route.fulfill(richFloor({ preset: { id: 'navy', theme: {}, display_options: state.presetDisplay } })));
    await roomRecords(page, a, { slides: [{ id: 'cafe', title: 'Card Room Cafe', sponsor_name: 'Card Room Cafe', category: 'sponsor', image_url: '', active: true, schedule_mode: 'always' }] });
    const sizes: Record<string, number> = {};
    for (const [name, text] of Object.entries(wordings)) {
      state.presetDisplay = { layout: { version: 2, zones: { left: ['total_entries', 'custom_text', 'next_tournament'], center: ['next_level'],
        right: ['prize_pool', 'sponsor_logos'], bottom: ['chip_leaders'] }, options: { custom_text: { text } } } };
      await page.goto('/commander/tournaments/' + a + '/clock-display');
      await expect(page.locator('[data-clock-tile="sponsor_logos"]')).toContainText('Card Room Cafe');
      const report = await expectRoomTilesFit(page.getByRole('complementary', { name: 'Tournament Statistics' }), ['total_entries', 'custom_text', 'next_tournament']);
      await expectRoomTilesFit(page.getByRole('complementary', { name: 'Tournament Payouts And Break' }), ['prize_pool', 'sponsor_logos']);
      sizes[name] = await page.locator('[data-clock-tile="custom_text"] strong').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      // The words use the tile: their block takes a fair share of the tile's height.
      const fill = await page.locator('[data-clock-tile="custom_text"]').evaluate(tile => {
        const words = tile.querySelector('strong')!.getBoundingClientRect();
        return words.height / tile.getBoundingClientRect().height;
      });
      expect(fill, name + ' custom text fills its tile').toBeGreaterThan(.3);
      expect(report.length).toBe(3);
      await page.screenshot({ path: 'test-results/clock-text-fit-' + name + '-' + size.width + '.png' });
    }
    // Shorter wording is never drawn smaller than longer wording.
    expect(sizes.short).toBeGreaterThanOrEqual(sizes.medium);
    expect(sizes.medium).toBeGreaterThanOrEqual(sizes.long);
    const sponsor = await page.locator('[data-clock-tile="sponsor_logos"]').evaluate(tile => {
      const name = tile.querySelector('strong')!.getBoundingClientRect(), box = tile.getBoundingClientRect();
      return { fill: name.width / box.width, inside: name.left >= box.left && name.right <= box.right && name.bottom <= box.bottom };
    });
    expect(sponsor.inside).toBe(true);
    expect(sponsor.fill, 'a sponsor name takes most of its tile width').toBeGreaterThan(.45);
  });
}

test('Show When rules follow the live clock: registration, bubble, money, break, final table and color up', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { state } = await screens(context, baseURL);
  state.presetDisplay = { layout: { version: 2, zones: {
    left: ['total_entries', 'players_remaining', 'rebuys', 'add_ons', 'players_eliminated', 'chips_in_play'], center: ['next_level'], right: ['buy_in'], bottom: ['chip_leaders'] },
    options: { players_remaining: { when: 'registration_open' }, rebuys: { when: 'near_bubble' }, add_ons: { when: 'in_money' },
      players_eliminated: { when: 'on_break' }, chips_in_play: { when: 'final_table' }, buy_in: { when: 'before_color_up' }, chip_leaders: { when: 'on_break' } } } };
  const moment = { left: 640, level: 0, lateOpen: true, alerts: {} as Record<string, unknown> };
  await page.route('**/tournaments/' + a + '/floor-view?*', route => {
    const base = richFloor({ preset: { id: 'navy', theme: {}, display_options: state.presetDisplay }, alerts: moment.alerts }).json.data as any;
    return route.fulfill({ json: { success: true, data: { ...base, stats: { ...base.stats, players_remaining: moment.left },
      clock: { current_level: moment.level, current_blinds: blinds[moment.level], next_blinds: blinds[moment.level + 1], clock_state: { status: 'paused', remaining_seconds: 300 },
        late_registration: { open: moment.lateOpen, seconds_left: moment.lateOpen ? 900 : null, counting: false, at_ms: Date.now() } } } } });
  });
  const shown = () => page.locator('[data-clock-tile]').evaluateAll(tiles => tiles.map(tile => tile.getAttribute('data-clock-tile')).filter(id => id !== 'next_level'));
  const at = async (change: Partial<typeof moment>, expected: string[]) => {
    Object.assign(moment, change);
    await page.reload();
    await expect(page.locator('[data-clock-layout="custom"]')).toBeVisible();
    await expect.poll(shown, JSON.stringify(change)).toEqual(expected);
  };
  await page.goto('/commander/tournaments/' + a + '/clock-display');
  // Level 1 of a late registration event, the level before the color up break.
  await at({}, ['total_entries', 'players_remaining', 'buy_in']);
  await expect(page.getByRole('complementary', { name: 'Tournament Payouts And Break' })).toBeVisible();
  // Thirty places paid: two players away is near the bubble, ten away is not.
  await at({ left: 40, lateOpen: false }, ['total_entries', 'buy_in']);
  await at({ left: 32 }, ['total_entries', 'rebuys', 'buy_in']);
  await at({ left: 20 }, ['total_entries', 'add_ons', 'buy_in']);
  // The break row: its tiles appear, the bottom strip returns, and the emptied right rail gives its column back.
  await at({ level: 1 }, ['total_entries', 'add_ons', 'players_eliminated', 'chip_leaders']);
  await expect(page.getByRole('complementary', { name: 'Tournament Payouts And Break' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Top 10 Chip Leaders' })).toBeVisible();
  await at({ level: 2, left: 9, alerts: { final_table: true } }, ['total_entries', 'add_ons', 'chips_in_play']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
  await expect(page.locator('[data-tv-error-boundary]')).toHaveCount(0);
});

test('an unpaired wall clock reads the room tiles from the public clock feed and hides what it is refused', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await screens(context, baseURL, true);
  const layout = { version: 1, zones: { left: ['re_entries', 'last_eliminated', 'late_registration'], center: ['next_level'], right: ['sponsor_logos', 'seating'], bottom: ['announcements_ticker'] } };
  await page.route(url => url.pathname.endsWith('/tournaments/' + b + '/clock') && (url.searchParams.get('include') || '').includes('preset'), route => route.fulfill({ json: { success: true, data: {
    tournament: { ...events[1], venue_name: 'Screen Test Room', late_registration_levels: 2 }, server_now_ms: Date.now(),
    clock: { isPaused: true, timeRemaining: 43, lateRegistration: { open: true, seconds_left: 763, counting: false, at_ms: Date.now() } },
    currentBlind: { smallBlind: 75, bigBlind: 150, ante: 150, duration: 12 }, preset: { id: 'navy', theme: {}, display_options: { layout } } } } }));
  await roomRecords(page, b, { extras: { reentries: 5, last_eliminated: { name: 'Jordan P.', place: 12 }, seating: { tables: 2, seated: 11, open_seats: 7 } } });
  // The room's slides and announcements need a staff session or a paired TV credential.
  await page.route('**/displays/slides?*', route => route.fulfill({ status: 401, json: { success: false } }));
  await page.route('**/announcements?*', route => route.fulfill({ status: 401, json: { success: false } }));
  await page.goto('/commander/tournaments/' + b + '/clock-display');
  await expect(page.locator('[data-clock-tile="re_entries"]')).toHaveText('Re-Entries5');
  await expect(page.locator('[data-clock-tile="last_eliminated"]')).toHaveText('Last Player EliminatedJordan P.');
  await expect(page.locator('[data-clock-tile="late_registration"]')).toHaveText('Late Registration12:43');
  await expect(page.locator('[data-clock-tile="seating"]')).toContainText('Open Seats7');
  await expect(page.locator('[data-clock-tile="sponsor_logos"]')).toHaveCount(0);
  await expect(page.locator('[data-clock-tile="announcements_ticker"]')).toHaveCount(0);
  await expect(page.getByRole('timer')).toBeVisible();
});

test('Clock Elements sets Custom Text, a chosen image and Show When rules, previews each sample moment and persists them', async ({ page, context, baseURL }) => {
  const { state } = await screens(context, baseURL);
  let library = roomSlides.slice();
  const saves: any[] = [];
  await page.route('**/displays/slides*', route => {
    if (route.request().method() === 'PUT') { saves.push(route.request().postDataJSON()); library = saves[saves.length - 1].slides; }
    return route.fulfill({ json: { success: true, data: { slides: library } } });
  });
  await page.setViewportSize({ width: 1100, height: 1500 });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const editor = page.getByRole('region', { name: 'Preset Editor' });
  const openBuilder = async () => {
    const gallery = page.getByRole('region', { name: 'Preset Gallery' });
    await gallery.getByRole('button', { name: /My Presets/ }).click();
    await gallery.getByRole('button', { name: 'Screen Theme', exact: true }).click();
    await gallery.getByRole('button', { name: 'Customize Preset' }).click();
    await editor.getByRole('button', { name: 'Elements', exact: true }).click();
  };
  await openBuilder();
  const builder = editor.getByRole('region', { name: 'Clock Elements' });
  const zone = (name: string) => builder.getByRole('region', { name, exact: true });
  const preview = editor.getByRole('group', { name: 'Clock Theme Preview' });
  const moments = editor.getByRole('group', { name: 'Sample Scene' });
  const tile = (id: string) => preview.locator('[data-clock-tile="' + id + '"]');
  await expect(moments.getByRole('button')).toHaveText(['Before Start', 'Level 1', 'Bubble', 'Break', 'Final Table', 'Large Numbers']);
  await expect(builder.locator('p')).toHaveCount(0);

  // Custom Text: the room's own line with a live value, cleaned and capped.
  await zone('Left Rail').getByRole('button', { name: 'Add Element To Left Rail' }).click();
  await zone('Left Rail').getByRole('group', { name: 'Room', exact: true }).getByRole('button', { name: 'Custom Text', exact: true }).click();
  await expect(tile('custom_text')).toHaveText('Your Text Here');
  const settings = zone('Left Rail').getByRole('group', { name: 'Custom Text Settings' });
  await settings.getByLabel('Text', { exact: true }).fill('Good <b>Luck');
  await settings.getByLabel('Insert Live Value').selectOption({ label: 'Players Remaining' });
  await expect(settings.getByLabel('Text', { exact: true })).toHaveValue('Good <b>Luck {players_remaining}');
  await expect(tile('custom_text')).toHaveText('Good b Luck 64');
  await expect(settings.getByLabel('Text', { exact: true })).toHaveAttribute('maxlength', '120');

  // Show When: each rule is checked against the sample moment under the preview.
  await builder.getByLabel('Show Custom Text When').selectOption({ label: 'On Break' });
  await builder.getByLabel('Show Total Entries When').selectOption({ label: 'Final Table' });
  await builder.getByLabel('Show Average Stack When').selectOption({ label: 'Near The Bubble' });
  await expect(preview.locator('[data-clock-tile="total_entries"], [data-clock-tile="custom_text"], [data-clock-tile="average_stack"]')).toHaveCount(0);
  await moments.getByRole('button', { name: 'Break', exact: true }).click();
  await expect(editor.getByRole('group', { name: 'Clock Theme Preview' }).locator('[data-clock-tile="custom_text"]')).toHaveText('Good b Luck 64');
  await moments.getByRole('button', { name: 'Bubble', exact: true }).click();
  await expect(tile('average_stack')).toBeVisible();
  await expect(tile('custom_text')).toHaveCount(0);
  await moments.getByRole('button', { name: 'Final Table', exact: true }).click();
  await expect(tile('total_entries')).toBeVisible();
  await expect(tile('average_stack')).toHaveCount(0);
  await moments.getByRole('button', { name: 'Large Numbers', exact: true }).click();
  await expect(tile('players_remaining')).toHaveText('Players Remaining6,240');
  await expect(tile('chips_in_play')).toHaveText('Chips In Play7,800,000,000');
  await expectTilesFit(page, preview.getByRole('complementary', { name: 'Tournament Statistics' }), 2);
  await moments.getByRole('button', { name: 'Level 1', exact: true }).click();

  // Custom Image: pick from the room's display images, or upload through the same slide library.
  await zone('Right Rail').getByRole('button', { name: 'Add Element To Right Rail' }).click();
  await zone('Right Rail').getByRole('button', { name: 'Custom Image', exact: true }).click();
  const image = zone('Right Rail').getByRole('group', { name: 'Custom Image Settings' });
  await image.getByLabel('Image', { exact: true }).selectOption({ label: 'Series Poster' });
  await expect(tile('custom_image').locator('img')).toHaveAttribute('src', pixel);
  await image.getByLabel('Upload Clock Image').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
  await expect(image.getByRole('alert')).toHaveText('Image Must Be PNG, JPG, WEBP, Or GIF');
  await image.getByLabel('Upload Clock Image').setInputFiles({ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(300 * 1024 + 1) });
  await expect(image.getByRole('alert')).toHaveText('Image Must Be 300KB Or Smaller');
  expect(saves).toHaveLength(0);
  await image.getByLabel('Upload Clock Image').setInputFiles({ name: 'Final Table Art.png', mimeType: 'image/png', buffer: Buffer.from(pixel.split(',')[1], 'base64') });
  await expect.poll(() => saves.length).toBe(1);
  const added = saves[0].slides[saves[0].slides.length - 1];
  expect(saves[0].slides).toHaveLength(roomSlides.length + 1);
  expect(added).toMatchObject({ title: 'Final Table Art', category: 'flyer', active: false, image_url: pixel });
  await expect(image.getByLabel('Image', { exact: true })).toHaveValue(added.id);
  await expect(image.getByRole('alert')).toHaveCount(0);

  // The bottom strip takes the room's announcements in place of the chip leaders.
  await zone('Bottom Strip').getByRole('button', { name: 'Remove Chip Leaders' }).click();
  await zone('Bottom Strip').getByRole('button', { name: 'Add Element To Bottom Strip' }).click();
  await zone('Bottom Strip').getByRole('button', { name: 'Announcements Ticker', exact: true }).click();
  await expect(preview.getByRole('region', { name: 'Announcements Ticker' })).toContainText('Sample Announcement');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'test-results/clock-builder-phase-2-editor.png', fullPage: true });

  await editor.getByRole('button', { name: 'Save Preset', exact: true }).click();
  await expect(page.getByText('Preset Saved.', { exact: true })).toBeVisible();
  expect(state.presetDisplay.layout).toEqual({ version: 2, zones: {
    left: ['total_entries', 'players_remaining', 'average_stack', 'chips_in_play', 'custom_text'], center: ['next_level'],
    right: ['prize_pool', 'payouts', 'next_break', 'custom_image'], bottom: ['announcements_ticker'] },
    options: { total_entries: { when: 'final_table' }, average_stack: { when: 'near_bubble' },
      custom_text: { when: 'on_break', text: 'Good b Luck {players_remaining}' }, custom_image: { image: added.id } } });

  // Reload: the settings are what the editor starts from.
  await page.reload();
  await openBuilder();
  await expect(builder.getByLabel('Show Custom Text When')).toHaveValue('on_break');
  await expect(builder.getByLabel('Show Total Entries When')).toHaveValue('final_table');
  await expect(builder.getByLabel('Show Players Remaining When')).toHaveValue('always');
  await expect(zone('Left Rail').getByRole('group', { name: 'Custom Text Settings' }).getByLabel('Text', { exact: true })).toHaveValue('Good b Luck {players_remaining}');
  await expect(zone('Right Rail').getByRole('group', { name: 'Custom Image Settings' }).getByLabel('Image', { exact: true })).toHaveValue(added.id);

  // Reset To Default Layout clears every setting and stores no layout at all.
  await builder.getByRole('button', { name: 'Reset To Default Layout' }).click();
  await expect(builder.getByLabel('Show Total Entries When')).toHaveValue('always');
  await editor.getByRole('button', { name: 'Save Preset', exact: true }).click();
  await expect(page.getByText('Preset Saved.', { exact: true })).toBeVisible();
  expect(state.presetDisplay).not.toHaveProperty('layout');
});

// ---------------------------------------------------------------------------
// Clock Builder Phase 3: snap grid, per-tile styling, background and logo, readability, undo and versions.

// Every grid frame sits inside the board, no two overlap, text stays in its frame, and the timer is the largest frame.
async function expectGridFits(board: Locator) {
  const report = await board.evaluate(node => {
    const outer = node.getBoundingClientRect();
    const frames = [...node.children].map(el => ({ id: el.getAttribute('data-clock-tile') || el.getAttribute('data-clock-section') || (el.hasAttribute('data-clock-qr-cell') ? 'qr' : '?'), box: el.getBoundingClientRect(), el }));
    const inside = (el: Element, box: DOMRect) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      return text.width === 0 || (text.left >= box.left - .5 && text.right <= box.right + .5 && text.top >= box.top - .5 && text.bottom <= box.bottom + .5);
    };
    return frames.map(({ id, box, el }) => ({ id, area: box.width * box.height,
      inBoard: box.left >= outer.left - .5 && box.right <= outer.right + .5 && box.top >= outer.top - .5 && box.bottom <= outer.bottom + .5,
      apart: frames.every(other => other.el === el || other.box.right <= box.left + .5 || box.right <= other.box.left + .5 || other.box.bottom <= box.top + .5 || box.bottom <= other.box.top + .5),
      bad: [...el.querySelectorAll('h2, strong, span, small, b')].filter(t => t.children.length === 0 && t.textContent && !t.closest('[data-scrolling]')).filter(t => !inside(t, box)).map(t => t.outerHTML.slice(0, 120) + JSON.stringify(t.getBoundingClientRect()) + JSON.stringify(box)),
      fits: [...el.querySelectorAll('h2, strong, span, small, b')].filter(t => t.children.length === 0 && t.textContent && !t.closest('[data-scrolling]')).every(t => inside(t, box)),
      raised: getComputedStyle(el).boxShadow.includes('inset') && getComputedStyle(el).backgroundImage.includes('radial-gradient') }));
  });
  for (const frame of report) {
    expect(frame.inBoard, frame.id + ' stays on the board').toBe(true);
    expect(frame.apart, frame.id + ' overlaps no other frame').toBe(true);
    expect(frame.fits, frame.id + ' text stays inside its frame ' + JSON.stringify((frame as any).bad)).toBe(true);
    expect(frame.raised, frame.id + ' keeps the bevelled frame and glow').toBe(true);
  }
  const timer = report.find(frame => frame.id === 'timer')!;
  expect(timer.area, 'the timer stays the hero').toBe(Math.max(...report.map(frame => frame.area)));
  return report;
}

const styledGrid = () => {
  let layout: any = convertClockLayoutToGrid({ version: 1, zones: { left: ['total_entries', 'players_remaining', 'custom_text', 'rebuys'], center: ['next_level'],
    right: ['prize_pool', 'payouts', 'sponsor_logos'], bottom: ['chip_leaders'] } });
  layout = setClockTileOptions(layout, 'total_entries', { size: 'large', finish: 'cobalt', label: 'Entries' });
  layout = setClockTileOptions(layout, 'players_remaining', { hideLabel: true, finish: 'black_chrome' });
  layout = setClockTileOptions(layout, 'custom_text', { text: 'Welcome To The Room', finish: 'teal_edge' });
  layout = setClockTileOptions(layout, 'rebuys', { size: 'compact' });
  return setClockLook(layout, { background: 'img-1', dim: 60, logo: 'center' });
};

for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }, { width: 3840, height: 2160 }]) {
  test('a snap grid clock with styled tiles, a background and a moved logo fits at ' + size.width, async ({ page, context, baseURL }) => {
    await page.setViewportSize(size);
    const { state } = await screens(context, baseURL);
    state.presetDisplay = { layout: styledGrid() };
    await page.route('**/tournaments/' + a + '/floor-view?*', route => route.fulfill(richFloor({ preset: { id: 'navy', theme: {}, display_options: state.presetDisplay } })));
    await roomRecords(page, a);
    await page.goto('/commander/tournaments/' + a + '/clock-display');
    const board = page.locator('[data-clock-layout="grid"]');
    await expect(board).toBeVisible();
    await expect(page.locator('[data-clock-layout="custom"]')).toHaveCount(0);
    const tile = (id: string) => board.locator('[data-clock-tile="' + id + '"]');
    await expect(tile('total_entries')).toHaveText('Entries1,280');
    await expect(tile('players_remaining')).toHaveText('640');
    await expect(tile('custom_text')).toHaveText('Welcome To The Room');
    await expect(tile('total_entries')).toHaveAttribute('data-clock-finish', 'cobalt');
    await expect(tile('players_remaining')).toHaveAttribute('data-clock-finish', 'black_chrome');
    await expect(tile('custom_text')).toHaveAttribute('data-clock-finish', 'teal_edge');
    await expect(tile('rebuys')).not.toHaveAttribute('data-clock-finish');
    // Each finish keeps the frame and changes only its edge and glow.
    const edges = await board.evaluate(node => Object.fromEntries([...node.querySelectorAll('[data-clock-tile]')].map(el => [el.getAttribute('data-clock-tile'), getComputedStyle(el).backgroundImage])));
    expect(new Set([edges.total_entries, edges.players_remaining, edges.custom_text, edges.rebuys]).size).toBe(4);
    // Size emphasis: Large draws its number bigger than Compact in the same rail width.
    const px = (id: string) => tile(id).locator('strong').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    expect(await px('total_entries')).toBeGreaterThan(await px('rebuys'));
    // The cells follow the saved grid exactly.
    const cells = state.presetDisplay.layout.grid.cells;
    const placed = await board.evaluate(node => Object.fromEntries([...node.children].map(el => [el.getAttribute('data-clock-tile') || el.getAttribute('data-clock-section'), [getComputedStyle(el).gridColumnStart, getComputedStyle(el).gridRowStart]])));
    expect(placed.timer).toEqual([String(cells.timer[0] + 1), String(cells.timer[1] + 1)]);
    expect(placed.payouts).toEqual([String(cells.payouts[0] + 1), String(cells.payouts[1] + 1)]);
    // Background from the room's image library, dimmed, with the tiles letting a little of it through.
    const backdrop = () => board.evaluate(el => getComputedStyle(el.closest('[style*="--clock-bg"]')!).backgroundImage);
    await expect.poll(backdrop).toContain('data:image/png');
    expect(await backdrop()).toContain('rgba(0, 0, 0, 0.6)');
    // The room logo moved beside the event title.
    await expect(page.locator('[data-clock-logo="center"]')).toHaveCount(1);
    await expectGridFits(board);
    const footer = await page.locator('[data-tv-bottom-bar]').boundingBox();
    expect(footer!.y + footer!.height).toBeLessThanOrEqual(size.height + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true);
    await page.screenshot({ path: 'test-results/clock-grid-' + size.width + '.png' });
  });
}

test('Clock Elements places the board on a snap grid by keyboard, styles tiles, sets the background, checks readability, undoes and restores', async ({ page, context, baseURL }) => {
  const { state } = await screens(context, baseURL);
  await page.route('**/displays/slides*', route => route.fulfill({ json: { success: true, data: { slides: roomSlides } } }));
  const clock = await context.newPage();
  await clock.route('**/tournaments/' + a + '/floor-view?*', route => route.fulfill(richFloor({ preset: { id: 'navy', theme: { text: state.presetColor }, display_options: state.presetDisplay } })));
  await clock.clock.install();
  await clock.goto('/commander/tournaments/' + a + '/clock-display');
  await expect(clock.locator('[data-clock-layout="grid"]')).toHaveCount(0);
  await expect(clock.locator('[data-clock-board="premium"]')).toBeVisible();
  await clock.clock.pauseAt(new Date(Date.now() + 1000));

  await page.setViewportSize({ width: 1100, height: 1500 });
  await page.goto('/commander/displays?filter=clock&advanced=1');
  const editor = page.getByRole('region', { name: 'Preset Editor' });
  const openBuilder = async () => {
    const gallery = page.getByRole('region', { name: 'Preset Gallery' });
    await gallery.getByRole('button', { name: /My Presets/ }).click();
    await gallery.getByRole('button', { name: 'Screen Theme', exact: true }).click();
    await gallery.getByRole('button', { name: 'Customize Preset' }).click();
    await editor.getByRole('button', { name: 'Elements', exact: true }).click();
  };
  await openBuilder();
  const builder = editor.getByRole('region', { name: 'Clock Elements' });
  const preview = editor.getByRole('group', { name: 'Clock Theme Preview' });
  const mode = builder.getByRole('group', { name: 'Layout Mode' });
  await expect(mode.getByRole('button', { name: 'Four Zones' })).toHaveAttribute('aria-pressed', 'true');
  await expect(builder.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();

  // One step converts the four zones to the grid; the preview draws the same tiles on it.
  await mode.getByRole('button', { name: 'Snap Grid' }).click();
  const canvas = builder.getByRole('group', { name: 'Grid Placement' });
  const item = (id: string) => canvas.locator('[data-grid-item="' + id + '"]');
  await expect(item('timer')).toHaveAttribute('data-grid-cell', '3,0,6,5');
  await expect(item('total_entries')).toHaveAttribute('data-grid-cell', '0,0,3,2');
  await expect(item('qr')).toHaveAttribute('data-grid-cell', '9,7,3,1');
  const gridBoard = preview.locator('[data-clock-layout="grid"]');
  await expect(gridBoard).toBeVisible();
  // Seven rail tiles, the chip leaders strip and the blinds panel's Next Level.
  await expect(gridBoard.locator('[data-clock-tile]')).toHaveCount(9);

  // Keyboard: arrows move, Shift with an arrow resizes; a refused change says why.
  const status = builder.getByRole('region', { name: 'Snap Grid' }).getByRole('status');
  await item('total_entries').focus();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(status).toHaveText('That Space Is Taken');
  await page.keyboard.press('ArrowLeft');
  await expect(status).toHaveText('That Is The Edge Of The Board');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await expect(item('total_entries')).toHaveAttribute('data-grid-cell', '1,0,2,2');
  await expect(status).toHaveText('');
  await expect(gridBoard.locator('[data-clock-tile="total_entries"]')).toHaveCSS('grid-column-start', '2');
  await item('timer').focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(status).toHaveText('Timer Is At Its Smallest Size');
  await expect(item('timer')).toHaveAttribute('data-grid-cell', '3,0,5,5');
  // The buttons do the same for the chosen frame.
  await builder.getByRole('button', { name: 'Shorter Timer' }).click();
  await builder.getByRole('button', { name: 'Shorter Timer' }).click();
  await expect(item('timer')).toHaveAttribute('data-grid-cell', '3,0,5,3');
  await builder.getByRole('button', { name: 'Shorter Timer' }).click();
  await expect(status).toHaveText('Timer Is At Its Smallest Size');

  // Undo and redo: shortcuts and buttons, one step each.
  await item('timer').focus();
  await page.keyboard.press('Control+z');
  await expect(item('timer')).toHaveAttribute('data-grid-cell', '3,0,5,4');
  await page.keyboard.press('Control+Shift+z');
  await expect(item('timer')).toHaveAttribute('data-grid-cell', '3,0,5,3');
  await builder.getByRole('button', { name: 'Undo', exact: true }).click();
  await builder.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(item('timer')).toHaveAttribute('data-grid-cell', '3,0,5,5');
  await builder.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(item('timer')).toHaveAttribute('data-grid-cell', '3,0,5,4');
  await builder.getByRole('button', { name: 'Taller Timer' }).click();
  await expect(builder.getByRole('button', { name: 'Redo', exact: true })).toBeDisabled();

  // Per-tile styling: label, hidden label, size and frame.
  const left = builder.getByRole('region', { name: 'Left Rail', exact: true });
  const entries = left.getByRole('group', { name: 'Total Entries Settings' });
  await entries.getByLabel('Label', { exact: true }).pressSequentially('Entries');
  await entries.getByLabel('Total Entries Size').selectOption({ label: 'Large' });
  await entries.getByLabel('Total Entries Frame').selectOption({ label: 'Cobalt' });
  await left.getByRole('group', { name: 'Players Remaining Settings' }).getByLabel('Hide Players Remaining Label').check();
  await expect(gridBoard.locator('[data-clock-tile="total_entries"]')).toHaveText('Entries128');
  await expect(gridBoard.locator('[data-clock-tile="total_entries"]')).toHaveAttribute('data-clock-finish', 'cobalt');
  await expect(gridBoard.locator('[data-clock-tile="players_remaining"]')).toHaveText('64');
  // Typing a label is one undo step: four undos take back the label, size, frame and hidden label.
  for (let i = 0; i < 4; i++) await builder.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(gridBoard.locator('[data-clock-tile="total_entries"]')).toHaveText('Total Entries128');
  await expect(entries.getByLabel('Label', { exact: true })).toHaveValue('');
  await expect(gridBoard.locator('[data-clock-tile="players_remaining"]')).toHaveText('Players Remaining64');
  for (let i = 0; i < 4; i++) await builder.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(entries.getByLabel('Label', { exact: true })).toHaveValue('Entries');
  await expect(gridBoard.locator('[data-clock-tile="total_entries"]')).toHaveText('Entries128');

  // Sample moments work on the grid too.
  const moments = editor.getByRole('group', { name: 'Sample Scene' });
  for (const moment of ['Bubble', 'Break', 'Final Table', 'Large Numbers', 'Level 1']) {
    await moments.getByRole('button', { name: moment, exact: true }).click();
    await expect(gridBoard).toBeVisible();
    await expectGridFits(gridBoard);
  }

  // Background from the room's image library, with its dim, and the logo moved.
  await editor.getByRole('button', { name: 'Brand', exact: true }).click();
  const look = editor.getByRole('region', { name: 'Clock Look' });
  await look.getByLabel('Background Image', { exact: true }).selectOption({ label: 'Series Poster' });
  await look.getByLabel('Background Dim').selectOption({ label: 'Heavy' });
  await look.getByRole('group', { name: 'Room Logo Position' }).getByRole('button', { name: 'Right Side', exact: true }).click();
  await expect.poll(() => preview.evaluate(el => getComputedStyle(el).backgroundImage)).toContain('rgba(0, 0, 0, 0.8)');
  expect(await preview.evaluate(el => getComputedStyle(el).backgroundImage)).toContain('data:image/png');
  await expect(preview.locator('[data-clock-logo="right"]')).toHaveCount(1);

  // Readability: judged at the room's TV; a far viewing distance flags small tiles next to each one.
  await editor.getByRole('button', { name: 'Elements', exact: true }).click();
  const check = builder.getByRole('region', { name: 'Readability Check' });
  await expect(check.locator('[data-readability-count]')).toHaveText('All Readable');
  await check.getByLabel('Check Viewing Distance').selectOption({ label: '50 Ft' });
  await expect(check.locator('[data-readability-count]')).not.toHaveText('All Readable');
  const flagged = await builder.locator('[data-readability-warning]').evaluateAll(list => list.map(el => el.getAttribute('data-readability-warning')));
  expect(flagged.length).toBeGreaterThan(0);
  await expect(builder.locator('[data-readability-warning]').first()).toHaveText('Hard To Read From 50 Ft On A 65 In TV');
  // The flag carries the size the words would have on that TV and the size they need.
  const sizes = await builder.locator('[data-readability-warning]').first().evaluate(el => [Number(el.getAttribute('data-tv-px')), Number(el.getAttribute('data-need-px'))]);
  expect(sizes[0]).toBeLessThan(sizes[1]);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'test-results/clock-builder-phase-3-editor.png', fullPage: true });

  // Saving shows the warning and lets the room save anyway.
  await editor.getByRole('button', { name: 'Save Preset', exact: true }).click();
  const warning = editor.getByRole('alert', { name: 'Readability Warning' });
  await expect(warning).toContainText('Hard To Read On The TV');
  await expect(page.getByText('Preset Saved.', { exact: true })).toHaveCount(0);
  await warning.getByRole('button', { name: 'Save Anyway' }).click();
  await expect(page.getByText('Preset Saved.', { exact: true })).toBeVisible();
  const saved = state.presetDisplay;
  expect(saved.layout.version).toBe(3);
  expect(saved.layout.grid.cells.timer).toEqual([3, 0, 5, 5]);
  expect(saved.layout.grid.cells.total_entries).toEqual([1, 0, 2, 2]);
  expect(saved.layout.options).toEqual({ total_entries: { label: 'Entries', size: 'large', finish: 'cobalt' }, players_remaining: { hideLabel: true } });
  expect(saved.layout.look).toEqual({ background: 'img-1', dim: 80, logo: 'right', distance: 50 });
  expect(saved.layout_history.map((entry: any) => Boolean(entry.layout))).toEqual([true, false]);

  // The already open clock receives the saved grid.
  await expect(clock.locator('[data-clock-layout="grid"]')).toBeVisible();
  await expect(clock.locator('[data-clock-tile="total_entries"]')).toHaveText('Entries1,280');
  await expect(clock.locator('[data-clock-logo="right"]')).toHaveCount(1);

  // Reload: the grid, styling and versions are what the editor starts from.
  await page.reload();
  await openBuilder();
  await expect(mode.getByRole('button', { name: 'Snap Grid' })).toHaveAttribute('aria-pressed', 'true');
  await expect(item('timer')).toHaveAttribute('data-grid-cell', '3,0,5,5');
  await expect(left.getByRole('group', { name: 'Total Entries Settings' }).getByLabel('Total Entries Frame')).toHaveValue('cobalt');
  const versions = builder.getByRole('region', { name: 'Saved Versions' });
  await expect(versions.getByRole('listitem')).toHaveCount(2);
  await expect(versions.getByRole('listitem').nth(1)).toContainText('Default Board');
  // Restore the earlier version, then undo the restore.
  await versions.getByRole('button', { name: 'Restore Version 2' }).click();
  await expect(preview.locator('[data-clock-layout]')).toHaveCount(0);
  await expect(mode.getByRole('button', { name: 'Four Zones' })).toHaveAttribute('aria-pressed', 'true');
  await builder.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(preview.locator('[data-clock-layout="grid"]')).toBeVisible();
  await versions.getByRole('button', { name: 'Restore Version 2' }).click();
  await editor.getByRole('button', { name: 'Save Preset', exact: true }).click();
  await expect(page.getByText('Preset Saved.', { exact: true })).toBeVisible();
  expect(state.presetDisplay).not.toHaveProperty('layout');
  expect(state.presetDisplay.layout_history).toHaveLength(3);
  // The open clock's sync allows one refresh per 500ms and runs a second one on a timer; this page's clock is frozen, so let it pass.
  await clock.clock.runFor(600);
  await expect(clock.locator('[data-clock-layout="grid"]')).toHaveCount(0);
  await expect(clock.locator('[data-clock-board="premium"]')).toBeVisible();
});

test('completed clock stops and hands off only in auto-follow mode with wall preferences intact', async ({ page, context, baseURL }) => {
  const { state, writes } = await screens(context, baseURL);
  state.eventStatus = 'completed';
  state.seconds = 0;
  await page.clock.install();
  const pinned = '/commander/tournaments/' + a + '/clock-display?venue_id=990001&muted=1&orientation=landscape';
  await page.goto(pinned);
  await expect(page.locator('[data-clock-result="completed"]')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Tournament Results QR Code' })).toBeVisible();
  await page.clock.fastForward(16000);
  await expect(page).toHaveURL(new RegExp(a + '/clock-display'));
  await page.goto(pinned + '&auto_follow=1&fallback=waitlist');
  await expect(page.getByRole('status').filter({ hasText: 'Checking For The Next Tournament' })).toBeVisible();
  state.liveEvent = events[1];
  state.seconds = 105;
  await page.clock.fastForward(16000);
  await expect(page).toHaveURL(new RegExp(b + '/clock-display'));
  await expect(page.getByText('Night Flight', {exact:true}).first()).toBeVisible();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    venue_id: '990001', auto_follow: '1', muted: '1', orientation: 'landscape', fallback: 'waitlist',
  });
  expect(writes.filter(path => path.endsWith('/clock'))).toEqual([]);
});

test('completed private tournament hides a results QR that would fail signed out', async ({ page, context, baseURL }) => {
  const { state } = await screens(context, baseURL);
  state.eventStatus = 'completed';
  state.publicResults = false;
  await page.goto('/commander/tournaments/' + a + '/clock-display?venue_id=990001');
  await expect(page.locator('[data-clock-result="completed"]')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Tournament Results QR Code' })).toHaveCount(0);
});

test('cancelled event suppresses the results QR and the clock controls', async ({ page, context, baseURL }) => {
  const { state, writes } = await screens(context, baseURL);
  state.eventStatus = 'cancelled';
  await page.goto('/commander/tournaments/' + a + '/clock-display?venue_id=990001');
  await expect(page.locator('[data-clock-result="cancelled"]')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Tournament Results QR Code' })).toHaveCount(0);
  await expect(page.locator('[data-clock-staff-controls]')).toHaveCount(0);
  await page.keyboard.press('Space');
  expect(writes.filter(path => path.endsWith('/clock'))).toEqual([]);
});

test('live clock keeps following while idle and an empty queue never covers a called seat', async ({ page, context, baseURL }) => {
  await screens(context, baseURL);
  const table = { id: 'fixture-table', table_number: 1, status: 'in_use', game_type: 'NLH', stakes: '1/3' };
  const calls: unknown[] = [];
  await page.route('**/api/commander/tables?*', route => route.fulfill({ json: { success: true, data: { tables: [table] } } }));
  await page.route('**/api/commander/waitlist?*', route => route.fulfill({ json: { success: true, data: { waitlist: calls } } }));
  await page.goto('/commander/displays/live-clock?venue_id=990001&fallback=waitlist');
  await expect(page.locator('[data-tv-smart-fallback="waitlist"] iframe')).toBeVisible();
  await expect(page).toHaveURL(/displays\/live-clock/);
  const board = '/commander/displays/waitlist?venue_id=990001&fallback=promotions';
  await page.goto(board);
  await expect(page.locator('[data-tv-smart-fallback="promotions"] iframe')).toBeVisible();
  calls.push({ id: 'call', status: 'called', player_name: 'Fixture Player', game_type: 'NLH', stakes: '1/3', called_table_number: 1, last_called_at: new Date().toISOString() });
  await page.reload();
  await expect(page.getByText('Now Calling', {exact:true})).toBeVisible();
  await expect(page.locator('[data-tv-smart-fallback]')).toHaveCount(0);
});
