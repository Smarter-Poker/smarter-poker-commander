/**
 * Phase 10 Interactive Staff Screens & Visibility-Aware Polling E2E Suite (P10-10)
 *
 * Uses the standard synthetic local room fixture (`fakeRoom`, `settle`, `unlockIfGated`)
 * to verify real Chromium rendering and zero uncaught `pageerror` exceptions across:
 *   1. /commander/floor renders cleanly with zero pageerror and pauses polling when hidden.
 *   2. /commander/tables renders cleanly with zero pageerror.
 */
import { test, expect } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated } from './staffDeviceFixtures';

test.use({ serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago' });
test.describe.configure({ timeout: 90_000 });

test('Floor map (/commander/floor) renders cleanly with zero pageerror and pauses polling when hidden', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await fakeRoom(context, baseURL);

  await page.goto('/commander/floor');
  await settle(page);
  await unlockIfGated(page);

  await expect(page.locator('#__next')).toBeVisible();
  await expect(page.locator('h1, h2, header, button').first()).toBeVisible();

  // Simulate background tab (`document.visibilityState === 'hidden'`) and verify
  // no polling requests fire while hidden, then restore `'visible'` cleanly.
  let hiddenApiHits = 0;
  let countingHidden = false;
  page.on('request', (req) => {
    if (countingHidden && req.url().includes('/api/commander/')) {
      hiddenApiHits += 1;
    }
  });

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  countingHidden = true;
  await page.waitForTimeout(1200);
  countingHidden = false;
  expect(hiddenApiHits).toBe(0);

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => false,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await settle(page);

  expect(pageErrors).toEqual([]);
});

test('Tables console (/commander/tables) renders cleanly with zero pageerror', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await fakeRoom(context, baseURL);

  await page.goto('/commander/tables');
  await settle(page);
  await unlockIfGated(page);

  await expect(page.locator('#__next')).toBeVisible();
  await expect(page.locator('h1, h2, header, button').first()).toBeVisible();
  expect(pageErrors).toEqual([]);
});
