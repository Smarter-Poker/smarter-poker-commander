/** Approved kiosk flow regression. All writes are isolated loopback fixtures. */
import { test, expect, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
test.use({ serviceWorkers: 'block', video: 'off' });
const MEMBER = { id: 'member-fixture', venue_id: 990021, member_number: 'JAQK-00001', qr_code: 'CMD-990021-card-token', first_name: 'Alex', last_name: 'Morgan', phone: '3125550100', email: 'alex@example.com', address: {}, membership_active: true, total_visits: 14, total_hours_played: 128.5, comp_balance: 45, time_balance_minutes: 390, last_visit: '2026-12-11T18:00:00Z' };
function fulfillExternal(route: Route) {
  const type = route.request().resourceType();
  if (type === 'stylesheet' || type === 'font') {
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  }
  return route.fulfill({ status: 204, body: '' });
}
async function fixtures(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3331').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw new Error('Kiosk fixtures require loopback');
  const writes: any[] = [];
  await page.context().routeWebSocket('**/*', ws => ws.close());
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'fixture-staff', venue_id: 990021, venue_name: 'Club JAQK', role: 'owner', auth_type: 'pin', pin_verified: true, sig: 'fixture-only', session_ts: now, expires_at: new Date(now + 864e5).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990021, name: 'Club JAQK' }));
    // An old preference must not stop the new kiosk's automatic receipt.
    localStorage.setItem('commander_silent_autoprint', 'false');
    const state = window as any;
    state.__kioskPrints = []; state.__kioskCameraRequests = 0; state.__kioskCameraStops = 0;
    const append = Node.prototype.appendChild;
    Node.prototype.appendChild = function(child: any): any {
      const result = append.call(this, child);
      if (child instanceof HTMLIFrameElement && child.contentWindow) {
        child.contentWindow.focus = () => {};
        child.contentWindow.print = () => state.__kioskPrints.push(child.contentDocument?.documentElement?.innerHTML || '');
      }
      return result;
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => {
      state.__kioskCameraRequests += 1;
      return { getTracks: () => [{ stop: () => { state.__kioskCameraStops += 1; } }] };
    } } });
    HTMLMediaElement.prototype.play = async () => {};
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, get() { return (this as any).__source; }, set(value) { (this as any).__source = value; } });
  });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return fulfillExternal(route);
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const body = request.method() === 'POST' ? request.postDataJSON() : null;
    if (body) writes.push({ path, body });
    if (path === '/settings') return route.fulfill({ json: { success: true, data: { venue_profile: { name: 'Club JAQK' }, club_logo_url: '/images/commander/kiosk/club-jaqk.webp', venue_type: 'poker_club' } } });
    if (path === '/game-types') return route.fulfill({ json: { success: true, data: [{ id: 'nlh', name: 'No-Limit Holdem', short_code: 'NLH', stakes: '1/2', is_active: true }, { id: 'nlh25', name: 'No-Limit Holdem', short_code: 'NLH', stakes: '2/5', is_active: true }] } });
    if (path === '/members/scan') return route.fulfill({ json: { success: true, data: { member: MEMBER } } });
    if (path === '/members/checkin') return route.fulfill({ json: { success: true, data: { member_id: MEMBER.id, total_visits: 15 } } });
    if (path === '/kiosk/account') return route.fulfill({ json: { success: true, data: { member: body.action === 'update' ? { ...MEMBER, ...body.profile } : MEMBER, rewards: { points: 2450, hours: 128.5 }, visits: [{ id: 'visit-1', checked_in_at: '2026-12-11T18:00:00Z' }], sessions: [], points: [{ id: 'credit-1', transaction_type: 'earned', amount: 5, balance_after: 45, created_at: '2026-12-11T18:00:00Z' }], unavailable: [] } } });
    if (path === '/kiosk/member-signup') return route.fulfill({ json: { success: true, data: { member: { ...MEMBER, ...body, membership_active: false }, membership_payment_required: true } } });
    if (path === '/waitlist' && body) return route.fulfill({ json: { success: true, data: { entry: { id: 'wait-1' }, position: 2, estimated_wait: 15, sms_alerts: false } } });
    if (path === '/comps/kiosk-redeem') return route.fulfill({ json: { success: true, data: { menu: [{ key: 'food_beverage', label: 'Food & Beverage', enabled: true }], time_billing_rate: 12 } } });
    return route.fulfill({ json: { success: true, data: [] } });
  });
  return writes;
}
async function verifySurface(page: Page, label: string) {
  await expect(page.locator('[data-player-kiosk]')).toBeVisible();
  await expect(page.locator('[data-public-commander-header]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), label).toBe(true);
  await expect(page.getByText('Thermal Printer Ready', { exact: true })).toHaveCount(0);
  if (process.env.KIOSK_SHOTS_DIR) { mkdirSync(process.env.KIOSK_SHOTS_DIR, { recursive: true }); await page.locator('.kiosk-stage').screenshot({ path: join(process.env.KIOSK_SHOTS_DIR, `${label}.png`) }); }
}
// Coordinates are relative to the original 700px-wide panels in the approved flow board.
async function expectReferencePosition(page: Page, selector: string, x: number, y: number) {
  if (page.viewportSize()?.width !== 1440) return;
  const stage = await page.locator('.kiosk-stage').boundingBox();
  const item = await page.locator(selector).boundingBox();
  expect(stage?.width).toBe(700);
  expect(item).toBeTruthy();
  expect(Math.abs(item!.x - stage!.x - x), selector + ' horizontal position').toBeLessThanOrEqual(4);
  expect(Math.abs(item!.y - stage!.y - y), selector + ' vertical position').toBeLessThanOrEqual(4);
}
for (const width of [390, 768, 1440]) {
  test(`approved kiosk pages and return paths at ${width}px`, async ({ page, baseURL }) => {
    test.setTimeout(120000);
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: 1024 });
    const writes = await fixtures(page, baseURL);
    await page.goto('/commander/kiosk');
    await expect(page.getByRole('heading', { name: 'Welcome To Club JAQK' })).toBeVisible();
    await expect(page.locator('.kiosk-club-logo')).toHaveJSProperty('complete', true);
    if (width >= 701) {
      const faces = ['checkin', 'waiting', 'balances', 'member', 'points'];
      for (const face of faces) {
        const key = page.locator('button.kiosk-destination').filter({ has: page.locator(`[data-kiosk-icon="${face}"]`) });
        await expect(key).toHaveCSS('background-image', new RegExp('home-' + face + '\\.webp'));
        await expect(key).toHaveCSS('border-image-source', 'none');
      }
    }
    await verifySurface(page, `${width}-welcome`);
    await expect(page.getByRole('button', { name: /Tournament Self/ })).toHaveCount(0);
    await page.getByRole('button', { name: /^Check In/ }).click();
    await expect(page.locator('.kiosk-stage')).toHaveCSS('border-image-source', /panel-material/);
    await expect(page.getByRole('heading', { name: 'Check In', exact: true })).toHaveCSS('background-image', /checkin-title/);
    await expect(page.getByRole('img', { name: /Example Of A Player Card/ })).toHaveJSProperty('naturalWidth', 528);
    await expectReferencePosition(page, '.kiosk-camera-guide', 89, 185);
    await verifySurface(page, `${width}-checkin-options`);
    await page.getByRole('button', { name: 'Scan Player Card', exact: true }).click();
    await expect(page.locator('video')).toBeVisible();
    expect(await page.evaluate(() => (window as any).__kioskCameraRequests)).toBe(1);
    await verifySurface(page, `${width}-camera`);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    expect(await page.evaluate(() => (window as any).__kioskCameraStops)).toBeGreaterThan(0);
    await page.getByText('Enter Player Details', { exact: true }).click();
    await page.getByRole('button', { name: 'Search By Name', exact: true }).click();
    await verifySurface(page, `${width}-checkin-name`);
    await page.getByRole('button', { name: /Scan Driver/ }).click();
    await verifySurface(page, `${width}-id-quick-fill`);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByText('Enter Player Details', { exact: true }).click();
    await page.getByRole('button', { name: 'Search By Phone', exact: true }).click();
    await expect(page.locator('.kiosk-telephone-keypad button')).toHaveCount(11);
    await verifySurface(page, `${width}-checkin-phone`);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Scan Player Card', exact: true }).click();
    await page.getByPlaceholder('Scan Official Club Member QR Card...').fill(MEMBER.qr_code);
    await page.getByRole('button', { name: 'Check In', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Alex Checked In/ })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).__kioskPrints.length)).toBe(1);
    await expect(page.getByRole('button', { name: /Print Receipt/ })).toHaveCount(0);
    await verifySurface(page, `${width}-checked-in`);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: /^Join Waiting List/ }).click();
    await verifySurface(page, `${width}-join-name`);
    await page.getByRole('button', { name: 'Scan Player Card', exact: true }).click();
    await expect(page.locator('video')).toBeVisible();
    await verifySurface(page, `${width}-join-camera`);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByPlaceholder('First And Last Name').fill('Alex Morgan');
    await page.getByPlaceholder('555-123-4567').fill('3125550100');
    await page.getByRole('button', { name: /Next/ }).click();
    await page.getByRole('button', { name: /\$1\/\$2 No-Limit Holdem/ }).click();
    await expectReferencePosition(page, '.kiosk-game-options', 69, 190);
    await verifySurface(page, `${width}-select-game`);
    await page.getByRole('button', { name: 'Join Waiting List', exact: true }).click();
    await expect(page.getByText('#2', { exact: true })).toBeVisible();
    await verifySurface(page, `${width}-waitlist-confirmation`);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: /^Check Balances/ }).click();
    await verifySurface(page, `${width}-account-lookup`);
    await page.getByLabel('Or Enter Player Card Code', { exact: true }).fill(MEMBER.qr_code);
    await page.getByRole('button', { name: 'Open My Account' }).click();
    await expect(page.getByText('2,450', { exact: true })).toBeVisible();
    await expectReferencePosition(page, '.kiosk-stats', 43, 136);
    for (const tab of ['Overview','Visit History','Transactions','Personal Info']) {
      if (tab === 'Transactions' || tab === 'Personal Info') await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page.getByRole('tab', { name: tab, exact: true }).click();
      if (tab === 'Visit History') await expect(page.getByRole('columnheader')).toHaveText(['Date', 'Time In', 'Time Out', 'Table', 'Game']);
      if (tab === 'Transactions') await expect(page.getByRole('columnheader')).toHaveText(['Date', 'Description', 'Amount', 'Balance']);
      await verifySurface(page, `${width}-account-${tab.replace(/ /g, '-').toLowerCase()}`);
    }
    await page.getByLabel('Email (Optional)').fill('updated@example.com');
    await page.getByRole('button', { name: 'Save Personal Info' }).click();
    await expect(page.getByText('Your Personal Info Has Been Saved')).toBeVisible();
    expect(writes.some(item => item.path === '/kiosk/account' && item.body.profile?.email === 'updated@example.com')).toBe(true);
    await page.getByRole('button', { name: 'Finish And Sign Out' }).click();
    await expect(page.getByText('Alex Morgan')).toHaveCount(0);
    await page.getByRole('button', { name: /^New Member/ }).click();
    await expectReferencePosition(page, '.kiosk-signup-fields', 70, 107);
    await verifySurface(page, `${width}-signup`);
    await page.getByLabel('First Name', { exact: true }).fill('New');
    await page.getByLabel('Last Name', { exact: true }).fill('Player');
    await page.getByLabel('Mobile Phone', { exact: true }).fill('3125550199');
    await expect(page.getByLabel('Send Me Optional Promotions')).not.toBeChecked();
    await page.getByRole('checkbox', { name: /I Agree/ }).check();
    await page.getByRole('button', { name: 'Create Account' }).click();
    await expect(page.getByText('Membership Payment Required', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Account Created' })).toBeVisible();
    await expect(page.getByAltText('Your Player Card QR Code')).toBeVisible();
    await verifySurface(page, `${width}-signup-confirmation`);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: /^Redeem Points/ }).click();
    await expect(page.getByLabel('Select Available Reward')).toBeVisible();
    await expect(page.getByLabel('Select Available Reward')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Redeem Reward', exact: true })).toBeDisabled();
    await verifySurface(page, `${width}-redeem-points`);
    expect(errors).toEqual([]);
  });
}


test('account failure, denied camera and idle privacy recovery', async ({ page, baseURL }) => {
  await fixtures(page, baseURL);
  await page.clock.install();
  await page.goto('/commander/kiosk');
  await page.getByRole('button', { name: /^Check Balances/ }).click();
  await page.evaluate(() => { (navigator.mediaDevices as any).getUserMedia = async () => { throw new Error('Denied'); }; });
  await page.getByRole('button', { name: 'Scan Player Card', exact: true }).click();
  await expect(page.locator('[data-player-kiosk]').getByRole('alert')).toContainText('Camera Access Denied');
  const retry = page.getByRole('button', { name: 'Retry Camera' });
  expect(await retry.evaluate(node => getComputedStyle(node, '::after').display)).toBe('block');
  expect(await retry.evaluate(node => getComputedStyle(node, '::after').backgroundImage)).toContain('player-kiosk-companion.png');
  await verifySurface(page, 'denied-camera');
  await page.getByRole('button', { name: 'Enter Player Details' }).click();
  await page.route('**/api/commander/kiosk/account', route => route.fulfill({ status: 503, json: { success: false, error: 'Account Service Is Unavailable' } }));
  await page.getByLabel('Or Enter Player Card Code', { exact: true }).fill(MEMBER.qr_code);
  await page.getByRole('button', { name: 'Open My Account' }).click();
  await expect(page.locator('[data-player-kiosk]').getByRole('alert')).toContainText('Account Service Is Unavailable');
  await verifySurface(page, 'account-unavailable');
  await page.clock.fastForward(61000);
  await expect(page.getByRole('heading', { name: 'Welcome To Club JAQK' })).toBeVisible();
  await expect(page.getByText('Alex Morgan')).toHaveCount(0);
  await page.getByRole('button', { name: /^Redeem Points/ }).click();
  await page.getByRole('button', { name: 'Scan Player Card', exact: true }).click();
  await expect(page.locator('[data-player-kiosk]').getByRole('alert')).toContainText('Camera Access Denied');
});

test('kiosk exception pages retain the reference art and an accessible return path', async ({ page, baseURL }) => {
  await fixtures(page, baseURL);
  await page.goto('/commander/kiosk');
  await page.getByRole('button', { name: /^Check In/ }).click();
  await page.getByText('Enter Player Details', { exact: true }).click();
  await page.getByRole('button', { name: 'Search By Name' }).click();
  await page.getByPlaceholder('First And Last Name').fill('Absent Player');
  await page.getByRole('button', { name: 'Check In', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No Matching Player' })).toHaveCSS('background-image', /missing-exception/);
  await verifySurface(page, 'no-matching-player');
  await page.route('**/api/commander/game-types?*', route => route.fulfill({ json: { success: true, data: [] } }));
  await page.getByRole('button', { name: 'Join Waitlist Instead' }).click();
  await page.getByRole('button', { name: /Next.*Select Game/ }).click();
  await expect(page.getByRole('heading', { name: 'No Games Currently Spread' })).toHaveCSS('background-image', /empty-exception/);
  await verifySurface(page, 'no-games');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByPlaceholder('First And Last Name')).toBeVisible();
});

test('a delayed player scan cannot check in the previous visitor after timeout', async ({page,baseURL})=>{
  const writes = await fixtures(page,baseURL);
  await page.clock.install();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let started = false;
  await page.route('**/api/commander/members/scan', async route => {
    started = true;
    await hold;
    await route.fulfill({json:{success:true,data:{member:MEMBER}}});
  });
  await page.goto('/commander/kiosk');
  await page.getByRole('button',{name:/^Check In/}).click();
  await page.getByRole('button',{name:'Scan Player Card',exact:true}).click();
  await page.getByPlaceholder('Scan Official Club Member QR Card...').fill(MEMBER.qr_code);
  await page.getByRole('button',{name:'Check In',exact:true}).click();
  const home = page.getByRole('heading',{name:'Welcome To Club JAQK'});
  let scanRes: ReturnType<typeof page.waitForResponse> | null = null;
  try {
    await expect.poll(()=>started).toBe(true);
    await page.clock.fastForward(61000);
    await expect(home).toBeVisible();
    scanRes = page.waitForResponse((r) => r.url().includes('/members/scan'));
  } finally { release(); }
  await scanRes;
  await expect(home).toBeVisible();
  expect(writes.filter(row=>row.path==='/members/checkin')).toHaveLength(0);
});

test('closed lists stay hidden and retries print only confirmed games',async ({page,baseURL})=>{
  await fixtures(page,baseURL);
  const attempts:string[]=[];
  await page.route('**/api/commander/waitlist?**', route=>route.fulfill({json:{
    success:true,data:[],closed_game_keys:[['NLH','1/2']],game_types:['BIG O 5/10'],
  }}));
  await page.route('**/api/commander/waitlist', route=>{
    attempts.push(route.request().postDataJSON().client_entry_id);
    return attempts.length===3
      ? route.fulfill({json:{success:true,data:{entry:{id:'joined'},position:2}}})
      : route.fulfill({status:503,json:{success:false,error:'Waitlist Unavailable'}});
  });
  await page.goto('/commander/kiosk');
  await page.getByRole('button',{name:/^Join Waiting List/}).click();
  await page.getByPlaceholder('First And Last Name').fill('Alex Morgan');
  await page.getByRole('button',{name:/Next/}).click();
  await page.getByRole('button',{name:/\$2\/\$5 No-Limit Holdem/}).click();
  await expect(page.getByRole('button',{name:/\$1\/\$2 No-Limit Holdem/})).toHaveCount(0);
  await page.getByRole('button',{name:/BIG O/}).click();
  const submit = page.getByRole('button',{name:'Join Waiting List',exact:true});
  await submit.click();
  await expect.poll(()=>attempts.length).toBe(2);
  await submit.click();
  await expect(page.locator('.kiosk-waitlist-outcome [role=alert]')).toContainText('BIG O');
  expect(new Set(attempts).size).toBe(2);
  expect(attempts.slice(2)).toEqual(attempts.slice(0,2));
  await expect.poll(()=>page.evaluate(()=>(window as any).__kioskPrints.length)).toBe(1);
  const receipt = await page.evaluate(()=>(window as any).__kioskPrints[0]);
  expect(receipt).toContain('NLH');
  expect(receipt).not.toContain('BIG O');
});

test('manual check-in refuses a name shared by unrelated waiting players',async ({page,baseURL})=>{
  const writes = await fixtures(page,baseURL);
  const patches:string[]=[];
  page.on('request',request=>{if(request.method()==='PATCH') patches.push(request.url());});
  await page.route('**/api/commander/members?**',route=>route.fulfill({json:{success:true,data:{members:[MEMBER]}}}));
  await page.route('**/api/commander/waitlist?**',route=>route.fulfill({json:{success:true,data:[
    {id:'a',player_name:'Alex Morgan',status:'waiting'},
    {id:'b',player_name:'Alex Smith',status:'called'},
  ]}}));
  await page.goto('/commander/kiosk');
  await page.getByRole('button',{name:/^Check In/}).click();
  await page.getByText('Enter Player Details',{exact:true}).click();
  await page.getByRole('button',{name:'Search By Name'}).click();
  await page.getByPlaceholder('First And Last Name').fill('Alex');
  await page.getByRole('button',{name:'Check In',exact:true}).click();
  await expect(page.getByText(/Multiple Players Match/)).toBeVisible();
  expect(writes.filter(row=>row.path==='/members/checkin')).toHaveLength(0);
  expect(patches).toHaveLength(0);
});

test('scanning a player card never checks in another player sharing the same phone',async ({page,baseURL})=>{
  await fixtures(page,baseURL);
  const updated:string[]=[];
  await page.route('**/api/commander/waitlist?**',route=>route.fulfill({json:{success:true,data:[
    {id:'other',player_name:'Casey Morgan',player_phone:MEMBER.phone,status:'waiting'},
    {id:'self',player_name:'Alex Morgan',player_phone:MEMBER.phone,status:'called'},
  ]}}));
  await page.route('**/api/commander/waitlist/*',route=>{
    updated.push(new URL(route.request().url()).pathname.split('/').pop()!);
    return route.fulfill({json:{success:true}});
  });
  await page.goto('/commander/kiosk');
  await page.getByRole('button',{name:/^Check In/}).click();
  await page.getByRole('button',{name:'Scan Player Card',exact:true}).click();
  await page.getByPlaceholder('Scan Official Club Member QR Card...').fill(MEMBER.qr_code);
  await page.getByRole('button',{name:'Check In',exact:true}).click();
  await expect(page.getByRole('heading',{name:/Alex Checked In/})).toBeVisible();
  expect(updated).toEqual(['self']);
});
