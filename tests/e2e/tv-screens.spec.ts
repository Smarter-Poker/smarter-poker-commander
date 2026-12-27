/**
 * Room TV behaviour (2026-12-11): the floor strip on the waitlist TV, riding
 * out short outages, the quiet reload after a release and the Promotions QR.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { test, expect } from '@playwright/test';
import { TV_VENUE_ID, installTvRoom, screenUrl } from './tvFixtures';

test.use({ serviceWorkers: 'block', video: 'off', viewport: { width: 1920, height: 1080 } });
test.describe.configure({ timeout: 120_000 });

const wasm = resolve(__dirname, '../../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');
prepareZXingModule({ overrides: { locateFile: () => wasm, wasmBinary: Uint8Array.from(readFileSync(wasm)).buffer as ArrayBuffer } });

test('the waitlist TV shows dealer rotations and table breaks at room size and hides the strip when the floor is clear', async ({ page, context, baseURL }) => {
  const state = await installTvRoom(context, baseURL);
  await page.clock.install();
  await page.goto(screenUrl('/commander/displays/waitlist'), { timeout: 90_000 });
  const strip = page.getByRole('complementary', { name: 'Dealer Rotation And Table Breaks' });
  await expect(strip.getByText('Dealer Rotation · T3, T5', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(strip.getByText('Table Break · T2', { exact: true })).toBeVisible();
  const size = await strip.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  expect(size).toBeGreaterThanOrEqual(28);
  const icon = await strip.locator('svg').first().boundingBox();
  expect(icon!.height).toBeGreaterThanOrEqual(30);
  state.floor = { dealer_rotation_tables: [], table_breaks: [] };
  await page.clock.fastForward(30_001);
  await expect(strip).toHaveCount(0);
  state.floor = { dealer_rotation_tables: [4], table_breaks: [] };
  await page.clock.fastForward(30_001);
  await expect(strip.getByText('Dealer Rotation · T4', { exact: true })).toBeVisible();
  await expect(strip.getByText(/Table Break/)).toHaveCount(0);
});

test('the waitlist keeps its last good board through an outage without a freshness popup and recovers', async ({ page, context, baseURL }) => {
  const state = await installTvRoom(context, baseURL);
  await page.clock.install();
  await page.goto(screenUrl('/commander/displays/waitlist'), { timeout: 90_000 });
  // Names fall back to initials while settings cannot be read (privacy fails closed); the row stays.
  const player = page.getByRole('article', { name: 'NLH 1/2' }).getByText(/^Ava S(tone|\.)$/);
  await expect(player).toBeVisible({ timeout: 30_000 });
  const strip = page.getByRole('complementary', { name: 'Dealer Rotation And Table Breaks' });
  await expect(strip.getByText('Table Break · T2', { exact: true })).toBeVisible();
  const note = page.getByRole('status', { name: 'Board Freshness' });
  state.failing = true;
  await page.clock.fastForward(60_000);
  await expect(note).toHaveCount(0);
  await page.clock.fastForward(45_000);
  await expect(note).toHaveCount(0);
  await page.clock.fastForward(120_000);
  await expect(note).toHaveCount(0);
  await expect(page.getByText(/^Updated \d+ (Min|Hours?) Ago$/)).toHaveCount(0);
  // The board, the high hand and the floor strip stay; no error goes over them.
  await expect(player).toBeVisible();
  await expect(page.getByText('Quad Nines · $300')).toBeVisible();
  await expect(strip.getByText('Table Break · T2', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: /Reconnecting|Unavailable|Connection/ })).toHaveCount(0);
  state.failing = false;
  await page.clock.fastForward(31_000);
  await expect(note).toHaveCount(0);
  await expect(player).toBeVisible();
});

for (const [name, path, marker] of [
  ['promotions', '/commander/displays/promotions', '$48,250'],
  ['dealers', '/commander/displays/dealers', 'Kim Alvarez'],
  ['announcements', '/commander/displays/announcements', 'Kitchen Open Late'],
] as const) {
  test(`the ${name} TV shows the freshness note instead of blanking during an outage`, async ({ page, context, baseURL }) => {
    const state = await installTvRoom(context, baseURL);
    await page.clock.install();
    await page.goto(screenUrl(path), { timeout: 90_000 });
    const content = page.getByText(marker).first();
    await expect(content).toBeVisible({ timeout: 30_000 });
    // Let the first refresh finish (it can still be parsing its last response).
    await page.waitForTimeout(1000);
    state.failing = true;
    await page.clock.fastForward(4 * 60_000);
    await expect(page.getByRole('status', { name: 'Board Freshness' })).toHaveText(/^Updated [3-4] Min Ago$/);
    await expect(content).toBeVisible();
    await expect(page.getByText(/Unavailable|Reconnecting|Interrupted/)).toHaveCount(0);
  });
}

test('a TV reloads once, at a quiet moment, after a new release', async ({ page, context, baseURL }) => {
  const state = await installTvRoom(context, baseURL, { version: 'build-a' });
  await page.clock.install();
  let loads = 0;
  page.on('load', () => { loads++; });
  await page.goto(screenUrl('/commander/displays/waitlist'), { timeout: 90_000 });
  await expect(page.getByRole('heading', { name: 'Waiting List', exact: true })).toBeVisible({ timeout: 30_000 });
  await page.clock.fastForward(5 * 60_000);
  expect(loads).toBe(1);
  // A takeover is on screen when the release lands: the reload waits for it.
  await page.evaluate(() => {
    const card = document.createElement('div');
    card.className = 'tv-takeover-card';
    card.id = 'fixture-takeover';
    document.body.append(card);
  });
  state.version = 'build-b';
  await page.clock.fastForward(5 * 60_000);
  expect(loads).toBe(1);
  await page.evaluate(() => document.getElementById('fixture-takeover')?.remove());
  await page.clock.fastForward(20_000);
  await expect.poll(() => loads).toBe(2);
  await expect(page.getByRole('heading', { name: 'Waiting List', exact: true })).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => sessionStorage.getItem('commander_tv_reloaded_for_version'))).toBe('build-b');
  // The new page treats build-b as its own version and never reloads for it again.
  await page.clock.fastForward(15 * 60_000);
  expect(loads).toBe(2);
});

test('the Promotions TV carries a Scan For Promotions QR to the public room page only for a public room', async ({ page, context, baseURL }) => {
  const state = await installTvRoom(context, baseURL);
  await page.goto(screenUrl('/commander/displays/promotions'), { timeout: 90_000 });
  const link = page.getByRole('link', { name: 'Scan For Promotions', exact: true });
  const target = 'https://smarter.poker/hub/venues/' + TV_VENUE_ID;
  await expect(link).toHaveAttribute('href', target, { timeout: 30_000 });
  const scan = await readBarcodes(await link.locator('svg').screenshot(), { formats: ['QRCode'] });
  expect(scan.map(result => result.text)).toEqual([target]);
  state.publicRoom = false;
  await page.reload();
  await expect(page.getByText('Riverside Card Room').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  await expect(link).toHaveCount(0);
});

test('a scheduled dim veils the board, a takeover still shows over it, and the next poll lifts it', async ({ page, context, baseURL }) => {
  const state = await installTvRoom(context, baseURL, { dimmed: true });
  await page.clock.install();
  await page.goto(screenUrl('/commander/displays/waitlist') + '&device_id=room-tv', { timeout: 90_000 });
  await expect(page.getByRole('heading', { name: 'Waiting List', exact: true })).toBeVisible({ timeout: 30_000 });
  const veil = page.locator('[data-tv-dimmed]');
  await expect(veil).toBeVisible();
  const style = await veil.evaluate(el => { const cs = getComputedStyle(el); return { position: cs.position, bg: cs.backgroundColor, events: cs.pointerEvents, inset: [cs.top, cs.left, cs.right, cs.bottom].join(' ') }; });
  expect(style).toEqual({ position: 'fixed', bg: 'rgba(0, 0, 0, 0.85)', events: 'none', inset: '0px 0px 0px 0px' });
  state.takeover = 'Seat Open On Table 4';
  await page.clock.fastForward(21_000);
  const takeover = page.getByText('Seat Open On Table 4');
  await expect(takeover).toBeVisible();
  // The takeover is stacked above the veil (both are fixed, page-level layers).
  const layer = (el: Element) => { for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).position === 'fixed') return Number(getComputedStyle(n).zIndex); return 0; };
  const takeoverZ = await takeover.evaluate(layer);
  const veilZ = await veil.evaluate(layer);
  expect(takeoverZ).toBeGreaterThan(veilZ);
  state.takeover = '';
  state.dimmed = false;
  await page.clock.fastForward(46_000);
  await expect(veil).toHaveCount(0);
  await expect(page.getByText('Ava Stone', { exact: true })).toBeVisible();
});

test('Silk in fullscreen keeps its document and fullscreen permission when a new release appears', async ({browser,baseURL})=>{
  const context=await browser.newContext({userAgent:'Mozilla/5.0 (Linux; Android 9; AFTMA08C15) AppleWebKit/537.36 Silk/112.1',viewport:{width:960,height:540},serviceWorkers:'block'});
  try {
    const state=await installTvRoom(context,baseURL,{version:'build-a'});
    await context.addInitScript(()=>Object.defineProperty(navigator,'webdriver',{configurable:true,get:()=>false}));
    await context.addInitScript(()=>Object.defineProperty(document,'fullscreenElement',{configurable:true,get:()=>document.documentElement}));
    const page=await context.newPage();
    await page.clock.install();
    let loads=0;page.on('load',()=>loads++);
    await page.goto(screenUrl('/commander/displays/waitlist'));
    await expect(page.getByRole('heading',{name:'Waiting List',exact:true})).toBeVisible();
    await page.clock.fastForward(5*60_000);
    state.version='build-b';
    await page.clock.fastForward(5*60_000);
    await expect.poll(()=>page.evaluate(()=>(window as unknown as {__commanderTvTelemetry?:Record<string,unknown>}).__commanderTvTelemetry?.update_pending)).toBe(true);
    await page.clock.fastForward(30*60_000);
    expect(loads).toBe(1);
    expect(await page.evaluate(()=>sessionStorage.getItem('commander_tv_reloaded_for_version'))).toBeNull();
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent('commander-tv-config',{detail:{dimmed:true,config:{tv_schedule:{}}}})));
    await page.clock.fastForward(1_000);
    expect(loads).toBe(1);
    expect(await page.evaluate(()=>localStorage.getItem('commander_tv_overnight_refresh_date'))).toBeNull();
  } finally {await context.close();}
});

// 2026-12-22: both room TVs kept the page they had loaded, so neither could receive its own repair.
for (const kind of ['out of fullscreen','failing in fullscreen'] as const) test(`Silk ${kind} takes a new release by itself`, async ({browser,baseURL})=>{
  const context=await browser.newContext({userAgent:'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Silk/130.4 Safari/537.36',viewport:{width:980,height:490},serviceWorkers:'block'});
  try {
    const state=await installTvRoom(context,baseURL,{version:'build-a'});
    if (kind==='failing in fullscreen') await context.addInitScript(()=>Object.defineProperty(document,'fullscreenElement',{configurable:true,get:()=>document.documentElement}));
    const page=await context.newPage();
    await page.clock.install();
    let loads=0;page.on('load',()=>loads++);
    await page.goto(screenUrl('/commander/displays/waitlist'));
    await expect(page.getByRole('heading',{name:'Waiting List',exact:true})).toBeVisible();
    await page.clock.fastForward(5*60_000);
    state.version='build-b';
    if (kind==='failing in fullscreen') state.failing=true;
    for (let i=0;i<5&&loads<2;i++) { await page.clock.runFor(4*60_000+5_000); await page.waitForTimeout(300); }
    await expect.poll(()=>loads).toBe(2);
    expect(await page.evaluate(()=>sessionStorage.getItem('commander_tv_reloaded_for_version'))).toBe('build-b');
  } finally {await context.close();}
});

// The clock whose event cannot load moves between its two pages, and used to hold the TV there for good.
for(const clock of ['a live','an unavailable'] as const) test(`a TV rotates exactly the picked displays, in order, and carries on past ${clock} tournament clock`, async ({page,context,baseURL})=>{
  await installTvRoom(context,baseURL);
  const event='a0000000-0000-4000-8000-000000000001';
  await context.route('**/api/commander/displays/room-tv/config**',route=>route.fulfill({json:{success:true,data:{display:{device_id:'room-tv',venue_id:TV_VENUE_ID,device_type:'tv',display_mode:'rotation',rotation_screens:['high_hand','live_clock','promotions'],rotation_interval:30,clock_tournament_id:null,config:{}}}}}));
  await context.route('**/api/commander/displays/live-clock**',route=>route.fulfill({json:{success:true,data:{venue_id:TV_VENUE_ID,venue_name:'Riverside Card Room',active_tournament:{id:event,name:'Night Flight',status:'running',venue_id:TV_VENUE_ID},upcoming_tournaments:[],server_now_ms:Date.now()}}}));
  const level={small_blind:75,big_blind:150,ante:150,duration:20};
  if(clock==='a live')await context.route(`**/api/commander/tournaments/${event}/floor-view**`,route=>route.fulfill({json:{success:true,data:{server_now_ms:Date.now(),tournament:{id:event,venue_id:TV_VENUE_ID,name:'Night Flight',status:'running',blind_structure:[level],settings:{}},clock:{current_level:0,current_blinds:level,next_blinds:null,clock_state:{status:'running',remaining_seconds:900}},alerts:{},stats:{}}}}));
  const seen:string[]=[];
  page.on('framenavigated',frame=>{
    if(frame!==page.mainFrame())return;
    const url=new URL(frame.url());
    const name=url.pathname.includes('clock')?'clock':url.searchParams.get('screen')==='high_hand'?'high_hand':url.pathname.split('/').pop()!;
    if(seen.at(-1)!==name)seen.push(name);
  });
  await page.clock.install();
  await page.goto(screenUrl('/commander/displays/promotions')+'&screen=high_hand&device_id=room-tv',{timeout:90_000});
  for(let i=0;i<60&&seen.length<7;i++){await page.clock.runFor(5_000);await page.waitForTimeout(60);}
  expect(seen.slice(0,7)).toEqual(['high_hand','clock','promotions','high_hand','clock','promotions','high_hand']);
});

test('a paired TV fills its Leaderboard without the staff roster, in a room with no custom board or league', async ({page,context,baseURL})=>{
  await installTvRoom(context,baseURL);
  let rosterAsks=0;
  const ok=(data:unknown)=>({json:{success:true,data}});
  await context.route('**/api/commander/members?**',route=>{rosterAsks++;return route.fulfill({status:401,json:{success:false,error:{code:'AUTH_REQUIRED',message:'Staff Session Required'}}});});
  await context.route('**/api/commander/leaderboards**',route=>route.fulfill(ok({leaderboards:[]})));
  await context.route('**/api/commander/leagues**',route=>route.fulfill(ok({leagues:[]})));
  const person={first_name:'Sophia',last_name:'Z',photo_url:null,membership_tier:'gold'};
  await context.route('**/api/commander/members/hours**',route=>route.fulfill(ok({players:[{...person,rank:1,total_hours:31,visit_count:9,session_count:9}],total:1,period:'all',has_session_data:false,roster_total:101,roster:[{...person,total_visits:9,last_visit:new Date().toISOString(),membership_status:'active',created_at:'2026-01-01T00:00:00Z'}]})));
  await page.clock.install();
  await page.goto(screenUrl('/commander/displays/leaderboard'),{timeout:90_000});
  await expect(page.getByText('Hours Played - All Time').first()).toBeVisible({timeout:30_000});
  await expect(page.getByText('Leaderboard Setup')).toHaveCount(0);
  const saved=()=>page.evaluate(()=>(window as unknown as {__commanderTvFeedHealth?:{last_good_at?:number}}).__commanderTvFeedHealth?.last_good_at||0);
  await expect.poll(saved).toBeGreaterThan(0);
  const asked=rosterAsks;
  const titles=new Set<string>();
  for(let i=0;i<12&&titles.size<3;i++){for(const t of ['Hours Played - All Time','Most Visits - All Time',"Today's Check-Ins"])if(await page.getByText(t).first().isVisible())titles.add(t);await page.clock.runFor(10_000);await page.waitForTimeout(80);}
  expect(titles.size).toBe(3);
  await page.clock.runFor(120_000);
  expect(rosterAsks).toBe(asked); // refused on the first load, never asked again
});
