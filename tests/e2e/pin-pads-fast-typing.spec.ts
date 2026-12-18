/**
 * A PIN TYPED AT NUMBER-PAD SPEED (2026-12-18). Keys about 90 ms apart used to be
 * taken for a card scan, and every pad but the Cashier's lost digits 2 to 4. A
 * real scan must still leave no digits and submit nothing, and Enter must never
 * press the digit key that was tapped last.
 */
import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, VENUE_ID } from './staffDeviceFixtures';

test.use({ video: 'off', serviceWorkers: 'block' });

/** Every PIN the page sends to `path`, and the answer it gets. */
async function pinsSentTo(context: BrowserContext, path: RegExp, answer: object) {
  const pins: string[] = [];
  await context.route((url) => path.test(url.pathname), async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    pins.push(route.request().postDataJSON().pin_code);
    return route.fulfill({ json: { success: true, data: answer } });
  });
  return pins;
}
async function type(page: Page, keys: string, gap: number) {
  for (const key of keys) { await page.keyboard.press(key); await page.waitForTimeout(gap); }
}
async function open(page: Page, route: string) {
  await page.goto(route, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
}
/** The scan detector of a staff page is loaded after it; the dealer tablet runs its own. */
const detectorReady = (page: Page) => page.waitForFunction(() => (window as unknown as { __commanderPowerHostActive?: boolean }).__commanderPowerHostActive, undefined, { timeout: 30_000 });
const staff = { id: 's1', user_id: 's1', venue_id: VENUE_ID, display_name: 'Pin Owner', role: 'owner' };

test('the shared staff PIN window keeps every digit, ignores a scan, and Enter never presses a digit', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  await fakeRoom(context, baseURL, (path) => {
    if (path === '/time-billing/sessions') {
      return [{ id: 'b1', venue_id: VENUE_ID, player_name: 'Alex Rivera', status: 'active', table_number: 1, seat_number: 1, start_time: new Date(Date.now() - 1_800_000).toISOString(), hourly_rate: 12 }];
    }
    return undefined;
  });
  await open(page, '/commander/time-billing');
  await detectorReady(page);
  const pins = await pinsSentTo(context, /\/staff\/verify-pin$/, { valid: true, staff });
  await page.getByRole('button', { name: /^Stop/ }).first().click();
  const pad: Locator = page.getByRole('dialog', { name: 'Enter Staff PIN' });
  await expect(pad).toBeVisible();
  const count = (n: number) => expect(pad.getByRole('status')).toHaveAttribute('aria-label', `${n} Of 4 Digits Entered`);

  await page.keyboard.press('Enter');
  await expect(pad, 'a stray Enter does not close the pad').toBeVisible();
  await type(page, 'STAFF-990001-12', 15);
  await count(0);
  await type(page, '0123456789', 15);
  await count(0);
  await page.waitForTimeout(400);

  await pad.getByRole('button', { name: '9', exact: true }).click();
  await count(1);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await count(1);
  await page.keyboard.press('Backspace');
  await count(0);

  await page.waitForTimeout(400);
  await type(page, '1234', 90);
  await count(4);
  expect(pins).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(pad).toHaveCount(0);
  expect(pins).toEqual(['1234']);
});

test('the time clock punches once for a fast PIN, and never for a scan', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  await fakeRoom(context, baseURL);
  const pins = await pinsSentTo(context, /\/time-clock$/, { action: 'clock_in', staff_name: 'Pin Owner' });
  await open(page, '/commander/time-clock');
  await detectorReady(page);
  await expect(page.getByRole('heading', { name: 'Enter Your 4-Digit Staff PIN' })).toBeVisible();
  // The scan's first four digits are a whole PIN; they must not punch.
  await type(page, '0123456789', 15);
  await page.waitForTimeout(700);
  expect(pins).toEqual([]);
  await type(page, '4321', 90);
  await expect.poll(() => pins).toEqual(['4321']);
  await page.waitForTimeout(500);
  expect(pins).toHaveLength(1);
});

test('the dealer tablet lock screen takes the keyboard and a fast PIN', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  await fakeRoom(context, baseURL);
  const pins = await pinsSentTo(context, /\/staff\/verify-pin$/, { valid: true, staff });
  await open(page, `/commander/dealer/1?venue=${VENUE_ID}`);
  await page.getByRole('button', { name: 'Lock', exact: true }).first().click();
  const pad = page.getByTestId('dealer-pin-modal');
  await expect(pad).toBeVisible();
  await expect.poll(() => pad.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  await type(page, '2468', 90);
  expect(await page.evaluate(() => (window as unknown as { __commanderWedgeBurstUntil?: number }).__commanderWedgeBurstUntil || 0), 'the tablet took it for a scan burst').toBeGreaterThan(0);
  await page.keyboard.press('Enter');
  await expect.poll(() => pins).toEqual(['2468']);
  await expect(pad).toHaveCount(0);
});
