/**
 * FULL ACCESSIBILITY, KEYBOARD NAVIGATION & EMPTY-VENUE ZERO-STATE SWEEP
 * ACROSS ALL 16 REMAINING REPORTS & SYSTEMS PAGES (Wave 2 — Item #18C)
 *
 * Complements tests/e2e/reports-systems-polish.spec.ts (Settings, Exports,
 * Downloads, Reputation) so all 20 Reports & Systems routes have browser-level
 * axe-core WCAG 2.x A/AA, keyboard focus, landmark, and empty-room coverage.
 *
 * Local app only (every API answer is an offline empty-venue fixture):
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3219 npx playwright test tests/e2e/reports-systems-full-a11y-and-empty.spec.ts --project=chromium
 */
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { test, expect, type Page, type Route } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago' });

function fulfillExternal(route: Route) {
  const type = route.request().resourceType();
  if (type === 'stylesheet' || type === 'font') {
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  }
  return route.fulfill({ status: 204, body: '' });
}

const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

type RouteSpec = {
  path: string;
  label: string;
  emptyStateId?: string;
};

const REPORTS_SYSTEMS_16_ROUTES: RouteSpec[] = [
  { path: '/commander/reports', label: 'Reports Hub' },
  { path: '/commander/reports/tournament-results', label: 'Tournament Results', emptyStateId: 'tournament-results-empty' },
  { path: '/commander/reports/daily-summary', label: 'Daily Summary' },
  { path: '/commander/reports/revenue', label: 'Revenue Report', emptyStateId: 'revenue-empty' },
  { path: '/commander/reports/staff-activity', label: 'Staff Activity', emptyStateId: 'staff-activity-incidents-empty' },
  { path: '/commander/reports/player-activity', label: 'Player Activity', emptyStateId: 'player-activity-empty' },
  { path: '/commander/analytics', label: 'Analytics', emptyStateId: 'analytics-empty' },
  { path: '/commander/reports/table-utilization', label: 'Table Utilization', emptyStateId: 'table-utilization-empty' },
  { path: '/commander/reports/waitlist-metrics', label: 'Waitlist Metrics', emptyStateId: 'waitlist-metrics-empty' },
  { path: '/commander/reports/tax-compliance', label: 'Tax Compliance', emptyStateId: 'tax-compliance-empty' },
  { path: '/commander/activity', label: 'Activity Feed', emptyStateId: 'activity-feed-empty' },
  { path: '/commander/churn-prediction', label: 'Churn Prediction', emptyStateId: 'churn-prediction-empty' },
  { path: '/commander/system-info', label: 'System Info' },
  { path: '/commander/close-day', label: 'Close Day' },
  { path: '/commander/responsible-gaming', label: 'Responsible Gaming', emptyStateId: 'responsible-gaming-empty' },
  { path: '/commander/marketplace', label: 'Marketplace' },
];

type AxeFinding = {
  rule: string;
  impact: string;
  target: string;
  summary: string;
};

async function installEmptyVenueFixture(page: Page, baseURL: string | undefined) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3219').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
    throw new Error('Offline fixtures require a loopback server');
  }

  const payload = Buffer.from(
    JSON.stringify({ userId: 'local-r4-a11y-qa', exp: Math.floor(Date.now() / 1000) + 900 }),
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

  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem(
      'commander_staff',
      JSON.stringify({
        id: 'fixture-owner',
        role: 'owner',
        venue_id: 990001,
        venue_name: 'Brand New Poker Room',
        display_name: 'QA Owner',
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
        venue_id: 990001,
        tier: 'enterprise',
        status: 'active',
        created_at: new Date(now).toISOString(),
      }),
    );
    localStorage.setItem(
      'commander_venue',
      JSON.stringify({
        id: 990001,
        name: 'Brand New Poker Room',
        timezone: 'America/Chicago',
      }),
    );
    localStorage.setItem('commander_staff_lang', 'en');
  });

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  const nowIso = new Date().toISOString();

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
    };

    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });

    if (url.pathname.startsWith('/api/')) {
      const p = url.pathname.replace(/^\/api(?:\/commander)?/, '');

      if (p === '/health') {
        return route.fulfill({ headers, json: { ok: true, status: 'healthy', timestamp: nowIso } });
      }
      if (p === '/staff/verify-pin') {
        return route.fulfill({
          headers,
          json: { success: true, data: { valid: true, staff: { id: 'fixture-owner', role: 'owner' } } },
        });
      }
      if (p === '/settings') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_id: 990001,
              room_open: true,
              security_gate_enabled: false,
              business_day_rollover_hour: 4,
              venue_profile: { id: 990001, name: 'Brand New Poker Room', timezone: 'America/Chicago' },
            },
          },
        });
      }
      if (p === '/reports/summary') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              summary: {
                total_players: 0,
                cash_players: 0,
                tournament_entries: 0,
                total_hours: 0,
                table_open_hours: 0,
                seat_hours: 0,
                tournaments_run: 0,
                total_prize_pools: 0,
                total_revenue: 0,
                time_revenue: 0,
                tournament_fees: 0,
                membership_revenue: 0,
                comps_issued: 0,
              },
              metrics: {
                total_players: 0,
                cash_players: 0,
                tournament_entries: 0,
                total_hours: 0,
                table_open_hours: 0,
                seat_hours: 0,
                tournaments_run: 0,
                total_prize_pools: 0,
                total_revenue: 0,
                time_revenue: 0,
                tournament_fees: 0,
                membership_revenue: 0,
                comps_issued: 0,
              },
              previous: null,
              meta: { timezone: 'America/Chicago', rollover_hour: 4 },
            },
          },
        });
      }
      if (p === '/reports/tournament-results') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tournaments: [],
              summary: { count: 0, total_entries: 0, total_prize_pool: 0, total_fees: 0, total_overlay: 0 },
              truncated: false,
            },
          },
        });
      }
      if (p === '/reports/daily-summary') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              date: today,
              metrics: {
                unique_players: 0,
                total_sessions: 0,
                total_hours: 0,
                time_revenue: 0,
                tournament_revenue: 0,
                membership_revenue: 0,
                total_revenue: 0,
                comps_awarded: 0,
                peak_tables: 0,
              },
              cage: {
                buy_in_count: 0,
                total_buy_ins: 0,
                cash_out_count: 0,
                total_cash_outs: 0,
                net_drop: 0,
                void_count: 0,
                void_total: 0,
                opening_bank: 0,
                cash_in: 0,
                cash_out_cash: 0,
              },
              tournaments: [],
              transactions: [],
              comps: [],
            },
          },
        });
      }
      if (p === '/reports/revenue') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              summary: {
                total_revenue: 0,
                time_billing: 0,
                time_sales_count: 0,
                membership_sales: 0,
                membership_count: 0,
                tournament_fees: 0,
                comps_issued: 0,
                comps_redeemed: 0,
                net_comp_cost: 0,
                net_revenue: 0,
              },
              daily: [],
              payment_methods: [],
              tournaments: { count: 0, entries: 0, rebuys: 0, addons: 0, fees: 0, prize_pools: 0 },
              comps: { issued: 0, redeemed: 0, net: 0 },
            },
          },
        });
      }
      if (p === '/reports/staff-activity') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              incidents: [],
              audit_logs: [],
              shifts: [],
              staff: [],
              summary: { total_incidents: 0, resolved_incidents: 0, total_shifts: 0, total_hours: 0 },
              sla: { floor_calls: [], dealers: [], cashiers: [], missing_sources: [] },
            },
          },
        });
      }
      if (p === '/reports/player-activity') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              players: [],
              cohorts: { total_members: 0, active: 0, regulars: 0, vips: 0, new_players: 0 },
              sessions: { count: 0, avg_minutes: 0, by_game: [] },
              total: 0,
            },
          },
        });
      }
      if (p === '/reports/table-utilization') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              summary: {
                table_count: 0,
                total_open_hours: 0,
                total_seat_hours: 0,
                avg_occupancy_pct: 0,
                avg_seated_players: 0,
                revenue_per_table_hour: 0,
              },
              tables: [],
              heatmap: [],
              truncated: false,
            },
          },
        });
      }
      if (p === '/reports/waitlist-metrics') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              summary: {
                total_joins: 0,
                seated: 0,
                cancelled: 0,
                expired: 0,
                conversion_rate: 0,
                avg_wait_minutes: 0,
                median_wait_minutes: 0,
                max_wait_minutes: 0,
              },
              by_game: [],
              by_hour: [],
              by_channel: [],
            },
          },
        });
      }
      if (p === '/reports/tax-compliance' || p === '/reports/tax-events' || p === '/tax-events') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              events: [],
              summary: {
                total_events: 0,
                total_payouts: 0,
                total_withheld: 0,
                generated_count: 0,
                pending_count: 0,
              },
              payer: { name: 'Brand New Poker Room', ein: '', address: '' },
              truncated: false,
            },
          },
        });
      }
      if (p === '/reports/title31') {
        return route.fulfill({
          headers,
          json: { success: true, data: { ctr_count: 0, mtl_count: 0, structuring_count: 0, players: [] } },
        });
      }
      if (p === '/reports/ctr-filings') {
        return route.fulfill({
          headers,
          json: { success: true, data: { overdue_count: 0, warning_count: 0, filings: [] } },
        });
      }
      if (p === '/reports/group-summary' || p === '/venues/group') {
        return route.fulfill({
          headers,
          json: { success: true, data: { venues: [], group_enabled: false, totals: {} } },
        });
      }
      if (p === '/reports/presets') {
        return route.fulfill({ headers, json: { success: true, data: { presets: [] } } });
      }
      if (p === '/reports/anomalies') {
        return route.fulfill({
          headers,
          json: { success: true, data: { alerts: [], scanned_cage_events: 0, scanned_audit_events: 0, partial_sources: [] } },
        });
      }
      if (p === '/analytics/daily') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              analytics: [],
              days: [],
              missing_days: [],
              summary: { total_sessions: 0, unique_players: 0, total_revenue: 0, total_hours: 0 },
              all_time_roster: 0,
            },
          },
        });
      }
      if (p === '/analytics/players') {
        return route.fulfill({
          headers,
          json: { success: true, data: { players: [], total: 0, vip_count: 0, active_count: 0 } },
        });
      }
      if (p === '/activity') {
        return route.fulfill({
          headers,
          json: { success: true, data: { events: [], room_events: [], room_events_partial: false }, room_events: [], room_events_partial: false },
        });
      }
      if (p.startsWith('/ai/churn') || p.startsWith('/churn')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              players: [],
              summary: { total_analyzed: 0, high_risk: 0, medium_risk: 0, low_risk: 0, avg_score: 0 },
              attribution: { offers_sent: 0, returned_14d: 0, conversion_pct: 0, recent: [] },
            },
          },
        });
      }
      if (p === '/system-info') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              platform: 'Club Commander Cloud',
              version: '4.5.0',
              commit_sha: 'fixture00',
              build_date: nowIso,
              environment: 'production',
              server_time: nowIso,
              uptime_note: 'Cloud-Hosted',
              venue: { id: 990001, name: 'Brand New Poker Room', timezone: 'America/Chicago', created_at: nowIso },
              health: {
                api: { status: 'healthy', latency_ms: 12 },
                database: { status: 'healthy', latency_ms: 8 },
                displays: { status: 'healthy' },
                print_queue: { status: 'healthy' },
              },
              displays: { total: 0, online: 0, offline: 0, devices: [] },
              print_queue: { pending: 0, failed: 0, last_printed_at: null },
              counts: { tables: 0, active_staff: 0, active_games: 0, total_members: 0 },
              recent_log: [],
            },
          },
        });
      }
      if (p === '/system/ops-health') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              overall_status: 'healthy',
              evaluated_at: nowIso,
              hash_chain: { status: 'healthy', latest_seq: 0, last_verified_at: null, anchor_age_hours: null, head_fingerprint: null },
              cron_heartbeats: { status: 'healthy', jobs: [], failed_runs: 0 },
              ctr_deadlines: { status: 'healthy', warning_count: 0, overdue_count: 0, next_due_date: null },
              export_storage: { status: 'healthy', active_jobs: 0, stored_bytes: 0, failed_jobs: 0, unpurged_expired: 0 },
              accounting_sync: { status: 'healthy', connected_books: 0, posted_days: 0, recent_failures: 0 },
            },
          },
        });
      }
      if (p === '/close-day') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              room_open: true,
              open_tables: [],
              active_sessions: [],
              waitlist_count: 0,
              active_tournaments: [],
              clocked_in_staff: [],
              open_floor_calls: [],
              pending_handoffs: [],
              cage_stats: {
                buy_in_count: 0,
                total_buy_ins: 0,
                cash_out_count: 0,
                total_cash_outs: 0,
                net_drop: 0,
                void_count: 0,
                void_total: 0,
                opening_bank: 0,
                cash_in: 0,
                cash_out_cash: 0,
                promo_payout_count: 0,
                total_promo_payouts: 0,
              },
              day_stats: {
                time_revenue: 0,
                membership_revenue: 0,
                tournament_revenue: 0,
                total_revenue: 0,
                comps_awarded: 0,
                total_sessions: 0,
                unique_players: 0,
                total_hours: 0,
                peak_tables: 0,
              },
              close_history: [],
              today_close: null,
              last_close: null,
              period_lock: { locked: false },
            },
          },
        });
      }
      if (p.startsWith('/responsible-gaming')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              exclusions: [],
              summary: { active: 0, self_exclusions: 0, venue_bans: 0, cooling_off: 0 },
              opted_in: false,
              active_venues: 0,
              alerts: [],
            },
          },
        });
      }
      if (p.startsWith('/marketplace')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: { dealers: [], equipment: [], categories: [], bookings: [], rentals: [] },
          },
        });
      }
      if (p.startsWith('/cashier')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              transactions: [],
              summary: { total_buy_ins: 0, total_cash_outs: 0, net_drop: 0, buy_in_count: 0, cash_out_count: 0, void_count: 0, void_total: 0 },
            },
          },
        });
      }
      if (p.startsWith('/members') || p.startsWith('/incidents') || p.startsWith('/audit') || p.startsWith('/time-clock') || p.startsWith('/tournaments')) {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: { members: [], incidents: [], logs: [], entries: [], shifts: [], tournaments: [], total: 0 },
          },
        });
      }

      return route.fulfill({ headers, json: { success: true, data: {} } });
    }

    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ headers, json: [] });
    if (url.origin !== origin) return fulfillExternal(route);
    return route.continue();
  });
}

async function visitAndSettle(page: Page, routePath: string) {
  await page.goto(routePath, { waitUntil: 'domcontentloaded' });
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  const pin = page.getByPlaceholder('• • • •');
  if (await pin.isVisible({ timeout: 2500 }).catch(() => false)) {
    await pin.fill('0000');
    await page.getByRole('button', { name: /^(Unlock|Desbloquear)$/ }).click();
  }
  await expect(page.locator('main').first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator('main .animate-spin')).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('main h1, main h2, main h3, main button, main [role="heading"]').first()).toBeVisible({ timeout: 15000 });
  await page.evaluate(() => document.fonts.ready);
}

async function runAxeAudit(page: Page): Promise<AxeFinding[]> {
  await page.evaluate(AXE_SOURCE);
  return page.evaluate(async () => {
    // @ts-expect-error axe injected into window
    const result = await window.axe.run(document, {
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
  });
}

async function verifyKeyboardTabFocus(page: Page, stops = 5): Promise<{ reached: number; invisible: string[] }> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  let reached = 0;
  const invisible: string[] = [];
  for (let i = 0; i < stops; i += 1) {
    await page.keyboard.press('Tab');
    const state = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const name = (el.getAttribute('aria-label') || el.innerText || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 48);
      const sig = (s: CSSStyleDeclaration) =>
        [
          s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` : 'none',
          s.boxShadow,
          s.borderColor,
          s.backgroundColor,
          s.textDecorationLine,
          s.opacity,
        ].join('|');
      const snapshot = () => [sig(getComputedStyle(el)), sig(getComputedStyle(el, '::before')), sig(getComputedStyle(el, '::after'))].join('/');
      const focused = snapshot();
      el.blur();
      const resting = snapshot();
      el.focus({ preventScroll: true });
      return { name, visible: focused !== resting };
    });
    if (state) {
      reached += 1;
      if (!state.visible) invisible.push(state.name);
    }
  }
  return { reached, invisible };
}

test.describe('Reports & Systems 16-page accessibility, keyboard focus & empty-venue sweep', () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'chromium', 'Chromium runs the full axe-core WCAG sweep');
  });

  test('all 16 remaining Reports & Systems pages pass axe-core, keyboard focus, landmarks and empty-venue zero states', async ({ page, baseURL }) => {
    test.setTimeout(5 * 60_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await installEmptyVenueFixture(page, baseURL);

    for (const route of REPORTS_SYSTEMS_16_ROUTES) {
      await test.step(`${route.label} (${route.path})`, async () => {
        const pageErrors: string[] = [];
        const onPageError = (err: Error) => pageErrors.push(err.message);
        page.on('pageerror', onPageError);

        try {
          await visitAndSettle(page, route.path);

          // 1. Zero uncaught runtime errors
          expect(pageErrors, `Uncaught pageerrors on ${route.path}`).toEqual([]);

          // 2. Semantic landmarks: single <main> and primary <h1>
          await expect(page.locator('main'), `<main> count on ${route.path}`).toHaveCount(1);
          await expect(page.locator('h1').first(), `Primary <h1> on ${route.path}`).toBeVisible();

          // 3. Graceful empty-venue zero-state rendering (no NaN / $NaN / undefined / white-screen)
          const bodyText = await page.locator('main').innerText();
          expect(bodyText.trim().length, `Non-empty <main> content on ${route.path}`).toBeGreaterThan(20);
          expect(bodyText, `No NaN or undefined leakage on ${route.path}`).not.toMatch(
            /\bNaN\b|\$NaN|\bundefined\b|\[object Object\]/,
          );

          if (route.emptyStateId) {
            await expect(
              page.locator(`[data-report-empty-state="${route.emptyStateId}"]`),
              `Empty-venue guidance block (${route.emptyStateId}) on ${route.path}`,
            ).toBeVisible({ timeout: 8000 });
          }

          // 4. axe-core WCAG 2.0/2.1 A & AA: zero serious or critical violations
          const axeFindings = await runAxeAudit(page);
          expect(axeFindings, `Serious/critical axe-core violations on ${route.path}`).toEqual([]);

          // 5. Keyboard Tab reachability and visible focus ring
          const focus = await verifyKeyboardTabFocus(page, 5);
          expect(focus.reached, `Keyboard Tab stops reached on ${route.path}`).toBeGreaterThanOrEqual(2);
          expect(focus.invisible, `Controls missing visible focus indicator on ${route.path}`).toEqual([]);
        } finally {
          page.off('pageerror', onPageError);
        }
      });
    }
  });
});
