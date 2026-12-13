/**
 * READ-ONLY REPORTS & SYSTEMS SANDBOX PROBE (2026-12-12, r4 Item #5)
 *
 * Signs into the dedicated production sandbox venue named by SANDBOX_VENUE_ID
 * (using the exact same server-signed session + assertSandbox guard as
 * floor-sandbox.spec.ts, with ZERO writes — even best-effort POST /api/*
 * screen-view telemetry is intercepted locally) and verifies that the
 * Reports & Systems screens render cleanly with no uncaught page errors,
 * no Next.js application errors, and no 5xx API answers.
 *
 * Runs inside .github/workflows/floor-sandbox-probe.yml when SANDBOX_VENUE_ID
 * and PROBE_EMAIL/PROBE_PASSWORD are configured.
 */
import { test, expect, type Page } from '@playwright/test';
import { assertProbeSecrets, HAVE_PROBE_SECRETS, passwordGrant } from './probeSession';
import { assertSandbox } from '../../src/lib/probe/floorSandboxWorkflow.mjs';
import { FloorSandboxRefusal } from '../../src/lib/probe/floorSandboxGuard.mjs';
import { createSandboxRoom } from '../unit/helpers/floorSandboxRoom.js';

test.use({ serviceWorkers: 'block', video: 'off' });

const FAKE = process.env.FLOOR_SANDBOX_FAKE === '1';
const FAKE_VENUE = 4242;
const CONFIGURED_VENUE = FAKE ? String(FAKE_VENUE) : (process.env.SANDBOX_VENUE_ID || '').trim();

export const REPORTS_SYSTEMS_SANDBOX_ROUTES = [
  '/commander/reports',
  '/commander/reports/daily-summary',
  '/commander/reports/revenue',
  '/commander/reports/analytics-daily',
  '/commander/reports/staff-activity',
  '/commander/reports/player-activity',
  '/commander/reports/tournament-results',
  '/commander/reports/table-utilization',
  '/commander/reports/waitlist-metrics',
  '/commander/reports/tax-compliance',
  '/commander/analytics',
  '/commander/activity',
  '/commander/churn-prediction',
  '/commander/close-day',
  '/commander/responsible-gaming',
  '/commander/marketplace',
  '/commander/reputation',
  '/commander/exports',
  '/commander/downloads',
  '/commander/settings',
  '/commander/system-info',
  '/commander/incidents',
];

type Api = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;

const log = (line: string) => console.log(`[reports-sandbox] ${line}`);

if (!FAKE && CONFIGURED_VENUE) assertProbeSecrets('reports-systems-sandbox-probe.spec.ts');

test.describe.configure({ mode: 'serial' });
test.skip(!FAKE && !CONFIGURED_VENUE, 'SANDBOX_VENUE_ID is not set: the sandbox venue is not provisioned.');
test.skip(!FAKE && !HAVE_PROBE_SECRETS, 'PLAYWRIGHT_TEST_EMAIL / PLAYWRIGHT_TEST_PASSWORD are not set.');

async function signInReadOnlySandbox(page: Page): Promise<number | string | null> {
  if (FAKE) {
    await page.context().addInitScript((venue) => {
      localStorage.setItem('commander_staff', JSON.stringify({
        id: 'probe', user_id: 'probe', venue_id: venue, role: 'owner', auth_type: 'pin', pin_verified: true,
        sig: 'local-only-probe-fixture', session_ts: Date.now(), expires_at: new Date(Date.now() + 6 * 864e5).toISOString(),
      }));
      localStorage.setItem('commander_subscription', JSON.stringify({ tier: 'club', status: 'active' }));
    }, FAKE_VENUE);
    await page.goto('/api/health');
    return FAKE_VENUE;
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
  await expect(page.getByText(/your session is not valid/i)).toHaveCount(0);
  const staff = await page.evaluate(() => JSON.parse(localStorage.getItem('commander_staff') || 'null'));
  expect(staff?.sig, 'staff session must be server-signed').toBeTruthy();
  return staff?.venue_id ?? null;
}

function pageApi(page: Page): Api {
  return (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const headers: Record<string, string> = { 'x-staff-session': localStorage.getItem('commander_staff') || '' };
    const auth = JSON.parse(localStorage.getItem('smarter-poker-auth') || '{}');
    if (auth.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let parsed = null;
    try { parsed = await res.json(); } catch { parsed = null; }
    return { status: res.status, body: parsed };
  }, { method, path, body: method === 'GET' ? undefined : (body ?? {}) });
}

test('Reports & Systems screens render cleanly in the read-only production sandbox', async ({ page }) => {
  test.setTimeout(10 * 60_000);
  page.setDefaultTimeout(30_000);
  const sessionVenueId = await signInReadOnlySandbox(page);
  const room = FAKE ? createSandboxRoom({ venueId: FAKE_VENUE }) : null;
  const api: Api = room ? room.api : pageApi(page);

  // Enforce the exact sandbox venue guard before navigating to any route.
  await assertSandbox(api, { configuredVenueId: CONFIGURED_VENUE, sessionVenueId });

  // Strict read-only enforcement: intercept any background POST/PUT/PATCH/DELETE
  // telemetry (such as best-effort /api/commander/usage screen_view beacons)
  // so this probe writes zero bytes even inside the sandbox venue.
  await page.route('**/api/**', async (route) => {
    if (route.request().method() !== 'GET' && route.request().method() !== 'HEAD') {
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    await route.continue();
  });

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
    // Allow initial read-only API requests to settle cleanly without stalling on long-lived streams
    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
    await expect(page.getByText(/Application error/i), `${route}: Next.js application error`).toHaveCount(0);
    await expect(page.locator('body')).not.toBeEmpty();
    const headingCount = await page.locator('h1, h2, [role="heading"]').count();
    expect(headingCount, `${route} must render a visible heading`).toBeGreaterThan(0);
    log(`OK ${route}`);
  }

  expect(pageErrors, 'uncaught page errors across sandbox Reports & Systems routes').toEqual([]);
  expect(serverErrors, '5xx API responses across sandbox Reports & Systems routes').toEqual([]);
});
