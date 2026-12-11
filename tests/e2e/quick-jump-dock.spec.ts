/**
 * Quick Jump dock never covers a page control (2026-12-11, Promotions and
 * Displays lane 4).
 *
 * The floating Quick Jump toolbar used to sit over list rows and over the
 * third promotion card. It now rests as one small corner button that opens on
 * hover, focus or a first tap, and steps aside while a control lies under it.
 * This spec loads six representative staff pages at 1440x1000 and 390x844 on
 * populated fixtures, scrolls each through the top, the middle and the bottom,
 * and checks that no visible button, link or field shares area with the dock
 * whenever the dock is showing.
 *
 * Local only:
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3114 npx playwright test \
 *     tests/e2e/quick-jump-dock.spec.ts --project=chromium
 */
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

test.use({ serviceWorkers: 'block', video: 'off' });

const SHOTS = process.env.QUICK_JUMP_SHOTS || '';
const VENUE = 990001;
const NOW = new Date().toISOString();

const PAGES: [string, string][] = [
  ['promotions', '/commander/promotions'],
  ['high-hands', '/commander/high-hands'],
  ['comps', '/commander/comps'],
  ['displays', '/commander/displays'],
  ['notifications', '/commander/notifications'],
  ['leaderboard-builder', '/commander/leaderboard-builder'],
];

const names = ['Riley North', 'Ava Stone', 'Marcus Lee', 'Dana Cruz', 'Sam Ortiz', 'Jo Park', 'Lena Voss', 'Theo Banks'];

function fixtureData(path: string, q: URLSearchParams): unknown {
  if (path === '/promotions' && q.get('resource') === 'jackpots') {
    return { jackpots: [{ id: 'j1', name: 'Bad Beat Jackpot', current_amount: 48250, seed_amount: 10000, status: 'active' }] };
  }
  if (path === '/promotions' || path === '/promotions/active') {
    return { promotions: Array.from({ length: 9 }, (_, i) => ({
      id: `p${i}`, name: `Promotion Number ${i + 1}`, description: 'Best Hand Each Half Hour Wins.',
      promotion_type: ['high_hand', 'splash_pot', 'drawing'][i % 3], status: 'active', prize_value: 100 * (i + 1), prize_type: 'cash', settings: {},
    })) };
  }
  if (path === '/high-hands') {
    const list = names.map((n, i) => ({ id: `h${i}`, player_name: n, hand_rank: '7', hand_description: 'Aces Full Of Kings', notes: '', table_number: i + 1,
      cards: ['As', 'Ah', 'Ad', 'Ks', 'Kh'], hand_cards: ['As', 'Ah', 'Ad', 'Ks', 'Kh'], prize_amount: 300, verified: true, status: 'verified', created_at: NOW }));
    return { high_hands: list, current_high: list[0], interval_start: NOW, period_awarded: false, total: list.length };
  }
  if (path.startsWith('/leaderboards')) {
    const entries = names.map((n, i) => ({ id: `e${i}`, rank: i + 1, player_name: n, points: 1800 - i * 100, total_points: 1800 - i * 100 }));
    return { leaderboards: [{ id: 'lb1', name: 'December Points Race', leaderboard_type: 'points', status: 'active', is_active: true, entries }], entries };
  }
  if (path.startsWith('/members')) {
    return { members: names.map((n, i) => ({ id: `m${i}`, first_name: n.split(' ')[0], last_name: n.split(' ')[1], phone: `555010${i}`, status: 'active', comp_balance: 25 * i })) };
  }
  if (path.startsWith('/notifications')) {
    return { notifications: names.map((n, i) => ({ id: `n${i}`, title: `Seat Ready For ${n}`, message: 'Your Seat Is Ready.', channel: 'sms', status: 'sent', created_at: NOW })) };
  }
  return {};
}

async function fixture(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3114').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  await page.context().routeWebSocket('**/*', (socket) => socket.close());
  await page.addInitScript((venue) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: 'owner', venue_id: venue, venue_name: 'Fixture Poker Room', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: venue, name: 'Fixture Poker Room', timezone: 'America/Chicago' }));
  }, VENUE);
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin && url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      const data = req.method() === 'GET' ? fixtureData(path, url.searchParams) : {};
      const body = Array.isArray(data) ? { success: true, data } : { success: true, ...(data as object), data };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    if (url.origin !== origin) return route.abort();
    return route.continue();
  });
}

/** Controls that share area with the dock while it shows, as readable labels. */
async function coveredControls(page: Page): Promise<string[] | null> {
  return page.evaluate(() => {
    const dock = document.querySelector('[data-quick-jump-dock]') as HTMLElement | null;
    if (!dock) return null;
    const style = getComputedStyle(dock);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return [];
    const d = dock.getBoundingClientRect();
    if (d.width === 0 || d.height === 0) return [];
    const hits: string[] = [];
    document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"]').forEach((node) => {
      const el = node as HTMLElement;
      if (el.closest('[data-power-host]')) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || s.pointerEvents === 'none') return;
      if (r.left < d.right && d.left < r.right && r.top < d.bottom && d.top < r.bottom) {
        hits.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}"`);
      }
    });
    return hits;
  });
}

async function waitForDockSettled(page: Page) {
  // The dock re-checks on scroll in the next animation frame and fades for
  // 150 ms; wait for both before measuring.
  await page.waitForTimeout(350);
}

for (const [width, height] of [[1440, 1000], [390, 844]] as const) {
  test.describe(`Quick Jump dock at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    for (const [name, path] of PAGES) {
      test(`${name}: no page control under the dock at top, middle and bottom`, async ({ page, baseURL }) => {
        test.setTimeout(120_000);
        await fixture(page, baseURL);
        await page.goto(path, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        await expect(page.locator('[data-page-image-header]').first()).toBeVisible({ timeout: 60_000 });
        const dock = page.locator('[data-quick-jump-dock]');
        await expect(dock).toHaveCount(1, { timeout: 30_000 });
        if (width >= 768) {
          await expect(dock).toBeVisible();
          await expect(dock).not.toHaveAttribute('data-quick-jump-dock', 'open');
        } else {
          await expect(dock, 'the dock stays off phone widths').toBeHidden();
        }
        await page.waitForTimeout(1500);
        const scrollMax = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
        for (const y of [0, Math.round(scrollMax / 2), scrollMax]) {
          await page.evaluate((top) => window.scrollTo(0, top), y);
          await waitForDockSettled(page);
          const hits = await coveredControls(page);
          expect(hits, `${name} at ${width}px scrolled to ${y}: dock missing`).not.toBeNull();
          expect(hits, `${name} at ${width}px scrolled to ${y}`).toEqual([]);
          if (SHOTS && y === 0) {
            mkdirSync(SHOTS, { recursive: true });
            await page.screenshot({ path: `${SHOTS}/dock-${name}-${width}.png` });
          }
        }
      });
    }

    test('the resting button opens the full toolbar on hover and on focus', async ({ page, baseURL }) => {
      test.skip(width < 768, 'the dock is desktop only');
      test.setTimeout(120_000);
      await fixture(page, baseURL);
      await page.goto('/commander/promotions', { waitUntil: 'domcontentloaded', timeout: 90_000 });
      const dock = page.locator('[data-quick-jump-dock]');
      await expect(dock).toHaveCount(1, { timeout: 60_000 });
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await waitForDockSettled(page);
      await expect(dock).toHaveAttribute('data-quick-jump-dock', 'resting');
      await expect(dock.getByRole('button', { name: 'Open TDA Rulebook Lookup' })).toHaveCount(0);
      await dock.hover();
      await expect(dock).toHaveAttribute('data-quick-jump-dock', 'open');
      await expect(dock.getByRole('button', { name: 'Open TDA Rulebook Lookup' })).toBeVisible();
      await expect(dock.getByText('Quick Jump', { exact: true })).toBeVisible();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/dock-open-hover-${width}.png` });
      await page.mouse.move(width / 2, 300);
      await expect(dock).not.toHaveAttribute('data-quick-jump-dock', 'open');
      await dock.getByRole('button', { name: 'Open Command Palette (Cmd+K)' }).focus();
      await expect(dock).toHaveAttribute('data-quick-jump-dock', 'open');
      await page.keyboard.press('Enter');
      await expect(page.getByPlaceholder(/search/i).first()).toBeVisible();
    });
  });
}
