import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });
const a = 'a0000000-0000-4000-8000-000000000001';
const b = 'b0000000-0000-4000-8000-000000000002';
const blinds = [
  { small_blind: 75, big_blind: 150, ante: 150, duration: 12 },
  { is_break: true, duration: 7, label: 'Color up' },
  { small_blind: 100, big_blind: 200, ante: 200, duration: 14 },
];
const events = [a, b].map((id, i) => ({ id, venue_id: 990001, name: ['Thursday Open', 'Night Flight'][i], status: 'running', blind_structure: blinds, settings: { clock_preset_id: 'navy' } }));

async function screens(context: BrowserContext, baseURL?: string, publicScreen = false) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic screen fixtures require a local server.');
  const device = { device_id: 'rail-tv', device_type: 'tv', device_name: 'Rail TV', venue_id: 990001, display_mode: 'clock', clock_tournament_id: a, reported_screen: 'clock', reported_tournament_id: b as string | null, reported_at: new Date().toISOString(), is_online: true, last_heartbeat: new Date().toISOString() };
  const observedEvents: string[] = [];
  const state = { offline: false, feedUnavailable: false, floorUnavailable: false, status: 'running', seconds: 105, level: 0, breakEnd: null as string | null, presetId: 'navy', presetColor: '#86DAFF', presetTheme: {} as Record<string, string>, cycle: false, floor: { dealer_rotation_tables: [] as number[], table_breaks: [] as number[] } };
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
      const currentPreset = { id: state.presetId, name: 'Screen Theme', is_default: true, theme: { ...state.presetTheme, text: state.presetColor }, display_options: { screen_cycle_enabled: state.cycle, screen_cycle_interval: 5 } };
      if (path === '/clock-presets') {
        if (req.method() === 'PUT') {
          state.presetTheme = req.postDataJSON().theme;
          state.presetColor = state.presetTheme.text;
          data = { ...currentPreset, theme: state.presetTheme };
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
        data = { venue_id:990001, venue_name:'Screen Test Room', venue_logo_url:'/fixture-venue-logo.svg' };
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
        server_now_ms: Date.now(), tournament: { ...event, settings: { clock_preset_id: state.presetId } },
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

test('a selected event and saved preset render the level and scheduled break without clock writes', async ({ page, context, baseURL }) => {
  const { writes } = await screens(context, baseURL);
  await page.goto('/commander/clock-setup');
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
      await expect(clock.getByText(/BBA 150/).first()).toBeVisible();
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
  await page.goto('/commander/displays?filter=clock');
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
  await expect(tv.getByText('100 / 200',{exact:true})).toBeVisible();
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
    await expect(leaders.getByText('Stack 10',{exact:true}).first()).toBeAttached();
    await expect(leaders.getByText('Stack 11',{exact:true})).toHaveCount(0);
    const footer=await page.locator('[data-tv-bottom-bar]').boundingBox();
    expect(footer!.y+footer!.height).toBeLessThanOrEqual(size.height+1);
    await page.screenshot({path:'test-results/premium-clock-'+size.width+'.png'});
  });
}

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
  await page.goto('/commander/displays?filter=clock');
  const editor=page.getByRole('region',{name:'Clock Colors'});
  await expect(editor.getByLabel('Saved Clock Theme')).toHaveValue('navy');
  await editor.getByRole('button',{name:'Background: Deep Red',exact:true}).click();
  await editor.getByRole('button',{name:'Accent And Level Info: Red',exact:true}).click();
  await editor.getByRole('button',{name:'Save Clock Colors',exact:true}).click();
  await expect(editor.getByRole('status')).toHaveText('Clock Colors Saved.');
  expect(state.presetTheme.background).toBe('#2A0A0A');
  expect(state.presetTheme.accent).toBe('#EF4444');
  expect(writes.filter(p=>p==='/clock-presets')).toHaveLength(1);
  for (const clock of openClocks) {
    await expect.poll(()=>clock.locator('[data-clock-section="timer"]').evaluate(el=>getComputedStyle(el).getPropertyValue('--clock-bg').trim()),{timeout:2000}).toBe('#2A0A0A');
    await clock.close();
  }
  await page.reload();
  await expect(editor.getByRole('button',{name:'Background: Deep Red',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.goto('/commander/tournaments/'+a+'/clock-display');
  await expect(page.locator('[data-clock-board="premium"]')).toBeVisible();
  await expect.poll(()=>page.locator('[data-clock-section="timer"]').evaluate(el=>getComputedStyle(el).getPropertyValue('--clock-bg').trim())).toBe('#2A0A0A');
});
