/**
 * READ-ONLY TOURNAMENT LIVE CHECK (2026-12-14, Phase 3)
 *
 * Signs into the dedicated production sandbox venue (SANDBOX_VENUE_ID) with the
 * same server-signed session and assertSandbox guard as the floor probe, and
 * confirms the tournament screens and tournament data reads load on the live
 * build: no application errors, no uncaught page errors, no 5xx answers.
 * It writes nothing: every non-GET request is answered locally. The sandbox
 * room may not hold tournaments, so the full money-and-chips run is the
 * in-memory rehearsal (tests/unit/tournamentRehearsal.test.js); both run
 * nightly in .github/workflows/tournament-rehearsal.yml.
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

export const TOURNAMENT_SANDBOX_ROUTES = [
  '/commander/tournaments',
  '/commander/tournament-settings',
  '/commander/tournament-controls',
  '/commander/tournament-leaderboards',
  '/commander/tournament-maintenance',
  '/commander/clock-setup',
  '/commander/leagues',
];


type Api = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;

const log = (line: string) => console.log(`[tournament-live] ${line}`);

if (!FAKE && CONFIGURED_VENUE) assertProbeSecrets('tournament-sandbox-probe.spec.ts');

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

test('Tournament screens and tournament data load signed in on the live site, writing nothing', async ({ page }) => {
  test.setTimeout(8 * 60_000);
  page.setDefaultTimeout(30_000);
  const sessionVenueId = await signInReadOnlySandbox(page);
  const room = FAKE ? createSandboxRoom({ venueId: FAKE_VENUE }) : null;
  const api: Api = room ? room.api : pageApi(page);
  await assertSandbox(api, { configuredVenueId: CONFIGURED_VENUE, sessionVenueId });

  // Read-only: every write the screens attempt (screen-view beacons) is answered locally.
  await page.route('**/api/**', async (route) => {
    const method = route.request().method();
    if (method !== 'GET' && method !== 'HEAD') { await route.fulfill({ status: 204, body: '' }); return; }
    await route.continue();
  });

  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(`${page.url()}: ${err.message}`));
  page.on('response', (res) => { if (res.url().includes('/api/') && res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`); });

  if (!FAKE) {
    // The tournament data the screens are built on answers for this signed-in room.
    for (const path of [`/api/tournaments?venue_id=${CONFIGURED_VENUE}&view=manager`, `/api/tournaments/templates?venue_id=${CONFIGURED_VENUE}`, '/api/tournaments/tool-switches']) {
      const res = await api('GET', path);
      expect(res.status, `${path} answered ${res.status}`).toBeLessThan(400);
      log(`OK GET ${path.split('?')[0]}`);
    }
  }

  for (const route of TOURNAMENT_SANDBOX_ROUTES) {
    const res = await page.goto(route, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    expect(res?.status(), `${route} HTTP status`).toBeLessThan(400);
    await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => {});
    await expect(page.getByText(/Application error/i), `${route}: application error`).toHaveCount(0);
    expect(await page.locator('h1, h2, [role="heading"]').count(), `${route} must render a heading`).toBeGreaterThan(0);
    log(`OK ${route}`);
  }

  expect(pageErrors, 'uncaught page errors on the tournament screens').toEqual([]);
  expect(serverErrors, '5xx answers on the tournament screens').toEqual([]);
});
