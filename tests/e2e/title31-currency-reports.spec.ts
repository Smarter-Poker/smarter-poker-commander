/**
 * Title 31 Currency Reports on Close Day and Daily Summary (lane title31, 2026-12-11).
 * Local app only:
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3202 npx playwright test tests/e2e/title31-currency-reports.spec.ts --project=chromium
 * Every API answer is a fixture; nothing here reaches a real room.
 */
import { test, expect, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';

test.use({ serviceWorkers: 'block', video: 'off' });
test.setTimeout(90000);

const OVERDUE_ID = '00000000-0000-4000-8000-000000000001';
const OPEN_ID = '00000000-0000-4000-8000-000000000002';

const title31Day = {
  business_date: '2026-12-10', business_today: '2026-12-11', timezone: 'America/Chicago',
  thresholds: { ctr_more_than: 10000, mtl_at_least: 3000, structuring_review_at_least: 8000, ctr_due_days: 15 },
  players_evaluated: 9, ctr_count: 1, mtl_count: 3, structuring_count: 1,
  players: [
    { player_key: 'name:ava stone', player_name: 'Ava Stone', cash_in: 10500, cash_out: 0, ctr: true, mtl: true, structuring_review: false },
    { player_key: 'name:cara lee', player_name: 'Cara Lee', cash_in: 8700, cash_out: 0, ctr: false, mtl: true, structuring_review: true },
    { player_key: 'name:ben ruiz', player_name: 'Ben Ruiz', cash_in: 6000, cash_out: 5000, ctr: false, mtl: true, structuring_review: false },
  ],
  ctr_tracking: { ok: true, filings: [] },
};

type Room = { title31Fails: boolean; filed: string[]; posts: unknown[] };

function openFilings(room: Room) {
  const all = [
    { id: OVERDUE_ID, business_date: '2026-11-20', due_date: '2026-12-05', player_key: 'name:max hill', player_name: 'Max Hill', total_cash_in: 0, total_cash_out: 14250, status: 'overdue' },
    { id: OPEN_ID, business_date: '2026-12-10', due_date: '2026-12-25', player_key: 'name:ava stone', player_name: 'Ava Stone', total_cash_in: 10500, total_cash_out: 0, status: 'open' },
  ].filter((f) => !room.filed.includes(f.id));
  return { business_today: '2026-12-11', status: 'open', open_count: all.length, overdue_count: all.filter((f) => f.status === 'overdue').length, filings: all };
}

const closeSummary = () => ({ today_key: '2026-12-11', closes: [], summary: { room_open: true,
  cage: { total_buy_ins: 12500, cash_in: 9000, net_drop: 4200, opening_bank: 2000, opening_bank_recorded: true },
  revenue: { total_revenue: 1950 },
  readiness: { active_tournaments: [], clocked_in_staff: [], open_floor_calls: [], pending_handoffs: [] } } });

async function fixture(page: Page, baseURL: string | undefined): Promise<Room> {
  const origin = new URL(baseURL || 'http://127.0.0.1:3202').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  const payload = Buffer.from(JSON.stringify({ userId: 'local-title31-qa', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  const signature = createHmac('sha256', 'local-commander-metrics-test-only').update(payload).digest('base64url');
  await page.context().addCookies([{ name: 'commander_admin_session', value: payload + '.' + signature, url: origin, httpOnly: true }]);
  await page.context().routeWebSocket('**/*', (socket) => socket.close());
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: 'owner', venue_id: 990001, venue_name: 'Club JAQK QA', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Club JAQK QA', timezone: 'America/Chicago' }));
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: 990001, time_zone: 'America/Chicago' }));
  });
  const room: Room = { title31Fails: false, filed: [], posts: [] };
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/reports/title31') {
        return room.title31Fails
          ? route.fulfill({ status: 500, headers, json: { success: false, error: 'Currency Reports Unavailable' } })
          : route.fulfill({ headers, json: { success: true, data: title31Day } });
      }
      if (path === '/reports/ctr-filings' && req.method() === 'POST') {
        const body = req.postDataJSON();
        room.posts.push(body);
        room.filed.push(body.id);
        return route.fulfill({ headers, json: { success: true, data: { filing: { id: body.id, status: 'filed', bsa_id: body.bsa_id } } } });
      }
      if (path === '/reports/ctr-filings') return route.fulfill({ headers, json: { success: true, data: openFilings(room) } });
      if (path === '/staff/verify-pin') return route.fulfill({ headers, json: { success: true, data: { valid: true, staff: { id: 'fixture', role: 'owner' } } } });
      if (path === '/close-day' && req.method() === 'GET') return route.fulfill({ headers, json: { success: true, data: closeSummary() } });
      if (path === '/tables') return route.fulfill({ headers, json: { success: true, data: [] } });
      if (path === '/waitlist') return route.fulfill({ headers, json: { success: true, data: [] } });
      if (path === '/time-billing/sessions') return route.fulfill({ headers, json: { success: true, data: [] } });
      if (path === '/reports/daily') return route.fulfill({ headers, json: { success: true, data: { report: { date: '2026-12-10', summary: { total_sessions: 64, total_players: 52, total_hours: 210, peak_tables: 9 } } } } });
      if (path === '/cashier') return route.fulfill({ headers, json: { success: true, business_date: '2026-12-10', business_today: '2026-12-11', summary: { opening_bank: 2000 }, data: [] } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return room;
}

async function visit(page: Page, path: string) {
  await page.goto(path);
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  const pin = page.getByPlaceholder('• • • •');
  try { await pin.waitFor({ state: 'visible', timeout: 8000 }); } catch { return; }
  const unlock = page.getByRole('button', { name: 'Unlock', exact: true });
  // On a loaded machine the PIN box can be typed into before React hydrates
  // it, and the typed digits are dropped: type again until Unlock is enabled.
  await expect(async () => {
    await pin.fill('0000');
    await expect(unlock).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 30000 });
  await unlock.click();
}

for (const width of [1440, 390]) {
  test.describe('at ' + width, () => {
    test.use({ viewport: { width, height: width > 400 ? 1000 : 844 } });

    test('Close Day lists Currency Reports and overdue CTRs without blocking the close', async ({ page, baseURL }) => {
      const room = await fixture(page, baseURL);
      await visit(page, '/commander/close-day');
      const panel = page.locator('[data-currency-reports]');
      await expect(panel).toHaveAttribute('data-currency-reports', 'ready', { timeout: 15000 });
      await expect(panel).toContainText('Currency Reports');
      await expect(panel).toContainText('1 CTR, 3 MTL, 1 Structuring Review, 1 Overdue CTR');
      await expect(panel.locator('[data-ctr-filing="overdue"]')).toContainText('Max Hill');
      await expect(panel.locator('[data-ctr-filing="overdue"]')).toContainText('Overdue Since Dec 5, 2026');
      await expect(panel.locator('[data-ctr-filing="open"]')).toContainText('Due Dec 25, 2026');
      // A CTR due blocks nothing: the room is clear, so the next step is open.
      await expect(page.getByRole('button', { name: /Next: Z-Report/ })).toBeEnabled();

      const overdue = panel.locator('[data-ctr-filing="overdue"]');
      await overdue.getByRole('button', { name: 'Record Filing' }).click();
      await expect(overdue.getByRole('button', { name: 'Save Filing' })).toBeDisabled();
      await overdue.getByLabel('BSA ID').fill('31000123456789');
      await overdue.getByRole('button', { name: 'Save Filing' }).click();
      await expect(panel.locator('[data-ctr-filing="overdue"]')).toHaveCount(0);
      await expect(panel).toContainText('1 Open CTR');
      expect(room.posts).toEqual([{ venue_id: 990001, id: OVERDUE_ID, bsa_id: '31000123456789', notes: '' }]);
    });

    test('Daily Summary shows the Currency Reports section and Unavailable when the read fails', async ({ page, baseURL }) => {
      const room = await fixture(page, baseURL);
      await visit(page, '/commander/reports/daily-summary');
      const section = page.locator('section[data-currency-reports]');
      await expect(section).toHaveAttribute('data-currency-reports', 'ready', { timeout: 15000 });
      await expect(section.getByRole('heading', { name: 'Currency Reports (Title 31)' })).toBeVisible();
      await expect(section.locator('[data-currency-count="CTR Required"]')).toContainText('1');
      await expect(section.locator('[data-currency-count="MTL Entries"]')).toContainText('3');
      await expect(section.locator('[data-currency-count="Structuring Reviews"]')).toContainText('1');
      await expect(section).toContainText('Cara Lee');
      await expect(section.getByText('Structuring Review', { exact: true })).toBeVisible();
      await expect(section.locator('[data-ctr-filing]')).toHaveCount(2);
      expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

      room.title31Fails = true;
      await page.getByRole('button', { name: 'Refresh Daily Summary' }).click();
      await expect(section).toHaveAttribute('data-currency-reports', 'unavailable');
      await expect(section.locator('[data-currency-count="CTR Required"]')).toContainText('Unavailable');
      await expect(section.locator('[data-currency-count="CTR Required"]')).not.toContainText('0');
    });
  });
}
