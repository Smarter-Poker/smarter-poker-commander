/**
 * Round 3 lane owner-reports (2026-12-11): the Scheduled Report Emails control
 * in Settings > Notifications, and the Reports Hub packet comparing every
 * headline figure with the previous equal period (the hub boxes stay plain).
 * Local app only:
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3203 npx playwright test tests/e2e/r3-owner-reports.spec.ts --project=chromium
 * Every API answer is a fixture; nothing here reaches a real room.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';

test.use({ serviceWorkers: 'block', video: 'off' });

const settingsData = (over: Record<string, unknown> = {}) => ({
  venue_id: 990001, room_open: true, security_gate_enabled: true,
  default_game_type: 'NLH', default_stakes: '1/2', max_tables: 20, default_seats_per_table: 9,
  default_starting_chips: 20000, late_reg_levels: 6, house_rules: '', hard_stop_enabled: false, hard_stop_time: '02:00',
  business_day_rollover_hour: 4, sms_notifications_enabled: true, push_notifications_enabled: false,
  owner_email_reports_enabled: true, owner_report_emails: ['partner@example.com'], email_configured: true, twilio_configured: true,
  scheduled_reports: { reports: [], cadence: 'weekly' },
  sms_cooldown_minutes: 5, max_waitlist_size: 50, call_timeout_minutes: 5, default_wait_time_per_player: 15,
  show_player_names_on_display: true, auto_refresh_interval: 30, has_kiosk_exit_pin: false,
  floor_call_types: ['Floor', 'Brush'], venue_type: 'texas', time_billing_rate: 12, auto_comp_rate: 1,
  game_rate_overrides: [], bulk_time_packages: [],
  dual_approval_thresholds: { cage_fill_usd: 1000, payout_usd: 5000, comp_award_usd: 250, void_adjustment_usd: 500, variance_tolerance_usd: 25 },
  venue_profile: { id: 990001, name: 'Club JAQK QA', address: '165 Outer Loop', city: 'Louisville', state: 'KY', zip: '40214',
    phone: '(502) 555-0100', website: 'https://clubjaqk.example.com', timezone: 'America/Chicago', hours: '10:00am - 2:00am' },
  ...over,
});

const summary = {
  total_players: 86, cash_players: 61, tournament_entries: 45, table_hours: 41.5, seat_hours: 212.3,
  tournaments_run: 1, revenue: 2140.5,
  revenue_breakdown: { time_revenue: 1265.5, membership_revenue: 200, tournament_fees: 675, tournament_prize_pools: 5000 },
  prev_period: {
    total_players: 70, cash_players: 61, tournament_entries: 30, table_hours: 38, seat_hours: 190, tournaments_run: 0, revenue: 1800,
    revenue_breakdown: { time_revenue: 1100, membership_revenue: 300, tournament_fees: 400, tournament_prize_pools: 3000 },
    date_range: { start_key: '2026-11-28', end_key: '2026-12-04' },
  },
  period_days: 7,
  date_range: { start_key: '2026-12-05', end_key: '2026-12-11', label: 'week' },
};

type Extra = (apiPath: string, route: Route) => Promise<unknown> | unknown | undefined;

async function fixture(page: Page, baseURL: string | undefined, extra?: Extra) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3203').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  const payload = Buffer.from(JSON.stringify({ userId: 'local-r3-qa', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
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
    localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: 990001, time_zone: 'America/Chicago' }));
  });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, PUT, POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/api/')) {
      const apiPath = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (extra) {
        const handled = await extra(apiPath, route);
        if (handled) return handled;
      }
      if (apiPath === '/staff/verify-pin') return route.fulfill({ headers, json: { success: true, data: { valid: true, staff: { id: 'fixture', role: 'owner' } } } });
      if (apiPath === '/settings' && req.method() === 'GET') return route.fulfill({ headers, json: { success: true, data: settingsData() } });
      if (apiPath === '/reports/summary') return route.fulfill({ headers, json: { success: true, data: summary } });
      if (apiPath === '/billing') return route.fulfill({ headers, json: { success: true, data: { status: 'active', tier: 'club', plans: [] } } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
}

async function visit(page: Page, url: string) {
  await page.goto(url);
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  const pin = page.getByPlaceholder('• • • •');
  try { await pin.waitFor({ state: 'visible', timeout: 4000 }); } catch { return; }
  const unlock = page.getByRole('button', { name: 'Unlock', exact: true });
  // A PIN typed before the page hydrates never reaches React: type it again until Unlock wakes.
  await expect(async () => {
    await pin.fill('');
    await pin.fill('0000');
    await expect(unlock).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
  await unlock.click();
}

test('Settings: owners choose scheduled reports and a cadence, save them, then send them now', async ({ page, baseURL }) => {
  const writes: Record<string, unknown>[] = [];
  const sends: string[] = [];
  await fixture(page, baseURL, async (apiPath, route) => {
    const method = route.request().method();
    if (apiPath === '/settings' && method === 'PUT') {
      const body = route.request().postDataJSON();
      writes.push(body);
      await route.fulfill({ json: { success: true, data: settingsData({ scheduled_reports: body.scheduled_reports }) } });
      return true;
    }
    if (apiPath === '/reports/scheduled-email' && method === 'POST') {
      sends.push(apiPath);
      await route.fulfill({ json: { success: true, data: { sent: 2, cadence: 'daily', period_start: '2026-12-10' } } });
      return true;
    }
    return undefined;
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await visit(page, '/commander/settings#notifications');
  const panel = page.getByTestId('scheduled-reports');
  await expect(panel.getByText('Scheduled Report Emails')).toBeVisible();
  for (const name of ['Daily Summary', 'Revenue', 'Table Utilization', 'Waitlist Metrics', 'Tax Compliance Summary']) {
    await expect(panel.getByRole('checkbox', { name })).not.toBeChecked();
  }
  await expect(panel.getByRole('radio', { name: 'Weekly, Every Monday' })).toBeChecked();
  await expect(panel.getByText('No Reports Chosen Yet')).toBeVisible();
  const sendNow = panel.getByRole('button', { name: 'Send Chosen Reports Now' });
  await expect(sendNow).toBeDisabled();

  await panel.getByRole('checkbox', { name: 'Tax Compliance Summary' }).check();
  await panel.getByRole('checkbox', { name: 'Revenue' }).check();
  await panel.getByRole('radio', { name: 'Daily, After Close Day' }).check();
  await expect(panel.getByText('2 Reports After Each Close Day')).toBeVisible();
  // An unsaved choice is not sent: save first.
  await expect(panel.getByText('Save Settings Before Sending')).toBeVisible();
  await expect(sendNow).toBeDisabled();
  await expect(page.getByRole('tab', { name: /Notifications/ }).getByRole('img', { name: 'Unsaved Changes' })).toBeVisible();

  const bar = page.getByRole('region', { name: 'Unsaved Changes' });
  await bar.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Settings Saved Successfully')).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].scheduled_reports).toEqual({ reports: ['revenue', 'tax_compliance'], cadence: 'daily' });

  await expect(sendNow).toBeEnabled();
  await sendNow.click();
  await expect(panel.getByText('Sent To 2 Owner Emails')).toBeVisible();
  expect(sends).toEqual(['/reports/scheduled-email']);
});

test('Settings: with Owner Email Reports off, scheduled reports say so and cannot be sent', async ({ page, baseURL }) => {
  await fixture(page, baseURL, async (apiPath, route) => {
    if (apiPath === '/settings' && route.request().method() === 'GET') {
      await route.fulfill({ json: { success: true, data: settingsData({ owner_email_reports_enabled: false, scheduled_reports: { reports: ['daily_summary'], cadence: 'weekly' } }) } });
      return true;
    }
    return undefined;
  });
  await visit(page, '/commander/settings#notifications');
  const panel = page.getByTestId('scheduled-reports');
  await expect(panel.getByRole('checkbox', { name: 'Daily Summary' })).toBeChecked();
  await expect(panel.getByText('Owner Email Reports Are Switched Off, So Nothing Will Be Sent')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Send Chosen Reports Now' })).toBeDisabled();
});

test('Reports Hub: the Shift Packet CSV compares every headline figure; the boxes carry no comparison', async ({ page, baseURL }) => {
  await fixture(page, baseURL);
  await visit(page, '/commander/reports');
  await page.getByRole('button', { name: '7 Days' }).click();
  await expect(page.getByText('$2,140.50').first()).toBeVisible();
  // The owner removed the percentage pills from the boxes (2026-12-11).
  const main = page.locator('main');
  await expect(main.getByText(/[+-]\d+%/)).toHaveCount(0);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Shift Packet CSV' }).click(),
  ]);
  const csv = fs.readFileSync(await download.path() as string, 'utf8');
  expect(csv).toContain('Compared With 2026-11-28 To 2026-12-04');
  expect(csv).toContain('Metric,Current Period,Previous Period,Change');
  expect(csv).toContain('Total Players,86,70,Up 16 (+23%)');
  expect(csv).toContain('Cash Game Players,61,61,No Change');
  expect(csv).toContain('Tournaments Run,1,0,Up 1 (None Before)');
  expect(csv).toMatch(/House Revenue,"?\$2,140\.50"?,"?\$1,800\.00"?,"?Up \$340\.50 \(\+19%\)"?/);
  expect(csv).toMatch(/Time Sales,.*Up \$165\.50 \(\+15%\)/);
  expect(csv).toMatch(/Membership Sales,.*Down \$100\.00 \(-33%\)/);
});
