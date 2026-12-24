/**
 * E2E — Commander PIN gate (Phase 3.6)
 *
 * Smoke spec only. Confirms:
 *  1. /commander/admin without a PIN session returns either a 401 or
 *     redirects to a login surface (NOT bare HTML — that was the
 *     pre-3.6 client-side gate's bug).
 *  2. /api/admin/pin-verify with no body returns 400.
 *
 * Real PIN flow requires a seeded admin row in commander_admin_pins
 * which we don't carry into CI. That's covered by the manual smoke
 * checklist in commander-extraction-design.md §Auth strategy.
 */
import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

test.describe('Commander PIN gate (server-side)', () => {
  test('GET /commander/admin without session is gated', async ({ page }) => {
    const res = await page.goto('/commander/admin', { waitUntil: 'domcontentloaded' });
    // Acceptable: 200 with a login form, 302/307/308 redirect, or 401.
    // Unacceptable: 200 returning the underlying admin HTML (pre-3.6 bug).
    expect(res).not.toBeNull();
    const status = res!.status();
    expect([200, 302, 307, 308, 401, 403]).toContain(status);

    if (status === 200) {
      const html = await page.content();
      // Must NOT leak protected admin content. The pre-3.6 page had
      // unique strings like "Tournament Director Dashboard" or
      // "Manage Members"; those should not be present without a PIN.
      expect(html).not.toMatch(/Tournament Director Dashboard/i);
      expect(html).not.toMatch(/Manage Members/i);
    }
  });

  test('POST /api/admin/pin-verify with no body returns 400', async ({ request }) => {
    const res = await request.post('/api/admin/pin-verify', {
      data: {},
      failOnStatusCode: false,
    });
    expect([400, 401, 422]).toContain(res.status());
  });
});

async function setupStaffFixture(
  page: import('@playwright/test').Page,
  baseURL: string | undefined,
  opts: { role?: string; cachedGate?: 'on' | 'off' | null; serverGateEnabled?: boolean } = {},
) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  const { role = 'owner', cachedGate = 'off', serverGateEnabled = false } = opts;

  await page.context().routeWebSocket('**/*', (socket) => socket.close());
  await page.addInitScript(({ role: r, cachedGate: g }) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'pin-flash-fixture',
      role: r,
      venue_id: 990001,
      venue_name: 'Club JAQK QA',
      display_name: 'QA Owner',
      auth_type: 'pin',
      pin_verified: true,
      sig: 'local-fixture-sig',
      session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({
      venue_id: 990001,
      tier: 'club',
      status: 'active',
      created_at: new Date(now).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify({
      id: 990001,
      name: 'Club JAQK QA',
      timezone: 'America/Chicago',
    }));
    if (g === null) localStorage.removeItem('commander_security_gate');
    else localStorage.setItem('commander_security_gate', g);

    // Observe every DOM insertion from document start so even a single-frame
    // flash of `.cmd-pin-gate-overlay` is caught deterministically.
    (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount = 0;
    const recordIfGate = (node: Node) => {
      if (!(node instanceof Element)) return;
      if (node.matches('.cmd-pin-gate-overlay') || node.querySelector('.cmd-pin-gate-overlay')) {
        (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount += 1;
      }
    };
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const added of Array.from(m.addedNodes)) recordIfGate(added);
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    if (document.querySelector('.cmd-pin-gate-overlay')) {
      (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount += 1;
    }
  }, { role, cachedGate });

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const apiPath = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (apiPath === '/settings') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_id: 990001,
              room_open: true,
              security_gate_enabled: serverGateEnabled,
              venue_profile: { id: 990001, name: 'Club JAQK QA', timezone: 'America/Chicago' },
            },
          },
        });
      }
      if (apiPath === '/tables') return route.fulfill({ headers, json: { success: true, data: { tables: [] } } });
      if (apiPath === '/staff') return route.fulfill({ headers, json: { success: true, data: { staff: [] } } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
}

test.describe('Commander PIN gate — zero flash when Security Gate is off', () => {
  test('SSR HTML never contains the PIN gate overlay on Commander pages', async ({ request }) => {
    for (const route of ['/commander/dashboard', '/commander/tables', '/commander/settings', '/commander/reports']) {
      const res = await request.get(route);
      expect(res.status(), route).toBe(200);
      const html = await res.text();
      expect(html, `${route} SSR HTML must not render cmd-pin-gate-overlay element`).not.toContain('class="cmd-pin-gate-overlay"');
      expect(html, `${route} SSR HTML must not render Access Restricted`).not.toContain('Access Restricted');
      expect(html, `${route} SSR HTML must not render Enter An Authorized PIN`).not.toContain('Enter An Authorized PIN');
    }
  });

  test('navigating across Commander pages with Security Gate off never inserts the PIN gate overlay', async ({ page, baseURL }) => {
    await setupStaffFixture(page, baseURL, { role: 'owner', cachedGate: 'off', serverGateEnabled: false });
    for (const route of [
      '/commander/dashboard',
      '/commander/tables',
      '/commander/settings',
      '/commander/reports',
      '/commander/staff',
      '/commander/close-day',
    ]) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await expect(page.locator(route === '/commander/dashboard' ? '[data-cobalt-page-header]' : '.cmd-sd-header').first(), `${route}: page rendered`).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.cmd-pin-gate-overlay'), `${route}: no overlay visible`).toHaveCount(0);
      const flashes = await page.evaluate(() => (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount);
      expect(flashes, `${route}: PIN gate overlay must NEVER flash in DOM when Security Gate is off`).toBe(0);
    }

    // Also verify client-side SPA transitions (CommanderLayout unmount/remount without full reload)
    for (const spaRoute of ['/commander/dashboard', '/commander/settings', '/commander/reports', '/commander/tables']) {
      await page.evaluate(async (dest) => {
        const w = window as unknown as { next?: { router?: { push: (u: string) => Promise<boolean> } } };
        if (w.next?.router?.push) await w.next.router.push(dest);
      }, spaRoute);
      await page.waitForURL((u) => u.pathname === spaRoute, { timeout: 10_000 });
      await expect(page.locator(spaRoute === '/commander/dashboard' ? '[data-cobalt-page-header]' : '.cmd-sd-header').first(), `SPA ${spaRoute}: page rendered`).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.cmd-pin-gate-overlay'), `SPA ${spaRoute}: no overlay`).toHaveCount(0);
    }
    const spaFlashes = await page.evaluate(() => (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount);
    expect(spaFlashes, 'Client-side SPA navigation must NEVER flash PIN gate overlay when Security Gate is off').toBe(0);
  });

  test('uncached device going directly to a sensitive route with server security_gate_enabled=false never flashes PIN gate', async ({ page, baseURL }) => {
    await setupStaffFixture(page, baseURL, { role: 'owner', cachedGate: null, serverGateEnabled: false });
    await page.goto('/commander/settings', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.cmd-sd-header').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.cmd-pin-gate-overlay')).toHaveCount(0);
    const flashes = await page.evaluate(() => (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount);
    expect(flashes, 'Uncached sensitive page with security_gate_enabled=false must never flash PIN gate').toBe(0);
    const cached = await page.evaluate(() => localStorage.getItem('commander_security_gate'));
    expect(cached).toBe('off');
  });

  test('Security Gate ON still blocks sensitive pages while non-sensitive pages never flash', async ({ page, baseURL }) => {
    await setupStaffFixture(page, baseURL, { role: 'owner', cachedGate: 'on', serverGateEnabled: true });
    await page.goto('/commander/tables', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.cmd-sd-header').first()).toBeVisible({ timeout: 15_000 });
    const tableFlashes = await page.evaluate(() => (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount);
    expect(tableFlashes, 'Non-sensitive page must never flash PIN gate even when Security Gate is ON').toBe(0);

    await page.goto('/commander/settings', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.cmd-pin-gate-overlay')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.cmd-pin-gate-title')).toHaveText('Access Restricted');
  });

  test('unauthorized role stays blocked on sensitive pages even when Security Gate is off', async ({ page, baseURL }) => {
    await setupStaffFixture(page, baseURL, { role: 'dealer', cachedGate: 'off', serverGateEnabled: false });
    await page.goto('/commander/settings', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.cmd-pin-gate-overlay')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.cmd-pin-gate-title')).toHaveText('Access Restricted');
  });

  test('Club-tier dashboard never flashes Upgrade Required locks while session validates', async ({ page, baseURL }) => {
    await setupStaffFixture(page, baseURL, { role: 'owner', cachedGate: 'off', serverGateEnabled: false });
    await page.addInitScript(() => {
      (window as unknown as { __upgradeLockFlashCount: number }).__upgradeLockFlashCount = 0;
      const checkNode = (node: Node) => {
        if (!(node instanceof Element)) return;
        const hits = node.matches('[aria-label*="(Upgrade Required)"]')
          ? 1
          : node.querySelectorAll('[aria-label*="(Upgrade Required)"]').length;
        if (hits > 0) (window as unknown as { __upgradeLockFlashCount: number }).__upgradeLockFlashCount += hits;
      };
      new MutationObserver((muts) => {
        for (const m of muts) for (const n of Array.from(m.addedNodes)) checkNode(n);
      }).observe(document.documentElement, { childList: true, subtree: true });
    });
    await page.goto('/commander/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-cobalt-dashboard]')).toBeVisible({ timeout: 15_000 });
    const lockFlashes = await page.evaluate(() => (window as unknown as { __upgradeLockFlashCount: number }).__upgradeLockFlashCount);
    expect(lockFlashes, 'Club-tier dashboard must never flash Upgrade Required locks').toBe(0);
  });

  test('Settings page never flashes Security Gate switch ON when saved OFF', async ({ page, baseURL }) => {
    await setupStaffFixture(page, baseURL, { role: 'owner', cachedGate: 'off', serverGateEnabled: false });
    await page.addInitScript(() => {
      (window as unknown as { __gateSwitchOnFlash: number }).__gateSwitchOnFlash = 0;
      const inspect = () => {
        const sw = document.querySelector('[role="switch"][aria-label="Require PIN For Sensitive Pages"]');
        if (sw && sw.getAttribute('aria-checked') === 'true') {
          (window as unknown as { __gateSwitchOnFlash: number }).__gateSwitchOnFlash += 1;
        }
      };
      new MutationObserver(inspect).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    });
    await page.goto('/commander/settings#security', { waitUntil: 'domcontentloaded' });
    const toggle = page.getByRole('switch', { name: 'Require PIN For Sensitive Pages' });
    await expect(toggle).toBeVisible({ timeout: 15_000 });
    await expect(toggle).not.toBeChecked();
    const flashedOn = await page.evaluate(() => (window as unknown as { __gateSwitchOnFlash: number }).__gateSwitchOnFlash);
    expect(flashedOn, 'Settings Security Gate switch must never flash ON before server settings load').toBe(0);
  });

  test('logged-out visitor redirects to /commander/login without dead-end PIN gate while /commander/install stays accessible', async ({ page }) => {
    await page.context().routeWebSocket('**/*', (socket) => socket.close());
    await page.addInitScript(() => {
      localStorage.clear();
      // Keep /commander/login on localhost instead of hopping to smarter.poker?bridge=1
      sessionStorage.setItem('commander_auto_bridge_ts', String(Date.now()));
      (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount = 0;
      new MutationObserver((muts) => {
        for (const m of muts) {
          for (const n of Array.from(m.addedNodes)) {
            if (n instanceof Element && (n.matches('.cmd-pin-gate-overlay') || n.querySelector('.cmd-pin-gate-overlay'))) {
              (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount += 1;
            }
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    });

    await page.goto('/commander/install', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.cmd-sd-header').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.cmd-pin-gate-overlay')).toHaveCount(0);

    await page.goto('/commander/tables', { waitUntil: 'domcontentloaded' });
    await page.waitForURL((u) => u.pathname === '/commander/login', { timeout: 15_000 });
    await expect(page.locator('.cmd-pin-gate-overlay')).toHaveCount(0);
    const flashes = await page.evaluate(() => (window as unknown as { __pinGateFlashCount: number }).__pinGateFlashCount);
    expect(flashes, 'Logged-out staff route must redirect to login without flashing dead-end PIN modal').toBe(0);
    const returnUrl = await page.evaluate(() => sessionStorage.getItem('commander_return_url'));
    expect(returnUrl).toBe('/commander/tables');
  });

  test('Lobby and Kiosk SSR HTML never flash premature zero/unpaired UI, and High-Contrast boots pre-paint', async ({ request, page }) => {
    const lobbyHtml = await (await request.get('/commander/lobby')).text();
    expect(lobbyHtml).not.toContain('0 Tables Running');
    expect(lobbyHtml).not.toContain('No High Hand Posted Yet Today');
    expect(lobbyHtml).not.toContain('No One Waiting');

    const kioskHtml = await (await request.get('/commander/kiosk')).text();
    expect(kioskHtml).not.toContain('Tap An Option To Get Started');

    await page.addInitScript(() => {
      localStorage.setItem('cmd_high_contrast', '1');
    });
    await page.goto('/commander/install', { waitUntil: 'domcontentloaded' });
    const contrast = await page.evaluate(() => document.documentElement.dataset.sdContrast);
    expect(contrast).toBe('high');
  });
});
