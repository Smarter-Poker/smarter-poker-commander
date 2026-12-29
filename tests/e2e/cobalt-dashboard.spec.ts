/**
 * Isolated Cobalt Edge dashboard acceptance checks.
 *
 * Run only against a local app with CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3199
 * and --project=chromium --workers=1. CHROME_PATH may select an installed browser.
 * Every API and Supabase request is fulfilled here. The synthetic PIN session
 * has the client shape only; its signature is deliberately invalid on a server.
 * No real account, credential, venue, or financial operation is used.
 *
 * The inventory checks the 61 launcher destinations. Tables owns the contextual Must-Move entry.
 * Destination tests exercise real rendered controls up to Next's push boundary;
 * category/query/history tests use the real local router. This proves dashboard
 * wiring and role presentation, not destination-page or backend authorization.
 */
import { test as base, expect, type Page, type Route } from '@playwright/test';
import { tournamentTools } from './tournamentToolDestinations';

function fulfillExternal(route: Route) {
  const type = route.request().resourceType();
  if (type === 'stylesheet' || type === 'font') {
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  }
  return route.fulfill({ status: 204, body: '' });
}

type Feature = readonly [label: string, href: string];
type Card = { id: string; title: string; features: readonly Feature[] };

const EXPECTED_CARDS: readonly Card[] = [
  {
    id: 'waitlist', title: 'Waiting List & Player Management', features: [
      ['Desk View', '/commander/waitlist/desk'],
      ['Player Maintenance', '/commander/members'],
      ['Player Kiosk', '/commander/kiosk'],
      ['Member Import', '/commander/member-import'],
      ['Membership Plans', '/commander/membership-plans'],
      ['Player Display', '/commander/displays/waitlist'],
    ],
  },
  {
    id: 'tournaments', title: 'Tournaments & Events', features: tournamentTools,
  },
  {
    id: 'floor', title: 'Tables & Floor', features: [
      ['Tables & Floor', '/commander/tables'],
      ['Table Assignments', '/commander/table-assignments'],
      ['Floor Map', '/commander/floor'],
      ['Floor Calls', '/commander/floor-calls'],
      ['Dealer Rotation', '/commander/dealer-rotation'],
      ['Table Tablets', '/commander/table-tablets'],
    ],
  },
  {
    id: 'staff', title: 'Staff & Operations', features: [
      ['Cashier', '/commander/cashier'],
      ['Employee Maintenance', '/commander/staff'],
      ['Clock-In / Out', '/commander/time-clock'],
      ['Poker Room Functions', '/commander/poker-room'],
      ['Staff Schedule', '/commander/schedule'],
      ['Shift Handoff', '/commander/shift-handoff'],
      ['Time Billing', '/commander/time-billing'],
      ['Incidents', '/commander/incidents'],
      ['Daily Presets', '/commander/room-presets'],
    ],
  },
  {
    id: 'displays', title: 'Promotions & Displays', features: [
      ['TV Displays', '/commander/displays'],
      ['Comps', '/commander/comps'],
      ['Display: Announcements', '/commander/displays/announcements?manage=1'],
      ['Display: Promotions', '/commander/displays/promotions?preview=1'],
      ['Leaderboard Builder', '/commander/leaderboard-builder'],
      ['Display: Leaderboard', '/commander/displays/leaderboard?preview=1'],
      ['Display: Combined', '/commander/displays/combined?preview=1'],
      ['Streaming', '/commander/streaming'],
      ['Notifications', '/commander/notifications'],
      ['Promotions', '/commander/promotions'],
      ['Dealer Rotation', '/commander/displays/dealers?preview=1'],
      ['High Hands', '/commander/high-hands'],
    ],
  },
  {
    id: 'reports', title: 'Reports & System', features: [
      ['Reports Hub', '/commander/reports'],
      ['Tournament Results', '/commander/reports/tournament-results'],
      ['Daily Summary', '/commander/reports/daily-summary'],
      ['Revenue Report', '/commander/reports/revenue'],
      ['Staff Activity', '/commander/reports/staff-activity'],
      ['Player Activity', '/commander/reports/player-activity'],
      ['Analytics', '/commander/analytics'],
      ['Analytics Daily', '/commander/reports/analytics-daily'],
      ['Table Utilization', '/commander/reports/table-utilization'],
      ['Waitlist Metrics', '/commander/reports/waitlist-metrics'],
      ['Tax / W-2G', '/commander/reports/tax-compliance'],
      ['Activity Feed', '/commander/activity'],
      ['Churn Prediction', '/commander/churn-prediction'],
      ['Settings', '/commander/settings'],
      ['System Info', '/commander/system-info'],
      ['Close Day', '/commander/close-day'],
      ['Exports', '/commander/exports'],
      ['Downloads', '/commander/downloads'],
      ['Responsible Gaming', '/commander/responsible-gaming'],
      ['Reputation', '/commander/reputation'],
    ],
  },
];

const QUICK_ACTIONS: readonly Feature[] = [
  ['Open Cash Game', '/commander/open-game'],
  ['Add Walk-In', '/commander/waitlist/desk'],
  ['Floor Calls', '/commander/floor-calls'],
  ['Clock-In / Out', '/commander/time-clock'],
  ['Shift Handoff', '/commander/shift-handoff'],
];

// Every Needs Attention feed empty: the combined /floor/attention answer.
const FLOOR_ATTENTION_EMPTY = { calls: { rows: [] }, dealers: { rows: [] }, moves: { rows: [] }, tablets: { rows: [] }, clocks: { rows: [] } };

// Deliberately different from the design mockup's 19 / 96 / 11 / 10 values.
const API_FIXTURES: Record<string, unknown> = {
  '/tables': { tables: [
    { id: 'fixture-table-1', status: 'in_use', seated_count: 4, seats: [] },
    { id: 'fixture-table-2', status: 'in_use', seated_count: 3, seats: [] },
    { id: 'fixture-table-3', status: 'available', seated_count: 0, seats: [] },
  ] },
  '/waitlist': { entries: [{ id: 'fixture-wait-1' }, { id: 'fixture-wait-2' }, { id: 'fixture-wait-3' }] },
  '/floor-calls': [],
  '/dealers/push-string': { string_slots: [] },
  '/games/must-move-status': { move_alerts: [] },
  // Paired tablet registry read by the Table Tablets feed in Needs Attention.
  '/displays/status': [],
  '/tournaments': { tournaments: [
    { id: 'fixture-event-1', status: 'running' },
    { id: 'fixture-event-2', status: 'running' },
    { id: 'fixture-event-3', status: 'completed' },
  ] },
  '/cashier': { summary: { net_drop: 1250 } },
  '/incidents': { incidents: [] },
  '/shift-handoff': { handoffs: [] },
  '/settings': {
    room_open: true, hard_stop_enabled: true, hard_stop_time: '02:00', security_gate_enabled: true,
  },
};

function localOrigin(value: string | undefined): string {
  if (!value) throw new Error('Cobalt dashboard tests require a local Playwright baseURL.');
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.username || url.password) {
    throw new Error('Refusing non-local Cobalt dashboard test target. Production and preview hosts are forbidden.');
  }
  return url.origin;
}

// Reject an explicitly hosted target during collection, before browser launch.
if (process.env.PLAYWRIGHT_BASE_URL) localOrigin(process.env.PLAYWRIGHT_BASE_URL);

type DashboardHarness = {
  open: (path?: string, options?: { waitForPulse?: boolean }) => Promise<void>;
  updateProfile: (profile: unknown) => Promise<void>;
};
const test = base.extend<{ staffRole: string; staffUserId: string | null; staffTier: string; dashboard: DashboardHarness }>({
  staffRole: ['owner', { option: true }],
  staffUserId: [null, { option: true }],
  staffTier: ['enterprise', { option: true }],
  dashboard: async ({ page, context, baseURL, staffRole, staffUserId, staffTier }, use) => {
    const origin = localOrigin(baseURL);
    const localUrl = new URL(origin);
    let venueProfile: unknown = { id: 990001, name: 'Cobalt Verified Room' };
    const uncaught: string[] = [];
    page.on('pageerror', error => uncaught.push(`${page.url()}: ${error.stack || error.message}`));

    // Local Next dev HMR is the only socket allowed to leave this context.
    await context.routeWebSocket('**/*', socket => {
      const url = new URL(socket.url());
      if (url.hostname === localUrl.hostname && url.port === localUrl.port && url.pathname.startsWith('/_next/')) {
        socket.connectToServer();
      } else {
        socket.close();
      }
    });
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const headers = {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      };
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers });
        return;
      }
      // Match APIs on every origin, including the app's proxied API prefix.
      if (url.pathname.startsWith('/api/')) {
        const key = url.pathname.replace(/^\/api(?:\/commander)?/, '');
        const json = key === '/social/pages'
          ? { success: true, data: [], pages: [] }
          : key === '/my-commander-accounts'
          ? { clubs: [{ venue_id: 990001, venue: { name: 'Cobalt Fixture Room' } }], staff_venues: [] }
          // Needs Attention reads one combined endpoint whose feeds sit at the top level.
          : key === '/floor/attention'
          ? { success: true, feeds: FLOOR_ATTENTION_EMPTY, generated_at: new Date().toISOString() }
          : { success: true, ok: true, data: key === '/settings'
            ? { ...(API_FIXTURES[key] as Record<string, unknown>), venue_profile: venueProfile }
            : API_FIXTURES[key] ?? {} };
        await route.fulfill({ status: 200, headers, json });
        return;
      }
      if (url.pathname.startsWith('/rest/v1/')) {
        const json = url.pathname.endsWith('/poker_venues') ? { timezone: 'America/Chicago', state: 'IL' } : [];
        await route.fulfill({ status: 200, headers, json });
        return;
      }
      if (url.pathname.startsWith('/auth/v1/')) {
        await route.fulfill({ status: 200, headers, json: { user: null, session: null } });
        return;
      }
      if (url.origin !== origin) {
        // External avatars are irrelevant to this test; never fetch production.
        if (request.resourceType() === 'image') {
          await route.fulfill({
            status: 200, contentType: 'image/png',
            body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7n8AAAAASUVORK5CYII=', 'base64'),
          });
        } else {
          await fulfillExternal(route);
        }
        return;
      }
      await route.continue(); // Local application HTML, JS, CSS, fonts and artwork only.
    });

    await page.clock.setFixedTime(new Date('2026-12-09T18:00:00Z'));
    await context.addInitScript(({ role, userId, tier, fixtureOrigin }) => {
      if (window.location.origin !== fixtureOrigin) return;
      if (sessionStorage.getItem('isolated-signed-out-entry')) return;
      const now = Date.now();
      localStorage.setItem('commander_staff', JSON.stringify({
        id: `local-fixture-${role}`, venue_id: 990001, role,
        ...(userId ? { user_id: userId } : {}),
        display_name: 'Local Fixture Staff', venue_name: 'Cobalt Fixture Room',
        auth_type: 'pin', pin_verified: true,
        sig: 'local-fixture-signature-never-valid-on-a-server',
        session_ts: now, expires_at: new Date(now + 7 * 864e5).toISOString(),
      }));
      localStorage.setItem('commander_subscription', JSON.stringify({
        venue_id: 990001, tier, status: 'active', created_at: new Date(now).toISOString(),
      }));
      localStorage.setItem('commander_venue', JSON.stringify({
        id: 990001, name: 'Cobalt Fixture Room', timezone: 'America/Chicago',
      }));
      localStorage.setItem('commander_venue_timezone', JSON.stringify({
        venue_id: 990001, time_zone: 'America/Chicago',
      }));
      sessionStorage.removeItem('commander_explicit_logout');
    }, { role: staffRole, userId: staffUserId, tier: staffTier, fixtureOrigin: origin });

    await use({
      updateProfile: async profile => {
        venueProfile = profile;
        await page.evaluate(() => {
          const channel = new BroadcastChannel('commander-sync');
          channel.postMessage({ type: 'data-changed', entity: 'settings', tabId: 'isolated-settings-writer', ts: Date.now() });
          channel.close();
        });
      },
      open: async (path = '/commander/dashboard', options = {}) => {
        const target = new URL(path, origin);
        if (target.origin !== origin) throw new Error('Fixture navigation must stay on the local app.');
        await page.goto(target.href, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('[data-cobalt-dashboard]')).toBeVisible({ timeout: 60_000 });
        await expect(page.getByRole('heading', { name: 'Live Room Pulse', exact: true })).toBeVisible();
        if (options.waitForPulse !== false) {
          await expect(page.getByRole('button', { name: 'Open Tables: 2', exact: true })).toBeVisible();
        }
        await page.evaluate(() => document.fonts.ready);
      },
    });
    expect(uncaught, 'dashboard must not throw uncaught browser errors').toEqual([]);
  },
});

test.use({
  serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago',
  ...(process.env.CHROME_PATH ? { launchOptions: { executablePath: process.env.CHROME_PATH } } : {}),
});
test.describe.configure({ timeout: 90_000, retries: 0 });

type RouterTarget = string | { pathname?: string; query?: Record<string, unknown> };
type RecorderWindow = Window & {
  next: { router: { push: (href: RouterTarget, as?: string, options?: Record<string, unknown>) => Promise<boolean> } };
  __cobaltNavigation: string[];
};

async function recordNavigation(page: Page) {
  await page.evaluate(() => {
    const target = window as unknown as RecorderWindow;
    if (!target.next?.router) throw new Error('The local Next router was not mounted.');
    target.__cobaltNavigation = [];
    const originalPush = target.next.router.push.bind(target.next.router);
    target.next.router.push = async (href, as, options) => {
      // Category dialogs use real shallow object/query routing and history.
      if (typeof href !== 'string') return originalPush(href, as, options);
      target.__cobaltNavigation.push(href);
      return true;
    };
  });
}

async function expectNavigation(page: Page, href: string, act: () => Promise<unknown>) {
  await page.evaluate(() => { (window as unknown as RecorderWindow).__cobaltNavigation = []; });
  await act();
  await expect.poll(() => page.evaluate(() => (window as unknown as RecorderWindow).__cobaltNavigation)).toEqual([href]);
}

const roomDialog = (page: Page, title: string) => page.getByRole('dialog', { name: title, exact: true });
const roomTrigger = (page: Page, title: string) => page.getByRole('button', { name: `Open ${title} Tools`, exact: true });
const dashboardUrl = /\/commander\/dashboard$/;

for (const [width, height] of [[1170, 661], [1440, 810], [1739, 1000]]) {
  test(`approved compact landing composition at ${width}x${height}`, async ({ page, dashboard }, info) => {
    await page.setViewportSize({ width, height });
    await page.route('**/api/commander/displays/status?*', route => route.fulfill({ json: { success: true, data: Array.from({ length: 4 }, (_, i) => ({ device_id: `fixture-tv-${i}`, device_type: 'tv', is_online: false })) } }));
    await dashboard.open();
    const header = page.locator('[data-commander-header="landing"]');
    await expect(header.getByRole('link', { name: 'Smarter.Poker', exact: true })).toHaveText('Smarter.Poker');
    await expect(header.getByRole('link', { name: 'Club Commander Dashboard' })).toHaveText('Club Commander');
    await expect(header.getByRole('link', { name: 'Diamond Wallet' })).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Help For Dashboard' })).toBeVisible();
    const pulse = page.getByRole('region', { name: 'Live Room Pulse And Quick Search' });
    await expect(pulse.getByText('Room Data Online', { exact: true })).toBeVisible();
    await expect(pulse.getByRole('button', { name: 'More Actions' })).toHaveAttribute('aria-expanded', 'false');
    await expect(pulse.getByRole('button', { name: 'More Actions' })).toContainText('Room Data Online');
    await expect(pulse.getByRole('button', { name: 'Refresh Room Pulse' })).toBeHidden();
    const band = await pulse.getByRole('button', { name: /^(Open Tables|Seated Players|Waitlist Depth|Active Tournaments):/ }).evaluateAll(elements => elements.map(el => {
      const r = el.getBoundingClientRect(), css = getComputedStyle(el), divider = getComputedStyle(el, '::before');
      return { left: r.left, right: r.right, top: r.top, shadow: css.boxShadow, radius: css.borderRadius, divider: divider.width };
    }));
    expect(band).toHaveLength(4);
    for (const [index, metric] of band.entries()) {
      expect(metric.shadow).toBe('none');
      expect(metric.radius).toBe('0px');
      expect(metric.divider).toBe('1px');
      if (index) expect(Math.abs(metric.left - band[index - 1].right)).toBeLessThan(1);
      expect(metric.top).toBe(band[0].top);
    }
    await expect(pulse.getByRole('textbox', { name: 'Quick-Jump Features' })).toBeHidden();
    await expect(pulse.getByRole('button', { name: 'Open Cash Game', exact: true })).toBeHidden();
    await expect(pulse.getByRole('button', { name: 'Active Floor Calls: 0' })).toBeHidden();
    await expect(page.getByTestId('tv-offline-alert')).toContainText('4 Room TVs Are Offline');
    await expect(page.getByTestId('tv-offline-alert').getByRole('link')).toHaveAttribute('href', '/commander/displays#display-devices');
    const geometry = await page.evaluate(() => {
      const header = document.querySelector('[data-commander-header="landing"]')!.getBoundingClientRect();
      const pulse = document.querySelector('[aria-label="Live Room Pulse And Quick Search"]')!.getBoundingClientRect();
      const cards = [...document.querySelectorAll('[data-room-card]')].map(e => e.getBoundingClientRect());
      return { headerHeight: header.height, pulseHeight: pulse.height, gap: pulse.top - header.bottom,
        firstCardTop: cards[0].top, lastCardBottom: cards[5].bottom, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    expect(geometry.headerHeight).toBeLessThanOrEqual(65);
    expect(geometry.pulseHeight, 'single row Room Pulse on desktop').toBeLessThanOrEqual(75);
    expect(geometry.gap, 'no redundant venue-title row').toBeLessThanOrEqual(22);
    expect(geometry.firstCardTop).toBeLessThanOrEqual(width >= 1700 ? 220 : 205);
    expect(geometry.lastCardBottom, 'all six cards visible without scrolling at approved desktop proportions').toBeLessThanOrEqual(height);
    expect(geometry.overflow).toBeLessThanOrEqual(1);
    const railLabels = await page.getByRole('complementary', { name: 'Room Navigation' }).locator(':scope > button, :scope > details > summary').evaluateAll(elements => elements.map(element => {
      const range = document.createRange();
      const label = [...element.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
      if (!label) return { name: element.textContent, lines: 0, fits: false };
      range.selectNode(label);
      const text = range.getBoundingClientRect(), button = element.getBoundingClientRect();
      const iconsFit = [...element.querySelectorAll('svg')].every(icon => { const r = icon.getBoundingClientRect(); return r.left >= button.left && r.right <= button.right; });
      return { name: label.textContent, lines: range.getClientRects().length, fits: text.left >= button.left && text.right <= button.right && iconsFit };
    }));
    expect(railLabels).toHaveLength(7);
    expect(railLabels.filter(label => label.lines !== 1 || !label.fits)).toEqual([]);
    await page.screenshot({ path: info.outputPath(`approved-landing-${width}.png`), fullPage: true });
  });
}


test('Room Pulse does not report online when a successful response has missing metrics', async ({ page, dashboard }) => {
  await dashboard.open();
  const pulse = page.getByRole('region', { name: 'Live Room Pulse And Quick Search' });
  await expect(pulse.getByText('Room Data Online', { exact: true })).toBeVisible();
  await page.route('**/api/commander/tournaments?*', route => route.fulfill({ json: { success: true, data: {} } }));
  await pulse.getByRole('button', { name: 'More Actions', exact: true }).click();
  await pulse.getByRole('button', { name: 'Refresh Room Pulse' }).click();
  await expect(pulse.getByText('Room Data Limited', { exact: true })).toBeVisible();
  await expect(pulse.getByText('Room Data Online', { exact: true })).toHaveCount(0);
});


for (const width of [320, 360, 375, 393, 430, 768, 1024, 1440]) {
  test(`responsive dashboard at ${width}px keeps full titles, six artworks and Pulse first`, async ({ page, dashboard }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 1100 : 900 });
    await dashboard.open();
    const header = page.locator('[data-commander-header="landing"]');
    await expect(header.getByRole('link', { name: 'Club Commander Dashboard' })).toBeVisible();
    const headerOverlap = await header.evaluate(element => {
      const brand = element.querySelector('a[href="/commander/dashboard"]')!.getBoundingClientRect();
      const venue = element.querySelector('button[aria-label^="Change Club"]')!.getBoundingClientRect();
      return brand.right > venue.left && brand.left < venue.right && brand.bottom > venue.top && brand.top < venue.bottom;
    });
    expect(headerOverlap, 'Commander brand and venue selector must not overlap').toBe(false);
    await expect(page.locator('[data-cobalt-page-header]')).toHaveCount(1);
    await expect(page.locator('[data-cobalt-page-header] h1')).toHaveText('Cobalt Verified Room');
    await expect(page.locator('[data-page-help]')).toHaveCount(1);
    await expect(page.locator('[data-room-card]')).toHaveCount(6);
    await expect(page.locator('[data-room-card] button')).toHaveCount(12);
    for (const card of EXPECTED_CARDS) await expect(page.getByRole('button', {name: `All ${card.title} Tools`, exact: true})).toBeVisible();
    await expect(page.locator('[data-room-card-title]')).toHaveText(EXPECTED_CARDS.map(card => card.title));
    for (const label of ['Seated Players: 7', 'Waitlist Depth: 3', 'Active Tournaments: 2']) {
      await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible();
    }
    const moreActions = page.getByRole('button', { name: 'More Actions', exact: true });
    await expect(moreActions).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('textbox', { name: 'Quick-Jump Features' })).toBeHidden();
    await moreActions.click();
    for (const label of ['Active Floor Calls: 0', 'Daily Cage Net: $1,250']) await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Fewer Actions', exact: true }).click();
    // Clubs/casinos/home games do not display Hard Stop (Charity accounts only).
    await expect(page.getByText('Hard Stop 2:00 AM', { exact: true })).toHaveCount(0);

    for (const card of EXPECTED_CARDS) {
      const cardSection = page.locator(`[data-room-card="${card.id}"]`);
      const artwork = roomTrigger(page, card.title).locator('img');
      // The neutral desk image is deliberately replaced after compositing.
      // Scroll its persistent card instead of the image node being replaced.
      await cardSection.scrollIntoViewIfNeeded();
      await expect(artwork).toHaveCSS('object-fit', 'contain');
      if (card.id === 'waitlist') {
        await expect(page.locator('[data-venue-desk-artwork]')).toHaveAttribute('data-venue-desk-artwork', 'personalized');
        await expect.poll(() => artwork.evaluate((image: HTMLImageElement) =>
          image.complete && image.naturalWidth === 960 && image.naturalHeight === 400 && image.currentSrc.startsWith('blob:')
        )).toBe(true);
        continue;
      }
      const assetName = card.id === 'staff' ? 'operations' : card.id;
      if (assetName === 'floor' || assetName === 'operations') {
        await expect(artwork).toHaveCSS('filter', 'none');
      }
      await expect.poll(() => artwork.evaluate((image: HTMLImageElement) => ({
        // srcset width descriptors make naturalWidth density-corrected, so it
        // need not equal the file's physical 480/960 pixel width on mobile.
        loaded: image.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
        local: new URL(image.currentSrc || image.src).origin === window.location.origin,
        path: new URL(image.currentSrc || image.src).pathname,
      })), { message: `${card.title} must load its local production artwork` }).toEqual({
        loaded: true, local: true,
        path: expect.stringMatching(new RegExp(`/images/commander/cobalt-edge/${assetName}-(?:approved-)?(480|960)\\.webp$`)),
      });
    }
    await page.evaluate(() => window.scrollTo(0, 0));

    const layout = await page.evaluate(() => {
      const titles = [...document.querySelectorAll<HTMLElement>('[data-room-card-title]')].map(title => {
        const range = document.createRange();
        range.selectNodeContents(title);
        const text = range.getBoundingClientRect();
        const box = title.getBoundingClientRect();
        return {
          title: title.textContent,
          lines: [...range.getClientRects()].filter(rect => rect.width > 0).length,
          centerError: Math.abs((text.left + text.right) / 2 - (box.left + box.right) / 2),
          leftOverflow: box.left - text.left,
          rightOverflow: text.right - box.right,
          scrollOverflow: title.scrollWidth - title.clientWidth,
          fontSize: getComputedStyle(title).fontSize,
        };
      });
      const cards = [...document.querySelectorAll<HTMLElement>('[data-room-card]')].map(card => card.getBoundingClientRect());
      const pulse = document.querySelector('[aria-label="Live Room Pulse And Quick Search"]')!.getBoundingClientRect();
      return {
        titles, pulseBottom: pulse.bottom, firstCardTop: cards[0].top,
        columns: cards.filter(card => Math.abs(card.top - cards[0].top) <= 1).length,
        overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
      };
    });
    expect(layout.overflow, 'the whole page must fit the viewport horizontally').toBeLessThanOrEqual(1);
    expect(layout.pulseBottom, 'Live Room Pulse must precede the room cards').toBeLessThan(layout.firstCardTop);
    expect(layout.columns).toBe(width < 375 ? 1 : width === 1440 ? 3 : 2);
    for (const title of layout.titles) {
      expect(title.lines, `${title.title} must stay on one line`).toBe(1);
      expect(title.leftOverflow, `${title.title} left edge must be fully visible`).toBeLessThanOrEqual(0.5);
      expect(title.rightOverflow, `${title.title} right edge must be fully visible`).toBeLessThanOrEqual(0.5);
      expect(title.scrollOverflow, `${title.title} must not clip or truncate`).toBeLessThanOrEqual(1);
      if (width <= 430) expect(title.centerError, `${title.title} must be centered on mobile`).toBeLessThanOrEqual(2);
    }
    expect(new Set(layout.titles.map(title => title.fontSize)).size, 'all six titles use the same readable size').toBe(1);
    await page.screenshot({ path: info.outputPath(`cobalt-dashboard-${width}.png`), fullPage: true });
    if (width >= 360 && width <= 430) {
      // Font swap must never temporarily crop a title on a narrow phone.
      await page.addStyleTag({ content: '[data-room-card-title] { font-family: Arial, sans-serif !important; }' });
      const fallback = await page.locator('[data-room-card-title]').evaluateAll(titles => titles.map(title => {
        const range = document.createRange();
        range.selectNodeContents(title);
        const text = range.getBoundingClientRect();
        const box = title.getBoundingClientRect();
        return { title: title.textContent, overflow: Math.max(box.left - text.left, text.right - box.right),
          lines: [...range.getClientRects()].filter(rect => rect.width > 0).length };
      }));
      for (const title of fallback) {
        expect(title.lines, `${title.title} must stay on one line during fallback`).toBe(1);
        expect(title.overflow, `${title.title} must fit before the webfont loads`).toBeLessThanOrEqual(0.5);
      }
    }
  });
}

for (const viewport of [
  { width: 320, height: 568 },
  { width: 393, height: 852 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 700 },
]) {
  test(`all six illustrated tool panels fit and remain usable at ${viewport.width}px`, async ({ page, dashboard }, info) => {
    await page.setViewportSize(viewport);
    await dashboard.open();
    for (const card of EXPECTED_CARDS) {
      await roomTrigger(page, card.title).click();
      const dialog = roomDialog(page, card.title);
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('[data-cobalt-tools-hero] img')).toHaveCSS('object-fit', 'contain');
      await expect(dialog.locator('[data-cobalt-tool-title]')).toHaveText(card.features.map(([label]) => label));
      const icons = dialog.locator('img[data-poker-tool-art][aria-hidden="true"]');
      await expect(icons).toHaveCount(card.features.length);
      await expect.poll(() => icons.evaluateAll(images => images.every(image =>
        (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth === 160))).toBe(true);
      expect(await icons.evaluateAll(items => items.map(item => item.getAttribute('data-poker-tool-art')))).toEqual(card.features.map(([, href]) => href));
      expect(new Set(await icons.evaluateAll(items => items.map(item => item.getAttribute('src')))).size).toBe(card.features.length);
      const hero = dialog.locator('[data-cobalt-tools-hero]');
      await expect.poll(() => hero.locator('img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
      const close = dialog.getByRole('button', { name: 'Close Tools', exact: true });
      if (card.id !== 'reports') {
        const categoryArt = hero.locator('[data-cobalt-category-title-art]');
        await expect(categoryArt).toBeVisible();
        await expect(categoryArt).toHaveCSS('background-image', new RegExp(`/cobalt-edge/${card.id}-approved-icon\\.webp`));
        const presentation = await dialog.evaluate(async element => {
          const titleArt = element.querySelector<HTMLElement>('[data-cobalt-category-title-art]')!;
          const url = getComputedStyle(titleArt).backgroundImage.match(/url\(["']?(.*?)["']?\)/)![1];
          const image = new Image();
          image.src = url;
          await image.decode();
          const hero = element.querySelector('[data-cobalt-tools-hero]')!.getBoundingClientRect();
          const scene = element.querySelector('[data-cobalt-tools-hero] img')!.getBoundingClientRect();
          const action = element.querySelector('[data-cobalt-tool-action]')!.getBoundingClientRect();
          const copy = element.querySelector('[data-cobalt-tool-action]')!.parentElement!.getBoundingClientRect();
          return { iconLoaded: image.naturalWidth > 0, sceneRatio: scene.width / hero.width,
            actionRatio: action.width / copy.width, centerError: Math.abs((action.left + action.right - copy.left - copy.right) / 2) };
        });
        expect(presentation.iconLoaded).toBe(true);
        expect(presentation.centerError, 'Open Tool action is centered in its copy column').toBeLessThanOrEqual(1);
        if (viewport.width >= 880) {
          expect(presentation.sceneRatio, 'desktop artwork spans the approved wide hero').toBeGreaterThanOrEqual(.95);
          expect(presentation.actionRatio, 'desktop Open Tool action is compact rather than full-width').toBeLessThan(1);
        }
      }
      if (card.id === 'displays') {
        const covered = await hero.evaluate(element => {
          const labels = [...element.querySelectorAll(':scope > span, button, h2')].map(item => item.getBoundingClientRect());
          return [...element.querySelectorAll('[data-wall-screen]')].filter(item => {
            const screen = item.getBoundingClientRect();
            return labels.some(box => box.left < screen.right && box.right > screen.left &&
              box.top < screen.bottom && box.bottom > screen.top);
          }).map(item => item.getAttribute('data-wall-screen'));
        });
        expect(covered, 'all four display screens clear of hero controls and labels').toEqual([]);
      }
      const closeBefore = await close.boundingBox();
      const metrics = await dialog.evaluate(element => {
        const box = element.getBoundingClientRect();
        const body = element.querySelector<HTMLElement>('[data-cobalt-tools-scroll]')!;
        const titles = [...element.querySelectorAll<HTMLElement>('h2, [data-cobalt-tool-title]')].map(title => {
          const range = document.createRange();
          range.selectNodeContents(title);
          const text = range.getBoundingClientRect();
          const titleBox = title.getBoundingClientRect();
          const cardBox = title.closest('[data-cobalt-tool-card]')?.getBoundingClientRect() || titleBox;
          return {
            text: title.textContent,
            lines: [...range.getClientRects()].filter(rect => rect.width > 0).length,
            leftOverflow: cardBox.left - text.left,
            rightOverflow: text.right - cardBox.right,
            scrollOverflow: title.scrollWidth - title.clientWidth,
            centerError: Math.abs((text.left + text.right) / 2 - (cardBox.left + cardBox.right) / 2),
            fontSize: parseFloat(getComputedStyle(title).fontSize),
          };
        });
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, bodyOverflow: body.scrollWidth - body.clientWidth, titles };
      });
      expect(metrics.left).toBeGreaterThanOrEqual(0);
      expect(metrics.right).toBeLessThanOrEqual(viewport.width);
      expect(metrics.top).toBeGreaterThanOrEqual(0);
      expect(metrics.bottom).toBeLessThanOrEqual(viewport.height);
      expect(metrics.bodyOverflow, `${card.title} must not scroll sideways`).toBeLessThanOrEqual(1);
      for (const title of metrics.titles) {
        expect.soft(title.lines, `${title.text} must fit within three lines`).toBeLessThanOrEqual(3);
        expect.soft(title.leftOverflow, `${title.text} must stay inside its card`).toBeLessThanOrEqual(0.5);
        expect.soft(title.rightOverflow, `${title.text} must stay inside its card`).toBeLessThanOrEqual(0.5);
        expect.soft(title.scrollOverflow, `${title.text} must not clip or truncate`).toBeLessThanOrEqual(1);
        // Approved horizontal cards left-align the title beside the illustration.
        expect.soft(title.fontSize, `${title.text} must remain readable`).toBeGreaterThanOrEqual(16);
      }
      await page.screenshot({ path: info.outputPath(`cobalt-tools-${card.id}-${viewport.width}.png`) });
      const [lastLabel] = card.features[card.features.length - 1];
      const lastTool = dialog.getByRole('button', { name: lastLabel, exact: true });
      await lastTool.scrollIntoViewIfNeeded();
      await expect(lastTool).toBeInViewport();
      await expect(close).toBeInViewport();
      const closeAfter = await close.boundingBox();
      expect(closeAfter?.y, 'Close must remain fixed above the scrolling tools').toBe(closeBefore?.y);
      if (card.id === 'reports') await page.screenshot({ path: info.outputPath(`cobalt-tools-reports-end-${viewport.width}.png`) });
      await close.click();
      await expect(dialog).toHaveCount(0);
      await expect(roomTrigger(page, card.title)).toBeFocused();
    }
  });
}


test('approved Reports & System artwork, order and four-column desktop panel', async ({ page, dashboard }, info) => {
  await page.setViewportSize({ width: 1448, height: 1086 });
  await dashboard.open();
  await roomTrigger(page, 'Reports & System').click();
  const dialog = roomDialog(page, 'Reports & System');
  await expect(dialog).toBeVisible();
  const reports = EXPECTED_CARDS.find(card => card.id === 'reports')!;
  await expect(dialog.locator('[data-cobalt-tool-title]')).toHaveText(reports.features.map(([label]) => label));
  await expect(dialog.locator('[data-cobalt-tools-hero] picture img')).toHaveAttribute('src', /cobalt-dashboard-tools\/reports-hero\.webp$/);
  const icons = dialog.locator('img[data-poker-tool-art]');
  await expect(icons).toHaveCount(20);
  await expect.poll(() => icons.evaluateAll(images => images.every(node => {
    const image = node as HTMLImageElement;
    return image.complete && image.naturalWidth === 160 && image.src.includes('/cobalt-dashboard-tools/');
  }))).toBe(true);
  const geometry = await dialog.locator('[data-cobalt-tool-card]').evaluateAll(items => {
    const boxes = items.map(item => item.getBoundingClientRect());
    const frame = items[0].closest('[role="dialog"], dialog')!.getBoundingClientRect();
    return { columns: new Set(boxes.map(box => Math.round(box.x))).size,
      rows: new Set(boxes.map(box => Math.round(box.y))).size,
      finalBottom: boxes[19].bottom, frameBottom: frame.bottom };
  });
  expect(geometry.columns).toBe(4);
  expect(geometry.rows).toBe(5);
  expect(geometry.finalBottom).toBeLessThanOrEqual(geometry.frameBottom);
  await page.screenshot({ path: info.outputPath('reports-approved-desktop.png') });
});

test('all 60 launcher tools are reachable through their category dialogs', async ({ page, dashboard }) => {
  // Sixty real click/route/close cycles need a longer budget on cold CI workers.
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await dashboard.open();
  await recordNavigation(page);
  expect(EXPECTED_CARDS.reduce((count, card) => count + card.features.length, 0)).toBe(60);
  for (const card of EXPECTED_CARDS) {
    await test.step(`${card.title}: all ${card.features.length} destinations`, async () => {
      await roomTrigger(page, card.title).click();
      const dialog = roomDialog(page, card.title);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button')).toHaveCount(card.features.length + 1);
      for (const [label] of card.features) await expect(dialog.getByRole('button', { name: label, exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: 'Close Tools', exact: true }).click();
      await expect(dialog).toHaveCount(0);

      for (const [label, href] of card.features) {
        await roomTrigger(page, card.title).click();
        await expectNavigation(page, href, () => dialog.getByRole('button', { name: label, exact: true }).click());
        await expect(dialog).toBeVisible(); // The recorder intercepted navigation. The origin must still be the category.
        await dialog.getByRole('button', { name: 'Close Tools', exact: true }).click();
        await expect(page).toHaveURL(dashboardUrl);
      }
    });
  }
});

test('closing an opened tools menu leaves one Back step to the previous visit', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await dashboard.open('/commander/dashboard?visit=previous');
  await page.goto('/commander/dashboard');
  await expect(page).toHaveURL(dashboardUrl);
  for (const [trigger, category] of [
    [roomTrigger(page, 'Tournaments & Events'), 'Tournaments & Events'],
    [roomTrigger(page, 'Reports & System'), 'Reports & System'],
  ] as const) {
    await trigger.click();
    const menu = roomDialog(page, category);
    await expect(menu).toBeVisible();
    if (category === 'Tournaments & Events') {
      await menu.getByRole('button', { name: 'Free Rolls', exact: true }).click();
      await expect(page).toHaveURL(/\/commander\/freerolls$/);
      await page.getByRole('button', { name: 'Go Back', exact: true }).first().click();
      await expect(menu).toBeVisible();
    }
    await menu.getByRole('button', { name: 'Close Tools', exact: true }).click();
    await expect(menu).toHaveCount(0);
    await expect(page).toHaveURL(dashboardUrl);
  }
  // The approved landing header has World Hub, not a redundant local Back
  // control. Browser Back must still leave exactly one previous visit.
  await page.goBack();
  await expect(page).toHaveURL(/dashboard\?visit=previous$/);
});

test('closing a directly opened menu stays on the current dashboard visit', async ({ page, dashboard }) => {
  await dashboard.open('/commander/dashboard?visit=previous');
  await dashboard.open('/commander/dashboard?card=tournaments&visit=bookmarked');
  await roomDialog(page, 'Tournaments & Events').getByRole('button', { name: 'Close Tools', exact: true }).click();
  await expect(page).toHaveURL(/dashboard\?visit=bookmarked$/);
  await page.goBack();
  await expect(page).toHaveURL(/dashboard\?visit=previous$/);
});

test('the header Back restores tournament tools and query-specific pages', async ({ page, dashboard }) => {
  await dashboard.open();
  await roomTrigger(page, 'Tournaments & Events').click();
  const dialog = roomDialog(page, 'Tournaments & Events');
  for (const [label, href] of EXPECTED_CARDS.find(card => card.id === 'tournaments')!.features) {
    await dialog.getByRole('button', { name: label, exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname + url.search === href);
    if (label === 'Free Rolls' || label === 'Tournament Clocks') {
      await expect(page.getByRole('heading', { name: label, exact: true, level: 1 })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Go Back', exact: true }).first().click();
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/dashboard\?card=tournaments$/);
  }
});

test('both Back controls return a PIN-gated report to its tool menu', async ({ page, dashboard }) => {
  await dashboard.open('/commander/dashboard?card=reports');
  const menu = roomDialog(page, 'Reports & System');
  for (const name of ['Go Back', '← Back']) {
    await menu.getByRole('button', { name: 'Reports Hub', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Access Restricted' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unlock', exact: true })).toBeDisabled();
    await page.getByRole('button', { name, exact: true }).click({ timeout: 5000 });
    await expect(menu).toBeVisible();
    await expect(page).toHaveURL(/dashboard\?card=reports$/);
  }
});

test('native tools dialog traps keyboard focus and restores its opener after Escape or Close', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 393, height: 900 });
  await dashboard.open();
  const trigger = roomTrigger(page, 'Waiting List & Player Management');
  const originalOverflow = await page.evaluate(() => document.body.style.overflow);
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = roomDialog(page, 'Waiting List & Player Management');
  const close = dialog.getByRole('button', { name: 'Close Tools', exact: true });
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Player Display', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('searchbox', { name: 'Find A Tool' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Desk View', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page).toHaveURL(dashboardUrl);
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe(originalOverflow);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await close.click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page).toHaveURL(dashboardUrl);
});

test('mobile category cards and direct bookmarks open the correct full tool list', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 393, height: 900 });
  await dashboard.open();
  await roomTrigger(page, 'Tables & Floor').click();
  await expect(page).toHaveURL(/\/commander\/dashboard\?card=floor$/);
  await expect(roomDialog(page, 'Tables & Floor')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await roomTrigger(page, 'Waiting List & Player Management').click();
  await expect(page).toHaveURL(/\/commander\/dashboard\?card=waitlist$/);
  await expect(roomDialog(page, 'Waiting List & Player Management')).toBeVisible();
  await dashboard.open('/commander/dashboard?card=reports');
  await expect(roomDialog(page, 'Reports & System')).toBeVisible();
  await expect(roomDialog(page, 'Reports & System').getByRole('button')).toHaveCount(21);
});

test('the same category reopens after closing and browser Back closes an open category', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 393, height: 900 });
  await dashboard.open();
  const floor = roomTrigger(page, 'Tables & Floor');
  for (let opening = 0; opening < 2; opening += 1) {
    await floor.click();
    const dialog = roomDialog(page, 'Tables & Floor');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close Tools', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(dashboardUrl);
    await expect(floor).toBeFocused();
  }
  const trigger = roomTrigger(page, 'Tournaments & Events');
  await trigger.click();
  await expect(roomDialog(page, 'Tournaments & Events')).toBeVisible();
  await expect(page).toHaveURL(/\/commander\/dashboard\?card=tournaments$/);
  await page.goBack();
  await expect(page).toHaveURL(dashboardUrl);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await page.setViewportSize({ width: 1440, height: 1000 });
  const reports = roomTrigger(page, 'Reports & System');
  for (let opening = 0; opening < 2; opening += 1) {
    await reports.click();
    await expect(roomDialog(page, 'Reports & System')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(dashboardUrl);
    await expect(reports).toBeFocused();
  }
});

test('keyboard feature search and all five quick actions dispatch their preserved routes', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 393, height: 900 });
  await dashboard.open();
  await recordNavigation(page);
  const search = page.getByRole('textbox', { name: 'Quick-Jump Features', exact: true });
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await search.fill('Revenue Report');
  await expect(page.getByRole('heading', { name: 'Search Results', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Revenue Report', exact: true })).toHaveCount(1);
  const revenueArt = page.getByRole('button', { name: 'Revenue Report', exact: true }).locator('img[data-poker-tool-art]');
  await expect(revenueArt).toHaveAttribute('src', /\/poker-tools\/reports-revenue\.webp$/);
  await expect.poll(() => revenueArt.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(160);
  await expect(page.locator('[data-room-card]')).toHaveCount(0);
  await expectNavigation(page, '/commander/reports/revenue', () => search.press('Enter'));
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).not.toBeFocused();
  await expect(page.locator('[data-room-card]')).toHaveCount(6);

  await page.getByRole('button', { name: 'Fewer Actions', exact: true }).click();
  const more = page.getByRole('button', { name: 'More Actions', exact: true });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('group', { name: 'More Quick Launch Actions', exact: true, includeHidden: true })).toBeHidden();
  await more.click();
  await expect(page.getByRole('button', { name: 'Fewer Actions', exact: true })).toHaveAttribute('aria-expanded', 'true');
  const pulse = page.getByRole('region', { name: 'Live Room Pulse And Quick Search', exact: true });
  for (const [label, href] of QUICK_ACTIONS) {
    await expectNavigation(page, href, () => pulse.getByRole('button', { name: label, exact: true }).click());
  }
});

test('page help loads its tutorial and preserves Back, repeated Start, Escape and opener focus', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 393, height: 900 });
  await dashboard.open();
  const help = page.getByRole('button', { name: 'Help For Dashboard', exact: true });
  await help.click();
  await expect(help).toHaveAttribute('aria-expanded', 'true');
  const dialog = page.getByRole('dialog', { name: 'Dashboard', exact: true });
  const intro = 'The Room At A Glance: Open Tables, Seated Players, The Waitlist And The Business Day.';
  const firstStep = 'Open A Room Card To Access All Its Tools.';
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('About This Page', { exact: true })).toBeVisible();
  await expect(dialog.getByText(intro, { exact: true })).toBeVisible();
  const start = dialog.getByRole('button', { name: 'Start Tutorial', exact: true });
  // The deferred dialog body has loaded only when its real tutorial control is usable.
  await expect(start).toBeVisible();
  await start.click();
  await expect(dialog.getByText(/^Step 1 Of [1-9]\d*$/)).toBeVisible();
  await expect(dialog.getByText(firstStep, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog.getByText('About This Page', { exact: true })).toBeVisible();
  await expect(dialog.getByText(intro, { exact: true })).toBeVisible();
  await start.click();
  await expect(dialog.getByText(/^Step 1 Of [1-9]\d*$/)).toBeVisible();
  await expect(dialog.getByText(firstStep, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(help).toHaveAttribute('aria-expanded', 'false');
  await expect(help).toBeFocused();
  await expect(page.locator('[data-tutorial-focus]')).toHaveCount(0);
});

test.describe('dealer permissions', () => {
  test.use({ staffRole: 'dealer' });

  test('cards, dialogs, search and quick actions expose only permitted tools', async ({ page, dashboard }) => {
    await page.setViewportSize({ width: 393, height: 900 });
    await dashboard.open();
    await expect(page.locator('[data-room-card-title]')).toHaveText(['Tables & Floor', 'Staff & Operations']);
    await page.getByRole('button', { name: 'More Actions', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open Cash Game', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add Walk-In', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Clock-In / Out', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Fewer Actions', exact: true }).click();
    await roomTrigger(page, 'Tables & Floor').click();
    const floor = roomDialog(page, 'Tables & Floor');
    await expect(floor.getByRole('button')).toHaveCount(2);
    await expect(floor.getByRole('button', { name: 'Table Tablets', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(floor).toHaveCount(0);
    await roomTrigger(page, 'Staff & Operations').click();
    const staff = roomDialog(page, 'Staff & Operations');
    await expect(staff.getByRole('button')).toHaveCount(2);
    await expect(staff.getByRole('button', { name: 'Clock-In / Out', exact: true })).toBeVisible();
    await expect(staff.getByRole('button', { name: 'Cashier', exact: true })).toHaveCount(0);
    await expect(staff.getByRole('button', { name: 'Employee Maintenance', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(staff).toHaveCount(0);
    await page.getByRole('button', { name: 'More Actions', exact: true }).click();
    await page.getByRole('textbox', { name: 'Quick-Jump Features', exact: true }).fill('Revenue Report');
    await expect(page.getByText('No Tools Match Your Search.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Revenue Report', exact: true })).toHaveCount(0);
  });

  test('desktop and mobile dashboard respect available categories, including direct forbidden bookmarks', async ({ page, dashboard }) => {
    await page.setViewportSize({ width: 393, height: 900 });
    await dashboard.open();
    await expect(page.locator('[data-room-card-title]')).toHaveText(['Tables & Floor', 'Staff & Operations']);
    await roomTrigger(page, 'Tables & Floor').click();
    const floor = roomDialog(page, 'Tables & Floor');
    await expect(floor.getByRole('button')).toHaveCount(2);
    await expect(floor.getByRole('button', { name: 'Table Tablets', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(floor).toHaveCount(0);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await dashboard.open('/commander/dashboard?card=reports');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Revenue Report', exact: true })).toHaveCount(0);
    await expect(page.locator('[data-room-card-title]')).toHaveText(['Tables & Floor', 'Staff & Operations']);
  });
});

const venueHeading = (page: Page) => page.locator('[data-cobalt-page-header] h1');
const deskArtwork = (page: Page) => page.locator('[data-venue-desk-artwork]');
async function readyDesk(page: Page) {
  await expect(deskArtwork(page)).toHaveAttribute('data-venue-desk-artwork', 'personalized');
  const image = deskArtwork(page).locator('img');
  await expect.poll(() => image.evaluate((node: HTMLImageElement) =>
    node.complete && node.naturalWidth === 960 && node.naturalHeight === 400 && node.currentSrc.startsWith('blob:')
  )).toBe(true);
  return image;
}

const settingsPath = (url: URL) => /^\/api\/(?:commander\/)?settings$/.test(url.pathname);

test('an unrelated cached venue never supplies the heading or desk while the active profile loads', async ({ page, dashboard }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(settingsPath, async route => {
    await gate;
    await route.fulfill({ json: { success: true, data: {
      ...(API_FIXTURES['/settings'] as Record<string, unknown>),
      venue_profile: { id: 990001, name: 'Cobalt Verified Room' },
    } } });
  });
  await page.addInitScript(() => {
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990099, name: 'Another Venue Must Never Appear' }));
  });
  try {
    // Pulse waits for settings as part of its snapshot. Assert this deliberate
    // loading state before releasing settings, then check the finished Pulse.
    await dashboard.open(undefined, { waitForPulse: false });
    await expect(venueHeading(page)).toHaveText('Club Commander');
    await expect(deskArtwork(page)).toHaveAttribute('data-venue-desk-artwork', 'neutral');
    await expect(page.getByText('Another Venue Must Never Appear', { exact: true })).toHaveCount(0);
    release();
    await expect(venueHeading(page)).toHaveText('Cobalt Verified Room');
    await expect(page.getByRole('button', { name: 'Open Tables: 2', exact: true })).toBeVisible();
    await readyDesk(page);
  } finally { release(); }
});

test('a settings rename updates the heading and raster and releases the previous private image', async ({ page, dashboard }) => {
  await dashboard.open();
  await expect(venueHeading(page)).toHaveText('Cobalt Verified Room');
  const image = await readyDesk(page);
  const oldImage = await image.getAttribute('src');
  await dashboard.updateProfile({ id: 990001, name: 'Riverfront Charity Poker' });
  await expect(venueHeading(page)).toHaveText('Riverfront Charity Poker');
  await readyDesk(page);
  await expect(image).not.toHaveAttribute('src', oldImage!);
  expect(await page.evaluate(async url => {
    try { await fetch(url!); return false; } catch { return true; }
  }, oldImage), 'superseded private image must be revoked').toBe(true);

  await dashboard.updateProfile({ id: 990002, name: 'Wrong Response Venue' });
  await expect(venueHeading(page)).toHaveText('Riverfront Charity Poker');
  await expect(page.getByText('Wrong Response Venue', { exact: true })).toHaveCount(0);
});

test('a venue switch rejects a delayed previous-venue settings response', async ({ page, dashboard }) => {
  await dashboard.open();
  await readyDesk(page);
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const oldRequest = new Promise<void>(resolve => { started = resolve; });
  await page.route(settingsPath, async route => {
    const id = new URL(route.request().url()).searchParams.get('venue_id');
    if (id === '990001') {
      started();
      await gate;
      await route.fulfill({ json: { success: true, data: { venue_profile: { id: 990001, name: 'Late Previous Venue' } } } }).catch(() => {});
    } else {
      await route.fulfill({ json: { success: true, data: { venue_profile: { id: 990002, name: 'New Home Game' } } } });
    }
  });
  try {
    await dashboard.updateProfile({ id: 990001, name: 'Late Previous Venue' });
    await oldRequest;
    await page.evaluate(() => {
      const staff = JSON.parse(localStorage.getItem('commander_staff')!);
      staff.venue_id = 990002;
      localStorage.setItem('commander_staff', JSON.stringify(staff));
      window.dispatchEvent(new StorageEvent('storage', { key: 'commander_staff' }));
    });
    await expect(venueHeading(page)).toHaveText('New Home Game');
    await readyDesk(page);
    release();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(venueHeading(page)).toHaveText('New Home Game');
    await expect(page.getByText('Late Previous Venue', { exact: true })).toHaveCount(0);
  } finally { release(); }
});

test('complete Unicode and long venue names stay accessible without markup or page overflow', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await dashboard.open();
  for (const name of [
    'Caf\u00e9 & Friends \u0646\u0627\u062f\u064a \u0627\u0644\u0628\u0648\u0643\u0631',
    '<img src=x onerror="window.__deskInjected=true">',
    'The Metropolitan Charity Poker and Community Home Game '.repeat(4).trim(),
  ]) {
    await dashboard.updateProfile({ id: 990001, name });
    await expect(venueHeading(page)).toHaveText(name);
    await readyDesk(page);
    // The approved masthead now contains the actual club-selector button.
    // The venue label itself must stay text-only, never executable markup.
    const label = venueHeading(page).locator('button > span');
    await expect(label).toHaveText(name);
    await expect(label.locator('*')).toHaveCount(0);
    await expect(venueHeading(page).locator('img, script, iframe, [onerror]')).toHaveCount(0);
    expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => Boolean((window as Window & { __deskInjected?: boolean }).__deskInjected))).toBe(false);
  }
  await dashboard.updateProfile({ id: 990001, name: '   ' });
  await expect(venueHeading(page)).toHaveText('Club Commander');
  await expect(deskArtwork(page)).toHaveAttribute('data-venue-desk-artwork', 'neutral');
  await expect(deskArtwork(page).locator('img')).not.toHaveAttribute('src', /^blob:/);
});

test('a failed composition keeps the real venue heading and usable neutral desk artwork', async ({ page, dashboard }) => {
  await page.route(/\/images\/commander\/cobalt-edge\/waitlist-960\.webp/, async route => {
    if (route.request().resourceType() === 'fetch') await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Unavailable' });
    else await route.continue();
  });
  const failed = page.waitForEvent('console', message => message.text().includes('Desk artwork unavailable'));
  await dashboard.open();
  await failed;
  await expect(venueHeading(page)).toHaveText('Cobalt Verified Room');
  await expect(deskArtwork(page)).toHaveAttribute('data-venue-desk-artwork', 'neutral');
  await expect.poll(() => deskArtwork(page).locator('img').evaluate((image: HTMLImageElement) =>
    image.complete && image.naturalWidth > 0 && !image.currentSrc.startsWith('blob:')
  )).toBe(true);
});

test('switching venues updates tier locks and hides the prior charity room closing time even when settings fail', async ({ page, dashboard }) => {
  await dashboard.open();
  // Enterprise/club tier does not show Hard Stop; switch to charity to verify it renders and then clears on venue switch.
  await page.evaluate(() => {
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'charity', status: 'active' }));
    window.dispatchEvent(new Event('commander:staff-session-refreshed'));
  });
  await expect(page.getByText('Hard Stop 2:00 AM', { exact: true })).toBeVisible();
  await roomTrigger(page, 'Reports & System').click();
  const dialog = roomDialog(page, 'Reports & System');
  await expect(dialog.getByRole('button', { name: 'Revenue Report', exact: true })).toBeVisible();
  await page.route(settingsPath, route => route.fulfill({ status: 503, json: { success: false, error: 'Unavailable' } }));

  await page.evaluate(() => {
    const staff = JSON.parse(localStorage.getItem('commander_staff')!);
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990002, tier: 'home_game', status: 'active' }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990002, name: 'Switched Home Game' }));
    localStorage.setItem('commander_staff', JSON.stringify({ ...staff, venue_id: 990002 }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'commander_staff' }));
  });
  await expect(venueHeading(page)).toHaveText('Switched Home Game');
  await expect(page.getByText('Hard Stop 2:00 AM', { exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Revenue Report (Upgrade Required)', exact: true }).click();
  const upgrade = page.getByRole('dialog', { name: 'Upgrade Required', exact: true });
  await expect(upgrade).toContainText('Revenue Report Requires The Charity Plan At $199/month');
  await upgrade.getByRole('button', { name: 'Maybe Later' }).click();
  await expect(dialog).toBeVisible();

  await page.evaluate(() => {
    const staff = JSON.parse(localStorage.getItem('commander_staff')!);
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active' }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Cobalt Verified Room' }));
    localStorage.setItem('commander_staff', JSON.stringify({ ...staff, venue_id: 990001 }));
    window.dispatchEvent(new Event('commander:staff-session-refreshed'));
  });
  await expect(venueHeading(page)).toHaveText('Cobalt Verified Room');
  await expect(dialog.getByRole('button', { name: 'Revenue Report', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
});

base('both staff menus switch accounts and open staff tabs follow the selected club', async ({ page, context, baseURL }) => {
  const origin = localOrigin(baseURL);
  const clubs = [{ venue_id: 10, venue: { name: 'First Club' } }, { venue_id: 20, venue: { name: 'Second Club' } }];
  let discoveryAvailable = false;
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/my-commander-accounts')) {
      return route.fulfill({ status: discoveryAvailable ? 200 : 503, json: { clubs, staff_venues: [] } });
    }
    if (url.pathname.endsWith('/check-subscription')) {
      const id = route.request().postDataJSON().preferred_venue_id;
      const club = clubs.find(c => c.venue_id === Number(id))!;
      return route.fulfill({ json: {
        subscription: { ...club, tier: 'club', status: 'active' },
        staff_session: { user_id: 'fixture', venue_id: club.venue_id, role: club.venue_id === 10 ? 'owner' : 'floor', sig: 'fixture', session_ts: Date.now() },
      } });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { success: true, data: {} } });
    if (url.origin !== origin) return fulfillExternal(route);
    return route.continue();
  });
  await context.addInitScript(() => {
    if (localStorage.getItem('commander_staff')) return;
    localStorage.setItem('commander_staff', JSON.stringify({ user_id: 'fixture', venue_id: 10, role: 'owner', venue_name: 'First Club', sig: 'fixture', session_ts: Date.now() }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 10, tier: 'club', status: 'active' }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 10, name: 'First Club' }));
    localStorage.setItem('smarter-poker-auth', JSON.stringify({ access_token: 'fixture', refresh_token: 'fixture', expires_at: Math.floor(Date.now()/1000)+3600, user: { id: 'fixture' } }));
  });
  const other = await context.newPage();
  await other.goto(origin + '/commander/waitlist/desk');
  await page.goto(origin + '/commander/waitlist/desk');
  const menu = page.getByRole('button', { name: /open menu|open navigation/i }).first();
  const picker = page.getByRole('button', { name: 'Change Accounts' });
  await menu.click();
  await picker.click();
  await expect(page.getByText(/Could Not Load Accounts/i)).toBeVisible();
  await picker.click();
  discoveryAvailable = true;
  await picker.click();
  await expect(page.getByRole('button', { name: 'First Club (Current)' })).toBeDisabled();
  await page.getByRole('button', { name: 'Second Club', exact: true }).click();
  await expect(page).toHaveURL(/\/commander\/dashboard$/);
  await expect(other).toHaveURL(/\/commander\/dashboard$/);
  await page.goto(origin + '/commander/settings');
  await expect(page.getByText('Access Restricted', { exact: true })).toBeVisible();
  await page.goto(origin + '/commander/dashboard');
  await menu.click();
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
  await picker.click();
  await expect(page.getByRole('button', { name: 'Second Club (Current)' })).toBeDisabled();
  await page.getByRole('button', { name: 'First Club', exact: true }).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('commander_staff') || 'null')?.venue_id === 10);
  await page.getByRole('button', { name: 'More Actions', exact: true }).click();
  await page.getByRole('button', { name: 'Sign-In Club' }).click();
  await page.getByLabel('Sign-In Preference').selectOption('ask');
  await page.getByRole('button', { name: 'Save Preference' }).click();
  await expect(page).toHaveURL(/\/commander\/dashboard$/);
  await page.goto(origin + '/commander/login');
  await expect(page).toHaveURL(/\/commander\/choose-club$/);
  await page.getByLabel('Club', { exact: true }).selectOption('20');
  await page.getByRole('button', { name: 'Open Club' }).click();
  await expect(page).toHaveURL(/\/commander\/dashboard$/);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('commander_staff') || 'null')?.role === 'floor');
  await page.getByRole('button', { name: 'More Actions', exact: true }).click();
  await page.getByRole('button', { name: 'Sign-In Club' }).click();
  await page.getByLabel('Sign-In Preference').selectOption('10');
  await page.getByRole('button', { name: 'Save Preference' }).click();
  await expect(page).toHaveURL(/\/commander\/dashboard$/);
  await page.goto(origin + '/auth/sso');
  await expect(page).toHaveURL(/\/commander\/dashboard$/);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('commander_staff') || 'null')?.venue_id === 10);
});

test('floor staff can open table details, edit the map, filter calls and inspect tablet pairing', async ({ page, dashboard }) => {
  await dashboard.open();
  await page.route('**/api/commander/tables?**', route => route.fulfill({ json: { success: true, data: { tables: [
    { id: 'table-seven', table_number: 7, table_name: 'Featured', max_seats: 9, status: 'available' },
  ] } } }));
  await page.goto('/commander/floor');
  await page.getByRole('button', { name: 'Table 7 Details' }).click();
  await expect(page.getByRole('button', { name: 'Table 7 Details' })).toHaveAttribute('aria-expanded', 'true');
  await page.goto('/commander/floor');
  await page.getByRole('button', { name: 'Edit Layout' }).click();
  await page.getByRole('button', { name: 'Auto-Arrange Grid' }).click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('button', { name: 'Edit Layout' })).toBeVisible();
  await page.goto('/commander/floor-calls');
  await page.getByRole('button', { name: 'New Call', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  await page.goto('/commander/table-tablets');
  await page.getByRole('button', { name: 'Tablet Assignment' }).click();
  await expect(page.getByRole('link', { name: 'Preview In New Tab' }).first()).toHaveAttribute('href', /tablet\/7\?venue=990001&preview=1$/);
});

// Slow tablet budgets (ms) at 768px, 48 tables, 80 ms latency, 6/1.5 Mbps and
// a 4x CPU slowdown. Re-measured 2026-12-15 after #434/#593/#648/#684/#691
// (with React.memo FloorTableCard): local Chromium find 394-439, details
// 414-453, newCall 1051; ubuntu-latest CI find 673-1086, details 657-1179,
// newCall 1282-2705. Budgets keep ~3x headroom for slower CI hosts; tighten,
// never loosen, without a new measurement.
const SLOW_TABLET_BUDGET_MS = { find: 1500, details: 1500, newCall: 3500 };

for (const width of [390, 768, 1440]) {
  test(`populated floor navigation and room fit at ${width}px`, async ({ dashboard, page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await dashboard.open();
    const tables = Array.from({ length: 48 }, (_, index) => ({
      id: `peak-table-${index + 1}`, table_number: index + 1, table_name: `Table ${index + 1}`,
      max_seats: 9, status: 'in_use', seated_count: 8,
      features: { held_seats: { 9: true } },
      commander_games: [{ id: `game-${index}`, game_type: 'NLH', stakes: '$1/$2', status: 'running' }],
    }));
    const games = tables.map(t => ({ ...t.commander_games[0], table_id: t.id, current_players: 8, max_players: 9 }));
    await page.route('**/api/commander/tables?**', route =>
      route.fulfill({ json: { success: true, data: { tables } } }));
    await page.route('**/api/commander/games/venue/**', route =>
      route.fulfill({ json: { success: true, data: { games } } }));
    const start = Date.now();
    await page.goto('/commander/floor?tableId=peak-table-48');
    const room = page.getByRole('region', { name: 'Room layout' });
    const table = room.getByRole('button', { name: 'Table 48 Details' });
    await expect(table).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Held seats: 9')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Table Assignment' })).toHaveAttribute('href', '/commander/table-assignments?tableId=peak-table-48');
    await expect(page.getByRole('link', { name: 'Table Tablet' })).toHaveAttribute('href', '/commander/table-tablets?tableId=peak-table-48');
    info.annotations.push({ type: 'fixture elapsed ms to selected table', description: String(Date.now() - start) });
    await expect.poll(() => room.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Close Table Actions' }).click();
    await page.getByRole('button', { name: 'Fit Room' }).click();
    await expect.poll(() => room.evaluate(el => Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight))).toBeLessThanOrEqual(1);
    await expect(room.getByRole('button', { name: /Table \d+ Details/ })).toHaveCount(48);
    if (width === 768 && info.project.name === 'chromium') {
      const network = await page.context().newCDPSession(page);
      await network.send('Network.enable');
      await network.send('Network.emulateNetworkConditions', {
        offline: false, latency: 80, downloadThroughput: 750_000, uploadThroughput: 187_500,
      });
      let requests = 0;
      const cacheHits = new Set<string>();
      network.on('Network.requestWillBeSent', () => { requests += 1; });
      network.on('Network.requestServedFromCache', e => cacheHits.add(e.requestId));
      network.on('Network.responseReceived', e => {
        if (e.response.fromDiskCache || e.response.fromPrefetchCache) cacheHits.add(e.requestId);
      });
      const samples: number[] = [];
      for (const n of [5, 21, 37, 46, 48]) {
        const before = performance.now();
        await room.getByRole('button', { name: `Table ${n} Details` }).click();
        await expect(page.getByRole('navigation', { name: `Tools for table ${n}` })).toBeVisible();
        samples.push(Math.round(performance.now() - before));
        await page.getByRole('button', { name: 'Close Table Actions' }).click();
      }
      // A slow tablet: the same network plus a CPU four times slower. Each
      // floor step must stay under its threshold (measured locally, with
      // headroom; see the "Slow tablet timings" log line).
      await network.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const slow = { findMs: [] as number[], detailsMs: [] as number[], newCallMs: 0 };
      for (const n of [7, 30, 47]) {
        let before = performance.now();
        await room.getByRole('button', { name: `Table ${n} Details` }).click();
        await expect(page.getByRole('navigation', { name: `Tools for table ${n}` })).toBeVisible();
        slow.findMs.push(Math.round(performance.now() - before));
        await page.getByRole('button', { name: 'Close Table Actions' }).click();
        const details = room.getByRole('button', { name: `Table ${n + 1} Details` });
        await details.scrollIntoViewIfNeeded();
        before = performance.now();
        await details.click();
        await expect(details).toHaveAttribute('aria-expanded', 'true');
        slow.detailsMs.push(Math.round(performance.now() - before));
        await page.getByRole('button', { name: 'Close Table Actions' }).click();
      }
      // A floor call raised from another tab reaches this map through the
      // same-browser change channel (broadcastChange in useCommanderSync).
      const newCall = { id: 'slow-tablet-call', table_number: 21, priority: 'urgent', reason: 'chip_fill', status: 'pending', created_at: new Date().toISOString() };
      await page.route('**/api/commander/floor-calls?**', route => route.fulfill({ json: { success: true, data: [newCall] } }));
      const callBadge = room.getByText('Urgent · Chip Fill');
      await expect(callBadge).toHaveCount(0);
      const raised = performance.now();
      await page.evaluate(() => {
        const channel = new BroadcastChannel('commander-sync');
        channel.postMessage({ type: 'data-changed', entity: 'floor_calls', tabId: 'slow-tablet-other-tab', ts: Date.now() });
        channel.close();
      });
      await expect(callBadge).toBeVisible();
      slow.newCallMs = Math.round(performance.now() - raised);
      await network.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      const report = { width, tables: tables.length, latencyMs: 80, downMbps: 6, upMbps: 1.5,
        warmSelectionMs: samples, observedNetworkRequests: requests, observedHttpCacheHits: cacheHits.size };
      console.info('Local tablet fixture measurements', JSON.stringify(report));
      const slowReport = { width, tables: tables.length, cpuSlowdown: 4, latencyMs: 80, downMbps: 6, ...slow,
        thresholdsMs: SLOW_TABLET_BUDGET_MS };
      console.info('Slow tablet timings', JSON.stringify(slowReport));
      await info.attach('slow-tablet-profile', { body: JSON.stringify(slowReport), contentType: 'application/json' });
      await info.attach('tablet-network-profile', { body: JSON.stringify(report), contentType: 'application/json' });
      await network.detach();
      expect(Math.max(...slow.findMs), 'find a table').toBeLessThan(SLOW_TABLET_BUDGET_MS.find);
      expect(Math.max(...slow.detailsMs), 'open table details').toBeLessThan(SLOW_TABLET_BUDGET_MS.details);
      expect(slow.newCallMs, 'see a new floor call').toBeLessThan(SLOW_TABLET_BUDGET_MS.newCall);
    }
    await page.goto('/commander/tables');
    await expect(page.getByRole('link', { name: 'Manage Must-Move' })).toHaveAttribute('href', '/commander/must-move');
    await page.getByRole('textbox', { name: 'Search Table, Game, Or Player' }).fill('48');
    // A headcount alone cannot identify which chairs are occupied or safe to assign.
    await expect(page.getByRole('button', { name: 'Table 48 Seat 1 Unconfirmed' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Table 48 Seat 9 Held' })).toBeVisible();
    await page.getByRole('button', { name: 'Tools for Table 48' }).click();
    await page.getByRole('link', { name: 'Locate On Floor Map' }).click();
    await expect(room.getByRole('button', { name: 'Table 48 Details' })).toHaveAttribute('aria-expanded', 'true');
  });
}


test('floor layers retain raised controls when selected on phone and desktop', async ({ page, dashboard }, info) => {
  await dashboard.open();
  await page.goto('/commander/floor');
  const modes = page.getByRole('group', { name: 'Floor Map Filter' });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const label of ['All', 'Open Seats', 'Floor Calls']) {
      const button = modes.getByRole('button', { name: new RegExp('^' + label) });
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      const shadow = await button.evaluate(el => getComputedStyle(el).boxShadow);
      const edges = shadow.replace(/rgba?\([^)]*\)/g, '').split(',').map(value => ({
        inset: value.includes('inset'), y: Number.parseFloat(value.replace('inset', '').trim().split(/\s+/)[1]),
      }));
      expect(edges.some(edge => edge.inset && edge.y >= 1), label + ' upper edge').toBe(true);
      expect(edges.some(edge => !edge.inset && edge.y >= 2), label + ' lower edge').toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('floor-layer-controls-' + width + '.jpg') });
  }
});

test('floor bookmark opens actionable alerts and distinguishes an unavailable feed', async ({ page, dashboard }) => {
  // One combined read: an urgent unclaimed call, and the dealer feed unavailable.
  await page.route('**/api/commander/floor/attention?**', route => route.fulfill({ json: {
    success: true,
    feeds: {
      ...FLOOR_ATTENTION_EMPTY,
      calls: { rows: [{ href: '/commander/floor-calls?callId=call-12', label: 'Table 12 · Urgent Dealer Relief', detail: 'Unclaimed · 2 min', rank: 0 }] },
      dealers: { unavailable: true },
    },
  } }));
  await dashboard.open('/commander/dashboard?card=floor');
  const alerts = page.getByRole('region', { name: 'Needs Attention' });
  await expect(alerts.getByRole('link').first()).toHaveCSS('box-shadow', /inset.*0px 2px 2px/);
  await expect(alerts.getByRole('link', { name: /Table 12/ })).toHaveAttribute('href', '/commander/floor-calls?callId=call-12');
  await expect(alerts.getByText(/Dealer Coverage Unavailable/)).toBeVisible();
  await expect(alerts.getByText('No outstanding alerts.')).toHaveCount(0);
});

test('a floor page keeps its last tables when a refresh fails and follows a club switch from another tab', async ({ page, dashboard }) => {
  await dashboard.open();
  let failing = false;
  await page.route('**/api/commander/tables?**', route => route.fulfill(failing
    ? { status: 503, json: { success: false, error: 'Table feed unavailable' } }
    : { json: { success: true, data: { tables: [{ id: 'kept-7', table_number: 7, table_name: 'Kept', max_seats: 9, status: 'available' }] } } }));
  await page.goto('/commander/floor');
  const room = page.getByRole('region', { name: 'Room layout' });
  await expect(room.getByRole('button', { name: 'Table 7 Details' })).toBeVisible();
  failing = true;
  await page.evaluate(() => {
    const channel = new BroadcastChannel('commander-sync');
    channel.postMessage({ type: 'data-changed', entity: 'tables', tabId: 'resilience-other-tab', ts: Date.now() });
    channel.close();
  });
  const banner = page.locator('[data-stale-banner]');
  // The fixture clock is 12:00 PM in the venue zone.
  await expect(banner).toHaveText('Not Updated Since 12:00 PM. Retry');
  await expect(room.getByRole('button', { name: 'Table 7 Details' })).toBeVisible();
  await expect(page.getByText('Table feed unavailable')).toHaveCount(0);
  failing = false;
  await banner.getByRole('button', { name: 'Retry' }).click();
  await expect(banner).toHaveCount(0);

  await page.evaluate(() => {
    const staff = JSON.parse(localStorage.getItem('commander_staff')!);
    localStorage.setItem('commander_staff', JSON.stringify({ ...staff, venue_id: 990002, venue_name: 'Second Fixture Room' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'commander_staff' }));
  });
  await expect(page.getByText('Switched To Second Fixture Room')).toBeVisible();
  await expect(page).toHaveURL(/\/commander\/floor$/);
  await expect(room.getByRole('button', { name: 'Table 7 Details' })).toBeVisible();
});

test('room counts distinguish delayed, failed and empty reads', async ({ page, dashboard }) => {
  await dashboard.open();
  let release!: () => void;
  const pending = new Promise<void>(done => { release = done; });
  let failed = true;
  await page.route('**/api/commander/tables?**', async route => {
    await pending;
    await route.fulfill(failed
      ? { status: 503, json: { success: false, error: 'Table feed unavailable' } }
      : { json: { success: true, data: { tables: [] } } });
  });
  await page.goto('/commander/floor');
  try {
    await expect(page.getByText('Loading Floor Map…')).toBeVisible();
    await expect(page.getByText('0 Tables', { exact: false })).toHaveCount(0);
  } finally { release(); }
  await expect(page.getByText('Table feed unavailable')).toBeVisible();
  await expect(page.getByText('No Tables In This Room Yet.')).toHaveCount(0);
  failed = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText('No Tables In This Room Yet.')).toBeVisible();
});

test('saved and discarded floor layouts across two staff contexts', async ({ page, browser, context, dashboard, baseURL }) => {
  await dashboard.open();
  const origin = localOrigin(baseURL);
  const second = await browser.newContext({ baseURL: origin, storageState: await context.storageState(), serviceWorkers: 'block' });
  try {
    await second.addInitScript(() => {
      const staff = JSON.parse(localStorage.getItem('commander_staff') || '{}');
      if (staff.id) localStorage.setItem('commander_staff', JSON.stringify({ ...staff, id: 'local-second-floor', role: 'floor' }));
    });
    // This second staff profile has its own storage and browser events.
    await second.routeWebSocket('**/*', socket => socket.close());
    await second.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/rest/v1/') || url.pathname.startsWith('/auth/')) {
        return route.fulfill({ json: { success: true, data: {} } });
      }
      if (url.origin !== origin) return fulfillExternal(route);
      return route.continue();
    });
    const observer = await second.newPage();
    await observer.clock.install();
    const row = { id: 'layout-table-7', table_number: 7, status: 'available', max_seats: 9, position_x: 200, position_y: 160, rotation: 0 };
    let writes = 0;
    let pauseNextRead = false;
    let releaseOldRead: (() => void) | undefined;
    let releaseFreshRead: (() => void) | undefined;
    for (const client of [page, observer]) {
      await client.route(/\/api\/commander\/tables(?:\?.*)?$/, async route => {
        const req = route.request();
        if (req.method() === 'PATCH') {
          const body = req.postDataJSON();
          expect(body.venue_id).toBe(990001);
          expect(body.updates).toHaveLength(1);
          expect(body.updates[0].id).toBe(row.id);
          const { expected, ...layout } = body.updates[0];
          if (!['position_x', 'position_y', 'rotation'].every(key => expected[key] === row[key])) {
            return route.fulfill({ status: 409, json: { success: false, data: {
              updated: 0, failed: 1, failedIds: [row.id], conflictIds: [row.id],
            } } });
          }
          Object.assign(row, layout);
          writes += 1;
          return route.fulfill({ json: { success: true, data: { updated: 1, failed: 0, failedIds: [] } } });
        }
        const snapshot = { ...row };
        if (client === page && pauseNextRead) {
          pauseNextRead = false;
          await new Promise<void>(resolve => { releaseOldRead = resolve; });
          return route.fulfill({ json: { success: true, data: { tables: [snapshot] } } });
        }
        if (client === page && releaseOldRead && !releaseFreshRead) {
          await new Promise<void>(resolve => { releaseFreshRead = resolve; });
        }
        return route.fulfill({ json: { success: true, data: { tables: [snapshot] } } });
      });
      await client.goto('/commander/floor');
      await expect(client.getByRole('button', { name: 'Table 7 Details' })).toHaveCSS('left', '200px');
    }
    await page.getByRole('button', { name: 'Edit Layout' }).click();
    await page.getByRole('button', { name: 'Auto-Arrange Grid' }).click();
    await expect(page.locator('#floor-table-layout-table-7')).toHaveCSS('left', '40px');
    await expect(page.locator('#floor-table-layout-table-7 [data-floor-table-face]')).toHaveCSS('box-shadow', /inset.*0px [2-9]px/);
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(page.getByRole('button', { name: 'Table 7 Details' })).toHaveCSS('left', '200px');
    expect(writes).toBe(0);
    await page.getByRole('button', { name: 'Edit Layout' }).click();
    await page.getByRole('button', { name: 'Auto-Arrange Grid' }).click();
    await observer.getByRole('button', { name: 'Edit Layout' }).click();
    await observer.getByRole('button', { name: 'Auto-Arrange Grid' }).click();
    pauseNextRead = true;
    await page.getByRole('button', { name: 'Refresh Floor Map' }).click();
    await expect.poll(() => Boolean(releaseOldRead)).toBe(true);
    await page.getByRole('button', { name: 'Save Layout' }).click();
    await expect(page.getByText('Saved Layout (1 Table)')).toBeVisible();
    expect(writes).toBe(1);
    releaseOldRead?.();
    await expect.poll(() => Boolean(releaseFreshRead)).toBe(true);
    await expect(page.locator('#floor-table-layout-table-7')).toHaveCSS('left', '40px');
    releaseFreshRead?.();
    await observer.clock.fastForward(30_001);
    await observer.getByRole('button', { name: 'Save Layout' }).click();
    await expect(observer.getByText('The Saved Layout Changed.', { exact: false })).toBeVisible();
    await observer.getByRole('button', { name: 'Discard' }).click();
    await expect(observer.getByRole('button', { name: 'Table 7 Details' })).toHaveCSS('left', '40px');
    await page.reload();
    await expect(page.getByRole('button', { name: 'Table 7 Details' })).toHaveCSS('left', '40px');
    expect(writes).toBe(1);
  } finally {
    await second.close();
  }
});

test('tablet preview stays unpaired and a paired tablet receives a resolved floor call', async ({ page, dashboard, browser, context, baseURL }) => {
  await dashboard.open();
  const table = { id: 'fixture-7', table_number: 7, venue_id: 990001, max_seats: 9, status: 'in_use' };
  let pairCount = 0;
  let floorStatus = '';
  let submittedKey = '';
  let historyDown = true;
  await page.route('**/api/commander/dealer/device-token', async route => {
    pairCount++;
    await route.fulfill({ json: { success: true, data: { token: 'test-device', venue_id: 990001, table_number: 7 } } });
  });
  await page.route('**/api/commander/dealer/tablet-data?**', route => {
    const paired = route.request().headers()['x-device-credential'] === 'test-device';
    return route.fulfill({ json: { success: true, data: {
      table, access: paired ? 'device' : 'staff', players: [], recent_service_requests: [],
      floor_call: floorStatus ? { id: 'call-7', status: floorStatus } : null,
    } } });
  });
  await page.route('**/api/commander/floor-call', route => {
    expect(route.request().headers()['x-device-credential']).toBe('test-device');
    expect(route.request().postDataJSON()).toMatchObject({ venue_id: '990001', table_number: 7 });
    submittedKey = route.request().headers()['x-idempotency-key'];
    floorStatus = 'pending';
    return route.fulfill({ json: { success: true, data: { id: 'call-7' } } });
  });
  const serviceKeys: string[] = [];
  await page.route('**/api/commander/services/request', async route => {
    expect(route.request().headers()['x-device-credential']).toBe('test-device');
    serviceKeys.push(route.request().headers()['x-idempotency-key']);
    if (serviceKeys.length === 1) return route.abort('connectionreset');
    return route.fulfill({ json: { success: true, data: { request: { id: 'food-7' } } } });
  });
  await page.goto('/commander/tablet/7?venue=990001&preview=1');
  await expect(page.getByRole('button', { name: 'Straddle', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Switch To Dealer Mode' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'QR Table Concierge', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Service', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send Request' })).toBeDisabled();
  expect(pairCount).toBe(0);
  await page.goto('/commander/tablet/7?venue=990001');
  await expect.poll(() => pairCount).toBe(1);
  await page.getByRole('button', { name: 'Service', exact: true }).click();
  await page.getByRole('button', { name: 'Call Floor', exact: true }).click();
  await page.getByRole('button', { name: 'Send Request' }).click();
  await expect.poll(() => submittedKey).toMatch(/^[a-f0-9-]{36}$/);
  const origin = localOrigin(baseURL);
  const dispatchContext = await browser.newContext({ baseURL: origin, storageState: await context.storageState(), serviceWorkers: 'block' });
  try {
    await dispatchContext.addInitScript(() => {
      const staff = JSON.parse(localStorage.getItem('commander_staff') || '{}');
      localStorage.setItem('commander_staff', JSON.stringify({ ...staff, id: 'separate-floor-operator', role: 'floor' }));
    });
    await dispatchContext.routeWebSocket('**/*', socket => socket.close());
    await dispatchContext.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith('/api/commander/floor-calls')) {
        const record = () => ({
          id: 'call-7', table_number: 7, status: floorStatus, priority: 'normal',
          reason: 'floor_request', called_by: 'Tablet', created_at: new Date().toISOString(),
        });
        if (req.method() === 'PUT') {
          const mutation = req.postDataJSON();
          expect(mutation.id).toBe('call-7');
          if (floorStatus === 'resolved' && mutation.status === 'pending') expect(mutation.undo_token).toBe('receipt-for-call-7');
          floorStatus = mutation.status;
          return route.fulfill({ json: { success: true, data: record(), ...(floorStatus === 'resolved' ? { undo_token: 'receipt-for-call-7' } : {}) } });
        }
        const statuses = (url.searchParams.get('status') || '').split(',');
        if (historyDown && statuses.length === 2 && statuses.includes('resolved')) {
          return route.fulfill({ status: 503, json: { success: false, error: 'Fixture History Unavailable' } });
        }
        return route.fulfill({ json: { success: true, data: statuses.includes(floorStatus) ? [record()] : [] } });
      }
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/rest/v1/') || url.pathname.startsWith('/auth/')) {
        return route.fulfill({ json: { success: true, data: {} } });
      }
      if (url.origin !== origin) return fulfillExternal(route);
      return route.continue();
    });
    const dispatcher = await dispatchContext.newPage();
    await dispatcher.goto('/commander/floor-calls?callId=call-7');
    await dispatcher.getByRole('button', { name: 'History', exact: true }).click();
    await expect(dispatcher.getByText(/Fixture History Unavailable/)).toBeVisible();
    await dispatcher.getByRole('button', { name: /Live Queue/ }).click();
    historyDown = false;
    await dispatcher.getByRole('button', { name: 'On My Way', exact: true }).click();
    const resolve = async () => {
      await dispatcher.getByRole('button', { name: 'Resolve With Note', exact: true }).click();
      await dispatcher.getByRole('button', { name: 'Issue Resolved', exact: true }).click();
      await dispatcher.getByRole('dialog').getByRole('button', { name: 'Resolve', exact: true }).click();
      await expect.poll(() => floorStatus).toBe('resolved');
    };
    await resolve();
    await dispatcher.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => floorStatus).toBe('pending');
    await dispatcher.getByRole('button', { name: 'On My Way', exact: true }).click();
    await dispatcher.getByRole('button', { name: 'Clear Floor Call', exact: true }).click();
    await expect.poll(() => floorStatus).toBe('resolved');
  } finally {
    await dispatchContext.close();
  }
  await page.reload();
  await page.getByRole('button', { name: 'Service', exact: true }).click();
  await expect(page.getByText('Last Floor Call · resolved')).toBeVisible();
  await page.getByRole('button', { name: 'Food', exact: true }).click();
  await page.getByRole('button', { name: 'Send Request' }).click();
  await expect(page.getByText(/Queued For Auto-Sync/)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => serviceKeys.length).toBe(2);
  expect(serviceKeys[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(serviceKeys[1]).toBe(serviceKeys[0]);
  expect(pairCount).toBe(1);
});

test('signed-out floor bookmark returns to the launcher after staff PIN login', async ({ page, dashboard }) => {
  await dashboard.open();
  await page.evaluate(() => {
    sessionStorage.setItem('isolated-signed-out-entry', 'true');
    sessionStorage.setItem('commander_auto_bridge_ts', String(Date.now()));
    localStorage.removeItem('commander_staff');
  });
  await page.route('**/api/commander/staff/verify-pin', route => route.fulfill({ json: {
    success: true, data: { valid: true, tier: 'club', staff: { id: 'demo', role: 'floor', venue_id: 990001, sig: 'local-only', session_ts: Date.parse('2026-12-09T18:00:00Z') } },
  } }));
  await page.goto('/commander/dashboard?card=floor');
  await expect(page).toHaveURL(/commander\/login/);
  await page.getByRole('button', { name: 'Staff Quick-PIN Login' }).click();
  await page.locator('#cmd-pin-venue').fill('990001');
  await page.locator('#cmd-pin-code').fill('1234');
  await page.getByRole('button', { name: 'Unlock Terminal' }).click();
  await expect(page).toHaveURL(/commander\/dashboard\?card=floor$/);
  await expect(roomDialog(page, 'Tables & Floor')).toBeVisible();
});

test('floor staff review scoped cash, bulk, rotation and move requests before committing', async ({ page, dashboard }) => {
  await dashboard.open();
  const tables = [1, 2].map(n => ({
    id: 't' + n, table_number: n, max_seats: 9, status: 'available', mode: 'inactive',
    assignment_snapshot: { status: 'available', mode: 'inactive', game: null, tournament: null, game_type: null, stakes: null },
  }));
  const seat = { id: 'seat-9', seat_number: 9, player_name: 'Casey', player_id: 'player-1', seated_at: '2026-12-09T16:00:00Z' };
  const writes: Record<string, any>[] = [];
  const serve = async (matcher: string | RegExp, data: unknown, result: unknown) => {
    await page.route(matcher, route => {
      const writing = route.request().method() !== 'GET';
      if (writing) writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true, data: writing ? result : data } });
    });
  };
  await serve('**/api/commander/tables?**', { tables }, {});
  await serve('**/api/commander/games', {}, { game: { id: 'opened' } });
  await page.goto('/commander/open-game');
  await page.getByRole('button', { name: /No Limit Hold.em/ }).click();
  await page.getByRole('button', { name: '$1/$2', exact: true }).click();
  await page.getByRole('button', { name: 'Choose Table' }).click();
  await page.getByRole('button', { name: /Table 1.*9 Seats/ }).click();
  await page.getByRole('button', { name: 'Review & Confirm' }).click();
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: 'Open Table', exact: true }).click();
  await expect.poll(() => writes[0]).toMatchObject({ table_id: 't1', request_id: expect.any(String) });
  await expect(page).toHaveURL(/\/commander\/dealer\/1$/);

  await serve('**/api/commander/table-assignments', { tables, tournaments: [{ id: 'event', name: 'Thursday Event' }] }, { updated: tables, conflicts: [] });
  await page.goto('/commander/table-assignments');
  await page.getByRole('button', { name: 'Bulk Assign' }).click();
  await page.getByRole('button', { name: 'Select All Idle' }).click();
  await expect(page.getByRole('button', { name: /Assign To Tournament \(2\)/ })).toBeDisabled();
  await page.getByRole('combobox', { name: 'Select Tournament For Bulk Assignment' }).selectOption('event');
  await page.getByRole('button', { name: /Assign To Tournament \(2\)/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Table 2');
  expect(writes).toHaveLength(1);
  await page.getByRole('button', { name: 'Apply assignments' }).click();
  await expect.poll(() => writes[1]).toMatchObject({ table_ids: ['t1', 't2'], tournament_id: 'event', request_id: expect.any(String) });

  const slots = ['Ash', 'Sam'].map((name, i) => ({ table_id: 't' + (i + 1), table_number: i + 1, dealer_id: 'd' + i, rotation_id: 'r' + i, dealer_name: name }));
  await serve('**/api/commander/dealers/push-string*', { string_slots: slots, on_deck: [{ id: 'incoming', name: 'Jo' }], on_break: [] }, { rotated_count: 2 });
  await page.goto('/commander/dealer-rotation');
  await page.getByRole('button', { name: 'Push String', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Ash Goes To Table 2');
  await expect(page.getByRole('dialog')).toContainText('Sam Goes To Break');
  // The shared confirmation is a SatinDialog (2026-12-11): the sheet owns the
  // dialog role and the satin depth; its scrim stays flat.
  const confirmation = page.getByRole('dialog');
  await expect(confirmation).toHaveCSS('box-shadow', /inset.*0px 5px 9px/);
  await expect(confirmation.locator('xpath=..')).toHaveCSS('box-shadow', 'none');
  await expect(confirmation.getByRole('button', { name: 'Advance Entire String' })).toHaveCSS('box-shadow', /inset.*0px 4px 6px/);
  expect(writes).toHaveLength(2);
  await page.getByRole('dialog').getByRole('button', { name: 'Advance Entire String' }).click();
  await expect.poll(() => writes[2]).toMatchObject({ incoming_dealer_id: 'incoming', slots: expect.any(Array), request_id: expect.any(String) });

  await serve('**/api/commander/games/must-move-status*', { total_active: 2, move_alerts: [{
    must_move_game_id: 'feeder', target_game_id: 'main', player_name: 'Casey', seat, from_seat: 9, suggested_seat: 2, from_table: 2, to_table: 1,
  }], must_move_groups: [] }, { message: 'Move recorded' });
  await page.goto('/commander/must-move');
  await page.getByRole('button', { name: 'Move Now' }).click();
  await expect(page.getByRole('dialog')).toContainText('Casey From Seat 9 To Table 1, Seat 2');
  expect(writes).toHaveLength(3);
  await page.getByRole('dialog').getByRole('button', { name: 'Move player' }).click();
  await expect.poll(() => writes[3]).toMatchObject({ target_game_id: 'main', target_seat_number: 2, seat_id: 'seat-9', request_id: expect.any(String) });
});

test('table context reaches the assignment, paired tablet and cash preview and explains a blocked push', async ({ page, dashboard }) => {
  await dashboard.open();
  const table = { id: 'fixture-context-9', table_number: 9, table_name: 'Feature', venue_id: 990001, max_seats: 9, status: 'available', mode: 'inactive' };
  await page.route('**/api/commander/tables?**', route => route.fulfill({ json: { success: true, data: { tables: [table] } } }));
  await page.route('**/api/commander/table-assignments', route => route.fulfill({
    json: { success: true, data: { tables: [table], tournaments: [{ id: 'morning', name: 'Morning Tournament' }] } },
  }));
  await page.route('**/api/commander/game-types', route => route.fulfill({ json: {
    success: true, data: [{ id: 'holdem', short_code: 'NLH', name: 'No Limit Holdem', stakes: '$1/$2' }],
  } }));
  await page.route('**/api/commander/displays/status?**', route => route.fulfill({ json: { success: true, data: [{
    device_id: 'paired-990001-table-9-v1-1796860000000', is_online: false, last_heartbeat: '2026-12-09T15:00:00Z',
  }] } }));
  const openMap = async () => {
    await page.goto('/commander/floor?tableId=fixture-context-9');
    await expect(page.getByRole('button', { name: 'Table 9 Details' })).toHaveAttribute('aria-expanded', 'true');
  };
  await openMap();
  await page.getByRole('link', { name: 'Table Assignment' }).click();
  await expect(page.getByRole('heading', { name: 'Assign Table 9' })).toBeVisible();
  await page.getByRole('button', { name: 'Close Modal' }).click();
  await page.getByRole('button', { name: 'Bulk Assign' }).click();
  await expect(page.getByRole('button', { name: 'Assign To Tournament (0)' })).toBeDisabled();
  await openMap();
  await page.getByRole('link', { name: 'Table Tablet' }).click();
  let callStatus = 'acknowledged';
  await page.route('**/api/commander/floor-call', route => route.fulfill({ json: { success: true, data: { id: 'tablet-call-9', status: callStatus } } }));
  await page.route('**/api/commander/floor-calls?id=tablet-call-9&**', route => route.fulfill({
    json: { success: true, data: [{ id: 'tablet-call-9', status: callStatus }] },
  }));
  await page.getByRole('button', { name: 'Call Floor', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Floor Claimed', exact: true })).toBeDisabled();
  callStatus = 'resolved';
  await expect(page.getByRole('button', { name: 'Call Floor', exact: true })).toBeEnabled({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Close Fullscreen' }).click();
  // The panel opens by itself for a table link or a tablet that needs attention.
  const assignPanel = page.getByRole('button', { name: 'Tablet Assignment' });
  if (await assignPanel.getAttribute('aria-expanded') !== 'true') await assignPanel.click();
  await expect(assignPanel).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(/Paired · Offline · Last Seen/)).toBeVisible();
  await openMap();
  await page.getByRole('button', { name: 'Open Game', exact: true }).click();
  await page.getByRole('button', { name: /No Limit Holdem NLH/i }).click();
  await page.getByRole('button', { name: 'Choose Table' }).click();
  await page.getByRole('button', { name: 'Review & Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Confirm & Open Table' })).toBeVisible();
  await expect(page.getByText('Table 9', { exact: true })).toBeVisible();

  await page.goto('/commander/dealer-rotation');
  await expect(page.getByRole('button', { name: 'Push String', exact: true })).toBeDisabled();
  await expect(page.getByText('Open a game to add its table to the rotation.')).toBeVisible();
});

test('dealer push interval buttons and countdown are 44px touch targets at 390px', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await dashboard.open();
  await page.goto('/commander/dealer-rotation');
  const intervals = page.getByRole('group', { name: 'Push Interval Selector' }).getByRole('button');
  await expect(intervals.first()).toBeVisible();
  for (const box of await intervals.evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()))) {
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
  const countdown = await page.getByLabel('Next Push Countdown').boundingBox();
  expect(countdown!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});

// 2026-12-22: Dealer Rotation is one board. Floor alerts for double downs and
// pushes 10+ minutes late, one tap to fill the open tables, and a down length
// that is saved for the room (the wall TVs and table tablets read the same one).
test('dealer rotation board raises floor alerts, fills open tables and saves the room down length', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await dashboard.open();
  const at = (hhmm: string) => `2026-12-09T${hhmm}:00Z`; // the fixture clock is 18:00Z
  const tables = [1, 2, 3, 4].map(n => ({ id: `t${n}`, table_number: n, status: 'in_use', game_type: 'NLH', stakes: '1/3' }));
  const dealer = (id: string, name: string, extra = {}) => ({
    id, name, is_active: true, in_rotation_pool: true, current_status: 'available', certified_games: ['NLH'], ...extra,
  });
  const dealers = [dealer('d1', 'Maria Santos'), dealer('d2', 'Marcus Lee'), dealer('a1', 'Tom Becker'), dealer('a2', 'Nina Alvarez'),
    dealer('b1', 'James Rodriguez', { current_status: 'on_break', break_started_at: at('17:50') })];
  const rotations = [
    { id: 'r1', dealer_id: 'd1', dealer_name: 'Maria Santos', table_id: 't1', table_number: 1, started_at: at('16:55'), ended_at: null }, // 65m
    { id: 'r2', dealer_id: 'd2', dealer_name: 'Marcus Lee', table_id: 't2', table_number: 2, started_at: at('17:18'), ended_at: null },   // 42m
  ];
  let down = 30;
  const writes: Record<string, any>[] = [];
  const answer = (route: Route, data: unknown, result: unknown = {}) => {
    const writing = route.request().method() !== 'GET';
    if (writing) writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true, data: writing ? result : data } });
  };
  await page.route('**/api/commander/tables?**', route => answer(route, { tables }));
  await page.route('**/api/commander/dealers?**', route => answer(route, { dealers }));
  await page.route('**/api/commander/dealers/rotations*', route => answer(route, { rotations }, { message: 'Dealer Assigned' }));
  await page.route('**/api/commander/games/venue/**', route => answer(route, { games: [] }));
  await page.route('**/api/commander/dealers/undo-push?**', route => answer(route, { eligible: false }));
  await page.route('**/api/commander/dealers/push-string*', route => {
    if (route.request().method() !== 'GET') down = route.request().postDataJSON().down_minutes ?? down;
    return answer(route, {
      string_slots: tables.map(t => {
        const r = rotations.find(x => x.table_id === t.id);
        return { table_id: t.id, table_number: t.table_number, dealer_id: r?.dealer_id ?? null, dealer_name: r?.dealer_name ?? null, started_at: r?.started_at ?? null, rotation_id: r?.id ?? null };
      }),
      on_deck: dealers.filter(d => d.id.startsWith('a')), on_break: dealers.filter(d => d.id.startsWith('b')),
      down_minutes: down, push_interval_minutes: down, last_push_at: at('17:18'),
    }, { down_minutes: down });
  });

  await page.goto('/commander/dealer-rotation');
  const alerts = page.getByRole('alert', { name: 'Floor Alerts' });
  await expect(alerts).toContainText('Double Down - Table 1');
  await expect(alerts).toContainText('Maria Santos · 1h 5m On Table, No Push');
  await expect(alerts).toContainText('Late Push - Table 2');
  await expect(alerts).toContainText('Marcus Lee · 12 Min Late');
  await expect(alerts).toContainText('2 Active Tables Without A Dealer');
  // The push clock counts up once the push is late.
  await expect(page.getByLabel('Next Push Countdown')).toContainText('Late Push');
  // It times the longest down (16:55), not the newest assignment (17:18).
  await expect(page.getByLabel('Next Push Countdown')).toContainText('+35:00');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

  // One tap fills every open table with the next dealers in line, after a confirmation.
  await alerts.getByRole('button', { name: 'Fill 2 Open Tables' }).click();
  await expect(page.getByRole('dialog')).toContainText('Table 3 Tom Becker, Table 4 Nina Alvarez');
  expect(writes).toHaveLength(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Fill Tables' }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[0]).toMatchObject({ venue_id: 990001, dealer_id: 'a1', table_id: 't3', expected_rotation: null, request_id: expect.any(String) });
  expect(writes[1]).toMatchObject({ venue_id: 990001, dealer_id: 'a2', table_id: 't4', expected_rotation: null, request_id: expect.any(String) });
  expect(writes[0].request_id).not.toBe(writes[1].request_id);
  await expect(page.getByText('2 Tables Filled')).toBeVisible();

  // A late dealer is relieved by the next dealer in line in one tap.
  await alerts.getByRole('button', { name: /^Relieve With / }).first().click();
  await expect.poll(() => writes.length).toBe(3);
  expect(writes[2]).toMatchObject({ action: 'push', table_id: 't1', dealer_id: expect.any(String), request_id: expect.any(String) });

  // The down length is saved for the room, not kept in this browser.
  const keys = page.getByRole('group', { name: 'Push Interval Selector' }).getByRole('button');
  await expect(keys.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await keys.nth(0).click();
  await expect.poll(() => writes[3]).toMatchObject({ action: 'set_down_minutes', venue_id: 990001, down_minutes: 20 });
  await expect(keys.nth(0)).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('cmd_push_interval_')))).toEqual([]);
  // On a 20 minute down both seated dealers are now double downs.
  await expect(alerts).toContainText('Double Down - Table 2');

  // A dealer left on a table that closed stays on the board until released.
  tables[1].status = 'available';
  await page.getByRole('button', { name: 'Refresh Rotations' }).click();
  await expect(alerts).toContainText('Marcus Lee Still On Closed Table 2');
  await alerts.getByRole('button', { name: 'Release Dealer' }).click();
  await expect.poll(() => writes[4]).toMatchObject({ action: 'push', dealer_id: 'd2', expected_rotation: 'r2', request_id: expect.any(String) });
  expect(writes[4].table_id).toBeUndefined();
});

test('Free Rolls roster searches by name and preserves registration and check-in after reopening', async ({ page, dashboard }) => {
  const event = { id: 'free-roll', name: 'Friday Free Roll', status: 'qualifying', qualification_type: 'cash_hours', qualification_threshold: 20 };
  const attendance = { registered_at: null as string | null, checked_in_at: null as string | null };
  await page.route('**/api/commander/freerolls?*', route => route.fulfill({ json: { success: true, data: { freerolls: [event] } } }));
  await page.route('**/api/commander/freerolls/free-roll/qualifications', route => {
    if (route.request().method() === 'PATCH') {
      const payload = route.request().postDataJSON();
      expect(payload.qualification_id).toBe('qualification-1');
      if (payload.action === 'register') attendance.registered_at = '2026-12-10T12:00:00Z';
      else {
        expect(payload.action).toBe('check_in');
        expect(attendance.registered_at).toBeTruthy();
        attendance.checked_in_at = '2026-12-10T12:02:00Z';
      }
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { success: true, data: { qualifications: [
      { id: 'qualification-1', player_name: 'Jamie Lane', hours_logged: 22, is_qualified: true, attendance },
      { id: 'qualification-2', player_name: 'Lee White', hours_logged: 4, is_qualified: false },
    ] } } });
  });
  await dashboard.open('/commander/dashboard?card=tournaments');
  await roomDialog(page, 'Tournaments & Events').getByRole('button', { name: 'Free Rolls', exact: true }).click();
  const opener = page.getByRole('button', { name: /Friday Free Roll/ });
  await opener.click();
  const roster = page.getByRole('region', { name: 'Free Roll Roster' });
  await roster.getByRole('searchbox').fill('jAmIe');
  await expect(roster.getByText('Lee White')).toHaveCount(0);
  await expect(roster.getByText('22 of 20 cash-game hours')).toBeVisible();
  await roster.getByRole('button', { name: 'Register', exact: true }).click();
  await roster.getByRole('button', { name: 'Check In', exact: true }).click();
  await page.reload();
  await opener.click();
  await roster.getByRole('combobox').selectOption('Checked In');
  await expect(roster.getByText('Jamie Lane')).toBeVisible();
  await expect(roster.getByText('Lee White')).toHaveCount(0);
});

test('Back from dedicated Free Rolls restores its originating tool menu and legacy leagues tab redirects cleanly', async ({ page, dashboard }) => {
  await dashboard.open('/commander/dashboard?card=tournaments');
  const menu = roomDialog(page, 'Tournaments & Events');
  await menu.getByRole('button', { name: 'Free Rolls', exact: true }).click();
  await expect(page).toHaveURL(/\/commander\/freerolls$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Free Rolls', exact: true })).toBeVisible();
  const back = page.getByRole('button', { name: 'Go Back', exact: true }).first();
  await back.click();
  await expect(menu).toBeVisible();
  await page.goto('/commander/leagues?tab=freerolls');
  await expect(page).toHaveURL(/\/commander\/freerolls$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Free Rolls', exact: true })).toBeVisible();
});

test('owner reviews test data and this device’s offline history in the selected club', async ({ dashboard, page }) => {
  await dashboard.open();
  let malformedReadiness = false;
  await page.route('**/api/commander/readiness?**', route => route.fulfill({
    json: { success: true, data: malformedReadiness ? {} : { ready: true, items: [], blocking: [] } },
  }));
  const calls: string[] = [];
  await page.route('**/api/commander/test-batches*', route => {
    calls.push(route.request().method());
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('venue_id')).toBe('990001');
    return route.fulfill({ json: { success: true, data: { records: [
      { id: 't1', kind: 'Tournament', label: 'Thursday Freeroll', state: 'registration', unsafe: false },
      { id: 'g1', kind: 'Cash game', label: 'NLH 1/2', state: 'running', unsafe: true },
    ], blocked: true, fingerprint: '0'.repeat(32) } } });
  });
  await page.evaluate(() => {
    sessionStorage.setItem('pin_unlock_/commander/system-info', 'true');
  });
  await page.goto('/commander/system-info');
  await expect(page.locator('#offline-actions')).toContainText(/Cobalt Fixture Room/i);
  await page.getByRole('button', { name: /preview records/i }).click();
  await expect(page.getByText(/Thursday Freeroll/)).toBeVisible();
  await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('Cash game');
  await expect(page.getByText(/Thursday Freeroll/)).toHaveCount(0);
  await expect(page.getByText(/NLH 1\/2 · running/)).toBeVisible();
  await expect(page.getByRole('button', {name: /confirm retirement/i})).toBeDisabled();
  expect(calls).toEqual(['GET']);
  malformedReadiness = true;
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'Readiness Data Is Incomplete' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview Records' })).toBeVisible();
});

test('members, CSV, tournaments and live tables honor the test data selector', async ({ page, dashboard }) => {
  await dashboard.open();
  const requestedExportPages: string[] = [];
  await page.route('**/api/commander/members?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    const only = params.get('test_data') === 'only';
    const number = Number(params.get('page'));
    const pageSize = Number(params.get('limit'));
    const members = Array.from({ length: only ? Math.max(0, Math.min(pageSize, 501 - (number - 1) * pageSize)) : 1 }, (_, i) => ({
      id: 'm' + ((number - 1) * pageSize + i), first_name: only ? 'Fixture' : 'Real', last_name: 'Player ' + (i + 1),
      member_number: 'C-' + (i + 1), membership_status: 'active',
    }));
    if (pageSize === 500) requestedExportPages.push(params.get('test_data') + '/' + number);
    return route.fulfill({ json: { success: true, data: { total: only ? 501 : 1, members } } });
  });
  await page.goto('/commander/members');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.getByLabel('Filter Test Data').selectOption('only');
  await expect(page.getByText('Fixture Player 1', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'More Tools' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/members-export-.*\.csv/);
  expect(requestedExportPages).toEqual(['only/1', 'only/2']);
  await page.getByLabel('Filter Test Data').selectOption('hide');
  await expect(page.getByText('Real Player 1', { exact: true }).first()).toBeVisible();

  await page.route('**/api/commander/tournaments?**', route => {
    const mode = new URL(route.request().url()).searchParams.get('test_data');
    return route.fulfill({ json: { success: true, data: { tournaments: [{
      id: 't1', name: mode === 'only' ? 'Fixture Tournament' : 'Regular Tournament', status: 'scheduled',
      scheduled_start: '2099-12-10T23:00:00Z',
    }] } } });
  });
  await page.goto('/commander/tournaments');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.getByLabel('Filter Test Data').selectOption('only');
  await expect(page.getByText('Fixture Tournament', { exact: true }).first()).toBeVisible();
  await page.getByLabel('Filter Test Data').selectOption('hide');
  await expect(page.getByText('Regular Tournament', { exact: true }).first()).toBeVisible();

  await page.route('**/api/commander/tables?**', route => route.fulfill({ json: { success: true, data: { tables: [
    { id: 'tb21', table_number: 21, table_name: 'Fixture Table', status: 'in_use', commander_games: [{ id: 'g1', game_type: 'NLH', stakes: '1/2', status: 'running', test_batch: 'test-week' }] },
    { id: 'tb22', table_number: 22, table_name: 'Regular Table', status: 'available' },
  ] } } }));
  await page.goto('/commander/tables');
  await page.getByLabel('Filter Test Data').selectOption('only');
  await expect(page.getByText(/Fixture Table/).first()).toBeVisible();
  await expect(page.getByText(/Regular Table/)).toHaveCount(0);
  await page.getByLabel('Filter Test Data').selectOption('hide');
  await expect(page.getByText(/Regular Table/).first()).toBeVisible();
  await expect(page.getByText(/Fixture Table/)).toHaveCount(0);
});

test.describe('Home Game Employee Maintenance', () => {
  test.use({ staffTier: 'home_game' });

  test('cancelling a delayed upgrade load never opens a late dialog', async ({ page, dashboard }) => {
    await page.setViewportSize({ width: 390, height: 560 });
    await dashboard.open();
    await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
    const locked = page.locator('.cmd-menu-panel').getByRole('button', { name: 'Staff Schedule Upgrade', exact: true });
    const heldChunks = new Set<string>();
    const completedChunks = new Set<string>();
    let releaseChunks: () => void = () => {};
    const released = new Promise<void>(resolve => { releaseChunks = resolve; });
    page.on('requestfinished', request => { if (heldChunks.has(request.url())) completedChunks.add(request.url()); });
    await page.route('**/_next/static/chunks/**', async route => {
      if (route.request().resourceType() === 'script') {
        heldChunks.add(route.request().url());
        await released;
      }
      await route.continue();
    });
    try {
      await locked.click();
      const loading = page.getByRole('status').filter({ hasText: 'Loading Upgrade Options...' });
      await expect(loading).toBeVisible();
      await expect.poll(() => heldChunks.size).toBeGreaterThan(0);
      await loading.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(loading).toHaveCount(0);
      await expect(locked).toBeFocused();
      releaseChunks();
      await expect.poll(() => completedChunks.size).toBe(heldChunks.size);
      await expect(page.getByRole('dialog', { name: 'Upgrade Required', exact: true })).toHaveCount(0);
      await locked.click();
      const dialog = page.getByRole('dialog', { name: 'Upgrade Required', exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Maybe Later' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(locked).toBeFocused();
    } finally {
      releaseChunks();
    }
  });

  test('a failed upgrade chunk exposes recovery and Retry loads the same dialog', async ({ page, dashboard }) => {
    await dashboard.open();
    await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
    let failedChunk = '';
    await page.route('**/_next/static/chunks/**', async route => {
      if (!failedChunk && route.request().resourceType() === 'script') {
        failedChunk = route.request().url();
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });
    await page.locator('.cmd-menu-panel').getByRole('button', { name: 'Staff Schedule Upgrade', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Something Went Wrong', exact: true })).toBeVisible();
    expect(failedChunk).toContain('/_next/static/chunks/');
    await expect(page.locator('.cmd-menu-panel')).toHaveCount(0);
    const retryRequest = page.waitForRequest(request => request.url() === failedChunk);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await retryRequest;
    const dialog = page.getByRole('dialog', { name: 'Upgrade Required', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Maybe Later' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Maybe Later' }).click();
    await expect(dialog).toHaveCount(0);
  });

  for (const width of [390, 1440]) {
    test('locked menu upgrade uses a raised accessible dialog at ' + width, async ({ page, dashboard }, info) => {
      await page.setViewportSize({ width, height: width === 390 ? 560 : 1000 });
      await dashboard.open();
      await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
      const menu = page.locator('.cmd-menu-panel');
      const locked = menu.getByRole('button', { name: 'Staff Schedule Upgrade', exact: true });
      await expect(locked).toBeVisible();
      await locked.click();
      const dialog = page.getByRole('dialog', { name: 'Upgrade Required', exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveCSS('background-image', /linear-gradient/);
      for (const face of [dialog, dialog.getByRole('button', { name: 'Upgrade Plan' }), dialog.getByRole('button', { name: 'Maybe Later' })]) {
        const edges = (await face.evaluate(el => getComputedStyle(el).boxShadow))
          .replace(/rgba?\([^)]*\)/g, '').split(',').map(value => ({
            inset: value.includes('inset'), y: Number.parseFloat(value.replace('inset', '').trim().split(/\s+/)[1]),
          }));
        expect(edges.some(edge => edge.inset && edge.y >= 1)).toBe(true);
        expect(edges.some(edge => !edge.inset && edge.y >= 2)).toBe(true);
      }
      const later = dialog.getByRole('button', { name: 'Maybe Later' });
      const upgrade = dialog.getByRole('button', { name: 'Upgrade Plan' });
      await expect(later).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(upgrade).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(later).toBeFocused();
      const bounds = await dialog.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(width === 390 ? 560 : 1000);
      await page.screenshot({ path: info.outputPath('locked-menu-upgrade-' + width + '.jpg') });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(locked).toBeFocused();
      await locked.click();
      await dialog.getByRole('button', { name: 'Maybe Later' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(locked).toBeFocused();
      await locked.click();
      await dialog.getByRole('button', { name: 'Upgrade Plan' }).click();
      await expect(page).toHaveURL(/\/commander\/settings\?tab=subscription$/);
    });
  }

  test('a PIN-verified owner can open Employee Maintenance and add and edit a staff member', async ({ page, dashboard }) => {
    const fixtureId = '11111111-1111-4111-8111-111111111111';
    let employee = { id: fixtureId, display_name: 'Fixture Employee', role: 'dealer', is_active: true };
    let added = false;
    await page.route('**/api/commander/staff/verify-pin', async route => {
      expect(route.request().postDataJSON()).toMatchObject({ venue_id: 990001, pin_code: '5148' });
      await route.fulfill({ json: { success: true, data: { valid: true, staff: { id: 'local-fixture-owner', role: 'owner', venue_id: 990001 } } } });
    });
    await page.route('**/api/commander/staff/venue/990001?*', route =>
      route.fulfill({ json: { success: true, data: { staff: added ? [employee] : [] } } }));
    await page.route('**/api/commander/staff', async route => {
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toMatchObject({ venue_id: 990001, display_name: employee.display_name, role: 'dealer' });
      added = true;
      await route.fulfill({ status: 201, json: { success: true, data: { staff: employee } } });
    });
    await page.route('**/api/commander/staff/' + fixtureId, async route => {
      expect(route.request().method()).toBe('PATCH');
      expect(route.request().postDataJSON()).toMatchObject({ display_name: 'Updated Fixture Employee' });
      employee = { ...employee, display_name: 'Updated Fixture Employee' };
      await route.fulfill({ json: { success: true, data: { staff: employee } } });
    });

    await dashboard.open();
    await roomTrigger(page, 'Staff & Operations').click();
    const tools = roomDialog(page, 'Staff & Operations');
    await expect(tools.getByRole('button', { name: 'Staff Schedule (Upgrade Required)', exact: true })).toBeVisible();
    await tools.getByRole('button', { name: 'Employee Maintenance', exact: true }).click({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/commander\/staff$/);
    await expect(page.getByRole('heading', { name: 'Access Restricted' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add Staff', exact: true })).toHaveCount(0);
    await page.getByPlaceholder('• • • •').fill('5148');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await page.getByRole('button', { name: 'Add Staff', exact: true }).click({ timeout: 10_000 });
    const add = page.getByRole('dialog', { name: 'Add Employee' });
    await add.getByPlaceholder('e.g., John Smith').fill(employee.display_name);
    await add.getByRole('button', { name: 'Dealer', exact: true }).click();
    await add.getByPlaceholder('Enter 4-Digit PIN').fill('4062');
    await add.getByRole('button', { name: 'Add Staff', exact: true }).click();
    await expect(page.getByText('Fixture Employee', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Edit Fixture Employee', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Staff' });
    await edit.getByPlaceholder('e.g., John Smith').fill('Updated Fixture Employee');
    await edit.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByText('Updated Fixture Employee', { exact: true })).toBeVisible();
  });
});

test.describe('independent Club Commander header', () => {
  test.use({ staffUserId: 'fixture-account-owner' });

  test('Watch Tutorial opens the Commander guide separately from both menus', async ({ page, context, dashboard }) => {
    const guide = 'https://smarter.poker/hub?guide=club-commander';
    await context.route(guide, route => route.fulfill({ contentType: 'text/html', body: '<title>Guide</title>' }));
    await dashboard.open();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const path of ['/commander/cashier', '/commander/waitlist/desk']) {
        await page.goto(path, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
        const drawer = page.locator('.cmd-menu-panel, .standalone-approved-menu');
        const link = drawer.getByRole('link', { name: 'Watch Tutorial', exact: true });
        await expect(link).toHaveCount(1);
        await expect(link).toHaveAttribute('href', guide);
        await expect(drawer.getByRole('button', { name: 'Close Menu', exact: true })).toHaveCount(1);
        await expect(drawer.getByRole('button', { name: 'Sign Out', exact: true })).toHaveCount(1);
        await expect(drawer.locator('.cmd-menu-divider + .cmd-menu-divider:visible')).toHaveCount(0);
        await expect(link.locator('small')).toHaveText('Club Commander Guide');
        await expect(link).toHaveCSS('box-shadow', /inset/);
        await expect(drawer.locator('[data-theme-option]')).toHaveCount(3);
        expect(await drawer.evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
        expect(await drawer.locator('button, a').evaluateAll(keys => keys
          .filter(key => key.getBoundingClientRect().height > 0 && key.getBoundingClientRect().height < 44)
          .map(key => key.textContent))).toEqual([]);
        await link.scrollIntoViewIfNeeded();
        await expect(link).toHaveAttribute('target', '_blank');
        await expect(link).toHaveAttribute('rel', /\bnoopener\b/);
        const [tutorial] = await Promise.all([context.waitForEvent('page'), link.click()]);
        await expect(tutorial).toHaveURL(guide);
        expect(await tutorial.evaluate(() => window.opener === null)).toBe(true);
        await tutorial.close();
        await expect(drawer).toBeHidden();
        await expect(page).toHaveURL(path);
      }
    }
  });

  test('independent Commander header links home and preserves safe public screens', async ({ page, dashboard }) => {
    test.setTimeout(240_000);
    await dashboard.open();
    const header = page.locator('[data-artwork="approved-global-header"]');
    await expect(header).toHaveCount(1);
    await expect(header.getByRole('link', { name: 'Smarter.Poker', exact: true })).toHaveText('Smarter.Poker');
    await expect(header.getByRole('link', { name: 'Club Commander Dashboard' })).toHaveText('Club Commander');
    await expect(header.getByRole('link', { name: 'Diamond Wallet' })).toHaveCount(0);
    await expect(header.getByRole('link', { name: 'Smarter.Poker', exact: true })).toHaveAttribute('href','https://smarter.poker/hub');
    await expect(header.getByRole('link', { name: 'Club Commander Dashboard' })).toHaveAttribute('href','/commander/dashboard');

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const path of ['/commander/cashier', '/commander/waitlist/desk', '/commander/reports/daily-summary', '/commander/displays']) {
        await page.goto(path, { waitUntil: 'domcontentloaded' });
        await expect(header).toHaveCount(1);
        await expect(header.getByRole('button', { name: 'Open Menu', exact: true })).toBeVisible({ timeout: 30_000 });
        await expect(header.getByRole('link', { name: 'Smarter.Poker', exact: true })).toHaveCount(0);
        await expect(header.getByRole('link', { name: 'Club Commander Dashboard' })).toHaveAttribute('href','/commander/dashboard');
        await expect(header.getByRole('link', { name: 'My Profile', exact: true })).toBeVisible();
        await expect(header.getByRole('link', { name: 'Diamond Wallet' })).toHaveCount(0);
        await expect(page.getByRole('navigation', { name: 'Mobile Commander Navigation' })).toHaveCount(0);
        await header.getByRole('button', { name: 'Open Menu', exact: true }).click();
        const drawer = page.locator('.cmd-menu-panel, .standalone-approved-menu');
        await expect(drawer).toBeVisible();
        await drawer.getByRole('button', { name: 'Change Accounts' }).click();
        await expect(drawer.getByRole('button', { name: 'Cobalt Fixture Room (Current)' })).toBeDisabled();
        await drawer.locator('.cmd-menu-close, .standalone-approved-menu__close').click();
        await expect(drawer).toBeHidden();
      }
      for (const path of ['/commander/check-in/example', '/commander/waitlist/status/example', '/commander/tournaments/example/public']) {
        await page.goto(path, { waitUntil: 'domcontentloaded' });
        await expect(header).toHaveCount(1);
        await expect(header).toHaveAttribute('data-public-commander-header', '');
        await expect(header.getByRole('img', { name: 'Smarter.Poker', exact: true })).toBeVisible();
        await expect(header.getByRole('button')).toHaveCount(0);
        await expect(header.getByRole('link')).toHaveCount(0);
      }
    }
    for (const path of [
      '/commander/kiosk?lock=1',
      '/commander/displays/cashier-customer?venue_id=990001',
      '/commander/displays/tables?preview=1',
      '/commander/tournaments/example/clock-display?preview=1',
    ]) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(header).toHaveCount(0);
    }
  });

  test('initial staff loading screens render the shared header before hydration', async ({ request }) => {
    const routes = [
      'announcements', 'dashboard', 'dealers', 'floor-calls', 'marketplace', 'notifications',
      'poker-room', 'promotions', 'qr-code', 'settings', 'streaming', 'table-assignments',
    ];
    for (const route of routes) {
      const path = '/commander/' + route;
      const response = await request.get(path);
      expect(response.ok(), path).toBe(true);
      const html = await response.text();
      const headers = html.match(/<header[^>]*\bdata-artwork="approved-global-header"[^>]*>/g) || [];
      expect(headers, path).toHaveLength(1);
    }
  });

  test('display and TV routes never render the global header', async ({ page, dashboard }) => {
    test.setTimeout(120_000);
    await dashboard.open();
    const displayRoutes = [
      'lobby', 'player/1', 'tablet/1', 'dealer/1',
      'tournaments/example/clock-display', 'tournaments/example/seating-display',
      'tournaments/example/structure-display',
      ...['announcements', 'cashier-customer', 'combined', 'dealers', 'embed', 'floor-wallboard', 'leaderboard', 'promotions', 'stream-overlay', 'tables', 'waitlist'].map(name => `displays/${name}`),
    ];
    for (const route of displayRoutes) {
      await test.step(route, async () => {
        await page.goto(`/commander/${route}?venue_id=990001`, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('[data-artwork="approved-global-header"]')).toHaveCount(0);
        await expect(page.locator('[data-public-commander-header]')).toHaveCount(0);
      });
    }
  });
});

test('cashier full-screen forms carry the satin surface on phone and desktop', async ({ page, dashboard }) => {
  await dashboard.open();
  await page.goto('/commander/cashier');
  await page.getByRole('button', { name: 'Cash Game Buy In', exact: true }).click();
  // 2026-12-17: the form is a satin sheet (cmd-satin-sheet), no longer a full-bleed w-full h-full panel.
  const sheet = page.locator('.fixed.inset-0 > .cmd-satin-sheet');
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveCSS('background-image', /gradient/);
    await expect(sheet).toHaveCSS('box-shadow', /inset/);
  }
});

test('cashier uses the venue business date returned by the ledger for compliance', async ({ page, dashboard }) => {
  const day = '2026-12-01';
  const ledgerDates: (string | null)[] = [];
  const complianceDates: (string | null)[] = [];
  await page.route(/\/api\/commander\/cashier\?/, route => {
    ledgerDates.push(new URL(route.request().url()).searchParams.get('date'));
    return route.fulfill({ json: { success: true, business_date: day, summary: {}, data: [] } });
  });
  await page.route(/\/api\/commander\/cashier\/title31\?/, route => {
    complianceDates.push(new URL(route.request().url()).searchParams.get('date'));
    return route.fulfill({ json: { success: true, data: { ctr_count: 0, mtl_count: 0 } } });
  });
  await dashboard.open();
  ledgerDates.length = 0;
  await page.goto('/commander/cashier');
  await expect.poll(() => ledgerDates).toContain('today');
  await expect.poll(() => complianceDates).toContain(day);
});

test('cashier customer display ignores snapshots and clears from other clubs', async ({ page, dashboard }) => {
  await dashboard.open();
  await page.goto('/commander/displays/cashier-customer?venue_id=990001');
  await expect(page.getByText('Welcome To The Poker Cage')).toBeVisible();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    const title = await page.getByRole('heading', { level: 1 }).boundingBox();
    const status = await page.getByText(/^(Local Mirror|Cross-Device Live)$/).boundingBox();
    const fullscreen = await page.getByRole('button', { name: 'Toggle Fullscreen' }).boundingBox();
    expect(title?.width).toBeGreaterThan(80);
    expect(fullscreen!.x + fullscreen!.width).toBeLessThanOrEqual(width);
    expect(fullscreen!.width).toBeGreaterThanOrEqual(44);
    if (width < 640) expect(status!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
    await expect(page.locator('[data-artwork="approved-global-header"]')).toHaveCount(0);
    await expect(page.locator('[data-public-commander-header]')).toHaveCount(0);
    await expect(page.getByText('Please Verify Your Receipt Before Leaving The Cage')).toBeInViewport();
  }
  async function broadcast(snapshot: object) {
    await page.evaluate(payload => {
      const channel = new BroadcastChannel('commander_cashier_customer_display');
      channel.postMessage(payload);
      channel.close();
    }, snapshot);
  }
  await broadcast({ venueId: '990001', title: 'This Club Cage Receipt' });
  await expect(page.getByText('This Club Cage Receipt')).toBeVisible();
  await broadcast({ venueId: '990002', title: 'Other Club Cage Receipt' });
  await broadcast({ venueId: '990002', clear: true });
  await expect(page.getByText('This Club Cage Receipt')).toBeVisible();
  await expect(page.getByText('Other Club Cage Receipt')).toHaveCount(0);
  await broadcast({ venueId: '990001', clear: true });
  await expect(page.getByText('Welcome To The Poker Cage')).toBeVisible();
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 1000 }]) {
  test(`staff can inspect staged billing, dealer relief and rental screens at ${viewport.width}px`, async ({ page, dashboard }, info) => {
    await page.setViewportSize(viewport);
    await dashboard.open();
    const session = { player_name: 'Sample Member', table_number: 2, seat_number: 3,
      started_at: '2026-12-09T17:00:00Z', duration_minutes: 60, rate_per_hour: 12, total_charge: 12 };
    await page.route('**/api/commander/time-billing/sessions?**', route => route.fulfill({ json: { success: true, data: [
      { ...session, id: 101, status: 'active' }, { ...session, id: 102, status: 'completed', amount_paid: 12 },
    ] } }));
    await page.goto('/commander/time-billing');
    const stop = page.getByRole('button', { name: 'Stop', exact: true });
    // The danger key is the shared lit-lip face (keyFaces.law.test.js), not a flat fill.
    await expect(stop).toHaveCSS('background-image', /^linear-gradient\(rgb\(194, 85, 100\)/);
    await expect(stop).not.toHaveCSS('box-shadow', 'none');
    await page.getByRole('button', { name: /^(Collect Payment|Pay)$/ }).first().click();
    await expect(page.getByRole('dialog', { name: 'Record Payment' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('staged-payment.png') });
    await page.getByRole('button', { name: 'Close Payment Modal' }).click();
    await page.getByRole('button', { name: /^Completed \(1\)/ }).click();
    // The browser print pipeline can finish its image decode before a
    // frozen clock advances (decode promises are not timers). Stub only the
    // new receipt iframe's OS print boundary before its document is written.
    // Keep the real receipt HTML, rendering, and all caller logic in place.
    await page.evaluate(() => {
      const append = Node.prototype.appendChild;
      Node.prototype.appendChild = function <T extends Node>(child: T): T {
        const result = append.call(this, child) as T;
        if (child instanceof HTMLIFrameElement && child.dataset.commanderPrintFrame === '1' && child.contentWindow) {
          child.contentWindow.print = () => { child.dataset.testPrintDispatched = 'true'; };
        }
        return result;
      };
    });
    await page.clock.install({ time: new Date('2026-12-09T18:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-09T18:01:00Z'));
    await page.getByRole('button', { name: 'Print Receipt' }).click();
    const receiptFrame = page.frameLocator('iframe[data-commander-print-frame="1"]');
    await expect(receiptFrame.locator('body')).toContainText('Sample Member');
    await expect(receiptFrame.locator('body')).toContainText('$12.00');
    await page.clock.runFor(3000);
    await expect(page.locator('iframe[data-commander-print-frame="1"]')).toHaveAttribute('data-test-print-dispatched', 'true');
    await page.evaluate(() => {
      const iframe = document.querySelector('iframe[data-commander-print-frame="1"]');
      if (iframe instanceof HTMLIFrameElement) {
        iframe.style.width = '340px';
        iframe.style.height = '480px';
        iframe.style.visibility = 'visible';
        iframe.style.background = '#fff';
      }
    });
    await page.locator('iframe[data-commander-print-frame="1"]').screenshot({ path: info.outputPath('staged-receipt.png') });
    await page.evaluate(() => document.querySelector('iframe[data-commander-print-frame="1"]')?.remove());
    await page.clock.resume();

    await page.route('**/api/commander/tournaments/42/dealers', route => {
      if (route.request().method() === 'POST') {
        expect(route.request().postDataJSON()).toEqual({ action: 'push_table', table_number: 2, dealer_id: 8 });
        return route.fulfill({ status: 409, json: { error: { code: 'ON_BREAK', message: 'Scheduled break in progress.' } } });
      }
      return route.fulfill({ json: { success: true, data: {
      tournament: { id: 42, venue_id: 990001, name: 'Sample Tournament' },
      tables: [{ table_number: 2, current_dealer: { id: 7, name: 'Sample Dealer' }, next_dealer: { id: 8, name: 'Relief Dealer' } }],
      available_dealers: [{ id: 8, name: 'Relief Dealer' }],
      } } });
    });
    await page.goto('/commander/td/42/dealers');
    await expect(page.getByRole('button', { name: 'Push This Table' })).toBeEnabled();
    await page.getByRole('button', { name: 'Bring A Dealer In' }).click();
    const relief = page.getByRole('button', { name: /Relief Dealer.*Available/ });
    await expect(relief).toBeVisible();
    await relief.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('staged-dealer-relief.png') });

    await relief.click();
    const confirm = page.getByRole('dialog', { name: 'The Clock Is On Break' });
    await expect(confirm).toBeVisible();
    const push = confirm.getByRole('button', { name: 'Push Anyway' });
    const wait = confirm.getByRole('button', { name: 'Wait' });
    for (const action of [push, wait]) {
      await expect(action).toHaveCSS('background-image', /linear-gradient/);
      await expect(action).not.toHaveCSS('box-shadow', 'none');
    }
    expect(await push.evaluate(button => getComputedStyle(button).backgroundImage)).not.toBe(
      await wait.evaluate(button => getComputedStyle(button).backgroundImage)
    );
    await page.screenshot({ path: info.outputPath('staged-dealer-confirmation.png') });
    await confirm.getByRole('button', { name: 'Wait' }).click();
    await expect(confirm).toBeHidden();

    await page.route('**/api/commander/marketplace/equipment?limit=50', route => route.fulfill({ json: { success: true, data: {
      equipment: [{ id: 9, name: 'Sample Table', category: 'tables', available: true, daily_rate: 25 }],
    } } }));
    await page.route('**/api/commander/marketplace/equipment?my_rentals=*', route => route.fulfill({ json: { success: true, data: {
      rentals: [{ id: 12, equipment_name: 'Sample Table', status: 'confirmed' }],
    } } }));
    await page.goto('/commander/marketplace');
    const views = page.getByRole('group', { name: 'Marketplace Views' });
    const requests = views.getByRole('button', { name: /My Bookings & Rentals/ });
    await expect(requests).toContainText('1');
    for (const tab of [requests, views.getByRole('button', { name: 'Dealers' }), views.getByRole('button', { name: 'Equipment' })]) {
      await tab.click();
      await expect(tab).toHaveAttribute('aria-pressed', 'true');
      expect(await views.getByRole('button').evaluateAll(buttons => buttons.every(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= innerWidth;
      }))).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    }
    await page.getByRole('button', { name: 'Request Rental' }).click();
    await expect(page.getByRole('heading', { name: 'Request Equipment Rental' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('staged-rental.png') });
  });
}

test('assignment cards show floor occupancy, preserve seat navigation and support keyboard allocation', async ({ page, dashboard }) => {
  await dashboard.open();
  const tables = [
    { id: 'cash', table_number: 4, table_name: 'Feature Table', max_seats: 9, active_players: 6, mode: 'cash', game_type: 'nlh', stakes: '$1/$3' },
    { id: 'idle', table_number: 9, max_seats: 8, active_players: 0, mode: 'inactive' },
  ];
  const writes: string[] = [];
  await page.route('**/api/commander/table-assignments', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().method());
    return route.fulfill({ json: { success: true, data: { tables, tournaments: [] } } });
  });
  await page.goto('/commander/table-assignments');
  const grid = page.locator('[data-tour="ta-grid"]');
  await expect(grid).toContainText('6 / 9 Seated');
  await expect(grid).toContainText('3 Open');
  await expect(grid).toContainText('Off Floor');
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await expect(page.locator('button[data-mode="cash"] strong')).toHaveCSS('color', 'rgb(242, 247, 255)');
    await expect(grid.getByText('Cash Game', { exact: true })).toHaveCSS('color', 'rgb(242, 247, 255)');
    await expect.poll(() => grid.locator('img').evaluateAll(images =>
      images.length === 2 && images.every(el => (el as HTMLImageElement).naturalWidth > 0))).toBe(true);
    expect(await grid.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await grid.getByRole('button', { name: 'Assign', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Assign Table 4' });
    await expect(dialog.getByRole('button', { name: 'Cash Game', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.getByLabel('Stakes *')).toHaveValue('$1/$3');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  }
  await page.getByRole('button', { name: 'Bulk Assign' }).click();
  const idle = grid.getByRole('button', { name: 'Select Table 9' });
  await idle.focus();
  await idle.press('Space');
  await expect(idle).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Done Bulk' }).click();
  await grid.getByRole('button', { name: 'Manage Seats' }).click();
  await expect(page).toHaveURL(/\/commander\/table\/cash$/);
  expect(writes).toEqual([]);
});

test('cashier membership retries the same receipt intent after a lost response and reload', async ({ page, dashboard }) => {
  const member = { id: '11111111-1111-4111-8111-111111111111', name: 'Membership Fixture Player' };
  const plan = { id: '22222222-2222-4222-8222-222222222222', name: 'Fixture Week Pass', tier: 'weekly', price_weekly: 25, is_active: true };
  const requests: { key: string | undefined; body: Record<string, unknown> }[] = [];
  const legacyWrites: string[] = [];
  await page.route(/\/api\/commander\/cashier(?:\?|$)/, async route => {
    if (route.request().method() !== 'GET') legacyWrites.push(route.request().method());
    await route.fulfill({ json: { success: true, data: [], summary: {} } });
  });
  await page.route(/\/api\/commander\/members\/search\?/, route => route.fulfill({ json: { success: true, data: [member] } }));
  await page.route(/\/api\/commander\/membership-plans\?/, route => route.fulfill({ json: { success: true, data: { plans: [plan] } } }));
  // The server always prices a member's plan (unused-time credit, promo); the
  // cashier collects only that quoted price (2026-12-17). No credit here.
  await page.route(/\/api\/commander\/memberships\/lifecycle\?/, route => route.fulfill({ json: { success: true, data: {
    member_id: member.id, quote: { plan_id: plan.id, final_price: 25, upgrade_credit: 0, promo_discount: 0, promo_code: null }, quote_error: null,
  } } }));
  await page.route(/\/api\/commander\/staff\/verify-pin$/, route => route.fulfill({
    json: { success: true, data: { valid: true, staff: { id: 'fixture-cashier', role: 'cashier', display_name: 'Fixture Cashier' } } },
  }));
  await page.route(/\/api\/commander\/cashier\/membership$/, async route => {
    const body = route.request().postDataJSON();
    requests.push({ key: route.request().headers()['x-idempotency-key'], body });
    if (requests.length === 1) return route.abort('failed');
    return route.fulfill({ json: {
      success: true, membership_settled: true, membership_member_id: member.id,
      membership: { membership_tier: 'weekly', membership_status: 'active', membership_expires: '2026-12-16T18:00:00Z' },
      membership_plan_name: plan.name, membership_expires_at: '2026-12-16T18:00:00Z',
      data: { id: 'verified-receipt', type: 'membership', player_name: member.name, amount: 25, payment_method: 'cash' },
      replayed: true,
    } });
  });
  await page.route(/\/api\/commander\/members\/11111111-1111-4111-8111-111111111111(?:\?|$)/, async route => {
    // Cashier may independently refresh the selected card after the ledger
    // loads. Only a write here would reintroduce split settlement.
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { success: true, data: { member } } });
      return;
    }
    legacyWrites.push(route.request().method());
    await route.fulfill({ status: 500, json: { success: false } });
  });

  async function submit() {
    await page.getByRole('button', { name: 'Update Membership', exact: true }).click();
    await page.getByRole('button', { name: 'Scan Or Search For Player' }).click();
    await page.getByRole('button', { name: new RegExp(member.name) }).click();
    await page.getByRole('button', { name: new RegExp(plan.name) }).click();
    await page.getByRole('button', { name: /Collect.*Fixture Week Pass/ }).click();
    for (const digit of ['1', '2', '3', '4']) await page.getByRole('button', { name: digit, exact: true }).click();
    await page.getByRole('button', { name: 'Confirm PIN', exact: true }).click();
  }

  await dashboard.open();
  await dashboard.updateProfile({ id: 990001, name: 'Cobalt Verified Room', venue_type: 'club' });
  await page.goto('/commander/cashier');
  await submit();
  await expect.poll(() => requests.length).toBe(1);
  await expect(page.getByRole('heading', { name: 'Membership Updated' })).toHaveCount(0);
  await page.reload();
  await submit();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[0].key).toMatch(/^membership_/);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[1].body).toMatchObject({ member_id: member.id, plan_id: plan.id, amount: 25 });
  await expect(page.getByText('Membership Updated', { exact: true }).first()).toBeVisible();
  expect(legacyWrites).toEqual([]);
});

test('daily summary uses the full business-day ledger and labels shift cash movement', async ({ page, dashboard }) => {
  await dashboard.open();
  const ledger: string[] = [];
  const businessDate = '2026-12-08';
  await page.route(/\/api\/commander\/cashier\?/, route => {
    const query = new URL(route.request().url()).searchParams;
    ledger.push(`${query.get('date')}:${query.get('report')}`);
    const rows = Array.from({ length: 501 }, (_, i) => ({
      id: String(i), type: 'buy_in', payment_method: 'cash', amount: 2, created_at: '2026-12-08T17:00:00.000Z',
    }));
    return route.fulfill({ json: {
      success: true, data: rows, business_date: businessDate, business_today: businessDate,
      summary: { opening_bank: 1000 },
    } });
  });
  await page.route(/\/api\/commander\/staff\/verify-pin$/, route => route.fulfill({
    json: { success: true, data: { valid: true, staff: { id: 'fixture-owner', role: 'owner' } } },
  }));
  await page.goto('/commander/reports/daily-summary');
  await page.getByPlaceholder('• • • •').fill('1234');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect.poll(() => ledger).toContain('today:daily');
  await expect(page.locator('input[type=date]')).toHaveValue(businessDate);
  await expect(page.getByText('Transactions (501)', { exact: true })).toBeVisible();
  await expect(page.getByText('Expected Cash Drawer', { exact: true })).toBeVisible();
  await expect(page.getByText('$2,002.00', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Day (6 AM - 2 PM)', exact: true }).click();
  await expect(page.getByText('Net Cash Movement', { exact: true })).toBeVisible();
  await expect(page.getByText('Expected Cash Drawer', { exact: true })).toHaveCount(0);
});

test('cash review preserves manual call choices on refresh and hides controls on a failed room read', async ({ page, dashboard }) => {
  await dashboard.open();
  const players = ['Ada', 'Casey', 'Dee'].map(id => ({ id, player_name: id, status: 'waiting', game_type: 'nlh', stakes: '1/2' }));
  let waitlistAvailable = true;
  await page.route('**/api/commander/waitlist?**', route => route.fulfill(waitlistAvailable
    ? { json: { success: true, data: players } } : { status: 503, json: { success: false, error: 'Offline' } }));
  await page.route('**/api/commander/tables?**', route => route.fulfill({ json: { success: true,
    data: [{ id: 'a', table_number: 1, status: 'available', max_seats: 2 }] } }));
  await page.goto('/commander/open-game');
  await page.getByRole('button', { name: /NLH 1\/2 3 Waiting/ }).click();
  await page.getByRole('button', { name: /Table 1.*2 Seats/ }).click();
  await page.getByRole('button', { name: 'Review & Confirm' }).click();
  await expect(page.getByRole('button', { name: /Dee/ })).toBeDisabled();
  await page.getByRole('button', { name: /Ada/ }).click();
  await expect(page.getByRole('button', { name: /Open Game & Call Top 1 Player/ })).toBeVisible();
  waitlistAvailable = false;
  await page.getByRole('button', { name: 'Refresh Room Data' }).click();
  await expect(page.getByText(/Could Not Load Waitlist/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Open Game & Call/ })).toHaveCount(0);
  waitlistAvailable = true;
  await page.getByRole('button', { name: 'Try Again' }).click();
  await expect(page.getByRole('button', { name: /Open Game & Call Top 1 Player/ })).toBeVisible();
});

test('an occupied cash table keeps the room open during closeout', async ({ page, dashboard }) => {
  await dashboard.open();
  let roomWrites = 0;
  await page.route('**/api/commander/settings', route => {
    if (route.request().method() !== 'GET') roomWrites++;
    return route.fulfill({ json: { success: true, data: { room_open: true, venue_id: 990001 } } });
  });
  await page.route('**/api/commander/tables?**', route => route.fulfill({ json: { success: true,
    data: [{ id: 'occupied', table_number: 7, status: 'in_use', mode: 'cash', current_players: 1 }] } }));
  let releaseRequests = 0;
  await page.route('**/api/commander/table-assignments', async route => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postDataJSON()).toMatchObject({ table_ids: ['occupied'], mode: 'inactive', expected: {
      occupied: { mode: 'cash', game: null, status: 'in_use', game_type: null, stakes: null, tournament: null },
    } });
    releaseRequests++;
    return route.fulfill({ status: 409, json: { success: false, error: { message: 'Check out the player first.' } } });
  });
  await page.goto('/commander/poker-room');
  await page.getByRole('button', { name: /Room Open/ }).click();
  await page.getByRole('button', { name: /Close All Cash Tables/ }).click();
  await expect(page.getByText(/Room Remains Open/)).toBeVisible();
  expect(roomWrites).toBe(0);
  expect(releaseRequests).toBe(1);
});

for (const entry of ['Floor Map', 'Tables'] as const) {
  test(`${entry} cash break previews, confirms, and refreshes the closed room without a separate delete`, async ({ page, dashboard }) => {
    await dashboard.open();
    let closed = false;
    let closedReads = 0;
    let deletes = 0;
    const requests: Array<{ request_id: string; dry_run?: boolean; expected?: string }> = [];
    const game = { id: 'break-game-7', table_id: 'break-table-7', game_type: 'NLH', stakes: '1/2', status: 'running', current_players: 1 };
    await page.route('**/api/commander/tables?**', route => {
      if (closed) closedReads++;
      return route.fulfill({ json: { success: true, data: { tables: [
        { id: game.table_id, table_number: 7, max_seats: 9, status: closed ? 'available' : 'in_use',
          mode: closed ? 'inactive' : 'cash', current_game_id: closed ? null : game.id, commander_games: closed ? [] : [game] },
      ] } } });
    });
    await page.route('**/api/commander/games/venue/**', route => route.fulfill({ json: { success: true, data: { games: closed ? [] : [game] } } }));
    await page.route('**/api/commander/games/break-game-7', route => {
      if (route.request().method() === 'DELETE') deletes++;
      return route.fulfill({ status: 409, json: { success: false } });
    });
    await page.route('**/api/commander/games/break-game-7/break', route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      if (body.dry_run) return route.fulfill({ json: { success: true, data: {
        dry_run: true, preview: 'reviewed-seats', table_number: 7, moves: [{ player_name: 'Casey', to_table: 9, to_seat: 2 }], waitlist: [],
      } } });
      expect(body.expected).toBe('reviewed-seats');
      expect(body.request_id).toBe(requests[0].request_id);
      closed = true;
      return route.fulfill({ json: { success: true, data: { game_id: game.id, closed: true, moved: 1, listed: 0 } } });
    });
    if (entry === 'Floor Map') {
      await page.goto('/commander/floor?tableId=break-table-7');
      await page.getByRole('button', { name: 'Close Table', exact: true }).click();
    } else {
      await page.goto('/commander/tables');
      await page.getByRole('button', { name: 'Tools For Table 7', exact: true }).click();
      await page.getByRole('button', { name: 'Close Game', exact: true }).click();
    }
    await expect(page.getByText(/Casey To Table 9 Seat 2/)).toBeVisible();
    expect(requests).toHaveLength(1);
    await page.getByRole('button', { name: 'Break And Close', exact: true }).click();
    await expect.poll(() => closedReads).toBeGreaterThan(0);
    if (entry === 'Floor Map') {
      await expect(page.getByRole('button', { name: 'Table 7 Details' })).toHaveAttribute('aria-expanded', 'false');
    } else {
      await expect(page.getByRole('button', { name: 'Close Game', exact: true })).toHaveCount(0);
      await expect(page.getByText('Game Closed Successfully')).toBeVisible();
    }
    expect(requests).toHaveLength(2);
    expect(deletes).toBe(0);
  });
}

test('cashier totals and game and leaderboard actions fit the phone and desktop', async ({ page, dashboard }, info) => {
  await dashboard.open();
  await dashboard.updateProfile({ id: 990001, name: 'Cobalt Verified Room', venue_type: 'club' });
  const game = 'No Limit Hold’em Championship';
  const board = 'Weekly Tournament Points';
  await page.route('**/api/commander/game-types?include_inactive=true', route => route.fulfill({ json: {
    success: true, data: [{ id: 'game-fit', name: game, short_code: 'NLH', stakes: '1/2', is_active: true, min_buyin: 100, max_buyin: 300, max_players: 9 },
      { id: 'second-game', name: 'Pot Limit Omaha', short_code: 'PLO', is_active: true, min_buyin: 100, max_buyin: 400, max_players: 8 }],
  } }));
  await page.route('**/api/commander/leaderboards?status=all*', route => route.fulfill({ json: {
    success: true, data: { leaderboards: [{ id: 'board-fit', name: board, status: 'completed', leaderboard_type: 'custom', period_type: 'monthly' }] },
  } }));
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto('/commander/cashier');
    const drawer = page.getByRole('region', { name: 'Daily Cage Drawer Reconciliation' });
    const metrics = drawer.locator('dl > div');
    await expect(metrics).toHaveCount(6);
    await expect.poll(() => drawer.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    for (const metric of await metrics.all()) {
      const box = (await metric.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    await drawer.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('cage-metrics-' + width + '.jpg') });
    for (const [route, title] of [['game-types', game], ['leaderboard-builder', board]]) {
      await page.goto('/commander/' + route);
      const heading = page.getByRole('heading', { name: title });
      const edit = page.getByRole('button', { name: 'Edit ' + title, exact: true });
      await expect(heading).toBeVisible();
      await expect(edit).toBeVisible();
      await heading.scrollIntoViewIfNeeded();
      const textBox = (await heading.boundingBox())!, editBox = (await edit.boundingBox())!;
      expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(editBox.width).toBeGreaterThanOrEqual(44);
      expect(editBox.x + editBox.width).toBeLessThanOrEqual(width);
      if (width === 390) expect(editBox.y).toBeGreaterThanOrEqual(textBox.y + textBox.height);
      await page.screenshot({ path: info.outputPath(route + '-' + width + '.jpg') });
    }
  }
});

test.describe('Earned Rewards For Home Game Operators', () => {
  test.use({ staffTier: 'home_game' });

  test('Settings sets up venue rewards from 5 pre-made templates, customizes fields, and reads updated values on reload', async ({ page, dashboard }) => {
    expect(dashboard).toBeDefined(); // Installs the isolated Home Game fixture.
    let configured = false;
    let rules = {
      enabled: false,
      template_key: 'classic_club',
      program_name: 'Earned Venue Rewards',
      points_per_hour: 10,
      gold_points: 100,
      platinum_points: 250,
      vip_points: 500,
      max_session_hours: 24,
      standard_label: 'Standard',
      gold_label: 'Gold',
      platinum_label: 'Platinum',
      vip_label: 'VIP',
      standard_perk: '',
      gold_perk: '',
      platinum_perk: '',
      vip_perk: '',
      revision: null as string | null,
    };
    let saves = 0;
    await page.route(/\/api\/(?:commander\/)?memberships\/rewards\?/, async route => {
      const request = route.request();
      expect(new URL(request.url()).searchParams.get('venue_id')).toBe('990001');
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        expect(body).toMatchObject({
          enabled: true,
          template_key: 'grinders_club',
          program_name: 'House Grinders Custom',
          points_per_hour: 20,
          gold_label: 'All-Star',
          gold_points: 250,
          platinum_points: 750,
          vip_points: 1500,
          max_session_hours: 12,
          expected_revision: null,
        });
        saves += 1;
        configured = true;
        const { expected_revision: _rev, ...savedRules } = body;
        rules = { ...rules, ...savedRules, revision: '10000000-0000-4000-8000-000000000002' };
      }
      await route.fulfill({ json: { success: true, data: { configured, rules, can_edit: true } } });
    });
    await page.route('**/api/commander/staff/verify-pin', async route => {
      expect(route.request().postDataJSON()).toMatchObject({ venue_id: 990001, pin_code: '5148' });
      await route.fulfill({ json: { success: true, data: { valid: true, staff: { id: 'local-fixture-owner', role: 'owner', venue_id: 990001 } } } });
    });
    await page.goto('/commander/settings#billing');
    // Settings is tabbed since the Reports & Systems pass; the rewards rules sit under Time Billing & Comps.
    await page.getByPlaceholder('• • • •').fill('5148');
    await page.getByRole('button', { name: 'Unlock' }).click();
    const rewards = page.getByRole('region', { name: 'Earned Venue Rewards' });
    await expect(rewards.getByRole('button', { name: 'Set Up Earned Rewards Program' })).toBeVisible();
    await rewards.getByRole('button', { name: 'Set Up Earned Rewards Program' }).click();
    await expect(rewards.locator('[data-reward-template]')).toHaveCount(5);
    await rewards.locator('[data-reward-template="grinders_club"]').click();
    await rewards.getByLabel('Program Name', { exact: true }).fill('House Grinders Custom');
    await rewards.getByLabel('Gold Tier Name', { exact: true }).fill('All-Star');
    await rewards.getByRole('spinbutton', { name: 'Points Per Hour' }).fill('20');
    await rewards.getByRole('spinbutton', { name: 'Longest Sitting Counted (Hours)' }).fill('12');
    await rewards.getByRole('button', { name: 'Save Rewards Rules' }).click();
    await expect(rewards.getByRole('status')).toHaveText('Rewards Rules Saved');
    await page.reload();
    await expect(rewards.getByRole('heading', { name: 'House Grinders Custom' })).toBeVisible();
    await expect(rewards.getByRole('spinbutton', { name: 'Points Per Hour' })).toHaveValue('20');
    await expect(rewards.getByRole('spinbutton', { name: 'Longest Sitting Counted (Hours)' })).toHaveValue('12');
    expect(saves).toBe(1);
  });
});

test('Membership Plans hides Earned Venue Rewards until configured and excludes sale of earned tiers', async ({ page, dashboard }) => {
  expect(dashboard).toBeDefined();
  const plans = [
    ...['Daily', 'Weekly', 'Monthly', 'Yearly'].map((name, index) => ({
      id: `fixture-plan-${index}`, tier: name.toLowerCase(), name: `${name} Membership`, is_active: true,
      [`price_${name.toLowerCase()}`]: name === 'Monthly' ? 30 : 10 + index,
    })),
    { id: 'fixture-legacy-vip', tier: 'vip', name: 'VIP Membership', is_active: true, price_monthly: 50 },
  ];
  let configured = false;
  await page.route(/\/api\/(?:commander\/)?membership-plans\?/, route =>
    route.fulfill({ json: { success: true, data: { plans } } }));
  await page.route(/\/api\/(?:commander\/)?memberships\/rewards\?/, route => route.fulfill({ json: {
    success: true,
    data: {
      configured,
      can_edit: true,
      rules: {
        enabled: configured,
        template_key: 'classic_club',
        program_name: 'Earned Venue Rewards',
        points_per_hour: 10,
        gold_points: 100,
        platinum_points: 250,
        vip_points: 500,
        max_session_hours: 24,
        standard_label: 'Standard',
        gold_label: 'Gold',
        platinum_label: 'Platinum',
        vip_label: 'VIP',
        standard_perk: '',
        gold_perk: '',
        platinum_perk: '',
        vip_perk: '',
        revision: configured ? '10000000-0000-4000-8000-000000000002' : null,
      },
    },
  } }));
  await page.route('**/api/commander/staff/verify-pin', route =>
    route.fulfill({ json: { success: true, data: { valid: true, staff: { id: 'local-fixture-owner', role: 'owner', venue_id: 990001 } } } }));
  await page.goto('/commander/membership-plans');
  const gate = page.getByRole('heading', { name: 'Access Restricted' });
  const paid = page.getByRole('region', { name: 'Membership Plans', exact: true });
  await expect(gate.or(paid)).toBeVisible();
  if (await gate.isVisible()) {
    await page.getByPlaceholder('• • • •').fill('5148');
    await page.getByRole('button', { name: 'Unlock' }).click();
  }
  for (const period of ['Daily', 'Weekly', 'Monthly', 'Yearly']) {
    await expect(paid.getByRole('heading', { name: `${period} Membership`, exact: true })).toBeVisible();
    await expect(paid.getByText(period, { exact: true })).toBeVisible();
  }
  await expect(paid.getByRole('heading', { name: 'VIP Membership' })).toHaveCount(0);
  // Hidden until the owner sets up an Earned Venue Rewards program
  await expect(page.getByRole('region', { name: 'Earned Venue Rewards' })).toHaveCount(0);

  // Once configured & enabled, Earned Venue Rewards appears with the venue's tier ladder
  configured = true;
  await page.reload();
  await expect(page.getByRole('region', { name: 'Earned Venue Rewards' }).getByRole('list', { name: 'Rewards Tier Ladder' }).getByRole('listitem'))
    .toHaveText(['StandardStarting Tier', 'Gold100 Points~10 Hrs Play', 'Platinum250 Points~25 Hrs Play', 'VIP500 Points~50 Hrs Play']);
});

test('the Promotions & Displays card matches the approved three-screen image and the tool panel retains four screens', async ({ page, dashboard }) => {
  await dashboard.open();
  const card = page.locator('[data-room-card="displays"]');
  const screenTitles = ['WAITING LIST', 'TOURNAMENT 1', 'LEADERBOARDS 2', 'BBJ AND PROMOTIONS'];
  await expect(card.locator('[data-landing-approved-wall] img')).toHaveAttribute('src', /displays-approved-480.webp/);
  await expect(card.locator('[data-wall-screen]')).toHaveCount(0);
  await card.getByRole('button', { name: 'Open Promotions & Displays Tools' }).click();
  const dialog = page.getByRole('dialog', { name: 'Promotions & Displays' });
  for (const title of screenTitles) await expect(dialog.locator(`[data-wall-screen="${title}"]`)).toBeVisible();
});

test('display tools open headerless preview controls and direct TV screens stay clean', async ({ page, dashboard }) => {
  await dashboard.open('/commander/dashboard?card=displays');
  for (const [name, slug, query] of [
    ['Display: Announcements', 'announcements', 'manage=1'],
    ['Display: Promotions', 'promotions', 'preview=1'],
    ['Display: Leaderboard', 'leaderboard', 'preview=1'],
    ['Display: Combined', 'combined', 'preview=1'],
    ['Dealer Rotation', 'dealers', 'preview=1'],
  ]) {
    const path = '/commander/displays/' + slug;
    await page.getByRole('dialog', { name: 'Promotions & Displays' }).getByRole('button', { name, exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === path && url.search === '?' + query);
    await expect(page.locator('[data-artwork="approved-global-header"]')).toHaveCount(0);
    await expect(page.locator('[data-public-commander-header]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open Menu', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
    await page.goto(path);
    await expect(page.locator('[data-artwork="approved-global-header"]')).toHaveCount(0);
    await expect(page.locator('[data-public-commander-header]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open Menu', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
    await dashboard.open('/commander/dashboard?card=displays');
  }
});

test('a rejected custom TV alert keeps the headline available for review', async ({ page, dashboard }) => {
  await page.route('**/api/commander/displays/takeover*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ status: 503, json: { success: false, error: 'TV Feed Unavailable' } });
  });
  await dashboard.open('/commander/dashboard?card=displays');
  await page.getByRole('dialog', { name: 'Promotions & Displays' }).getByRole('button', { name: 'TV Displays', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByText('Room-Wide TV Controls', { exact: true }).click();
  await page.getByRole('button', { name: 'Custom Alert', exact: true }).click();
  const headline = page.getByRole('textbox', { name: 'Alert Headline' });
  await headline.fill('Test Alert Draft');
  await page.getByRole('button', { name: 'Broadcast Custom Alert' }).click();
  await expect(page.getByText('TV Feed Unavailable', { exact: true })).toBeVisible();
  await expect(headline).toHaveValue('Test Alert Draft');
});

for (const width of [390, 1440]) {
  test('live room pulse retains responsive metric separation and operational control relief at ' + width, async ({ page, dashboard }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await dashboard.open();
    const pulse = page.getByRole('region', { name: 'Live Room Pulse And Quick Search' });
    await pulse.getByRole('button', { name: 'More Actions', exact: true }).click();
    await expect(pulse.getByRole('group', { name: 'Room Controls' })).toBeVisible();
    const metrics = pulse.getByRole('button', { name: /^(Open Tables|Seated Players|Waitlist Depth|Active Floor Calls|Active Tournaments|Daily Cage Net):/ });
    await expect(metrics).toHaveCount(6);
    const boxes = await metrics.evaluateAll(elements => elements.map(element => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    }));
    if (width < 1100) expect(boxes[1].left - boxes[0].right, 'each metric has room for its raised edge').toBeGreaterThanOrEqual(4);
    else expect(Math.abs(boxes[1].left - boxes[0].right)).toBeLessThan(1);
    if (width < 768) expect(boxes[2].top - boxes[0].bottom).toBeGreaterThanOrEqual(4);
    await pulse.getByRole('textbox', { name: 'Quick-Jump Features' }).fill('tables');
    await expect(pulse.getByRole('button', { name: 'Clear Search' })).toBeVisible();
    const controls = await pulse.locator('button:visible').evaluateAll(buttons => buttons.map(button => {
      const shadows = getComputedStyle(button).boxShadow.replace(/rgba?\([^)]*\)/g, '').split(',').map(shadow => ({
        inset: shadow.includes('inset'),
        y: Number.parseFloat(shadow.replace('inset', '').trim().split(/\s+/)[1]),
      }));
      return {
        label: button.getAttribute('aria-label') || button.textContent?.trim(),
        upper: shadows.some(shadow => shadow.inset && shadow.y >= 1),
        lower: shadows.some(shadow => !shadow.inset && shadow.y >= 2),
      };
    }));
    expect(controls.length).toBeGreaterThanOrEqual(16);
    const raisedControls = width < 1100 ? controls : controls.filter(control => !/^(Open Tables|Seated Players|Waitlist Depth|Active Tournaments):|^Fewer Actions$/.test(control.label || ''));
    expect(raisedControls.filter(control => !control.upper || !control.lower), 'expanded operational controls retain upper and lower relief').toEqual([]);
    await pulse.getByRole('button', { name: 'Clear Search' }).click();
    await expect(pulse.getByRole('textbox', { name: 'Quick-Jump Features' })).toHaveValue('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath('dashboard-controls-' + width + '.jpg'), fullPage: true });
  });

  test('room dashboard uses the Members masthead and raised category surfaces at ' + width, async ({ page, dashboard }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await dashboard.open();
    const masthead = page.locator('[data-cobalt-page-header]');
    await expect(masthead.getByRole('heading', { level: 1 })).toHaveText('Cobalt Verified Room');
    await expect(page.locator('[data-commander-header="landing"]')).toBeVisible();
    await expect(page.locator('[data-room-card]')).toHaveCount(6);
    const help = masthead.getByRole('button', { name: 'Help For Dashboard' });
    await expect(help).toBeVisible();
    const playersMetric = page.getByRole('button', { name: 'Seated Players: 7' });
    // Desktop is the approved continuous band; phones retain separated raised metrics.
    if (width === 1440) {
      await expect(playersMetric).toHaveCSS('box-shadow', 'none');
      await expect(playersMetric).toHaveCSS('border-radius', '0px');
      expect(await playersMetric.evaluate(el => getComputedStyle(el, '::before').width)).toBe('1px');
      const card = page.locator('[data-room-card="tournaments"]');
      await expect(card.getByRole('button', { name: 'Tournament Manager', exact: true })).toHaveCount(0);
      await expect(card.getByRole('button', { name: 'All Tournaments & Events Tools', exact: true })).toHaveCSS('box-shadow', /inset/);
    } else {
      await expect(playersMetric).toHaveCSS('box-shadow', /inset/);
    }
    await page.screenshot({ path: info.outputPath('dashboard-' + width + '.jpg') });
    await help.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.screenshot({ path: info.outputPath('dashboard-help-' + width + '.jpg') });
    await page.keyboard.press('Escape');
    await roomTrigger(page, 'Tournaments & Events').click();
    const dialog = roomDialog(page, 'Tournaments & Events');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-cobalt-tool-card]').first()).toHaveCSS('box-shadow', /inset/);
    await expect(dialog.getByRole('button', { name: 'Close Tools' })).toHaveCSS('box-shadow', /inset/);
    await page.screenshot({ path: info.outputPath('dashboard-category-' + width + '.jpg') });
  });
}

test('record-only staff resolution and removal actions keep their semantic materials', async ({ page, dashboard }) => {
  await dashboard.open();
  const created_at = new Date().toISOString();
  const fixture = async (suffix: string, data: unknown) => page.route('**/api/commander/' + suffix + '?*', route =>
    route.request().method() === 'GET' ? route.fulfill({ json: { success: true, data } }) : route.abort());
  await fixture('announcements', [{ id: 'fixture-notice', title: 'Room notice', message: 'Fixture notice', is_active: true, created_at }]);
  await fixture('floor-calls', [{ id: 'fixture-call', table_number: 1, status: 'pending', priority: 'normal', reason: 'ruling', created_at }]);
  await fixture('incidents', { incidents: [{ id: 'fixture-ruling', description: 'Fixture ruling', resolved: false, created_at }] });
  const buttons = [
    { path: 'announcements', opener: 'Remove Announcement', action: 'Remove', expected: /^linear-gradient\(rgb\(194, 85, 100\)/ },
    { path: 'floor-calls', opener: 'Resolve With Note', action: 'Resolve', expected: /^linear-gradient\(rgb\(100, 159, 245\)/ },
    { path: 'incidents', opener: /Fixture ruling/, action: 'Mark As Resolved', expected: /^linear-gradient\(rgb\(100, 159, 245\)/ },
  ];
  for (const { path, opener, action, expected } of buttons) {
    await page.goto('/commander/' + path);
    await page.getByRole('button', { name: opener, exact: typeof opener === 'string' }).first().click();
    const key = page.getByRole('dialog').getByRole('button', { name: action, exact: true });
    await expect(key).toHaveCSS('background-image', expected);
    await expect(key).toHaveCSS('box-shadow', /inset/);
  }
});

for (const width of [390, 1440]) {
  test('representative page headers preserve full scenes and one rim at ' + width, async ({ page, dashboard }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await dashboard.open();
    // This harness rejects hosted targets and intercepts every API request.
    // Model an already verified owner PIN for these local presentation states;
    // the production census continues to report real PIN gates as gates.
    await page.evaluate(() => {
      for (const path of ['/commander/staff', '/commander/cashier', '/commander/reports']) {
        sessionStorage.setItem('pin_unlock_' + path, 'true');
      }
    });
    for (const path of ['/commander/staff', '/commander/members', '/commander/tournaments', '/commander/reports/tournament-results']) {
      await page.goto(path);
      const header = page.locator('.cmd-sd-header');
      await expect(header).toBeVisible();
      const scene = header.locator('.cmd-sd-header__scene');
      await expect.poll(() => scene.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
      await expect(scene).toHaveCSS('object-fit', 'cover');
      await expect(header.locator('.cmd-sd-header__seal img')).toHaveCSS('object-fit', 'contain');
      const titleInk = await header.locator('.cmd-sd-header__title').evaluate(title => {
        const style = getComputedStyle(title);
        return parseFloat(style.paddingRight) / parseFloat(style.fontSize);
      });
      expect(titleInk, 'allow the final italic glyph to extend beyond its advance').toBeGreaterThanOrEqual(.19);
      await expect(scene).toHaveCSS('mask-image', /linear-gradient\(/);
      const frame = await header.evaluate(element => {
        const host = getComputedStyle(element);
        const rim = getComputedStyle(element, '::after');
        const outer = element.getBoundingClientRect();
        const art = element.querySelector('.cmd-sd-header__scene')!.getBoundingClientRect();
        return {
          borders: [host.borderTopWidth, host.borderRightWidth, host.borderBottomWidth, host.borderLeftWidth],
          inset: host.boxShadow.includes('inset'),
          bezel: rim.borderImageSource,
          edge: [rim.top, rim.right, rim.bottom, rim.left],
          artInside: art.left >= outer.left && art.right <= outer.right && art.top > outer.top && art.bottom < outer.bottom,
          overflow: element.scrollWidth > element.clientWidth,
        };
      });
      expect(frame.borders, path).toEqual(['0px', '0px', '0px', '0px']);
      expect(frame.inset, path + ': no second frame').toBe(false);
      expect(frame.bezel, path).toContain('satin-bezel');
      expect(frame.edge, path).toEqual(['0px', '0px', '0px', '0px']);
      expect(frame.artInside, path + ': artwork fits inside bezel').toBe(true);
      expect(frame.overflow, path).toBe(false);
      await header.screenshot({ path: info.outputPath(path.replaceAll('/', '_') + '-' + width + '.png') });
    }
  });
}

test('member CSV import keeps expiry and original row numbers through preview and commit', async ({ page, dashboard }) => {
  await dashboard.open();
  const commits: string[] = [];
  await page.route('**/api/commander/members/import', route => {
    const { rows, dry_run } = route.request().postDataJSON();
    expect(rows).toHaveLength(2);
    expect(rows[0].membership_expires).toBe('2027-03-01T03:30:00Z');
    if (!dry_run) commits.push(rows[0].membership_expires);
    const errors = [{ row: 2, name: 'Third Player', reason: 'Invalid Email Address', raw: rows[1] }];
    return route.fulfill({ json: { success: true, data: { would_import: 1, invalid: 1, imported: 1, errors } } });
  });
  await page.goto('/commander/member-import');
  // Two file inputs since wave 2 (spreadsheet and sign-in photo): name the spreadsheet one.
  await page.getByTestId('member-import-file-input').setInputFiles({
    name: 'club.csv', mimeType: 'text/csv',
    buffer: Buffer.from('First Name,Last Name,Membership Expires,Email\nMissing,,,\nSecond,Player,2027-03-01T03:30:00Z,\nThird,Player,,bad'),
  });
  await expect(page.getByLabel('Map Column Membership Expires')).toHaveValue('membership_expires');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const serverError = page.getByText('Row 3: Third Player - Invalid Email Address', { exact: true });
  await expect(serverError).toBeVisible();
  await page.getByRole('button', { name: 'Import 2 Members' }).click();
  await expect(page.getByRole('heading', { name: 'Import Results' })).toBeVisible();
  await expect(serverError).toBeVisible();
  await expect(page.getByText('Row 1: Missing - Skipped: Last Name Is Missing', { exact: true })).toBeVisible();
  expect(commits).toHaveLength(1);
});

// Real menus in the local application; fixture is PIN-only and all network
// calls are intercepted. No real authentication factor or account is changed.
test('both staff hamburger menus open personal two-factor setup without granting Settings access', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await dashboard.open();
  for (const path of ['/commander/dashboard', '/commander/waitlist/desk']) {
    if (path !== '/commander/dashboard') await page.goto(path);
    await expect(page).toHaveURL(new RegExp(path + '$'));
    await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
    const entry = page.getByRole('button', { name: 'Two-Factor Sign In', exact: true });
    await expect(entry).toBeVisible();
    await entry.click();
    const dialog = page.getByRole('dialog', { name: 'Two-Factor Needed', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/A PIN Alone Is Not Enough Here/)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(path + '$'));
    await expect(page.getByTestId('staff-two-factor-prompt')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    // Manual setup must remain available after closing the previous dialog.
    await page.getByRole('button', { name: 'Open Menu', exact: true }).click();
    await page.getByRole('button', { name: 'Two-Factor Sign In', exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test.describe('Personal Home Game Host', () => {
  test.use({staffTier:'home_game',staffUserId:'host-fixture',staffRole:'owner'});
  test('personal hosts see their lineup, QR invitation and schedule without room operations', async ({page,dashboard},info) => {
    expect(dashboard).toBeDefined();
    await page.addInitScript(() => {
      const staff=JSON.parse(localStorage.getItem('commander_staff') || '{}');
      localStorage.setItem('commander_staff',JSON.stringify({...staff,auth_type:'account',pin_verified:false}));
      localStorage.setItem('smarter-poker-auth',JSON.stringify({
        access_token:'local-host-only',refresh_token:'local-test-only',
        expires_at:Math.floor(Date.now()/1000)+86400,user:{id:'host-fixture'}
      }));
    });
    const group={id:'host-group',name:'Friday Night Poker',city:'Austin'};
    await page.route('**/api/commander/my-commander-accounts',route=>route.fulfill({json:{home_groups:[group]}}));
    await page.route('**/api/commander/home-games/host-summary?*',route=>route.fulfill({json:{
      ...group,owner:true,members:48,followers:126,listing:'Listed',pending:3,slug:'friday-night',zone:'America/Chicago',
      events:[{id:'event',title:'Friday Night Holdem',scheduled_date:'2026-12-18',start_time:'19:00',game_type:'nlhe',
        status:'scheduled',max_players:9,min_players:6,reserved:7,confirmed:6,pending:1,open:2,waiting:3}]
    }}));
    await page.goto('/commander/dashboard');
    await expect(page.getByText('Friday Night Holdem')).toBeVisible();
    await expect(page.getByText('Live Room Pulse')).toHaveCount(0);
    await expect(page.getByRole('link',{name:'Game Night Mode'})).toHaveAttribute('href','https://smarter.poker/hub/commander/home-games/host-group/manage?tab=night&lineupEvent=event');
    await expect(page.getByRole('link',{name:'View Lineup'})).toHaveAttribute('href','https://smarter.poker/hub/home-games/friday-night?lineupEvent=event#lineup');
    for (const width of [360,390,1440]) {
      await page.setViewportSize({width,height:850});
      await expect(page.getByRole('navigation',{name:'Home Game'})).toBeInViewport();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({path:info.outputPath('home-host-'+width+'.png')});
    }
    await page.getByRole('button',{name:'Invite Players'}).click();
    await expect(page.getByAltText('Scan To View The Home Game')).toBeVisible();
    const homeNav = page.getByRole('navigation',{name:'Home Game'});
    await expect(homeNav.getByRole('button')).toHaveCount(6);
    await homeNav.getByText('Live Room').click();
    await expect(page.getByRole('link',{name:'Manage Seats'})).toHaveAttribute('href',/lineupEvent=event#lineup$/);
    await homeNav.getByText('More',{exact:true}).click();
    await page.getByLabel('Dashboard View').selectOption('Advanced');
    await page.getByText('Practice Mode',{exact:true}).click();
    await page.getByRole('button',{name:'Open Table 2'}).click();
    await page.getByRole('button',{name:'Call Next'}).click();
    await expect(page.getByText(/8 Reserved · 10 Open · 5 Waiting/)).toBeVisible();
    await page.getByRole('button',{name:'Reset Demo Game'}).click();
    await expect(page.getByText(/7 Reserved · 2 Open · 6 Waiting/)).toBeVisible();
    await page.getByText('Practice Mode',{exact:true}).click();
    await page.getByText('Seat And Dealer Draw',{exact:true}).click();
    await page.getByLabel('One Name Per Line').fill('Test One\nTest Two');
    await page.getByRole('button',{name:'Draw Seats'}).click();
    await expect(page.getByText(/Table 1 · Seat 1 · Dealer/)).toBeVisible();
    await page.setViewportSize({width:360,height:820});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await homeNav.getByText('Messages').click();
    await expect(page.getByRole('link',{name:'Message My Players'})).toHaveAttribute('href',/host-group\/manage\?tab=settings&action=announce/);
    await page.getByRole('button',{name:'Open Menu',exact:true}).click();
    await expect(page.getByRole('link',{name:'My Home Games'})).toBeVisible();
    await expect(page.locator('.cmd-menu-lock-badge')).toHaveCount(0);
    await expect(page.locator('.cmd-menu-item').filter({hasText:/Cashier|Create Club Page|Show All Screens|Show Essentials Only/})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Two-Factor Sign In',exact:true})).toBeVisible();
    await page.screenshot({path:info.outputPath('home-host-menu.png')});
  });
});

test('All six tool panels: search keeps the matching destination and recovers from an empty result', async ({ page, dashboard }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await dashboard.open();
  for (const [title, query, label, href, count] of [
    ['Waiting List & Player Management', 'membership plans', 'Membership Plans', '/commander/membership-plans', 6],
    ['Tournaments & Events', 'tournament clocks', 'Tournament Clocks', '/commander/displays?filter=clock', 7],
    ['Tables & Floor', 'floor map', 'Floor Map', '/commander/floor', 6],
    ['Promotions & Displays', 'leaderboard builder', 'Leaderboard Builder', '/commander/leaderboard-builder', 12],
    ['Staff & Operations', 'attendance', 'Clock-In / Out', '/commander/time-clock', 9],
    ['Reports & System', ' REVENUE REPORT ', 'Revenue Report', '/commander/reports/revenue', 20],
  ] as const) {
    await roomTrigger(page, title).click();
    const dialog = roomDialog(page, title);
    const search = dialog.getByRole('searchbox', { name: 'Find A Tool' });
    const tools = dialog.locator('[data-cobalt-tool-card]:visible');
    await expect(tools).toHaveCount(count);
    await search.fill('unmatched-query');
    await expect(tools).toHaveCount(0);
    await expect(dialog.getByText('No Tools Match Your Search.')).toBeVisible();
    await search.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Close Tools' })).toBeFocused();
    await search.fill(query);
    await expect(tools).toHaveCount(1);
    await expect(tools).toHaveAccessibleName(label);
    await expect(tools).toHaveAttribute('data-feature-href', href);
    await search.press('Tab');
    await expect(tools).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(search).toBeFocused();
    await search.clear();
    await expect(tools).toHaveCount(count);
    await dialog.getByRole('button', { name: 'Close Tools' }).click();
  }
});
