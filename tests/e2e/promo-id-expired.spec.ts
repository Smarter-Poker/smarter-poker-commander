/**
 * EXPIRED ID ON A PRIZE PAYOUT, IN THE BROWSER (2026-12-23). The high hand
 * payout for a member whose ID has expired is refused by the server (409
 * ID_EXPIRED_UPDATE_REQUIRED). The ID Expired dialog takes a reason and a
 * manager PIN, and the SAME payout (same Idempotency-Key) is sent once more
 * with both. One payout, then success. SHOTS_DIR keeps screenshots for review.
 */
import { test, expect } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated } from './staffDeviceFixtures';

test.use({ video: 'off', serviceWorkers: 'block', deviceScaleFactor: 1 });
const SHOTS = process.env.SHOTS_DIR || '';

test('an expired ID stops a high hand payout; a manager override pays it once', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const now = new Date().toISOString();
  const hand = { id: 'hh-2', player_name: 'Ava Stone', hand_rank: '7', hand_description: 'Aces Full Of Kings', table_number: 2, prize_amount: 300, verified_at: now, verified: true, is_paid: false, status: 'verified', created_at: now, notes: '' };
  const pays: Array<{ key: string; body: Record<string, unknown> }> = [];
  await fakeRoom(context, baseURL, (path) => {
    if (path === '/high-hands') return { high_hands: [hand], current_high: hand, interval_start: now, period_awarded: false, total: 1 };
    return undefined;
  });
  await context.route((url) => /\/api\/(commander\/)?high-hands\/hh-2$/.test(url.pathname), async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const body = route.request().postDataJSON() || {};
    if (body.action !== 'pay') return route.fulfill({ json: { success: true, data: { high_hand: hand } } });
    pays.push({ key: route.request().headers()['idempotency-key'], body });
    if (!body.id_expired_override_reason) {
      return route.fulfill({ status: 409, json: { success: false, code: 'ID_EXPIRED_UPDATE_REQUIRED', error: 'ID Expired. Capture An Updated ID Or Get A Manager Override', member_id: 'm-1' } });
    }
    Object.assign(hand, { is_paid: true, status: 'paid' });
    return route.fulfill({ json: { success: true, data: { high_hand: hand } } });
  });

  await page.goto('/commander/high-hands');
  await settle(page);
  await unlockIfGated(page);
  await expect(page.getByText('Ava Stone').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Mark Paid' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark Paid' }).click();

  const stop = page.getByRole('dialog', { name: 'ID Expired' });
  await expect(stop).toBeVisible();
  expect(pays).toHaveLength(1);
  expect(hand.is_paid).toBe(false);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/promo-id-expired.png` });

  const submit = page.getByTestId('promo-id-expired-submit');
  await expect(submit).toBeDisabled();
  await page.getByTestId('promo-id-expired-reason').fill('Passport shown, renewal on file');
  await page.getByTestId('promo-id-expired-pin').fill('2468');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/promo-id-expired-filled.png` });
  await submit.click();

  await expect(page.getByText('Payout Logged Successfully!')).toBeVisible({ timeout: 15_000 });
  await expect(stop).toHaveCount(0);
  expect(pays).toHaveLength(2);
  expect(pays[1].key, 'the override resends the same payout').toBe(pays[0].key);
  expect(pays[0].body.id_expired_override_reason).toBeUndefined();
  expect(pays[1].body).toMatchObject({ action: 'pay', id_expired_override_reason: 'Passport shown, renewal on file', id_override_pin: '2468' });
});
