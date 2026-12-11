/**
 * Reports & Systems, lane A (2026-12-11): Reports Hub, Tournament Results,
 * Daily Summary and Revenue against a populated room.
 * Run only against a local app:
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3199 npx playwright test tests/e2e/reports-systems-lane-a.spec.ts --project=chromium
 */
import { test, expect, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

test.use({ serviceWorkers: 'block', video: 'off' });

const SHOTS = process.env.LANE_A_SHOTS || '';

const summary = {
  total_players: 86, cash_players: 61, tournament_entries: 45, table_hours: 41.5, seat_hours: 212.3,
  tournaments_run: 1, revenue: 2140.5,
  revenue_breakdown: { time_revenue: 1265.5, membership_revenue: 200, tournament_fees: 675, tournament_prize_pools: 5000 },
  prev_period: { total_players: 70, table_hours: 38, tournaments_run: 1, revenue: 1800 },
  deltas: { players_pct: 23, table_hours_pct: 9, tournaments_pct: 0, revenue_pct: 19 },
};
const revenue = {
  range: { label: 'month' },
  totals: { total_revenue: 18420.75, time_revenue: 11260.75, membership_revenue: 2400, tournament_fees: 4760, tournament_prize_pools: 38200, comps_issued: 640, comps_voided: 40, comps_net: 600, net_after_comps: 17820.75 },
  payment_split: { cash: 9100.25, card: 4310.5, other: 250 },
  memberships: { count: 24, revenue: 2400, avg_per_sale: 100 },
  time_billing: { sessions: 412, payments_count: 398, total_minutes: 74160, revenue: 11260.75 },
  tournaments: {
    count: 2, events_run: 1, entries: 76, rebuys: 14, addons: 9, fees: 4760, prize_pools: 38200,
    tournaments: [
      { id: 't1', name: 'Daily Deepstack NLH', buyin: 100, fee: 15, entries: 45, rebuys: 14, addons: 9, fees_collected: 675, prize_pool: 5000, status: 'final_table' },
      { id: 't2', name: 'Friday Freeroll', buyin: 0, fee: 0, entries: 31, rebuys: 0, addons: 0, fees_collected: 0, prize_pool: 0, status: 'registration' },
    ],
  },
  comps: { issued: 640, voided: 40, net: 600, auto_hourly: 440, manual: 200, count: 32, void_count: 2, by_category: { free_food: 380, free_time: 220 } },
  daily_chart: [
    { date: '2026-12-09', time_revenue: 820, membership_revenue: 200, tournament_fees: 0, comps_cost: 45, total_revenue: 1020, net_revenue: 975 },
    { date: '2026-12-10', time_revenue: 1265.5, membership_revenue: 100, tournament_fees: 675, comps_cost: 0, total_revenue: 2040.5, net_revenue: 2040.5 },
  ],
};
const zeroRevenue = {
  ...revenue,
  totals: Object.fromEntries(Object.keys(revenue.totals).map((k) => [k, 0])),
  payment_split: {}, daily_chart: [],
  tournaments: { count: 1, events_run: 0, entries: 6, rebuys: 0, addons: 0, tournaments: [revenue.tournaments.tournaments[1]] },
  comps: { issued: 0, voided: 0, net: 0, count: 0, void_count: 0, by_category: {} },
};
const tx = (id: string, type: string, amount: number, method: string, at: string, extra = {}) =>
  ({ id, type, amount, payment_method: method, player_name: 'Derek Fields', created_at: at, ...extra });
const cashier = {
  success: true, business_date: '2026-12-10', business_today: '2026-12-11', total_count: 5,
  summary: { opening_bank: 2000 },
  data: [
    tx('a1', 'time_purchase', 120, 'cash', '2026-12-10T20:15:00.000Z'),
    tx('a2', 'membership', 100, 'card', '2026-12-10T21:40:00.000Z'),
    tx('a3', 'buy_in', 500, 'cash', '2026-12-11T01:05:00.000Z'),
    tx('a4', 'cash_out', 340, 'cash', '2026-12-11T03:30:00.000Z'),
    tx('a5', 'time_purchase', 60, 'cash', '2026-12-10T22:00:00.000Z', { voided_at: '2026-12-10T22:05:00.000Z', void_reason: 'Rang Twice' }),
  ],
};
const daily = {
  report: {
    date: '2026-12-10', timezone: 'America/Chicago',
    summary: { total_players: 61, total_sessions: 74, total_hours: 212.3, peak_tables: 7, active_games: 5, tournaments_run: 1, tournaments_scheduled: 2, waitlist_joins: 38, waitlist_seated: 31, comps_issued: 85, comps_voided: 0, comps_net: 85 },
    gamesByStakes: [{ stakes: 'NLH 1/2', tables_run: 4, sessions: 4 }, { stakes: 'PLO 2/5', tables_run: 2, sessions: 2 }],
    tournaments: [{ id: 't1', name: 'Daily Deepstack NLH', buyin: 100, fee: 15, entries: 45, fees_collected: 675, prizepool: 5000, status: 'completed' }],
    comps: { issued: 85, voided: 0, net: 85, award_count: 6, void_count: 0 },
  },
};
const tournaments = [
  { id: 't1', name: 'Daily Deepstack NLH', status: 'completed', buyin_amount: 100, buyin_fee: 15, current_entries: 32, guaranteed_pool: 5000, prize_pool: 5000, collected_pool: 3200, actual_start: '2026-12-11T03:30:00.000Z' },
  { id: 't2', name: 'Ladies Night Turbo', status: 'completed', buyin_amount: 50, buyin_fee: 10, current_entries: 40, guaranteed_pool: 0, prize_pool: 2000, collected_pool: 2000, actual_start: '2026-12-09T01:00:00.000Z' },
];
const entries = [
  { id: 'e1', player_name: 'Noah Pham', finish_position: 1, payout_amount: 2400, rebuy_count: 1, addon_taken: true },
  { id: 'e2', player_name: 'Violet Stevens', finish_position: 2, payout_amount: 1500, rebuy_count: 0, addon_taken: false },
  { id: 'e3', player_name: 'Carter Hicks', finish_position: null, payout_amount: 0, rebuy_count: 0, addon_taken: false },
];

type Room = { revenue: unknown; cashierFails: boolean; entriesFailOnce: boolean; requests: string[] };

async function fixture(page: Page, baseURL: string | undefined): Promise<Room> {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Report fixtures require loopback');
  const payload = Buffer.from(JSON.stringify({ userId: 'local-metrics-qa', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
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
    // The zone the pages read (src/hooks/useVenueTimeZone.js). Without it they fall back to the
    // browser's zone, and the venue-time assertions below only held on a Chicago machine.
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: 990001, time_zone: 'America/Chicago' }));
  });
  const room: Room = { revenue, cashierFails: false, entriesFailOnce: false, requests: [] };
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      room.requests.push(path + url.search);
      if (path === '/reports/summary') return route.fulfill({ headers, json: { success: true, data: summary } });
      if (path === '/reports/revenue') return route.fulfill({ headers, json: { success: true, data: room.revenue } });
      if (path === '/reports/daily') return route.fulfill({ headers, json: { success: true, data: daily } });
      if (path === '/cashier') {
        return room.cashierFails
          ? route.fulfill({ status: 500, headers, json: { success: false, error: 'Internal Server Error' } })
          : route.fulfill({ headers, json: cashier });
      }
      if (path === '/tournaments') return route.fulfill({ headers, json: { success: true, data: { tournaments } } });
      if (/^\/tournaments\/[^/]+\/entries$/.test(path)) {
        if (room.entriesFailOnce) {
          room.entriesFailOnce = false;
          return route.fulfill({ status: 500, headers, json: { success: false, error: 'Internal Server Error' } });
        }
        return route.fulfill({ headers, json: { success: true, data: { entries } } });
      }
      if (path === '/staff/verify-pin') return route.fulfill({ headers, json: { success: true, data: { staff: { role: 'owner' } } } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return room;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  const pin = page.getByPlaceholder('• • • •');
  const gate = await Promise.race([
    pin.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false),
    page.locator('.cmd-metric-card').first().waitFor({ state: 'visible', timeout: 15000 }).then(() => false).catch(() => false),
  ]);
  if (gate) {
    await pin.fill('0000');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  }
  await expect(page.locator('.cmd-metric-card').first()).toBeVisible({ timeout: 15000 });
}

async function shoot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(SHOTS, name + '.png'), fullPage: true, animations: 'disabled' });
}

const card = (page: Page, label: string) => page.locator('.cmd-metric-card').filter({ hasText: label });

for (const width of [1440, 390]) {
  test.describe('at ' + width, () => {
    test.use({ viewport: { width, height: width > 400 ? 1000 : 844 } });

    test('Reports Hub: plain opening boxes and a guarded custom range', async ({ page, baseURL }) => {
      const room = await fixture(page, baseURL);
      await open(page, '/commander/reports');
      const cards = page.locator('.cmd-metric-card');
      await expect(cards).toHaveCount(4);
      await expect(cards.locator('svg')).toHaveCount(0);
      await expect(card(page, 'Total Players').locator('.cmd-metric-value')).toHaveText('86');
      await expect(card(page, 'House Revenue').locator('.cmd-metric-value')).toHaveText('$2,140.50');
      await expect(card(page, 'Tournaments Run')).toContainText('$5,000.00 Pools');
      await expect(page.getByText('%', { exact: false }).and(page.locator('.cmd-metric-card *'))).toHaveCount(0);
      for (const c of await cards.all()) {
        expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
      }
      await shoot(page, 'reports-hub-' + width);

      await page.getByRole('button', { name: 'Custom', exact: true }).click();
      const start = page.getByLabel('Start');
      const end = page.getByLabel('End');
      await end.fill('2026-12-01');
      await start.fill('2026-12-05');
      await expect(page.getByRole('alert').filter({ hasText: 'Start Date Must Be On Or Before End Date' })).toBeVisible();
      await expect(page.locator('.animate-spin.w-6')).toHaveCount(0);
      expect(room.requests.some((r) => r.includes('end=2026-12-01'))).toBe(false);
      await start.fill('2026-11-25');
      await expect(card(page, 'Total Players').locator('.cmd-metric-value')).toHaveText('86');
      expect(room.requests.some((r) => r.startsWith('/reports/summary') && r.includes('start=2026-11-25') && r.includes('end=2026-12-01'))).toBe(true);
    });

    test('Daily Summary: venue-clock ledger, no minus zero, honest when the ledger fails', async ({ page, baseURL }) => {
      const room = await fixture(page, baseURL);
      await open(page, '/commander/reports/daily-summary');
      await expect(card(page, 'Net Drop').locator('.cmd-metric-value')).toHaveText('$380.00');
      await expect(card(page, 'Total Players').locator('.cmd-metric-value')).toHaveText('86');
      await expect(card(page, 'Cash Collected').locator('.cmd-metric-value')).toHaveText(/\$\d/);
      await expect(page.locator('.cmd-metric-card svg')).toHaveCount(0);
      // 2026-12-10T20:15Z is 2:15 PM in Chicago, whatever zone the browser is in.
      await expect(page.getByText('02:15 PM', { exact: false }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Print Z-Report' })).toBeEnabled();
      await shoot(page, 'daily-summary-' + width);

      await page.getByRole('button', { name: 'Day (6 AM - 2 PM)' }).click();
      await expect(page.getByText('No Transactions For This Date And Shift')).toBeVisible();
      await expect(page.getByText('-$0.00')).toHaveCount(0);
      await expect(page.getByText('Floor Operations, Tournaments & Comps (Full Day)')).toBeVisible();

      room.cashierFails = true;
      await page.getByRole('button', { name: 'Refresh Daily Summary' }).click();
      await expect(page.getByText('Partial Data Loaded (Cashier Ledger Unavailable)')).toBeVisible();
      await expect(card(page, 'Net Drop').locator('.cmd-metric-value')).toHaveText('Unavailable');
      await expect(page.getByRole('button', { name: 'Print Z-Report' })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'CSV', exact: true })).toBeDisabled();
    });

    test('Revenue: totals, day count, readable status and a guarded range', async ({ page, baseURL }) => {
      const room = await fixture(page, baseURL);
      await open(page, '/commander/reports/revenue');
      await expect(page.getByText('$18,420.75').first()).toBeVisible();
      await expect(page.locator('.cmd-metric-card svg')).toHaveCount(0);
      await expect(card(page, 'Comps (Net)').locator('.cmd-metric-value')).toHaveText('-$600.00');
      await expect(card(page, 'Tournament Fees')).toContainText('2 Events (1 Run)');
      await expect(page.getByText('Daily Revenue Breakdown (2 Days With Activity)')).toBeVisible();
      await expect(page.getByText('Final Table', { exact: true })).toBeVisible();
      await expect(page.getByText('final_table')).toHaveCount(0);
      await shoot(page, 'revenue-' + width);

      room.revenue = zeroRevenue;
      await page.getByRole('button', { name: 'Refresh Revenue Report' }).click();
      await expect(card(page, 'Comps (Net)').locator('.cmd-metric-value')).toHaveText('$0.00');
      await expect(page.getByText('Daily Revenue Breakdown')).toHaveCount(0);
      await expect(card(page, 'Tournament Fees')).toContainText('1 Event (0 Run)');

      await page.getByRole('button', { name: 'Custom', exact: true }).click();
      await page.getByLabel('End Date').fill('2026-12-01');
      await page.getByLabel('Start Date').fill('2026-12-05');
      await expect(page.getByRole('alert').filter({ hasText: 'Start Date Must Be On Or Before End Date' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
      expect(room.requests.some((r) => r.includes('start=2026-12-05'))).toBe(false);
    });

    test('Tournament Results: real overlay, venue dates and a finishing order that can be retried', async ({ page, baseURL }) => {
      const room = await fixture(page, baseURL);
      room.entriesFailOnce = true;
      await open(page, '/commander/reports/tournament-results');
      await expect(page.locator('.cmd-metric-card svg')).toHaveCount(0);
      await expect(card(page, 'Total Overlays').locator('.cmd-metric-value')).toHaveText('$1,800');
      await expect(card(page, 'Total Prize Pools').locator('.cmd-metric-value')).toHaveText('$7,000');
      const row = page.getByRole('button', { name: /Daily Deepstack NLH/ });
      // 03:30Z on the 11th is 9:30 PM on the 10th in Chicago.
      await expect(row).toContainText('12/10/2026');
      await expect(row).toContainText('$1,800 Overlay');
      await row.click();
      await expect(page.getByRole('alert').filter({ hasText: 'Finishing Order' })).toBeVisible();
      await page.getByRole('button', { name: 'Try Again' }).click();
      await expect(page.getByText('Noah Pham')).toBeVisible();
      await expect(page.getByText('$2,400')).toBeVisible();
      await shoot(page, 'tournament-results-' + width);
      await page.getByRole('button', { name: /Show All 3 Entries/ }).click();
      await expect(page.getByText('Carter Hicks')).toBeVisible();
      expect(room.requests.find((r) => r.startsWith('/tournaments?'))).toContain('limit=500');
    });
  });
}
