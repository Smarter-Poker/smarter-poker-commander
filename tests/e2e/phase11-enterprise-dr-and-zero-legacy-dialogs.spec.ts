/**
 * Phase 11 Enterprise DR & Zero Legacy Dialogs E2E Suite (P11-13)
 *
 * Verifies `/commander/system-info` renders the Download DR Snapshot control
 * and Active Device Inventory summary row cleanly with zero `pageerror` under
 * the synthetic `fakeRoom` fixture.
 */
import { test, expect } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated } from './staffDeviceFixtures';

test.use({ serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago' });
test.describe.configure({ timeout: 90_000 });

test('System Info (/commander/system-info) renders DR Snapshot control and Device Inventory row with zero pageerror', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await fakeRoom(context, baseURL);

  await page.route('**/api/commander/system/device-inventory**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          venue_id: 1,
          devices: [],
          summary: { total: 4, online: 4, low_battery: 0, offline_printers: 0 },
        },
      }),
    })
  );

  await page.goto('/commander/system-info');
  await settle(page);
  await unlockIfGated(page);

  await expect(page.locator('#__next')).toBeVisible();
  await expect(page.getByTestId('download-dr-snapshot-btn')).toBeVisible();
  await expect(page.getByTestId('active-device-inventory-row')).toBeVisible();

  await page.getByTestId('refresh-device-inventory-btn').click();
  await expect(page.getByTestId('active-device-inventory-row')).toContainText('Total: 4');
  await expect(page.getByTestId('active-device-inventory-row')).toContainText('Online: 4');

  expect(pageErrors).toEqual([]);
});
