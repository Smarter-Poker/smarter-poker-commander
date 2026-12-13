/**
 * ROUND 6 OPERATIONAL PAGES & OPEN-DIALOG ACCESSIBILITY / FOCUS-TRAP E2E SUITE
 *
 * Covers previously untested operational pages and newly migrated SatinDialog workflows
 * against deterministic offline API mocks:
 *  1. /commander/admin (PIN gate unlocked -> API Keys & Venue Settings SatinDialogs:
 *     Tab/Shift+Tab focus trap, Escape dismissal + trigger focus restore, 0 axe-core
 *     critical/serious WCAG A/AA violations inside each open dialog).
 *  2. /commander/reports/tax-compliance + /commander/exports + /commander/reputation
 *     + /commander/responsible-gaming (open migrated SatinDialogs, verify Escape
 *     dismisses cleanly + focus restore, 0 axe-core critical/serious violations
 *     inside each open dialog).
 *  3. /commander/incidents + /commander/shift-handoff + /commander/schedule
 *     + /commander/announcements + /commander/arena-ledger (render cleanly unlocked,
 *     open migrated SatinDialogs, Escape dismisses cleanly, zero console/page errors).
 *
 * Local build verification:
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3214 npx playwright test tests/e2e/r6-ops-dialogs-and-workflows.spec.ts --project=chromium --retries=0
 */
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { test, expect, type Locator, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off' });

const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const VENUE_ID = 990604;
const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
const TODAY = new Date().toISOString().slice(0, 10);
const NOW_ISO = new Date().toISOString();
const FUTURE_ISO = new Date(Date.now() + 14 * 864e5).toISOString();

type AxeFinding = { rule: string; impact: string; target: string; summary: string };

async function installR6Fixtures(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3214').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
    throw new Error('Offline R6 workflow fixtures require a loopback server');
  }

  const payload = Buffer.from(
    JSON.stringify({ userId: 'local-r6-dialogs-qa', exp: Math.floor(Date.now() / 1000) + 1800 }),
  ).toString('base64url');
  const signature = createHmac('sha256', 'local-commander-metrics-test-only')
    .update(payload)
    .digest('base64url');

  await page.context().addCookies([
    {
      name: 'commander_admin_session',
      value: `${payload}.${signature}`,
      url: origin,
      httpOnly: true,
    },
  ]);

  await page.context().routeWebSocket('**/*', (socket) => socket.close());

  await page.addInitScript((venueId) => {
    const now = Date.now();
    localStorage.setItem(
      'commander_staff',
      JSON.stringify({
        id: 'fixture-r6-owner',
        user_id: 'owner-uid-r6',
        role: 'owner',
        venue_id: venueId,
        venue_name: 'Apex Card Club',
        display_name: 'Jordan Owner',
        name: 'Jordan Owner',
        auth_type: 'pin',
        pin_verified: true,
        sig: 'invalid-local-fixture',
        session_ts: now,
        expires_at: new Date(now + 864e5).toISOString(),
      }),
    );
    localStorage.setItem(
      'commander_subscription',
      JSON.stringify({
        venue_id: venueId,
        tier: 'enterprise',
        status: 'active',
        created_at: new Date(now).toISOString(),
      }),
    );
    localStorage.setItem(
      'commander_venue',
      JSON.stringify({
        id: venueId,
        name: 'Apex Card Club',
        city: 'Austin',
        state: 'TX',
        timezone: 'America/Chicago',
      }),
    );
    localStorage.setItem('commander_staff_lang', 'en');
  }, VENUE_ID);

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    if (url.pathname.startsWith('/api/')) {
      const p = url.pathname.replace(/^\/api(?:\/commander)?/, '');

      if (p === '/staff/verify-pin') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: { valid: true, staff: { id: 'fixture-r6-owner', role: 'owner', display_name: 'Jordan Owner' } },
          },
        });
      }

      if (p === '/admin/venues') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venues: [
                {
                  id: VENUE_ID,
                  name: 'Apex Card Club',
                  city: 'Austin',
                  state: 'TX',
                  status: 'active',
                  tables_count: 14,
                  active_tables: 8,
                  waitlist_count: 6,
                  today_revenue: 8420,
                  week_revenue: 51200,
                },
              ],
              summary: {
                total_venues: 1,
                active_venues: 1,
                total_tables: 14,
                active_tables: 8,
                today_revenue: 8420,
                week_revenue: 51200,
              },
              is_platform_admin: true,
            },
          },
        });
      }

      if (p === `/admin/venues/${VENUE_ID}/settings`) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              settings: {
                auto_comp_rate: 1.5,
                sms_notifications_enabled: true,
                max_waitlist_size: 50,
                call_timeout_minutes: 5,
                default_wait_time_per_player: 15,
                show_player_names_on_display: true,
                auto_refresh_interval: 30,
              },
            },
          },
        });
      }

      if (p === '/admin/api-keys' || p.startsWith('/admin/api-keys/')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              keys: [
                {
                  id: 'key-r6-1',
                  name: 'POS Bridge Key',
                  key_prefix: 'cmd_live_9906',
                  scopes: ['read:tables', 'read:waitlist'],
                  created_at: NOW_ISO,
                  last_used_at: NOW_ISO,
                },
              ],
            },
          },
        });
      }

      if (p === '/admin/telemetry') {
        return route.fulfill({
          headers,
          json: { success: true, data: { venues: [], totals: {} } },
        });
      }

      if (p === '/admin/audit-logs') {
        return route.fulfill({
          headers,
          json: { success: true, data: { logs: [] } },
        });
      }

      if (p === '/tax/w2g') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              events: [
                {
                  id: 'w2g-r6-1',
                  player_name: 'Claire Winner',
                  event_type: 'tournament',
                  event_date: TODAY,
                  gross_amount: 6400,
                  buy_in: 400,
                  net_winnings: 6000,
                  withholding_amount: 0,
                  status: 'pending',
                  tin_status: 'on_file',
                },
              ],
              summary: {
                total_events: 1,
                total_gross: 6400,
                pending_count: 1,
                generated_count: 0,
                withheld_total: 0,
              },
              ytd_players: [],
              payer: {
                ein: '12-3456789',
                name: 'Apex Card Club LLC',
                address: '100 Main St',
                city: 'Austin',
                state: 'TX',
                zip: '78701',
              },
            },
          },
        });
      }

      if (p === '/exports' || p.startsWith('/exports/')) {
        const exportsList = [
          {
            id: 'exp-r6-1',
            venue_id: VENUE_ID,
            export_type: 'players',
            format: 'csv',
            status: 'completed',
            row_count: 250,
            file_size: 18420,
            created_at: NOW_ISO,
            expires_at: FUTURE_ISO,
          },
        ];
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: { exports: exportsList, business_today: TODAY },
            exports: exportsList,
          },
        });
      }

      if (p === '/tournaments') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tournaments: [
                {
                  id: 't-r6-1',
                  name: 'Sunday Deepstack NLH',
                  status: 'completed',
                  current_entries: 42,
                  actual_prizepool: 8400,
                  scheduled_start: NOW_ISO,
                },
              ],
            },
          },
        });
      }

      if (p === '/reputation') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              scores: [
                {
                  player_id: MEMBER_ID,
                  member_id: MEMBER_ID,
                  player_name: 'Derek Fields',
                  member_number: '1042',
                  overall_score: 4.8,
                  reliability_avg: 5,
                  sportsmanship_avg: 4.8,
                  etiquette_avg: 4.7,
                  communication_avg: 4.7,
                  total_reviews: 3,
                  venue_review_count: 3,
                  contexts: ['cash_game'],
                  latest_review_at: NOW_ISO,
                },
              ],
              truncated: false,
            },
          },
        });
      }

      if (p === '/members/search') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: [
              {
                id: MEMBER_ID,
                first_name: 'Derek',
                last_name: 'Fields',
                member_number: '1042',
                phone: '(512) 555-0101',
              },
            ],
          },
        });
      }

      if (p === '/responsible-gaming/exclusion') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              exclusions: [
                {
                  id: 'excl-r6-1',
                  venue_id: VENUE_ID,
                  player_id: MEMBER_ID,
                  player_name: 'Sam Restricted',
                  member_number: '2048',
                  exclusion_type: 'self',
                  duration_days: 30,
                  reason: 'Self-Requested Cooling Off',
                  scope: 'venue',
                  created_at: NOW_ISO,
                  expires_at: FUTURE_ISO,
                  lifted_at: null,
                  computed_status: 'active',
                  status: 'active',
                },
              ],
              summary: {
                total_members: 120,
                active_exclusions: 1,
                active_self_exclusions: 1,
                active_venue_bans: 0,
                expired_count: 0,
                lifted_count: 0,
              },
            },
          },
        });
      }

      if (p === '/responsible-gaming/coalition-alerts') {
        return route.fulfill({
          headers,
          json: { success: true, data: { alerts: [], enabled: false } },
        });
      }

      if (p === '/incidents' || p.startsWith('/incidents/')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              incidents: [
                {
                  id: 'inc-r6-1',
                  title: 'Chip Dispute At Table 4',
                  incident_type: 'dispute',
                  severity: 'medium',
                  status: 'open',
                  table_number: 4,
                  description: 'Floor Resolved Pot Split Question.',
                  reported_by_name: 'Jordan Owner',
                  created_at: NOW_ISO,
                },
              ],
              summary: { open: 1, resolved: 0, total: 1 },
            },
          },
        });
      }

      if (p === '/tables') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tables: [{ id: 'tbl-4', table_number: 4, table_name: 'Table 4', status: 'in_use' }],
            },
          },
        });
      }

      if (p === '/members') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              members: [{ id: MEMBER_ID, first_name: 'Derek', last_name: 'Fields', member_number: '1042' }],
            },
          },
        });
      }

      if (p === '/shift-handoff') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              handoffs: [
                {
                  id: 'ho-r6-1',
                  open_incidents_snapshot: [{ severity: 'high', description: 'Missing table key' }],
                  pending_floor_calls_snapshot: [{ table_number: 7, reason: 'Chair replacement', status: 'pending' }],
                  status: 'pending',
                  outgoing_staff_name: 'Taylor Floor',
                  incoming_staff_name: 'Jordan Owner',
                  handoff_time: NOW_ISO,
                  created_at: NOW_ISO,
                  open_tables_count: 6,
                  active_players_count: 48,
                  waitlist_count: 5,
                  open_incidents_count: 1,
                  notes: 'Table 4 Requested Brush.',
                },
              ],
              live_preview: {
                open_tables: 6,
                active_players: 48,
                waitlist_count: 5,
                open_incidents: [],
                pending_floor_calls: [],
                cage_summary: { expected_cash_drawer: 12500 },
              },
              staff_roster: [{ id: 'st-r6-1', display_name: 'Taylor Floor', role: 'floor' }],
            },
          },
        });
      }

      if (p === '/schedule/shifts') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              shifts: [
                {
                  id: 'sh-r6-1',
                  staff_id: 'st-r6-1',
                  staff_name: 'Taylor Floor',
                  staff_role: 'floor',
                  shift_date: TODAY,
                  start_time: '14:00:00',
                  end_time: '22:00:00',
                  notes: 'Main Floor',
                },
              ],
              staff: [
                {
                  id: 'st-r6-1',
                  display_name: 'Taylor Floor',
                  role: 'floor',
                  is_active: true,
                  has_phone: true,
                  has_email: true,
                },
              ],
            },
          },
        });
      }

      if (p === '/announcements') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: [
              {
                id: 'ann-r6-1',
                title: 'High Hand Active',
                message: '$500 High Hand Every Hour.',
                priority: 'high',
                created_at: NOW_ISO,
                expires_at: FUTURE_ISO,
                active: true,
              },
            ],
          },
        });
      }

      if (p === '/notifications/my') {
        return route.fulfill({
          headers,
          json: { success: true, data: { notifications: [], deliveries: [] } },
        });
      }

      if (p === '/arena-ledger') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              entries: [
                {
                  id: 'led-r6-1',
                  category: 'cashier',
                  action_type: 'buy_in',
                  action_label: 'Buy-In',
                  table_label: 'Table 4',
                  player_name: 'Derek Fields',
                  actor_name: 'Derek Fields',
                  table_number: 4,
                  amount: 500,
                  created_at: NOW_ISO,
                  payment_method: 'Cash',
                  details: { chip_count: 500 },
                },
              ],
              summary: {
                total_entries: 1,
                total_buy_ins: 500,
                total_cash_outs: 0,
                net_drop: 500,
                time_billing_collected: 0,
                comps_issued: 0,
                audit_events_count: 0,
                category_counts: { all: 1, cashier: 1, time_billing: 0, comps: 0, audit: 0 },
              },
            },
          },
        });
      }

      if (p === '/settings') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_id: VENUE_ID,
              room_open: true,
              venue_profile: { id: VENUE_ID, name: 'Apex Card Club', timezone: 'America/Chicago' },
            },
          },
        });
      }

      if (p === '/billing') {
        return route.fulfill({
          headers,
          json: { success: true, data: { status: 'active', tier: 'enterprise' } },
        });
      }

      return route.fulfill({ headers, json: { success: true, data: {} } });
    }

    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) {
      if (req.resourceType() === 'stylesheet' || req.resourceType() === 'font') {
        return route.fulfill({ status: 200, headers, contentType: 'text/css', body: '' });
      }
      return route.fulfill({ headers, json: [] });
    }
    return route.continue();
  });
}

async function gotoAndUnlock(page: Page, routePath: string) {
  await page.goto(routePath, { waitUntil: 'domcontentloaded' });
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  const pin = page.getByPlaceholder('• • • •');
  if (await pin.isVisible({ timeout: 2500 }).catch(() => false)) {
    await pin.fill('0000');
    await page.getByRole('button', { name: /^(Unlock|Desbloquear)$/ }).click();
  }
  await expect(page.locator('main, h1, [data-page-bar]').first()).toBeVisible({ timeout: 15_000 });
}

async function runAxeOnDialog(page: Page, dialogSelector: string): Promise<AxeFinding[]> {
  const hasAxe = await page.evaluate(() => Boolean((window as unknown as { axe?: unknown }).axe));
  if (!hasAxe) {
    await page.evaluate(AXE_SOURCE);
  }
  return page.evaluate(async (selector) => {
    const root = document.querySelector(selector);
    if (!root) {
      throw new Error(`Dialog element not found for axe audit: ${selector}`);
    }
    // @ts-expect-error axe injected into window
    const result = await window.axe.run(root, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      resultTypes: ['violations'],
    });
    const out: { rule: string; impact: string; target: string; summary: string }[] = [];
    for (const v of result.violations) {
      if (v.impact !== 'serious' && v.impact !== 'critical') continue;
      for (const node of v.nodes) {
        out.push({
          rule: v.id,
          impact: v.impact,
          target: node.target.join(' '),
          summary: (node.failureSummary || '').split('\n').slice(0, 2).join(' ').slice(0, 220),
        });
      }
    }
    return out;
  }, dialogSelector);
}

async function verifyDialogFocusTrapAndEscape(
  page: Page,
  dialogId: string,
  trigger: Locator,
  options: { checkAxe?: boolean; tabPresses?: number } = {},
) {
  const selector = `[data-satin-dialog="${dialogId}"]`;
  const dialog = page.locator(selector);
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog).toHaveAttribute('role', 'dialog');
  await expect(dialog).toHaveAttribute('aria-modal', 'true');

  // Verify initial focus moved inside the dialog sheet
  await expect
    .poll(
      () =>
        page.evaluate((sel) => {
          const el = document.querySelector(sel);
          return Boolean(el && document.activeElement && el.contains(document.activeElement));
        }, selector),
      { timeout: 5000, message: `Initial focus should land inside dialog ${dialogId}` },
    )
    .toBe(true);

  if (options.checkAxe) {
    const violations = await runAxeOnDialog(page, selector);
    expect(violations, `Open dialog ${dialogId} axe violations`).toEqual([]);
  }

  // Verify Tab and Shift+Tab keep focus strictly trapped inside the dialog
  const tabCount = options.tabPresses ?? 6;
  for (let i = 0; i < tabCount; i += 1) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      return Boolean(el && document.activeElement && el.contains(document.activeElement));
    }, selector);
    expect(inside, `Tab #${i + 1} escaped dialog ${dialogId}`).toBe(true);
  }
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('Shift+Tab');
    const inside = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      return Boolean(el && document.activeElement && el.contains(document.activeElement));
    }, selector);
    expect(inside, `Shift+Tab #${i + 1} escaped dialog ${dialogId}`).toBe(true);
  }

  // Verify Escape dismisses dialog and restores focus to trigger
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0, { timeout: 5000 });
  await expect(trigger).toBeFocused({ timeout: 5000 });
}

test('1. /commander/admin: Unlocked PIN Gate, API Keys & Venue Settings SatinDialogs Focus-Trap, Escape & 0 Axe Violations', async ({
  page,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await installR6Fixtures(page, baseURL);
  await gotoAndUnlock(page, '/commander/admin');
  await expect(page.getByText('Apex Card Club').first()).toBeVisible({ timeout: 15_000 });

  // Open Settings tab where API Keys and Venue Settings live
  await page.getByRole('button', { name: /^Settings$/i }).click();
  const apiKeysTrigger = page.getByRole('button', { name: /Manage API Keys/i });
  await expect(apiKeysTrigger).toBeVisible({ timeout: 10_000 });

  // 1a. API Keys SatinDialog: wait for keys to load, audit axe, verify Tab trap + Escape + focus restore
  await apiKeysTrigger.click();
  await expect(page.locator('[data-satin-dialog="admin-api-keys"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('POS Bridge Key')).toBeVisible({ timeout: 10_000 });
  await verifyDialogFocusTrapAndEscape(page, 'admin-api-keys', apiKeysTrigger, { checkAxe: true, tabPresses: 8 });

  // 1b. Venue Settings SatinDialog: wait for settings to load, audit axe, verify Tab trap + Escape + focus restore
  const configureTrigger = page.getByRole('button', { name: /^Configure$/i }).first();
  await expect(configureTrigger).toBeVisible({ timeout: 10_000 });
  await configureTrigger.click();
  await expect(page.locator('[data-satin-dialog="admin-venue-settings"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: /Save Settings/i })).toBeEnabled({ timeout: 10_000 });
  await verifyDialogFocusTrapAndEscape(page, 'admin-venue-settings', configureTrigger, { checkAxe: true, tabPresses: 8 });

  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter((c) => !/favicon/i.test(c))).toEqual([]);
});

test('2. Tax Compliance, Exports, Reputation & Responsible Gaming: Open SatinDialogs Pass Axe & Escape Cleanly', async ({
  page,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await installR6Fixtures(page, baseURL);

  // 2a. /commander/reports/tax-compliance -> Manual Tax Event SatinDialog
  await gotoAndUnlock(page, '/commander/reports/tax-compliance');
  await expect(page.getByText('Claire Winner')).toBeVisible({ timeout: 15_000 });
  const taxTrigger = page.getByRole('button', { name: /Log Jackpot \/ Event/i });
  await taxTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'tax-manual-event', taxTrigger, { checkAxe: true });

  // 2b. /commander/exports -> Export Options SatinDialog
  await gotoAndUnlock(page, '/commander/exports');
  const exportTrigger = page.locator('[data-export-type="players"]');
  await expect(exportTrigger).toBeVisible({ timeout: 15_000 });
  await exportTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'export-options', exportTrigger, { checkAxe: true });

  // 2c. /commander/reputation -> Review SatinDialog
  await gotoAndUnlock(page, '/commander/reputation');
  await expect(page.getByText('Derek Fields')).toBeVisible({ timeout: 15_000 });
  const reviewTrigger = page.getByRole('button', { name: /New Review/i });
  await reviewTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'reputation-review', reviewTrigger, { checkAxe: true });

  // 2d. /commander/responsible-gaming -> Extend & Lift Exclusion SatinDialogs
  await gotoAndUnlock(page, '/commander/responsible-gaming');
  const registryTab = page.getByRole('tab', { name: /Active Registry/i });
  await expect(registryTab).toBeVisible({ timeout: 15_000 });
  await registryTab.click();
  await expect(page.getByText('Sam Restricted')).toBeVisible({ timeout: 10_000 });

  const extendTrigger = page.getByRole('button', { name: /^Extend$/i }).first();
  await extendTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'rg-extend-exclusion', extendTrigger, { checkAxe: true });

  const liftTrigger = page.getByRole('button', { name: /Lift Exclusion/i }).first();
  await liftTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'rg-lift-exclusion', liftTrigger, { checkAxe: true });

  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter((c) => !/favicon/i.test(c))).toEqual([]);
});

test('3. Operational Pages (Incidents, Shift Handoff, Schedule, Announcements, Arena Ledger): Clean Unlocked Render & Migrated SatinDialogs', async ({
  page,
  baseURL,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await installR6Fixtures(page, baseURL);

  // 3a. /commander/incidents -> Report Incident & Incident Detail SatinDialogs
  await gotoAndUnlock(page, '/commander/incidents');
  const incidentCard = page.getByRole('button', { name: /Floor Resolved Pot Split Question\./i });
  await expect(incidentCard).toBeVisible({ timeout: 15_000 });
  await incidentCard.click();
  await verifyDialogFocusTrapAndEscape(page, 'incident-detail', incidentCard, { tabPresses: 5 });

  const incidentTrigger = page.locator('[data-tour="inc-report"]');
  await incidentTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'incident-form', incidentTrigger, { tabPresses: 6 });

  // 3b. /commander/shift-handoff -> PIN Counter-Signature SatinDialog
  await gotoAndUnlock(page, '/commander/shift-handoff');
  const reviewPendingBtn = page.getByRole('button', { name: /Review & Acknowledge With PIN/i });
  await expect(reviewPendingBtn).toBeVisible({ timeout: 15_000 });
  await reviewPendingBtn.click();
  await expect(page.getByText(/Missing table key/)).toBeVisible();
  await expect(page.getByText(/Chair replacement/)).toBeVisible();
  const ackPinTrigger = page.getByRole('button', { name: /Acknowledge Handoff \(PIN Sign-Off\)/i });
  await expect(ackPinTrigger).toBeVisible({ timeout: 10_000 });
  await ackPinTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'shift-handoff-pin', ackPinTrigger, { tabPresses: 6 });

  // 3c. /commander/schedule -> Add Shift, Copy Prev Week & Send Schedule SatinDialogs
  await gotoAndUnlock(page, '/commander/schedule');
  await expect(page.getByText('Taylor Floor').first()).toBeVisible({ timeout: 15_000 });

  const addShiftTrigger = page.getByRole('button', { name: /^Add Shift$/i });
  await addShiftTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'schedule-shift-form', addShiftTrigger, { tabPresses: 6 });

  const copyWeekTrigger = page.getByRole('button', { name: /Copy Prev Week/i });
  await copyWeekTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'schedule-copy-week', copyWeekTrigger, { tabPresses: 4 });

  const broadcastTrigger = page.getByRole('button', { name: /Send Schedule/i });
  await broadcastTrigger.click();
  await verifyDialogFocusTrapAndEscape(page, 'schedule-broadcast', broadcastTrigger, { tabPresses: 5 });

  // 3d. /commander/announcements -> Renders cleanly unlocked with zero errors
  await gotoAndUnlock(page, '/commander/announcements');
  await expect(page.getByText('High Hand Active')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Application error/i)).toHaveCount(0);

  // 3e. /commander/arena-ledger -> Renders cleanly unlocked with zero errors
  await gotoAndUnlock(page, '/commander/arena-ledger');
  await expect(page.getByRole('cell', { name: 'Derek Fields' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('$500.00').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/Application error/i)).toHaveCount(0);

  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter((c) => !/favicon/i.test(c))).toEqual([]);
});
