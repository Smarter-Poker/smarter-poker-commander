/**
 * Phase 7 Public Status, Launch Readiness & Cage More-Tools E2E Suite (P7-17)
 *
 * Uses the standard synthetic local room fixture (`fakeRoom`, `settle`, `unlockIfGated`)
 * to verify real Chromium rendering and interaction:
 *   1. /commander/status renders public read-only health without requiring staff login.
 *   2. /commander/system-info renders the 7-gate New Room Launch Readiness Checklist.
 *   3. /commander/cashier More Tools opens Phase-6/7 subpanels (Chip-Runner Custody & Front-Money & FX).
 */
import { test, expect, type BrowserContext } from '@playwright/test';
import { fakeRoom, settle, unlockIfGated, VENUE_ID } from './staffDeviceFixtures';

test.use({ serviceWorkers: 'block', video: 'off' });
test.describe.configure({ timeout: 90_000 });

async function installPhase7Room(context: BrowserContext, baseURL: string | undefined) {
  await fakeRoom(context, baseURL, (path) => {
    if (path === '/system/launch-readiness') {
      return {
        venue_id: VENUE_ID,
        checked_at: new Date().toISOString(),
        ready: false,
        passed_count: 5,
        total_gates: 7,
        score_pct: 71,
        blocking_gates: ['printer_online', 'tv_display_paired'],
        checks: [
          { key: 'venue_profile_complete', label: 'Venue Profile & Time Zone', passed: true, severity: 'blocking', detail: 'Configured', action_href: '/commander/settings#business-day' },
          { key: 'owner_pin_configured', label: 'Owner / Manager Staff PIN', passed: true, severity: 'blocking', detail: 'Configured', action_href: '/commander/staff' },
          { key: 'tables_and_games_active', label: 'Tables & Games Configured', passed: true, severity: 'blocking', detail: 'Configured', action_href: '/commander/tables' },
          { key: 'opening_bank_configured', label: 'Opening Cage Bank / Vault', passed: true, severity: 'blocking', detail: 'Configured', action_href: '/commander/cashier' },
          { key: 'printer_online', label: 'CloudPRNT Receipt Printer', passed: false, severity: 'blocking', detail: 'Connect A Printer', action_href: '/commander/system-info' },
          { key: 'tv_display_paired', label: 'Room TV Display Paired', passed: false, severity: 'blocking', detail: 'Pair A TV Display', action_href: '/commander/displays' },
          { key: 'comms_or_billing_ready', label: 'SMS / Email Or Billing Ready', passed: true, severity: 'blocking', detail: 'Configured', action_href: '/commander/settings#notifications' },
        ],
      };
    }
    if (path === '/system/hardware-fleet') {
      return {
        devices: [],
        summary: { total_devices: 0, healthy_count: 0, alert_count: 0, low_battery_count: 0, printer_alert_count: 0, scanner_offline_count: 0 },
      };
    }
    if (path === '/cage/chip-runners') {
      return { transfers: [], summary: { active_count: 0, pending_total: 0 } };
    }
    if (path === '/cage/front-money') {
      return { accounts: [], summary: { total_balance: 0 } };
    }
    return undefined;
  });
}

test('Public /commander/status page renders operational health without staff login', async ({
  page,
  context,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await context.route('**/api/health', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'ok',
        service: 'smarter-poker-commander',
        version: 'p7verify',
        environment: 'production',
        timestamp: new Date().toISOString(),
        webpush_configured: true,
        auth: { ready: true },
      }),
    });
  });

  await page.goto('/commander/status');
  await settle(page);

  await expect(page.getByTestId('commander-public-status-page')).toBeVisible();
  await expect(page.getByTestId('status-overall-label')).toContainText('All Systems Operational');
  await expect(page.getByTestId('status-version')).toContainText('p7verify');
  expect(pageErrors).toEqual([]);
});

test('System Info page renders 7-gate New Room Launch Readiness Checklist', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await installPhase7Room(context, baseURL);
  await page.goto('/commander/system-info');
  await settle(page);
  await unlockIfGated(page);

  const checklist = page.getByTestId('launch-readiness-checklist');
  await expect(checklist).toBeVisible();
  await expect(page.getByTestId('launch-readiness-score')).toContainText('5/7 Gates Passed');
  await expect(page.getByTestId('launch-gate-venue_profile_complete')).toHaveAttribute('data-passed', 'true');
  await expect(page.getByTestId('launch-gate-printer_online')).toHaveAttribute('data-passed', 'false');
  expect(pageErrors).toEqual([]);
});

test('Cashier More Tools reveals Phase-6/7 cage subpanels cleanly', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await installPhase7Room(context, baseURL);
  await page.goto('/commander/cashier');
  await settle(page);
  await unlockIfGated(page);

  const moreToolsToggle = page.getByRole('button', { name: /More Cashier Tools/i }).first();
  await expect(moreToolsToggle).toBeVisible();
  await moreToolsToggle.click();

  await expect(page.getByTestId('cashier-phase6-subpanels')).toBeVisible();
  await expect(page.getByTestId('cashier-tab-chip-runner')).toBeVisible();
  await expect(page.getByTestId('cashier-tab-front-money')).toBeVisible();
  expect(pageErrors).toEqual([]);
});
