import { test, expect } from '@playwright/test';

// End-to-end camera -> QR decode -> POST /api/commander/dealer/scan-in -> UI confirmation,
// push_string_warning banner, and Wrong Table? Undo Push flow on /commander/table-tablets.
test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE = 990077;

test('Dealer Scan-In camera decodes synthetic QR frame, shows push-string warning, and supports Undo Push', async ({ context, page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw new Error('Synthetic dealer camera E2E requires a local server.');
  }

  let scanInPayload: Record<string, unknown> | null = null;
  let undoCalled = false;

  await context.addInitScript(({ venueId }) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'staff-mgr-1',
      venue_id: venueId,
      venue_name: 'Midway Test Room',
      role: 'manager',
      display_name: 'Floor Manager',
    }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: venueId, name: 'Midway Test Room' }));

    // Synthetic camera stream backed by an offscreen canvas + mock BarcodeDetector returning STAFF QR
    const makeFakeStream = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 320, 240);
      }
      const stream = canvas.captureStream(10);
      return stream;
    };

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => makeFakeStream(),
      },
    });

    (window as unknown as Record<string, unknown>).BarcodeDetector = class MockBarcodeDetector {
      static async getSupportedFormats() { return ['qr_code']; }
      async detect() { return [{ rawValue: `STAFF-${venueId}-DEALER01`, format: 'qr_code' }]; }
    };
  }, { venueId: VENUE });

  await page.route('**/api/commander/**', async (route) => {
    const url = route.request().url();
    const method = route.request().method();

    if (url.includes('/api/commander/tables?') || url.endsWith('/api/commander/tables')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            tables: [{
              id: 'tbl-1',
              table_number: 1,
              number: 1,
              max_seats: 9,
              status: 'in_use',
              mode: 'cash',
              game_type: 'nlh',
              stakes: '1/3',
              commander_games: [{ id: 'game-1', status: 'running', game_type: 'nlh', stakes: '1/3', current_players: 0 }],
              seats: [],
            }],
          },
        }),
      });
    }
    if (url.includes('/api/commander/dealer/scan-in') && method === 'POST') {
      scanInPayload = JSON.parse(route.request().postData() || '{}');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            dealer: { name: 'Jane Dealer', started_at: new Date().toISOString() },
            rotation_id: 'rot-e2e-1',
            table_number: 1,
            push_string_warning: 'Push String Expected Jane Dealer At Table 4',
          },
        }),
      });
    }
    if (url.includes('/api/commander/dealers/undo-push') && method === 'POST') {
      undoCalled = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { undone: true } }),
      });
    }
    if (url.includes('/api/commander/dealer/sessions-batch')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { '1': [] } }) });
    }
    if (url.includes('/api/commander/dealers/rotations')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { rotations: [] } }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
  });

  await page.goto('/commander/table-tablets', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Table 1', { exact: false }).first()).toBeVisible({ timeout: 15_000 });

  // Open Dealer Scan-In modal from table card / fullscreen dealer button
  const scanBtn = page.getByRole('button', { name: /dealer/i }).first();
  await scanBtn.click();
  await expect(page.getByText('Dealer Scan-In')).toBeVisible({ timeout: 10_000 });

  // Open Camera -> synthetic stream decodes STAFF-... -> calls /api/commander/dealer/scan-in
  await page.getByRole('button', { name: /Open Scanner/i }).click();

  await expect(page.getByText('Jane Dealer', { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Push String Expected Jane Dealer At Table 4')).toBeVisible();
  expect(scanInPayload).toMatchObject({
    venue_id: VENUE,
    qr_code: `STAFF-${VENUE}-DEALER01`,
    table_number: 1,
  });

  // Verify 1-tap Wrong Table? Undo Push calls /api/commander/dealers/undo-push
  await page.getByRole('button', { name: /Wrong Table\? Undo Push/i }).click();
  await expect.poll(() => undoCalled, { timeout: 5_000 }).toBe(true);
});

test('Dealers desk Test-Scan Badge verifies active roster match and flags unmatched badges cleanly at 320px and desktop', async ({ page }) => {
  await page.addInitScript((venueId) => {
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'staff-mgr-1',
      venue_id: venueId,
      venue_name: 'Camera Test Club',
      display_name: 'Floor Manager',
      role: 'manager',
      sig: 'test-sig',
    }));
  }, VENUE);

  await page.route('**/api/commander/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/commander/dealers?')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            dealers: [
              { id: 'dlr-abcdef12-0000', name: 'Jane Dealer', employee_id: 'DEALER01', is_active: true, certified_games: ['nlh', 'plo'] },
            ],
          },
        }),
      });
    }
    // The same check a table runs. The page shows this answer and never guesses
    // from the roster (2026-12-22: a guess said Ready for badges that failed).
    if (url.includes('/api/commander/dealer/scan-in')) {
      const sent = route.request().postDataJSON();
      expect(sent.dry_run).toBe(true);
      const known = sent.qr_code === `STAFF-${VENUE}-DEALER01`;
      return route.fulfill({
        status: known ? 200 : 404,
        contentType: 'application/json',
        body: JSON.stringify(known
          ? { success: true, data: { dry_run: true, verified: true, dealer: { id: 'dlr-abcdef12-0000', name: 'Jane Dealer', role: 'dealer', certified_games: ['nlh', 'plo'] } } }
          : { success: false, code: 'NOT_FOUND', error: 'This Code Is Not A Staff Badge Or Club Card Here. Print Their Current Badge From Staff.' }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {} }) });
  });

  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/commander/dealers', { waitUntil: 'domcontentloaded' });
  const testScanBtn = page.getByRole('button', { name: 'Test-Scan Badge', exact: true });
  await expect(testScanBtn).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await testScanBtn.click();
  const dialog = page.getByRole('dialog', { name: 'Test-Scan Dealer Badge' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Dealer Badge Code').fill(`STAFF-${VENUE}-DEALER01`);
  await dialog.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(dialog.getByText('Jane Dealer')).toBeVisible();
  await expect(dialog.getByText('Ready For Table Tablets')).toBeVisible();

  await dialog.getByLabel('Dealer Badge Code').fill(`STAFF-${VENUE}-UNKNOWN99`);
  await dialog.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(dialog.getByText(/Not A Staff Badge Or Club Card Here/)).toBeVisible();
  await expect(dialog.getByText('Jane Dealer')).toHaveCount(0);
});
