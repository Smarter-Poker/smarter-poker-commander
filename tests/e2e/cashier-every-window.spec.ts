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
    if (path === `/tournaments/${TOURNAMENT_ID}/entries`) return { entries: [] };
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
}

const WINDOWS: Array<[key: string, dialog: string]> = [
  ['Scan Player Card', 'Find Player'],
  ['Add Time', 'Add Time'],
  ['Tournament Registration', 'Tournament Registration'],
  ['Update Membership', 'Update Membership'],
  ['Cash Game Buy In', 'Cash Game Buy-In'],
  ['Cash Out Chips', 'Cash-Out Chips'],
  ['Tournament Cash Out', 'Tournament Cash Out'],
  ['History', 'Transaction History'],
  ['Print Card', 'Reprint Or Print Member Card'],
  ['Table Chip Fill', 'Table Chip Fill'],
  ['Table Chip Credit', 'Table Chip Credit'],
  ['Cancel A Registration', 'Cancel A Registration'],
  ['Seat In Cash Game', 'Seat In Cash Game'],
  ['Chip Fills', 'Chip Fills And Runner Dispatch'],
  ['Vault & Markers', 'Cage Vault And Player Markers'],
  ['Cage Tools & Title 31', 'Cage Compliance And Tools Drawer'],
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
    ['Full Registration', async () => { await page.getByRole('button', { name: 'Tournament Registration', exact: true }).click(); await page.getByRole('button', { name: 'Full Registration' }).click(); }, `/commander/td/${TOURNAMENT_ID}/register`],
    ['Open Tournament Controls', async () => { await page.getByRole('button', { name: 'Tournament Registration', exact: true }).click(); await page.getByRole('button', { name: 'Open Tournament Controls' }).click(); }, '/commander/tournament-controls'],
    ['Close Day Reconciliation', async () => { await page.getByRole('button', { name: 'Daily Cage Drawer' }).click(); await page.getByRole('button', { name: 'Close Day Reconciliation' }).click(); }, '/commander/close-day'],
    ['Season Console', async () => { await page.getByRole('button', { name: 'League Escrow & Dues' }).click(); await page.getByRole('button', { name: /Season Console/ }).click(); }, '/commander/leagues'],
    ['Collect Dues / Pay', async () => { await page.getByRole('button', { name: 'League Escrow & Dues' }).click(); await page.getByRole('link', { name: /Collect Dues/ }).click(); }, '/commander/leagues'],
    ['Verify Receipt', async () => { await page.getByRole('button', { name: 'League Escrow & Dues' }).click(); await page.getByRole('button', { name: 'Verify Receipt' }).click(); }, '/commander/verify-receipt'],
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
  for (const label of [...new Set(labels)].filter(Boolean)) {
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
