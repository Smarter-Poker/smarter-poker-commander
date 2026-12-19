/** Station Check in a real browser: a cashier walks it with a keyboard-wedge scanner and no printer. */
import { test, expect } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, VENUE_ID } from './staffDeviceFixtures';

test.use({ video: 'off', serviceWorkers: 'block', deviceScaleFactor: 1 });

for (const width of [390, 1280]) {
  test(`a station is checked from start to saved at ${width}px`, async ({ page, context, baseURL }) => {
    test.setTimeout(180_000);
    const saved: any[] = [];
    const looked: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width, height: 844 });
    await context.addInitScript(() => { window.print = () => {}; });
    await fakeRoom(context, baseURL, (path) => {
      if (path === '/settings') return { venue_id: VENUE_ID, venue_type: 'texas', room_open: true, time_billing_rate: 12, venue_profile: { id: VENUE_ID, name: 'Station Room', venue_type: 'club', timezone: 'America/Chicago' } };
      if (path === '/cashier') return [];
      if (path === '/members/scan') { looked.push(path); return { member: null }; }
      return undefined;
    });
    await context.route('**/api/commander/cashier/station-check*', (route) => {
      if (route.request().method() === 'POST') { saved.push(route.request().postDataJSON()); return route.fulfill({ status: 201, json: { success: true, data: {} } }); }
      return route.fulfill({ json: { success: true, data: { stations: saved.length ? [{ station: 'Front Desk iPad', device: 'iPad, Safari', checked_at: new Date().toISOString(), failed: ['No Receipt Came Out'] }] : [] } } });
    });
    await page.goto('/commander/cashier', { waitUntil: 'domcontentloaded' });
    await settle(page);
    await unlockIfGated(page);
    await page.getByRole('button', { name: 'More Cashier Tools', exact: true }).click();
    await page.getByRole('button', { name: 'Station Check', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Station Check' });
    const step = sheet.getByTestId('station-step');
    await sheet.getByLabel('Station Name').fill('Front Desk iPad');
    await sheet.getByRole('button', { name: 'Start', exact: true }).click();

    await expect(step).toHaveAttribute('data-step', 'pin');
    await page.screenshot({ path: test.info().outputPath('pin.png') });
    await page.keyboard.type('1234'); // no gap at all between the keys
    await expect(step).toHaveAttribute('data-step', 'scan');
    await page.keyboard.type('MBR-1010');
    await page.keyboard.press('Enter');
    await expect(step, 'the scanner is heard').toHaveAttribute('data-step', 'printer');
    expect(looked, 'the cashier behind did not look the player up').toEqual([]);

    await sheet.getByRole('button', { name: 'Print Test Slip', exact: true }).click();
    await sheet.getByRole('button', { name: 'Nothing Came Out', exact: true }).click();
    await page.screenshot({ path: test.info().outputPath('drawer.png') });
    await sheet.getByRole('button', { name: 'We Do Not Use This Here', exact: true }).click();
    await sheet.getByRole('button', { name: 'Show A Number', exact: true }).click();
    await sheet.getByRole('button', { name: 'Yes, Same Number', exact: true }).click();
    await expect(sheet.getByText('Saved. Fix The Marked Steps, Then Check Again.')).toBeVisible();
    expect(saved).toHaveLength(1);
    expect(saved[0].results.map((r: any) => `${r.id}:${r.status}`)).toEqual(['pin:pass', 'scan:pass', 'printer:fail', 'drawer:not_used', 'display:pass', 'network:pass']);
    expect(JSON.stringify(saved[0])).not.toContain('1010');
    await expect(sheet.getByTestId('station-row')).toContainText('No Receipt Came Out');
    await page.screenshot({ path: test.info().outputPath('done.png') });
    const wide = await sheet.evaluate((n) => [...n.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).length);
    expect(wide, 'nothing runs off the screen').toBe(0);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe('/commander/cashier');
    expect(errors).toEqual([]);
  });
}
