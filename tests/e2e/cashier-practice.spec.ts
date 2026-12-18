/**
 * PRACTICE CASHIER (2026-12-18): a trainee does every cage task on the real
 * Cashier page, at phone and desktop width, and not one request with a player
 * or money in it leaves the browser. After Leave Practice the real cashier
 * talks to the network again.
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { fakeRoom, unlockIfGated, VENUE_ID } from './staffDeviceFixtures';

test.use({ video: 'off', serviceWorkers: 'block' });

/** Room configuration the page layout may read. Anything else is a leak. */
const READABLE = new Set(['/api/commander/settings', '/api/commander/health']);

async function open(page: Page, context: BrowserContext, baseURL: string | undefined) {
  const api: string[] = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') || request.method() !== 'GET') api.push(`${request.method()} ${url.pathname}`);
  });
  await context.addInitScript(() => {
    localStorage.setItem('commander_cashier_scan_mode_v1', 'profile_only');
    const w = window as unknown as { __printed: number; __posted: string[] };
    w.__printed = 0; w.__posted = [];
    window.print = () => { w.__printed += 1; };
    const post = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function postMessage(message) { w.__posted.push(this.name); post.call(this, message); };
  });
  await fakeRoom(context, baseURL, (path) => {
    if (path === '/settings') return { venue_id: VENUE_ID, venue_type: 'texas', room_open: true, time_billing_rate: 99, venue_profile: { id: VENUE_ID, name: 'The Real Room', venue_type: 'club', timezone: 'America/Chicago' } };
    if (path === '/cashier') return [];
    return undefined;
  });
  await page.goto('/commander/cashier/practice', { waitUntil: 'domcontentloaded' });
  await unlockIfGated(page);
  await expect(page.getByRole('region', { name: 'Cashier Actions' })).toBeVisible({ timeout: 30_000 });
  return api;
}
const leaks = (api: string[]) => api.filter((line) => !(line.startsWith('GET ') && READABLE.has(line.slice(4))));

for (const width of [390, 1280]) {
  test(`every cage task works on the imaginary room at ${width} wide and nothing leaves the browser`, async ({ page, context, baseURL }, info) => {
    test.setTimeout(300_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    const api = await open(page, context, baseURL);
    const bar = page.getByTestId('practice-bar');
    const dialogs = page.locator('[role="dialog"]:visible');
    const dialog = (name: string) => page.getByRole('dialog', { name });
    const tile = (name: string) => page.getByRole('button', { name, exact: true }).first();
    const card = page.getByRole('region', { name: 'Selected Player Status' });
    const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
    /** The window on screen fits, and starts below the practice bar. */
    const fits = async (name: string) => {
      const barBottom = await bar.evaluate((node) => node.getBoundingClientRect().bottom);
      for (const sheet of await dialogs.all()) {
        const box = await sheet.evaluate((node) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, wide: node.scrollWidth - node.clientWidth }; });
        expect(box.wide, `${name} does not overflow sideways`).toBeLessThanOrEqual(1);
        expect(box.left, name).toBeGreaterThanOrEqual(0);
        expect(box.right, name).toBeLessThanOrEqual(width + 1);
        expect(box.top, `${name} starts below the practice bar`).toBeGreaterThanOrEqual(barBottom - 1);
        expect(box.bottom, `${name} ends on the screen`).toBeLessThanOrEqual(845);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(1);
      await shot(name);
    };
    const pin = async (digits = '1234') => {
      const pad = page.getByRole('dialog', { name: /PIN|Drawer|Cash|Count/ }).filter({ has: page.getByRole('button', { name: /^1$|Digit 1|Key 1/ }) }).last();
      if (!(await pad.waitFor({ timeout: 2_500 }).then(() => true, () => false))) return false;
      for (const digit of digits) { await page.keyboard.press(digit); await page.waitForTimeout(90); }
      await page.keyboard.press('Enter');
      return true;
    };
    const find = async (name: string) => {
      await tile('Scan Player Card').click();
      await dialog('Find Player').getByRole('textbox').last().fill(name);
      await dialog('Find Player').getByRole('button', { name: new RegExp(name) }).first().click();
      await expect(card).toContainText(name);
      await expect(dialogs).toHaveCount(0);
    };
    const expected = async () => {
      const text = await page.getByRole('region', { name: 'Daily Cage Drawer Reconciliation' }).getByText('Expected Cash', { exact: true }).locator('xpath=following-sibling::*[1]').textContent();
      return Number(String(text).replace(/[^0-9.-]/g, ''));
    };
    const overlayGone = () => expect(page.getByText(/Recorded$|Processed$|^Time Added$|^Membership Updated$/).and(page.locator('h2'))).toHaveCount(0, { timeout: 8_000 });

    await expect(bar).toContainText('Nothing Here Is Real');
    await expect(bar).toContainText('Practice PIN 1234');
    await expect(page.getByText('The Real Room')).toHaveCount(0);
    await shot('practice-home');
    await expect.poll(expected).toBe(2350);

    await test.step('find a player, and a banned one is refused', async () => {
      await page.keyboard.press('/');
      await expect(dialog('Find Player')).toBeVisible();
      await fits('find-player');
      await dialog('Find Player').getByRole('textbox').last().fill('PR-1006');
      await page.keyboard.press('Enter');
      await expect(page.getByText('Member Is Banned From This Venue')).toBeVisible();
      await page.getByTestId('cashier-toast-dismiss').first().click();
      await find('Oldie');
      await expect(page.getByTestId('cashier-id-expired')).toBeVisible();
      await find('Penny');
    });

    await test.step('Buy-In, with a wrong PIN first', async () => {
      await tile('Cash Game Buy In').click();
      await dialog('Cash Game Buy-In').getByLabel('Custom Amount').fill('300');
      await fits('buy-in');
      await dialog('Cash Game Buy-In').getByRole('button', { name: /Print Buy-In Receipt/ }).click();
      await pin('9999');
      await expect(page.getByText('Invalid PIN')).toBeVisible();
      await fits('pin');
      await pin();
      await expect(page.getByText('Buy-In Recorded, $300, Penny Practice')).toBeVisible();
      await expect(bar).toContainText('Printing Is Off In Practice');
      await expect(dialogs).toHaveCount(0);
      await expect.poll(expected).toBe(2650);
      await overlayGone();
    });

    await test.step('Cash-Out', async () => {
      await tile('Cash Out Chips').click();
      await dialog('Cash-Out Chips').getByLabel('Custom Amount').fill('120');
      await fits('cash-out');
      await dialog('Cash-Out Chips').getByRole('button', { name: /Record Cash-Out/ }).click();
      await pin();
      await expect(page.getByText('Cash-Out Recorded, $120, Penny Practice')).toBeVisible();
      await expect.poll(expected).toBe(2530);
      await overlayGone();
    });

    await test.step('Add Time', async () => {
      await tile('Add Time').click();
      await dialog('Add Time').getByRole('button', { name: /5 Hour Package/ }).click();
      await fits('add-time');
      await dialog('Add Time').getByRole('button', { name: /Collect \$50/ }).click();
      await pin();
      await expect(card).toContainText('7h 0m');
      await expect.poll(expected).toBe(2580);
      await overlayGone();
    });

    await test.step('Membership', async () => {
      await tile('Update Membership').click();
      await dialog('Update Membership').getByRole('button', { name: /Monthly Club/ }).first().click();
      await fits('membership');
      await dialog('Update Membership').getByRole('button', { name: /\$40/ }).last().click();
      await pin();
      await expect(page.getByText('Monthly Club Membership, $40, Penny Practice')).toBeVisible();
      await expect.poll(expected).toBe(2620);
      await overlayGone();
    });

    await test.step('Register for a tournament, then cancel it from the player card', async () => {
      await tile('Tournament Registration').click();
      const sheet = dialog('Tournament Registration');
      await expect(sheet.getByText('Practice Nightly').first()).toBeVisible();
      await fits('register');
      const nightly = sheet.locator('*').filter({ hasText: 'Practice Nightly' }).filter({ has: page.getByTestId('cashier-seat-tourn-register') }).last();
      await nightly.getByTestId('cashier-seat-tourn-register').click();
      await expect(page.getByText(/Registered Penny Practice For Practice Nightly/).first()).toBeVisible();
      await expect(dialogs).toHaveCount(0);
      await expect(card.getByText('Practice Nightly')).toBeVisible();
      await tile('Scan Player Card').click(); await page.keyboard.press('Escape');
      await card.getByRole('button', { name: 'Cancel Registration For Practice Nightly' }).click();
      await dialog('Cancel A Registration').getByRole('button', { name: 'Wrong Event' }).click();
      await fits('cancel-registration');
      await dialog('Cancel A Registration').getByRole('button', { name: 'Cancel Registration', exact: true }).click();
      await expect(page.getByText('Penny Practice Cancelled. Return $100 To The Player').first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(card.getByText('Practice Nightly')).toHaveCount(0);
      await expect.poll(expected).toBe(2620);
    });

    await test.step('Tournament payout', async () => {
      await find('Winnie');
      await tile('Tournament Cash Out').click();
      const sheet = page.locator('[data-satin-dialog="cashier-tournament-cash-out"]');
      await sheet.getByRole('combobox', { name: 'Tournament', exact: true }).selectOption({ index: 2 }).catch(() => {});
      if (!(await sheet.getByRole('button', { name: 'Pay', exact: true }).count())) await sheet.getByRole('combobox', { name: 'Tournament', exact: true }).selectOption({ index: 1 });
      await fits('tournament-cash-out');
      await sheet.getByRole('button', { name: 'Pay', exact: true }).click();
      await page.getByRole('button', { name: /Confirm Pay \$150/ }).click();
      await expect(sheet.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(dialogs).toHaveCount(0);
      await expect.poll(expected).toBe(2470);
    });

    await test.step('Refund from the Transaction Log', async () => {
      await tile('More Cashier Tools').click();
      await tile('Transaction Log').click();
      const log = page.locator('[class*="divide-y"]').filter({ hasText: 'Penny Practice' }).first();
      await log.locator('> div').filter({ hasText: '$300' }).getByRole('button').last().click();
      await page.getByLabel('Reason', { exact: true }).fill('Wrong Amount');
      await fits('void-reason');
      await page.getByRole('button', { name: 'Continue' }).click();
      await pin();
      await expect(page.getByText(/At Practice Room For \$300\?/)).toBeVisible();
      await page.getByRole('button', { name: /^Confirm (Void|Refund)$/ }).click();
      await expect(page.getByText(/(Void|Refund) Processed, \$300/)).toBeVisible();
      await expect.poll(expected).toBe(2170);
      await overlayGone();
      await page.screenshot({ path: info.outputPath(`log-${width}.png`), fullPage: true });
    });

    await test.step('Open, move, count and close a drawer', async () => {
      await expect(tile('Practice Cashier')).toHaveCount(0);
      await tile('Cashier Drawers').click();
      const sheet = dialog('Cashier Drawers');
      await sheet.getByRole('button', { name: 'Open My Drawer' }).click();
      await sheet.getByLabel('Opening Cash').fill('500');
      await sheet.getByRole('button', { name: 'Open Drawer' }).click();
      await pin();
      await sheet.getByRole('button', { name: /^Add Cash For/ }).click();
      await sheet.getByLabel('Amount').fill('100');
      await sheet.getByRole('button', { name: 'Add Cash', exact: true }).click();
      await pin();
      await expect(sheet.getByTestId('cashier-drawer')).toContainText('+$100.00');
      await fits('drawers');
      await sheet.getByRole('button', { name: /^Count And Close For/ }).click();
      await sheet.getByLabel('Cash Counted').fill('590');
      await sheet.getByRole('button', { name: 'Close Drawer' }).click();
      await pin();
      await expect(sheet.getByRole('alert')).toContainText('The Count Does Not Match');
      await fits('drawer-count');
      await sheet.getByLabel('Cash Counted').fill('600');
      await sheet.getByRole('button', { name: 'Close Drawer' }).click();
      await pin();
      await expect(page.getByText(/Drawer Closed\. \$600\.00 Counted, Exact/).first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialogs).toHaveCount(0);
    });

    await test.step('what practice does not cover says so, and prints nothing', async () => {
      await tile('Open Drawer (No Sale)').click();
      await pin();
      await expect(page.getByTestId('cashier-toast').getByText('Printing Is Off In Practice')).toBeVisible();
      await tile('Thermal Print').click();
      await tile('Seat In Cash Game').click();
      await fits('seat');
      await page.keyboard.press('Escape');
    });

    await bar.getByRole('button', { name: 'Tasks 6/6' }).click();
    await expect(page.getByTestId('practice-tasks').locator('li[data-done]')).toHaveCount(6);
    await shot('tasks');

    await test.step('Start Over is a new room', async () => {
      await bar.getByRole('button', { name: 'Start Over' }).click();
      await expect(bar.getByRole('button', { name: 'Tasks 0/6' })).toBeVisible();
      await expect.poll(expected).toBe(2350);
      await expect(page.getByText('No Player Selected')).toBeVisible();
    });

    await page.waitForTimeout(2_500);
    expect(leaks(api), 'no player, money or write request left the browser').toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __posted: string[] }).__posted.filter((name) => !/auth|theme|avatar/.test(name)))).toEqual([]);
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => /snapshot|offline|print|branding|pending/.test(key)))).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem('commander_cashier_scan_mode_v1'))).toBe('profile_only');
    expect(errors).toEqual([]);

    await test.step('Leave Practice: the real cashier asks the real room again', async () => {
      api.length = 0;
      await bar.getByRole('button', { name: 'Leave Practice' }).click();
      await expect(page).toHaveURL(/\/commander\/cashier$/);
      await expect(page.getByRole('region', { name: 'Cashier Actions' })).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => api.filter((line) => line === 'GET /api/commander/cashier').length).toBeGreaterThan(0);
      await expect(page.getByTestId('practice-bar')).toHaveCount(0);
      expect(await page.evaluate(() => '__cashierPractice' in window)).toBe(false);
      await tile('More Cashier Tools').click();
      await tile('Practice Cashier').click();
      await expect(page).toHaveURL(/\/commander\/cashier\/practice$/);
      await expect(page.getByTestId('practice-bar')).toBeVisible();
    });
  });
}

test('a link out of practice inside the app also gives the network back', async ({ page, context, baseURL }) => {
  const api = await open(page, context, baseURL);
  expect(leaks(api)).toEqual([]);
  await page.evaluate(() => (window as unknown as { next: { router: { push: (url: string) => void } } }).next.router.push('/commander/cashier'));
  await expect(page).toHaveURL(/\/commander\/cashier$/);
  await expect.poll(() => api.filter((line) => line === 'GET /api/commander/cashier').length).toBeGreaterThan(0);
  expect(await page.evaluate(() => '__cashierPractice' in window)).toBe(false);
});
