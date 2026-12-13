/**
 * PRODUCTION FLOOR REGRESSION CHECK, INSIDE THE SANDBOX VENUE ONLY (2026-12-11)
 *
 * Signs in as the probe account (PROBE_EMAIL / PROBE_PASSWORD, handed to
 * Playwright as PLAYWRIGHT_TEST_EMAIL / PLAYWRIGHT_TEST_PASSWORD) straight into
 * the sandbox venue named by the repository variable SANDBOX_VENUE_ID, and runs
 * the real floor workflow against production
 * (src/lib/probe/floorSandboxWorkflow.mjs): open a cash game on sandbox table 1
 * (the table is assigned with it), open a must-move feeder on table 2, assign a
 * sandbox dealer and advance the dealer string, create a floor call and claim
 * and resolve it on the real Floor Calls screen, seat a sandbox card on the
 * feeder (no buy-in) and must-move it to the main game, unseat it, close both
 * games and release the tables, return the dealers, then verify the room is
 * back at its starting state. Screens are opened and photographed along the
 * way (test-results/floor-sandbox/).
 *
 * SAFETY. Nothing is written until src/lib/probe/floorSandboxGuard.mjs accepts:
 * SANDBOX_VENUE_ID is set (never a default), the signed staff session is for
 * that venue (sign-in requires it and never falls back to another club), and
 * the database says the venue is flagged sandbox, every table and dealer is
 * flagged sandbox, every member card is a 'floor-sandbox' card with no
 * balance, and there is no money, chip, time, comp, jackpot, billing,
 * tournament or timed-session activity. Teardown runs in `finally`, re-checks
 * the guard and restores the baseline even when a step failed.
 *
 * Without SANDBOX_VENUE_ID the spec skips and says so (the workflow skips
 * earlier with a notice).
 *
 * Local proof without credentials or production (an in-memory sandbox room
 * answers the staff routes; screens are opened on a local build with a fake
 * owner session, as in staff-headers.spec.ts):
 *   FLOOR_SANDBOX_FAKE=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3506 CI=1 \
 *     npx playwright test tests/e2e/floor-sandbox.spec.ts --project=chromium
 */
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertProbeSecrets, HAVE_PROBE_SECRETS, passwordGrant } from './probeSession';
import {
  assertSandbox, runFloorSandbox, teardownFloorSandbox,
} from '../../src/lib/probe/floorSandboxWorkflow.mjs';
import { FloorSandboxRefusal } from '../../src/lib/probe/floorSandboxGuard.mjs';
import { createSandboxRoom } from '../unit/helpers/floorSandboxRoom.js';

const FAKE = process.env.FLOOR_SANDBOX_FAKE === '1';
const FAKE_VENUE = 4242;
// Never defaulted: an unset variable skips, it never picks a venue.
const CONFIGURED_VENUE = FAKE ? String(FAKE_VENUE) : (process.env.SANDBOX_VENUE_ID || '').trim();
const SHOTS = join(__dirname, '..', '..', 'test-results', 'floor-sandbox');
const RUN_TAG = process.env.GITHUB_RUN_ID ? `run-${process.env.GITHUB_RUN_ID}` : `local-${Date.now()}`;

type Api = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;

const log = (line: string) => console.log(`[floor-sandbox] ${line}`);

if (!FAKE && CONFIGURED_VENUE) assertProbeSecrets('floor-sandbox.spec.ts');

test.describe.configure({ mode: 'serial' });
test.skip(!FAKE && !CONFIGURED_VENUE, 'SANDBOX_VENUE_ID is not set: the floor sandbox has not been provisioned on this repository.');
test.skip(!FAKE && !HAVE_PROBE_SECRETS, 'PLAYWRIGHT_TEST_EMAIL / PLAYWRIGHT_TEST_PASSWORD are not set.');

/** Sign in as the probe, straight into the sandbox venue (no fallback to another club). */
async function signInToSandbox(page: Page): Promise<number | string | null> {
  if (FAKE) {
    await page.context().addInitScript((venue) => {
      localStorage.setItem('commander_staff', JSON.stringify({
        id: 'probe', user_id: 'probe', venue_id: venue, role: 'manager', auth_type: 'pin', pin_verified: true,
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
    // The device-club preference makes sign-in REQUIRE this venue: a probe
    // without sandbox access lands on Choose Club instead of a real room.
    if (user) localStorage.setItem(`commander_device_club:${user}`, venue);
    sessionStorage.removeItem('commander_explicit_logout');
  }, { s: session, venue: CONFIGURED_VENUE, user: userId });
  await page.goto('/commander/login');
  await page.waitForURL(/\/commander\/(dashboard|choose-club)/, { timeout: 60_000 });
  if (/choose-club/.test(page.url())) {
    throw new FloorSandboxRefusal([`the probe account has no staff access to venue ${CONFIGURED_VENUE}`]);
  }
  await expect(page.getByText(/your session is not valid/i)).toHaveCount(0);
  const staff = await page.evaluate(() => JSON.parse(localStorage.getItem('commander_staff') || 'null'));
  expect(staff?.sig, 'staff session must be server-signed').toBeTruthy();
  return staff?.venue_id ?? null;
}

/** Out-of-page staff API client for finally-block teardown so a dead/crashed page cannot skip baseline restore. */
async function captureSessionHeaders(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const headers: Record<string, string> = {};
    const staff = localStorage.getItem('commander_staff');
    if (staff) headers['x-staff-session'] = staff;
    try {
      const auth = JSON.parse(localStorage.getItem('smarter-poker-auth') || '{}');
      if (auth.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
    } catch {}
    return headers;
  });
}

function requestApi(request: APIRequestContext, sessionHeaders: Record<string, string>): Api {
  return async (method, path, body) => {
    const headers: Record<string, string> = { ...sessionHeaders };
    const options: Parameters<APIRequestContext['fetch']>[1] = { method, headers };
    if (method !== 'GET' && body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.data = body;
    }
    const res = await request.fetch(path, options);
    let parsed = null;
    try { parsed = await res.json(); } catch { parsed = null; }
    return { status: res.status(), body: parsed };
  };
}
function publicRequestApi(request: APIRequestContext) {
  return async (
    method: string,
    path: string,
    body?: Record<string, unknown>,
    extra?: { headers?: Record<string, string> },
  ) => {
    const headers: Record<string, string> = { ...(extra?.headers || {}) };
    const options: Parameters<APIRequestContext['fetch']>[1] = { method, headers };
    if (method !== 'GET' && body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.data = body;
    }
    const res = await request.fetch(path, options);
    let parsed = null;
    try { parsed = await res.json(); } catch { parsed = null; }
    return { status: res.status(), body: parsed };
  };
}
/** Staff routes called from inside the signed-in page, exactly as the screens call them. */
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
  }, { method, path, body: method === 'GET' || body === undefined ? undefined : body });
}

async function shot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name.replace(/[^a-zA-Z0-9-]+/g, '_').slice(0, 80)}.png`), fullPage: true });
}

function screens(page: Page) {
  return {
    async checkpoint(name: string, { path, expectText = [] }: { path: string; expectText?: string[] }) {
      await page.goto(path, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
      await expect(page.getByText(/Application error/i), `${path}: Next.js application error`).toHaveCount(0);
      if (!FAKE) {
        await expect(page.getByText(/your session is not valid/i), `${path}: session banner`).toHaveCount(0);
        for (const text of expectText) await expect(page.getByText(text).first(), `${path} shows ${text}`).toBeVisible({ timeout: 30_000 });
      }
      await shot(page, name);
    },
    // Claim and resolve on the real Floor Calls screen.
    async resolveFloorCall({ description }: { description: string }) {
      await page.goto('/commander/floor-calls', { waitUntil: 'domcontentloaded', timeout: 60_000 });
      const card = page.locator('div')
        .filter({ has: page.getByText(description, { exact: true }) })
        .filter({ has: page.getByRole('button', { name: 'Claim', exact: true }) })
        .last();
      await expect(card, 'the new floor call is on the screen').toBeVisible({ timeout: 45_000 });
      await shot(page, 'floor-call-open');
      await card.getByRole('button', { name: 'Claim', exact: true }).click();
      const claimed = page.locator('div')
        .filter({ has: page.getByText(description, { exact: true }) })
        .filter({ has: page.getByRole('button', { name: /Resolve/ }) })
        .last();
      await expect(claimed.getByText(/Claimed/).first(), 'the call shows as claimed').toBeVisible({ timeout: 30_000 });
      await claimed.getByRole('button', { name: /Resolve/ }).first().click();
      await page.getByPlaceholder('How Was It Resolved?').fill('Issue Resolved');
      await shot(page, 'floor-call-resolve');
      const modal = page.locator('div').filter({ has: page.getByRole('heading', { name: 'Resolve Call' }) }).last();
      await modal.getByRole('button', { name: 'Resolve', exact: true }).click();
      await expect(page.getByText(description, { exact: true }), 'the resolved call leaves the open queue').toHaveCount(0, { timeout: 30_000 });
      await shot(page, 'floor-call-resolved');
    },
  };
}

test('the floor workflow runs end to end in the sandbox and leaves it at its baseline', async ({ page, request }) => {
  test.setTimeout(20 * 60_000);
  page.setDefaultTimeout(30_000);
  const sessionVenueId = await signInToSandbox(page);
  const room = FAKE ? createSandboxRoom({ venueId: FAKE_VENUE }) : null;
  const api: Api = room ? room.api : pageApi(page);
  const publicApi = room ? null : publicRequestApi(request);
  const teardownApi: Api = room ? room.api : requestApi(request, await captureSessionHeaders(page));
  const guardInput = { configuredVenueId: CONFIGURED_VENUE, sessionVenueId };
  // The guard. A refusal throws here, before a single write.
  await assertSandbox(api, guardInput);
  log(`guard accepted venue ${CONFIGURED_VENUE} (${RUN_TAG})`);
  let failure: unknown = null;
  try {
    const result = await runFloorSandbox({
      api, publicApi, venueId: Number(CONFIGURED_VENUE), runTag: RUN_TAG,
      step: (name, fn) => test.step(name, async () => {
        const started = Date.now();
        const value = await fn();
        log(`ok ${name} (${Date.now() - started} ms)`);
        return value;
      }),
      // The fixture room has no screens behind it; the local build still renders them.
      ui: FAKE ? { checkpoint: screens(page).checkpoint } : screens(page),
    });
    log(`PASSED: every step ran and the sandbox is back at its starting state (moved to table ${result.moved.table} seat ${result.moved.seat})`);
  } catch (err) {
    failure = err;
    log(`FAILED: ${(err as Error).message}`);
    await shot(page, 'failure').catch(() => {});
  } finally {
    const teardown = await teardownFloorSandbox(teardownApi, guardInput);
    log(teardown.restored ? 'teardown: sandbox restored to its baseline' : `TEARDOWN FAILED: ${teardown.error}`);
    if (!failure && !teardown.restored) failure = new Error(`Teardown did not restore the sandbox: ${teardown.error}`);
  }
  if (failure) throw failure;
  if (room) expect(room.state.writes.length).toBeGreaterThan(10);
});

test('the guard refuses before any write: unflagged venue, wrong venue id, real activity', async () => {
  test.skip(!FAKE, 'Guard refusals are proven against the fixture room; production only ever sees the sandbox.');
  const cases = [
    { label: 'venue not flagged sandbox', room: createSandboxRoom({ venueId: FAKE_VENUE, isSandbox: false }), configured: String(FAKE_VENUE) },
    { label: 'SANDBOX_VENUE_ID names another venue', room: createSandboxRoom({ venueId: FAKE_VENUE }), configured: '1996' },
    { label: 'real cash activity', room: createSandboxRoom({ venueId: FAKE_VENUE, activity: { cash_transactions: 1 } }), configured: String(FAKE_VENUE) },
    { label: 'a real member card', room: createSandboxRoom({ venueId: FAKE_VENUE, realMember: true }), configured: String(FAKE_VENUE) },
    { label: 'a table not flagged sandbox', room: createSandboxRoom({ venueId: FAKE_VENUE, realTable: true }), configured: String(FAKE_VENUE) },
  ];
  for (const { label, room, configured } of cases) {
    const input = { configuredVenueId: configured, sessionVenueId: FAKE_VENUE };
    await expect(assertSandbox(room.api, input), label).rejects.toBeInstanceOf(FloorSandboxRefusal);
    expect((await teardownFloorSandbox(room.api, input)).restored, label).toBe(false);
    expect(room.state.writes, `${label}: no write`).toEqual([]);
    log(`refused as expected: ${label}`);
  }
});
