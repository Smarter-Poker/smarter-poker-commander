/**
 * Login bridge - end-to-end, in a real browser.
 *
 * Covers what the 2026-09-03 outage looked like to a human:
 *   - the login page renders and its JavaScript actually runs (the hub-origin
 *     proxy used to spin forever because its chunks 404'd)
 *   - "Continue As Smarter.Poker" is a live button on the commander origin and
 *     hops to the hub bridge (?bridge=1) when nothing is signed in
 *   - a stale SSO link fails loudly with "Sign In Manually", not a spinner
 *   - ?expired=1 with no session shows the form, not an exception
 *   - a wrong password produces a login error and NOT a ReferenceError
 *   - [signed-in, when PLAYWRIGHT_TEST_EMAIL/PASSWORD are set] the full
 *     password -> check-subscription -> dashboard flow lands on the dashboard
 *     with no "Session Is Not Valid" banner, and a hand-tampered staff session
 *     self-heals on reload instead of bouncing to login.
 *   - [signed-in] THE HOP USERS ACTUALLY TAKE: already signed in on
 *     smarter.poker, nothing on commander.smarter.poker, press "Continue As
 *     Smarter.Poker" - and land on the commander dashboard without ever
 *     typing a password. That is the path that was broken on 2026-09-03.
 *   - both signed-in paths show the authenticated venue's actual name and
 *     finish loading its personalized Waitlist desk raster.
 *
 * Runs in three browsers (playwright.config.ts): desktop Chromium, desktop
 * WebKit and an iPhone-sized mobile Safari, because the first report of the
 * outage said "issues with mobile" and Safari partitions storage differently.
 *
 * Base URL: PLAYWRIGHT_BASE_URL (CI points it at production; locally it is the
 * dev server on :3001). The hub origin is PLAYWRIGHT_HUB_ORIGIN
 * (default https://smarter.poker).
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { EMAIL, HAVE_PROBE_SECRETS, passwordGrant } from './probeSession';

const HUB = process.env.PLAYWRIGHT_HUB_ORIGIN || 'https://smarter.poker';

// Video is a worker fixture, so Playwright cannot override it inside describe.
// Only these deterministic entry checks run without the optional ffmpeg bundle;
// a run holding the probe's credentials records no video at all (playwright.config.ts).
const entryTest = test.extend({ video: 'off' });

// What the login form is given instead of the probe's password. The real one
// goes from Node to Supabase Auth and never enters a page (see
// answerPasswordFormFromNode), so no recording, report or call log can hold it.
const TYPED_IN_FORM = 'the-real-password-never-enters-a-page';

/**
 * The form's own password request, answered with the session Node was granted
 * for the real password. Everything the form does is still the product's: it
 * sends what was typed, and it completes the login from Supabase's answer.
 */
async function answerPasswordFormFromNode(page: Page): Promise<{ email?: string; password?: string }[]> {
  const session = await passwordGrant();
  const sent: { email?: string; password?: string }[] = [];
  await page.route((url) => url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password', (route) => {
    const request = route.request();
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    sent.push(request.postDataJSON());
    return route.fulfill({ status: 200, headers, json: session });
  });
  return sent;
}

function collectReferenceErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => { if (err.name === 'ReferenceError') errors.push(err.message); });
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /is not defined/.test(msg.text())) errors.push(msg.text());
  });
  return errors;
}

type DashboardSettings = {
  success?: boolean;
  venueProfile?: { id?: string | number; name?: string };
};

function observeDashboardSettings(page: Page): Promise<DashboardSettings | null> {
  // Install before the login action; observe the page's existing guarded GET.
  // Attach the catch immediately so an earlier auth failure cannot leave an
  // unhandled response-wait rejection during page teardown.
  return page.waitForResponse(response => (
    response.request().method() === 'GET'
    && response.status() === 200
    && new URL(response.url()).pathname === '/api/commander/settings'
  ), { timeout: 45_000 }).then(async response => {
    const body = await response.json();
    return { success: body?.success, venueProfile: body?.data?.venue_profile };
  }).catch(() => null);
}

async function expectAuthenticatedVenueDashboard(page: Page, observed: Promise<DashboardSettings | null>) {
  const settings = await observed;
  expect(settings?.success, 'the dashboard must receive its successful authenticated settings response').toBe(true);
  const profile = settings?.venueProfile;
  const venueId = await page.evaluate(() => (
    JSON.parse(localStorage.getItem('commander_staff') || 'null')?.venue_id ?? null
  ));
  expect(venueId, 'the signed-in probe must have an active venue').not.toBeNull();
  expect(String(profile?.id), 'the settings profile must belong to the current signed-in venue').toBe(String(venueId));
  expect(typeof profile?.name, 'settings must provide the actual venue name').toBe('string');
  const venueName = profile!.name!.trim();
  expect(venueName.length, 'the probe venue must have a nonempty name').toBeGreaterThan(0);
  await expect(page.locator('[data-cobalt-page-header] h1')).toHaveText(venueName);

  const artwork = page.locator('[data-room-card="waitlist"] picture[data-venue-desk-artwork="personalized"] img');
  await expect(artwork).toHaveAttribute('src', /^blob:/, { timeout: 15_000 });
  await expect.poll(() => artwork.evaluate(element => {
    const image = element as HTMLImageElement;
    return image.complete && image.naturalWidth === 960 && image.currentSrc.startsWith('blob:');
  }), { timeout: 15_000, message: 'the personalized Waitlist desk raster must actually load' }).toBe(true);
}

test.describe('login page (signed out)', () => {
  test('renders and runs its JavaScript', async ({ page }) => {
    const refErrors = collectReferenceErrors(page);
    const failedChunks: string[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/_next/static/') && res.status() >= 400) failedChunks.push(`${res.status()} ${res.url()}`);
    });

    await page.goto('/commander/login');
    // Hydration proof: the SSO button is rendered by React, not by static HTML.
    await expect(page.getByRole('button', { name: /continue as/i })).toBeVisible({ timeout: 15_000 });
    expect(failedChunks, 'every Next.js chunk must load').toEqual([]);
    expect(refErrors).toEqual([]);
  });

  test('signed out on the commander origin, the page bridges through the hub by itself (no loop)', async ({ page, baseURL }) => {
    const isHubOrigin = new URL(baseURL!).origin === new URL(HUB).origin;
    await page.goto('/commander/login');
    if (!isHubOrigin) {
      // 2026-11-27: no local session => the page takes the hub hop itself...
      await page.waitForURL((u) => u.origin === new URL(HUB).origin && u.searchParams.get('bridge') === '1', { timeout: 20_000 });
    }
    // ...and with no hub session either, the form is shown (no loop, no spinner).
    const btn = page.getByRole('button', { name: /continue as/i });
    await expect(btn).toBeVisible({ timeout: 20_000 });
    await expect(btn).toBeEnabled();
    await btn.click();
    await expect(page.getByText(/not signed in to smarter\.poker/i)).toBeVisible({ timeout: 15_000 });
  });

  test('a stale SSO link fails loudly, not with a spinner', async ({ page }) => {
    await page.goto(`/auth/sso?token=${'0'.repeat(64)}&uid=00000000-0000-0000-0000-000000000000`);
    await expect(page.getByText(/sign-in failed/i)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('link', { name: /sign in manually/i })).toBeVisible();
  });

  test('?expired=1 without a session shows the form with a clear message', async ({ page, baseURL }) => {
    const refErrors = collectReferenceErrors(page);
    await page.goto('/commander/login?expired=1');
    // Decide by the origin under test, not page.url(): the hop can already
    // have happened by the time goto() resolves.
    if (new URL(baseURL!).origin !== new URL(HUB).origin) {
      // No local session: the hub hop runs first (2026-11-27); signed out
      // there too, the form is what remains.
      await page.waitForURL((u) => u.origin === new URL(HUB).origin && u.searchParams.get('bridge') === '1', { timeout: 20_000 });
      await expect(page.getByRole('button', { name: /continue as/i })).toBeVisible({ timeout: 20_000 });
    } else {
      await expect(page.getByText(/session has expired/i)).toBeVisible({ timeout: 20_000 });
    }
    expect(refErrors).toEqual([]);
  });

  test('a wrong password yields a login error, never a ReferenceError', async ({ page }) => {
    const refErrors = collectReferenceErrors(page);
    await page.goto('/commander/login');
    await expect(page.getByRole('button', { name: /continue as/i })).toBeVisible({ timeout: 15_000 });
    await page.locator('input[type="email"]').fill('probe-nobody@smarter.poker');
    await page.locator('input[type="password"]').fill('definitely-not-the-password');
    await page.getByRole('button', { name: /^sign in$/i }).click();
    // Any visible error text is fine; what must NOT appear is the outage.
    const err = page.locator('text=/invalid|credentials|failed|could not/i').first();
    await expect(err).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/is not defined/i)).toHaveCount(0);
    expect(refErrors).toEqual([]);
  });
});

entryTest.describe('SSO recovery from a rejected one-time link', () => {
  entryTest.use({ serviceWorkers: 'block' });
  // These responses are deliberately local fixtures. The existing signed-in
  // tests below exercise real ticket issuance and redemption; these cases
  // prove the recovery action remains usable without retrying an old ticket
  // or forwarding it to the next page in the URL or Referer header.
  for (const failure of [
    { name: 'expired', message: 'SSO Token Expired. Please Sign In Again.' },
    { name: 'already used', message: 'SSO Token Already Used' },
  ]) {
    entryTest(`${failure.name} ticket offers a fresh Hub handoff without forwarding the rejected ticket`, async ({ page }) => {
      const refErrors = collectReferenceErrors(page);
      const rejectedToken = 'a'.repeat(64);
      const rejectedUser = '00000000-0000-0000-0000-000000000000';
      const exchangeRequests: { method: string; body: unknown }[] = [];
      await page.route('**/api/auth/sso-exchange', async (route) => {
        const request = route.request();
        exchangeRequests.push({ method: request.method(), body: request.postDataJSON() });
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: failure.message }),
        });
      });

      const recoveryUrl = new URL('/commander/login?bridge=1', HUB).href;
      await page.route(recoveryUrl, (route) => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html lang="en"><body><main>Fresh Sign-In Handoff</main></body></html>',
      }));

      await page.goto(`/auth/sso?token=${rejectedToken}&uid=${rejectedUser}`);
      await expect(page.getByText(/sign-in failed/i)).toBeVisible();
      await expect(page.getByText(failure.message, { exact: true })).toBeVisible();

      const recovery = page.getByRole('link', { name: 'Continue As Smarter.Poker', exact: true });
      await expect(recovery).toBeVisible();
      await expect(recovery).toHaveAttribute('href', recoveryUrl);
      await expect(recovery).toHaveAttribute('referrerpolicy', 'no-referrer');
      await expect(page.getByRole('link', { name: /sign in manually/i })).toHaveAttribute('href', '/commander/login');
      await expect(page.locator('body')).not.toContainText(rejectedToken);
      await expect(page.locator('body')).not.toContainText(rejectedUser);
      expect(exchangeRequests.length).toBeGreaterThan(0);
      for (const request of exchangeRequests) {
        expect(request).toEqual({ method: 'POST', body: { token: rejectedToken, uid: rejectedUser } });
      }

      const exchangeCount = exchangeRequests.length;
      const navigation = page.waitForRequest((request) => request.isNavigationRequest() && request.url() === recoveryUrl);
      await recovery.click();
      const request = await navigation;
      await expect(page).toHaveURL(recoveryUrl);
      expect(request.headers().referer).toBeUndefined();
      expect(new URL(request.url()).searchParams.toString()).toBe('bridge=1');
      expect(exchangeRequests).toHaveLength(exchangeCount);
      expect(refErrors).toEqual([]);
    });
  }
});

entryTest.describe('entry dialogs on a short screen', () => {
  entryTest.use({ viewport: { width: 844, height: 390 }, serviceWorkers: 'block' });

  async function expectReachable(control: Locator, minimumSize = 0) {
    await expect(control).toBeVisible();
    const target = await control.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      return {
        inViewport: bounds.top >= 0 && bounds.left >= 0 && bounds.bottom <= innerHeight && bounds.right <= innerWidth,
        receivesPointer: hit === element || (hit !== null && element.contains(hit)),
        width: bounds.width,
        height: bounds.height,
      };
    });
    expect(target.inViewport, 'the whole control must fit inside the short viewport').toBe(true);
    expect(target.receivesPointer, 'the site header must not intercept the dialog control').toBe(true);
    expect(target.width).toBeGreaterThanOrEqual(minimumSize);
    expect(target.height).toBeGreaterThanOrEqual(minimumSize);
  }

  for (const entry of [
    { launcher: 'Forgot Password', dialog: 'Reset Password', action: 'Send Reset Link', pin: false },
    { launcher: 'Staff Quick-PIN Login', dialog: 'Staff Quick-PIN Login', action: 'Unlock Terminal', pin: true },
  ]) {
    entryTest(`${entry.dialog} keeps Close reachable while its lower controls scroll`, async ({ page }) => {
      const refErrors = collectReferenceErrors(page);
      const submissions: { method: string; path: string }[] = [];
      // Preserve the existing loop breaker so a fresh signed-out context can
      // inspect its local form. Never seed a platform or staff session.
      await page.addInitScript(() => sessionStorage.setItem('commander_auto_bridge_ts', String(Date.now())));
      await page.route('**/*', (route) => {
        const request = route.request();
        if (!['GET', 'HEAD'].includes(request.method())) {
          submissions.push({ method: request.method(), path: new URL(request.url()).pathname });
          return route.abort();
        }
        return route.continue();
      });

      await page.goto('/commander/login');
      const launcher = page.getByRole('button', { name: entry.launcher, exact: true });
      await expect(launcher).toBeVisible({ timeout: 15_000 });
      await launcher.click();
      const dialog = page.getByRole('dialog', { name: entry.dialog, exact: true });
      const close = dialog.getByRole('button', { name: 'Close Modal', exact: true });
      // Check before Playwright can auto-scroll a clipped Close into view.
      await expectReachable(close, 44);

      if (entry.pin) {
        await dialog.getByRole('button', { name: '1', exact: true }).click();
        await expect(dialog.getByLabel('Staff PIN', { exact: true })).toHaveValue('1');
        await dialog.getByRole('button', { name: 'Clear', exact: true }).click();
        await expect(dialog.getByLabel('Staff PIN', { exact: true })).toHaveValue('');
      }

      const lowerAction = dialog.getByRole('button', { name: entry.action, exact: true });
      await lowerAction.scrollIntoViewIfNeeded();
      await expectReachable(lowerAction);
      if (entry.pin) {
        const bodyScrolled = await lowerAction.evaluate((element) => {
          for (let parent = element.parentElement; parent && parent.getAttribute('role') !== 'dialog'; parent = parent.parentElement) {
            if (parent.scrollHeight > parent.clientHeight && parent.scrollTop > 0 && /auto|scroll/.test(getComputedStyle(parent).overflowY)) return true;
          }
          return false;
        });
        expect(bodyScrolled, 'the long PIN form must scroll inside its viewport-bounded card').toBe(true);
      }
      await expectReachable(close, 44);
      await close.click();
      await expect(dialog).toBeHidden();

      await launcher.click();
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      expect(submissions, 'opening, scrolling and closing a dialog must not submit authentication').toEqual([]);
      expect(refErrors).toEqual([]);
    });
  }
});

test.describe('signed-in flow', () => {
  test.skip(!HAVE_PROBE_SECRETS, 'PLAYWRIGHT_TEST_EMAIL / PLAYWRIGHT_TEST_PASSWORD not set');

  /* Every test in here waits on a real navigation, and two of them ask for a
     budget the suite would not let them have. playwright.config.ts caps a test
     at 30_000ms; the cross-origin hop below asks `waitForURL(..., 45_000)` and
     the password path asks 30_000 - so neither wait could ever reach its own
     limit, and the test died at the cap first. The hop's failure read as
     "Test timeout of 30000ms exceeded" every time, which says nothing about
     the hop.

     These are the only tests here that cross an origin boundary three times
     (commander -> hub ?bridge=1 -> one-time SSO token -> /auth/sso -> the
     dashboard), on top of a password grant and two page loads, so the cap is
     what is wrong, not the waits. This gives them the budget they declare;
     every assertion is unchanged. If the hop still does not land inside 45
     seconds after this, that is the product, and the failure will finally say
     so. */
  test.describe.configure({ timeout: 90_000 });

  test('password login lands on the dashboard with no session banner, and a tampered staff session self-heals', async ({ page }) => {
    const refErrors = collectReferenceErrors(page);
    await page.goto('/commander/login');
    await expect(page.getByRole('button', { name: /continue as/i })).toBeVisible({ timeout: 15_000 });
    const sent = await answerPasswordFormFromNode(page);
    await page.locator('input[type="email"]').fill(EMAIL!);
    await page.locator('input[type="password"]').fill(TYPED_IN_FORM);
    const settings = observeDashboardSettings(page);
    await page.getByRole('button', { name: /^sign in$/i }).click();

    await page.waitForURL(/\/commander\/dashboard/, { timeout: 30_000 });
    expect(sent.length, 'the form must ask Supabase Auth').toBeGreaterThan(0);
    for (const body of sent) expect(body).toMatchObject({ email: EMAIL, password: TYPED_IN_FORM });
    await expect(page.getByText(/your session is not valid/i)).toHaveCount(0);
    expect(refErrors).toEqual([]);

    const staff = await page.evaluate(() => JSON.parse(localStorage.getItem('commander_staff') || 'null'));
    expect(staff?.sig, 'staff session must be server-signed').toBeTruthy();
    expect(staff?.session_ts).toBeTruthy();
    await expectAuthenticatedVenueDashboard(page, settings);

    // Break the signature the way the old club switcher did, then reload.
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('commander_staff') || '{}');
      s.sig = 'tampered';
      localStorage.setItem('commander_staff', JSON.stringify(s));
    });
    await page.reload();
    await expect(page).toHaveURL(/\/commander\/dashboard/, { timeout: 30_000 });
    // Give the mount-time refresh a moment, then assert it re-minted.
    await expect.poll(async () => {
      const s = await page.evaluate(() => JSON.parse(localStorage.getItem('commander_staff') || '{}'));
      return s.sig;
    }, { timeout: 20_000 }).not.toBe('tampered');
    await expect(page.getByText(/your session is not valid/i)).toHaveCount(0);
    expect(page.url()).not.toContain('/commander/login');
  });

  test('signed in on the hub, opening the commander origin reaches the dashboard with no password and no click', async ({ page, baseURL }) => {
    const refErrors = collectReferenceErrors(page);
    const commanderOrigin = new URL(baseURL!).origin;
    test.skip(commanderOrigin === new URL(HUB).origin, 'the hop only exists between two origins');

    // 1. Be signed in on smarter.poker, and ONLY there.
    const session = await passwordGrant();
    await page.goto(`${HUB}/commander/login?probe=1`);
    await page.evaluate((s) => {
      localStorage.setItem('smarter-poker-auth', JSON.stringify(s));
      localStorage.removeItem('commander_staff');
    }, session);

    // 2. Arrive on the commander origin with nothing, the way a bookmark or
    //    the hub card's fallback does. Since 2026-11-27 the login page takes
    //    the hub hop itself: hub bridge (?bridge=1) -> one-time SSO token ->
    //    /auth/sso on the commander origin -> dashboard. No form, no click,
    //    no password.
    let typedPassword = false;
    page.on('request', (req) => {
      if (req.method() === 'POST' && /grant_type=password/.test(req.url())) typedPassword = true;
    });
    const settings = observeDashboardSettings(page);
    await page.goto('/commander/login');
    await page.waitForURL((u) => u.origin === commanderOrigin && /\/commander\/dashboard/.test(u.pathname), { timeout: 45_000 });

    expect(typedPassword, 'the hop must never fall back to a password grant').toBe(false);
    await expect(page.getByText(/your session is not valid/i)).toHaveCount(0);
    await expect(page.getByText(/sign-in failed/i)).toHaveCount(0);
    const staff = await page.evaluate(() => JSON.parse(localStorage.getItem('commander_staff') || 'null'));
    expect(staff?.sig, 'the commander origin must now hold a server-signed staff session').toBeTruthy();
    const copied = await page.evaluate(() => !!localStorage.getItem('smarter-poker-auth'));
    expect(copied, 'the platform session must have been copied to the commander origin').toBe(true);
    await expectAuthenticatedVenueDashboard(page, settings);
    expect(refErrors).toEqual([]);
  });
});
