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
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type BrowserContext, type Page, type Route } from '@playwright/test';
import { PAGE_HEADERS } from '../../src/components/commander/shared/pageHeaders.js';
import nextConfig from '../../next.config.js';

export const ROOT = join(__dirname, '..', '..');

export const TOURNAMENT_ID = 'a0000000-0000-4000-8000-000000000001';
export const MEMBER_ID = 'a0000000-0000-4000-8000-000000000010';
export const VENUE_ID = 990001;

/** Dynamic and dedicated-device routes audited alongside the static masthead routes. */
export const DYNAMIC_STAFF_ROUTES: StaffRoute[] = [
  { route: `/commander/members/${MEMBER_ID}`, gated: false },
  { route: `/commander/td/${TOURNAMENT_ID}`, gated: false },
  { route: '/commander/kiosk', gated: false },
  { route: '/commander/tablet/1', gated: false },
];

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

const fixtureStaff = {
  id: 'device-fixture',
  user_id: 'device-fixture',
  venue_id: VENUE_ID,
  venue_name: 'Device Test Room',
  display_name: 'Device Test Owner',
  role: 'owner',
};

const fixtureMember = {
  id: MEMBER_ID,
  venue_id: VENUE_ID,
  first_name: 'Alex',
  last_name: 'Rivera',
  member_number: 'M1010',
  email: 'alex.rivera@example.invalid',
  phone: '(555) 555-0110',
  status: 'active',
  membership_status: 'active',
  membership_tier: 'gold',
  comp_balance: 45,
  time_balance_minutes: 120,
  total_visits: 18,
  total_hours: 64.5,
  created_at: '2026-01-15T18:00:00Z',
};

function signLocalAdminPinCookie() {
  const secret = process.env.COMMANDER_PIN_SESSION_SECRET || process.env.SUPABASE_JWT_SECRET || 'local-commander-metrics-test-only';
  const payload = Buffer.from(JSON.stringify({
    userId: fixtureStaff.user_id,
    exp: Math.floor(Date.now() / 1000) + 1800,
  })).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** Synthetic room: owner session, one running tournament, empty lists elsewhere. */
export async function fakeRoom(context: BrowserContext, baseURL?: string, extra?: (path: string, url: URL) => unknown) {
  const origin = assertLocalOrigin(baseURL);
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.addInitScript(({ origin, venueId }) => {
    if (location.origin !== origin) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const venue = { id: venueId, name: 'Device Test Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'device-fixture', user_id: 'device-fixture', venue_id: venue.id, venue_name: venue.name, display_name: 'Device Test Owner', role: 'owner',
      auth_type: 'pin', pin_verified: true, sig: 'local-only-device-fixture', session_ts: Date.now(),
      expires_at: new Date(Date.now() + 6 * 864e5).toISOString(),
    }));
    localStorage.setItem('smarter-poker-auth', JSON.stringify({
      access_token: 'local-fixture.access.token',
      refresh_token: 'local-fixture-refresh',
      token_type: 'bearer',
      expires_in: 432000,
      expires_at: nowSec + 432000,
      user: { id: 'device-fixture', email: 'fixture@example.invalid' },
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
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PATCH,POST,PUT,DELETE,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.origin === origin && url.pathname.startsWith('/api/') && url.pathname !== '/api/health') {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/staff/verify-pin') {
        return route.fulfill({
          headers,
          json: { success: true, verified: true, data: { valid: true, verified: true, staff: fixtureStaff } },
        });
      }
      if (path === '/admin/pin-verify' || path === '/admin/pin-setup') {
        await context.addCookies([{
          name: 'commander_admin_session',
          value: signLocalAdminPinCookie(),
          url: origin,
          httpOnly: true,
        }]);
        return route.fulfill({
          headers,
          json: { success: true, verified: true, data: { verified: true, staff: fixtureStaff } },
        });
      }
      if (path === '/admin/pin-logout') {
        return route.fulfill({ headers, json: { success: true, data: { logged_out: true } } });
      }
      let data: unknown = extra?.(path, url);
      if (data === undefined) {
        if (path === '/tournaments') data = { tournaments: [tournament] };
        else if (path === '/tournaments/live-today') data = { tournaments: [] };
        else if (path === `/tournaments/${TOURNAMENT_ID}`) data = { tournament };
        else if (path === `/tournaments/${TOURNAMENT_ID}/floor-view` || path === `/tournaments/${TOURNAMENT_ID}/clock`) {
          data = {
            server_now_ms: Date.now(), tournament,
            clock: { current_level: 0, current_blinds: blinds[0], next_blinds: blinds[2], clock_state: { status: 'running', remaining_seconds: 540 } },
            alerts: {}, stats: { entries: 42, players_remaining: 18 },
          };
        } else if (path === `/tournaments/${TOURNAMENT_ID}/tables`) {
          data = {
            tables: [{
              table_number: 1, max_seats: 9,
              players: [{ id: 'e-1', seat_number: 1, player_name: 'Alex Rivera', current_chips: 25000 }],
            }],
            stats: { active_tables: 1, players_remaining: 18 },
          };
        } else if (path === `/tournaments/${TOURNAMENT_ID}/hand-for-hand`) {
          data = { active: false, completed_tables: [] };
        } else if (path === `/members/${MEMBER_ID}`) {
          data = { member: fixtureMember, linked_profile: null, receipts: [] };
        } else if (path === '/tournaments/player-results') {
          data = { results: [], summary: { played: 0, cashes: 0, total_won: 0 } };
        } else if (path === '/comps/balances') {
          data = { balances: [], transactions: [] };
        } else if (path === '/time-billing/sessions') {
          data = { sessions: [] };
        } else if (path.startsWith('/responsible-gaming/check/')) {
          data = { excluded: false, active_exclusion: null };
        } else if (path === '/dealer/tablet-data') {
          data = {
            venue_name: 'Device Test Room',
            table: {
              id: 't-1', venue_id: VENUE_ID, table_number: 1, table_name: 'Table 1',
              max_seats: 9, status: 'in_use', mode: 'cash', game_type: 'NLH', stakes: '1/3',
            },
            players: [
              { id: 'p-1', seat_number: 1, player_name: 'Alex Rivera', time_remaining: 3600, status: 'active' },
              { id: 'p-2', seat_number: 2, player_name: 'Jordan Lee', time_remaining: 1800, status: 'active' },
            ],
            dealer: { name: 'Sam Dealer', started_at: new Date(Date.now() - 600_000).toISOString() },
            promotions: [], announcements: [], high_hand: null, waitlist_count: 3, paired: true,
          };
        } else if (path === '/player/table-concierge') {
          data = { requests: [], pending_count: 0 };
        } else if (path === '/game-types') {
          data = { game_types: [{ id: 'gt-1', name: '1/3 NLH', game_type: 'NLH', stakes: '1/3', short_code: '1/3 NLH', is_active: true }] };
        } else if (path === '/admin/venues') {
          data = {
            venues: [{ id: VENUE_ID, name: 'Device Test Room', city: 'Austin', state: 'TX', is_active: true, active_games: 2, waitlist_count: 4, total_tables: 10 }],
            summary: { total_venues: 1, active_games: 2, total_waiting: 4, today_sessions: 12 },
            is_platform_admin: true,
          };
        } else if (path === '/admin/telemetry') {
          data = { venues_total: 1, active_sessions: 12, errors_24h: 0 };
        } else if (path === '/admin/audit-logs') {
          data = { logs: [], total: 0, has_more: false };
        } else if (path === '/admin/leads') {
          data = { leads: [], stats: { total: 0, new: 0, contacted: 0, demo_scheduled: 0, signed: 0, live: 0 }, total: 0 };
        } else if (path === '/admin/pilots') {
          data = { pilots: [], summary: { total: 0, active: 0 } };
        } else if (path === '/exports') {
          data = { exports: [] };
        } else if (path === '/settings') {
          data = { venue_id: VENUE_ID, room_open: true, security_gate_enabled: true, venue_profile: { id: VENUE_ID, name: 'Device Test Room', timezone: 'America/Chicago' } };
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
  const pathname = new URL(page.url()).pathname;
  const readySelector = /^\/commander\/(kiosk|tablet\/)/.test(pathname)
    ? 'main, h1, button, [data-cobalt-page-header]'
    : '.cmd-sd-header, .cmd-pin-gate-overlay, main[data-admin-pin-gate], [data-cobalt-page-header], [data-cashier-station]';
  await page.locator(readySelector)
    .first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  // Fonts and the scene image change the geometry; wait for both.
  await page.evaluate(async () => {
    await document.fonts?.ready;
    const scene = document.querySelector('.cmd-sd-header__scene, [data-cashier-part="hero"] img') as HTMLImageElement | null;
    if (scene && !scene.complete) await new Promise((r) => { scene.addEventListener('load', r, { once: true }); scene.addEventListener('error', r, { once: true }); setTimeout(r, 5000); });
  });
  await page.waitForTimeout(300);
}

/**
 * The Cashier Station replaces the legacy scene masthead with its own framed
 * cage hero, close control and six tool cards. Verify the real hero artwork,
 * heading and viewport fit directly so device checks never skip it.
 */
export async function expectCashierStation(page: Page) {
  const station = page.locator('[data-cashier-station]');
  await expect(station).toHaveCount(1);
  await expect(station).toBeVisible();
  await expect(page.locator('.cmd-sd-header')).toHaveCount(0);
  await expect(station.getByRole('heading', { level: 1, name: 'Cashier Station' })).toBeVisible();
  await expect(station.getByRole('button', { name: 'Close Cashier Station', exact: true })).toBeVisible();
  const hero = station.locator('[data-cashier-part="hero"]');
  const scene = hero.locator('img').first();
  await expect.poll(() => scene.evaluate((image: HTMLImageElement) => {
    const r = image.getBoundingClientRect();
    const h = image.closest('[data-cashier-part="hero"]')!.getBoundingClientRect();
    return image.complete && image.naturalWidth > 0 && r.width > 8 && r.height > 8
      && r.left >= h.left - 1 && r.right <= h.right + 1
      && r.top >= h.top - 1 && r.bottom <= h.bottom + 1
      && h.left >= -1 && h.right <= document.documentElement.clientWidth + 1
      && getComputedStyle(image).objectFit === 'cover';
  }), { message: 'Cashier Station hero scene fits its frame and viewport' }).toBe(true);
}

/**
 * The approved landing console deliberately replaces the legacy scene masthead.
 * Verify the real independent header and the six framed room artworks instead,
 * not a placeholder or a generic "page rendered" marker.
 */
export async function expectCobaltLanding(page: Page) {
  const header = page.locator('[data-commander-header="landing"]');
  await expect(header).toHaveCount(1);
  await expect(header).toBeVisible();
  await expect(header.getByRole('link', { name: 'Club Commander Dashboard' })).toBeVisible();
  await expect(header.getByRole('button', { name: 'Open Menu', exact: true })).toBeVisible();
  await expect(page.locator('.cmd-sd-header')).toHaveCount(0);
  await expect(page.locator('[data-cobalt-page-header] h1')).toBeVisible();
  await expect(page.locator('[data-dashboard-help] [data-page-help]')).toBeVisible();
  const cards = page.locator('[data-room-card]');
  await expect(cards).toHaveCount(6);
  for (const id of ['waitlist', 'tournaments', 'floor', 'staff', 'displays', 'reports']) {
    const card = cards.and(page.locator(`[data-room-card="${id}"]`));
    await card.scrollIntoViewIfNeeded();
    const art = card.locator('img').first();
    await expect.poll(() => art.evaluate((image: HTMLImageElement) => {
      const r = image.getBoundingClientRect();
      const c = image.closest('[data-room-card]')!.getBoundingClientRect();
      return image.complete && image.naturalWidth > 0 && r.width > 8 && r.height > 8
        && r.left >= c.left - 1 && r.right <= c.right + 1
        && r.top >= c.top - 1 && r.bottom <= c.bottom + 1
        && c.left >= -1 && c.right <= document.documentElement.clientWidth + 1
        && getComputedStyle(image).objectFit === 'contain';
    }), { message: `${id}: loaded artwork fits its Cobalt frame and viewport` }).toBe(true);
    await expect(card.getByRole('button', { name: /^All .* Tools$/ })).toBeVisible();
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => header.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height >= 44 && r.left >= -1
      && r.right <= document.documentElement.clientWidth + 1
      && el.scrollWidth <= el.clientWidth + 1;
  }), { message: 'independent Commander header fits the viewport' }).toBe(true);
}

/**
 * Unlocks Commander's PIN gates (`.cmd-pin-gate-overlay` and server-side
 * `main[data-admin-pin-gate]`) in synthetic local mode and asserts that
 * neither gate remains visible before the caller inspects the real page.
 */
export async function unlockIfGated(page: Page) {
  const adminGate = page.locator('main[data-admin-pin-gate]');
  if (await adminGate.isVisible().catch(() => false)) {
    await adminGate.locator('#admin-pin-input').fill('1234');
    await adminGate.locator('button[type="submit"]').click();
    await expect(adminGate, 'Admin PIN gate did not unlock').toHaveCount(0, { timeout: 15_000 });
    await settle(page);
  }
  const pinOverlay = page.locator('.cmd-pin-gate-overlay');
  if (await pinOverlay.isVisible().catch(() => false)) {
    await pinOverlay.locator('.cmd-pin-gate-input').fill('1234');
    await pinOverlay.locator('.cmd-pin-gate-btn').click();
    await expect(pinOverlay, 'Staff PIN gate overlay did not unlock').toHaveCount(0, { timeout: 15_000 });
    await settle(page);
  }
  await expect(adminGate, 'Admin PIN gate must be gone before auditing').toHaveCount(0);
  await expect(pinOverlay, 'Staff PIN gate overlay must be gone before auditing').toHaveCount(0);
}

/**
 * Satin keys that keep under 6px at their sides on purpose: equal cells whose
 * width, not the key's padding, spaces a centred label. Page stylesheets and
 * px-1 set these. Add a line only with its reason.
 */
const CLOSE_SET_KEYS: { route: RegExp; keys: RegExp; why: string }[] = [
  { route: /^\/commander\/tablet\//, keys: /./, why: 'the felt tray: equal cells on a fixed tablet screen' },
  { route: /^\/commander\/td\/[^/]+\/clock$/, keys: /^(Pause|Start|Resume)$/, why: 'a 96px square key' },
  { route: /^\/commander\/tournament-settings$/, keys: /^\d+$/, why: 'one-digit step keys 52px wide' },
];

/**
 * Visible satin keys whose words sit against their own edge. Tailwind's button
 * reset took the primitive's padding from about 1,300 keys until 2026-12-18.
 */
export async function flushSatinKeys(page: Page): Promise<string[]> {
  const path = new URL(page.url()).pathname;
  const keys = await page.locator('button.cmd-satin-btn:visible, button.cmd-satin-chip:visible').evaluateAll((nodes) => nodes
    .filter((node) => node.textContent?.trim() && node.getAttribute('data-variant') !== 'card')
    .map((node) => {
      const s = getComputedStyle(node);
      return { name: node.textContent!.trim().replace(/\s+/g, ' ').slice(0, 40), side: Math.min(parseFloat(s.paddingLeft), parseFloat(s.paddingRight)) };
    })
    .filter((key) => key.side < 6));
  return keys.filter((key) => !CLOSE_SET_KEYS.some((c) => c.route.test(path) && c.keys.test(key.name))).map((key) => `${key.name} (${key.side}px)`);
}

/** The words of a satin key, from docs/design/COMMANDER-SATIN-STANDARD.md section 5. */
const KEY_WORDS = { size: { sm: '13px', md: '14px', lg: '16px', chip: '13px' } as Record<string, string>, weight: '600', leading: 1.2 };

/**
 * Visible satin keys whose words are not the standard's and whose caller never
 * asked for that. Any rule or inline style that sets the property counts as
 * asking; the primitive's own sheet and Tailwind's button reset do not. The
 * reset put 16px regular words on every key without a text class until
 * 2026-12-18. It checks the size, the weight, the line height and the colour.
 */
export async function unstandardKeyWords(page: Page): Promise<string[]> {
  return page.evaluate((standard) => {
    type Prop = 'font-size' | 'font-weight' | 'line-height' | 'color';
    const asked: Record<Prop, string[]> = { 'font-size': [], 'font-weight': [], 'line-height': [], color: [] };
    const props = Object.keys(asked) as Prop[];
    const collect = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue;
        if (rule instanceof CSSStyleRule) {
          // The reset is the element list that starts with button; the primitive's base rules are all :where().
          const selectors = rule.selectorText.split(/,(?![^(]*\))/).map((s) => s.trim())
            .filter((s) => !/^(button|input|optgroup|select|textarea|a|\*)$/.test(s) && !/^(button|a)?:where\(\.cmd-satin-/.test(s));
          if (selectors.length) for (const prop of props) {
            // A `font` shorthand holding a var() only answers to its own name.
            if (rule.style.getPropertyValue(prop) || (prop !== 'color' && rule.style.getPropertyValue('font'))) asked[prop].push(selectors.join(','));
          }
        }
        if ('cssRules' in rule) collect((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) { try { collect(sheet.cssRules); } catch { /* another origin */ } }
    const wrong: string[] = [];
    for (const key of Array.from(document.querySelectorAll<HTMLElement>('button.cmd-satin-btn, button.cmd-satin-chip'))) {
      if (!key.offsetParent || !key.innerText.trim() || key.dataset.variant === 'card') continue;
      const style = getComputedStyle(key);
      const chip = key.classList.contains('cmd-satin-chip');
      const size = standard.size[chip ? 'chip' : key.dataset.size || 'md'];
      const probe = key.parentElement!.appendChild(document.createElement('i'));
      probe.style.color = key.dataset.variant === 'primary' ? '#fff' : key.dataset.variant === 'danger' ? '#fff4f5' : chip ? 'var(--sd-silver, #bdd0e2)' : 'var(--sd-text, #f2f7ff)';
      const want: Record<Prop, string> = {
        'font-size': size, 'font-weight': standard.weight, 'line-height': `${parseFloat(style.fontSize) * standard.leading}px`, color: getComputedStyle(probe).color,
      };
      probe.remove();
      for (const prop of props) {
        const is = style.getPropertyValue(prop);
        const same = prop === 'line-height' ? Math.abs(parseFloat(is) - parseFloat(want[prop])) < 0.1 : is === want[prop];
        if (same || key.style.getPropertyValue(prop) || asked[prop].some((selector) => key.matches(selector))) continue;
        wrong.push(`${key.innerText.trim().replace(/\s+/g, ' ').slice(0, 40)}: ${prop} ${is}, not ${want[prop]}`);
      }
    }
    return wrong;
  }, KEY_WORDS);
}
