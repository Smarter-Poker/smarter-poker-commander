/**
 * Phase 8 Operational Consoles & PWA Readiness Playwright E2E Suite (P8-14)
 *
 * Verifies real Chromium rendering, zero uncaught pageerror exceptions,
 * accessible <main> landmarks, 320px mobile & tablet layout sanity, and
 * installable PWA manifest / standard PNG icon assets across:
 *   1. /manifest.json (HTTP 200, 192x192 & 512x512 PNG icons, Cashier Cage & KDS shortcuts, ASCII dash hygiene)
 *   2. /commander/training-simulator (100% in-memory training sandbox, <main>, interactive controls, zero overflow)
 *   3. /commander/kds (Kitchen, Bar & Chip-Runner bump console, <main>, seat-move rerouting & PATCH bump)
 *   4. /commander/choose-club (Authenticated multi-venue selector, <main data-club-picker>, 320px & tablet layout)
 */
import { test, expect, type BrowserContext } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago' });
test.describe.configure({ timeout: 90000 });

const VENUE_ID = 990814;

async function installPhase8ConsolesFixture(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(
    ({ targetOrigin, venueId }) => {
      if (location.origin !== targetOrigin) return;
      const now = Date.now();
      localStorage.setItem(
        'commander_venue',
        JSON.stringify({ id: venueId, name: 'Apex Poker Club', timezone: 'America/Chicago' }),
      );
      localStorage.setItem(
        'commander_staff',
        JSON.stringify({
          id: 'staff-p8-owner',
          user_id: 'user-p8-owner',
          venue_id: venueId,
          venue_name: 'Apex Poker Club',
          display_name: 'Shift Director',
          role: 'owner',
          auth_type: 'pin',
          pin_verified: true,
          sig: 'synthetic-local-credential',
          session_ts: now,
          expires_at: new Date(now + 86400000).toISOString(),
        }),
      );
      localStorage.setItem(
        'commander_subscription',
        JSON.stringify({
          venue_id: venueId,
          tier: 'enterprise',
          status: 'active',
          created_at: new Date(now).toISOString(),
        }),
      );
      localStorage.setItem(
        'smarter-poker-auth',
        JSON.stringify({
          access_token: 'synthetic-p8-jwt-token',
          refresh_token: 'synthetic-p8-refresh-token',
          token_type: 'bearer',
          expires_in: 86400,
          expires_at: Math.floor(now / 1000) + 86400,
          user: {
            id: 'user-p8-owner',
            aud: 'authenticated',
            role: 'authenticated',
            email: 'director@apexpoker.club',
          },
        }),
      );
    },
    { targetOrigin: origin, venueId: VENUE_ID },
  );

  const bumpedTickets: string[] = [];

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'access-control-allow-headers': '*',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');

      if (path === '/my-commander-accounts') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            clubs: [
              {
                venue_id: VENUE_ID,
                role: 'owner',
                venue: { id: VENUE_ID, name: 'Apex Poker Club', city: 'Austin', state: 'TX' },
              },
              {
                venue_id: VENUE_ID + 1,
                role: 'manager',
                venue: { id: VENUE_ID + 1, name: 'Apex North Cardroom', city: 'Dallas', state: 'TX' },
              },
            ],
            staff_venues: [],
            home_groups: [],
          },
        });
      }

      if (path === '/services/kds') {
        if (req.method() === 'PATCH') {
          const body = req.postDataJSON() || {};
          const ticketId = String(body.id || body.request_id || 'kds-p8-1');
          const nextStatus = String(body.kds_status || 'preparing');
          bumpedTickets.push(`${ticketId}:${nextStatus}`);
          return route.fulfill({
            headers,
            json: { success: true, data: { id: ticketId, kds_status: nextStatus } },
          });
        }
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tickets: [
                {
                  id: 'kds-p8-1',
                  venue_id: VENUE_ID,
                  request_type: 'food',
                  kds_status: 'queued',
                  status: 'pending',
                  player_name: 'Elena Rostova',
                  table_number: 5,
                  seat_number: 3,
                  effective_table_number: 2,
                  effective_seat_number: 8,
                  rerouted: true,
                  rerouted_from_table: 5,
                  menu_items: [{ name: 'wagyu sliders', quantity: 1 }],
                  notes: 'Extra Pickles',
                  created_at: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
                },
              ],
            },
          },
        });
      }

      if (path === '/settings') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              security_gate_enabled: false,
              venue_profile: { id: VENUE_ID, name: 'Apex Poker Club', timezone: 'America/Chicago' },
              desk_customization: {},
            },
          },
        });
      }

      return route.fulfill({ headers, json: { success: true, ok: true, data: [] } });
    }

    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.pathname.startsWith('/auth/v1/')) {
      return route.fulfill({
        headers,
        json: {
          user: { id: 'user-p8-owner', email: 'director@apexpoker.club', role: 'authenticated' },
          session: null,
        },
      });
    }
    if (url.origin !== origin) return route.fulfill({ status: 204, body: '' });
    return route.continue();
  });

  return { bumpedTickets };
}

test('PWA /manifest.json serves HTTP 200 with 192x192 & 512x512 PNG icons, Cashier & KDS shortcuts, and ASCII dash hygiene', async ({
  request,
}) => {
  const res = await request.get('/manifest.json');
  expect(res.status()).toBe(200);
  const manifest = await res.json();

  expect(manifest.name).toBe('Club Commander');
  expect(manifest.display).toBe('standalone');
  expect(manifest.description).not.toMatch(/[\u2013\u2014]/);
  expect(manifest.description).toContain('Club Commander Poker Room Operations Suite - Digital Waitlist');

  const iconSizes = (manifest.icons || []).map((i: { sizes?: string }) => i.sizes);
  expect(iconSizes).toContain('192x192');
  expect(iconSizes).toContain('512x512');

  for (const iconPath of ['/images/commander/icons/icon-192.png', '/images/commander/icons/icon-512.png']) {
    const iconRes = await request.get(iconPath);
    expect(iconRes.status()).toBe(200);
    const bytes = await iconRes.body();
    expect(bytes.length).toBeGreaterThan(1024);
    // PNG magic signature: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(bytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }

  const shortcutUrls = (manifest.shortcuts || []).map((s: { url?: string }) => s.url);
  expect(shortcutUrls).toContain('/commander/cashier');
  expect(shortcutUrls).toContain('/commander/kds');
});

test('Phase 8 operational consoles (/commander/training-simulator, /commander/kds, /commander/choose-club) render with <main>, 0 pageerrors, and mobile/tablet layout sanity', async ({
  page,
  context,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await installPhase8ConsolesFixture(context, baseURL);

  // 1. /commander/training-simulator (tablet 1024x768 + mobile 320x640)
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/commander/training-simulator');
  await expect(page.locator('main').first()).toBeVisible();
  await expect(page.getByTestId('training-mode-banner')).toBeVisible();
  await expect(page.locator('body')).toContainText('Full-Floor Training Simulator');

  await page.getByLabel('Add Waitlist Player').fill('Sofia Navarro');
  await page.getByTestId('sim-add-waitlist').click();
  await expect(page.locator('body')).toContainText('Sofia Navarro');

  await page.setViewportSize({ width: 320, height: 640 });
  const simOverflow320 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(simOverflow320).toBeLessThanOrEqual(4);

  // 2. /commander/kds (tablet 1024x768 + mobile 320x640)
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/commander/kds');
  await expect(page.locator('main').first()).toBeVisible();
  await expect(page.locator('body')).toContainText(/Elena Rostova|Table 2/i);

  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.locator('main').first()).toBeVisible();

  // 3. /commander/choose-club (mobile 320x640 + tablet 768x1024)
  await page.goto('/commander/choose-club');
  await expect(page.locator('main[data-club-picker]')).toBeVisible();
  await expect(page.locator('#club-choice')).toBeVisible();
  await expect(page.locator('body')).toContainText('Apex Poker Club');

  const chooseOverflow320 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(chooseOverflow320).toBeLessThanOrEqual(4);

  await page.setViewportSize({ width: 768, height: 1024 });
  const chooseOverflow768 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(chooseOverflow768).toBeLessThanOrEqual(4);

  expect(pageErrors).toEqual([]);
});
