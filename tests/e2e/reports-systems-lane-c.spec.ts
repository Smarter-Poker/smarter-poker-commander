/**
 * Reports & Systems, 2026-12-11: Analytics, Activity Feed, Churn Prediction and
 * Responsible Gaming with every API answer supplied here.
 *
 * Run against a local app only:
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3199 npx playwright test \
 *     tests/e2e/reports-systems-lane-c.spec.ts --project=chromium
 * The PIN session is a client-shaped fixture; no real account, venue or
 * financial operation is used. LANE_C_SHOTS=<dir> also saves full-page pictures.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

test.use({ serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago' });

function fulfillExternal(route: Route) {
  const type = route.request().resourceType();
  if (type === 'stylesheet' || type === 'font') {
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  }
  return route.fulfill({ status: 204, body: '' });
}

const SHOTS = process.env.LANE_C_SHOTS || '';
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString();
const dateKey = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });

type Mode = { failing: Set<string>; posts: { path: string; body: any }[] };

const dailyRows = [0, 1, 2, 4, 5].map((n, i) => ({
  date: dateKey(n), total_sessions: 40 + i * 6, unique_players: 30 + i * 3, total_play_hours: 160 + i * 11,
  table_hours: 44, total_buyin: 9200 + i * 450, time_revenue: 610 + i * 20, membership_revenue: 150, tournament_fees: 240,
  peak_hour: 19 + (i % 3), nlhe_hours: 120, plo_hours: 40, other_hours: 6,
}));

const predictions = [
  { player_id: 'member:m1', member_id: 'm1', profile_id: null, player_name: 'Derek Fields', phone: '(502) 555-0101', email: null, membership_tier: 'yearly', risk_score: 85, risk: 'high', days_since_visit: 286, avg_gap_days: 3, visits_last_30: 0, visits_prev_30: 0, total_sessions_90d: 0, total_sessions: 6, avg_session_minutes: 240, last_session_minutes: 230, last_visit_at: iso(286), factors: ['Overdue By 3x Normal Gap', 'No Visits In 90 Days', 'No Visits In 30 Days'], outreach_status: null },
  { player_id: 'member:m2', member_id: 'm2', profile_id: null, player_name: 'Violet Stevens', phone: null, email: 'violet@example.test', membership_tier: 'monthly', risk_score: 45, risk: 'medium', days_since_visit: 24, avg_gap_days: 9, visits_last_30: 1, visits_prev_30: 4, total_sessions_90d: 9, total_sessions: 31, avg_session_minutes: 190, last_session_minutes: 60, last_visit_at: iso(24), factors: ['Overdue By 2x Normal Gap', 'Visits Dropped Over 50%'], outreach_status: null },
  { player_id: 'member:m3', member_id: 'm3', profile_id: null, player_name: 'Noah Pham', phone: '(502) 555-0144', email: null, membership_tier: 'yearly', risk_score: 0, risk: 'low', days_since_visit: 2, avg_gap_days: 4, visits_last_30: 8, visits_prev_30: 7, total_sessions_90d: 22, total_sessions: 90, avg_session_minutes: 260, last_session_minutes: 270, last_visit_at: iso(2), factors: [], outreach_status: null },
];

function answer(path: string, method: string, mode: Mode): { status?: number; json: any } {
  if (mode.failing.has(path)) return { status: 500, json: { success: false, error: 'Internal Server Error' } };
  if (path === '/staff/verify-pin') return { json: { success: true, data: { staff: { role: 'owner' } } } };
  if (path === '/analytics/daily') {
    if (method === 'POST') return { json: { success: true, data: {} } };
    return { json: { success: true, data: { analytics: dailyRows, today: dateKey(0), timezone: 'America/Chicago' } } };
  }
  if (path === '/analytics/players') {
    return { json: { success: true, data: { total: 114, players: [
      { id: 'member:m3', source: 'member', display_name: 'Violet Stevens', total_visits: 184, total_hours: 936, total_buyin: null },
      { id: 'member:m2', source: 'member', display_name: 'Noah Pham', total_visits: 185, total_hours: 829, total_buyin: null },
      { id: 'p9', profiles: { display_name: 'KingFish' }, total_visits: 41, total_hours: 212, total_buyin: 18400 },
    ] } } };
  }
  if (path === '/analytics/room-intelligence') {
    return { json: { success: true, data: { period_days: 7,
      waitlist: { total_resolved: 40, seated_count: 34, abandoned_count: 6, abandonment_rate_pct: 15, conversion_rate_pct: 85 },
      utilization: { active_tables: 3, occupied_seats: 19, active_seat_capacity: 27, active_seat_utilization_pct: 70.4 },
      velocity: { games_opened_in_period: 12, tables_opened_per_day: 1.7, avg_minutes_to_open: 0 } } } };
  }
  if (path === '/analytics/multi-venue-rollup') {
    const taxDown = mode.failing.has('tax-source');
    return { json: { success: true, data: { unavailable: taxDown ? ['tax'] : [], truncated: [],
      totals: { venue_count: 2, open_tables: 5, active_waitlist: 7, shift_dealer_downs: 18, recent_payouts_total: 6400, w2g_pending_flags: 0, ctr_flags: 0 },
      venues: [
        { venue_id: 990001, name: 'Club JAQK QA', city: 'Louisville', state: 'KY', open_tables: 3, total_tables: 22, active_waitlist: 4, shift_dealer_downs: 11, recent_payouts_total: 4100, w2g_pending_flags: 0, ctr_flags: 0 },
        { venue_id: 990002, name: 'Second Room QA', city: 'Austin', state: 'TX', open_tables: 2, total_tables: 10, active_waitlist: 3, shift_dealer_downs: 7, recent_payouts_total: 2300, w2g_pending_flags: 0, ctr_flags: 0 },
      ] } } };
  }
  if (path === '/activity') {
    if (method === 'POST') return { status: 201, json: { success: true, data: { id: 'new' } } };
    const log = [{ id: 'a1', event_type: 'staff_action', message: 'Room Preset Saved', detail: 'Friday Night', table_number: null, created_at: iso(0.01), actor_name: 'Maria Santos' }];
    return { json: { success: true, data: log, events: log, room_events_partial: false, room_events: [
      { id: 'game-open-g1', event_type: 'table_opened', message: 'Table 3 Opened', detail: 'PLO 1/2', table_number: 3, created_at: iso(0.03), actor_name: null },
      { id: 'visit-m1', event_type: 'check_in', message: 'Derek Fields Checked In', detail: 'yearly Member', table_number: null, created_at: iso(0.05), actor_name: null },
      { id: 'clock-in-c1', event_type: 'clock_in', message: 'Carlos Vega Clocked In', detail: '', table_number: null, created_at: iso(0.2), actor_name: null },
      { id: 'game-close-g0', event_type: 'table_closed', message: 'Table 9 Closed', detail: 'NLH 2/5', table_number: 9, created_at: iso(400), actor_name: null },
    ] } };
  }
  if (path === '/incidents') return { json: { success: true, data: { incidents: [{ id: 'i1', incident_type: 'dispute', severity: 'medium', description: 'Pot Split Disputed At Table 6', table_number: 6, incident_status: 'resolved', created_at: iso(0.1), reported_by_name: 'Jenny Park' }] } } };
  if (path === '/time-billing/sessions') return { json: { success: true, data: { sessions: [{ id: 's1', status: 'active', player_name: 'Luna Gray', table_number: 3, seat_number: 4, time_remaining_minutes: 9, started_at: iso(0.08), updated_at: iso(0.02) }] } } };
  if (path === '/waitlist') return { json: { success: true, data: { entries: [{ id: 'w1', status: 'waiting', player_name: 'Aurora Knight', game_type: 'NLH', stakes: '1/2', created_at: iso(0.04) }] } } };
  if (path === '/cashier') return { json: { success: true, data: { transactions: [{ id: 'c1', type: 'buy_in', amount: 300, player_name: 'Sophia Zhang', table_number: 3, payment_method: 'cash', created_at: iso(0.06), processed_by_name: 'Lisa Chen' }] } } };
  if (path === '/ai/churn-prediction') return { json: { success: true, data: { predictions, history_days: 365, summary: { total_players_analyzed: 3, high_risk: 1, medium_risk: 1, low_risk: 1, avg_risk_score: 43 } } } };
  if (path === '/responsible-gaming/exclusion') {
    return { json: { success: true, data: { summary: { total_members: 114, active_exclusions: 2, active_self_exclusions: 1, active_venue_bans: 1, expired_count: 1, lifted_count: 2 }, exclusions: [
      { id: 'e1', player_id: 'm7', member_id: 'm7', player_name: 'Carter Hicks', exclusion_type: 'self_exclusion', scope: 'venue', exclusion_status: 'active', is_active: true, duration_days: 90, created_at: iso(10), expires_at: iso(-80), reason: 'Requested A Break' },
      { id: 'e2', player_id: 'm8', member_id: 'm8', player_name: 'Liam Ortega', exclusion_type: 'venue_ban', scope: 'venue', exclusion_status: 'active', is_active: true, duration_days: null, created_at: iso(30), expires_at: null, reason: 'Abusive Toward Staff' },
    ] } } };
  }
  if (path === '/responsible-gaming/coalition-alerts') return { json: { success: true, data: { opted_in: false, operator_group_label: 'Club JAQK QA Operator Coalition', sister_venue_count: 1, alerts: [] } } };
  if (path === '/members/search') return { json: { success: true, data: [{ id: 'm7', first_name: 'Carter', last_name: 'Hicks', member_number: '1007', membership_status: 'active' }] } };
  if (path === '/responsible-gaming/check/m7') return { json: { success: true, data: { is_excluded: true, is_self_excluded: true, is_venue_banned: false, limit_reached: false, can_play: false, exclusion: { id: 'e1', exclusion_type: 'self_exclusion', scope: 'venue', expires_at: iso(-80), reason: 'Requested A Break' }, limits: null, spending: {} } } };
  if (path === '/responsible-gaming/limits') return { json: { success: true, data: { limits: { daily_limit: 500, weekly_limit: 2000, enabled: true } } } };
  return { json: { success: true, data: {} } };
}

async function fixture(page: Page, baseURL: string | undefined): Promise<Mode> {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  const payload = Buffer.from(JSON.stringify({ userId: 'local-lane-c-qa', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  const signature = createHmac('sha256', 'local-commander-metrics-test-only').update(payload).digest('base64url');
  await page.context().addCookies([{ name: 'commander_admin_session', value: payload + '.' + signature, url: origin, httpOnly: true }]);
  await page.context().routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: 'owner', venue_id: 990001, venue_name: 'Club JAQK QA', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Club JAQK QA', timezone: 'America/Chicago' }));
    // `next dev` mounts its indicator in a full-page portal that takes clicks; a built app has none.
    const style = document.createElement('style');
    style.textContent = 'nextjs-portal { display: none !important; }';
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
  });
  const mode: Mode = { failing: new Set(), posts: [] };
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (req.method() !== 'GET') {
        let body: any = null;
        try { body = req.postDataJSON(); } catch { body = null; }
        mode.posts.push({ path, body });
      }
      const { status = 200, json } = answer(path, req.method(), mode);
      return route.fulfill({ status, headers, json });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return fulfillExternal(route);
    return route.continue();
  });
  return mode;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  const pin = page.getByPlaceholder('• • • •');
  const gate = await pin.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false);
  if (gate) {
    await pin.fill('0000');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  }
}

async function picture(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(SHOTS, name + '.png'), fullPage: true, animations: 'disabled' });
}

for (const width of [1440, 390]) {
  test.describe('at ' + width, () => {
    test.use({ viewport: { width, height: width > 400 ? 1000 : 844 } });

    test('analytics: member roster, plain metric boxes, period rollup, unread compliance', async ({ page, baseURL }) => {
      const mode = await fixture(page, baseURL);
      await open(page, '/commander/analytics');
      const playerDays = page.locator('.cmd-metric-card').filter({ hasText: 'Player-Days' });
      await expect(playerDays).toContainText('114 All-Time Roster');
      for (const label of ['Player-Days', 'Total Sessions', 'Room Revenue', 'Waitlist Abandonment', 'Table-Open Velocity', 'Open Tables', 'W-2G / CTR Flags']) {
        const card = page.locator('.cmd-metric-card').filter({ hasText: label }).first();
        await expect(card).toBeVisible();
        await expect(card.locator('svg')).toHaveCount(0);
      }
      await expect(page.getByText('To Launch')).toHaveCount(0);
      await expect(page.getByText('12 Games Opened In 7 Days')).toBeVisible();
      const top = page.getByRole('row').filter({ hasText: 'Noah Pham' });
      await expect(top).toContainText('185');
      await expect(top).toContainText('Not Tracked');
      await expect(page.getByRole('row').filter({ hasText: 'KingFish' })).toContainText('$18,400');

      // Two of the seven days have no rollup row; the button fills them and today.
      await expect(page.getByText('2 Days In This Period Have Not Been Rolled Up', { exact: false })).toBeVisible();
      await picture(page, 'analytics-' + width);
      await page.getByRole('button', { name: 'Roll Up Missing Days' }).click();
      await expect(page.getByText('Daily Rollup Updated For 3 Days')).toBeVisible();
      const rolled = mode.posts.filter(p => p.path === '/analytics/daily').map(p => p.body.date).sort();
      expect(rolled).toEqual([dateKey(0), dateKey(3), dateKey(6)].sort());

      mode.failing.add('tax-source');
      await page.getByRole('button', { name: 'Refresh Roll-Up' }).click();
      const flags = page.locator('.cmd-metric-card').filter({ hasText: 'W-2G / CTR Flags' });
      await expect(flags.locator('.cmd-metric-value')).toHaveText('Unavailable');
      await expect(page.getByRole('row').filter({ hasText: 'Club JAQK QA' })).not.toContainText('Clear');

      mode.failing.add('/analytics/players');
      await page.getByRole('button', { name: 'Refresh Analytics' }).click();
      await expect(page.getByText('No Player Activity Recorded Yet')).toHaveCount(0);
      await expect(page.getByRole('alert').filter({ hasText: 'Top Players' })).toBeVisible();
    });

    test('activity: real room events in every category and a named missing source', async ({ page, baseURL }) => {
      const mode = await fixture(page, baseURL);
      await open(page, '/commander/activity');
      await expect(page.getByText('Table 3 Opened')).toBeVisible();
      await expect(page.getByText('Carlos Vega Clocked In')).toBeVisible();
      await expect(page.getByText('Derek Fields Checked In')).toBeVisible();
      const chip = (name: string) => page.getByRole('button', { name: new RegExp('^' + name + '\\s*\\d+$') });
      await expect(chip('Tables')).toContainText('2');
      await expect(chip('Staff')).toContainText('2');
      await expect(chip('Waitlist')).toContainText('1');
      await expect(chip('Cashier')).toContainText('1');
      await expect(chip('Time')).toContainText('1');
      // An event from another year says which year (formatted in America/Chicago).
      await expect(page.getByText(new RegExp(', ' + dateKey(400).slice(0, 4)))).toBeVisible();
      await picture(page, 'activity-' + width);

      await chip('Tables').click();
      await expect(page.getByText('Table 9 Closed')).toBeVisible();
      await expect(page.getByText('Derek Fields Checked In')).toHaveCount(0);
      await page.getByLabel('Filter By Table').selectOption('3');
      await expect(page.getByText('Table 9 Closed')).toHaveCount(0);
      await page.getByLabel('Filter By Table').selectOption('all');
      await chip('All').click();
      await page.getByLabel('Search Activity Events').fill('sophia');
      await expect(page.getByText('Sophia Zhang - Buy-In ($300)')).toBeVisible();
      await expect(page.getByText('Table 3 Opened')).toHaveCount(0);
      await page.getByLabel('Search Activity Events').fill('');

      mode.failing.add('/cashier');
      await page.getByRole('button', { name: 'Refresh Activity Feed' }).click();
      await expect(page.getByText('Some Sources Did Not Load: Cashier.', { exact: false })).toBeVisible();
      await expect(page.getByText('Table 3 Opened')).toBeVisible();

      mode.failing.add('/activity');
      await page.getByRole('button', { name: 'Refresh Activity Feed' }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'Could Not Load Activity Feed' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    });

    test('churn: lapsed regulars are listed, filters and search answer honestly', async ({ page, baseURL }) => {
      const mode = await fixture(page, baseURL);
      await open(page, '/commander/churn-prediction');
      const cards = page.locator('.cmd-metric-card');
      await expect(cards.filter({ hasText: 'Analyzed' }).locator('.cmd-metric-value')).toHaveText('3');
      await expect(cards.filter({ hasText: 'High Risk' }).locator('.cmd-metric-value')).toHaveText('1');
      await expect(cards.filter({ hasText: 'Analyzed' }).locator('svg')).toHaveCount(0);
      await expect(page.getByText('Derek Fields')).toBeVisible();
      await page.getByRole('button', { name: 'Expand Player Details' }).first().click();
      await expect(page.getByText('No Visits In 90 Days')).toBeVisible();
      await expect(page.getByText('Sessions (12 Mo)', { exact: true })).toBeVisible();
      await picture(page, 'churn-prediction-' + width);

      await page.getByRole('button', { name: 'High Risk', exact: true }).click();
      await expect(page.getByText('Noah Pham')).toHaveCount(0);
      await expect(page.getByText('Derek Fields')).toBeVisible();
      await page.getByRole('button', { name: 'All Players', exact: true }).click();
      await page.getByPlaceholder('Search Players Or Risk Factors...').fill('zzz');
      await expect(page.getByText('No Players Match The Search Or Filter.')).toBeVisible();
      await expect(page.getByText('No Player Has Two Or More Sessions', { exact: false })).toHaveCount(0);
      await page.getByPlaceholder('Search Players Or Risk Factors...').fill('');

      mode.failing.add('/ai/churn-prediction');
      await page.getByRole('button', { name: /Refresh/ }).first().click();
      await expect(page.getByRole('alert').filter({ hasText: 'Churn Predictions' })).toBeVisible();
      await expect(cards.filter({ hasText: 'Analyzed' })).toHaveCount(0);
    });

    test('responsible gaming: registry summary, status check and guarded limits', async ({ page, baseURL }) => {
      const mode = await fixture(page, baseURL);
      await open(page, '/commander/responsible-gaming');
      const cards = page.locator('.cmd-metric-card');
      await expect(cards.filter({ hasText: 'Total Members' }).locator('.cmd-metric-value')).toHaveText('114');
      await expect(cards.filter({ hasText: 'Active Exclusions' }).locator('.cmd-metric-value')).toHaveText('2');
      await expect(cards.filter({ hasText: 'Expired Or Lifted' }).locator('.cmd-metric-value')).toHaveText('3');
      await expect(cards.filter({ hasText: 'Total Members' }).locator('svg')).toHaveCount(0);

      await page.getByPlaceholder('Search By Name, Phone, Or Member #').fill('Carter');
      await expect(page.getByText('Carter Hicks').first()).toBeVisible();
      await picture(page, 'responsible-gaming-' + width);

      // A failed verification is never a clearance.
      mode.failing.add('/responsible-gaming/check/m7');
      await page.getByPlaceholder('Search By Name, Phone, Or Member #').fill('Carter H');
      await expect(page.getByText(/Verification|Could Not Verify|Do Not Seat/i).first()).toBeVisible();
      await expect(page.getByText(/Cleared To Play|Clear To Play/i)).toHaveCount(0);

      // Limits that could not be read cannot be saved over.
      mode.failing.add('/responsible-gaming/limits');
      await page.getByRole('tab', { name: /Enroll & Limits/ }).click();
      await page.getByText('Carter Hicks').first().click();
      await expect(page.getByText('Limits Cannot Be Saved Until They Load', { exact: false })).toBeVisible();
      await expect(page.getByRole('button', { name: /Save.*Limits/ })).toBeDisabled();
    });
  });
}
