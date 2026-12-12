/**
 * Shared fixtures for the device, accessibility and tablet scroll checks
 * (Lane H, 2026-12-11): tests/e2e/device-coverage.spec.ts,
 * tests/e2e/staff-accessibility.spec.ts and tests/e2e/tablet-scroll.spec.ts.
 *
 * Every check runs against a LOCAL `next start` build only, with the same
 * fake owner session the staff census uses in STAFF_HEADERS_FAKE_SESSION mode
 * (commander_staff + commander_subscription seeded before every navigation)
 * and every /api answer replaced by a synthetic one. Nothing here signs in,
 * reads a secret or writes to a real room. A run pointed at any other origin
 * refuses to start (assertLocalOrigin).
 *
 * The answers are deliberately plain (empty lists, one synthetic tournament
 * for the room clock), so the layout checked is each page's empty and
 * first-screen layout: the state a tablet or TV shows before a busy room
 * fills it. tests/e2e/tablet-scroll.spec.ts adds its own busy-room rows.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page, Route } from '@playwright/test';
import { PAGE_HEADERS } from '../../src/components/commander/shared/pageHeaders.js';
import nextConfig from '../../next.config.js';

export const ROOT = join(__dirname, '..', '..');

export const TOURNAMENT_ID = 'a0000000-0000-4000-8000-000000000001';
export const VENUE_ID = 990001;

export function assertLocalOrigin(baseURL?: string) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3001').origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw new Error(`Synthetic staff fixtures need a local server, not ${origin}. Set PLAYWRIGHT_BASE_URL to a local next start.`);
  }
  return origin;
}

/** SENSITIVE_ROUTES, read from the module that enforces it (as the census does). */
function sensitiveRoutes(): string[] {
  const src = readFileSync(join(ROOT, 'vendor/commander-shared/src/lib/commander/roleAccess.js'), 'utf8');
  const block = src.match(/export const SENSITIVE_ROUTES = \[([\s\S]*?)\];/);
  if (!block) throw new Error('SENSITIVE_ROUTES not found in the shared role access module');
  return [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

export type StaffRoute = { route: string; gated: boolean };

/**
 * Every staff route in the masthead registry that a fake session can open:
 * redirects (next.config.js) and routes with a [param] are left out, because
 * the fake room has no member or tournament to open. Their pages share the
 * layout of the list pages that are checked.
 */
export async function staffRoutes(): Promise<StaffRoute[]> {
  const sensitive = sensitiveRoutes();
  const redirected = new Set((await nextConfig.redirects()).map((r: { source: string }) => r.source));
  return Object.keys(PAGE_HEADERS)
    .filter((route) => !route.includes('[') && !redirected.has(route))
    .map((route) => ({
      route,
      gated: sensitive.some((s) => route === s || route.startsWith(`${s}/`)) || /^\/commander\/admin(\/|$)/.test(route),
    }));
}

const blinds = [
  { small_blind: 75, big_blind: 150, ante: 150, duration: 12 },
  { is_break: true, duration: 7, label: 'Color Up' },
  { small_blind: 100, big_blind: 200, ante: 200, duration: 14 },
];
const tournament = {
  id: TOURNAMENT_ID, venue_id: VENUE_ID, name: 'Thursday Open', status: 'running',
  blind_structure: blinds, settings: { clock_preset_id: 'navy' }, entries: 42, players_remaining: 18,
};

/** Synthetic room: owner session, one running tournament, empty lists elsewhere. */
export async function fakeRoom(context: BrowserContext, baseURL?: string, extra?: (path: string, url: URL) => unknown) {
  const origin = assertLocalOrigin(baseURL);
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(({ origin, venueId }) => {
    if (location.origin !== origin) return;
    const venue = { id: venueId, name: 'Device Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'device-fixture', user_id: 'device-fixture', venue_id: venue.id, venue_name: venue.name, role: 'owner',
      auth_type: 'pin', pin_verified: true, sig: 'local-only-device-fixture', session_ts: Date.now(),
      expires_at: new Date(Date.now() + 6 * 864e5).toISOString(),
    }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue.id, tier: 'enterprise', status: 'active' }));
    // The dashboard-only Club Page reminder is a deliberate modal; the checks
    // below are about the page under it.
    localStorage.setItem('club_page_popup_dismissed', new Date().toISOString());
  }, { origin, venueId: VENUE_ID });
  await context.route('**/*', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PATCH,POST,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.origin === origin && url.pathname.startsWith('/api/') && url.pathname !== '/api/health') {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      let data: unknown = extra?.(path, url);
      if (data === undefined) {
        if (path === '/tournaments') data = { tournaments: [tournament] };
        else if (path === `/tournaments/${TOURNAMENT_ID}`) data = { tournament };
        else if (path === `/tournaments/${TOURNAMENT_ID}/floor-view` || path === `/tournaments/${TOURNAMENT_ID}/clock`) {
          data = {
            server_now_ms: Date.now(), tournament,
            clock: { current_level: 0, current_blinds: blinds[0], next_blinds: blinds[2], clock_state: { status: 'running', remaining_seconds: 540 } },
            alerts: {}, stats: { entries: 42, players_remaining: 18 },
          };
        } else data = {};
      }
      return route.fulfill({ headers, json: { success: true, data } });
    }
    // Nothing leaves the machine: Supabase, fonts and analytics get an empty answer.
    if (url.origin !== origin) return route.fulfill({ headers, json: [] });
    return route.continue();
  });
}

/** Waits until the page has drawn its masthead, PIN/admin gate or screen. */
export async function settle(page: Page) {
  await page.waitForLoadState('domcontentloaded');
  await page.locator('.cmd-sd-header, .cmd-pin-gate-overlay, main[data-admin-pin-gate], [data-cobalt-page-header]')
    .first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  // Fonts and the scene image change the geometry; wait for both.
  await page.evaluate(async () => {
    await document.fonts?.ready;
    const scene = document.querySelector('.cmd-sd-header__scene') as HTMLImageElement | null;
    if (scene && !scene.complete) await new Promise((r) => { scene.addEventListener('load', r, { once: true }); scene.addEventListener('error', r, { once: true }); setTimeout(r, 5000); });
  });
  await page.waitForTimeout(300);
}
