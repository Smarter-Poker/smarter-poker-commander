/**
 * Settings, System Info and Close Day (Reports & Systems, 2026-12-11).
 * Local app only: CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3199
 * Every API answer is a fixture; nothing here reaches a real room.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

test.use({ serviceWorkers: 'block', video: 'off' });

const SHOTS = process.env.LANE_D_SHOTS || '';

const settingsData = () => ({
  venue_id: 990001, room_open: true, security_gate_enabled: true,
  default_game_type: 'nlh', default_stakes: '1/2', max_tables: 20, default_seats_per_table: 9,
  default_starting_chips: 20000, late_reg_levels: 6, house_rules: 'English Only At The Table.',
  hard_stop_enabled: true, hard_stop_time: '02:00', business_day_rollover_hour: 4,
  sms_notifications_enabled: true, push_notifications_enabled: false, owner_email_reports_enabled: true,
  owner_report_emails: ['partner@example.com'], email_configured: true, twilio_configured: true,
  sms_cooldown_minutes: 5, max_waitlist_size: 50, call_timeout_minutes: 5, default_wait_time_per_player: 15,
  show_player_names_on_display: true, auto_refresh_interval: 30, has_kiosk_exit_pin: true,
  floor_call_types: ['Floor', 'Brush', 'Chip Runner'], venue_type: 'texas', time_billing_rate: 12, auto_comp_rate: 1,
  game_rate_overrides: [{ id: 'o1', game: 'PLO', stakes: '2/5', time_rate: 15, comp_rate: 2 }],
  bulk_time_packages: [{ id: 'p1', name: 'Ten Hour Pass', hours: 10, price: 100, active: true }],
  dual_approval_thresholds: { cage_fill_usd: 1000, payout_usd: 5000, comp_award_usd: 250, void_adjustment_usd: 500, variance_tolerance_usd: 25 },
  venue_profile: { id: 990001, name: 'Club JAQK QA', address: '165 Outer Loop', city: 'Louisville', state: 'KY', zip: '40214',
    phone: '(502) 555-0100', website: 'https://clubjaqk.example.com', timezone: 'America/New_York', hours: '10:00am - 2:00am' },
});

const systemInfo = {
  platform: 'Club Commander Cloud', version: '2.4.0', commit_sha: 'abc1234', environment: 'production',
  build_date: '2026-12-10T12:00:00Z', server_time: '2026-12-11T15:00:00Z', uptime_note: 'Cloud-Hosted',
  venue: { id: 990001, name: 'Club JAQK QA', timezone: 'America/New_York', created_at: '2026-02-01T00:00:00Z' },
  health: { database: { status: 'healthy', latency_ms: 41 }, api: { status: 'healthy', latency_ms: 12 },
    displays: { status: 'warning', detail: '1 Of 2 Displays Offline' }, print_queue: { status: 'healthy' } },
  counts: { tables: 22, active_staff: 11, active_games: 3, total_members: 114 },
  displays: { total: 2, online: 1, offline: 1, devices: [
    { id: 'd1', device_name: 'Lobby TV', online: true, last_heartbeat: '2026-12-11T14:59:00Z' },
    { id: 'd2', device_name: 'Rail Tablet', table_number: 4, online: false, last_heartbeat: '2026-12-11T13:10:00Z' }] },
  print_queue: { pending: 2, failed: 0, last_printed_at: '2026-12-11T14:00:00Z' },
  recent_log: [{ id: 'l1', action: 'settings_update', created_at: '2026-12-11T14:30:00Z', performed_by_name: 'QA Staff' }],
};

const readiness = { ready: false, blocking: ['A Practice Day Opened And Closed'], items: [
  { key: 'tables', label: 'Tables Set Up', detail: '22 Tables', ok: true, required: true },
  { key: 'practice', label: 'A Practice Day Opened And Closed', detail: 'Open A Day, Run A Table, Then Close Day Once Before Going Live', ok: false, required: true, href: '/commander/close-day' },
  { key: 'sms', label: 'Text Messages To Players', detail: 'Not Connected', ok: false, required: false },
] };

const closeSummary = () => ({ today_key: '2026-12-11', closes: [
  { id: 'c1', close_date: '2026-12-10', closed_by_name: 'QA Owner', totals: { net_drop: 4200, time_revenue: 960, cash_variance: 0 } }],
  summary: { room_open: true,
    cage: { total_buy_ins: 12500, buy_ins_only: 11000, total_cash_outs: 8300, buy_in_count: 41, cash_out_count: 29, total_time_sales: 960,
      total_memberships: 540, net_drop: 4200, expected_cash_drawer: 6200, cash_in: 9000, card_in: 3500, cash_out_cash: 8300, opening_bank: 2000, opening_bank_recorded: true },
    revenue: { time_revenue: 960, membership_revenue: 540, tournament_fees: 450, comps_awarded: 75, total_revenue: 1950, tournaments_run: 1 },
    readiness: { active_tournaments: [{ id: 't1', name: 'Test Freeroll', status: 'registration' }, { id: 't2', name: 'Nightly Turbo', status: 'running' }],
      clocked_in_staff: [], open_floor_calls: [], pending_handoffs: [] } } });

type Extra = (apiPath: string, route: Route) => Promise<unknown> | unknown | undefined;

async function fixture(page: Page, baseURL: string | undefined, extra?: Extra, role = 'owner') {
  const origin = new URL(baseURL || 'http://127.0.0.1:3199').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) throw Error('Fixtures require loopback');
  const payload = Buffer.from(JSON.stringify({ userId: 'local-lane-d-qa', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  const signature = createHmac('sha256', 'local-commander-metrics-test-only').update(payload).digest('base64url');
  await page.context().addCookies([{ name: 'commander_admin_session', value: payload + '.' + signature, url: origin, httpOnly: true }]);
  await page.context().routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript((staffRole) => {
    const now = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({
      id: 'fixture', role: staffRole, venue_id: 990001, venue_name: 'Club JAQK QA', display_name: 'QA Staff',
      auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
      expires_at: new Date(now + 864e5).toISOString(),
    }));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: 990001, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify({ id: 990001, name: 'Club JAQK QA', timezone: 'America/New_York' }));
  }, role);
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
      if (apiPath === '/game-types') return route.fulfill({ headers, json: { success: true, data: [
        { id: 'g1', name: "No Limit Hold'em", short_code: 'NLH', stakes: '$1/$2', is_active: true },
        { id: 'g2', name: "No Limit Hold'em", short_code: 'NLH', stakes: '$2/$5', is_active: true },
        { id: 'g3', name: 'Big O', short_code: 'BIGO', stakes: '$5/$5', is_active: true }] } });
      if (apiPath === '/billing') return route.fulfill({ headers, json: { success: true, data: { status: 'active', tier: 'club', plans: [] } } });
      if (apiPath === '/system-info') return route.fulfill({ headers, json: { success: true, data: systemInfo } });
      if (apiPath === '/readiness') return route.fulfill({ headers, json: { success: true, data: readiness } });
      if (apiPath === '/usage') return route.fulfill({ headers, json: { success: true, data: { days: 30, screens: [{ screen: '/commander/dashboard', opens: 88 }, { screen: '/commander/waitlist/desk', opens: 41 }] } } });
      if (apiPath === '/health') return route.fulfill({ headers, json: { status: 'ok' } });
      if (apiPath === '/close-day' && req.method() === 'GET') return route.fulfill({ headers, json: { success: true, data: closeSummary() } });
      if (apiPath === '/tables') return route.fulfill({ headers, json: { success: true, data: [
        { id: 'a', table_number: 1, status: 'in_use', mode: 'cash' }, { id: 'b', table_number: 2, status: 'available', mode: 'cash' }] } });
      if (apiPath === '/waitlist') return route.fulfill({ headers, json: { success: true, data: [] } });
      if (apiPath === '/time-billing/sessions') return route.fulfill({ headers, json: { success: true, data: [] } });
      if (apiPath === '/reports/daily') return route.fulfill({ headers, json: { success: true, data: { report: { summary: { total_sessions: 64, total_players: 52, total_hours: 210, peak_tables: 9 } } } } });
      return route.fulfill({ headers, json: { success: true, data: {} } });
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.continue();
  });
}

/** `next dev` draws its error overlay over the page; a production build has none. */
async function visit(page: Page, url: string) {
  await page.goto(url);
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
}

async function unlock(page: Page) {
  const pin = page.getByPlaceholder('• • • •');
  try { await pin.waitFor({ state: 'visible', timeout: 4000 }); } catch { return; }
  await pin.fill('0000');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
}

async function shoot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), animations: 'disabled', fullPage: true });
}

test('Settings groups every control under a tab and keeps an old section link working', async ({ page, baseURL }) => {
  await fixture(page, baseURL);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await visit(page, '/commander/settings#waitlist');
  await unlock(page);
  const tabs = page.getByRole('tablist', { name: 'Settings Sections' }).getByRole('tab');
  await expect(tabs).toHaveText(['Room', 'Hours & Business Day', 'Notifications', 'Waitlist & Floor', 'Time Billing', 'Security & Approvals', 'Plan & Billing', 'Related Pages']);
  await expect(page.getByRole('tab', { name: 'Waitlist & Floor' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('spinbutton', { name: 'Max Waitlist Size' })).toHaveValue('50');
  await expect(page.getByLabel('Room Name')).toBeHidden();
  await expect(page.getByText('Configuration', { exact: true })).toHaveCount(0);

  await page.getByRole('tab', { name: 'Room', exact: true }).click();
  // A stored lower-case code still selects its game, and stakes come from the room's catalog.
  await expect(page.getByLabel('Default Game', { exact: true })).toHaveValue('NLH');
  await expect(page.getByLabel('Default Game', { exact: true }).locator('option').filter({ hasText: 'Big O (BIGO)' })).toHaveCount(1);
  await expect(page.getByLabel('Default Stakes', { exact: true })).toHaveValue('$1/$2');
  await expect(page.getByLabel('City')).toHaveValue('Louisville');
  await expect(page.getByLabel('State')).toHaveValue('KY');
  await expect(page.getByLabel('ZIP')).toHaveValue('40214');
  await shoot(page, 'settings-1440');
});

test('Settings switch is the Club Arena menu switch and saves the moment it is flipped', async ({ page, baseURL }) => {
  const writes: unknown[] = [];
  await fixture(page, baseURL, async (apiPath, route) => {
    if (apiPath !== '/settings' || route.request().method() !== 'PUT') return undefined;
    writes.push(route.request().postDataJSON());
    await route.fulfill({ json: { success: true, data: settingsData() } });
    return true;
  });
  await visit(page, '/commander/settings#security');
  await unlock(page);
  const gate = page.getByRole('switch', { name: 'Require PIN For Sensitive Pages' });
  await expect(gate).toBeChecked();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await shoot(page, 'settings-security-1440');
  const look = await gate.evaluate(el => {
    const track = el.firstElementChild as HTMLElement;
    const thumb = track.firstElementChild as HTMLElement;
    const t = getComputedStyle(track); const k = getComputedStyle(thumb);
    return { track: [track.offsetWidth, track.offsetHeight, t.backgroundColor], thumb: [thumb.offsetWidth, thumb.offsetHeight, k.backgroundColor] };
  });
  expect(look).toEqual({ track: [51, 31, 'rgb(25, 129, 236)'], thumb: [27, 27, 'rgb(255, 255, 255)'] });
  await gate.click();
  await expect(gate).not.toBeChecked();
  await expect(gate.locator('span').first()).toHaveCSS('background-color', 'rgb(57, 57, 61)');
  expect(writes).toEqual([{ security_gate_enabled: false }]);
  // A switch never raises the unsaved-changes bar: it already saved.
  await expect(page.getByRole('region', { name: 'Unsaved Changes' })).toHaveCount(0);
});

test('Settings marks the tab with an edit, blocks an invalid save and sends the whole form once valid', async ({ page, baseURL }) => {
  const writes: Record<string, unknown>[] = [];
  await fixture(page, baseURL, async (apiPath, route) => {
    if (apiPath !== '/settings' || route.request().method() !== 'PUT') return undefined;
    const body = route.request().postDataJSON();
    writes.push(body);
    await route.fulfill({ json: { success: true, data: { ...settingsData(), has_kiosk_exit_pin: !body.clear_kiosk_exit_pin } } });
    return true;
  });
  await visit(page, '/commander/settings#floor');
  await unlock(page);
  await expect(page.locator('[data-kiosk-pin-state="set"]')).toBeVisible();
  const pin = page.getByLabel('Kiosk Exit PIN', { exact: true });
  await expect(pin).toHaveValue('');
  await pin.fill('12');
  const bar = page.getByRole('region', { name: 'Unsaved Changes' });
  await expect(bar).toBeVisible();
  await expect(page.getByRole('tab', { name: /Waitlist & Floor/ }).getByRole('img', { name: 'Unsaved Changes' })).toBeVisible();
  await expect(page.getByText('Enter 4 To 8 Digits').first()).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  expect(writes).toEqual([]);
  await shoot(page, 'settings-unsaved-1280');

  await pin.fill('4821');
  await page.getByRole('tab', { name: 'Room', exact: true }).click();
  await page.getByLabel('Default Game', { exact: true }).selectOption('PLO');
  await page.getByLabel('Default Stakes', { exact: true }).selectOption('2/5');
  await expect(bar.getByText('Show Me')).toHaveCount(0);
  await bar.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Settings Saved Successfully')).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ kiosk_exit_pin: '4821', default_game_type: 'PLO', default_stakes: '2/5', max_tables: 20,
    venue_profile: { name: 'Club JAQK QA', city: 'Louisville', state: 'KY', zip: '40214' } });
  await expect(bar).toHaveCount(0);

  // The stored PIN is never shown; it can be removed without typing it.
  await page.getByRole('tab', { name: /Waitlist & Floor/ }).click();
  await expect(pin).toHaveValue('');
  await page.getByRole('button', { name: 'Remove PIN' }).click();
  await expect(page.locator('[data-kiosk-pin-state="none"]')).toBeVisible();
  expect(writes[1]).toEqual({ clear_kiosk_exit_pin: true });
});

test('Settings on a phone scrolls its tabs sideways and never the page', async ({ page, baseURL }) => {
  await fixture(page, baseURL);
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page, '/commander/settings');
  await unlock(page);
  await expect(page.getByRole('tab', { name: 'Room', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('tab', { name: 'Notifications' }).click();
  await expect(page.getByRole('switch', { name: 'SMS Notifications' })).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shoot(page, 'settings-390');
});

for (const width of [1440, 390]) {
  test('System Info shows device and test-data tools in page style at ' + width, async ({ page, baseURL }) => {
    let batchReads = 0;
    await fixture(page, baseURL, async (apiPath, route) => {
      if (apiPath !== '/test-batches') return undefined;
      batchReads++;
      expect(route.request().method()).toBe('GET');
      await route.fulfill({ json: { success: true, data: { records: [
        { id: 't1', kind: 'Tournament', label: 'Thursday Freeroll', state: 'registration', unsafe: false },
        { id: 'g1', kind: 'Cash game', label: 'NLH 1/2', state: 'running', unsafe: true }], blocked: true, fingerprint: '0'.repeat(32) } } });
      return true;
    });
    await page.setViewportSize({ width, height: width > 400 ? 1000 : 844 });
    await visit(page, '/commander/system-info');
    await unlock(page);
    await expect(page.getByText('API', { exact: true })).toBeVisible();
    const offline = page.locator('#offline-actions');
    await expect(offline).toContainText('Club JAQK QA');
    await expect(offline).toContainText('Nothing Waiting');
    const batch = page.locator('[data-test-batch-review]');
    await expect(batch.getByLabel('Batch Name')).toHaveClass(/cmd-input/);
    // Both tool blocks are framed panels now, not bare text on the page.
    for (const block of [offline, batch]) {
      await expect(block).not.toHaveCSS('box-shadow', 'none');
    }
    await batch.getByLabel('Batch Name').fill('not a batch!');
    await expect(batch.getByRole('button', { name: 'Preview Records' })).toBeDisabled();
    await batch.getByLabel('Batch Name').fill('commander-test-week-20261210');
    await batch.getByRole('button', { name: 'Preview Records' }).click();
    await expect(batch.getByText(/NLH 1\/2 · running/)).toBeVisible();
    await expect(batch.getByRole('button', { name: /Confirm Retirement/ })).toBeDisabled();
    expect(batchReads).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shoot(page, 'system-info-' + width);
    if (SHOTS) {
      await offline.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, 'system-info-tools-' + width + '.png'), animations: 'disabled' });
    }
  });

  test('Close Day names its step and keeps the checklist on screen while it refreshes at ' + width, async ({ page, baseURL }) => {
    let holdTables: Promise<void> | null = null;
    await fixture(page, baseURL, async (apiPath) => {
      if (apiPath === '/tables' && holdTables) await holdTables;
      return undefined;
    });
    await page.setViewportSize({ width, height: width > 400 ? 1000 : 844 });
    await visit(page, '/commander/close-day');
    await unlock(page);
    await expect(page.locator('[data-close-day-progress]')).toContainText('Step 1 Of 4');
    await expect(page.getByRole('group', { name: 'Step 1 Of 4: Readiness' })).toBeVisible();
    await expect(page.getByText('2 Not Finished: Test Freeroll (Registration), Nightly Turbo (Running)')).toBeVisible();
    await expect(page.getByText('1 Table(s) Still Open (T1)')).toBeVisible();
    await shoot(page, 'close-day-' + width);

    let release!: () => void;
    holdTables = new Promise<void>(resolve => { release = resolve; });
    const refresh = page.getByRole('button', { name: 'Refresh Room Status' });
    await refresh.click();
    await expect(refresh).toBeDisabled();
    await expect(page.getByRole('heading', { name: 'Room Readiness Check' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Force Close All' })).toBeVisible();
    release();
    await expect(refresh).toBeEnabled();
  });
}
