/**
 * PRACTICE CASHIER (2026-12-18): a trainee does every cage task on the real
 * Cashier page, at phone and desktop width, and not one request with a player
 * or money in it leaves the browser. After Leave Practice the real cashier
 * talks to the network again. Every other window is then opened and finished,
 * and a walk presses every tool key: none may say Not Available In Practice.
 */
import { test, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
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
    const w = window as unknown as { __printed: number; __posted: string[]; __refused: string[]; __opened: number };
    w.__printed = 0; w.__posted = []; w.__refused = []; w.__opened = 0;
    const openWindow = window.open;
    window.open = (...args) => { w.__opened += 1; return openWindow.apply(window, args); };
    // A message that is on screen for a moment only still counts.
    new MutationObserver(() => {
      const text = document.body?.textContent || '';
      if (/Not Available In Practice/i.test(text)) w.__refused.push(text.match(/.{0,80}Not Available In Practice/i)![0]);
    }).observe(document, { childList: true, subtree: true, characterData: true });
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

/** What every test here works with. */
function desk(page: Page, info: TestInfo, width: number) {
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
  const find = async (name: string) => {
    await tile('Scan Player Card').click();
    await dialog('Find Player').getByRole('textbox').last().fill(name);
    await dialog('Find Player').getByRole('button', { name: new RegExp(name) }).first().click();
    await expect(card).toContainText(name);
    await expect(dialogs).toHaveCount(0);
  };
  /** On a phone a message can lie over a window until it is dismissed. */
  const quiet = async () => {
    const gone = page.getByTestId('cashier-toast-dismiss').first();
    for (let i = 0; i < 6 && (await gone.count()); i += 1) await gone.click({ timeout: 2_000 }).catch(() => {});
  };
  return { bar, dialogs, dialog, tile, card, shot, fits, find, quiet };
}

/** Nothing left the browser, printed, opened a window, reached another tab or was refused. */
async function keptInside(page: Page, api: string[]) {
  expect(leaks(api), 'no player, money or write request left the browser').toEqual([]);
  const seen = await page.evaluate(() => {
    const w = window as unknown as { __printed: number; __posted: string[]; __refused: string[]; __opened: number };
    return { printed: w.__printed, opened: w.__opened, refused: w.__refused, posted: w.__posted.filter((name) => !/auth|theme|avatar/.test(name)) };
  });
  expect(seen).toEqual({ printed: 0, opened: 0, refused: [], posted: [] });
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => /snapshot|offline|print|branding|pending/.test(key)))).toEqual([]);
}

for (const width of [390, 1280]) {
  test(`every cage task works on the imaginary room at ${width} wide and nothing leaves the browser`, async ({ page, context, baseURL }, info) => {
    test.setTimeout(300_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    const api = await open(page, context, baseURL);
    const { bar, dialogs, dialog, tile, card, shot, fits, find } = desk(page, info, width);
    const pin = async (digits = '1234') => {
      const pad = page.getByRole('dialog', { name: /PIN|Drawer|Cash|Count/ }).filter({ has: page.getByRole('button', { name: /^1$|Digit 1|Key 1/ }) }).last();
      if (!(await pad.waitFor({ timeout: 2_500 }).then(() => true, () => false))) return false;
      for (const digit of digits) { await page.keyboard.press(digit); await page.waitForTimeout(90); }
      await page.keyboard.press('Enter');
      return true;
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
      // The pay window ignores Escape until the money is recorded; then it closes itself.
      await expect(dialogs).toHaveCount(1);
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

    await bar.getByRole('button', { name: 'Tasks 6/16' }).click();
    await expect(page.getByTestId('practice-tasks').locator('li[data-done]')).toHaveCount(6);
    await shot('tasks');

    await test.step('Start Over is a new room', async () => {
      await bar.getByRole('button', { name: 'Start Over' }).click();
      await expect(bar.getByRole('button', { name: 'Tasks 0/16' })).toBeVisible();
      await expect.poll(expected).toBe(2350);
      await expect(page.getByText('No Player Selected')).toBeVisible();
    });

    await page.waitForTimeout(2_500);
    await keptInside(page, api);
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

for (const width of [390, 1280]) {
  test(`every other cage window opens and finishes at ${width} wide, and nothing leaves the browser`, async ({ page, context, baseURL }, info) => {
    page.setDefaultTimeout(20_000);
    test.setTimeout(420_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    const api = await open(page, context, baseURL);
    const { bar, dialogs, dialog, tile, card, fits, find, quiet } = desk(page, info, width);
    const tools = page.getByRole('region', { name: 'Additional Cashier Tools' });
    const tool = (name: string) => tools.getByRole('button', { name: new RegExp(`^${name}`) }).first();
    const openTool = async (name: string) => { await tool(name).click(); await quiet(); };
    const close = async () => { await page.keyboard.press('Escape'); await expect(dialogs).toHaveCount(0); };
    const tasks = () => bar.getByRole('button', { name: /^Tasks/ }).textContent();

    await test.step('Satellite voucher: an unknown one, then the real one, once', async () => {
      const scan = async (code: string) => {
        await tile('Scan Player Card').click();
        await dialog('Find Player').getByRole('textbox').last().fill(code);
        await page.keyboard.press('Enter');
      };
      const sheet = dialog('Tournament Registration');
      await scan('SAT-PRACTICE1');
      const banner = sheet.getByTestId('cashier-satellite-voucher-banner');
      await expect(banner).toContainText('Chip Stackwell');
      await fits('voucher');
      await sheet.getByTestId('cashier-redeem-satellite-voucher-btn').click();
      await expect(page.getByText(/Redeemed SAT-PRACTICE1 - Registered Chip Stackwell In Practice/).first()).toBeVisible();
      if (await dialogs.count()) await close();
      await scan('SAT-USED1');
      await expect(banner).toContainText(/redeemed/i);
      await expect(sheet.getByTestId('cashier-redeem-satellite-voucher-btn')).toHaveCount(0);
      await close();
    });

    await tile('More Cashier Tools').click();

    await test.step('Seat In Cash Game', async () => {
      await find('Penny');
      await openTool('Seat In Cash Game');
      const sheet = dialogs.last();
      await sheet.getByRole('button', { name: /^Table 1/ }).click();
      await sheet.getByRole('button', { name: 'Seat 4', exact: true }).click();
      await sheet.getByRole('button', { name: 'Seat Player In Cash Game' }).click();
      await expect(sheet.getByText('Seat 4 Is Occupied By Gus Guestman')).toBeVisible();
      await fits('seat-taken');
      await sheet.getByRole('button', { name: 'Auto Seat' }).click();
      await sheet.getByRole('button', { name: 'Seat Player In Cash Game' }).click();
      await expect(page.getByText('Seated Penny Practice At Table 1 Seat 2').first()).toBeVisible();
      await expect(dialogs).toHaveCount(0);
    });

    await test.step('Chip pre-orders: rack one, deliver it, place one, and hand one over at the window', async () => {
      const queue = tools.locator('section').filter({ hasText: 'Pre-Order Chips' }).first();
      const rita = queue.locator('div.rounded-xl').filter({ hasText: 'Rita Rehearsal' });
      await rita.getByRole('button', { name: 'Mark Racked' }).click();
      await expect(rita).toContainText('Racked');
      await rita.getByRole('button', { name: 'Deliver' }).click();
      await expect(rita).toHaveCount(0);
      await queue.getByRole('button', { name: 'New Chip Pre-Order' }).click();
      await queue.getByRole('button', { name: 'Queue Rack Order' }).click();
      await expect(queue).toContainText('Penny Practice');
      await find('Chip');
      const pickup = page.getByTestId('cashier-preorder-pickup-banner');
      await expect(pickup).toContainText('Unconfirmed: Same Name');
      await pickup.getByTestId('cashier-preorder-confirm-identity').check();
      await pickup.getByTestId('cashier-preorder-dispense').click();
      await expect(pickup).toHaveCount(0);
      await expect(bar).toContainText('Printing Is Off In Practice');
    });

    await test.step('Chip Fills: the whole way, with a wrong PIN first, and a new one', async () => {
      await openTool('Chip Fills');
      const sheet = dialog('Chip Fills And Runner Dispatch');
      await sheet.getByRole('button', { name: 'Dispatch', exact: true }).click();
      await sheet.getByRole('button', { name: 'Mark In Transit' }).click();
      await sheet.getByRole('button', { name: 'Verify & Sign' }).click();
      const cancel = await sheet.getByPlaceholder('Enter Manager PIN').locator('xpath=..').getByRole('button', { name: 'Cancel' }).evaluate((node) => node.getBoundingClientRect().right);
      expect(cancel, 'the PIN row stays on the screen').toBeLessThanOrEqual(width);
      await fits('fill-sign');
      await sheet.getByPlaceholder('Enter Manager PIN').fill('9999');
      await sheet.getByRole('button', { name: 'Confirm Sign' }).click();
      await expect(sheet.getByText('Invalid Manager PIN')).toBeVisible();
      await sheet.getByPlaceholder('Enter Manager PIN').fill('1234');
      await sheet.getByRole('button', { name: 'Confirm Sign' }).click();
      await expect(sheet.getByText(/Marked Signed/)).toBeVisible();
      await sheet.getByRole('button', { name: 'New Fill / Runner' }).click();
      await sheet.getByPlaceholder('Table #').fill('1');
      await sheet.getByPlaceholder('1000').fill('300');
      await fits('fill-new');
      await sheet.getByRole('button', { name: 'Create Table Fill Ticket' }).click();
      await expect(sheet.getByText('$300').first()).toBeVisible();
      await expect(bar).toContainText('Printing Is Off In Practice');
      await close();
    });

    await test.step('Vault & Markers: count, drop box, marker and repayment', async () => {
      await openTool('Vault & Markers');
      const sheet = dialog('Cage Vault And Player Markers');
      await sheet.getByLabel(/Cash Bills/).fill('24000');
      await sheet.getByRole('button', { name: 'Save Main Vault Snapshot' }).click();
      await expect(sheet.getByText('Main Vault Snapshot Saved')).toBeVisible();
      await expect(sheet.getByText(/Bankroll \$125,000/)).toBeVisible(); // $24,000 + $100,500 chips + $500 owed
      await fits('vault');
      await sheet.getByRole('button', { name: 'Drop Reconciliation' }).click();
      await sheet.locator('#drop-expected').fill('500');
      await sheet.locator('#drop-counted').fill('440');
      await sheet.getByLabel('Manager PIN For Drop Reconciliation').fill('1234');
      await sheet.getByRole('button', { name: 'Record Drop Reconciliation' }).click();
      await expect(sheet.getByText('Signed By Practice Manager')).toBeVisible();
      await fits('drop');
      await sheet.getByRole('button', { name: 'Player Markers' }).click();
      await sheet.locator('#marker-player-name').fill('Penny Practice');
      await sheet.locator('#marker-amount').fill('2500');
      await sheet.getByLabel('Manager PIN For VIP Marker Issuance').fill('1234');
      await sheet.getByRole('button', { name: 'Issue VIP Marker' }).click();
      await expect(sheet.getByText('VIP Player Marker Issued')).toBeVisible();
      await sheet.getByRole('button', { name: 'Record Repayment' }).first().click();
      await sheet.getByLabel('Marker Repayment Amount').fill('500');
      await sheet.getByText(/I Confirmed This Player/).click();
      await fits('marker-repay');
      await sheet.getByRole('button', { name: 'Confirm Payment' }).click();
      await expect(sheet.getByText('Marker Repayment Recorded')).toBeVisible();
      await close();
    });

    await test.step('Title 31, the denomination counter and the player chip vault', async () => {
      await find('Winnie');
      await tile('Cash Game Buy In').click();
      await dialog('Cash Game Buy-In').getByLabel('Custom Amount').fill('3200');
      await dialog('Cash Game Buy-In').getByRole('button', { name: /Print Buy-In Receipt/ }).click();
      await page.getByRole('dialog', { name: /PIN/ }).last().waitFor();
      for (const digit of '1234') { await page.keyboard.press(digit); await page.waitForTimeout(90); }
      await page.keyboard.press('Enter');
      await expect(page.getByText(/Buy-In Recorded, \$3,200, Winnie/)).toBeVisible();
      await expect(dialogs).toHaveCount(0);
      await expect(page.locator('h2').filter({ hasText: /Recorded$/ })).toHaveCount(0, { timeout: 8_000 });
      await openTool('Cage Tools & Title 31');
      const sheet = dialog('Cage Compliance And Tools Drawer');
      await expect(sheet.getByText('Winnie Testwinner').first()).toBeVisible();
      await fits('title31');
      await sheet.getByRole('button', { name: 'Denomination Counter' }).click();
      await sheet.getByRole('button', { name: 'Blind Count Mode' }).click();
      await sheet.getByRole('spinbutton').first().fill('10');
      await sheet.getByRole('button', { name: 'Submit Blind Count' }).click();
      await sheet.getByLabel('Manager Co-Sign PIN').fill('1234');
      await page.keyboard.press('Enter');
      await expect(sheet.getByText(/Blind Count Variance Co-Signed By/).first()).toBeVisible();
      await fits('counter');
      await sheet.getByRole('button', { name: /^Player Chip Vault/ }).click();
      await sheet.locator('#vault-box-num').fill('12');
      await sheet.locator('#vault-deposit-amt').fill('150');
      await sheet.getByRole('button', { name: 'Record Vault Deposit' }).click();
      await expect(sheet.getByText('Deposited $150 To Box #12')).toBeVisible();
      await sheet.getByRole('button', { name: 'Withdraw', exact: true }).first().click();
      await sheet.getByLabel('Withdrawal Amount').fill('1150.01');
      await sheet.getByRole('button', { name: 'Confirm Withdrawal' }).click();
      await expect(sheet.getByText('Insufficient Box Balance')).toBeVisible();
      await sheet.getByLabel('Withdrawal Amount').fill('50');
      await sheet.getByRole('button', { name: 'Confirm Withdrawal' }).click();
      await expect(sheet.getByText('Withdrew $50 From Box #12')).toBeVisible();
      await fits('chip-vault');
      await sheet.getByRole('button', { name: 'Print Custody Receipt' }).first().click();
      await expect(bar).toContainText('Printing Is Off In Practice');
      await close();
    });

    await test.step('League Escrow & Dues shows what is held, and its ways out stay in practice', async () => {
      await tool('League Escrow & Dues').click();
      const panel = page.getByTestId('cashier-league-escrow-panel');
      await expect(panel).toContainText('$640');
      await expect(panel).toContainText('Practice Dues League');
      for (const way of [panel.getByRole('button', { name: /Season Console/ }), panel.getByRole('button', { name: 'Verify Receipt' }), panel.getByRole('link', { name: 'Collect Dues / Pay' }).first()]) {
        await way.click();
        await expect(bar).toContainText('That Opens The Real Room. Leave Practice First');
        await expect(page).toHaveURL(/\/commander\/cashier\/practice$/);
      }
      await tool('League Escrow & Dues').click();
    });

    await test.step('Print New Card: replace a lost card, print it, check it, and the old one is dead', async () => {
      await tool('Print New Card').click();
      const sheet = dialog('Reprint Or Print Member Card');
      const reissue = sheet.getByRole('button', { name: 'Revoke Lost & Reissue' });
      if (!(await reissue.waitFor({ timeout: 4_000 }).then(() => true, () => false))) {
        await sheet.getByLabel('Search For Player').fill('Winnie');
        await sheet.getByRole('button', { name: /Winnie/ }).first().click();
      }
      await reissue.click();
      await expect(page.getByText(/Old Card Revoked Instantly/).first()).toBeVisible();
      await sheet.getByRole('button', { name: /^Print Member Card/ }).click();
      await expect(bar).toContainText('Printing Is Off In Practice');
      await sheet.getByLabel('Scan Printed Sticker To Verify').fill('PRACTICE-PR-1004-V2');
      await page.keyboard.press('Enter');
      await expect(page.getByText(/Card Scan Verified/).first()).toBeVisible();
      await fits('member-card');
      await sheet.getByRole('button', { name: 'Close Print Card Modal' }).click();
      await expect(dialogs).toHaveCount(0);
      await tile('Scan Player Card').click();
      await dialog('Find Player').getByRole('textbox').last().fill('PRACTICE-PR-1004');
      await page.keyboard.press('Enter');
      await expect(page.getByText(/Revoked \/ Lost Card For Winnie Testwinner/).first()).toBeVisible();
      if (await dialogs.count()) await close();
    });

    await test.step('Full Registration and Close Day stay in practice too', async () => {
      await tile('Tournament Registration').click();
      await dialog('Tournament Registration').getByRole('button', { name: 'Full Registration' }).first().click();
      await expect(bar).toContainText('That Opens The Real Room');
      await expect(page).toHaveURL(/\/commander\/cashier\/practice$/);
      await close();
    });

    // voucher, seat, preorder, fill, vault, drop, marker, box, title31, card, and the Buy-In above.
    expect(await tasks()).toContain('11/16');
    await bar.getByRole('button', { name: /^Tasks/ }).click();
    const list = await page.getByTestId('practice-tasks').evaluate((node) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right - innerWidth, bottom: r.bottom - innerHeight, wide: node.scrollWidth - node.clientWidth }; });
    expect(list.left).toBeGreaterThanOrEqual(0);
    for (const past of [list.right, list.bottom, list.wide]) expect(past).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath(`tasks-all-${width}.png`) });
    await expect(card).toBeVisible();
    await page.waitForTimeout(1_500);
    await keptInside(page, api);
    expect(errors).toEqual([]);
  });

  test(`no key on the practice cashier says Not Available In Practice at ${width} wide`, async ({ page, context, baseURL }, info) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width, height: 844 });
    const api = await open(page, context, baseURL);
    const { bar, dialogs, tile, find, quiet } = desk(page, info, width);
    await tile('More Cashier Tools').click();
    const tools = page.getByRole('region', { name: 'Additional Cashier Tools' });
    await expect(tools.getByRole('button', { name: 'Chip Fills' })).toBeVisible();
    const pressed: string[] = [];

    const walk = async (player: string) => {
      // The keys themselves are read from the page, so a new tool is walked without being listed here.
      const keys = [
        ...(await page.getByRole('region', { name: 'Cashier Actions' }).locator('[data-cashier-action]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label') || ''))),
        ...(await tools.locator('section section button, section[aria-label] button').evaluateAll((nodes) => nodes.map((n) => (n.textContent || '').trim()))),
      ].filter((name, i, all) => name && all.indexOf(name) === i);
      expect(keys.length, `keys for ${player}`).toBeGreaterThan(18);
      for (const name of keys) {
        const key = page.getByRole('button', { name, exact: true }).first();
        if (!(await key.count()) || !(await key.isEnabled())) continue; // it changed its own name, like Hide Transaction Log
        await key.click();
        pressed.push(`${player}: ${name}`);
        await page.waitForTimeout(500);
        // Inside a window: each of its own tabs.
        for (const tab of ['Denomination Counter', 'Player Chip Vault', 'Drop Reconciliation', 'Player Markers', 'New Fill / Runner']) {
          const inner = dialogs.getByRole('button', { name: new RegExp(`^${tab}`) }).first();
          if (await inner.count()) { await quiet(); await inner.click({ timeout: 15_000 }); await page.waitForTimeout(250); }
        }
        for (let i = 0; i < 4 && (await dialogs.count()); i += 1) { await page.keyboard.press('Escape'); await page.waitForTimeout(250); }
        await expect(dialogs, `${name} closes`).toHaveCount(0);
        await expect(page, `${name} stays in practice`).toHaveURL(/\/commander\/cashier\/practice$/);
        expect(await page.evaluate(() => (window as unknown as { __refused: string[] }).__refused), name).toEqual([]);
      }
    };
    await walk('No Player');
    await find('Penny');
    await walk('Penny');
    await info.attach('keys pressed', { body: pressed.join('\n'), contentType: 'text/plain' });
    for (const name of ['Chip Fills', 'Vault & Markers', 'Cage Tools & Title 31', 'League Escrow & Dues', 'Seat In Cash Game', 'Print New Card', 'Cashier Drawers', 'Table Chip Fill']) expect(pressed).toContain(`Penny: ${name}`);
    await expect(bar).toBeVisible();
    await page.waitForTimeout(1_000);
    await keptInside(page, api);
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
