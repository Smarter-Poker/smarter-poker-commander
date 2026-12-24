import { test, expect, type BrowserContext, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

async function sendHardwareBurst(page: Page, text: string, { withEnter = true, delayMs = 6 } = {}) {
  for (const ch of text) {
    await page.keyboard.down(ch);
    await page.keyboard.up(ch);
    if (delayMs > 0) await page.waitForTimeout(delayMs);
  }
  if (withEnter) {
    await page.keyboard.press('Enter');
  }
}

async function setupStaffSession(context: BrowserContext, baseURL: string | undefined, { sandbox = false } = {}) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(({ enableSandbox }) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'staff-wave7-e2e',
      venue_id: 990001,
      role: 'owner',
      display_name: 'Desk Owner',
      venue_name: 'Fixture Poker Club',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'invalid-local-only',
      session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({
      venue_id: 990001,
      tier: 'enterprise',
      status: 'active',
      created_at: new Date(now).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify({
      id: 990001,
      name: 'Fixture Poker Club',
      timezone: 'America/Chicago',
    }));
    localStorage.setItem('commander_scan_sound_enabled', 'false');
    if (enableSandbox) {
      sessionStorage.setItem('commander_sandbox_mode', '1');
    } else {
      sessionStorage.removeItem('commander_sandbox_mode');
    }
  }, { enableSandbox: sandbox });
  return origin;
}

test('1. /commander/qr-code Calibration & Emergency Sheet renders S740 command barcodes and calibration QRs', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/')) {
      return route.fulfill({ headers: { 'access-control-allow-origin': origin }, json: { success: true, data: {} } });
    }
    return route.continue();
  });

  await page.goto('/commander/qr-code');
  await page.getByRole('button', { name: /Calibration & Emergency/i }).click();

  const panel = page.getByTestId('venue-calibration-sheet-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('1. Factory Reset');
  await expect(panel).toContainText('2. Basic Keyboard (HID)');
  await expect(panel).toContainText('3. Manual Trigger Mode');
  await expect(panel).toContainText('4. Auto-Stand Hands-Free');
  await expect(panel).toContainText('CMD-DIAG-TEST-0001');
  await expect(panel).toContainText('CMD-SANDBOX-EXCLUDED');
});

test('2. Sandbox Scan Mode intercepts CMD-SANDBOX-EXCLUDED with Hard-Stop Compliance Modal and zero live API calls', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL, { sandbox: true });
  let liveMemberScanCalls = 0;

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/')) {
      if (url.pathname.includes('/members/scan')) {
        liveMemberScanCalls += 1;
      }
      return route.fulfill({ headers: { 'access-control-allow-origin': origin }, json: { success: true, data: {} } });
    }
    return route.continue();
  });

  await page.goto('/commander/qr-code');
  await expect(page.getByRole('button', { name: /Calibration & Emergency/i })).toBeVisible();
  await sendHardwareBurst(page, 'CMD-SANDBOX-EXCLUDED');

  const hardStop = page.getByTestId('commander-compliance-hard-stop');
  await expect(hardStop).toBeVisible({ timeout: 5000 });
  await expect(hardStop).toContainText('Sandbox Training Hard-Stop');
  expect(liveMemberScanCalls).toBe(0);

  await page.getByTestId('commander-hard-stop-acknowledge').click();
  await expect(hardStop).toBeHidden();
});

test('3. /commander/comps One-Scan Table-Side F&B Comp Spend modal opens and charges atomically', async ({ page, context, baseURL }) => {
  const origin = await setupStaffSession(context, baseURL);
  const redeemCalls: Array<Record<string, unknown>> = [];

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': origin };
    if (url.pathname.startsWith('/api/')) {
      const p = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (p === '/members/scan' && route.request().method() === 'POST') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              member: {
                id: 'mem-fb-1',
                first_name: 'Jordan',
                last_name: 'Rivera',
                member_number: 'M-881',
                qr_code: 'CMD-990001-FB01',
                comp_balance: 75.5,
                membership_status: 'active',
              },
            },
          },
        });
      }
      if (p === '/comps/kiosk-redeem' && route.request().method() === 'POST') {
        redeemCalls.push(route.request().postDataJSON() || {});
        return route.fulfill({ headers, json: { success: true, data: { voucher_code: 'KV-9901-AABBCC', amount: 12 } } });
      }
      return route.fulfill({ headers, json: { success: true, data: { summary: {}, balances: [], transactions: [], rates: [] } } });
    }
    return route.continue();
  });

  await page.goto('/commander/comps');
  await page.getByTestId('open-quick-comp-spend-btn').click();
  const modal = page.getByTestId('quick-comp-spend-modal');
  await expect(modal).toBeVisible();

  await modal.getByPlaceholder('Scan Member QR Or Enter Code...').fill('CMD-990001-FB01');
  await modal.getByRole('button', { name: 'Lookup' }).click();
  await expect(modal).toContainText('Jordan Rivera');
  await expect(modal).toContainText('$75.50');

  await modal.getByRole('button', { name: /Charge \$12\.00 Comps/i }).click();
  await expect(modal).toContainText('Comp Spend Approved');
  expect(redeemCalls.length).toBe(1);
  expect(redeemCalls[0].redemption_type).toBe('food_beverage');
  expect(redeemCalls[0].amount).toBe(12);
});
