import { expect, test, type BrowserContext } from '@playwright/test';

const event = { id: 'td-fixture', name: 'Floor Rehearsal', status: 'running', venue_id: 990001 };
const ticketId = 'aabbee11-2222-4444-8888-333333333333';
const base = `/commander/td/${event.id}`;

async function room(context: BrowserContext, baseURL?: string, initialStatus = 'running', loseFirstReply = false) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error('Local browser rehearsal only');
  const entry = { entry_id: ticketId, user_id: null, player_name: 'Sam Flooor', status: 'active', table_number: 1, seat_number: 4, current_chips: 25000 };
  const submissions: string[] = [];
  await context.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'fixture', venue_id: 990001, role: 'owner', auth_type: 'pin', pin_verified: true, sig: 'fixture-only', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_subscription', JSON.stringify({venue_id: 990001, tier:'enterprise', status:'active'}));
    localStorage.setItem('commander_venue', JSON.stringify({id:990001,name:'Rehearsal Room',timezone:'America/Chicago'}));
    localStorage.setItem('commander_td_auto_print_ticket', 'false');
  });
  await context.routeWebSocket('**/*', ws => ws.close());
  await context.route('**/*', async route => {
    const req = route.request();
    const u = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({status:204,headers});
    if (u.pathname.startsWith('/api/')) {
      let data: unknown = {};
      if (u.pathname.endsWith('/floor-view')) {
        const tables = [1,2,3].map(n => ({table_number:n, max_seats:9, available_seats: n===entry.table_number ? 8:9, players:n===entry.table_number ? [entry]:[]}));
        data = { tournament:event, stats:{}, tables, entries:[entry],
          entries_page:{offset:0,returned:1,total:1,has_more:false,next_offset:null} };
      } else if (u.pathname.endsWith('/chips')) {
        const body = req.postDataJSON();
        expect(body.expected_chips).toBe(entry.current_chips);
        entry.current_chips = body.chips;
        data = {current_chips:entry.current_chips};
      } else if (u.pathname.endsWith('/ticket')) {
        const body = req.postDataJSON();
        expect(body.expected_name).toBe(entry.player_name);
        data = {from:entry.player_name,to:body.ticket_name};
        entry.player_name = body.ticket_name;
      } else if (u.pathname.endsWith('/move-player')) {
        const body = req.postDataJSON();
        if (body.expected_seat.table !== entry.table_number || body.expected_seat.seat !== entry.seat_number) {
          return route.fulfill({status:409,headers,json:{success:false,error:{code:'ENTRY_CHANGED',message:'Entry changed. Reopen the player.'}}});
        }
        data = { move:{from_table:entry.table_number,from_seat:entry.seat_number,to_table:body.to_table,to_seat:body.to_seat} };
        entry.table_number = body.to_table;
        entry.seat_number = body.to_seat;
      } else if (u.pathname.endsWith('/register') && req.method() === 'POST') {
        const id = req.postDataJSON().registration_id;
        expect(id).toMatch(/^[a-f0-9-]{36}$/);
        const duplicate = submissions.includes(id);
        submissions.push(id);
        if (loseFirstReply && submissions.length === 1) return route.abort('connectionreset');
        if (duplicate) return route.fulfill({status:409,headers,json:{success:false,error:{code:'TICKET_ALREADY_SUBMITTED',message:'Review The Player Roster And Cage Payment'}}});
        data = {entry:{id}};
      } else if (u.pathname.endsWith('/tournaments')) data = {tournaments:[{...event,status:initialStatus,ended_at:initialStatus === 'completed' ? new Date(Date.now()-60000).toISOString() : null}]};
      else if (u.pathname.endsWith('/settings')) data = {security_gate_enabled:false};
      return route.fulfill({headers,json:{success:true,data}});
    }
    if (u.pathname.startsWith('/rest/v1/')) return route.fulfill({headers,json:[]});
    if (u.origin !== origin) return route.abort();
    return route.continue();
  });
  return { entry, submissions };
}

test.use({serviceWorkers:'block',video:'off'});
for (const viewport of [{width:393,height:430},{width:768,height:620}]) {
  test(`floor ticket correction and seat move survive refresh at ${viewport.width}px`, async ({page,context,baseURL}) => {
    const {entry} = await room(context,baseURL);
    // Short visual viewport represents the space remaining above the keyboard.
    await page.setViewportSize(viewport);
    await page.goto(`${base}/players`);
    await page.getByPlaceholder('Search Players Or Ticket Number').fill('AABBEE11');
    await page.getByRole('button',{name:/Sam Flooor/}).click();
    await page.getByRole('button',{name:'Correct Ticket Name'}).click();
    await page.getByLabel('Ticket Name', { exact:true }).fill('Sam Floor');
    await page.getByRole('button',{name:'Confirm Ticket Correction'}).click();
    await page.getByRole('button',{name:/Sam Floor/}).click();
    await page.getByRole('button',{name:'Move Player'}).click();
    await expect(page.getByText(/Floor Rehearsal · Ticket AABBEE11/)).toBeVisible();
    await page.getByRole('button',{name:/T2 \(/}).click();
    await page.getByRole('button',{name:'3 Open'}).click();
    await expect(page.getByText('Table 1, Seat 4 → Table 2, Seat 3')).toBeVisible();
    await page.getByRole('button',{name:'Confirm Move'}).click();
    await expect.poll(()=>[entry.table_number,entry.seat_number]).toEqual([2,3]);
    await expect(page.getByText(/Sam Floor: Table 1, Seat 4 → Table 2, Seat 3/)).toBeVisible();
    await page.reload();
    await page.getByRole('button',{name:/Sam Floor/}).click();
    await expect(page.getByText(/Table 2 Seat 3/).last()).toBeVisible();
    await page.getByRole('button',{name:'Move Player'}).click();
    await page.getByRole('button',{name:/T1 \(/}).click();
    await page.getByRole('button',{name:'2 Open'}).click();
    entry.table_number = 3; entry.seat_number = 5;
    await page.getByRole('button',{name:'Confirm Move'}).click();
    await expect(page.getByText('Entry changed. Reopen the player.')).toBeVisible();
    await page.getByRole('button',{name:/Sam Floor/}).click();
    await expect(page.getByText(/Table 3 Seat 5/).last()).toBeVisible();
    await page.getByRole('button',{name:'Update Chips'}).click();
    await page.getByPlaceholder('Enter Chip Count').fill('24875');
    await expect(page.getByText(/25,000 → 24,875 Chips/)).toBeVisible();
    await page.getByRole('button',{name:'Save',exact:true}).click();
    await expect.poll(()=>entry.current_chips).toBe(24875);
  });
}

test('double activation registers one walk-in ticket', async ({page,context,baseURL}) => {
  const state = await room(context,baseURL);
  await page.goto(`${base}/register`);
  await page.getByPlaceholder(/Scan Member Card Or Search/).fill('Alex Floor');
  await page.getByRole('button',{name:/Register "Alex Floor" As A Walk-In/}).click();
  const button = page.getByRole('button',{name:'Register Player',exact:true});
  await button.evaluate(node => { (node as HTMLButtonElement).click(); (node as HTMLButtonElement).click(); });
  await expect(page.getByText(/Alex Floor · Ticket/)).toBeVisible();
  expect(state.submissions.length).toBe(1);
});

test('the event, archive filter and search survive a Director round trip', async ({page, context, baseURL}) => {
  await room(context, baseURL, 'completed');
  await page.goto('/commander/tournaments');
  await expect(page.getByRole('heading',{name:'No Active Or Upcoming Tournaments'})).toBeVisible();
  await page.getByRole('button',{name:'View Completed'}).click();
  const search = page.getByRole('searchbox',{name:/Search tournaments by name/i});
  await search.fill('unmatched');
  await page.getByRole('button',{name:'Clear Filters'}).click();
  await page.locator('button.cmd-metric-card').filter({hasText:'Completed'}).click();
  await search.fill('Rehearsal');
  await page.locator('[data-tournament-card]').filter({hasText:'Floor Rehearsal'}).click();
  await page.getByRole('button',{name:'Open Floor Rehearsal In Director',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(base + '$'));
  await page.getByRole('button',{name:'Go Back',exact:true}).first().click();
  await expect(search).toHaveValue('Rehearsal');
  await expect(page.getByRole('button',{name:'Open Floor Rehearsal In Director',exact:true})).toBeVisible();
});

test('a lost registration response reuses the ticket after reload', async ({page,context,baseURL}) => {
  const state = await room(context,baseURL,'running',true);
  await page.goto(`${base}/register`);
  async function submit() {
    await page.getByPlaceholder(/Scan Member Card Or Search/).fill('Alex Floor');
    await page.getByRole('button',{name:/Register "Alex Floor" As A Walk-In/}).click();
    await page.getByRole('button',{name:'Register Player',exact:true}).click();
  }
  await submit();
  await expect(page.getByText(/Response Unavailable/)).toBeVisible();
  await page.reload();
  await submit();
  await expect(page.getByText(/Review The Player Roster And Cage Payment/)).toBeVisible();
  expect(state.submissions).toHaveLength(2);
  expect(new Set(state.submissions).size).toBe(1);
});

test('an interrupted move is reconciled without replay and stale seating survives reload', async ({page,context,baseURL}) => {
  const state = await room(context,baseURL);
  await page.setViewportSize({width:768,height:620});
  await page.goto(`${base}/players`);
  const player = page.getByRole('button',{name:/Sam Flooor/});
  await player.focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', {name:'Player Actions'});
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveCSS('background-image', 'none');
  await expect(sheet).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(sheet.getByRole('button', {name:'Move Player'})).toBeVisible();
  await expect(sheet.locator('.pointer-events-auto')).not.toHaveCSS('background-image', 'none');
  await page.keyboard.press('Escape');
  await expect(player).toBeFocused();
  await player.click();
  await page.getByRole('button',{name:'Move Player'}).click();
  await page.getByRole('button',{name:/T2 \(/}).click();
  await page.getByRole('button',{name:'3 Open'}).click();
  let writes = 0;
  await page.route('**/move-player', async route => {
    writes++;
    state.entry.table_number = 2;
    state.entry.seat_number = 3;
    await route.abort('connectionreset');
  });
  await page.getByRole('button',{name:'Confirm Move'}).click();
  await expect(page.getByRole('status').filter({hasText:'move-player · Ticket AABBEE11'})).toBeVisible();
  await page.route('**/floor-view?**', route => route.fulfill({status:503,json:{error:'Offline'}}));
  await page.reload();
  await expect(page.getByText('Seat 4 · Sam Flooor', {exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Confirm Move'})).toHaveCount(0);
  await page.getByRole('button',{name:'Refresh Seating'}).click();
  await expect(page.getByRole('button',{name:'I Reviewed The Current Record'})).toHaveCount(0);
  await page.unroute('**/floor-view?**');
  await page.getByRole('button',{name:'Refresh Seating'}).click();
  await expect(page.getByText('Seat 3 · Sam Flooor', {exact:false})).toBeVisible();
  await page.getByRole('button',{name:'I Reviewed The Current Record'}).click();
  await expect(player).toBeVisible();
  expect(writes).toBe(1);
});

test('a failed map refresh shows read-only seating and clears it when venue access is denied', async ({page,context,baseURL}) => {
  await room(context,baseURL);
  await page.goto(`${base}/tables`);
  const refresh = page.getByRole('button',{name:'Refresh',exact:true});
  await expect(refresh).toBeVisible();
  let status = 503;
  await page.route('**/floor-view?**', route => route.fulfill({status,json:{success:false,error:'Unavailable'}}));
  await refresh.click();
  await expect(page.getByText('Seat 4 · Sam Flooor',{exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'Flights & Satellites'})).toHaveCount(0);
  status = 403;
  await page.getByRole('button',{name:'Refresh Seating'}).click();
  await expect(page.getByText('Seat 4 · Sam Flooor',{exact:false})).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('commander_director_seating'))).toBeNull();
});

test('roster continuation reads only entries and retains the full floor detail', async ({page,context,baseURL}) => {
  const {entry} = await room(context,baseURL);
  const includes: string[] = [];
  await page.route('**/floor-view?**', async route => {
    const query = new URL(route.request().url()).searchParams;
    includes.push(query.get('include')!);
    const continuation = query.has('entries_offset');
    const data = continuation
      ? {entries:[{...entry,entry_id:'second-entry',player_name:'Second Player'}], entries_page:{offset:1,returned:1,total:2,has_more:false,next_offset:null}}
      : {tournament:event, stats:{}, tables:[], entries:[entry], entries_page:{offset:0,returned:1,total:2,has_more:true,next_offset:1}};
    await route.fulfill({json:{success:true,data}});
  });
  await page.goto(`${base}/players`);
  await page.getByRole('button',{name:/Second Player/}).click();
  await expect(page.getByText(/Floor Rehearsal · Ticket/)).toBeVisible();
  expect(includes).toContain('entries');
  expect(includes[0]).toBe('tournament,stats,tables,entries,eliminated');
});

test('an overlapping roster page cannot confirm or expose a partial field', async ({page,context,baseURL}) => {
  const {entry} = await room(context,baseURL);
  let repaired = false;
  let continuationReads = 0;
  await page.route('**/floor-view?**', async route => {
    const query = new URL(route.request().url()).searchParams;
    const last = query.has('entries_offset');
    if (last) continuationReads++;
    const entries = [last && repaired ? {...entry, entry_id:'restored-entry', player_name:'Last Player'} : entry];
    const data = { tournament:event, stats:{}, tables:[], entries, entries_page:
      {offset:last ? 1 : 0,returned:1,total:2,has_more:!last,next_offset:last ? null : 1} };
    await route.fulfill({json:{success:true,data}});
  });
  await page.goto(`${base}/players`);
  await expect(page.getByText('Tournament Roster Is Incomplete')).toBeVisible();
  await expect(page.getByRole('button',{name:/Sam Flooor/})).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('commander_director_seating'))).toBeNull();
  repaired = true;
  await page.getByRole('button',{name:'Try Again'}).click();
  await expect(page.getByRole('button',{name:/Last Player/})).toBeVisible();
  await expect(page.getByRole('button',{name:/Sam Flooor/})).toBeVisible();
  expect(continuationReads).toBeGreaterThanOrEqual(2);
});

test('an unavailable table break check removes the previous plan', async ({page,context,baseURL}) => {
  await room(context,baseURL);
  let available = true;
  await page.route('**/auto-break', async route => {
    if (!available) return route.fulfill({status:503,json:{success:false}});
    return route.fulfill({json:{success:true,data:{should_break:true,break_table:3,assignments:[]}}});
  });
  await page.goto(`${base}/tables`);
  const execute = page.getByRole('button',{name:/Execute Break/});
  await expect(execute).toBeVisible();
  available = false;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(execute).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Flights & Satellites'})).toBeVisible();
});
