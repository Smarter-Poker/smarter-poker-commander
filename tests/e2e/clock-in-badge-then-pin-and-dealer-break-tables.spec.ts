/**
 * Owner rules 2026-12-22, on the real screens against a synthetic room:
 *  1. Clock-in is the badge and then the PIN. A PIN alone is sent back to the
 *     badge step; a scanned badge is held and its PIN is sent with it.
 *  2. A table on the dealer string can be marked a dealer break table, and a
 *     dealer on a break-table break shows when they are due back.
 */
import { test, expect, type Page } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, VENUE_ID } from './staffDeviceFixtures';

test.use({ video: 'off', serviceWorkers: 'block' });

const SHOTS = process.env.OWNER_RULE_SHOTS || '';
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
async function type(page: Page, keys: string, gap: number) {
  for (const key of keys) { await page.keyboard.press(key); await page.waitForTimeout(gap); }
}
async function open(page: Page, route: string) {
  await page.goto(route, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
}
const detectorReady = (page: Page) => page.waitForFunction(() => (window as unknown as { __commanderPowerHostActive?: boolean }).__commanderPowerHostActive, undefined, { timeout: 30_000 });
const scanBadge = (page: Page, code: string) => page.evaluate((badge) => {
  window.dispatchEvent(new CustomEvent('commander-hardware-scan', { cancelable: true, detail: { kind: 'staff_badge', code: badge, raw: badge } }));
}, code);

test('clock-in takes the badge and then the PIN; a PIN alone is sent to the badge step', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  await fakeRoom(context, baseURL);
  const sent: Array<{ qr_code?: string; pin_code?: string }> = [];
  await context.route((url) => /\/time-clock$/.test(url.pathname), async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    sent.push(body);
    if (body.qr_code && body.pin_code) {
      return route.fulfill({ status: 201, json: { success: true, data: { action: 'clock_in', staff_name: 'Sam Dealer', staff_role: 'dealer', clock_in: new Date().toISOString() } } });
    }
    if (body.qr_code) {
      return route.fulfill({ status: 409, json: { success: false, code: 'PIN_REQUIRED', error: 'Enter Your 4-Digit PIN To Clock In', data: { staff_name: 'Sam Dealer', staff_role: 'dealer' } } });
    }
    return route.fulfill({ status: 409, json: { success: false, code: 'BADGE_REQUIRED', error: 'Scan Your Badge First, Then Enter Your PIN To Clock In' } });
  });

  await open(page, '/commander/time-clock');
  await detectorReady(page);
  const terminal = page.locator('[data-cobalt-punch-terminal]');
  await expect(terminal.getByTestId('time-clock-scan-first')).toBeVisible();
  await shot(page, '1-time-clock-pin-step');

  // A PIN alone: refused, and the clock moves to the badge step.
  await type(page, '4321', 90);
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].qr_code).toBeUndefined();
  await expect(page.getByText('Scan Your Badge First, Then Enter Your PIN To Clock In').first()).toBeVisible();
  await expect(terminal.getByRole('tab', { name: 'QR Badge', exact: true })).toHaveAttribute('aria-selected', 'true');
  await shot(page, '2-time-clock-pin-alone-refused');

  // The badge: held, named, and the PIN pad comes up for it.
  await scanBadge(page, 'STAFF-990001-SAM');
  const held = terminal.getByTestId('time-clock-badge-held');
  await expect(held).toContainText('Sam Dealer');
  await expect(held).toContainText('Enter Your 4-Digit PIN To Clock In');
  expect(sent[1]).toMatchObject({ qr_code: 'STAFF-990001-SAM' });
  expect(sent[1].pin_code).toBeUndefined();
  await shot(page, '3-time-clock-badge-scanned');

  // The PIN goes with the badge it follows, once.
  await type(page, '4321', 90);
  await expect.poll(() => sent.length).toBe(3);
  expect(sent[2]).toMatchObject({ qr_code: 'STAFF-990001-SAM', pin_code: '4321' });
  await expect(held).toHaveCount(0);
  await expect(page.getByText('Sam Dealer').first()).toBeVisible();
  await shot(page, '4-time-clock-clocked-in');

  // The next PIN typed is its own punch: the badge was not kept.
  await type(page, '8642', 90);
  await expect.poll(() => sent.length).toBe(4);
  expect(sent[3].qr_code).toBeUndefined();
});

test('a table on the dealer string can be marked a dealer break table, and a timed break says when it ends', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const table = (n: number) => `a0000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
  const dealer = (n: number) => `a0000000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`;
  const marked = new Set<number>([2]);
  const started = new Date(Date.now() - 12 * 60000).toISOString();
  const slots = () => [1, 2, 3].map((n) => ({
    table_id: table(n), table_number: n, game_label: '1/3 NLH', is_break_table: marked.has(n),
    dealer_id: dealer(n), dealer_name: ['Avery Stone', 'Blake Hart', 'Casey Lane'][n - 1], started_at: started, rotation_id: `a0000000-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`,
  }));
  const resting = {
    id: dealer(9), venue_id: VENUE_ID, name: 'Devon Reed', current_status: 'on_break', is_active: true, in_rotation_pool: true,
    break_started_at: started, break_ends_at: new Date(Date.now() + 18 * 60000).toISOString(), certified_games: [],
  };
  await fakeRoom(context, baseURL, (path) => {
    if (path === '/dealers/push-string') {
      return { string_slots: slots(), on_deck: [{ id: dealer(8), name: 'Emery Cole', current_status: 'available', certified_games: [] }], on_break: [resting], push_interval_minutes: 30, break_table_minutes: 30, last_push_at: started };
    }
    if (path === '/dealers') {
      return { dealers: [resting, ...slots().map((s) => ({ id: s.dealer_id, venue_id: VENUE_ID, name: s.dealer_name, current_status: 'dealing', is_active: true, in_rotation_pool: true, certified_games: [] }))] };
    }
    if (path === '/dealers/rotations') {
      return { rotations: slots().map((s) => ({ id: s.rotation_id, dealer_id: s.dealer_id, dealer_name: s.dealer_name, table_id: s.table_id, table_number: s.table_number, started_at: started, ended_at: null })) };
    }
    if (path === '/tables') {
      return { tables: slots().map((s) => ({ id: s.table_id, venue_id: VENUE_ID, table_number: s.table_number, status: 'in_use', game_type: 'NLH', stakes: '1/3', max_seats: 9 })) };
    }
    return undefined;
  });
  const marks: Array<{ table_id: string; break_table: boolean }> = [];
  await context.route((url) => /\/tables\/dealer-break-table$/.test(url.pathname), async (route) => {
    const body = route.request().postDataJSON();
    marks.push(body);
    const n = Number(String(body.table_id).slice(-2));
    if (body.break_table) marked.add(n); else marked.delete(n);
    return route.fulfill({ json: { success: true, data: { table_id: body.table_id, table_number: n, break_table: body.break_table, break_minutes: 30, message: `Table ${n} Is A Dealer Break Table. The Dealer Pushed Out Goes On Break For 30 Minutes.` } } });
  });

  await open(page, '/commander/dealer-rotation');
  const two = page.getByTestId('break-table-toggle-2');
  const three = page.getByTestId('break-table-toggle-3');
  await expect(two).toBeVisible({ timeout: 30_000 });
  await expect(two).toHaveAttribute('aria-pressed', 'true');
  await expect(two).toContainText('T2');
  await expect(page.locator('.dr-row').filter({ hasText: 'Blake Hart' })).toContainText('Dealer Break · 30m');
  await expect(page.locator('.dr-row').filter({ hasText: 'Avery Stone' })).not.toContainText('Dealer Break');
  await expect(three).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('break-table-back-in').first()).toContainText(/Back In 1[78]m/);
  // The push sends the break table's dealer and the end of the string to break.
  await expect(page.getByTestId('push-string-to-break')).toContainText('Blake Hart');
  await expect(page.getByTestId('push-string-to-break')).toContainText('Casey Lane');
  await two.scrollIntoViewIfNeeded();
  await shot(page, '5-dealer-rotation-break-table');

  await three.click();
  await expect.poll(() => marks.length).toBe(1);
  expect(marks[0]).toMatchObject({ table_id: table(3), break_table: true });
  await expect(three).toHaveAttribute('aria-pressed', 'true');
  await shot(page, '6-dealer-rotation-second-break-table');
});
