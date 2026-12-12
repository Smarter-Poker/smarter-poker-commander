/**
 * SIGNED-IN LIVE PROOF: EVERY STAFF PAGE (85/85) WEARS ITS #SMARTERDESIGN
 * HEADER OR RENDERS ITS PIN/ADMIN GATE CLEANLY (2026-11-28)
 *
 * The #SmarterDesign programme (PR #166) gave every Club Commander staff page
 * a page image header with exactly one painted "?" for its help. This spec
 * signs in as the probe account (PROBE_EMAIL / PROBE_PASSWORD, the same
 * Commander owner test account the login-bridge probe uses) by a password
 * grant, hands the session to the commander origin the way supabase-js
 * stores it, lets /commander/login mint the signed staff session silently,
 * then visits EVERY non-redirect route in
 * src/components/commander/shared/pageHeaders.js (85/85 routes):
 *   - 66 unlocked staff routes: asserts 1 visible approved header (the Cobalt
 *     header on the dashboard, [data-page-image-header] on other routes),
 *     1 [data-page-help], 0 Next.js Application errors, 0 uncaught pageerror,
 *     and no invalid-session banner.
 *   - 19 PIN/Admin-gated routes (16 SENSITIVE_ROUTES from the shared role
 *     access module + 3 /commander/admin* routes): asserts 0 Next.js
 *     Application errors, 0 uncaught pageerror, no invalid-session banner,
 *     and EITHER the #SmarterDesign staff PIN gate (.cmd-pin-gate-overlay /
 *     "Access Restricted") OR the /commander/admin/pin-entry Admin PIN UI
 *     is visibly rendered, OR if unlocked (e.g. standalone report page without
 *     CommanderLayout, owner with security gate off, or unlocked PIN), 1
 *     visible [data-page-image-header] and 1 [data-page-help].
 *   - routes that next.config.js redirects() are excluded (0 currently).
 *   - then EVERY other pages/commander route (sign-in, PIN, player phone
 *     pages, device outputs; 28 on 2026-12-11), at 390px and 1440px: exactly
 *     one [data-cobalt-global-header] with its Open Menu control, or, for the
 *     device outputs listed in pages/_app.js (DEVICE_OUTPUT_ROUTES), no
 *     navigation bar. Non-GET API calls are aborted on these loads.
 * After every visited route: exactly one Smarter.Poker global header.
 * Every visited route saves a full-page screenshot, taken once its content
 * has loaded (bounded wait, see waitForContent), to
 * test-results/staff-headers/ (uploaded by the workflow as an artifact).
 *
 * Without the secrets the whole spec skips and says so. Never navigate to
 * anything that changes data: every visit is a read-only page load.
 *
 * Local check without credentials (fake owner session, no real data):
 *   STAFF_HEADERS_FAKE_SESSION=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3311 CI=1 \
 *     npx playwright test tests/e2e/staff-headers.spec.ts --project=chromium
 */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { PAGE_HEADERS } from '../../src/components/commander/shared/pageHeaders.js';
import nextConfig from '../../next.config.js';
import { assertProbeSecrets } from './probeSession';

const ROOT = join(__dirname, '..', '..');
// On the canonical repository a missing secret fails the run (probeSession.ts).
if (process.env.STAFF_HEADERS_FAKE_SESSION !== '1') assertProbeSecrets('staff-headers.spec.ts');
const EMAIL = process.env.PLAYWRIGHT_TEST_EMAIL;
const PASSWORD = process.env.PLAYWRIGHT_TEST_PASSWORD;
const FAKE = process.env.STAFF_HEADERS_FAKE_SESSION === '1';
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
// Publishable key - it ships in the client bundle.
const SUPABASE_ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'sb_publishable__41LpJpzrfrb3hSUpEaYCA_tF53bBJx';
const SHOTS = join(ROOT, 'test-results', 'staff-headers');
// Optional: only routes matching this regex (re-running one section by hand).
const ONLY = process.env.STAFF_HEADERS_ROUTES ? new RegExp(process.env.STAFF_HEADERS_ROUTES) : null;
// 66 unlocked staff routes + 19 PIN/admin-gated routes = 85 total routes on 2026-11-28.
const MIN_VISITED = 85;

/** SENSITIVE_ROUTES, read from the module that enforces it. */
function sensitiveRoutes(): string[] {
  const src = readFileSync(join(ROOT, 'vendor/commander-shared/src/lib/commander/roleAccess.js'), 'utf8');
  const block = src.match(/export const SENSITIVE_ROUTES = \[([\s\S]*?)\];/);
  if (!block) throw new Error('SENSITIVE_ROUTES not found in the shared role access module');
  const list = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  if (list.length === 0) throw new Error('SENSITIVE_ROUTES parsed empty');
  return list;
}

/**
 * GLOBAL HEADER ON EVERY ROUTE (owner, 2026-12-11). Every pages/commander
 * route, read from the filesystem so a new page is covered the first run
 * after it ships. The registry loop above already visits 85 of them; the rest
 * (sign-in, PIN, player phone pages, device outputs) are visited after it.
 */
function commanderRoutes(): string[] {
  const dir = join(ROOT, 'pages', 'commander');
  const walk = (d: string): string[] => readdirSync(d).flatMap((name) => {
    const p = join(d, name);
    return statSync(p).isDirectory() ? walk(p) : (/\.(js|jsx|ts|tsx)$/.test(name) ? [p] : []);
  });
  return walk(dir).map((f) => `/commander/${relative(dir, f).split(sep).join('/')}`
    .replace(/\.(js|jsx|ts|tsx)$/, '').replace(/\/index$/, '')).sort();
}

/** The device-output exceptions, read from the one decision point in pages/_app.js. */
function deviceOutputPredicate(): (route: string) => boolean {
  const app = readFileSync(join(ROOT, 'pages/_app.js'), 'utf8');
  const set = app.match(/^const DEVICE_OUTPUT_ROUTES = new Set\(\[[\s\S]*?\]\);$/m);
  const fn = app.match(/^export function isDeviceOutputRoute\(pathname\) \{[\s\S]*?^\}/m);
  if (!set || !fn) throw new Error('pages/_app.js no longer declares DEVICE_OUTPUT_ROUTES / isDeviceOutputRoute');
  // eslint-disable-next-line no-new-func
  return new Function(`${set[0]}\n${fn[0].replace(/^export /, '')}\nreturn isDeviceOutputRoute;`)();
}

// Read-only stand-ins when the probe venue has no row for a dynamic segment.
const SENTINEL_UUID = '00000000-0000-0000-0000-000000000000';
// Sign-in style routes last: they may move the session; nothing after them depends on it.
const SESSION_ROUTES = new Set(['/commander', '/commander/choose-club', '/commander/onboarding', '/commander/register', '/commander/login', '/commander/admin/pin-entry']);

/** Registry key -> next.config source pattern ([id] -> :id). */
const asSource = (route: string) => route.replace(/\[([^\]]+)\]/g, ':$1');

type RoutePlan = {
  route: string;
  gate?: 'pin' | 'admin';
  reason?: string;
};

async function planRoutes(): Promise<RoutePlan[]> {
  const sensitive = sensitiveRoutes();
  const redirected = new Set((await nextConfig.redirects()).map((r: { source: string }) => r.source));
  const plan: RoutePlan[] = [];
  for (const route of Object.keys(PAGE_HEADERS)) {
    if (redirected.has(asSource(route))) plan.push({ route, reason: 'redirect (next.config.js)' });
    else if (sensitive.some((s) => route === s || route.startsWith(`${s}/`))) plan.push({ route, gate: 'pin' });
    else if (/^\/commander\/admin(\/|$)/.test(route)) plan.push({ route, gate: 'admin' });
    else plan.push({ route });
  }
  return plan;
}

async function passwordGrant(): Promise<Record<string, unknown>> {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`password grant failed: ${res.status}`);
  const session = await res.json();
  if (!session?.access_token || !session?.user) throw new Error('grant returned no session');
  return session;
}

async function signIn(page: Page) {
  if (FAKE) {
    // Seeded before every navigation: the fake session is not server-signed,
    // so a page that validates it signs it out, and the next page would
    // otherwise be tested signed out.
    await page.context().addInitScript(() => {
      localStorage.setItem('commander_staff', JSON.stringify({
        id: 'probe', user_id: 'probe', venue_id: 1, role: 'owner',
        auth_type: 'pin', pin_verified: true, sig: 'local-only-probe-fixture', session_ts: Date.now(),
        expires_at: new Date(Date.now() + 6 * 864e5).toISOString(),
      }));
      localStorage.setItem('commander_subscription', JSON.stringify({ tier: 'enterprise', status: 'active' }));
    });
    const clubPagePrompt = page.getByRole('dialog', { name: 'Create Your Club Page' });
    await page.addLocatorHandler(clubPagePrompt, async () => {
      await expectRaisedEdge(clubPagePrompt, 'club page reminder frame');
      const dismiss = clubPagePrompt.getByRole('button', { name: 'Remind Me Later' });
      await expectRaisedEdge(dismiss, 'club page reminder dismissal');
      await dismiss.click();
    });
    await page.goto('/api/health');
    return;
  }
  const session = await passwordGrant();
  await page.goto('/api/health');
  await page.evaluate((s) => {
    localStorage.setItem('smarter-poker-auth', JSON.stringify(s));
    localStorage.removeItem('commander_staff');
    sessionStorage.removeItem('commander_explicit_logout');
  }, session);
  await page.goto('/commander/login');
  await page.waitForURL(/\/commander\/dashboard/, { timeout: 45_000 });
  await expect(page.getByText(/your session is not valid/i)).toHaveCount(0);
  const staff = await page.evaluate(() => JSON.parse(localStorage.getItem('commander_staff') || 'null'));
  expect(staff?.sig, 'staff session must be server-signed').toBeTruthy();
}

/** Real ids for the dynamic routes, from the probe venue's own data. */
async function resolveIds(page: Page): Promise<Record<string, string | null>> {
  if (FAKE) return { id: null, tournamentId: null };
  return page.evaluate(async () => {
    const staff = JSON.parse(localStorage.getItem('commander_staff') || '{}');
    const auth = JSON.parse(localStorage.getItem('smarter-poker-auth') || '{}');
    const headers: Record<string, string> = { 'x-staff-session': localStorage.getItem('commander_staff') || '' };
    if (auth.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
    const get = async (url: string) => {
      try { const r = await fetch(url, { headers }); return r.ok ? r.json() : null; } catch { return null; }
    };
    const venue = encodeURIComponent(staff.venue_id ?? '');
    const t = await get(`/api/commander/tournaments?venue_id=${venue}&limit=5`);
    const m = await get(`/api/commander/members?venue_id=${venue}&limit=1`);
    const tournament = t?.data?.tournaments?.[0]?.id;
    const member = m?.data?.members?.[0]?.id;
    return { tournamentId: tournament != null ? String(tournament) : null, id: member != null ? String(member) : null };
  });
}

function concretePath(route: string, ids: Record<string, string | null>): string | null {
  let missing = false;
  const path = route.replace(/\[([^\]]+)\]/g, (_, name) => {
    // /tournaments/[id] is a tournament id; /members/[id] is a member id.
    const value = name === 'id' && route.startsWith('/commander/tournaments/') ? ids.tournamentId : ids[name];
    if (!value) missing = true;
    return encodeURIComponent(value || '');
  });
  return missing ? null : path;
}

const shotFile = (path: string) => join(SHOTS, `${path.replace(/^\//, '').replace(/[^a-zA-Z0-9-]+/g, '_')}.png`);

/** A haze or inset-only outline is not the raised edge seen on Members. */
async function expectRaisedEdge(surface: Locator, label: string) {
  await expect.poll(() => surface.evaluate(element => {
    // A masthead has one painted bezel, so its highlight belongs to that
    // frame while the host casts the lower shadow. Requiring an inset on
    // both would reintroduce the second outline reported on Staff.
    const shadows = [getComputedStyle(element).boxShadow,
      ...(element.matches('.cmd-sd-header') ? [getComputedStyle(element, '::after').boxShadow] : [])].join(',')
      .replace(/rgba?\([^)]*\)/g, '').split(',').map(shadow => ({
        inset: shadow.includes('inset'),
        y: Number.parseFloat(shadow.replace('inset', '').trim().split(/\s+/)[1]),
      }));
    return shadows.some(s => s.inset && s.y >= 1)
      && shadows.some(s => !s.inset && s.y >= 2);
  }), { message: label }).toBe(true);
}

async function expectWholeHeaderScene(masthead: Locator, label: string) {
  await expect.poll(() => masthead.locator('.cmd-sd-header__scene').evaluate((image: HTMLImageElement) =>
    image.complete && image.naturalWidth > 0 && image.naturalHeight > 0), { message: label + ': scene loaded' }).toBe(true);
  const geometry = await masthead.evaluate(element => {
    const style = getComputedStyle(element);
    const frame = getComputedStyle(element, '::after');
    const image = element.querySelector('.cmd-sd-header__scene') as HTMLImageElement;
    const scene = getComputedStyle(image);
    const outer = element.getBoundingClientRect();
    const art = image.getBoundingClientRect();
    return {
      fit: scene.objectFit,
      mask: scene.maskImage,
      hostBorders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      hostInset: style.boxShadow.includes('inset'),
      frame: frame.borderImageSource,
      frameInset: [frame.top, frame.right, frame.bottom, frame.left],
      artInsideRim: art.left >= outer.left && art.right <= outer.right && art.top > outer.top && art.bottom < outer.bottom,
      horizontalOverflow: element.scrollWidth > element.clientWidth,
    };
  });
  expect(geometry.fit, label + ': retain the entire panoramic or tall scene').toBe('contain');
  expect(geometry.mask, label + ': do not erase a scene edge').toBe('none');
  expect(geometry.hostBorders, label + ': no second host frame').toEqual(['0px', '0px', '0px', '0px']);
  expect(geometry.hostInset, label + ': one raised rim').toBe(false);
  expect(geometry.frame, label + ': approved single satin bezel').toContain('satin-bezel');
  expect(geometry.frameInset, label + ': bezel sits on the outer edge').toEqual(['0px', '0px', '0px', '0px']);
  expect(geometry.artInsideRim, label + ': scene stays within the bezel').toBe(true);
  expect(geometry.horizontalOverflow, label + ': header fits viewport').toBe(false);
  await expectRaisedEdge(masthead, label + ': raised bezel and lower shadow');
}

/*
 * Content settles before the capture (2026-12-11). The census used to
 * screenshot pages that were still showing their loading spinners. Before
 * each page capture it now waits, briefly and with a bound, for the network
 * to go quiet and for every visible spinner, aria-busy region and "Loading..."
 * line to clear. An empty room passes as soon as its empty state shows,
 * because an empty state is not a spinner. A page that is still loading when
 * the bound runs out is captured anyway and named in an annotation: this wait
 * decides when to take the picture, never whether the page passes, so it
 * cannot fail the census. A total budget keeps the 85-route census inside its
 * time limit even if many pages poll continuously.
 */
const SETTLE_NETWORK_MS = 5_000;
const SETTLE_SPINNER_MS = 10_000;
const SETTLE_BUDGET_MS = 6 * 60_000;
let settleSpentMs = 0;

async function waitForContent(page: Page, path: string, info: { annotations: { type: string; description?: string }[] }) {
  if (settleSpentMs >= SETTLE_BUDGET_MS) return;
  const started = Date.now();
  await page.waitForLoadState('networkidle', { timeout: SETTLE_NETWORK_MS }).catch(() => {});
  const settled = await page.waitForFunction(() => {
    const shown = (el: Element) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const s = getComputedStyle(el as HTMLElement);
      return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
    };
    const busy = [...document.querySelectorAll('[aria-busy="true"], .animate-spin')].some(shown);
    if (busy) return false;
    const main = document.querySelector('main') || document.body;
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent || '').trim();
      if (/^Loading\b.*(\.\.\.|\u2026)$/i.test(text) && n.parentElement && shown(n.parentElement)) return false;
    }
    return true;
  }, null, { timeout: SETTLE_SPINNER_MS, polling: 250 }).then(() => true, () => false);
  settleSpentMs += Date.now() - started;
  if (!settled) info.annotations.push({ type: 'still-loading', description: `${path}: captured while a loading indicator still showed after ${SETTLE_SPINNER_MS / 1000}s` });
}

async function verifyMemberReturn(page: Page, path: string, width: number) {
  // Read only the venue label; keep the signed staff session in the browser.
  const venue = await page.evaluate(() => JSON.parse(localStorage.getItem('commander_staff') || '{}').venue_name);
  expect(venue, 'directory proof must use the populated Club JAQK roster').toMatch(/club jaqk/i);
  const active = page.getByRole('button', { name: 'Active', exact: true });
  const profiles = page.getByRole('button', { name: /Full Profile/i });
  await expect(profiles.first()).toBeVisible();
  const activeRows = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/members') && url.searchParams.get('status') === 'active' && response.ok();
  });
  await active.click();
  const body = await (await activeRows).json();
  const member = (body.data?.members || body.members || []).find((row: { first_name?: string }) => row.first_name?.trim());
  expect(member, 'Club JAQK has an active member with a search term').toBeTruthy();
  const term = member.first_name.trim().slice(0, 1);
  const search = page.getByPlaceholder(/^Search By Name/i);
  const matched = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/members') && url.searchParams.get('search') === term && response.ok();
  });
  await search.fill(term);
  await matched;
  await expect(profiles.first()).toBeVisible();
  const profile = profiles.nth(Math.min(4, (await profiles.count()) - 1));
  await profile.scrollIntoViewIfNeeded();
  const [offset] = await Promise.all([
    profile.evaluate(el => new Promise<number>(resolve =>
      el.addEventListener('click', () => resolve(window.scrollY), { capture: true, once: true }))),
    profile.click(),
  ]);
  await expect(page).toHaveURL(/\/commander\/members\/[^/?#]+/);
  const header = page.locator('[data-cobalt-global-header]');
  if (width < 768) await header.locator('summary[aria-label="Account Tools"]').click({ timeout: 10_000 });
  await header.getByRole('button', { name: 'Go Back', exact: true }).click({ timeout: 10_000 });
  await expect(search).toHaveValue(term);
  await expect(active).toHaveAttribute('aria-pressed', 'true');
  await expect(profile).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(offset, -1);
  await page.screenshot({ path: shotFile(path + '-profile-return-' + width) });
}

test.describe('signed-in staff pages', () => {
  test.skip(!FAKE && (!EMAIL || !PASSWORD),
    'PROBE_EMAIL / PROBE_PASSWORD secrets are not set on this repository: the signed-in staff header pass did not run');
  test.skip(({ browserName }) => browserName !== 'chromium', 'one browser is enough for a per-page header census');
  // One long census, not three: a retry would re-run every route.
  test.describe.configure({ timeout: 25 * 60_000, retries: 0 });

  test('every staff page shows its approved header and exactly one help control (and all PIN/admin routes render cleanly)', async ({ page }, info) => {
    page.setDefaultTimeout(20_000);
    page.setDefaultNavigationTimeout(45_000);
    mkdirSync(SHOTS, { recursive: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    await signIn(page);
    let ids = await resolveIds(page);
    const inProbeClub = FAKE || await page.evaluate(() =>
      /club jaqk/i.test(JSON.parse(localStorage.getItem('commander_staff') || '{}').venue_name || ''));
    if (!FAKE && (!inProbeClub || !ids.id || !ids.tournamentId)) {
      // A fresh sign-in opens the newest club. The existing probe roster and
      // tournaments belong to Club Jaqk; newer clubs can legitimately be empty.
      // Pick the populated room through its ordinary authenticated menu.
      await page.goto('/commander/members');
      await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
      await page.getByRole('button', { name: 'Change Accounts', exact: true }).click();
      const club = page.getByRole('button', { name: /^Club Jaqk( \(current\))?$/i });
      await expect(club, 'probe account has access to its populated club').toBeVisible();
      if (await club.isEnabled()) {
        await club.click();
        await page.waitForURL(/\/commander\/dashboard$/);
        ids = await resolveIds(page);
      }
      expect(ids.id, 'member detail fixture in the selected probe club').toBeTruthy();
      expect(ids.tournamentId, 'tournament detail fixture in the selected probe club').toBeTruthy();
    }
    const plan = await planRoutes();
    const totalTarget = plan.filter((p) => !p.reason).length;

    let errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    let visited = 0;
    let unlockedVisited = 0;
    let gatedVisited = 0;
    let staffPinGateCount = 0;
    let adminPinGateCount = 0;
    let gatedUnlockedCount = 0;

    for (const { route, gate, reason } of plan) {
      if (ONLY && !ONLY.test(route)) continue;
      if (reason) { info.annotations.push({ type: 'excluded', description: `${route}: ${reason}` }); continue; }
      const path = concretePath(route, ids);
      if (!path) { info.annotations.push({ type: 'skipped', description: `${route}: no id available for the probe venue` }); continue; }
      const header = route === '/commander/dashboard'
        ? page.locator('[data-cobalt-page-header]')
        : page.locator('[data-page-image-header]');

      if (!gate) {
        await test.step(path, async () => {
          errors = [];
          await page.goto(path, { waitUntil: 'domcontentloaded' });
          await expect.soft(header, `${path}: approved header`).toHaveCount(1, { timeout: 15_000 });
          await expect.soft(header.first(), `${path}: approved header visible`).toBeVisible({ timeout: 5_000 });
          await expect.soft(page.locator('[data-page-help]'), `${path}: exactly one painted "?"`).toHaveCount(1, { timeout: 5_000 });
          await expect.soft(page.getByText(/Application error/i), `${path}: Next.js application error`).toHaveCount(0);
          if (!FAKE) await expect.soft(page.getByText(/your session is not valid/i), `${path}: session banner`).toHaveCount(0);
          expect.soft(errors, `${path}: uncaught page errors`).toEqual([]);
          await expectRaisedEdge(page.locator('.cmd-sd-header'), path + ': page masthead bevel and lower shadow');
          await waitForContent(page, path, info);
          await page.screenshot({ path: shotFile(path), fullPage: true });
          unlockedVisited += 1;
          visited += 1;
        });
      } else {
        await test.step(`${path} (${gate}-gated)`, async () => {
          errors = [];
          await page.goto(path, { waitUntil: 'domcontentloaded' });
          const staffPinGate = page.locator('.cmd-pin-gate-overlay');
          // The admin PIN screen marks itself. A heading plus a password box is not enough:
          // Settings has both (its kiosk exit PIN field), and was misread as this gate.
          const adminPinGate = page.locator('main[data-admin-pin-gate]');
          const gateOrHeader = staffPinGate.or(adminPinGate).or(header);

          await expect.soft(gateOrHeader.first(), `${path}: PIN/Admin gate or image header visible`).toBeVisible({ timeout: 15_000 });
          // Let CommanderLayout's staffLoaded effect settle so we inspect the final gate vs unlocked state.
          await page.waitForTimeout(500);

          if (await staffPinGate.isVisible()) {
            await expect.soft(page.locator('.cmd-pin-gate-title'), `${path}: PIN gate shows Access Restricted`).toHaveText(/Access Restricted/i);
            await expect.soft(page.locator('.cmd-pin-gate-input'), `${path}: PIN gate input visible`).toBeVisible();
            staffPinGateCount += 1;
            info.annotations.push({ type: 'gated', description: `${path}: staff PIN gate (Access Restricted)` });
          } else if (new URL(page.url()).pathname === '/commander/admin/pin-entry' && await adminPinGate.isVisible()) {
            // The admin gate is the redirect to /commander/admin/pin-entry. A
            // page's own password field (Settings has the Kiosk Exit PIN) is
            // not the gate, so the URL decides, not the form shape.
            await expect.soft(page.locator('main h1'), `${path}: Admin PIN heading`).toHaveText(/^(Create )?Admin PIN$/i);
            await expect.soft(page.locator('main input[type="password"]').first(), `${path}: Admin PIN input visible`).toBeVisible();
            adminPinGateCount += 1;
            info.annotations.push({ type: 'gated', description: `${path}: admin PIN gate (/commander/admin/pin-entry)` });
          } else {
            await expect.soft(header, `${path}: unlocked image header`).toHaveCount(1, { timeout: 15_000 });
            await expect.soft(header.first(), `${path}: unlocked image header visible`).toBeVisible({ timeout: 5_000 });
            await expect.soft(page.locator('[data-page-help]'), `${path}: unlocked route has exactly one painted "?"`).toHaveCount(1, { timeout: 5_000 });
            gatedUnlockedCount += 1;
            info.annotations.push({ type: 'gated', description: `${path}: unlocked #SmarterDesign header` });
          }

          await expect.soft(page.getByText(/Application error/i), `${path}: Next.js application error`).toHaveCount(0);
          if (!FAKE) await expect.soft(page.getByText(/your session is not valid/i), `${path}: session banner`).toHaveCount(0);
          expect.soft(errors, `${path}: uncaught page errors`).toEqual([]);
          await waitForContent(page, path, info);
          await page.screenshot({ path: shotFile(path), fullPage: true });
          gatedVisited += 1;
          visited += 1;
        });
      }

      if (route === '/commander/dashboard') {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
          await page.getByRole('button', { name: 'Open Tournaments & Events Tools', exact: true }).click();
          const tools = page.getByRole('dialog', { name: 'Tournaments & Events', exact: true });
          const art = tools.locator('img[data-poker-tool-art]');
          await expect(art).toHaveCount(8);
          await expect.poll(() => art.evaluateAll(images => images.every(image => (image as HTMLImageElement).naturalWidth === 160))).toBe(true);
          await expect.poll(() => tools.locator('header img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
          await page.screenshot({ path: shotFile(path + '-tournament-tools-' + width) });
          await tools.getByRole('button', { name: 'Close Tools' }).click();
        }
        await page.setViewportSize({ width: 1280, height: 900 });
      }

      const globalHeader = page.locator('[data-cobalt-global-header]');
      await expect.soft(globalHeader, `${path}: exactly one Smarter.Poker global header`).toHaveCount(1);
      await expect.soft(globalHeader, `${path}: Smarter.Poker global header is visible`).toBeVisible();

      if (route === '/commander/members' || route === '/commander/waitlist/desk') {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          // Cold phone opening on a 1.6 Mbps connection with 150 ms round-trip latency.
          const network = width === 390 && !FAKE ? await page.context().newCDPSession(page) : null;
          if (network) {
            await network.send('Network.enable');
            await network.send('Network.setCacheDisabled', { cacheDisabled: true });
            await network.send('Network.emulateNetworkConditions', {
              offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 93750,
            });
            await page.reload({ waitUntil: 'domcontentloaded' });
          }
          const opener = page.getByRole('button', { name: 'Open Menu', exact: true });
          await expect(opener).toBeEnabled();
          const started = await page.evaluate(() => performance.now());
          await opener.click();
          const drawer = page.locator('.cmd-menu-panel, .standalone-approved-menu');
          await expect(drawer).toBeVisible();
          await expect(drawer).toHaveCSS('box-shadow', /inset/);
          const picker = drawer.getByRole('button', { name: 'Change Accounts' });
          await expectRaisedEdge(picker, path + ': loaded menu control depth');
          await expect(picker).toBeEnabled();
          const menuReady = await page.evaluate(() => performance.now());
          await picker.click();
          await expect(picker).toHaveAttribute('aria-expanded', 'true');
          if (!FAKE) {
            await expect(drawer.getByRole('button', { name: /\(current\)$/i })).toBeVisible();
            await expect(drawer.getByText(/Loading Accounts/i)).toHaveCount(0);
          }
          if (network) {
            const accountsReady = await page.evaluate(() => performance.now());
            console.log('Cold mobile menu timings (ms)', path, {
              clickToUsable: Math.round(menuReady - started),
              openAccountsToLoaded: Math.round(accountsReady - menuReady),
            });
            await network.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
            await network.send('Network.setCacheDisabled', { cacheDisabled: false });
            await network.detach();
          }
          await page.screenshot({ path: shotFile(path + '-menu-' + width) });
          await drawer.locator('.cmd-menu-close, .standalone-approved-menu__close').click();
          await expect(drawer).toBeHidden();
        }
      }

      const masthead = page.locator('.cmd-sd-header');
      if (await masthead.isVisible()) {
        await expect.soft(masthead, path).toHaveCSS('border-image-source', 'none');
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
          await expectWholeHeaderScene(masthead, path + ' at ' + width);
          await masthead.screenshot({ path: shotFile(path + '-header-' + width) });
          // Members and Desk already exercise the account picker and cold
          // mobile menu above. Every other unlocked page still opens its
          // own real navigation drawer at both widths.
          if (route !== '/commander/members' && route !== '/commander/waitlist/desk') {
            await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
            const drawer = page.locator('.cmd-menu-panel, .standalone-approved-menu');
            await expect(drawer).toBeVisible();
            await expectRaisedEdge(drawer, path + ': menu panel depth at ' + width);
            const firstItem = drawer.locator('.cmd-menu-item:visible, .standalone-approved-menu__item:visible').first();
            await expect(firstItem).toBeVisible();
            await expectRaisedEdge(firstItem, path + ': menu item depth at ' + width);
            await page.screenshot({ path: shotFile(path + '-menu-' + width) });
            await drawer.locator('.cmd-menu-close, .standalone-approved-menu__close').click();
            await expect(drawer).toBeHidden();
          }
          await masthead.locator('button[data-page-help]').click();
          const sheet = page.locator('.cmd-tutorial-panel[role="dialog"]');
          const done = sheet.getByRole('button', { name: 'Got It', exact: true });
          await expect(done).toBeVisible();
          await expect(sheet).toHaveCSS('border-image-source', 'none');
          await expectRaisedEdge(sheet, path + ': help sheet depth at ' + width);
          await expectRaisedEdge(done, path + ': help control depth at ' + width);
          await page.screenshot({ path: shotFile(path + '-help-' + width) });
          await page.keyboard.press('Escape');
          await expect(sheet).toBeHidden();
        }
        await page.setViewportSize({ width: 1280, height: 900 });
        const panel = page.locator('.cmd-panel:visible').first();
        if (await panel.isVisible()) {
          await expect.soft(panel, path).toHaveCSS('box-shadow', /inset/);
          await expect.soft(panel, path).toHaveCSS('background-image', /gradient/);
        }
        if (route === '/commander/members' || route === '/commander/membership-plans') {
          const members = route === '/commander/members';
          for (const width of [390, 1440]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
            await expect.poll(() => masthead.evaluate(el => getComputedStyle(el, '::after').borderImageSource)).toMatch(/satin-bezel/);
            const trigger = page.getByRole('button', { name: members ? 'Add Member' : 'Add Custom Plan', exact: true });
            await expect(trigger).toBeVisible();
            if (!FAKE) {
              const populated = members ? page.getByRole('button', { name: /Full Profile/i }) : page.locator('.mp-plan__name');
              await expect(populated.first()).toBeVisible();
            }
            await page.evaluate(() => document.fonts.ready);
            if (members && !FAKE) {
              const row = page.locator(width < 768 ? 'div:has(> .cmd-member-identity):visible' : '.cmd-satin-table tbody tr:visible').first();
              await expect(row).toBeVisible();
              await expectRaisedEdge(row, path + ': visible member row depth');
            }
            await page.screenshot({ path: shotFile(path + '-page-' + width) });
            await trigger.click();
            const title = page.getByRole('heading', { name: members ? 'New Club Member' : 'Add Custom Membership Plan' });
            await expect(title).toBeVisible();
            await page.screenshot({ path: shotFile(path + '-form-' + width) });
            if (!FAKE) {
              const form = page.getByRole('dialog', { name: members ? 'New Club Member' : 'Add Custom Membership Plan' });
              const field = members ? form.getByPlaceholder('John', { exact: true }) : form.getByLabel('Plan Name', { exact: true });
              const cancel = members ? form.getByLabel('Close Add Member') : form.getByRole('button', { name: 'Cancel', exact: true });
              await field.fill('Unsaved QA Draft');
              const stay = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
              await cancel.click();
              await stay;
              await expect(field).toHaveValue('Unsaved QA Draft');
              const discard = page.waitForEvent('dialog').then(dialog => dialog.accept());
              await cancel.click();
              await discard;
              await expect(form).toBeHidden();
            }
            await page.goto(path);
            await expect(masthead).toBeVisible();
            if (members && !FAKE) {
              await verifyMemberReturn(page, path, width);
              await page.goto(path);
              await expect(masthead).toBeVisible();
            }
          }
        }
      }
    }

    // Every Commander route outside the registry: exactly one approved global
    // header with its navigation, or a listed device output with none.
    const isDeviceOutput = deviceOutputPredicate();
    const venueId = await page.evaluate(() => JSON.parse(localStorage.getItem('commander_staff') || '{}').venue_id ?? '');
    const outside = commanderRoutes().filter((route) => !(route in PAGE_HEADERS));
    outside.sort((a, b) => Number(SESSION_ROUTES.has(a)) - Number(SESSION_ROUTES.has(b)));
    // These loads must never write: any non-GET API call is aborted.
    await page.route('**/api/**', (request) => (request.request().method() === 'GET' ? request.continue() : request.abort()));
    let outsideVisited = 0;
    for (const route of outside) {
      if (ONLY && !ONLY.test(route)) continue;
      const path = route
        .replace('[code]', 'CMD-PROBE-00000000')
        .replace('[tableNumber]', '1')
        .replace('[id]', route.startsWith('/commander/tournaments/') && ids.tournamentId ? ids.tournamentId : SENTINEL_UUID)
        + (route.includes('[tableNumber]') ? `?venue=${encodeURIComponent(String(venueId))}` : '');
      const device = isDeviceOutput(route);
      await test.step(`${path} (global header${device ? ', device output' : ''})`, async () => {
        for (const width of [390, 1440]) {
          errors = [];
          await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
          await page.goto(path, { waitUntil: 'domcontentloaded' });
          const where = `${path} at ${width}`;
          await page.waitForTimeout(1000);
          await waitForContent(page, where, info);
          const bar = page.locator('[data-cobalt-global-header]');
          const navigation = bar.locator('button[aria-label="Open Menu"]');
          if (device) {
            // A device output: no navigation bar (the brand strip at most).
            await expect.soft(navigation, `${where}: device output carries no navigation bar`).toHaveCount(0);
            expect.soft(await bar.count(), `${where}: at most the brand strip`).toBeLessThanOrEqual(1);
          } else {
            await expect.soft(bar, `${where}: exactly one Smarter.Poker global header`).toHaveCount(1, { timeout: 15_000 });
            await expect.soft(bar.first(), `${where}: global header visible`).toBeVisible();
            await expect.soft(navigation, `${where}: the global header has its menu`).toHaveCount(1);
          }
          await expect.soft(page.getByText(/Application error/i), `${where}: Next.js application error`).toHaveCount(0);
          expect.soft(errors, `${where}: uncaught page errors`).toEqual([]);
          await page.screenshot({ path: shotFile(`${path}-global-${width}`) });
        }
        outsideVisited += 1;
      });
    }
    await page.unroute('**/api/**');
    if (!ONLY) expect(outsideVisited, 'every Commander route outside the registry was visited').toBe(outside.length);

    info.annotations.push({ type: 'visited', description: String(visited) });
    const failures = info.errors.map((e) => {
      const lines = String(e.message || '').replace(/\u001b\[[0-9;]*m/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
      const received = lines.find((l) => /^Received/.test(l));
      return [lines[0], received].filter(Boolean).join(' ');
    }).filter(Boolean);
    if (failures.length) console.log(`[staff-headers] FAILURES (${failures.length}): ${failures.join(' || ')}`);
    const skippedNotes = info.annotations
      .filter((a) => a.type === 'excluded' || a.type === 'skipped')
      .map((a) => `${a.type} ${a.description}`)
      .join('; ');
    console.log(
      `[staff-headers] visited ${visited} of ${totalTarget} staff routes (${unlockedVisited} unlocked headers + ${gatedVisited} PIN/admin-gated verified)`
      + `; plus ${outsideVisited} of ${outside.length} Commander routes outside the registry (global header at 390 and 1440)`
      + `; gate breakdown: ${staffPinGateCount} staff PIN gate, ${adminPinGateCount} admin PIN gate, ${gatedUnlockedCount} unlocked header`
      + (skippedNotes ? `; ${skippedNotes}` : '')
    );
    if (!ONLY) {
      if (FAKE) expect(visited, 'too few staff routes were visited in fake-session mode').toBeGreaterThan(60);
      else expect(visited, `expected all ${totalTarget} staff routes (>= ${MIN_VISITED}) to be visited`).toBeGreaterThanOrEqual(Math.max(MIN_VISITED, totalTarget));
    }
  });
});
