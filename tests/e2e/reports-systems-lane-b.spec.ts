/**
 * Reports & Systems, lane B (2026-12-11): Staff Activity, Player Activity,
 * Table Utilization, Waitlist Metrics and Tax Compliance with populated data.
 * Run only against a local app:
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3199 npx playwright test tests/e2e/reports-systems-lane-b.spec.ts --project=chromium
 * Set LANE_B_SHOTS=<dir> to also save full-page pictures of every page.
 */
import { test, expect, type Page } from '@playwright/test';
import { createHmac } from 'node:crypto';
import path from 'node:path';

test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE = 990001;
const iso = (daysAgo: number, hour = 20) => {
  const d = new Date(Date.now() - daysAgo * 86400000);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
};
const dateKey = (daysAgo: number) => iso(daysAgo).slice(0, 10);

const members = [
  { id: 'm1', first_name: 'Derek', last_name: 'Fields', member_number: 'M-0001', membership_tier: 'gold', total_visits: 193, created_at: iso(300), last_visit: iso(2), phone: '(555) 010-0001', email: 'derek@example.test' },
  { id: 'm2', first_name: 'Noah', last_name: 'Pham', member_number: 'M-0002', membership_tier: 'standard', total_visits: 12, created_at: iso(200), last_visit: iso(5), phone: '', email: '' },
  { id: 'm3', first_name: 'Violet', last_name: 'Stevens', member_number: 'M-0003', membership_tier: 'standard', total_visits: 3, created_at: iso(10), last_visit: iso(120), phone: '', email: '' },
];
const session = (id: string, table: number, daysAgo: number, member = 'm1') => ({
  id, venue_id: VENUE, member_id: member, table_number: table, status: 'ended',
  started_at: iso(daysAgo, 18), ended_at: iso(daysAgo, 20),
});
const sessions = [
  session('s1', 3, 2), session('s2', 3, 4, 'm2'),
  ...[200, 201, 202, 203, 204].map((d, i) => session(`old${i}`, 9, d)),
];

const slaScorecards = [
  { staff_id: 'a', display_name: 'Maria Santos', role: 'floor', floor_calls_handled: 6, avg_floor_call_sla_sec: 48, sla_grade: 'A', downs_dealt: 0, shifts_worked: 8, rated_shifts: 8, punctuality_pct: 87.5, cashier_txns_count: 0, void_count: 0, cage_accuracy_pct: null },
  { staff_id: 'b', display_name: 'Jenny Park', role: 'cashier', floor_calls_handled: 0, avg_floor_call_sla_sec: null, sla_grade: 'N/A', downs_dealt: 0, shifts_worked: 6, rated_shifts: 6, punctuality_pct: 100, cashier_txns_count: 40, void_count: 1, cage_accuracy_pct: 97.5 },
  { staff_id: 'c', display_name: 'Idle Dealer', role: 'dealer', floor_calls_handled: 0, avg_floor_call_sla_sec: null, sla_grade: 'N/A', downs_dealt: 0, shifts_worked: 0, rated_shifts: 0, punctuality_pct: null, cashier_txns_count: 0, void_count: 0, cage_accuracy_pct: null },
];

const utilization = {
  range: { start: iso(7), end: iso(0), days: 7, timezone: 'America/Chicago', label: 'week' },
  summary: { total_tables: 3, active_tables: 2, total_table_hours: 62.5, total_seat_hours: 318.4, total_sessions: 96, avg_uptime_percent: 37, avg_seat_occupancy_percent: 57, revenue_per_table_hour: 41.2, busiest_table: 1 },
  tables: [
    { table_number: 1, table_name: 'Featured Table', max_seats: 9, current_mode: 'cash', current_status: 'active', total_hours: 40.5, seat_hours: 230.1, hours_per_day: 5.8, session_count: 61, avg_players: 5.7, seat_occupancy_percent: 63, uptime_percent: 48, peak_hour: 20, revenue: 1900, revenue_per_table_hour: 46.9 },
    { table_number: 2, table_name: 'Table 2', max_seats: 9, current_mode: 'cash', current_status: 'active', total_hours: 22, seat_hours: 88.3, hours_per_day: 3.1, session_count: 35, avg_players: 4, seat_occupancy_percent: 45, uptime_percent: 26, peak_hour: 21, revenue: 675, revenue_per_table_hour: 30.7 },
    { table_number: 3, table_name: 'Table 3', max_seats: 9, current_mode: 'inactive', current_status: 'available', total_hours: 0, seat_hours: 0, hours_per_day: 0, session_count: 0, avg_players: 0, seat_occupancy_percent: 0, uptime_percent: 0, peak_hour: null, revenue: 0, revenue_per_table_hour: 0 },
  ],
  hourly_heatmap: Array.from({ length: 24 }, (_, h) => (h >= 17 ? (h - 15) * 3 : 0)),
  weekly_heatmap: Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => (h >= 17 ? d + h - 16 : 0))),
};

const waitlist = (measured: boolean) => ({
  range: { start: iso(7), end: iso(0), label: 'week', timezone: 'America/Chicago' },
  summary: { total_entries: 42, currently_waiting: 3, currently_called: 1, seated: measured ? 30 : 0, no_shows: 4, removed: 4, resolved_entries: 38, call_to_seat_rate: 79, no_show_rate: 11, abandonment_rate: 21, pass_rate: 7, total_passes: 3, phone_coverage: 88 },
  wait_times: measured
    ? { average_minutes: 14, median_minutes: 11, max_minutes: 52, avg_call_to_seat_minutes: 3.5, wait_samples: 31, call_to_seat_samples: 28 }
    : { average_minutes: 0, median_minutes: 0, max_minutes: 0, avg_call_to_seat_minutes: 0, wait_samples: 0, call_to_seat_samples: 0 },
  signup_sources: [{ source: 'desk', count: 25, percent: 60 }, { source: 'app', count: 12, percent: 29 }, { source: 'kiosk', count: 5, percent: 11 }],
  game_breakdown: [
    { game: 'NLH 1/2', total: 30, seated: 22, no_show: 3, removed: 2, conversion_rate: 81, abandonment_rate: 19, avg_wait: 12 },
    { game: 'PLO 2/5', total: 12, seated: 8, no_show: 1, removed: 2, conversion_rate: 73, abandonment_rate: 27, avg_wait: 19 },
  ],
  hourly_demand: Array.from({ length: 24 }, (_, h) => (h >= 16 ? h - 14 : 0)),
});

const year = Number(dateKey(0).slice(0, 4));
const taxEvent = (id: string, name: string, generated: boolean, net: number) => ({
  id, venue_id: VENUE, player_id: null, player_name: name, event_type: 'tournament_win', event_date: `${year}-03-1${id.length}`,
  gross_amount: net + 500, buy_in: 500, net_amount: net, withholding_required: false, withholding_amount: 0, withholding_rate: null,
  w2g_generated: generated, player_acknowledged: generated, acknowledged_at: generated ? iso(30) : null, notes: '', created_at: iso(30),
});
const taxEvents = [taxEvent('a', 'Derek Fields', true, 6000), taxEvent('bb', 'Noah Pham', false, 7200), taxEvent('ccc', 'Violet Stevens', false, 9100)];
const taxPayload = {
  events: taxEvents,
  summary: { total_events: 3, total_gross: 23800, total_net: 22300, total_withholding: 0, w2g_generated_count: 1, w2g_pending_count: 2, acknowledged_count: 1 },
  ytd_by_player: taxEvents.map((e) => ({ player_id: null, player_name: e.player_name, events_count: 1, total_gross: e.gross_amount, total_buyin: 500, total_net: e.net_amount, total_withholding: 0, filed_count: e.w2g_generated ? 1 : 0, pending_count: e.w2g_generated ? 0 : 1 })),
  venue: { id: VENUE, name: 'Club JAQK QA LLC', address: '165 Outer Loop, Louisville, KY 40214', payer_ein: '12-3456789' },
  year,
};

type Fixture = { requests: string[]; waitlistMeasured: boolean };

async function reportsFixture(page: Page, baseURL: string | undefined): Promise<Fixture> {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Report fixtures require loopback');
  const state: Fixture = { requests: [], waitlistMeasured: true };
  const payload = Buffer.from(JSON.stringify({ userId: 'local-lane-b-qa', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  const signature = createHmac('sha256', 'local-commander-metrics-test-only').update(payload).digest('base64url');
  await page.context().addCookies([{ name: 'commander_admin_session', value: payload + '.' + signature, url: origin, httpOnly: true }]);
  await page.context().routeWebSocket('**/*', (socket) => socket.close());
  await page.addInitScript((venueId) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: 'owner', venue_id: venueId, venue_name: 'Club JAQK QA', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: venueId, name: 'Club JAQK QA', timezone: 'America/Chicago' }));
  }, VENUE);
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const p = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      state.requests.push(`${req.method()} ${p}${url.search}`);
      const ok = (data: unknown) => route.fulfill({ headers, json: { success: true, data } });
      if (p === '/staff/verify-pin') return ok({ staff: { role: 'owner' } });
      if (p === '/incidents') return ok({ incidents: [
        { id: 'i1', incident_type: 'dispute', severity: 'medium', incident_status: 'resolved', table_number: '6', description: 'Two Players Disputed A Pot Split. Floor Reviewed The Hand And Ruled.', created_at: iso(1) },
        { id: 'i2', incident_type: 'equipment', severity: 'low', incident_status: 'open', table_number: '8', description: 'Shuffler Jammed. Dealer Switched To A Hand Shuffle.', created_at: iso(0, 2) },
      ] });
      if (p === '/reports/staff-sla') return ok({ scorecards: slaScorecards, window_days: 30, unavailable_sources: [], summary: { total_staff: 3, graded_staff: 1, avg_floor_call_sla_sec: 48, venue_sla_grade: 'A', total_floor_calls_handled: 6, total_downs_dealt: 0, total_shifts_worked: 14, avg_punctuality_pct: 93.8, avg_cage_accuracy_pct: 97.5, grade_counts: { A: 1, B: 0, C: 0, D: 0 } } });
      if (p === '/reports/audit-logs') {
        if (url.searchParams.get('view') === 'shifts') return ok({ staff: [
          { staff_id: 'b', display_name: 'Jenny Park', role: 'cashier', shifts_count: 6, hours_clocked: 44.5, transactions_processed: 40, volume_processed: 18250, voids_processed: 1, incidents_resolved: 0 },
          { staff_id: 'a', display_name: 'Maria Santos', role: 'floor', shifts_count: 8, hours_clocked: 61, transactions_processed: 0, volume_processed: 0, voids_processed: 0, incidents_resolved: 3 },
        ], totals: { staff_count: 2, total_hours: 105.5, total_transactions: 40, total_volume: 18250, total_voids: 1, total_incidents_resolved: 3 } });
        return ok({ logs: [], total: 0, page: 1, limit: 50, hasMore: false });
      }
      if (p === '/members') return ok({ members, total: members.length, page: 1, limit: 500 });
      if (p === '/time-billing/sessions') return route.fulfill({ headers, json: { success: true, data: sessions } });
      if (p === `/games/venue/${VENUE}`) return ok({ games: [] });
      if (p === '/reports/table-utilization') return ok(utilization);
      if (p === '/reports/waitlist-metrics') return ok(waitlist(state.waitlistMeasured));
      if (p === '/tax/w2g' && req.method() === 'GET') return ok(taxPayload);
      return ok({});
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
  return state;
}

async function open(page: Page, route: string) {
  await page.goto(route);
  const pin = page.getByPlaceholder('• • • •');
  // Hydration can show the PIN after navigation. Wait for either legitimate state.
  const content = page.locator('.cmd-metric-card').first();
  await expect(pin.or(content).first()).toBeVisible({ timeout: 15000 });
  if (await pin.isVisible()) {
    await pin.fill('0000');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  }
}

async function shoot(page: Page, name: string) {
  const dir = process.env.LANE_B_SHOTS;
  if (!dir) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(dir, name + '.png'), fullPage: true, animations: 'disabled' });
}

const metric = (page: Page, label: string) => page.locator('.cmd-metric-card').filter({ hasText: label });

for (const width of [1440, 390]) {
  test.describe(`lane B reports at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: width > 400 ? 1000 : 844 });
    });

    test('Staff Activity prints No Data where nothing was measured', async ({ page, baseURL }) => {
      await reportsFixture(page, baseURL);
      await open(page, '/commander/reports/staff-activity');
      const idle = page.getByRole('row').filter({ hasText: 'Idle Dealer' });
      await expect(idle).toBeVisible();
      await expect(idle.getByText('No Data', { exact: true })).toHaveCount(2);
      await expect(idle).not.toContainText('100%');
      const maria = page.getByRole('row').filter({ hasText: 'Maria Santos' });
      await expect(maria).toContainText('87.5%');
      await expect(maria.getByText('No Data', { exact: true })).toHaveCount(1);
      await expect(metric(page, 'Avg Cage Accuracy')).toContainText('97.5%');
      await expect(page.locator('.cmd-metric-card svg')).toHaveCount(0);
      await shoot(page, `staff-activity-${width}`);
      await page.getByRole('button', { name: /Staff Shifts & Cashier Activity/ }).click();
      await expect(metric(page, 'Hours Clocked')).toContainText('105.5h');
      await expect(page.locator('.cmd-metric-card svg')).toHaveCount(0);
      await shoot(page, `staff-activity-shifts-${width}`);
    });

    test('Player Activity scopes table activity to the selected range', async ({ page, baseURL }) => {
      await reportsFixture(page, baseURL);
      await open(page, '/commander/reports/player-activity');
      const activity = page.locator('div').filter({ has: page.getByRole('heading', { name: /Table & Game Activity/ }) }).last();
      await expect(activity).toContainText('Table 3 Cash');
      await expect(activity).toContainText('2 Sessions (100%)');
      await expect(activity).not.toContainText('Table 9');
      await expect(metric(page, 'Avg Session')).toContainText('120m');
      await expect(metric(page, 'Active (Period)')).toContainText('2');
      await expect(page.getByRole('heading', { name: 'Lifetime Visit Frequency' })).toBeVisible();
      await expect(page.locator('.cmd-metric-card svg')).toHaveCount(0);
      await shoot(page, `player-activity-${width}`);
      await page.getByRole('button', { name: '1 Year', exact: true }).click();
      await expect(activity).toContainText('Table 9 Cash');
      await expect(activity).toContainText('5 Sessions');
      await page.getByRole('button', { name: '7 Days', exact: true }).click();
      await page.getByRole('button', { name: /Derek Fields/ }).click();
      await expect(page.getByRole('link', { name: /Open Profile/ })).toHaveAttribute('href', '/commander/members/m1');
    });

    test('Table Utilization renders the report and rejects a reversed custom range', async ({ page, baseURL }) => {
      await reportsFixture(page, baseURL);
      await open(page, '/commander/reports/table-utilization');
      await expect(metric(page, 'Table-Open Hours')).toContainText('62.5h');
      await expect(metric(page, 'Seat Hours')).toContainText('318.4h');
      await expect(page.getByText('Per-Table Utilization (3)')).toBeVisible();
      await expect(page.locator('.cmd-metric-card svg')).toHaveCount(0);
      await shoot(page, `table-utilization-${width}`);
      await page.getByRole('button', { name: 'Custom', exact: true }).click();
      await page.getByLabel('Start Date').fill(dateKey(1));
      await page.getByLabel('End Date').fill(dateKey(5));
      await expect(page.getByText('Enter A Valid Start And End Date')).toBeVisible();
      await expect(page.locator('.cmd-metric-card')).toHaveCount(0);
    });

    test('Waitlist Metrics shows measured waits, and No Data when nothing was measured', async ({ page, baseURL }) => {
      const state = await reportsFixture(page, baseURL);
      await open(page, '/commander/reports/waitlist-metrics');
      await expect(page.getByText('Median 11m - Max 52m')).toBeVisible();
      await expect(metric(page, 'Total Entries')).toContainText('42');
      await expect(page.locator('.cmd-metric-card svg')).toHaveCount(0);
      await shoot(page, `waitlist-metrics-${width}`);
      state.waitlistMeasured = false;
      await page.getByRole('button', { name: 'Refresh Waitlist Metrics' }).click();
      await expect(page.getByText('No Entry Has Been Called Or Seated Yet')).toBeVisible();
      await expect(page.getByText('No Data', { exact: true })).toHaveCount(2);
    });

    test('Tax Compliance keeps full-year totals under the Pending filter', async ({ page, baseURL }) => {
      const state = await reportsFixture(page, baseURL);
      await open(page, '/commander/reports/tax-compliance');
      await expect(metric(page, 'Total Events')).toContainText('3');
      await expect(page.getByRole('button', { name: /Derek Fields/ })).toBeVisible();
      await shoot(page, `tax-compliance-${width}`);
      await page.getByRole('button', { name: 'pending', exact: true }).click();
      await expect(page.getByRole('button', { name: /Derek Fields/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /Noah Pham/ })).toBeVisible();
      await expect(metric(page, 'Total Events')).toContainText('3');
      await expect(metric(page, 'W-2G Generated')).toContainText('1');
      await expect(metric(page, 'W-2G Pending')).toContainText('2');
      expect(state.requests.filter((r) => r.startsWith('GET /tax/w2g')).every((r) => !r.includes('w2g_generated'))).toBe(true);
      await page.getByRole('button', { name: /Payer EIN & Address/ }).click();
      await expect(page.getByRole('button', { name: 'Save Payer Details' })).toBeVisible();
      await page.getByRole('button', { name: 'Save Payer Details' }).click();
      await expect.poll(() => state.requests.some((r) => r.startsWith('POST /tax/w2g'))).toBe(true);
      await expect(page.locator('.cmd-metric-card svg')).toHaveCount(0);
    });
  });
}
