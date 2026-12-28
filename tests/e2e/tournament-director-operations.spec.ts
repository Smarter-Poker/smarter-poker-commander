import { expect, test, type BrowserContext } from '@playwright/test';

const event = { id: 'td-fixture', name: 'Floor Rehearsal', prize_pool: 1234, status: 'running', venue_id: 990001 };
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
      } else if (u.pathname.endsWith('/tables') && req.method() === 'GET') {
        data = { tournament_id:event.id, available_tables:[{id:'room-5',table_number:5,max_seats:9}],
          assigned_tables:[1,2,3,4].map(n=>({id:'room-'+n,table_number:n,max_seats:9,player_count:n===entry.table_number?1:0})) };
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
    if (u.origin !== origin) return route.fulfill({status:204,body:''});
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
    await page.getByLabel('Search Players Or Ticket Number', { exact: true }).fill('AABBEE11');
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

test('the Director selector searches and opens settings for the selected event', async ({page,context,baseURL}) => {
  await room(context,baseURL);
  await page.route('**/api/commander/tournaments/'+event.id,route=>route.fulfill({json:{success:true,data:{tournament:event}}}));
  await page.goto('/commander/tournament-controls');
  const search = page.getByPlaceholder('Search Tournaments');
  await search.fill('Not a match');
  await expect(page.getByText('No Matching Tournaments')).toBeVisible();
  await page.getByRole('button',{name:'Clear Search'}).click();
  const panel=page.getByRole('region',{name:'Selected Tournament'});
  await expect(panel.getByRole('heading',{name:event.name})).toBeVisible();
  await expect(panel.getByText('$1,234')).toBeVisible();
  await panel.getByRole('button',{name:'Settings'}).click();
  await expect(page).toHaveURL(new RegExp('/commander/tournaments/'+event.id+'/settings$'));
  await page.getByRole('button',{name:/Configuration/}).first().click();
  await expect(page.getByRole('navigation',{name:'Tournament Director'}).getByRole('button',{name:'Settings'})).toHaveAttribute('aria-current','page');
});

test('the Control Center can add a table and move into an assigned empty table on a phone', async ({page,context,baseURL}) => {
  const {entry}=await room(context,baseURL);
  await page.setViewportSize({width:390,height:640});
  const assignments:number[][]=[];
  await page.route('**/api/commander/tournaments/*/tables',route=>{
    if (route.request().method()!=='POST') return route.fallback();
    assignments.push(route.request().postDataJSON().table_numbers);
    return route.fulfill({json:{success:true,data:{message:'Table Assigned'}}});
  });
  await page.goto(base);
  await page.getByRole('button',{name:'Assign Tables',exact:true}).click();
  const assign=page.getByRole('dialog',{name:'Assign Tables'});
  await assign.getByRole('button',{name:/Table 5/}).click();
  await assign.getByRole('button',{name:'Assign 1 Table'}).click();
  await assign.getByRole('button',{name:'Done'}).click();
  expect(assignments).toEqual([[5]]);
  await page.getByRole('button',{name:/Move Player/}).first().click();
  const move=page.getByRole('dialog',{name:'Move Player'});
  await move.getByRole('button',{name:/Sam Flooor/}).click();
  await move.getByRole('button',{name:/Table 4/}).click();
  await move.getByRole('button',{name:'Seat 3'}).click();
  await expect(move.getByText('Table 1, Seat 4 → Table 4, Seat 3')).toBeVisible();
  const post=page.waitForRequest(r=>r.url().endsWith('/move-player') && r.method()==='POST');
  await move.getByRole('button',{name:'Confirm Move'}).click();
  expect((await post).postDataJSON()).toMatchObject({expected_seat:{table:1,seat:4},expected_table_id:'room-4'});
  await expect.poll(()=>[entry.table_number,entry.seat_number]).toEqual([4,3]);
  await move.getByRole('button',{name:'Done'}).click();
  await expect(page).toHaveURL(new RegExp(base+'$'));
});

test('a reviewed break sends only the previewed seats, once, and reports a failed release',async ({page,context,baseURL})=>{
  await room(context,baseURL);
  const row={entry_id:ticketId,player_name:'Sam Flooor',from_table:1,from_seat:4,to_table:3,to_seat:6};
  const submissions:unknown[]=[];
  await page.route('**/api/commander/tournaments/*/auto-break?force_table=1',r=>r.fulfill({json:{success:true,
    data:{break_table:1,should_break:true,assignments:[row]}}}));
  await page.route('**/api/commander/tournaments/*/break-table',r=>{
    submissions.push(r.request().postDataJSON());
    return r.fulfill({json:{success:false,data:{message:'Table Release Could Not Be Confirmed'}}});
  });
  await page.goto(base);
  await page.getByRole('button',{name:/Break Table.*Review Seat Moves/}).click();
  const dialog=page.getByRole('dialog',{name:'Break Table'});
  await dialog.getByRole('button',{name:/Table 1/}).click();
  await expect(dialog.getByText('Table 3, Seat 6')).toBeVisible();
  expect(submissions).toEqual([]);
  await dialog.getByRole('button',{name:/Queue Seat Cards/}).evaluate((el:HTMLButtonElement)=>{el.click();el.click();});
  await expect(dialog.getByRole('alert')).toHaveText('Table Release Could Not Be Confirmed');
  expect(submissions).toEqual([{table_number:1,assignments:[row]}]);
});

test('the original purchase is verified again before printing a ticket',async ({page,context,baseURL})=>{
  await room(context,baseURL);
  let reads=0;
  await page.route('**/api/commander/tournaments/*/entries/*/receipt',route=>{
    reads++;
    return route.fulfill({json:{success:true,data:{isReprint:true,receipt_num:'AABBEE11',player_name:'Sam Flooor',
      buyin_amount:reads===1?25:30,buyin_fee:5,buyin_method:'cash',timestamp:'2026-11-19T12:30:00Z'}}});
  });
  await page.goto(base);
  await page.getByRole('button',{name:/Print Receipt/}).first().click();
  const dialog=page.getByRole('dialog',{name:'Print Receipt'});
  await dialog.getByLabel('Player Name Or Ticket').fill('AABBEE11');
  await dialog.getByRole('button',{name:/Sam Flooor/}).click();
  await expect(dialog.getByText('$25')).toBeVisible();
  await dialog.getByRole('button',{name:'Reprint Buy-In Receipt'}).click();
  await expect(dialog.getByRole('alert')).toHaveText('Receipt Changed. Reopen To Review.');
  expect(reads).toBe(2);
});

test('table seat markers have distinct positions at desktop and mobile widths', async ({page,context,baseURL})=>{
  await room(context,baseURL);
  await page.goto(base+'/tables');
  const card=page.locator('button:has([data-seat])').first();
  await expect(card.locator('[data-seat]')).toHaveCount(9);
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:820});
    await expect.poll(()=>card.locator('[data-seat]').evaluateAll(nodes=>{
      const boxes=nodes.map(n=>n.getBoundingClientRect());
      return boxes.every((a,i)=>boxes.every((b,j)=>i===j || a.right<=b.left || a.left>=b.right || a.bottom<=b.top || a.top>=b.bottom));
    })).toBe(true);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('director enables public coverage and publishes a labeled photo from Results', async ({page,context,baseURL}) => {
  await room(context,baseURL);
  let visible = false;
  let publication;
  await page.route('**/api/commander/tournaments/td-fixture', route => {
    if (route.request().method() === 'PUT') visible = route.request().postDataJSON().broadcast_to_smarter;
    return route.fulfill({json:{success:true,data:{tournament:{...event,status:'completed',broadcast_to_smarter:visible}}}});
  });
  await page.route('**/api/commander/sync-tournament-to-club', route => {
    publication = route.request().postDataJSON();
    return route.fulfill({json:{success:true,synced:true}});
  });
  await page.goto(base + '/results');
  await page.getByRole('button',{name:'Enable Public Coverage'}).click();
  const field = page.getByLabel('Share Text Or A Photo On The Public Tournament And Club Pages');
  await expect(page.getByText('Copy Press Release')).toHaveCount(0);
  await page.getByLabel('Story Headline (Optional)').fill('Opening Hand');
  await page.getByLabel('Public Byline (Optional)').fill('Club Staff');
  await field.fill('Test event');
  const photo = await page.getByRole('heading',{name:'Live Tournament Updates'}).screenshot();
  await page.locator('input[type=file][accept*="image/jpeg"]').setInputFiles({name:'photo.png',mimeType:'image/png',buffer:photo});
  await expect(page.getByAltText('Tournament Photo Preview')).toBeVisible();
  await page.getByRole('button',{name:'Publish Update',exact:true}).click();
  await expect(field).toHaveValue('');
  expect(publication).toMatchObject({mode:'update',venue_id:event.venue_id,tournament:{id:event.id},headline:'Opening Hand',byline:'Club Staff',text:'Test event',upload:expect.stringMatching(/^data:image\/jpeg;base64,/),request_id:expect.any(String)});
});

test('director press pack waits for a recorded winner and uses rebuy-inclusive totals', async ({ page, context, baseURL }) => {
  await room(context,baseURL);
  let complete = false;
  const api = '**/api/commander/tournaments/' + event.id;
  await page.route(api, route => route.fulfill({ json: { success:true, data:{ tournament:{
    ...event, status: complete ? 'completed' : 'running', current_entries: 3,
  } } } }));
  await page.route(api + '/entries', route => route.fulfill({ json: { success:true, data:{ entries:
    ['First Stack','Champion Stack','Last Stack'].map((name, i) => ({
      player_name: name, id: String(i), status: complete ? 'eliminated' : 'active',
      current_chips: 15000, finish_position: complete ? [2,1,3][i] : null, payout_amount: complete && i === 1 ? 400 : 0,
    })),
  } } }));
  await page.route(api + '/payout?mode=calculate', route => route.fulfill({ json: {
    success:true, data:{ total_entries:4, total_rebuys:1, prize_pool:400 },
  } }));
  await page.goto(base + '/results');
  const press = page.getByLabel('Wave 5 Official Results Exporter And Winner Media Pack');
  await expect(press).toBeVisible();
  await expect(press).not.toContainText('Wins');
  await expect(press.getByText('Media Pack JSON')).toBeDisabled();
  complete = true;
  await page.reload();
  await expect(press).toContainText('Champion Stack Wins');
  await expect(press).toContainText('4 entries');
  await expect(press).toContainText('$400 prize pool');
  await expect(press.getByText('Media Pack JSON')).toBeEnabled();
});

test('isolated field simulation at phone width', async ({page,context,baseURL})=>{
  await room(context,baseURL);
  await page.setViewportSize({width:390,height:844});
  await page.goto('/commander/tournaments');
  await page.getByRole('button',{name:'Tournament Simulation'}).click();
  const panel = page.getByRole('region',{name:'Tournament Simulation'});
  await panel.getByRole('spinbutton').fill('10000');
  await panel.getByRole('button',{name:'Run Simulation'}).click();
  await expect(panel).toContainText('12,000');
  await expect(panel.getByText('Passed',{exact:true})).toHaveCount(7);
  await panel.getByRole('spinbutton').fill('10001');
  await expect(panel.getByRole('button',{name:'Run Simulation'})).toBeDisabled();
  await expect(panel.getByText('Passed',{exact:true})).toHaveCount(0);
});


test('director operations distinguishes a missing dealer from an unreadable device feed and shows actual closeout', async ({ page, context, baseURL }) => {
  await room(context,baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  let done = false;
  await page.route('**/floor-view', route => route.fulfill({ json: { success: true, data: {
    tournament: { ...event, paying_places:1, status: done ? 'completed' : 'break' },
    clock: { clock_state: { status:'running', remaining_seconds:120 } },
    stats: { total_chips: 9400, issued_chips: 10000, players_remaining: done ? 0 : 1, payment_status_visible: true },
    entries: done ? [
      { entry_id:'a', status:'winner', payout_amount:2790, payout_paid:false },
      { entry_id:'b', status:'eliminated', payout_amount:1830, payout_paid:true },
    ] : [{ status:'active', table_number:3, seat_number:1, current_chips:9400 }],
  } } }));
  await page.route('**/dealers', route => route.fulfill({ json: { success:true, data:{ tournament:event, tables:[{ table_number:3, current_dealer:null }] } } }));
  await page.route('**/readiness?**', route => route.fulfill({ status:503, json:{ success:false, error:'Offline' } }));
  await page.route('**/reconciliation?**', route => route.fulfill({ json:{ success:true, data:{
    tournament:event, balanced:false, variance:{ over_short:2790 }, discrepancies:[{code:'UNPAID_ITM_FINISHERS'}],
  } } }));
  await page.goto(base);
  const panel = page.getByTestId('director-operations');
  await expect(panel).toContainText('Need Dealer #3');
  await expect(panel).toContainText('-600');
  await expect(panel.getByRole('button',{name:/Table Tablets/})).toContainText('Not Verified');
  await expect(page.getByRole('button',{name:'Announce Blinds'})).toBeVisible();
  done = true;
  await panel.getByRole('button',{name:'Check Again'}).click();
  await expect(panel).toContainText('Tournament Closeout');
  await expect(panel).toContainText('1 Pending');
  await expect(panel).toContainText('1 / 2 Paid');
  await expect(page.getByText('2 Cash Prizes',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Announce Blinds'})).toHaveCount(0);
  await expect(page.getByText('Running',{exact:true})).toHaveCount(0);
  await expect(panel).toContainText('Review Drawer');
  await expect(panel).not.toContainText('Chip Reconciliation');
  await panel.getByRole('button',{name:/Drawer Reconciliation/}).click();
  await expect(page).toHaveURL(/reports\?tab=closeout/);
});

test('closed freeroll ignores the minimum place and the last running clock snapshot', async ({ page, context, baseURL }) => {
  await room(context,baseURL);
  await page.route('**/floor-view', route => route.fulfill({json:{success:true,data:{
    tournament:{...event,status:'completed',paying_places:1,prize_pool:0},
    clock:{clock_state:{status:'running',remaining_seconds:0}},
    stats:{payment_status_visible:true,players_remaining:0,prize_pool:0},
    entries:[{entry_id:'a',status:'winner',payout_amount:0}],
  }}}));
  await page.goto(base);
  await expect(page.getByTestId('director-operations')).toContainText('0 / 0 Paid');
  await expect(page.getByText('0 Cash Prizes',{exact:true})).toBeVisible();
  await expect(page.getByText('Running',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Announce Blinds'})).toHaveCount(0);
});
