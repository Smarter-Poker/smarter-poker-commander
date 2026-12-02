/**
 * Club Commander — Full Lifecycle Playwright E2E Spec
 *
 * Deterministic smoke and contract verification suite targeting BASE_URL
 * (default http://127.0.0.1:3198):
 *  1. Public & Kiosk route rendering without uncaught page errors, React
 *     hydration mismatches, failed static chunks, or console crashes.
 *  2. Public API contract & zero-PII checks (/api/health,
 *     /api/commander/public/embed-feed, /api/commander/public/venue-live-snapshot).
 *  3. Accessibility & 390px mobile touch-target smoke checks on
 *     /commander/login, /commander/displays/embed, and display/kiosk surfaces.
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

const BASE_URL = (
  process.env.BASE_URL ||
  process.env.PLAYWRIGHT_BASE_URL ||
  'http://127.0.0.1:3198'
).replace(/\/+$/, '');

const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;

const PUBLIC_AND_KIOSK_ROUTES = [
  '/commander/login',
  '/commander/lobby',
  '/commander/kiosk',
  '/commander/displays/embed',
  '/commander/displays/cashier-customer',
] as const;

const HYDRATION_ERROR_RE =
  /hydration|did not match|text content does not match|hydrating|minified react error #(?:418|423|425)/i;

const CONSOLE_CRASH_RE =
  /uncaught\s+(?:typeerror|referenceerror|syntaxerror|rangeerror)|is not defined|cannot read propert|chunkloaderror/i;

/**
 * Keys that must NEVER appear in public read-only Commander API payloads.
 * Enforces strict zero-PII guarantees on public embeds and live snapshots.
 */
const FORBIDDEN_PII_KEYS = new Set([
  'email',
  'player_email',
  'user_email',
  'phone',
  'phone_number',
  'player_phone',
  'mobile',
  'mobile_phone',
  'sms_number',
  'dob',
  'date_of_birth',
  'birth_date',
  'birthdate',
  'ssn',
  'tax_id',
  'tin',
  'drivers_license',
  'license_number',
  'id_number',
  'member_number',
  'membership_number',
  'barcode_id',
  'last_name',
  'player_last_name',
  'street_address',
  'home_address',
  'staff_token',
  'access_token',
  'refresh_token',
  'session_token',
  'password',
  'password_hash',
  'pin_hash',
  'pin_code',
  'secret',
  'sig',
]);

const EMAIL_VALUE_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;

interface RuntimeDiagnostics {
  pageErrors: string[];
  hydrationErrors: string[];
  consoleCrashes: string[];
  failedChunks: string[];
}

function collectRuntimeDiagnostics(page: Page): RuntimeDiagnostics {
  const diagnostics: RuntimeDiagnostics = {
    pageErrors: [],
    hydrationErrors: [],
    consoleCrashes: [],
    failedChunks: [],
  };

  page.on('pageerror', (err) => {
    diagnostics.pageErrors.push(`${err.name}: ${err.message}`);
  });

  page.on('console', (msg) => {
    const type = msg.type();
    if (type !== 'error' && type !== 'warning') return;
    const text = msg.text();
    if (HYDRATION_ERROR_RE.test(text)) {
      diagnostics.hydrationErrors.push(`[${type}] ${text}`);
    }
    if (type === 'error' && CONSOLE_CRASH_RE.test(text)) {
      diagnostics.consoleCrashes.push(text);
    }
  });

  page.on('response', (res) => {
    if (res.url().includes('/_next/static/') && res.status() >= 400) {
      diagnostics.failedChunks.push(`${res.status()} ${res.url()}`);
    }
  });

  return diagnostics;
}

/**
 * Prevent /commander/login from auto-bridging off BASE_URL to the external
 * smarter.poker origin when running signed-out E2E checks locally.
 */
async function preventExternalLoginBridge(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      sessionStorage.setItem('commander_auto_bridge_ts', String(Date.now()));
      sessionStorage.setItem('commander_explicit_logout', '1');
    } catch {
      // Ignore storage errors in restricted contexts
    }
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Unwrap standard Commander API envelopes (`{ success: true, data: {...} }`)
 * while also supporting flat JSON responses cleanly.
 */
function unwrapApiPayload(body: unknown): Record<string, unknown> {
  if (!isPlainObject(body)) return {};
  if (isPlainObject(body.data)) return body.data;
  return body;
}

/**
 * Recursively scan a JSON payload for forbidden PII keys or raw email strings.
 */
function findForbiddenPiiFindings(payload: unknown, path = '$'): string[] {
  const findings: string[] = [];

  if (Array.isArray(payload)) {
    payload.forEach((item, index) => {
      findings.push(...findForbiddenPiiFindings(item, `${path}[${index}]`));
    });
    return findings;
  }

  if (isPlainObject(payload)) {
    for (const [key, value] of Object.entries(payload)) {
      const normalizedKey = key.toLowerCase();
      const childPath = `${path}.${key}`;
      if (FORBIDDEN_PII_KEYS.has(normalizedKey)) {
        findings.push(`forbidden key ${childPath}`);
      }
      findings.push(...findForbiddenPiiFindings(value, childPath));
    }
    return findings;
  }

  if (typeof payload === 'string' && EMAIL_VALUE_RE.test(payload)) {
    findings.push(`raw email value at ${path}`);
  }

  return findings;
}

/**
 * Collect numeric count metrics from a live snapshot payload (top-level or
 * inside nested summary/counts objects).
 */
function extractNumericCounts(
  payload: Record<string, unknown>,
  prefix = ''
): Array<{ key: string; value: number }> {
  const results: Array<{ key: string; value: number }> = [];
  const COUNT_KEY_RE =
    /(?:count|total|active|open|running|waiting|waitlist|seated|tables|games|players|tournaments|entries|seats)/i;

  for (const [key, value] of Object.entries(payload)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'number' && COUNT_KEY_RE.test(key)) {
      results.push({ key: fullKey, value });
    } else if (isPlainObject(value) && !prefix) {
      results.push(...extractNumericCounts(value, fullKey));
    }
  }

  return results;
}

/**
 * Discover a real public venue ID when available, falling back to a safe
 * numeric sentinel so local/unseeded servers remain deterministic.
 */
async function resolveProbeVenueId(request: APIRequestContext): Promise<string> {
  const envVenueId = process.env.COMMANDER_TEST_VENUE_ID || process.env.TEST_VENUE_ID;
  if (envVenueId && envVenueId.trim()) return envVenueId.trim();

  try {
    const res = await request.get(`${BASE_URL}/api/commander/venues?limit=1`, {
      failOnStatusCode: false,
    });
    if (res.ok()) {
      const body = await res.json().catch(() => null);
      const data = unwrapApiPayload(body);
      const venues = Array.isArray(data.venues)
        ? data.venues
        : Array.isArray(body?.data)
          ? body.data
          : Array.isArray(body?.venues)
            ? body.venues
            : [];
      const first = venues[0];
      if (isPlainObject(first) && first.id !== undefined && first.id !== null) {
        return String(first.id);
      }
    }
  } catch {
    // Fall back to default venue sentinel below
  }

  return '1';
}

/**
 * Inspect visible interactive buttons on the active page and report any
 * button missing an accessible name (innerText, aria-label, aria-labelledby,
 * or title fallback) or collapsed below a usable hit target.
 */
async function auditVisibleButtons(page: Page): Promise<{
  totalVisible: number;
  unnamed: string[];
  collapsed: string[];
}> {
  return page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button'));
    const unnamed: string[] = [];
    const collapsed: string[] = [];
    let totalVisible = 0;

    for (const btn of buttons) {
      const style = window.getComputedStyle(btn);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        parseFloat(style.opacity || '1') === 0 ||
        btn.hasAttribute('hidden') ||
        btn.getAttribute('aria-hidden') === 'true'
      ) {
        continue;
      }

      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;

      totalVisible += 1;

      const ariaLabel = (btn.getAttribute('aria-label') || '').trim();
      const labelledByIds = (btn.getAttribute('aria-labelledby') || '')
        .split(/\s+/)
        .filter(Boolean);
      const labelledByText = labelledByIds
        .map((id) => (document.getElementById(id)?.textContent || '').trim())
        .filter(Boolean)
        .join(' ');
      const visibleText = (btn.innerText || btn.textContent || '').replace(/\s+/g, ' ').trim();
      const titleAttr = (btn.getAttribute('title') || '').trim();

      const accessibleName = ariaLabel || labelledByText || visibleText || titleAttr;
      const descriptor = `${btn.tagName.toLowerCase()}${btn.id ? `#${btn.id}` : ''}${
        btn.className && typeof btn.className === 'string'
          ? `.${btn.className.trim().split(/\s+/).slice(0, 2).join('.')}`
          : ''
      }`;

      if (!accessibleName) {
        unnamed.push(descriptor);
      }

      if (rect.width < 18 || rect.height < 18) {
        collapsed.push(`${accessibleName || descriptor} (${Math.round(rect.width)}x${Math.round(rect.height)})`);
      }
    }

    return { totalVisible, unnamed, collapsed };
  });
}

test.describe('Club Commander — Public & Kiosk Routes Render Cleanly', () => {
  for (const route of PUBLIC_AND_KIOSK_ROUTES) {
    test(`${route} renders without page errors, hydration mismatches, or console crashes`, async ({ page }) => {
      if (route === '/commander/login') {
        await preventExternalLoginBridge(page);
      }

      const diagnostics = collectRuntimeDiagnostics(page);
      const res = await page.goto(`${BASE_URL}${route}`, { waitUntil: 'domcontentloaded' });

      expect(res, `${route} must return an HTTP response`).not.toBeNull();
      expect(res!.status(), `${route} HTTP status`).toBeLessThan(400);

      // Confirm React mounted content inside #__next
      await expect(page.locator('#__next > *').first(), `${route} must render mounted root content`).toBeVisible({
        timeout: 15_000,
      });

      if (route === '/commander/login') {
        await expect(
          page.locator('input[type="email"], button[title="Sign In"], button:has-text("Staff Quick-PIN Login")').first(),
          '/commander/login must finish session check and render interactive login controls'
        ).toBeVisible({ timeout: 15_000 });
      }

      // Allow post-mount hydration and initial effects to settle
      await page.waitForTimeout(750);

      expect(
        new URL(page.url()).origin,
        `${route} must remain on BASE_URL origin (${BASE_URL})`
      ).toBe(new URL(BASE_URL).origin);

      await expect(
        page.getByText(/Application error: a client-side exception/i),
        `${route} must not render Next.js client exception screen`
      ).toHaveCount(0);

      expect(diagnostics.failedChunks, `${route} static chunks must all load`).toEqual([]);
      expect(diagnostics.pageErrors, `${route} must have zero uncaught page errors`).toEqual([]);
      expect(diagnostics.hydrationErrors, `${route} must have zero React hydration mismatches`).toEqual([]);
      expect(diagnostics.consoleCrashes, `${route} must have zero fatal console crashes`).toEqual([]);
    });
  }
});

test.describe('Club Commander — Public API Zero-PII & Contract Checks', () => {
  test('GET /api/health returns status: "ok" with zero PII', async ({ request }) => {
    const res = await request.get(`${BASE_URL}/api/health`, { failOnStatusCode: false });
    expect(res.status(), 'GET /api/health HTTP status').toBe(200);

    const body = await res.json();
    expect(isPlainObject(body), '/api/health must return a JSON object').toBe(true);
    expect(body.status, '/api/health status must be ok').toBe('ok');
    expect(body.service, '/api/health service name').toBe('smarter-poker-commander');
    expect(findForbiddenPiiFindings(body), '/api/health must contain zero PII').toEqual([]);
  });

  test('GET /api/commander/public/embed-feed returns structured JSON with zero PII keys', async ({ request }) => {
    // Missing venue_id must return clean 400 validation JSON with zero PII
    const missingRes = await request.get(`${BASE_URL}/api/commander/public/embed-feed`, {
      failOnStatusCode: false,
    });
    expect(missingRes.status(), 'embed-feed without venue_id should return 400').toBe(400);
    const missingBody = await missingRes.json();
    expect(isPlainObject(missingBody)).toBe(true);
    expect(findForbiddenPiiFindings(missingBody)).toEqual([]);

    const venueId = await resolveProbeVenueId(request);
    const res = await request.get(
      `${BASE_URL}/api/commander/public/embed-feed?venue_id=${encodeURIComponent(venueId)}`,
      { failOnStatusCode: false }
    );

    expect(res.status(), `embed-feed HTTP status for venue_id=${venueId}`).toBe(200);
    const contentType = res.headers()['content-type'] || '';
    expect(contentType, 'embed-feed must return JSON content-type').toMatch(/application\/json/i);
    const cacheControl = res.headers()['cache-control'] || '';
    expect(cacheControl, 'embed-feed must set public Cache-Control header').toMatch(/public/i);

    const body = await res.json();
    expect(isPlainObject(body), 'embed-feed body must be a JSON object').toBe(true);
    expect(body.success, 'embed-feed success flag').toBe(true);

    const payload = unwrapApiPayload(body);
    expect(Object.keys(payload).length, 'embed-feed payload must contain structured fields').toBeGreaterThan(0);
    expect(isPlainObject(payload.summary), 'embed-feed must include summary object').toBe(true);
    expect(Array.isArray(payload.cash_games), 'embed-feed must include cash_games array').toBe(true);
    expect(Array.isArray(payload.tournaments), 'embed-feed must include tournaments array').toBe(true);
    expect(Array.isArray(payload.promotions), 'embed-feed must include promotions array').toBe(true);

    const piiFindings = findForbiddenPiiFindings(body);
    expect(piiFindings, 'embed-feed must expose zero PII keys or email values').toEqual([]);
  });

  test('GET /api/commander/public/venue-live-snapshot returns valid non-negative counts with zero PII', async ({
    request,
  }) => {
    const venueId = await resolveProbeVenueId(request);
    const res = await request.get(
      `${BASE_URL}/api/commander/public/venue-live-snapshot?venue_id=${encodeURIComponent(venueId)}`,
      { failOnStatusCode: false }
    );

    expect(res.status(), `venue-live-snapshot HTTP status for venue_id=${venueId}`).toBe(200);
    const contentType = res.headers()['content-type'] || '';
    expect(contentType, 'venue-live-snapshot must return JSON content-type').toMatch(/application\/json/i);
    const cacheControl = res.headers()['cache-control'] || '';
    expect(cacheControl, 'venue-live-snapshot must set public Cache-Control header').toMatch(/public/i);

    const body = await res.json();
    expect(isPlainObject(body), 'venue-live-snapshot body must be a JSON object').toBe(true);
    expect(body.success, 'venue-live-snapshot success flag').toBe(true);
    expect(findForbiddenPiiFindings(body), 'venue-live-snapshot must expose zero PII').toEqual([]);

    const payload = unwrapApiPayload(body);
    expect(typeof payload.tables_running, 'tables_running must be a number').toBe('number');
    expect(typeof payload.seats_open, 'seats_open must be a number').toBe('number');
    expect(typeof payload.total_waiting, 'total_waiting must be a number').toBe('number');
    expect(Array.isArray(payload.games_summary), 'games_summary must be an array').toBe(true);

    const counts = extractNumericCounts(payload);
    expect(
      counts.length,
      `venue-live-snapshot must include numeric count metrics (keys: ${Object.keys(payload).join(', ')})`
    ).toBeGreaterThanOrEqual(3);

    for (const metric of counts) {
      expect(
        Number.isFinite(metric.value) && metric.value >= 0,
        `snapshot count "${metric.key}" must be a finite non-negative number (received ${metric.value})`
      ).toBe(true);
    }
  });
});

test.describe('Club Commander — Accessibility & Mobile Touch-Target Smoke Checks', () => {
  test('/commander/login passes accessible buttons and zero horizontal overflow on 390px mobile viewport', async ({
    page,
  }) => {
    await page.setViewportSize(MOBILE_VIEWPORT);
    await preventExternalLoginBridge(page);
    const diagnostics = collectRuntimeDiagnostics(page);

    const res = await page.goto(`${BASE_URL}/commander/login`, { waitUntil: 'domcontentloaded' });
    expect(res?.status()).toBeLessThan(400);

    await expect(
      page.locator('button:has-text("Staff Quick-PIN Login"), button[title="Sign In"]').first(),
      'login interactive buttons must render on mobile viewport'
    ).toBeVisible({ timeout: 15_000 });

    const pageTitle = await page.title();
    expect(pageTitle.trim().length, '/commander/login must have a non-empty document title').toBeGreaterThan(0);

    const buttonAudit = await auditVisibleButtons(page);
    expect(buttonAudit.totalVisible, '/commander/login must render visible interactive buttons').toBeGreaterThan(0);
    expect(buttonAudit.unnamed, 'every visible button on /commander/login must have accessible text or aria-label').toEqual([]);
    expect(buttonAudit.collapsed, 'visible buttons on /commander/login must not collapse below tap minimum').toEqual([]);

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(
      overflow.scrollWidth,
      `/commander/login must have zero horizontal overflow at 390px (scrollWidth=${overflow.scrollWidth}, innerWidth=${overflow.innerWidth})`
    ).toBeLessThanOrEqual(overflow.innerWidth + 1);

    expect(diagnostics.pageErrors).toEqual([]);
    expect(diagnostics.hydrationErrors).toEqual([]);
  });

  test('/commander/displays/embed passes accessible buttons, semantic landmark/heading structure, and zero horizontal overflow at 390px', async ({
    page,
    request,
  }) => {
    await page.setViewportSize(MOBILE_VIEWPORT);
    const diagnostics = collectRuntimeDiagnostics(page);
    const venueId = await resolveProbeVenueId(request);

    const res = await page.goto(
      `${BASE_URL}/commander/displays/embed?venue_id=${encodeURIComponent(venueId)}`,
      { waitUntil: 'domcontentloaded' }
    );
    expect(res?.status()).toBeLessThan(400);

    await expect(page.locator('h1').first(), '/commander/displays/embed must render an <h1> room heading').toBeVisible({
      timeout: 15_000,
    });
    await page.waitForTimeout(750);

    const buttonAudit = await auditVisibleButtons(page);
    expect(
      buttonAudit.unnamed,
      'every visible button on /commander/displays/embed must have accessible text or aria-label'
    ).toEqual([]);
    expect(
      buttonAudit.collapsed,
      'visible buttons on /commander/displays/embed must maintain usable mobile touch targets'
    ).toEqual([]);

    const structure = await page.evaluate(() => {
      const landmarkCount = document.querySelectorAll('main, [role="main"], header, section').length;
      const headings = Array.from(document.querySelectorAll('h1, h2, h3')).map((el) => ({
        tag: el.tagName.toLowerCase(),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
      }));
      const h1Count = headings.filter((h) => h.tag === 'h1').length;
      const nonEmptyHeadings = headings.filter((h) => h.text.length > 0);
      return {
        landmarkCount,
        h1Count,
        nonEmptyHeadingsCount: nonEmptyHeadings.length,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });

    expect(
      structure.landmarkCount,
      '/commander/displays/embed must render semantic landmark structure (<header>/<section>/<main>)'
    ).toBeGreaterThanOrEqual(1);
    expect(
      structure.nonEmptyHeadingsCount,
      '/commander/displays/embed must render semantic heading structure'
    ).toBeGreaterThanOrEqual(1);
    expect(structure.h1Count, '/commander/displays/embed must render exactly one <h1> heading').toBe(1);
    expect(
      structure.scrollWidth,
      `/commander/displays/embed must have zero horizontal overflow at 390px (scrollWidth=${structure.scrollWidth}, innerWidth=${structure.innerWidth})`
    ).toBeLessThanOrEqual(structure.innerWidth + 1);

    expect(diagnostics.pageErrors).toEqual([]);
    expect(diagnostics.hydrationErrors).toEqual([]);
  });

  test('/commander/displays/cashier-customer exposes semantic <main> landmark, heading structure, and accessible fullscreen control', async ({
    page,
  }) => {
    const diagnostics = collectRuntimeDiagnostics(page);
    const res = await page.goto(`${BASE_URL}/commander/displays/cashier-customer`, {
      waitUntil: 'domcontentloaded',
    });
    expect(res?.status()).toBeLessThan(400);

    await expect(page.locator('main')).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 15_000 });

    const buttonAudit = await auditVisibleButtons(page);
    expect(buttonAudit.unnamed, 'all buttons on cashier-customer display must have accessible names').toEqual([]);
    expect(diagnostics.pageErrors).toEqual([]);
    expect(diagnostics.hydrationErrors).toEqual([]);
  });
});
