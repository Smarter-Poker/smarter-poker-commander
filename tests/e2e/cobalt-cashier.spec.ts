/** Local synthetic room only. All APIs and external traffic are intercepted. */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, MEMBER_ID, TOURNAMENT_ID, VENUE_ID } from './staffDeviceFixtures';
import { expectSettledStaffMenu } from './staffMenuGeometry';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 120_000 });

test('staff menu evidence waits for a visible drawer to finish moving', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent('<div id="drawer" style="position:fixed;left:0;top:0;width:300px;height:800px">Staff Menu</div>');
  const drawer = page.locator('#drawer');
  await drawer.evaluate(element => {
    const animation = element.animate([{ transform: 'translateX(-100%)' }, { transform: 'translateX(0)' }], { duration: 300, fill: 'both' });
    animation.pause();
    animation.currentTime = 100;
  });
  await expect(drawer).toBeVisible();
  expect((await drawer.boundingBox())!.x).toBeLessThan(0);
  const settled = expectSettledStaffMenu(drawer, 'Partially Open Navigation');
  await drawer.evaluate(element => element.getAnimations()[0].play());
  await settled;
  expect((await drawer.boundingBox())!.x).toBe(0);
  expect(await drawer.evaluate(element => element.getAnimations().every(animation => animation.playState === 'finished'))).toBe(true);
});

const member = {
  id: MEMBER_ID, venue_id: VENUE_ID, first_name: 'Alex', last_name: 'Rivera',
  member_number: 'M1010', qr_code: 'MBR-1010', membership_tier: 'gold', membership_status: 'active',
  time_balance_minutes: 120, comp_balance: 45,
};
const tournament = {
  id: TOURNAMENT_ID, venue_id: VENUE_ID, name: 'Monday Open', status: 'completed',
  scheduled_start: '2026-12-14T18:00:00Z', buyin_amount: 80, buyin_fee: 20,
};
const clubLabels = ['Find Player', 'Add Time', 'Tournament Registration', 'Update Membership', 'Cash Game Buy In', 'Cash Out Chips', 'Tournament Cash Out'];
const standardLabels = ['Find Player', 'Tournament Registration', 'Cash Game Buy In', 'Cash Out Chips', 'Tournament Cash Out'];

async function cashierRoom(context: BrowserContext, baseURL: string | undefined, mode: { type: string }) {
  await fakeRoom(context, baseURL, (path) => {
    if (path === '/settings') return {
      venue_id: VENUE_ID, venue_type: 'texas', room_open: true, time_billing_rate: 12,
      venue_profile: { id: VENUE_ID, name: 'Cobalt Cashier Fixture', venue_type: mode.type, timezone: 'America/Chicago' },
    };
    if (path === '/cashier') return [];
    if (path === '/members/search') return [member];
    if (path === '/members/scan' || path === `/members/${MEMBER_ID}`) return { member };
    if (path === '/membership-plans') return { plans: [{ id: 'gold-plan', name: 'Gold', tier: 'gold', price: 25, is_active: true, duration_days: 30 }] };
    if (path === '/cashier/chip-preorder') return { orders: [], summary: { requested_count: 0, racked_count: 0, total_value: 0 } };
    if (path === '/tournaments') return { tournaments: [tournament], next_cursor: null };
    if (path === '/tournaments/live-today') return { tournaments: [] };
    if (path === `/tournaments/${TOURNAMENT_ID}`) return { tournament };
    if (path === `/tournaments/${TOURNAMENT_ID}/entries`) return { entries: [{
      id: 'b0000000-0000-4000-8000-000000000002', member_id: MEMBER_ID, player_name: 'Alex Rivera', status: 'eliminated', payout_amount: 400, finish_position: 1,
    }] };
    return undefined;
  });
  await context.route('**/api/health', (route) => route.fulfill({ json: { ok: true, status: 'ok', version: 'local-cobalt-fixture' } }));
  await context.addInitScript(() => localStorage.setItem('commander_cashier_scan_mode_v1', 'profile_only'));
}

/** Visible satin buttons whose words or icon sit against their own edge (the base reset zeroes the primitive's padding). */
const flushButtons = (page: Page) => page.locator('.cmd-satin-btn:visible').evaluateAll(nodes => nodes
  .filter(node => node.textContent?.trim() && parseFloat(getComputedStyle(node).paddingLeft) < 6)
  .map(node => node.textContent!.trim().slice(0, 40)));

test('cashier station landing matches the approved 522x864 reference layout, decodes all 9 artworks, and closes to staff tools', async ({ page, context, baseURL }, info) => {
  await cashierRoom(context, baseURL, { type: 'club' });
  await page.setViewportSize({ width: 522, height: 864 });
  await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);

  const station = page.locator('[data-cashier-station]');
  await expect(station).toBeVisible();
  await expect(station.getByRole('heading', { level: 1, name: 'Cashier Station', exact: true })).toBeVisible();
  await expect(station.getByText('Room Tools · Cashier', { exact: true })).toBeVisible();
  await expect(station.getByText('Cage Operations, Player Accounts & Transactions', { exact: true })).toBeVisible();
  await expect(station.getByText('Walk-Up Mode')).toBeVisible();
  await expect(station.getByText('Choose A Tool', { exact: true })).toBeVisible();

  // Every Cashier Station WebP illustration (hero + scan + 6 tools + drawer = 9) must decode cleanly.
  const images = station.locator('img');
  await expect(images).toHaveCount(9);
  await expect.poll(() => images.evaluateAll(nodes => nodes.every(node => (node as HTMLImageElement).complete && (node as HTMLImageElement).naturalWidth > 0))).toBe(true);

  const box = async (selector: string) => {
    const value = await station.locator(selector).boundingBox();
    expect(value, `${selector} is rendered`).not.toBeNull();
    return value!;
  };
  const hero = await box('[data-cashier-part="hero"]');
  const scan = await box('[data-cashier-part="scan-card"]');
  const heading = await box('[data-cashier-part="tool-heading"]');
  const drawer = await box('[data-cashier-part="drawer"]');
  const more = await box('[data-cashier-part="more-tools"]');

  const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
  expect(clientWidth).toBeGreaterThanOrEqual(504);
  expect(hero.x).toBeGreaterThanOrEqual(8);
  expect(hero.width).toBeGreaterThanOrEqual(clientWidth - 24);
  expect(hero.width).toBeLessThanOrEqual(clientWidth - 16);
  expect(hero.height).toBeGreaterThanOrEqual(180);
  expect(hero.height).toBeLessThanOrEqual(190);

  expect(scan.y).toBeGreaterThan(hero.y + hero.height);
  expect(scan.height).toBeGreaterThanOrEqual(92);
  expect(scan.height).toBeLessThanOrEqual(106);

  expect(heading.y).toBeGreaterThan(scan.y + scan.height);

  const tiles = station.locator('[data-cashier-action]:not([data-cashier-action="scan"])');
  await expect(tiles).toHaveCount(6);
  const tileBoxes = await Promise.all((await tiles.all()).map(tile => tile.boundingBox()));
  for (const tb of tileBoxes) {
    expect(tb).not.toBeNull();
    expect(tb!.width).toBeGreaterThanOrEqual((hero.width - 52) / 2);
    expect(tb!.width).toBeLessThanOrEqual((hero.width - 36) / 2);
    expect(tb!.height).toBeGreaterThanOrEqual(82);
    expect(tb!.height).toBeLessThanOrEqual(96);
  }
  // Strict 2-column x 3-row alignment
  expect(tileBoxes[0]!.y).toBeCloseTo(tileBoxes[1]!.y, 0);
  expect(tileBoxes[2]!.y).toBeCloseTo(tileBoxes[3]!.y, 0);
  expect(tileBoxes[4]!.y).toBeCloseTo(tileBoxes[5]!.y, 0);

  expect(drawer.y).toBeGreaterThan(tileBoxes[4]!.y + tileBoxes[4]!.height);
  expect(more.y).toBeGreaterThan(drawer.y + drawer.height);
  // Zero viewport clipping at 522x864 reference size and zero horizontal overflow
  expect(more.y + more.height).toBeLessThanOrEqual(864);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  expect(await flushButtons(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('cashier-station-522x864.png') });

  await station.getByRole('button', { name: 'Close Cashier Station', exact: true }).click();
  await expect(page).toHaveURL(/\/commander\/dashboard\?card=staff$/);
});

test('scanner status keeps its own space below cashier controls and still re-arms after focus loss', async ({ page, context, baseURL }, info) => {
  await cashierRoom(context, baseURL, { type: 'club' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
  const status = page.getByTestId('commander-scanner-armed-pill');
  const workspace = page.locator('[data-cashier-mode]').locator('..');
  await expect(page.getByRole('region', { name: 'Daily Cage Drawer Reconciliation' })).toBeVisible();
  await expect(status).toHaveText('S740 Ready');
  expect(await flushButtons(page)).toEqual([]);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const position of ['top', 'bottom']) {
      await page.evaluate(bottom => window.scrollTo(0, bottom ? document.documentElement.scrollHeight : 0), position === 'bottom');
      await page.screenshot({ path: info.outputPath(`cashier-scanner-${width}-${position}.png`), fullPage: true });
      const [statusBox, workspaceBox] = await Promise.all([status.boundingBox(), workspace.boundingBox()]);
      expect(statusBox, 'scanner status is rendered').not.toBeNull();
      expect(workspaceBox, 'cashier content is rendered').not.toBeNull();
      expect(statusBox!.y, 'scanner status never covers cashier content').toBeGreaterThanOrEqual(workspaceBox!.y + workspaceBox!.height);
    }
  }
  await expect(status).toHaveCSS('pointer-events', 'none');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(status).toHaveText('Scanner Paused · Click To Arm');
  await expect(status).toHaveCSS('pointer-events', 'auto');
  await status.click();
  await expect(status).toHaveText('S740 Ready');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(status).toBeHidden();
});

for (const width of [1440, 390]) {
  test(`club cashier keeps exact action order, real scan and retained queue draft at ${width}px`, async ({ page, context, baseURL }, info) => {
    await cashierRoom(context, baseURL, { type: 'club' });
    await page.setViewportSize({ width, height: 1000 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    const actions = page.locator('[data-cashier-action]');
    await expect(actions).toHaveCount(7, { timeout: 30_000 });
    expect(await actions.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(clubLabels);
    expect(await actions.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-priority')))).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    await expect(page.locator('[data-cashier-part="hero"]')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath(`cashier-club-${width}.png`), fullPage: true });

    await page.getByRole('button', { name: 'More Cashier Tools', exact: true }).click();
    await page.getByRole('button', { name: 'New Chip Pre-Order', exact: true }).click();
    await page.getByPlaceholder('Player Full Name').fill('Preserved Queue Draft');
    await page.getByLabel('Station QR Scan Default').selectOption('profile_only');
    await page.getByRole('button', { name: 'More Cashier Tools', exact: true }).click();
    await expect(page.getByPlaceholder('Player Full Name')).toBeHidden();
    await page.getByRole('button', { name: 'More Cashier Tools', exact: true }).click();
    await expect(page.getByPlaceholder('Player Full Name')).toHaveValue('Preserved Queue Draft');
    await expect(page.getByLabel('Station QR Scan Default')).toHaveValue('profile_only');
    await page.getByRole('button', { name: 'More Cashier Tools', exact: true }).click();

    await page.getByRole('button', { name: 'Find Player', exact: true }).click();
    const search = page.getByRole('textbox', { name: 'Search By Name Or Phone' });
    await search.fill('MBR-1010');
    await search.press('Enter');
    const selected = page.getByRole('region', { name: 'Selected Player Status' });
    await expect(selected).toContainText('Alex Rivera');
    await expect(selected).toContainText('Time:');
    expect(await flushButtons(page)).toEqual([]);
    await selected.screenshot({ path: info.outputPath(`cashier-selected-player-${width}.png`) });
    await page.getByRole('button', { name: 'Add Time', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Add Time', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close Add Time Modal' }).click();
    await page.getByRole('button', { name: 'Update Membership', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Update Membership', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close Membership Modal' }).click();
    await page.getByRole('button', { name: 'Cash Out Chips', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Cash-Out Chips', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close Modal', exact: true }).click();

    await page.getByRole('button', { name: 'Tournament Cash Out', exact: true }).click();
    const cashout = page.locator('[data-satin-dialog="cashier-tournament-cash-out"]');
    await expect(cashout).toBeVisible();
    await cashout.getByRole('combobox', { name: 'Tournament', exact: true }).selectOption(TOURNAMENT_ID);
    await cashout.getByRole('button', { name: 'Pay', exact: true }).click();
    const payment = page.getByRole('dialog', { name: 'Alex Rivera', exact: true });
    const confirmPayment = payment.getByRole('button', { name: /Confirm Pay/ });
    await expect(confirmPayment).toBeVisible();
    await confirmPayment.focus();
    await page.keyboard.press('Tab');
    await expect(payment.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(confirmPayment).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(payment).toHaveCount(0);
    await expect(cashout).toBeVisible();
    await expect(cashout.getByRole('combobox', { name: 'Tournament', exact: true })).toHaveValue(TOURNAMENT_ID);
    await expect(cashout.getByRole('button', { name: 'Pay', exact: true })).toBeFocused();
    await cashout.getByRole('button', { name: 'Pay', exact: true }).click();
    await expect(payment).toBeVisible();
    await page.screenshot({ path: info.outputPath(`cashier-payout-${width}.png`), fullPage: false });
    expect(errors).toEqual([]);
  });
}

for (const type of ['charity', 'casino', 'home_game']) {
  test(`${type} cashier omits every paid club control and player hint`, async ({ page, context, baseURL }, info) => {
    await cashierRoom(context, baseURL, { type });
    await page.setViewportSize({ width: 390, height: 1000 });
    await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    const actions = page.locator('[data-cashier-action]');
    await expect(page.locator('[data-cashier-mode="standard"]')).toBeVisible();
    expect(await actions.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(standardLabels);
    await page.getByRole('button', { name: 'Find Player', exact: true }).click();
    await expect(page.getByRole('button', { name: /Alex Rivera/ })).not.toContainText('Gold Member');
    await page.getByRole('button', { name: /Alex Rivera/ }).click();
    const selected = page.getByRole('region', { name: 'Selected Player Status' });
    await expect(selected).toContainText('Alex Rivera');
    await expect(selected).not.toContainText('Time:');
    await expect(selected).not.toContainText('Gold');
    await expect(page.getByRole('button', { name: 'Add Time', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Update Membership', exact: true })).toHaveCount(0);
    await expect(page.getByText('Memberships', { exact: true })).toHaveCount(0);
    await page.locator('body').click({ position: { x: 5, y: 500 } });
    await page.keyboard.press('t');
    await expect(page.getByRole('heading', { name: 'Add Time', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath(`cashier-${type}-390.png`), fullPage: true });
  });
}

test('a canonical venue type change closes a club-only dialog and removes stale club actions', async ({ page, context, baseURL }) => {
  const mode = { type: 'club' };
  await cashierRoom(context, baseURL, mode);
  await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
  await page.getByRole('button', { name: 'Add Time', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Add Time', exact: true })).toBeVisible();
  mode.type = 'casino';
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('[data-cashier-mode="standard"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Add Time', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-cashier-action]')).toHaveCount(5);
});

for (const width of [1440, 390]) {
  test(`tournament registration is tournament only and a card read stays inside it at ${width}px`, async ({ page, context, baseURL }, info) => {
    await cashierRoom(context, baseURL, { type: 'club' });
    await page.setViewportSize({ width, height: 1000 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    await expect(page.locator('[data-cashier-action]')).toHaveCount(7, { timeout: 30_000 });

    // A lookup abandoned inside Add Time must not claim a later card read.
    await page.getByRole('button', { name: 'Add Time', exact: true }).click();
    await page.getByRole('button', { name: 'Scan Or Search For Player', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Find Player', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close Find Player' }).click();
    await expect(page.getByRole('heading', { name: 'Add Time', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close Add Time Modal' }).click();

    await page.getByRole('button', { name: 'Tournament Registration', exact: true }).click();
    const dialog = page.locator('[data-satin-dialog="cashier-seat-and-tournament"]');
    await expect(dialog).toBeVisible();
    // The fixture has no open tournament: the dialog stays what the tile said it was.
    await expect(dialog.getByRole('heading', { name: 'Tournament Registration' })).toBeVisible();
    await expect(dialog.getByText('No Open Tournaments Available For Registration.')).toBeVisible();
    await expect(dialog.getByText('Seat In Cash Game')).toHaveCount(0);
    await expect(dialog.getByText('Select Cash Table')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`cashier-tournament-registration-${width}.png`) });

    const card = dialog.getByPlaceholder('Scan QR Code Or Card Number...');
    await card.fill('M1010');
    await card.press('Enter');
    await expect(dialog.getByText('Alex Rivera')).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Tournament Registration' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Add Time', exact: true })).toHaveCount(0);
    await dialog.getByTestId('cashier-seat-tourn-change-player').click();
    await expect(dialog.getByPlaceholder('Scan QR Code Or Card Number...')).toBeVisible();
    await expect(dialog.getByText('Alex Rivera')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`cashier-tournament-registration-player-${width}.png`) });

    // Finding a player by name happens inside the dialog; it never leaves for the page search.
    await dialog.getByTestId('cashier-seat-tourn-name-search').fill('Alex');
    const result = dialog.getByTestId('cashier-seat-tourn-name-result').first();
    await expect(result).toContainText('Alex Rivera');
    await expect(result).toContainText('Card #M1010');
    await expect(page.getByRole('heading', { name: 'Find Player', exact: true })).toHaveCount(0);
    await result.click();
    await expect(dialog.getByRole('heading', { name: 'Tournament Registration' })).toBeVisible();
    await expect(dialog.getByText('Alex Rivera')).toBeVisible();
    await expect(dialog.getByTestId('cashier-seat-tourn-name-search')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('no cashier window offers a camera, and none is ever asked for', async ({ page, context, baseURL }) => {
  await cashierRoom(context, baseURL, { type: 'club' });
  await context.addInitScript(() => {
    const seen = window as unknown as { __cameraAsked: number };
    seen.__cameraAsked = 0;
    const getUserMedia = async () => { seen.__cameraAsked += 1; throw new DOMException('No Camera', 'NotFoundError'); };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, get: () => ({ getUserMedia, enumerateDevices: async () => [] }) });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
  const camera = page.getByRole('button', { name: /camera|open scanner|QR code\)/i });
  await expect(page.locator('[data-cashier-action]')).toHaveCount(7, { timeout: 30_000 });
  await expect(camera).toHaveCount(0);
  await page.getByRole('button', { name: 'Find Player', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Search By Name Or Phone' })).toBeFocused();
  await expect(camera).toHaveCount(0);
  await page.getByRole('button', { name: 'Close Find Player' }).click();
  await page.getByRole('button', { name: 'Tournament Registration', exact: true }).click();
  const dialog = page.locator('[data-satin-dialog="cashier-seat-and-tournament"]');
  await expect(dialog.getByPlaceholder('Scan QR Code Or Card Number...')).toBeVisible();
  await expect(camera).toHaveCount(0);
  await expect(page.locator('video')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __cameraAsked: number }).__cameraAsked)).toBe(0);
});

for (const width of [1440, 390]) {
  test(`Cancel A Registration undoes one entry and reports the money at ${width}px`, async ({ page, context, baseURL }, info) => {
    await cashierRoom(context, baseURL, { type: 'club' });
    const open = { ...tournament, status: 'registration' };
    const entries = [
      { id: 'cancel-fixture-one', player_name: 'Alex Rivera', status: 'registered', registered_at: '2026-12-14T17:00:00Z', metadata: { member_id: MEMBER_ID } },
      { id: 'cancel-fixture-two', player_name: 'Alex Rivera', status: 'seated', table_number: 2, seat_number: 4, registered_at: '2026-12-14T17:30:00Z', metadata: {} },
    ];
    const cancelled: unknown[] = [];
    await context.route((url) => url.pathname.endsWith('/commander/tournaments'), (route) => route.fulfill({ json: { success: true, data: { tournaments: [open], next_cursor: null } } }));
    await context.route((url) => url.pathname.endsWith(`/tournaments/${TOURNAMENT_ID}/entries`), (route) => {
      if (route.request().method() !== 'DELETE') return route.fulfill({ json: { success: true, data: { entries } } });
      const body = route.request().postDataJSON();
      cancelled.push(body);
      entries.splice(entries.findIndex((entry) => entry.id === body.entry_id), 1);
      return route.fulfill({ json: { success: true, data: { refund: { voided_count: 1, refunded_amount: 100 } } } });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    await page.getByRole('button', { name: 'More Cashier Tools', exact: true }).click();
    await page.getByRole('button', { name: 'Cancel A Registration', exact: true }).click();
    const dialog = page.locator('[data-satin-dialog="cashier-cancel-registration"]');
    await expect(dialog.getByRole('button', { name: /^Cancel Alex Rivera/ })).toHaveCount(2);
    await page.screenshot({ path: info.outputPath(`cancel-registration-list-${width}.png`) });
    await dialog.getByRole('button', { name: /^Cancel Alex Rivera, Registered/ }).click();
    const confirm = dialog.getByRole('button', { name: 'Cancel Registration', exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('button', { name: 'Wrong Player', exact: true }).click();
    const box = (await confirm.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: info.outputPath(`cancel-registration-confirm-${width}.png`) });
    await confirm.click();
    await expect(page.getByText('Alex Rivera Cancelled. Return $100 To The Player')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`cancel-registration-done-${width}.png`) });
    expect(cancelled).toEqual([{ entry_id: 'cancel-fixture-one', reason: 'Wrong Player' }]);
    await expect(dialog.getByRole('button', { name: /^Cancel Alex Rivera/ })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });
}

test('station hero wires live station/shift/drawer badges, embedded PageHelp, operational alert pills, manager Save Opening Bank, and 1-tap Lock PIN', async ({ page, context, baseURL }) => {
  let savedBank = 500;
  const patches: Array<Record<string, unknown>> = [];
  await cashierRoom(context, baseURL, { type: 'club' });
  await context.addInitScript(() => {
    localStorage.setItem('commander_station_name', 'Cage Window 2');
  });
  await context.route((url) => /\/api\/(commander\/)?cashier$/.test(url.pathname), async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      patches.push(body);
      savedBank = Number(body.opening_bank) || 0;
      return route.fulfill({ json: { success: true, data: { business_date: '2026-12-18', opening_bank: savedBank } } });
    }
    return route.fulfill({
      json: {
        success: true,
        business_date: '2026-12-18',
        day_closed: false,
        room_open: true,
        total_count: 0,
        data: [],
        summary: { opening_bank: savedBank, net_cash_flow: 0, expected_cash_drawer: savedBank },
      },
    });
  });
  await context.route((url) => url.pathname.endsWith('/cashier/drawers'), (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          business_date: '2026-12-18',
          can_manage: true,
          drawers: [{ id: 'd-maya', staff_id: 'staff-1', staff_name: 'Maya', status: 'open', mine: true, opening_cash: 300, expected_cash: 450 }],
          room: { opening_bank: savedBank, expected_cash: savedBank, main_bank: 50 },
        },
      },
    })
  );
  await context.route((url) => url.pathname.endsWith('/cashier/chip-preorder'), (route) =>
    route.fulfill({ json: { success: true, data: { orders: [], summary: { requested_count: 1, racked_count: 1, total_value: 400 } } } })
  );
  await context.route((url) => url.pathname.endsWith('/cashier/fills'), (route) =>
    route.fulfill({ json: { success: true, data: { tickets: [{ id: 'f1', status: 'requested', amount: 500 }], all_count: 1 } } })
  );
  await context.route((url) => url.pathname.endsWith('/cashier/title31'), (route) =>
    route.fulfill({ json: { success: true, data: { ctr_count: 1, mtl_count: 0 } } })
  );
  await context.route((url) => url.pathname.endsWith('/staff/verify-pin'), (route) =>
    route.fulfill({
      json: {
        success: true,
        data: { valid: true, staff: { id: 'mgr-1', display_name: 'Jordan', role: 'manager', venue_id: VENUE_ID, sig: 'signed-mgr' } },
      },
    })
  );

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);

  await expect(page.getByTestId('cashier-station-shift')).toHaveText('Cage Window 2 · Shift Active · My Drawer');
  await expect(page.getByTestId('cashier-drawer-custody-btn')).toContainText('My Drawer · $450');

  // Embedded PageHelp "?" opens tutorial and closes on Escape
  await page.getByRole('button', { name: 'Help For Cashier Station', exact: true }).click();
  await expect(page.locator('.cmd-tutorial-panel[role="dialog"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cmd-tutorial-panel[role="dialog"]')).toBeHidden();

  // Above-the-fold operational alert pills appear while More Cashier Tools is collapsed
  const alertBar = page.getByTestId('cashier-operational-alerts');
  await expect(alertBar).toBeVisible();
  await expect(alertBar.getByRole('button', { name: '2 Chip Pre-Orders Waiting' })).toBeVisible();
  await expect(alertBar.getByRole('button', { name: '1 Active Chip Fill' })).toBeVisible();
  await expect(alertBar.getByRole('button', { name: '1 Title 31 Alert' })).toBeVisible();

  // Manager Save Opening Bank + walk-away cached PIN lock on landing hero
  await page.getByRole('button', { name: 'Daily Cage Drawer' }).click();
  await page.getByLabel('Opening Bank').fill('1500');
  await expect(page.getByText('Draft On This Device Only, Not Saved')).toBeVisible();
  await page.getByRole('button', { name: 'Save Opening Bank', exact: true }).click();
  const pinDialog = page.getByRole('dialog', { name: 'Enter Employee PIN' });
  await expect(pinDialog).toBeVisible();
  for (const digit of ['1', '2', '3', '4']) {
    await pinDialog.getByRole('button', { name: digit, exact: true }).click();
  }
  await pinDialog.getByRole('button', { name: 'Confirm PIN', exact: true }).click();

  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ action: 'set_opening_bank', opening_bank: 1500 });
  await expect(page.getByText('Recorded At Open Day')).toBeVisible();

  // Terminal fixture staff is manager/owner, so manager PIN is cached and surfaces walk-away Lock PIN on hero
  const pinBanner = page.getByTestId('cashier-pin-cached-banner');
  await expect(pinBanner).toContainText('PIN Active: Jordan');
  await pinBanner.getByRole('button', { name: 'Lock Cached Staff PIN' }).click();
  await expect(pinBanner).toHaveCount(0);
});

for (const width of [1280, 390]) {
  test(`a buy-in and a rebuy are paid in cash or chips, never a card, at ${width}px`, async ({ page, context, baseURL }, info) => {
    await cashierRoom(context, baseURL, { type: 'club' });
    const live = { id: TOURNAMENT_ID, name: 'Turbo', status: 'running', buyin_amount: 100, buyin_fee: 20, rebuy_amount: 40, addon_amount: 0,
      scheduled_start: new Date().toISOString(), play_level: 3, registration_open: false, registration_message: 'Late Registration Is Closed',
      rebuy_open: true, reentry_open: false, current_entries: 1, unpaid_prizes: 0 };
    let rebuys = 0;
    const sent: Array<Record<string, unknown>> = [];
    await page.route(/\/tournaments\/live-today/, route => route.fulfill({ json: { success: true, data: { tournaments: [live] } } }));
    await page.route(new RegExp(`/tournaments/${TOURNAMENT_ID}/entries\\?`), route => route.fulfill({ json: { success: true, data: { entries: [
      { id: 'entry-1', tournament_id: TOURNAMENT_ID, player_name: 'Walk Up Wally', status: 'active', table_number: 3, seat_number: 5, addon_taken: true, rebuy_count: rebuys, metadata: {} },
    ] } } }));
    await page.route(/\/entries\/entry-1\/rebuy/, async route => {
      sent.push(route.request().postDataJSON());
      rebuys += 1;
      await route.fulfill({ json: { success: true, data: { entry_id: 'entry-1', player_name: 'Walk Up Wally', rebuy_number: rebuys, chips_added: 20000, cost: 60, rebuy_fee: 20, payment_method: 'cash',
        status: 'seated', seat_assignment: { table_number: 6, seat_number: 2 }, is_alternate: false, seat_ticket: 'TICKET', replayed: false } } });
    });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);

    await page.getByRole('button', { name: 'Cash Game Buy In', exact: true }).click();
    const buyIn = page.locator('[data-satin-dialog="cashier-buy-in"]');
    await expect(buyIn.getByRole('button', { name: 'Chips', exact: true })).toBeVisible();
    await expect(buyIn.getByRole('button', { name: /^(Card|Credit|Comp|Transfer|Marker|Other)$/ })).toHaveCount(0);
    await buyIn.getByRole('button', { name: '$100', exact: true }).click();
    await buyIn.getByTestId('cashier-split-tender-toggle').click();
    await buyIn.getByLabel('Chips Amount').fill('35');
    await expect(buyIn.getByTestId('cashier-split-tender-summary')).toContainText('Chips');
    await page.screenshot({ path: info.outputPath(`cash-or-chips-buy-in-${width}.png`) });
    await buyIn.getByRole('button', { name: 'Close Buy-In Modal' }).click();

    await page.getByRole('button', { name: 'Rebuy For Turbo', exact: true }).click();
    const dialog = page.locator('[data-satin-dialog="cashier-seat-and-tournament"]');
    for (const [method, key] of [['Chips', 'rebuy-entry-1-0'], ['Cash', 'rebuy-entry-1-1']]) {
      await dialog.getByRole('button', { name: /Walk Up Wally/ }).click();
      await expect(dialog.getByRole('button', { name: 'Card', exact: true })).toHaveCount(0);
      await dialog.getByRole('button', { name: method, exact: true }).click();
      await page.screenshot({ path: info.outputPath(`cash-or-chips-rebuy-${method}-${width}.png`) });
      await dialog.getByRole('button', { name: 'Rebuy · $60', exact: true }).click();
      await expect(dialog.getByText('Rebuy Recorded For Walk Up Wally. Table 6, Seat 2')).toBeVisible();
      await expect(dialog.getByTestId('cashier-rebuy-print-state')).toHaveText('Receipt Printed');
      await expect(dialog.getByTestId('cashier-print-rebuy-btn')).toBeVisible();
      await page.screenshot({ path: info.outputPath(`rebuy-done-${method}-${width}.png`) });
      expect(sent.at(-1)).toMatchObject({ idempotency_key: key, payment_method: method.toLowerCase() });
      await dialog.getByTestId('cashier-next-player').click();
    }
  });
}

for (const width of [1280, 390]) {
  test(`the cashier chooses two or three receipt copies, never one, at ${width}px`, async ({ page, context, baseURL }, info) => {
    await cashierRoom(context, baseURL, { type: 'club' });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    await page.getByRole('button', { name: 'More Cashier Tools', exact: true }).click();
    const copies = page.getByLabel('Receipt Copies To Print');
    await expect(copies).toHaveValue('2');
    await expect(copies.locator('option')).toHaveText(['2 · Player Copy And Dealer Copy', '3 · Player, Dealer And Cashier / Casino Copy']);
    await copies.selectOption('3');
    await expect(copies).toHaveValue('3');
    // The room's choice, not this computer's: every other desk reads the same one.
    await expect.poll(() => page.evaluate(() => localStorage.getItem('commander_room_receipt_copies'))).toBe('3');
    await copies.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`receipt-copies-${width}.png`) });
  });
}

for (const width of [1280, 390]) {
  test(`the floor on the Cashier: who busted, cash at the tables, the room printer, at ${width}px`, async ({ page, context, baseURL }, info) => {
    await cashierRoom(context, baseURL, { type: 'club' });
    const wally = { id: 'entry-1', tournament_id: TOURNAMENT_ID, player_name: 'Walk Up Wally', player_id: null, player_phone: null, status: 'eliminated', rebuy_count: 0, metadata: { member_id: null } };
    const live = { id: TOURNAMENT_ID, name: 'Turbo', status: 'running', buyin_amount: 100, buyin_fee: 20, rebuy_amount: 40, addon_amount: 25,
      scheduled_start: new Date().toISOString(), play_level: 3, registration_open: false, registration_message: 'Late Registration Is Closed',
      rebuy_open: true, reentry_open: false, current_entries: 9, players_remaining: 8, unpaid_prizes: 0,
      just_busted: [wally], buy_back_closes: { level: 6, closes_at: new Date(Date.now() + 8 * 60000).toISOString() } };
    let cash: Record<string, unknown> | null = { total: 75, ids: ['11111111-1111-4111-8111-111111111111'], tables: [{ table: 2, amount: 25 }, { table: 4, amount: 50 }] };
    const received: unknown[] = [];
    await page.route(/\/tournaments\/live-today/, route => route.fulfill({ json: { success: true, data: { tournaments: [live], table_cash: cash, room_printer: { online: false, waiting: 2 }, receipt_copies: 3 } } }));
    await page.route(/\/cashier\/table-cash/, route => { received.push(route.request().postDataJSON()); cash = { total: 0, ids: [], tables: [] }; return route.fulfill({ json: { success: true, data: { received: 1, total: 75 } } }); });
    await page.route(new RegExp(`/tournaments/${TOURNAMENT_ID}/entries\\?`), route => route.fulfill({ json: { success: true, data: { entries: [wally] } } }));
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);

    await expect(page.getByText('Last Call: Rebuys Close In 8 Min')).toBeVisible();
    await expect(page.getByTestId('cashier-room-printer')).toContainText('Receipts Waiting For The Room Printer: 2');
    await expect(page.getByTestId('cashier-table-cash')).toContainText('Table 2 $25 · Table 4 $50');
    await page.screenshot({ path: info.outputPath(`cashier-floor-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.getByRole('button', { name: 'Received $75' }).click();
    await expect(page.getByTestId('cashier-table-cash')).toHaveCount(0);
    expect(received).toHaveLength(1);

    // One press opens the rebuy on the player who just busted, ready to be paid.
    await page.getByTestId('cashier-just-busted').click();
    const dialog = page.locator('[data-satin-dialog="cashier-seat-and-tournament"]');
    await expect(dialog.getByRole('button', { name: 'Rebuy · $60', exact: true })).toBeVisible();
    await expect(dialog).toContainText('Walk Up Wally');
    await page.screenshot({ path: info.outputPath(`cashier-just-busted-rebuy-${width}.png`) });
    // The room's three copies reached this computer with the board.
    expect(await page.evaluate(() => localStorage.getItem('commander_room_receipt_copies'))).toBe('3');
  });
}

test('a payout receipt scanned at the cage opens one current record without paying', async ({ page, context, baseURL }) => {
  await cashierRoom(context, baseURL, { type: 'club' });
  const writes: string[] = [];
  let spent = false;
  await page.route('**/entries/*/pay', async route => {
    if (route.request().postDataJSON()?.action === 'ticket_status') {
      return route.fulfill({ json: { success: true, data: { spent } } });
    }
    writes.push(route.request().postDataJSON()?.action);
    return route.fulfill({ status: 409, json: { success: false, error: { code: 'ALREADY_PAID' } } });
  });
  await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
  await expect(page.locator('[data-cashier-action]')).toHaveCount(7);
  await page.keyboard.type('CAGE1-A0000000-0000-4000-8000-000000000001-B0000000-0000-4000-8000-000000000002');
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Alex Rivera', exact: true });
  await expect(sheet.getByRole('button', { name: /Confirm Pay/ })).toBeVisible();
  await expect(page.getByText('Scanned Payout', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
  await sheet.getByRole('button', { name: /Confirm Pay/ }).click();
  await expect(sheet.getByRole('alert')).toHaveText('This Ticket Was Already Cashed Out');
  await expect(sheet.getByRole('button', { name: /Pay|Void/ })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  spent = true;
  // A second visit must consult the ledger even after the first sheet is gone.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
  await expect(page.locator('[data-cashier-action]')).toHaveCount(7);
  await page.keyboard.type('CAGE1-A0000000-0000-4000-8000-000000000001-B0000000-0000-4000-8000-000000000002');
  await expect(sheet.getByRole('alert')).toHaveText('This Ticket Was Already Cashed Out');
  await expect(page.getByRole('button', { name: /Confirm Pay|Pay All Remaining|Re-Pay|Void Payment/ })).toHaveCount(0);
  expect(writes).toEqual(['ticket_pay']);
});
