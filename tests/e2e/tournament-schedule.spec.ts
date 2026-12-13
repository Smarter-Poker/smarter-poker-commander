import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', timezoneId: 'America/Chicago', video: 'off' });

async function scheduleFixture(context: BrowserContext, baseURL: string | undefined, start = '2099-12-10T23:00:00Z') {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw Error('Use a local fixture server');
  const zone = 'America/New_York';
  const id = 'e1100000-0000-0000-0000-000000000001';
  const venue = 990001;
  const event = { id, venue_id: venue, name: 'Schedule Qualification', scheduled_start: start, status: 'registration', blind_structure: [{big_blind:100, small_blind:50, duration:15}], late_registration_levels:1, current_entries: 6, max_entries: 40 };
  const changes = [
    { id, name: event.name, before: event.scheduled_start, after: '2099-12-11T00:00:00Z' },
    { id: 'e1100000-0000-0000-0000-000000000002', name: event.name, before: '2099-12-11T23:00:00Z', after: '2099-12-12T00:00:00Z' },
  ];
  const requests: Record<string, unknown>[] = [];
  const dateWrites: { path: string; body: Record<string, unknown> }[] = [];
  const listFilters: (string | null)[] = [];
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.addInitScript(({ zone, venue }) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'synthetic-director', venue_id: venue, role: 'owner', display_name: 'Director', venue_name: 'Qualification Club', auth_type: 'pin', pin_verified: true, sig: 'invalid-local-test-only', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: venue, time_zone: zone }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: venue, name: 'Qualification Club', timezone: zone }));
  }, { zone, venue });
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      let data: unknown = {};
      if (path === '/tournaments') {
        listFilters.push(url.searchParams.get('test_data'));
        data = { tournaments: [event] };
      }
      if (path === '/tournaments/' + id) data = { tournament: event };
      if (path === '/freerolls') data = { freerolls: [] };
      if (path === '/leagues') data = { leagues: [] };
      if ((req.method() === 'PUT' && path === '/tournaments/' + id)
          || (req.method() === 'POST' && [`/tournaments/${id}/clone`, '/freerolls'].includes(path))) {
        dateWrites.push({ path, body: req.postDataJSON() });
      }
      if (path === '/tournaments/' + id + '/tables') data = { assigned_tables: [{max_seats:8}] };
      if (path === '/displays') data = { displays: [
        {device_id:'Wall TV', device_type:'tv', display_mode:'clock', clock_tournament_id:id, is_online:true},
        {device_id:'Other Flight TV', device_type:'tv', display_mode:'clock', clock_tournament_id:'other-flight'}
      ] };
      if (path === '/tournaments/templates') data = { templates: [] };
      if (path === '/settings') data = { venue_id: venue, room_open: true, venue_profile: { id: venue, name: 'Qualification Club' } };
      if (path === `/tournaments/${id}/schedule`) {
        const body = req.postDataJSON();
        requests.push(body);
        if (body.action === 'apply') event.scheduled_start = changes[0].after;
        data = changes;
      }
      return route.fulfill({ status: 200, headers, json: { success: true, data } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ status: 200, headers, json: url.pathname.endsWith('/poker_venues') ? { timezone: zone } : [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return { id, venue, requests, listFilters, changes, dateWrites };
}

test('director previews a recurring venue-time change and confirms it before the list reloads', async ({ page, context, baseURL }) => {
  const { id, venue, requests, listFilters, changes } = await scheduleFixture(context, baseURL);
  await page.goto('/commander/tournaments');
  const row = page.locator('[data-tournament-card]').filter({ hasText: 'Schedule Qualification' });
  await expect(row.locator('time')).toHaveAttribute('title', '6:00 PM EST venue · 5:00 PM CST local');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.getByLabel('Filter Test Data').selectOption('only');
  await expect.poll(() => listFilters.at(-1)).toBe('only');
  await page.getByRole('button', { name: /From Template/i }).click();
  await expect(page).toHaveURL(/\/commander\/tournament-settings/);
  await page.goBack();
  await expect(page.getByLabel('Filter Test Data')).toHaveValue('only');
  await row.click();
  const readinessControl = page.getByRole('button', {name: 'Event Readiness',exact:true});
  await expect(readinessControl).toHaveCSS('box-shadow', /inset.*0px [2-9]px/);
  await readinessControl.click();
  const readiness = page.getByRole('dialog', {name: 'Event Readiness'});
  await expect(readiness.getByText('8 Seats Across 1 Assigned Table')).toBeVisible();
  await expect(readiness.getByText('Wall TV · Online')).toBeVisible();
  await expect(readiness.getByText('Other Flight TV')).toHaveCount(0);
  await readiness.getByRole('link', {name:/Registration Cutoff/}).click();
  await expect(page).toHaveURL(new RegExp(id + '/settings\\?tab=config'));
  await expect(page.getByLabel('Registration Cutoff (Levels)', {exact:true})).toBeVisible();
  await page.goBack();
  await expect(readiness).toBeVisible();
  await readiness.getByRole('button',{name:'Close'}).click();
  await row.click();
  await page.getByRole('button', { name: 'More tournament actions' }).click();
  await expect(page.getByText('6:00 PM EST venue · 5:00 PM CST local')).toBeVisible();
  await page.getByRole('button', { name: /^Edit Schedule$/i }).click();
  const dialog = page.getByRole('dialog', { name: /^Edit Schedule$/i });
  await dialog.getByLabel(/New Start/i).fill('2099-12-10T19:00');
  await dialog.getByLabel(/Apply To/i).selectOption('future');
  await dialog.getByRole('button', { name: /^Preview Changes$/i }).click();
  await expect(dialog.getByText(/2 events will move/i)).toBeVisible();
  expect(requests.map(r => r.action)).toEqual(['preview']);
  await dialog.getByRole('button', { name: /^Apply Changes$/i }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row.locator('time')).toHaveAttribute('title', '7:00 PM EST venue · 6:00 PM CST local');
  await expect(row.locator('time')).toContainText('7:00 PM');
  expect(requests[1]).toMatchObject({ action: 'apply', expected: changes, scope: 'future', venue_id: venue, local_start: '2099-12-10T19:00' });
});

test('Manager, Maintenance and Free Rolls save venue wall times across DST on a remote device', async ({ page, context, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-03-07T17:00:00Z'));
  const { id, dateWrites } = await scheduleFixture(context, baseURL, '2026-03-08T00:00:00Z');

  await page.goto('/commander/tournaments');
  await page.locator('[data-tournament-card]').filter({ hasText: 'Schedule Qualification' }).click();
  await page.getByRole('button', { name: 'More tournament actions' }).click();
  await page.getByRole('button', { name: 'Clone Tournament', exact: true }).click();
  const managerClone = page.getByLabel('New Start Date And Time (America/New_York)', { exact: true });
  await expect(managerClone).toHaveValue('2026-03-14T19:00');
  await page.getByRole('button', { name: 'Clone', exact: true }).click();
  await expect.poll(() => dateWrites[0]).toMatchObject({
    path: `/tournaments/${id}/clone`, body: { scheduled_start: '2026-03-14T23:00:00.000Z' },
  });

  await page.goto('/commander/tournament-maintenance');
  await page.getByRole('button', { name: 'Reschedule', exact: true }).click();
  const reschedule = page.getByLabel('New Start Date And Time (America/New_York)', { exact: true });
  await expect(reschedule).toHaveValue('2026-03-07T19:00');
  await reschedule.fill('2026-03-08T02:30');
  await page.getByRole('button', { name: 'Save Date', exact: true }).click();
  await expect(page.getByText('Enter A Valid Start Date And Time At The Venue.')).toBeVisible();
  expect(dateWrites).toHaveLength(1);
  await reschedule.fill('2026-03-08T19:00');
  await page.getByRole('button', { name: 'Save Date', exact: true }).click();
  await expect.poll(() => dateWrites[1]).toMatchObject({
    path: `/tournaments/${id}`, body: { scheduled_start: '2026-03-08T23:00:00.000Z' },
  });

  await page.getByRole('button', { name: 'Clone', exact: true }).click();
  const calendarClone = page.getByLabel('Start Date And Time (America/New_York)', { exact: true });
  await expect(calendarClone).toHaveValue('2026-03-14T19:00');
  await page.locator('button').filter({ hasText: /^Clone$/ }).last().click();
  await expect.poll(() => dateWrites[2]).toMatchObject({
    path: `/tournaments/${id}/clone`, body: { scheduled_start: '2026-03-14T23:00:00.000Z' },
  });

  await page.goto('/commander/leagues?tab=freerolls');
  await page.getByRole('button', { name: 'New Free Roll', exact: true }).click();
  await page.getByPlaceholder('Free Roll Name *').fill('Venue Time Qualification');
  await page.getByLabel('Event Date (America/New_York)', { exact: true }).fill('2026-03-14T19:00');
  await page.getByRole('button', { name: 'Create Free Roll', exact: true }).click();
  await expect.poll(() => dateWrites[3]).toMatchObject({
    path: '/freerolls', body: { scheduled_date: '2026-03-14T23:00:00.000Z' },
  });
});

test('a delayed Calendar refresh cannot discard the month selected by staff', async ({ page, context, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-03-07T17:00:00Z'));
  await scheduleFixture(context, baseURL);
  let marchRequests = 0;
  let receivedRefresh!: () => void;
  let releaseRefresh!: () => void;
  const refreshReceived = new Promise<void>(resolve => { receivedRefresh = resolve; });
  const refreshReleased = new Promise<void>(resolve => { releaseRefresh = resolve; });
  await page.route('**/api/commander/tournaments?**', async route => {
    const fromDate = new URL(route.request().url()).searchParams.get('from_date');
    const april = fromDate === '2026-03-31';
    if (!april && ++marchRequests === 2) {
      receivedRefresh();
      await refreshReleased;
      if (route.request().failure()) return;
    }
    await route.fulfill({ json: { success: true, data: { tournaments: [{
      id: april ? 'april-fixture' : 'march-fixture',
      name: april ? 'April Event' : 'March Event',
      status: 'scheduled',
      scheduled_start: april ? '2026-04-10T22:00:00Z' : '2026-03-07T23:00:00Z',
    }] } } });
  });

  await page.goto('/commander/tournament-maintenance');
  await page.getByRole('button', { name: 'Agenda', exact: true }).click();
  await expect(page.getByText('March Event', { exact: true })).toBeVisible();
  const oldRequest = page.waitForRequest(req => req.url().includes('from_date=2026-02-28'));
  await page.evaluate(() => {
    const channel = new BroadcastChannel('commander-sync');
    channel.postMessage({ type: 'data-changed', entity: 'tournaments', tabId: 'staff-tab-fixture', ts: Date.now() });
    channel.close();
  });
  const old = await oldRequest;
  await refreshReceived;
  const oldResponse = old.response();
  try {
    await page.getByRole('button', { name: 'Next Month', exact: true }).click();
    await expect(page.getByText('April Event', { exact: true })).toBeVisible();
  } finally {
    releaseRefresh();
  }
  expect(await oldResponse).toBeNull();
  await expect.poll(() => old.failure()?.errorText).toMatch(/aborted|cancelled/i);
  await expect(page.getByText('April Event', { exact: true })).toBeVisible();
});

test('League standings refresh on reopen and ignore a superseded request', async ({ page, context, baseURL }) => {
  await scheduleFixture(context, baseURL);
  await page.route('**/api/commander/leagues?**', route => route.fulfill({
    json: { success: true, data: { leagues: [{ id: 'winter-fixture', name: 'Winter Series', status: 'active' }] } },
  }));

  let loads = 0;
  let releaseOld!: () => void;
  const oldReleased = new Promise<void>(resolve => { releaseOld = resolve; });
  const standingsPath = '**/api/commander/leagues/winter-fixture/standings';
  await page.route(standingsPath, async route => {
    const load = ++loads;
    if (load === 2) await oldReleased;
    if (route.request().failure()) return;
    if (load === 4) return route.fulfill({ status: 503, json: { success: false, error: { message: 'Could Not Load Standings' } } });
    await route.fulfill({
      json: { success: true, data: { standings: [{ player_id: 'league-player', player_name: 'Casey', points: load * 10 }] } },
    });
  });

  await page.goto('/commander/leagues');
  const league = page.getByRole('button', { name: /Winter Series/ });
  await league.click();
  await expect(page.getByText('10 Pts', { exact: true })).toBeVisible();

  await league.click();
  const oldRequested = page.waitForRequest(standingsPath);
  await league.click();
  try {
    const old = await oldRequested;
    const oldResponse = old.response();
    await league.click();
    await league.click();
    await expect(page.getByText('30 Pts', { exact: true })).toBeVisible();
    expect(await oldResponse).toBeNull();
  } finally {
    releaseOld();
  }
  await expect(page.getByText('30 Pts', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const channel = new BroadcastChannel('commander-sync');
    channel.postMessage({ type: 'data-changed', entity: 'tournaments', tabId: 'league-score-tab', ts: Date.now() });
    channel.close();
  });
  await expect(page.getByRole('alert').filter({ hasText: 'Could Not Load Standings' })).toBeVisible();
  const exportButton = page.getByRole('button', { name: 'Export CSV', exact: true });
  await expect(exportButton).toBeDisabled();
  await page.getByRole('button', { name: 'Try Again', exact: true }).click();
  await expect(page.getByText('50 Pts', { exact: true })).toBeVisible();
  await expect(exportButton).toBeEnabled();
});

test('manager separates venue days, keeps all upcoming starts and shows the selected event', async ({ page, context, baseURL }) => {
  await page.clock.setFixedTime(new Date('2026-12-13T16:00:00Z'));
  const { venue } = await scheduleFixture(context, baseURL);
  const event = { venue_id: venue, status: 'scheduled', tournament_type: 'turbo', buyin_amount: 60, buyin_fee: 10 };
  await page.route('**/api/commander/tournaments?**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('view') !== 'manager') return route.fallback();
    const next = '00000000-0000-0000-0000-000000000003';
    const second = params.get('after') === next;
    const tournaments = second ? [
      { ...event, id: '4', name: 'Midnight Special', scheduled_start: '2026-12-14T05:00:00Z' },
      { ...event, id: '5', name: 'Recent', status: 'completed', ended_at: '2026-11-13T16:00:01Z' },
      { ...event, id: '6', name: 'Old', status: 'completed', ended_at: '2026-11-13T15:59:59Z' },
    ] : [
      { ...event, id: '1', name: 'Overnight', status: 'paused', scheduled_start: '2026-12-13T04:30:00Z' },
      { ...event, id: '2', name: 'Noon Turbo', status: 'registration', scheduled_start: '2026-12-13T17:00:00Z', prize_pool: 1200 },
      { ...event, id: next, name: 'Last Flight', scheduled_start: '2026-12-14T04:30:00Z', prize_pool: 2400 },
    ];
    return route.fulfill({ json: { success: true, data: { tournaments, next_cursor: second ? null : next } } });
  });
  await page.goto('/commander/tournaments');
  const rows = page.locator('[data-tournament-card]');
  await expect(page.locator('.cmd-metric-card .cmd-metric-value')).toHaveText(['1', '3', '1']);
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Noon Turbo');
  await expect(page.getByLabel('Filter Test Data')).toHaveCount(0);
  await rows.last().click();
  const details = page.getByLabel('Tournament details', { exact: true });
  await expect(details.getByRole('heading', { name: 'Last Flight' })).toBeVisible();
  await expect(details.getByText('$2,400')).toBeVisible();
  await expect(details.getByText('$60 + $10')).toBeVisible();
  if (await details.getAttribute('role') === 'dialog') await details.getByRole('button', { name: 'Close details' }).click();
  const groups = page.getByRole('group', { name: 'Tournament groups' });
  await groups.getByRole('button', { name: /Future Events/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Midnight Special');
  await groups.getByRole('button', { name: /Active/ }).click();
  await expect(rows).toContainText('Overnight');
  await page.locator('.cmd-metric-card').filter({ hasText: 'Upcoming' }).click();
  await expect(rows).toHaveCount(3);
  await page.locator('.cmd-metric-card').filter({ hasText: 'Completed' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Recent');
});
