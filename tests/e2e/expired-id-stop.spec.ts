/**
 * EXPIRED ID STOP, IN THE BROWSER (2026-12-22). A cash buy-in for a member
 * whose ID has expired is refused by the server (409 ID_EXPIRED_UPDATE_REQUIRED).
 * The cashier shows the ID Expired window; Manager Override takes a reason and
 * a manager PIN and sends the SAME operation once more with the reason. One
 * ledger row, the override reason on the second send, still on the cashier.
 * SHOTS_DIR, when set, keeps screenshots of the window for review.
 */
import { test, expect } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, MEMBER_ID, VENUE_ID } from './staffDeviceFixtures';

test.use({ video: 'off', serviceWorkers: 'block', deviceScaleFactor: 1 });

const SHOTS = process.env.SHOTS_DIR || '';
const member = {
  id: MEMBER_ID, venue_id: VENUE_ID, first_name: 'Alex', last_name: 'Rivera', member_number: 'M1010', qr_code: 'MBR-1010',
  membership_tier: 'gold', membership_status: 'active', time_balance_minutes: 0, comp_balance: 0,
  id_type: 'drivers_license', id_expiry: '2025-01-31',
};

test('an expired ID stops a cash buy-in; a manager override sends it once more, with its reason', async ({ page, context, baseURL }) => {
  test.setTimeout(180_000);
  await context.addInitScript(() => {
    localStorage.setItem('commander_cashier_scan_mode_v1', 'profile_only');
    window.print = () => {};
  });
  await fakeRoom(context, baseURL, (path) => {
    if (path === '/settings') return { venue_id: VENUE_ID, venue_type: 'texas', room_open: true, time_billing_rate: 12, venue_profile: { id: VENUE_ID, name: 'ID Stop Room', venue_type: 'club', timezone: 'America/Chicago' } };
    if (path === '/cashier') return [];
    if (path === '/members/search') return [member];
    if (path === '/members/scan' || path === `/members/${MEMBER_ID}`) return { member };
    if (path === '/membership-plans') return { plans: [] };
    if (path === '/cashier/chip-preorder') return { orders: [], summary: {} };
    if (path === '/tournaments') return { tournaments: [], next_cursor: null };
    if (path === '/tournaments/live-today') return { tournaments: [] };
    if (path === '/cashier/drawers') return { business_date: '2026-12-22', can_manage: true, drawers: [], room: null };
    return undefined;
  });
  const sent: Array<{ key: string; body: Record<string, unknown> }> = [];
  let rows = 0;
  await context.route((url) => /\/api\/(commander\/)?cashier$/.test(url.pathname), async (route) => {
    if (new URL(route.request().url()).searchParams.get('attempt_key')) return route.fulfill({ json: { success: true, data: { recorded: false } } });
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    sent.push({ key: route.request().headers()['x-idempotency-key'], body });
    if (!body.id_expired_override_reason) {
      return route.fulfill({ status: 409, json: { success: false, code: 'ID_EXPIRED_UPDATE_REQUIRED', error: 'ID Expired. Capture An Updated ID Or Get A Manager Override', member_id: MEMBER_ID, id_expiry: member.id_expiry } });
    }
    rows += 1;
    return route.fulfill({ status: 201, json: { success: true, data: { ...body, id: 'e0000000-0000-4000-8000-000000000001', created_at: new Date().toISOString() } } });
  });

  await page.goto(`/commander/cashier?member_id=${MEMBER_ID}`, { waitUntil: 'domcontentloaded' });
  await settle(page);
  await unlockIfGated(page);
  await expect(page.getByRole('region', { name: 'Selected Player Status' })).toBeVisible({ timeout: 30_000 });

  const dialogs = page.locator('[role="dialog"]:visible');
  const pin = async () => {
    const pad = page.getByRole('dialog', { name: /PIN/ }).last();
    if (!(await pad.waitFor({ timeout: 3_000 }).then(() => true, () => false))) return;
    for (const digit of '1234') { await page.keyboard.press(digit); await page.waitForTimeout(90); }
    await page.keyboard.press('Enter');
    await expect(pad).toHaveCount(0);
  };

  await page.getByRole('button', { name: 'Cash Game Buy In', exact: true }).first().click();
  await dialogs.first().getByLabel('Custom Amount').fill('5000');
  await dialogs.first().getByRole('button', { name: /Print Buy-In Receipt/ }).last().click();
  await pin();

  const stop = page.getByTestId('cashier-id-expired-stop');
  await expect(stop).toBeVisible();
  expect(rows, 'nothing recorded on the refusal').toBe(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/id-expired-stop.png` });
  // Keys in the foot row never touch.
  const gap = await stop.evaluate((root) => {
    const keys = [...root.querySelectorAll('button')].filter((b) => /Capture Updated ID|Manager Override/.test(b.textContent || ''));
    if (keys.length < 2) return null;
    const [a, b] = keys.map((k) => k.getBoundingClientRect());
    return Math.min(Math.abs(b.left - a.right), Math.abs(a.left - b.right));
  });
  expect(gap, 'the two keys touch').toBeGreaterThanOrEqual(8);

  await page.getByTestId('cashier-id-expired-override').click();
  await page.getByTestId('cashier-id-expired-reason').fill('Passport shown, renewal receipt on file');
  const pad = await page.getByTestId('cashier-id-expired-reason').evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(pad, 'the reason text sits on the box edge').toBeGreaterThanOrEqual(8);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/id-expired-override-reason.png` });
  await page.getByTestId('cashier-id-expired-continue-pin').click();
  await pin();

  await expect.poll(() => rows).toBe(1);
  await expect(stop).toHaveCount(0);
  const posts = sent.filter((s) => s.body.type === 'buy_in');
  expect(posts.length, 'refused once, sent once more with the override').toBe(2);
  // The refusal recorded nothing and settled its attempt, so the override is
  // its own operation; a lost override answer is replayed by the server
  // (recordedKey in expiredIdStop.js, pinned in expiredIdStop.test.js).
  expect(posts[1].key, 'the override is a keyed operation').toMatch(/^cashier_/);
  expect(posts[0].body.id_expired_override_reason).toBeUndefined();
  expect(posts[1].body).toMatchObject({ type: 'buy_in', amount: 5000, member_id: MEMBER_ID, id_expired_override_reason: 'Passport shown, renewal receipt on file' });
  expect(new URL(page.url()).pathname).toBe('/commander/cashier');
});
