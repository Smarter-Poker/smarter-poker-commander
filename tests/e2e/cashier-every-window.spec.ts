/**
 * THE CASHIER STAYS ON THE CASHIER (2026-12-18, owner instruction: every
 * function works as it should and nothing goes anywhere it should not).
 *
 * 1. Every window takes the keyboard when it opens, keeps it, closes on Escape
 *    and leaves the cashier on the same page. Buy-In, Cash-Out, Add Time and
 *    Update Membership used to leave focus on the tile behind them, so Tab
 *    walked hidden keys and Enter could open a different window.
 * 2. Every key on the page is pressed. Nothing leaves /commander/cashier except
 *    the labelled exits listed here, and each of those goes exactly there.
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, MEMBER_ID, TOURNAMENT_ID, VENUE_ID } from './staffDeviceFixtures';

// Safari's engine draws in software here: at double resolution one frame took a
// second, and a click, which waits for two still frames, ran out of time.
test.use({ video: 'off', serviceWorkers: 'block', deviceScaleFactor: 1 });

const member = {
  id: MEMBER_ID, venue_id: VENUE_ID, first_name: 'Alex', last_name: 'Rivera', member_number: 'M1010', qr_code: 'MBR-1010',
  membership_tier: 'gold', membership_status: 'active', time_balance_minutes: 120, comp_balance: 45,
};
const tournament = {
  id: TOURNAMENT_ID, venue_id: VENUE_ID, name: 'Friday Open', status: 'registration',
  scheduled_start: new Date(Date.now() + 3_600_000).toISOString(), buyin_amount: 80, buyin_fee: 20, max_entries: 90,
};
/** The same event as the live-today endpoint answers it. */
const live = { ...tournament, registration_open: true, registration_message: '', rebuy_open: false, addon_open: false, play_level: null, current_entries: 12, unpaid_prizes: 0 };
const LEAGUE_ID = 'd0000000-0000-4000-8000-000000000001';

async function open(page: Page, context: BrowserContext, baseURL: string | undefined) {
  await context.addInitScript(() => {
    localStorage.setItem('commander_cashier_scan_mode_v1', 'profile_only');
    window.print = () => {};
  });
  await fakeRoom(context, baseURL, (path) => {
    if (path === '/settings') return { venue_id: VENUE_ID, venue_type: 'texas', room_open: true, time_billing_rate: 12, venue_profile: { id: VENUE_ID, name: 'Every Window Room', venue_type: 'club', timezone: 'America/Chicago' } };
    if (path === '/cashier') return [];
    if (path === '/members/search') return [member];
    if (path === '/members/scan' || path === `/members/${MEMBER_ID}`) return { member };
    if (path === '/membership-plans') return { plans: [] };
    if (path === '/cashier/chip-preorder') return { orders: [], summary: {} };
    if (path === '/tournaments') return { tournaments: [tournament], next_cursor: null };
    if (path === '/tournaments/live-today') return { tournaments: [live] };
    if (path === `/tournaments/${TOURNAMENT_ID}/entries`) return { entries: [] };
    if (path === '/cashier/drawers') return { business_date: '2026-12-18', can_manage: true, drawers: [], room: null };
    if (path === '/leagues') return { leagues: [{ id: LEAGUE_ID, name: 'Winter League', status: 'active', scoring_system: {} }] };
    return undefined;
  });
  await load(page);
}
async function load(page: Page) {
  await page.goto(`/commander/cashier?member_id=${MEMBER_ID}`, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
  await expect(page.getByRole('region', { name: 'Selected Player Status' })).toBeVisible({ timeout: 30_000 });
  // The member link is consumed and removed from the address.
  await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toBe('/commander/cashier');
  await page.getByRole('button', { name: 'More Cashier Tools', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Practice Cashier', exact: true })).toBeVisible();
}

const WINDOWS: Array<[key: string, dialog: string]> = [
  ['Switch Player', 'Find Player'],
  ['Register For Friday Open', 'Tournament Registration'],
  ['Add Time', 'Add Time'],
  ['Tournament Registration', 'Tournament Registration'],
  ['Update Membership', 'Update Membership'],
  ['Cash Game Buy In', 'Cash Game Buy-In'],
  ['Cash Out Chips', 'Cash-Out Chips'],
  ['Tournament Cash Out', 'Tournament Cash Out'],
  ['History', 'Transaction History'],
  ['Print New Card', 'Reprint Or Print Member Card'],
  ['Table Chip Fill', 'Table Chip Fill'],
  ['Table Chip Credit', 'Table Chip Credit'],
  ['Cancel A Registration', 'Cancel A Registration'],
  ['Open Drawers', 'Cashier Drawers'],
  ['Chip Fills', 'Chip Fills And Runner Dispatch'],
  ['Vault & Markers', 'Cage Vault And Player Markers'],
  ['Cage Tools & Title 31', 'Cage Compliance And Tools Drawer'],
  ['Station Check', 'Station Check'],
];

test('every cashier window opens its own job, holds the keyboard, and Escape returns to the cashier', async ({ page, context, baseURL }) => {
  test.setTimeout(420_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await open(page, context, baseURL);
  for (const [key, name] of WINDOWS) {
    await test.step(`${key} opens ${name}`, async () => {
      await page.getByRole('button', { name: key, exact: true }).first().click();
      const dialogs = page.locator('[role="dialog"]:visible');
      await expect(dialogs, `${key} opens one window`).toHaveCount(1);
      await expect(page.getByRole('dialog', { name }), `${key} opens ${name}`).toBeVisible();
      const holds = () => dialogs.evaluate((node) => node.contains(document.activeElement));
      await expect.poll(holds, { message: `${name} takes the keyboard` }).toBe(true);
      for (let i = 0; i < 12; i += 1) {
        await page.keyboard.press(i % 4 === 3 ? 'Shift+Tab' : 'Tab');
        expect(await holds(), `${name} keeps the keyboard after ${i + 1} Tabs`).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(dialogs, `Escape closes ${name}`).toHaveCount(0);
      expect(new URL(page.url()).pathname).toBe('/commander/cashier');
    });
  }
  expect(errors).toEqual([]);
});

test('the only ways off the cashier are its labelled exits, and each goes where it says', async ({ page, context, baseURL }) => {
  test.setTimeout(420_000);
  await open(page, context, baseURL);
  const exits: Array<[name: string, steps: () => Promise<void>, to: string]> = [
    ['Shift Handoff', async () => { await page.getByRole('button', { name: 'Daily Cage Drawer' }).click(); await page.getByRole('button', { name: 'Shift Handoff' }).click(); }, '/commander/shift-handoff'],
    ['Close Day Reconciliation', async () => { await page.getByRole('button', { name: 'Daily Cage Drawer' }).click(); await page.getByRole('button', { name: 'Close Day Reconciliation' }).click(); }, '/commander/close-day'],
    ['Season Console', async () => { await page.getByRole('button', { name: 'League Escrow & Dues' }).click(); await page.getByRole('button', { name: /Season Console/ }).click(); }, '/commander/leagues'],
    ['Collect Dues / Pay', async () => { await page.getByRole('button', { name: 'League Escrow & Dues' }).click(); await page.getByRole('link', { name: /Collect Dues/ }).click(); }, '/commander/leagues'],
    ['Verify Receipt', async () => { await page.getByRole('button', { name: 'League Escrow & Dues' }).click(); await page.getByRole('button', { name: 'Verify Receipt' }).click(); }, '/commander/verify-receipt'],
    ['Practice Cashier', async () => { await page.getByRole('button', { name: 'Practice Cashier', exact: true }).click(); }, '/commander/cashier/practice'],
    ['Cage Down Slips', async () => { await page.getByRole('button', { name: 'Cage Down Slips', exact: true }).click(); }, '/commander/cashier/cage-down'],
    ['Close Cashier Station', async () => { await page.getByRole('button', { name: 'Close Cashier Station', exact: true }).click(); }, '/commander/dashboard'],
  ];
  for (const [name, steps, to] of exits) {
    await test.step(name, async () => {
      await load(page);
      await steps();
      await expect.poll(() => new URL(page.url()).pathname, { message: `${name} goes to ${to}`, timeout: 20_000 }).toBe(to);
    });
  }

  // Everything else on the page face stays here, whatever it opens.
  await load(page);
  const labels = await page.locator('button:visible, a[href]:visible').evaluateAll((nodes) => nodes
    // The scanner pill is a status light until the scanner is paused.
    .filter((node) => !node.closest('header, nav, [data-commander-header]') && getComputedStyle(node).pointerEvents !== 'none')
    .map((node) => (node.getAttribute('aria-label') || node.textContent || '').trim()));
  expect(labels.length).toBeGreaterThan(25);
  // Practice Cashier and Cage Down Slips are the exits on the page face; they were proven above.
  for (const label of [...new Set(labels)].filter((name) => name && name !== 'Practice Cashier' && name !== 'Cage Down Slips')) {
    const key = page.getByRole('button', { name: label, exact: true }).first();
    if (!(await key.isVisible().catch(() => false)) || !(await key.isEnabled())) continue;
    await key.click({ timeout: 30_000 });
    await page.waitForTimeout(250);
    expect(new URL(page.url()).pathname, `${label} stays on the cashier`).toBe('/commander/cashier');
    for (let i = 0; i < 3 && await page.locator('[role="dialog"]:visible').count(); i += 1) await page.keyboard.press('Escape');
    if (label === 'More Cashier Tools') await key.click();
  }
});

test('money actions send the right operation once, even when the answer is lost, and stay on the cashier', async ({ page, context, baseURL }) => {
  test.setTimeout(300_000);
  await open(page, context, baseURL);
  type Sent = { key: string; body: Record<string, unknown> };
  const sent: Sent[] = [];
  const recorded = new Map<string, Record<string, unknown>>();
  let lose = true;
  await context.route((url) => /\/api\/(commander\/)?cashier$/.test(url.pathname), async (route) => {
    const asked = new URL(route.request().url()).searchParams.get('attempt_key');
    // Not yet: the first request may still be running, so the cashier may press again.
    if (asked) return route.fulfill({ json: { success: true, data: { recorded: false } } });
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    const key = route.request().headers()['x-idempotency-key'];
    sent.push({ key, body });
    const replayed = recorded.has(key);
    if (!replayed) recorded.set(key, { ...body, id: `e0000000-0000-4000-8000-00000000000${recorded.size}`, created_at: new Date().toISOString() });
    // The server recorded it; the first answer never arrives.
    if (lose) { lose = false; return route.fulfill({ status: 502, body: 'Bad Gateway' }); }
    return route.fulfill({ status: replayed ? 200 : 201, json: { success: true, data: recorded.get(key), ...(replayed ? { replayed: true } : {}) } });
  });
  const dialogs = page.locator('[role="dialog"]:visible');
  const pin = async () => {
    const pad = page.getByRole('dialog', { name: 'Enter Employee PIN' });
    if (!(await pad.waitFor({ timeout: 2_000 }).then(() => true, () => false))) return;
    // Number-pad speed. The pad used to read this as a card scan and drop digits.
    for (const digit of '1234') { await page.keyboard.press(digit); await page.waitForTimeout(90); }
    await page.keyboard.press('Enter');
    await expect(pad).toHaveCount(0);
  };
  const jobs: Array<[key: string, amount: string, confirm: RegExp, body: Record<string, unknown>]> = [
    ['Cash Out Chips', '300', /Cash-Out/, { type: 'cash_out', amount: 300, payment_method: 'cash', member_id: MEMBER_ID, player_name: 'Alex Rivera' }],
    ['Cash Game Buy In', '200', /Print Buy-In Receipt/, { type: 'buy_in', amount: 200, payment_method: 'cash', member_id: MEMBER_ID, player_name: 'Alex Rivera' }],
    ['Table Chip Fill', '400', /Fill/, { type: 'chip_fill', amount: 400, table_number: 7 }],
    ['Table Chip Credit', '100', /Credit/, { type: 'table_credit', amount: 100, table_number: 7 }],
  ];
  for (const [key, amount, confirm, body] of jobs) {
    await test.step(`${key}: the first answer is lost`, async () => {
      lose = true;
      const from = sent.length;
      await page.getByRole('button', { name: key, exact: true }).first().click();
      const dialog = dialogs.first();
      if (body.table_number) await dialog.getByLabel('Table Number').fill(String(body.table_number));
      await dialog.getByLabel('Custom Amount').fill(amount);
      const submit = dialog.getByRole('button', { name: confirm }).last();
      await submit.click();
      await pin();
      await expect(page.getByText(/No Answer From The Server\. Confirm The Same Entry Again/).first()).toBeVisible();
      await submit.click();
      await pin();
      await expect(page.getByText(/Already Recorded Once/).first()).toBeVisible();
      await expect(dialogs).toHaveCount(0);
      const mine = sent.slice(from);
      expect(mine).toHaveLength(2);
      expect(mine[1].key, 'the retry is the same operation').toBe(mine[0].key);
      expect(mine[0].body).toMatchObject({ venue_id: VENUE_ID, ...body });
      expect(new URL(page.url()).pathname).toBe('/commander/cashier');
    });
  }
  expect(recorded.size, 'four operations, four rows').toBe(4);
  // The next identical operation is a new one.
  await page.getByRole('button', { name: 'Cash Out Chips', exact: true }).first().click();
  await dialogs.first().getByLabel('Custom Amount').fill('300');
  await dialogs.first().getByRole('button', { name: /Cash-Out/ }).last().click();
  await pin();
  await expect.poll(() => recorded.size).toBe(5);
});

const typePin = async (page: Page) => {
  const pad = page.getByRole('dialog', { name: 'Enter Employee PIN' });
  if (!(await pad.waitFor({ timeout: 2_000 }).then(() => true, () => false))) return;
  for (const digit of '1234') { await page.keyboard.press(digit); await page.waitForTimeout(90); }
  await page.keyboard.press('Enter');
  await expect(pad).toHaveCount(0);
};

test('a lost answer is looked up: the cashier is told it was recorded and the window closes', async ({ page, context, baseURL }) => {
  await open(page, context, baseURL);
  let posts = 0;
  await context.route((url) => /\/api\/(commander\/)?cashier$/.test(url.pathname), async (route) => {
    if (new URL(route.request().url()).searchParams.get('attempt_key')) return route.fulfill({ json: { success: true, data: { recorded: true } } });
    if (route.request().method() !== 'POST') return route.fallback();
    posts += 1;
    return route.abort('connectionreset');
  });
  await page.locator('body').click({ position: { x: 5, y: 400 } });
  await page.keyboard.press('o');
  const dialog = page.getByRole('dialog', { name: 'Cash-Out Chips' });
  await dialog.getByLabel('Custom Amount').fill('300');
  await dialog.getByRole('button', { name: /Record Cash-Out/ }).click();
  await typePin(page);
  await expect(page.getByTestId('cashier-unconfirmed')).toContainText('Cash-Out $300, Alex Rivera');
  await expect(page.getByText('Cash-Out $300, Alex Rivera Is Recorded')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[role="dialog"]:visible')).toHaveCount(0);
  await expect(page.getByTestId('cashier-unconfirmed')).toHaveCount(0);
  expect(posts).toBe(1);
});

test('the player card shows a live registration, cancels exactly that entry, and R opens Tournament Registration', async ({ page, context, baseURL }, info) => {
  test.setTimeout(240_000);
  await open(page, context, baseURL);
  const ENTRY = 'c0000000-0000-4000-8000-000000000001';
  let cancelled: Record<string, unknown> | null = null;
  await context.route('**/api/commander/tournaments/player-entries**', (route) => route.fulfill({ json: { success: true, data: cancelled
    ? { entries: {}, tournaments: {} }
    : { entries: { [TOURNAMENT_ID]: { entry_id: ENTRY, status: 'registered' } }, tournaments: { [TOURNAMENT_ID]: { name: 'Friday Open', status: 'registration' } } } } }));
  await context.route(`**/api/commander/tournaments/${TOURNAMENT_ID}/entries**`, (route) => {
    if (route.request().method() === 'DELETE') {
      cancelled = route.request().postDataJSON();
      return route.fulfill({ json: { success: true, data: { refund: { voided_count: 1, refunded_amount: 100 } } } });
    }
    return route.fulfill({ json: { success: true, data: { entries: cancelled ? [] : [
      { id: 'c0000000-0000-4000-8000-000000000002', player_name: 'Alex Rivera', status: 'registered', metadata: {} },
      { id: ENTRY, player_name: 'Alex Rivera', status: 'registered', metadata: { member_id: MEMBER_ID } },
    ] } } });
  });
  for (const width of [390, 1280]) {
    cancelled = null;
    await page.setViewportSize({ width, height: 900 });
    await load(page);
    const card = page.getByRole('region', { name: 'Selected Player Status' });
    await expect(card.getByText('Friday Open')).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`cashier-player-card-${width}.png`) });
    await card.getByRole('button', { name: 'Cancel Registration For Friday Open' }).click();
    const dialog = page.getByRole('dialog', { name: 'Cancel A Registration' });
    await dialog.getByRole('button', { name: 'Wrong Event' }).click();
    await dialog.getByRole('button', { name: 'Cancel Registration', exact: true }).click();
    await expect(page.getByText('Alex Rivera Cancelled. Return $100 To The Player').first()).toBeVisible();
    expect(cancelled).toMatchObject({ entry_id: ENTRY, reason: 'Wrong Event' });
    await expect(page.locator('[role="dialog"]:visible'), 'the window closes when its one entry is done').toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Cancel Registration For Friday Open' })).toHaveCount(0);
    // Out of it, they can be registered again from the same card.
    await expect(card.getByRole('button', { name: 'Register For Friday Open · $100' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
  for (const group of ['Chips', 'Players And Tournaments', 'Cage And Compliance', 'Cards And Printing']) await expect(page.getByRole('region', { name: group, exact: true })).toBeVisible();
  await page.getByRole('region', { name: 'Additional Cashier Tools' }).screenshot({ path: info.outputPath('cashier-tools.png') });
  await page.locator('body').click({ position: { x: 5, y: 400 } });
  await page.keyboard.press('r');
  await expect(page.getByRole('dialog', { name: 'Tournament Registration' })).toBeVisible();
});

test('Add Time, Membership and a tournament payout are submitted once with the right player, price and receipt', async ({ page, context, baseURL }) => {
  test.setTimeout(300_000);
  await open(page, context, baseURL);
  const PLAN = 'a0000000-0000-4000-8000-0000000000aa';
  const ENTRY = 'c0000000-0000-4000-8000-000000000001';
  type Sent = { key: string; body: Record<string, any> };
  const time: Sent[] = []; const plans: Sent[] = []; const paid: Array<Record<string, any>> = [];
  const read = (route: any): Sent => ({ key: route.request().headers()['x-idempotency-key'], body: route.request().postDataJSON() });
  const lostOnce = (list: Sent[], ok: (sent: Sent) => unknown) => async (route: any) => {
    if (route.request().method() !== 'POST') return route.fallback();
    list.push(read(route));
    return list.length === 1 ? route.fulfill({ status: 502, body: 'Bad Gateway' }) : route.fulfill({ json: ok(list[list.length - 1]) });
  };
  await context.route('**/api/commander/cashier/prepaid', lostOnce(time, ({ body }) => ({
    success: true, prepaid_settled: true, prepaid_balance: 180, data: { id: 'e1', type: 'time_purchase', amount: body.amount, player_name: body.player_name },
  })));
  await context.route('**/api/commander/cashier/membership', lostOnce(plans, ({ body }) => ({
    success: true, membership_settled: true, membership_plan_name: 'Gold', membership_expires_at: '2027-01-18T00:00:00Z', membership: { membership_tier: 'gold', membership_status: 'active' },
    data: { id: 'e2', type: 'membership', amount: body.amount, player_name: body.player_name },
  })));
  // The card reads the player again after a sale, as the server now has them.
  await context.route(`**/api/commander/members/${MEMBER_ID}?**`, (route) => route.fulfill({ json: { success: true, data: { member: { ...member, time_balance_minutes: time.length > 1 ? 180 : 120 } } } }));
  await context.route('**/api/commander/tournaments/player-entries**', (route) => route.fulfill({ json: { success: true, data: { entries: {}, tournaments: {} } } }));
  await context.route('**/api/commander/membership-plans**', (route) => route.fulfill({ json: { success: true, data: { plans: [{ id: PLAN, name: 'Monthly Pass', tier: 'monthly', price_monthly: 25, is_active: true, duration_days: 30 }] } } }));
  await context.route('**/api/commander/memberships/lifecycle**', (route) => route.fulfill({ json: { success: true, data: { quote: { plan_id: PLAN, list_price: 25, final_price: 20, kind: 'renewal', expires_at: '2027-01-18T00:00:00Z' } } } }));
  const winner = () => ({ id: ENTRY, member_id: MEMBER_ID, player_name: 'Alex Rivera', status: 'eliminated', payout_amount: 400, finish_position: 1, ...(paid.length ? { payout_status: 'paid', paid_at: new Date().toISOString(), payout_paid_at: new Date().toISOString() } : {}) });
  // The cash out list holds events that have started.
  await context.route('**/api/commander/tournaments?**', (route) => route.fulfill({ json: { success: true, data: { tournaments: [{ ...tournament, status: 'completed' }], next_cursor: null } } }));
  await context.route(`**/api/commander/tournaments/${TOURNAMENT_ID}`, (route) => route.fulfill({ json: { success: true, data: { tournament: { ...tournament, status: 'completed' } } } }));
  await context.route(`**/api/commander/tournaments/${TOURNAMENT_ID}/entries?**`, (route) => route.fulfill({ json: { success: true, data: { entries: [winner()] } } }));
  await context.route(`**/api/commander/tournaments/${TOURNAMENT_ID}/entries/${ENTRY}/pay`, (route) => { paid.push(route.request().postDataJSON()); return route.fulfill({ json: { success: true, data: { message: 'Alex Rivera Paid' } } }); });
  await load(page);

  await test.step('Add Time', async () => {
    await page.getByRole('button', { name: 'Add Time', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Time' });
    await dialog.getByRole('button', { name: /^1 Hour/ }).click();
    const submit = dialog.getByRole('button', { name: /Collect \$12/ });
    await submit.click(); await typePin(page);
    await expect.poll(() => time.length).toBe(1);
    await expect(submit).toBeEnabled();
    await submit.click(); await typePin(page);
    await expect(dialog).toHaveCount(0);
    expect(time).toHaveLength(2);
    expect(time[1].key).toBe(time[0].key);
    expect(time[0].body).toMatchObject({ venue_id: VENUE_ID, type: 'time_purchase', amount: 12, payment_method: 'cash', prepaid_card: { member_id: MEMBER_ID, minutes: 60 } });
    await expect(page.getByRole('region', { name: 'Selected Player Status' })).toContainText('3h 0m');
    await expect(page.getByText('Prepaid Purchase Unconfirmed'), 'a finished sale clears its own warning').toHaveCount(0);
  });
  await test.step('Membership', async () => {
    await page.getByRole('button', { name: 'Update Membership', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Update Membership' });
    await dialog.getByRole('button', { name: /Monthly Pass/ }).first().click();
    const submit = dialog.getByRole('button', { name: /\$20/ }).last();
    await submit.click(); await typePin(page);
    await expect.poll(() => plans.length).toBe(1);
    await expect(submit).toBeEnabled();
    await submit.click(); await typePin(page);
    await expect(dialog).toHaveCount(0);
    expect(plans).toHaveLength(2);
    await expect(page.getByText('Membership Receipt Unconfirmed')).toHaveCount(0);
    expect(plans[1].key).toBe(plans[0].key);
    expect(plans[0].body).toMatchObject({ venue_id: VENUE_ID, member_id: MEMBER_ID, plan_id: PLAN, amount: 20, payment_method: 'cash' });
  });
  await test.step('Tournament payout', async () => {
    await page.getByRole('button', { name: 'Tournament Cash Out', exact: true }).click();
    const sheet = page.locator('[data-satin-dialog="cashier-tournament-cash-out"]');
    await sheet.getByRole('combobox', { name: 'Tournament', exact: true }).selectOption(TOURNAMENT_ID);
    await sheet.getByRole('button', { name: 'Pay', exact: true }).click();
    await page.getByRole('button', { name: /Confirm Pay \$400/ }).click();
    await expect.poll(() => paid.length).toBe(1);
    expect(Number(paid[0].amount)).toBe(400);
    await expect(sheet.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(0);
  });
  expect(new URL(page.url()).pathname).toBe('/commander/cashier');
});

test('a cashier opens a drawer, drops cash and closes it on a blind count, and a lost answer repeats nothing', async ({ page, context, baseURL }, info) => {
  test.setTimeout(240_000);
  await open(page, context, baseURL);
  const DRAWER = 'd1000000-0000-4000-8000-000000000001';
  let drawer: Record<string, unknown> | null = null;
  const sent: Array<{ key: string; body: Record<string, unknown> }> = [];
  let dropped = false;
  await context.route('**/api/commander/cashier/drawers**', async (route) => {
    const request = route.request();
    const view = () => ({ success: true, data: { business_date: '2026-12-18', can_manage: false, drawers: drawer ? [drawer] : [], room: null } });
    if (request.method() === 'GET') return route.fulfill({ json: view() });
    const body = request.postDataJSON();
    sent.push({ key: request.headers()['x-idempotency-key'], body });
    if (body.action === 'open') drawer = { id: DRAWER, staff_name: 'Maximiliano Rodriguez-Castellanos', status: 'open', mine: true, opened_at: new Date().toISOString(), opening_cash: body.opening_cash, moves: 0, expected_cash: null, counted_cash: null, variance: null };
    if (body.action === 'move') {
      drawer = { ...drawer, moves: -100 };
      if (!dropped) { dropped = true; return route.abort('connectionreset'); }
    }
    if (body.action === 'close') {
      if (!body.note) { drawer = { ...drawer, status: 'counting' }; return route.fulfill({ status: 409, json: { success: false, error: { code: 'VARIANCE_NOTE_REQUIRED', message: 'The Count Does Not Match. Count Again, Or Add A Note To Close It' } } }); }
      drawer = { ...drawer, status: 'closed', closed_at: new Date().toISOString(), expected_cash: 200, counted_cash: body.counted_cash, variance: -5, variance_note: body.note };
      return route.fulfill({ json: { success: true, data: { drawer_id: DRAWER, staff_name: drawer.staff_name, expected_cash: 200, counted_cash: body.counted_cash, variance: -5 } } });
    }
    return route.fulfill({ json: { success: true, data: { drawer_id: DRAWER } } });
  });
  const fits = async (name: string, width: number) => {
    const sheet = page.getByRole('dialog', { name: 'Cashier Drawers' });
    expect(await sheet.evaluate((node) => node.scrollWidth - node.clientWidth), `${name} fits ${width}`).toBeLessThanOrEqual(1);
    for (const button of await sheet.getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.height, 'touch height').toBeGreaterThanOrEqual(43);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    }
    await page.screenshot({ path: info.outputPath(`cashier-drawers-${name}-${width}.png`) });
  };
  const submit = async (button: string) => {
    await page.getByRole('button', { name: button, exact: true }).click();
    const pad = page.locator('[role="dialog"]').filter({ has: page.getByRole('group', { name: 'PIN Keypad' }) });
    await expect(pad).toBeVisible();
    for (const digit of '1234') { await page.keyboard.press(digit); await page.waitForTimeout(90); }
    if (await pad.isVisible()) await page.keyboard.press('Enter');
    await expect(pad).toHaveCount(0);
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open Drawers', exact: true }).click();
  await page.getByRole('button', { name: 'Open My Drawer' }).click();
  await page.getByLabel('Opening Cash').fill('300');
  await submit('Open Drawer');
  await expect(page.getByTestId('cashier-drawer')).toHaveAttribute('data-status', 'open');
  await fits('open', 390);
  await page.setViewportSize({ width: 1280, height: 900 });
  await fits('open', 1280);

  await page.getByRole('button', { name: /^Drop Cash For/ }).click();
  await page.getByLabel('Amount').fill('100');
  await submit('Drop Cash');
  await expect(page.getByRole('dialog', { name: 'Cashier Drawers' }).getByRole('alert')).toBeVisible();
  await submit('Drop Cash');
  await expect(page.getByText('Bank Moves:')).toBeVisible();
  const moves = sent.filter((s) => s.body.action === 'move');
  expect(moves).toHaveLength(2);
  expect(moves[1]).toEqual(moves[0]); // the same key: the server records it once

  await page.getByRole('button', { name: /^Count And Close For/ }).click();
  await page.getByLabel('Cash Counted').fill('195');
  await submit('Close Drawer');
  await expect(page.getByText('The Count Does Not Match. Count Again, Or Add A Note To Close It')).toBeVisible();
  await page.getByLabel('Note (Optional)').fill('Counted three times');
  await submit('Close Drawer');
  await expect(page.getByTestId('cashier-drawer')).toHaveAttribute('data-status', 'closed');
  await expect(page.getByText('Difference:')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await fits('closed', 390);
  expect(new URL(page.url()).pathname).toBe('/commander/cashier');
});

test('a refund whose code cannot be downloaded sends nothing, says so, and works on the next press', async ({ page, context, baseURL }) => {
  test.setTimeout(240_000);
  await open(page, context, baseURL);
  const SALE = 'e1000000-0000-4000-8000-000000000001';
  const sale = { id: SALE, venue_id: VENUE_ID, type: 'buy_in', amount: 100, payment_method: 'cash', player_name: 'Alex Rivera', created_at: new Date().toISOString(), voided_at: null };
  const writes: string[] = [];
  await context.route((url) => /\/api\/(commander\/)?cashier$/.test(url.pathname), (route) => {
    const method = route.request().method();
    if (method === 'GET') return route.fulfill({ json: { success: true, data: [sale], total_count: 1, summary: {}, business_date: '2026-12-18' } });
    writes.push(method);
    return route.fulfill({ json: { success: true, data: { ...sale, voided_at: new Date().toISOString(), void_transaction_id: 'v1' } } });
  });
  // The file is found by a sentence only it holds, so a renamed chunk is still blocked.
  let blocked = 0; let offline = true;
  await context.route('**/_next/static/chunks/**', async (route) => {
    if (!offline) return route.fallback();
    const response = await route.fetch();
    if (!(await response.text()).includes('The Original Receipt Has No Member ID')) return route.fulfill({ response });
    blocked += 1;
    return route.abort('connectionreset');
  });
  await load(page);
  await page.getByRole('button', { name: 'Transaction Log', exact: true }).click();
  const refund = async () => {
    await page.getByRole('button', { name: /^(Void|Refund)$/i }).first().click();
    const reason = page.getByRole('dialog', { name: 'Reason For Void Or Refund' });
    await reason.getByLabel('Reason', { exact: true }).fill('Wrong Player');
    await reason.getByRole('button', { name: 'Continue' }).click();
    await typePin(page);
  };
  await refund();
  await expect(page.getByText('Transaction Failed, Please Try Again')).toBeVisible();
  expect(blocked).toBeGreaterThan(0);
  expect(writes).toEqual([]);
  offline = false;
  await refund();
  await page.getByRole('button', { name: /^Confirm (Void|Refund)$/ }).click();
  await expect.poll(() => writes[0]).toBe('PATCH');
  expect(new URL(page.url()).pathname).toBe('/commander/cashier');
});
