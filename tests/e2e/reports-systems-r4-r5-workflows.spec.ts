/**
 * INTERACTIVE R4 & R5 OWNER INTELLIGENCE, CHURN WIN-BACK & 21-PAGE PARITY E2E SUITE
 *
 * Exercises interactive browser workflows end-to-end against deterministic offline API mocks:
 *  1. reports/revenue: ?meta_only=1 on single-venue mount -> Group Scope toggle ->
 *     Saved Report Presets create/apply/delete -> KPI Drill-Down modal open/close ->
 *     Owner Board Packet trigger (GET /api/commander/reports/board-packet).
 *  2. churn-prediction: Unified Send Win-Back Offer SatinDialog -> optional $25 comp +
 *     in-app message -> POST /api/commander/analytics/churn-outreach -> 14-day return
 *     attribution panel updates live.
 *  3. reports/daily-summary: FinCEN CTR CurrencyReportsPanel overdue alert + BSA ID form,
 *     ReportFreshnessBar, ReportPresetsBar, and KpiDrillDownDialog open/close.
 *  4. reports/analytics-daily: Zero-state ReportEmptyState, interactive date window switch,
 *     ReportFreshnessBar, ReportPresetsBar, KpiDrillDownDialog, and axe-core WCAG A/AA check
 *     (zero critical/serious violations).
 *  5. reports/staff-activity, reports/tournament-results, & analytics:
 *     ReportFreshnessBar, ReportPresetsBar, and KpiDrillDownDialog interaction on each.
 *  6. close-day & reports/tax-compliance: Interactive variance/lock/W-2G flows render cleanly
 *     with zero uncaught page or console errors.
 *
 * Local build verification:
 *   CI=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3204 npx playwright test tests/e2e/reports-systems-r4-r5-workflows.spec.ts --project=chromium
 */
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block', video: 'off', timezoneId: 'America/Chicago' });

const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const VENUE_ID = 990504;
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const NOW_ISO = new Date().toISOString();

type MockState = {
  presets: Array<{ id: string; name: string; report_key: string; filters: Record<string, unknown> }>;
  outreach: Array<Record<string, unknown>>;
  groupSummaryRequests: Array<{ metaOnly: boolean; url: string }>;
  boardPacketRequests: number;
  analyticsDailyEmpty: boolean;
  ctrFilings: Array<Record<string, unknown>>;
};

function createMockState(overrides: Partial<MockState> = {}): MockState {
  return {
    presets: [],
    outreach: [],
    groupSummaryRequests: [],
    boardPacketRequests: 0,
    analyticsDailyEmpty: false,
    ctrFilings: [
      {
        id: 'ctr-overdue-1',
        venue_id: VENUE_ID,
        player_name: 'Marcus Highroller',
        business_date: '2026-11-15',
        due_date: '2026-11-30',
        status: 'overdue',
        escalation_status: 'overdue_day_15',
        total_cash_in: 14500,
        total_cash_out: 0,
      },
    ],
    ...overrides,
  };
}

async function installWorkflowFixtures(page: Page, baseURL: string | undefined, state: MockState) {
  const origin = new URL(baseURL || 'http://127.0.0.1:3204').origin;
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
    throw new Error('Offline workflow fixtures require a loopback server');
  }

  const payload = Buffer.from(
    JSON.stringify({ userId: 'local-r5-workflows-qa', exp: Math.floor(Date.now() / 1000) + 1800 }),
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
        id: 'fixture-r5-owner',
        user_id: 'owner-uid-1',
        role: 'owner',
        venue_id: venueId,
        venue_name: 'Apex Card Club',
        display_name: 'Jordan Owner',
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
        timezone: 'America/Chicago',
      }),
    );
    localStorage.setItem('commander_staff_lang', 'en');
    // Prevent window.open from popping an uncontrolled popup window during board packet tests
    window.open = () => ({
      document: { open() {}, write() {}, close() {} },
      focus() {},
      print() {},
    } as unknown as Window);
  }, VENUE_ID);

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
        return route.fulfill({ headers, json: { ok: true, status: 'healthy', timestamp: NOW_ISO } });
      }
      if (p === '/staff/verify-pin') {
        return route.fulfill({
          headers,
          json: { success: true, data: { valid: true, staff: { id: 'fixture-r5-owner', role: 'owner' } } },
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
              security_gate_enabled: false,
              business_day_rollover_hour: 4,
              venue_profile: { id: VENUE_ID, name: 'Apex Card Club', timezone: 'America/Chicago' },
            },
          },
        });
      }

      // ─── Group Summary (tracks ?meta_only=1 vs full fetch) ───
      if (p === '/reports/group-summary') {
        const metaOnly = url.searchParams.get('meta_only') === '1' || url.searchParams.get('meta_only') === 'true';
        state.groupSummaryRequests.push({ metaOnly, url: req.url() });
        if (metaOnly) {
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: {
                meta_only: true,
                generated_at: NOW_ISO,
                authorized_venue_count: 2,
                selected_venue_count: 2,
                primary_timezone: 'America/Chicago',
                primary_rollover_hour: 4,
                venues: [
                  { venue_id: VENUE_ID, name: 'Apex Card Club', city: 'Austin', state: 'TX', timezone: 'America/Chicago', rollover_hour: 4, is_primary: true },
                  { venue_id: VENUE_ID + 1, name: 'Apex South', city: 'San Antonio', state: 'TX', timezone: 'America/Chicago', rollover_hour: 2, is_primary: false },
                ],
              },
            },
          });
        }
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              meta_only: false,
              generated_at: NOW_ISO,
              range_days: Number(url.searchParams.get('days') || 30),
              authorized_venue_count: 2,
              selected_venue_count: 2,
              primary_timezone: 'America/Chicago',
              primary_rollover_hour: 4,
              consolidated: {
                revenue: {
                  total_revenue: 42500,
                  time_revenue: 24000,
                  membership_revenue: 11500,
                  tournament_fees: 7000,
                  comps_net: 3200,
                  net_after_comps: 39300,
                },
                daily_summary: {
                  total_players: 410,
                  tournaments_run: 14,
                },
                table_utilization: {
                  table_hours: 1520,
                  seat_hours: 9880,
                  avg_seat_occupancy_percent: 72,
                  revenue_per_table_hour: 27.96,
                  active_tables: 14,
                  total_tables: 18,
                },
                waitlist: {
                  conversion_rate: 83,
                  total_entries: 520,
                  avg_wait_minutes: 14,
                },
                tax: {
                  w2g_pending: 1,
                  ctr_open_count: 1,
                  w2g_events: 4,
                },
              },
              venues: [
                {
                  venue_id: VENUE_ID,
                  venue_name: 'Apex Card Club',
                  city: 'Austin',
                  state: 'TX',
                  timezone: 'America/Chicago',
                  rollover_hour: 4,
                  revenue: {
                    time_revenue: 15000,
                    membership_revenue: 7500,
                    tournament_fees: 5000,
                    total_revenue: 27500,
                    comps_net: 2000,
                    net_after_comps: 25500,
                  },
                  daily_summary: { total_players: 260, tournaments_run: 9 },
                  table_utilization: { table_hours: 960, seat_hours: 6240, avg_seat_occupancy_percent: 74, revenue_per_table_hour: 28.65, active_tables: 9, total_tables: 11 },
                  waitlist: { conversion_rate: 85, total_entries: 340, avg_wait_minutes: 12 },
                  tax: { w2g_pending: 1, ctr_open_count: 1, w2g_events: 3 },
                },
                {
                  venue_id: VENUE_ID + 1,
                  venue_name: 'Apex South',
                  city: 'San Antonio',
                  state: 'TX',
                  timezone: 'America/Chicago',
                  rollover_hour: 2,
                  revenue: {
                    time_revenue: 9000,
                    membership_revenue: 4000,
                    tournament_fees: 2000,
                    total_revenue: 15000,
                    comps_net: 1200,
                    net_after_comps: 13800,
                  },
                  daily_summary: { total_players: 150, tournaments_run: 5 },
                  table_utilization: { table_hours: 560, seat_hours: 3640, avg_seat_occupancy_percent: 69, revenue_per_table_hour: 26.79, active_tables: 5, total_tables: 7 },
                  waitlist: { conversion_rate: 79, total_entries: 180, avg_wait_minutes: 17 },
                  tax: { w2g_pending: 0, ctr_open_count: 0, w2g_events: 1 },
                },
              ],
            },
          },
        });
      }

      // ─── Saved Report Presets CRUD ───
      if (p === '/reports/presets') {
        const rk = url.searchParams.get('report_key') || '';
        if (req.method() === 'GET') {
          const matching = rk ? state.presets.filter((x) => x.report_key === rk) : state.presets;
          return route.fulfill({ headers, json: { success: true, data: { presets: matching } } });
        }
        if (req.method() === 'POST') {
          const body = req.postDataJSON() || {};
          const created = {
            id: `preset-${Date.now()}-${state.presets.length + 1}`,
            name: String(body.name || 'Saved View'),
            report_key: String(body.report_key || rk || 'revenue'),
            filters: body.filters || {},
          };
          state.presets.unshift(created);
          const matching = state.presets.filter((x) => x.report_key === created.report_key);
          return route.fulfill({ status: 201, headers, json: { success: true, data: { preset: created, presets: matching } } });
        }
        if (req.method() === 'DELETE') {
          const delId = url.searchParams.get('id');
          state.presets = state.presets.filter((x) => x.id !== delId);
          return route.fulfill({ headers, json: { success: true, data: { deleted_id: delId } } });
        }
      }

      // ─── Owner Board Packet ───
      if (p === '/reports/board-packet') {
        state.boardPacketRequests += 1;
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              html: '<!doctype html><html><body><h1>Owner Board Packet — Apex Card Club</h1></body></html>',
              packet: { venue_name: 'Apex Card Club', range: url.searchParams.get('range') || 'month' },
            },
          },
        });
      }

      // ─── Revenue Report ───
      if (p === '/reports/revenue') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_id: VENUE_ID,
              range: url.searchParams.get('range') || 'month',
              timezone: 'America/Chicago',
              rollover_hour: 4,
              totals: {
                gross_revenue: 27500,
                total_revenue: 27500,
                time_revenue: 15000,
                membership_revenue: 7500,
                tournament_fees: 5000,
                total_buyins: 80000,
                total_cashouts: 59000,
                net_drop: 21000,
                comps_issued: 2000,
                comps_redeemed: 1400,
                net_after_comps: 25500,
                comp_to_revenue_pct: 7.3,
              },
              payment_methods: [
                { method: 'cash', amount: 19500, count: 140 },
                { method: 'card', amount: 8000, count: 42 },
              ],
              daily_breakdown: [
                { date: TODAY, time_revenue: 1200, membership_revenue: 500, tournament_fees: 300, total_revenue: 2000, total_buyins: 6400, total_cashouts: 4200, net_drop: 2200 },
              ],
              comp_categories: [{ category: 'food_beverage', amount: 1200, count: 24 }],
              tournaments: [{ id: 't1', name: 'Friday Night Freezeout', entries: 48, fees: 960, prize_pool: 4800, status: 'completed' }],
            },
          },
        });
      }

      // ─── Churn Prediction & Closed-Loop Outreach ───
      if (p === '/ai/churn-prediction') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              summary: { total_players_analyzed: 2, high_risk: 1, medium_risk: 1, low_risk: 0 },
              predictions: [
                {
                  player_id: 'mem-churn-1',
                  member_id: 'mem-churn-1',
                  profile_id: null,
                  player_name: 'Elena Regular',
                  risk: 'high',
                  risk_score: 86,
                  days_since_visit: 24,
                  avg_gap_days: 5,
                  visits_last_30: 1,
                  visits_prev_30: 6,
                  total_sessions: 38,
                  avg_session_minutes: 210,
                  membership_tier: 'vip',
                  factors: ['24 Days Since Last Visit (Avg Gap 5d)', 'Visit Frequency Dropped 83%'],
                },
                {
                  player_id: 'mem-churn-2',
                  member_id: 'mem-churn-2',
                  profile_id: null,
                  player_name: 'Devon Grinder',
                  risk: 'medium',
                  risk_score: 54,
                  days_since_visit: 12,
                  avg_gap_days: 6,
                  visits_last_30: 3,
                  visits_prev_30: 5,
                  total_sessions: 22,
                  avg_session_minutes: 160,
                  factors: ['12 Days Since Last Visit'],
                },
              ],
            },
          },
        });
      }

      if (p === '/ai/churn-winback' && req.method() === 'POST') {
        const body = req.postDataJSON() || {};
        const compAmt = Number(body.comp_amount) || 0;
        const record = {
          outreach_id: `outreach-${state.outreach.length + 1}`,
          player_id: body.player_id || body.member_id || 'mem-churn-1',
          member_id: body.member_id || 'mem-churn-1',
          player_name: 'Elena Regular',
          offer_title: compAmt > 0 ? `Special $${compAmt.toFixed(2)} Come-Back Offer` : 'Special Come-Back Offer',
          offer_code: compAmt > 0 ? `WINBACK${Math.round(compAmt)}` : 'WINBACK',
          offer_type: compAmt > 0 ? 'combined' : 'in_app_offer',
          comp_amount: compAmt,
          comp_credited: compAmt > 0,
          channel: 'in_app',
          sent_at: NOW_ISO,
          returned: false,
          days_to_return: null,
          return_source: null,
        };
        state.outreach.unshift(record);
        return route.fulfill({
          status: 201,
          headers,
          json: {
            success: true,
            data: {
              member_id: record.member_id,
              player_id: record.player_id,
              comp_amount: compAmt,
              sent_count: 1,
              failed_count: 0,
            },
            message: compAmt > 0
              ? `Sent $${compAmt.toFixed(2)} Win-Back Offer To Elena Regular`
              : 'Sent Win-Back Offer To Elena Regular',
          },
        });
      }

      if (p === '/analytics/churn-outreach') {
        if (req.method() === 'POST') {
          const body = req.postDataJSON() || {};
          const compAmt = Number(body.comp_amount) || 0;
          const record = {
            outreach_id: `outreach-${state.outreach.length + 1}`,
            player_id: body.player_id || body.member_id || 'mem-churn-1',
            member_id: body.member_id || 'mem-churn-1',
            player_name: body.player_name || 'Elena Regular',
            offer_title: body.offer_title || '$25 Welcome-Back Offer',
            offer_code: body.offer_code || 'COMEBACK25',
            offer_type: body.offer_type || (compAmt > 0 ? 'in_app_comp' : 'in_app_message'),
            comp_amount: compAmt,
            comp_credited: compAmt > 0,
            channel: 'in_app',
            sent_at: NOW_ISO,
            returned: false,
            days_to_return: null,
            return_source: null,
          };
          state.outreach.unshift(record);
          return route.fulfill({
            status: 201,
            headers,
            json: {
              success: true,
              data: {
                outreach: { id: record.outreach_id, notification_type: 'promotion', metadata: { campaign_kind: 'churn_winback', ...record } },
                comp_credited: compAmt > 0,
                comp_amount: compAmt,
                new_comp_balance: 25 + compAmt,
              },
            },
          });
        }
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_id: VENUE_ID,
              window_days: 14,
              timezone: 'America/Chicago',
              rollover_hour: 4,
              sent_count: state.outreach.length,
              returned_count: state.outreach.filter((r) => r.returned).length,
              conversion_rate_pct: 0,
              per_player: state.outreach,
            },
          },
        });
      }

      // ─── Daily Summary + Title 31 CTR ───
      if (p === '/reports/summary') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              total_players: 64,
              table_hours: 184,
              tournaments_run: 2,
              total_revenue: 4850,
            },
          },
        });
      }
      if (p === '/reports/daily') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              report: {
                date: TODAY,
                summary: { total_players: 64, peak_tables: 8, total_hours: 184, waitlist_joins: 42, waitlist_seated: 36 },
                gamesByStakes: [{ stakes: '1/3 NLH', tables_run: 5 }, { stakes: '2/5 NLH', tables_run: 3 }],
                tournaments: [{ id: 'tr-d1', name: 'Noon Turbo', entries: 34, prizepool: 3400 }],
                comps: { issued: 320, voided: 20, net: 300 },
              },
            },
          },
        });
      }
      if (p === '/cashier') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            business_today: TODAY,
            business_date: TODAY,
            summary: { opening_bank: 5000 },
            data: [
              { id: 'tx-1', player_name: 'Marcus Highroller', type: 'buy_in', amount: 14500, payment_method: 'cash', created_at: NOW_ISO },
              { id: 'tx-2', player_name: 'Elena Regular', type: 'time_purchase', amount: 120, payment_method: 'card', created_at: NOW_ISO },
              { id: 'tx-3', player_name: 'Devon Grinder', type: 'membership', amount: 200, payment_method: 'cash', created_at: NOW_ISO },
            ],
          },
        });
      }
      if (p === '/reports/title31') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              business_date: TODAY,
              ctr_count: 1,
              mtl_count: 1,
              structuring_count: 0,
              ctr_tracking: { ok: true },
              players: [
                {
                  player_name: 'Marcus Highroller',
                  total_cash_in: 14500,
                  total_cash_out: 0,
                  ctr_required: true,
                  mtl_required: true,
                  structuring_flag: false,
                  transaction_count: 2,
                },
              ],
            },
          },
        });
      }
      if (p === '/reports/ctr-filings') {
        if (req.method() === 'POST') {
          const body = req.postDataJSON() || {};
          state.ctrFilings = state.ctrFilings.filter((f) => f.id !== body.id);
          return route.fulfill({ headers, json: { success: true, data: { filed: true, bsa_id: body.bsa_id } } });
        }
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              filings: state.ctrFilings,
              overdue_count: state.ctrFilings.filter((f) => f.status === 'overdue').length,
              warning_count: 0,
            },
          },
        });
      }

      // ─── Analytics Daily & Analytics Dashboard ───
      if (p === '/analytics/daily') {
        if (req.method() === 'POST') {
          state.analyticsDailyEmpty = false;
          return route.fulfill({ headers, json: { success: true, data: { computed: true } } });
        }
        if (state.analyticsDailyEmpty) {
          return route.fulfill({ headers, json: { success: true, analytics: [] } });
        }
        return route.fulfill({
          headers,
          json: {
            success: true,
            analytics: [
              {
                date: TODAY,
                total_sessions: 48,
                unique_players: 36,
                total_play_hours: 152,
                table_hours: 152,
                nlhe_hours: 112,
                plo_hours: 40,
                time_revenue: 1850,
                membership_revenue: 600,
                tournament_fees: 450,
                total_buyin: 24500,
                total_cashout: 18000,
                net_drop: 6500,
                waitlist_entries: 54,
                waitlist_seated: 46,
                waitlist_no_shows: 3,
                incidents_count: 1,
                peak_hour: 20,
              },
            ],
          },
        });
      }
      if (p === '/analytics/players') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              total: 1,
              players: [
                {
                  id: 'mem-1',
                  member_id: 'mem-1',
                  display_name: 'Elena Regular',
                  total_visits: 18,
                  total_hours: 64,
                  total_buyin: 8400,
                  comps_issued: 120,
                  comp_to_revenue_pct: 6.2,
                  comp_roi_status: 'healthy',
                },
              ],
            },
          },
        });
      }
      if (p === '/analytics/multi-venue-rollup') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue_count: 2,
              totals: { active_tables: 14, waiting_players: 19, ctr_alerts_24h: 1, w2g_pending_30d: 1 },
              venues: [],
            },
          },
        });
      }
      if (p === '/analytics/room-intelligence') {
        return route.fulfill({ headers, json: { success: true, data: { insights: [], summary: {} } } });
      }

      // ─── Staff Activity & SLA ───
      if (p === '/incidents') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              incidents: [
                { id: 'inc-1', incident_type: 'floor_call', severity: 'medium', incident_status: 'resolved', table_number: 4, description: 'Chip runner request at Table 4', created_at: NOW_ISO },
              ],
            },
          },
        });
      }
      if (p === '/reports/staff-sla') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              summary: { avg_floor_call_sla_sec: 42, venue_sla_grade: 'A', total_downs_dealt: 185, avg_cage_accuracy_pct: 99.4 },
              scorecards: [
                { staff_id: 'st-1', display_name: 'Sam Floor', role: 'floor', avg_floor_call_sla_sec: 38, sla_grade: 'A', downs_dealt: 0, shifts_worked: 12, punctuality_pct: 100, cage_accuracy_pct: 99.6 },
                { staff_id: 'st-2', display_name: 'Dana Dealer', role: 'dealer', avg_floor_call_sla_sec: 50, sla_grade: 'A', downs_dealt: 185, shifts_worked: 14, punctuality_pct: 98, cage_accuracy_pct: 99.2 },
              ],
              unavailable_sources: [],
            },
          },
        });
      }
      if (p === '/reports/audit-logs') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              logs: [],
              total: 0,
              hasMore: false,
              totals: { staff_count: 2, total_hours: 84, total_transactions: 140, total_volume: 42000, total_voids: 1 },
              staff: [
                { staff_id: 'st-1', display_name: 'Sam Floor', role: 'floor', shifts_count: 5, hours_clocked: 40, transactions_processed: 90, volume_processed: 28000, voids_processed: 1, incidents_resolved: 6 },
              ],
            },
          },
        });
      }

      // ─── Tournament Results ───
      if (p === '/tournaments') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              tournaments: [
                {
                  id: 'tr-101',
                  name: 'Saturday Deepstack $10K GTD',
                  tournament_type: 'freezeout',
                  buyin_amount: 200,
                  buyin_fee: 40,
                  current_entries: 62,
                  prize_pool: 12400,
                  collected_pool: 12400,
                  guaranteed_pool: 10000,
                  actual_start: NOW_ISO,
                  ended_at: NOW_ISO,
                },
              ],
            },
          },
        });
      }

      // ─── Close Day & Tax Compliance ───
      if (p === '/close-day') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              business_date: TODAY,
              timezone: 'America/Chicago',
              rollover_hour: 4,
              is_closed: false,
              open_tables_count: 0,
              active_sessions_count: 0,
              expected_cash: 12450,
              cash_in: 18500,
              cash_out: 6050,
              time_revenue: 1800,
              membership_revenue: 600,
              comps_issued: 240,
              history: [],
            },
          },
        });
      }
      if (p === '/tax/w2g' || p === '/tax/events') {
        return route.fulfill({
          headers,
          json: {
            success: true,
            data: {
              venue: { name: 'Apex Card Club', address: '100 Main St, Austin, TX 78701', payer_ein: '12-3456789' },
              events: [
                {
                  id: 'w2g-1',
                  venue_id: VENUE_ID,
                  player_name: 'Claire Winner',
                  event_type: 'tournament_win',
                  event_date: TODAY,
                  gross_payout: 6200,
                  buy_in: 200,
                  net_payout: 6000,
                  w2g_generated: false,
                  withholding_required: false,
                  tin_status: 'verified',
                },
              ],
              summary: { total_events: 1, reportable_count: 1, pending_w2g: 1, generated_w2g: 0, total_gross: 6200, total_net: 6000, total_withheld: 0 },
              ytd_by_player: [],
            },
          },
        });
      }

      if (p === '/activity') {
        return route.fulfill({ headers, json: { success: true, events: [], room_events: [] } });
      }

      return route.fulfill({ headers, json: { success: true, data: {} } });
    }

    if (url.origin !== origin) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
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
  await expect(page.locator('main').first()).toBeVisible({ timeout: 15_000 });
}

test('1. Revenue Report: ?meta_only=1 on mount, Group Scope toggle, Presets CRUD, KPI Drill-Down & Board Packet', async ({ page, baseURL }) => {
  const state = createMockState();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await installWorkflowFixtures(page, baseURL, state);

  await gotoAndUnlock(page, '/commander/reports/revenue');
  await expect(page.locator('[data-group-scope-toggle]')).toBeVisible({ timeout: 20_000 });

  // Verify ?meta_only=1 was called on mount with ZERO full group fetch yet!
  await expect.poll(() => state.groupSummaryRequests.filter((r) => r.metaOnly).length).toBeGreaterThanOrEqual(1);
  expect(state.groupSummaryRequests.filter((r) => !r.metaOnly).length).toBe(0);

  // Switch to multi-venue Group Scope -> triggers full consolidated fetch & renders Group comparison panel
  const groupChip = page.getByRole('button', { name: /All My Venues \(Group/i });
  await expect(groupChip).toBeVisible();
  await groupChip.click();
  await expect.poll(() => state.groupSummaryRequests.filter((r) => !r.metaOnly).length).toBeGreaterThanOrEqual(1);
  await expect(page.getByText('Apex South')).toBeVisible({ timeout: 10_000 });

  // Switch back to single venue for KPI Drill-Down
  await page.getByRole('button', { name: /^This Venue$/i }).click();

  // Saved Report Presets: create -> apply -> delete
  await page.getByRole('button', { name: /Save Preset/i }).click();
  await page.getByLabel('New Preset Name').fill('Friday 30d View');
  await page.getByRole('button', { name: /^Save$/i }).click();
  const savedChip = page.getByRole('button', { name: 'Friday 30d View', exact: true });
  await expect(savedChip).toBeVisible();
  await savedChip.click();
  await expect(page.getByText(/Applied Preset "Friday 30d View"/i)).toBeVisible();
  await page.getByRole('button', { name: 'Delete Preset Friday 30d View' }).click();
  await expect(savedChip).toHaveCount(0);

  // KPI Drill-Down modal open & close
  const kpiBtn = page.locator('[aria-label*="Inspect"][role="button"]').first();
  await expect(kpiBtn).toBeVisible();
  await kpiBtn.click();
  const drillDialog = page.locator('[data-satin-dialog="report-kpi-drilldown"]');
  await expect(drillDialog).toBeVisible();
  await page.getByRole('button', { name: /Close Breakdown Dialog/i }).click();
  await expect(drillDialog).toHaveCount(0);

  // Owner Board Packet preview trigger
  await page.getByRole('button', { name: /Owner Board Packet/i }).click();
  await expect.poll(() => state.boardPacketRequests).toBeGreaterThanOrEqual(1);

  expect(pageErrors).toEqual([]);
});

test('2. Churn Prediction: Unified Send Win-Back Offer SatinDialog + $25 Comp -> 14-Day Attribution Update', async ({ page, baseURL }) => {
  const state = createMockState();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await installWorkflowFixtures(page, baseURL, state);

  await gotoAndUnlock(page, '/commander/churn-prediction');
  await expect(page.getByText('Elena Regular')).toBeVisible({ timeout: 20_000 });

  // Open unified Send Win-Back Offer modal (WinBackOfferDialog)
  await page.getByRole('button', { name: /Send Win-Back Offer/i }).first().click();
  const dialog = page.locator('[data-satin-dialog="churn-winback-offer"]');
  await expect(dialog).toBeVisible();

  // Select $25 comp chip, approve manager confirmation, and submit
  await dialog.getByRole('button', { name: '$25', exact: true }).click();
  await dialog.getByRole('button', { name: 'Review & Approve Offer' }).click();
  await expect(dialog.getByTestId('winback-confirm-banner')).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm & Send Win-Back Offer' }).click();
  await expect(dialog).toHaveCount(0);

  // Verify 14-day return attribution panel updated with the tracked offer & comp credit badge
  const attrPanel = page.locator('[data-return-attribution-panel]');
  await expect(attrPanel.getByText('Elena Regular')).toBeVisible({ timeout: 10_000 });
  await expect(attrPanel.getByText(/\+\$25 Comp/i)).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test('3. Daily Summary: CTR FinCEN Overdue Panel, ReportFreshnessBar, ReportPresetsBar & KpiDrillDownDialog', async ({ page, baseURL }) => {
  const state = createMockState();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await installWorkflowFixtures(page, baseURL, state);

  await gotoAndUnlock(page, '/commander/reports/daily-summary');
  await expect(page.locator('[data-report-freshness-bar]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-report-presets-bar]')).toBeVisible();

  // CTR FinCEN Overdue panel + BSA ID form
  const ctrRow = page.locator('[data-ctr-filing="overdue"]');
  await expect(ctrRow).toBeVisible({ timeout: 15_000 });
  await expect(ctrRow.getByText('Marcus Highroller')).toBeVisible();
  await ctrRow.getByRole('button', { name: /Record Filing/i }).click();
  await expect(ctrRow.getByPlaceholder(/BSA ID From FinCEN/i)).toBeVisible();

  // KpiDrillDownDialog open & close from Net Drop KPI
  await page.getByRole('button', { name: /Inspect Net Drop Breakdown/i }).click();
  const dialog = page.locator('[data-satin-dialog="report-kpi-drilldown"]');
  await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: /Close Breakdown Dialog/i }).click();
  await expect(dialog).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});

test('4. Analytics Daily: Zero-State, Date Window Switch, Freshness, Drill-Down & Axe-Core WCAG Audit', async ({ page, baseURL }) => {
  const state = createMockState({ analyticsDailyEmpty: true });
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await installWorkflowFixtures(page, baseURL, state);

  await gotoAndUnlock(page, '/commander/reports/analytics-daily');
  await expect(page.locator('[data-report-freshness-bar]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-report-presets-bar]')).toBeVisible();

  // Zero-state ReportEmptyState visible when analytics array is empty
  await expect(page.locator('[data-report-empty-state="analytics-daily-empty"]')).toBeVisible({ timeout: 15_000 });

  // Run Analytics Now -> populates daily snapshots
  state.analyticsDailyEmpty = false;
  await page.getByRole('button', { name: /Run Analytics Now/i }).first().click();
  await expect(page.getByRole('button', { name: /Inspect Total Sessions Breakdown/i })).toBeVisible({ timeout: 15_000 });

  // Interactive date window switch: 7 Days -> 30 Days -> Custom
  await page.getByRole('button', { name: '7 Days', exact: true }).click();
  await page.getByRole('button', { name: '30 Days', exact: true }).click();
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  await expect(page.getByText('Start Date')).toBeVisible();
  await page.getByRole('button', { name: '14 Days', exact: true }).click();

  // KPI Drill-Down modal open & close
  await page.getByRole('button', { name: /Inspect Total Sessions Breakdown/i }).click();
  const dialog = page.locator('[data-satin-dialog="report-kpi-drilldown"]');
  await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: /Close Breakdown Dialog/i }).click();
  await expect(dialog).toHaveCount(0);

  // Axe-core accessibility check (zero critical/serious violations!)
  await page.evaluate(AXE_SOURCE);
  const axeViolations = await page.evaluate(async () => {
    const res = await (window as unknown as { axe: { run: (opts: unknown) => Promise<{ violations: Array<{ id: string; impact: string; description: string; nodes?: Array<{ target: string[]; failureSummary?: string }> }> }> } }).axe.run({
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    });
    return res.violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .map((v) => ({
        id: v.id,
        impact: v.impact,
        description: v.description,
        nodes: (v.nodes || []).slice(0, 5).map((n) => ({ target: n.target, summary: n.failureSummary })),
      }));
  });
  expect(axeViolations, 'analytics-daily must have 0 critical/serious axe violations').toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('5. Staff Activity, Tournament Results & Analytics: Freshness, Presets & KPI Drill-Down', async ({ page, baseURL }) => {
  const state = createMockState();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await installWorkflowFixtures(page, baseURL, state);

  // Staff Activity
  await gotoAndUnlock(page, '/commander/reports/staff-activity');
  await expect(page.locator('[data-report-freshness-bar]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-report-presets-bar]')).toBeVisible();
  await page.getByRole('button', { name: /Inspect Avg Response Time Breakdown/i }).click();
  await expect(page.locator('[data-satin-dialog="report-kpi-drilldown"]')).toBeVisible();
  await page.getByRole('button', { name: /Close Breakdown Dialog/i }).click();

  // Tournament Results
  await gotoAndUnlock(page, '/commander/reports/tournament-results');
  await expect(page.locator('[data-report-freshness-bar]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-report-presets-bar]')).toBeVisible();
  await page.getByRole('button', { name: /Inspect Completed Events Breakdown/i }).click();
  await expect(page.locator('[data-satin-dialog="report-kpi-drilldown"]')).toBeVisible();
  await page.getByRole('button', { name: /Close Breakdown Dialog/i }).click();

  // Analytics
  await gotoAndUnlock(page, '/commander/analytics');
  await expect(page.locator('[data-report-freshness-bar]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-report-presets-bar]')).toBeVisible();
  await page.getByRole('button', { name: /Inspect Avg Session Breakdown/i }).click();
  await expect(page.locator('[data-satin-dialog="report-kpi-drilldown"]')).toBeVisible();
  await page.getByRole('button', { name: /Close Breakdown Dialog/i }).click();

  expect(pageErrors).toEqual([]);
});

test('6. Close Day & Tax Compliance: Variance, Lock & W-2G Flows Render Cleanly With Zero Errors', async ({ page, baseURL }) => {
  const state = createMockState();
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  await installWorkflowFixtures(page, baseURL, state);

  await gotoAndUnlock(page, '/commander/close-day');
  await expect(page.locator('main').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('main h1, main h2, main [role="heading"]').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('main .animate-spin')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText(/Application error/i)).toHaveCount(0);

  await gotoAndUnlock(page, '/commander/reports/tax-compliance');
  await expect(page.getByText('Claire Winner')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Application error/i)).toHaveCount(0);

  expect(pageErrors).toEqual([]);
  expect(consoleErrors.filter((c) => !/favicon|404/i.test(c))).toEqual([]);
});
