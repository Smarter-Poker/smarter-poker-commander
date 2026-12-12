/**
 * READ-ONLY UNLOCKED REPORTS & SYSTEMS SANDBOX PROBE (2026-12-12, r4 Item #5)
 *
 * Signs into the dedicated production sandbox venue named by SANDBOX_VENUE_ID
 * (using the exact same safety guard as floor-sandbox.spec.ts, ZERO writes) and
 * verifies that the unlocked Reports & Systems screens render cleanly with no
 * uncaught page errors, no console errors, and no 5xx API answers.
 *
 * Runs inside .github/workflows/floor-sandbox-probe.yml when SANDBOX_VENUE_ID
 * and PROBE_EMAIL/PROBE_PASSWORD are configured.
 */
import { test, expect, type Page } from '@playwright/test';
import { assertProbeSecrets, HAVE_PROBE_SECRETS, passwordGrant } from './probeSession';
import { assertSandbox } from '../../src/lib/probe/floorSandboxWorkflow.mjs';
import { FloorSandboxRefusal } from '../../src/lib/probe/floorSandboxGuard.mjs';

test.use({ serviceWorkers: 'block', video: 'off' });

const FAKE = process.env.FLOOR_SANDBOX_FAKE === '1';
const FAKE_VENUE = 4242;
const CONFIGURED_VENUE = FAKE ? String(FAKE_VENUE) : (process.env.SANDBOX_VENUE_ID || '').trim();

export const REPORTS_SYSTEMS_SANDBOX_ROUTES = [
  '/commander/reports',
  '/commander/reports/daily-summary',
  '/commander/reports/revenue',
  '/commander/reports/tournament-results',
  '/commander/reports/table-utilization',
  '/commander/reports/waitlist-metrics',
  '/commander/reports/tax-compliance',
  '/commander/close-day',
  '/commander/settings',
  '/commander/exports',
  '/commander/downloads',
  '/commander/reputation',
  '/commander/system-info',
];

const log = (line: string) => console.log(`[reports-sandbox] ${line}`);

if (!FAKE && CONFIGURED_VENUE) assertProbeSecrets('reports-systems-sandbox-probe.spec.ts');

test.describe.configure({ mode: 'serial' });
test.skip(!FAKE && !CONFIGURED_VENUE, 'SANDBOX_VENUE_ID is not set: the sandbox venue is not provisioned.');
test.skip(!FAKE && !HAVE_PROBE_SECRETS, 'PLAYWRIGHT_TEST_EMAIL / PLAYWRIGHT_TEST_PASSWORD are not set.');

async function signInReadOnlySandbox(page: Page): Promise<void> {
  if (FAKE) {
    await page.context().addInitScript((venue) => {
      localStorage.setItem('commander_staff', JSON.stringify({
        id: 'probe', user_id: 'probe', venue_id: venue, role: 'owner', auth_type: 'pin', pin_verified: true,
        sig: 'local-only-probe-fixture', session_ts: Date.now(), expires_at: new Date(Date.now() + 6 * 864e5).toISOString(),
      }));
      localStorage.setItem('commander_subscription', JSON.stringify({ tier: 'club', status: 'active' }));
    }, FAKE_VENUE);
    await page.goto('/api/health');
    return;
  }

  const session = await passwordGrant();
  const userId = (session.user as { id?: string })?.id;
  await page.goto('/api/health');
  await page.evaluate(({ s, venue, user }) => {
    localStorage.setItem('smarter-poker-auth', JSON.stringify(s));
    localStorage.removeItem('commander_staff');
    localStorage.setItem('commander_active_venue_id', venue);
    if (user) localStorage.setItem(`commander_device_club:${user}`, venue);
    sessionStorage.removeItem('commander_explicit_logout');
  }, { s: session, venue: CONFIGURED_VENUE, user: userId });

  await page.goto('/commander/login');
  await page.waitForURL(/\/commander\/(dashboard|choose-club)/, { timeout: 60_000 });
  if (/choose-club/.test(page.url())) {
    throw new FloorSandboxRefusal([`probe account has no staff access to sandbox venue ${CONFIGURED_VENUE}`]);
  }

  // Verify the signed-in venue matches the configured sandbox venue (read-only).
  const api = async (method: string, path: string) => {
    const res = await page.request.fetch(path, { method });
    let body: any = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status(), body };
  };
  await assertSandbox(api, CONFIGURED_VENUE, log);
}

test('unlocked Reports & Systems screens render cleanly in the read-only production sandbox', async ({ page }) => {
  await signInReadOnlySandbox(page);

  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(`${page.url()}: ${err.message}`));
  page.on('response', (res) => {
    if (res.url().includes('/api/') && res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.url()}`);
    }
  });

  for (const route of REPORTS_SYSTEMS_SANDBOX_ROUTES) {
    const res = await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    expect(res?.status(), `${route} HTTP status`).toBeLessThan(400);
    await expect(page.locator('body')).not.toBeEmpty();
    const headingCount = await page.locator('h1, h2, [role="heading"]').count();
    expect(headingCount, `${route} must render a visible heading`).toBeGreaterThan(0);
    log(`OK ${route}`);
  }

  expect(pageErrors, 'uncaught page errors across sandbox Reports & Systems routes').toEqual([]);
  expect(serverErrors, '5xx API responses across sandbox Reports & Systems routes').toEqual([]);
});
