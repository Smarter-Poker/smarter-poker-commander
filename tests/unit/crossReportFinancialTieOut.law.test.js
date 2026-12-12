/**
 * LAW (r4 sweep 2026-12-12): Cross-Report Financial Tie-Out.
 *
 * One deterministic single-venue business day (`2026-12-11` in
 * `America/Chicago` with `rolloverHour: 4`) exercises EVERY financial report
 * and accounting consumer directly against the exact same database rows:
 *   1. `src/lib/commander/periodMetrics.js`       (Reports Hub / Summary)
 *   2. `pages/api/reports/daily.js`               (Daily Summary)
 *   3. `pages/api/reports/revenue.js`             (Revenue Report)
 *   4. `src/lib/commander/dayMoneySummary.js`     (Close Day & Accounting source)
 *   5. `pages/api/reports/export.js`              (Reports Export JSON & CSV)
 *   6. `src/lib/commander/accountingServer.js` + `src/lib/commander/accountingExport.js`
 *                                                 (QuickBooks & Xero Journal)
 *   7. `pages/api/internal/weekly-owner-report.js` (Weekly Owner Report)
 *   + `pages/api/dealers/toke-pool.js`            (Dealer Toke Pool w/ rolloverHour)
 *   + `pages/api/tournaments/[id]/payout.js` & `reports.js` (Tournament payouts/fees)
 *
 * Every overlapping financial total — cash buy-ins / cash-outs / net cash,
 * time revenue, membership revenue, tournament fees / prize pools / payouts,
 * net comps, dealer tokes, and total house revenue — must agree across all
 * consumers to the exact cent, including late-night 01:30 AM activity before
 * the 4:00 AM rollover and excluding voided/refunded/out-of-window rows.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';
import { periodInstants } from '../../src/lib/commander/periodComparison';
import { mintRelayTicket, RELAY_PURPOSE_WEEKLY_REPORT } from '../../src/lib/relay/relayTicket.js';

const VENUE_ID = 42;
const TIME_ZONE = 'America/Chicago';
const ROLLOVER_HOUR = 4;
const DATE_KEY = '2026-12-11';
const RELAY_SECRET = 'r4-cross-report-tie-out-secret';

const state = vi.hoisted(() => ({ sb: null }));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (...args) => state.sb.from(...args),
    rpc: (...args) => state.sb.rpc?.(...args),
  }),
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'r4-test-service-key' }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardManager: async () => ({ id: 'staff-mgr-1', venue_id: VENUE_ID, role: 'manager', display_name: 'Maya Manager' }),
  guardStaff: async () => ({ id: 'staff-mgr-1', venue_id: VENUE_ID, role: 'manager', display_name: 'Maya Manager' }),
  guardWriteStaff: async () => ({ id: 'staff-mgr-1', venue_id: VENUE_ID, role: 'manager', display_name: 'Maya Manager' }),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => 'audit-1'), AuditActions: {} }));
vi.mock('../../src/lib/commander/emailSender', () => ({
  emailConfigured: () => true,
  sendCommanderEmail: vi.fn(async () => ({ ok: true })),
}));

const { computePeriodMetrics } = await import('../../src/lib/commander/periodMetrics.js');
const { computeDayMoneySummary } = await import('../../src/lib/commander/dayMoneySummary.js');
const { buildDayJournal } = await import('../../src/lib/commander/accountingServer.js');
const { buildQuickBooksJournalCsv, buildXeroJournalCsv, journalTotalsCents } = await import('../../src/lib/commander/accountingExport.js');
const { clearVenueTimeZoneCache } = await import('../../src/lib/commander/venueTimeZone.js');
const { default: dailyHandler } = await import('../../pages/api/reports/daily.js');
const { default: revenueHandler } = await import('../../pages/api/reports/revenue.js');
const { default: exportHandler } = await import('../../pages/api/reports/export.js');
const { default: weeklyOwnerHandler, weeklyReportWindows } = await import('../../pages/api/internal/weekly-owner-report.js');
const { default: tokePoolHandler } = await import('../../pages/api/dealers/toke-pool.js');
const { default: tournamentPayoutHandler } = await import('../../pages/api/tournaments/[id]/payout.js');
const { default: tournamentReportsHandler } = await import('../../pages/api/tournaments/[id]/reports.js');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    rawBody: null,
    headers: {},
    headersSent: false,
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
    send(b) { this.rawBody = b; this.headersSent = true; return this; },
  };
}

function buildFixtureTables({ includeAdjacentDaysInWeek = false } = {}) {
  // Friday 2026-12-11 in America/Chicago (UTC-6) with rolloverHour = 4:
  //   Window start: 2026-12-11T10:00:00.000Z (Fri 04:00:00 CST)
  //   Window end:   2026-12-12T10:00:00.000Z (Sat 04:00:00 CST, exclusive)
  //   Late-night Fri business day (Sat 01:30 AM CST): 2026-12-12T07:30:00.000Z
  const cashTransactions = [
    // --- Friday 2026-12-11 active transactions ---
    { id: 1, venue_id: VENUE_ID, type: 'buy_in', amount: 500.00, payment_method: 'cash', voided_at: null, created_at: '2026-12-11T20:00:00.000Z' },
    { id: 2, venue_id: VENUE_ID, type: 'add_on', amount: 250.50, payment_method: 'cash', voided_at: null, created_at: '2026-12-12T07:30:00.000Z' }, // Sat 01:30 AM CST -> Friday
    { id: 3, venue_id: VENUE_ID, type: 'cash_out', amount: 310.25, payment_method: 'cash', voided_at: null, created_at: '2026-12-12T07:45:00.000Z' }, // Sat 01:45 AM CST -> Friday
    { id: 4, venue_id: VENUE_ID, type: 'time_purchase', amount: 45.00, payment_method: 'cash', voided_at: null, created_at: '2026-12-11T21:00:00.000Z' },
    { id: 5, venue_id: VENUE_ID, type: 'time_purchase', amount: 22.50, payment_method: 'card', voided_at: null, created_at: '2026-12-12T07:30:00.000Z' }, // Sat 01:30 AM CST -> Friday
    { id: 6, venue_id: VENUE_ID, type: 'membership', amount: 125.00, payment_method: 'card', voided_at: null, created_at: '2026-12-11T22:00:00.000Z' },
    // --- Friday voided & refunded rows (must contribute $0 across all reports) ---
    { id: 7, venue_id: VENUE_ID, type: 'time_purchase', amount: 60.00, payment_method: 'cash', voided_at: '2026-12-11T22:15:00.000Z', created_at: '2026-12-11T22:05:00.000Z' },
    { id: 8, venue_id: VENUE_ID, type: 'void', amount: 60.00, payment_method: 'cash', notes: 'VOID - TX #7: miskey', voided_at: null, created_at: '2026-12-11T22:15:00.000Z' },
    { id: 9, venue_id: VENUE_ID, type: 'refund', amount: 100.00, payment_method: 'cash', voided_at: null, created_at: '2026-12-11T23:00:00.000Z' },
    { id: 10, venue_id: VENUE_ID, type: 'buy_in', amount: 300.00, payment_method: 'cash', voided_at: '2026-12-11T23:10:00.000Z', created_at: '2026-12-11T23:05:00.000Z' },
    // --- Outside week 2026-12-07..2026-12-13 boundary tests ---
    // Prior Sunday 2026-12-06 (Mon 03:30 AM CST before rollover): belongs to previous week
    { id: 11, venue_id: VENUE_ID, type: 'time_purchase', amount: 555.00, payment_method: 'cash', voided_at: null, created_at: '2026-12-07T09:30:00.000Z' },
    // Exact next-week rollover instant (Mon 2026-12-14 04:00:00.000 AM CST): must NOT leak into week 2026-12-07..2026-12-13
    { id: 12, venue_id: VENUE_ID, type: 'time_purchase', amount: 777.00, payment_method: 'cash', voided_at: null, created_at: '2026-12-14T10:00:00.000Z' },
  ];

  if (includeAdjacentDaysInWeek) {
    // Thursday 2026-12-10 late-night (Fri 03:30 AM CST, before Fri 4 AM rollover)
    cashTransactions.push({ id: 13, venue_id: VENUE_ID, type: 'time_purchase', amount: 88.00, payment_method: 'cash', voided_at: null, created_at: '2026-12-11T09:30:00.000Z' });
    // Saturday 2026-12-12 morning (Sat 04:15 AM CST, after Sat 4 AM rollover)
    cashTransactions.push({ id: 14, venue_id: VENUE_ID, type: 'time_purchase', amount: 44.00, payment_method: 'cash', voided_at: null, created_at: '2026-12-12T10:15:00.000Z' });
  }

  const tournaments = [
    {
      id: 't-main',
      venue_id: VENUE_ID,
      name: 'Friday Night Deepstack',
      status: 'completed',
      buyin_amount: 100,
      buyin_fee: 25,
      rebuy_amount: 100,
      addon_amount: 50,
      guaranteed_pool: 0,
      actual_prizepool: null,
      current_entries: 3,
      scheduled_start: '2026-12-12T00:00:00.000Z', // Fri 6:00 PM CST
      actual_start: '2026-12-12T00:00:00.000Z',
    },
    {
      id: 't-late',
      venue_id: VENUE_ID,
      name: 'Late Night Turbo',
      status: 'completed',
      buyin_amount: 50,
      buyin_fee: 15,
      rebuy_amount: 50,
      addon_amount: 0,
      guaranteed_pool: 0,
      actual_prizepool: null,
      current_entries: 2,
      scheduled_start: '2026-12-12T07:30:00.000Z', // Sat 01:30 AM CST -> Friday business day
      actual_start: '2026-12-12T07:30:00.000Z',
    },
    {
      id: 't-cancelled',
      venue_id: VENUE_ID,
      name: 'Cancelled Satellite',
      status: 'cancelled',
      buyin_amount: 200,
      buyin_fee: 40,
      rebuy_amount: 0,
      addon_amount: 0,
      guaranteed_pool: 0,
      actual_prizepool: null,
      current_entries: 1,
      scheduled_start: '2026-12-11T22:00:00.000Z',
      actual_start: null,
    },
    {
      id: 't-next-week',
      venue_id: VENUE_ID,
      name: 'Monday Early Bird',
      status: 'completed',
      buyin_amount: 300,
      buyin_fee: 60,
      rebuy_amount: 0,
      addon_amount: 0,
      guaranteed_pool: 0,
      actual_prizepool: null,
      current_entries: 1,
      // Exact rollover start of Monday 2026-12-14 04:00:00.000 AM CST (next week)
      scheduled_start: '2026-12-14T10:00:00.000Z',
      actual_start: '2026-12-14T10:00:00.000Z',
    },
  ];

  const tournamentEntries = [
    // t-main: 3 live entries, 3 rebuys, 2 addons -> fees = $75, pool = $700, payouts = $700
    { id: 'e-1', tournament_id: 't-main', player_id: 'p-1', player_name: 'Alice Ace', status: 'eliminated', rebuy_count: 1, addon_taken: true, finish_position: 1, payout_amount: 420, registered_at: '2026-12-11T23:30:00.000Z' },
    { id: 'e-2', tournament_id: 't-main', player_id: 'p-2', player_name: 'Bob Blinds', status: 'eliminated', rebuy_count: 0, addon_taken: true, finish_position: 2, payout_amount: 280, registered_at: '2026-12-11T23:35:00.000Z' },
    { id: 'e-3', tournament_id: 't-main', player_id: 'p-3', player_name: 'Cara Call', status: 'eliminated', rebuy_count: 2, addon_taken: false, finish_position: 3, payout_amount: 0, registered_at: '2026-12-11T23:40:00.000Z' },
    // Cancelled/refunded entry: must be excluded everywhere
    { id: 'e-4', tournament_id: 't-main', player_id: 'p-4', player_name: 'Refunded Rick', status: 'cancelled', rebuy_count: 1, addon_taken: true, finish_position: null, payout_amount: null, registered_at: '2026-12-11T23:45:00.000Z' },
    // t-late (01:30 AM CST): 2 live entries, 1 rebuy, 0 addons -> fees = $30, pool = $150, payouts = $150
    { id: 'e-5', tournament_id: 't-late', player_id: 'p-5', player_name: 'Dan Deuce', status: 'eliminated', rebuy_count: 1, addon_taken: false, finish_position: 1, payout_amount: 150, registered_at: '2026-12-12T07:20:00.000Z' },
    { id: 'e-6', tournament_id: 't-late', player_id: 'p-6', player_name: 'Eve Eight', status: 'eliminated', rebuy_count: 0, addon_taken: false, finish_position: 2, payout_amount: 0, registered_at: '2026-12-12T07:25:00.000Z' },
    // t-cancelled entry (ignored)
    { id: 'e-7', tournament_id: 't-cancelled', player_id: 'p-7', player_name: 'Cancelled Carl', status: 'registered', rebuy_count: 0, addon_taken: false, finish_position: null, payout_amount: null, registered_at: '2026-12-11T21:50:00.000Z' },
    // t-next-week entry (Monday 4:00 AM CST - ignored in Fri & week 2026-12-07..13)
    { id: 'e-8', tournament_id: 't-next-week', player_id: 'p-8', player_name: 'Monday Mike', status: 'eliminated', rebuy_count: 0, addon_taken: false, finish_position: 1, payout_amount: 300, registered_at: '2026-12-14T10:00:00.000Z' },
  ];

  const comps = [
    { id: 1, venue_id: VENUE_ID, type: 'award', amount: 30.00, comp_category: 'cash_bonus', created_at: '2026-12-11T21:00:00.000Z' },
    { id: 2, venue_id: VENUE_ID, type: 'auto_hourly', amount: 18.75, comp_category: 'auto_hourly', created_at: '2026-12-12T07:30:00.000Z' }, // Sat 01:30 AM CST -> Friday
    { id: 3, venue_id: VENUE_ID, type: 'void', amount: -12.25, comp_category: 'cash_bonus', created_at: '2026-12-12T08:00:00.000Z' }, // Award reversal -> subtracts
    { id: 4, venue_id: VENUE_ID, type: 'void', amount: 10.00, comp_category: 'cash_bonus', created_at: '2026-12-11T22:00:00.000Z' }, // Redemption reversal -> does NOT subtract
    // Out of Friday business day (Sat 04:15 AM CST)
    { id: 5, venue_id: VENUE_ID, type: 'award', amount: 50.00, comp_category: 'cash_bonus', created_at: '2026-12-12T10:15:00.000Z' },
  ];

  const tables = [
    { id: 'tbl-1', venue_id: VENUE_ID, table_number: 1, game_type: 'nlhe', stakes: '1/3', status: 'in_use', tournament_id: null },
    { id: 'tbl-2', venue_id: VENUE_ID, table_number: 2, game_type: 'tournament', stakes: 'MTT', status: 'in_use', tournament_id: 't-main' },
  ];

  const games = [
    { id: 'g-1', venue_id: VENUE_ID, table_id: 'tbl-1', game_type: 'nlhe', stakes: '1/3', status: 'closed', current_players: 8, max_players: 9, started_at: '2026-12-11T20:00:00.000Z', closed_at: '2026-12-12T08:00:00.000Z', created_at: '2026-12-11T20:00:00.000Z' },
  ];

  const tableSessions = [
    { id: 'ts-1', venue_id: VENUE_ID, table_number: 1, member_id: 'm-1', player_name: 'Alice Ace', duration_minutes: 180, time_allocated_minutes: 180, time_added_minutes: 0, started_at: '2026-12-11T20:00:00.000Z', ended_at: '2026-12-11T23:00:00.000Z', status: 'completed' },
    { id: 'ts-2', venue_id: VENUE_ID, table_number: 1, member_id: 'm-2', player_name: 'Late Night Leo', duration_minutes: 90, time_allocated_minutes: 90, time_added_minutes: 0, started_at: '2026-12-12T07:30:00.000Z', ended_at: '2026-12-12T09:00:00.000Z', status: 'completed' },
  ];

  const dealers = [
    { id: 'd-1', venue_id: VENUE_ID, name: 'Dealer Diana', employee_id: 'EMP-1', is_active: true, current_status: 'available', skill_level: 'senior', user_id: null },
    { id: 'd-2', venue_id: VENUE_ID, name: 'Dealer Devon', employee_id: 'EMP-2', is_active: true, current_status: 'available', skill_level: 'standard', user_id: null },
  ];

  const dealerRotations = [
    { id: 'rot-1', venue_id: VENUE_ID, dealer_id: 'd-1', dealer_name: 'Dealer Diana', table_id: 'tbl-1', table_number: 1, started_at: '2026-12-11T20:00:00.000Z', ended_at: '2026-12-11T20:30:00.000Z' },
    { id: 'rot-2', venue_id: VENUE_ID, dealer_id: 'd-2', dealer_name: 'Dealer Devon', table_id: 'tbl-1', table_number: 1, started_at: '2026-12-12T07:30:00.000Z', ended_at: '2026-12-12T08:00:00.000Z' }, // Sat 01:30 AM CST -> Friday
    { id: 'rot-3', venue_id: VENUE_ID, dealer_id: 'd-1', dealer_name: 'Dealer Diana', table_id: 'tbl-2', table_number: 2, started_at: '2026-12-12T01:00:00.000Z', ended_at: '2026-12-12T01:30:00.000Z' },
    // Sat 04:15 AM CST -> Saturday (must NOT count on Friday)
    { id: 'rot-4', venue_id: VENUE_ID, dealer_id: 'd-2', dealer_name: 'Dealer Devon', table_id: 'tbl-1', table_number: 1, started_at: '2026-12-12T10:15:00.000Z', ended_at: '2026-12-12T10:45:00.000Z' },
  ];

  return {
    poker_venues: [{ id: VENUE_ID, name: 'Lone Star Card House', timezone: TIME_ZONE, state: 'TX', commander_enabled: true }],
    commander_venue_settings: [{
      venue_id: VENUE_ID,
      room_open: false,
      desk_customization: {
        tc_config: {
          business_day_rollover_hour: ROLLOVER_HOUR,
          owner_report_emails: ['owner@lonestar.test'],
          last_open_day: { business_date: DATE_KEY, opening_bank: 5000 },
        },
      },
    }],
    commander_day_closes: [{ venue_id: VENUE_ID, close_date: DATE_KEY, totals: { cash_variance: 0 } }],
    commander_cash_transactions: cashTransactions,
    commander_tournaments: tournaments,
    commander_tournament_entries: tournamentEntries,
    commander_member_comp_log: comps,
    commander_tables: tables,
    commander_games: games,
    commander_table_sessions: tableSessions,
    commander_player_sessions: [],
    commander_waitlist: [],
    commander_dealers: dealers,
    commander_dealer_rotations: dealerRotations,
    commander_staff: [{ id: 'staff-mgr-1', venue_id: VENUE_ID, display_name: 'Maya Manager', role: 'manager' }],
    commander_time_clock: [
      { id: 'tc-1', venue_id: VENUE_ID, staff_id: 'd-1', clock_in: '2026-12-11T19:30:00.000Z', clock_out: '2026-12-12T03:30:00.000Z', hours_worked: 8 },
      { id: 'tc-2', venue_id: VENUE_ID, staff_id: 'd-2', clock_in: '2026-12-12T07:00:00.000Z', clock_out: '2026-12-12T09:30:00.000Z', hours_worked: 2.5 },
    ],
    commander_audit_logs: [],
    commander_system_log: [],
    commander_audit_chain_anchors: [],
    cron_execution_log: [],
  };
}

// Authoritative expected Friday 2026-12-11 totals (derived from fixture above):
const EXPECTED = Object.freeze({
  buy_ins_only: 750.50,        // $500.00 + $250.50 (01:30 AM)
  total_cash_outs: 310.25,     // $310.25 (01:45 AM)
  net_cash_chips: 440.25,      // $750.50 - $310.25
  time_revenue: 67.50,         // $45.00 + $22.50 (01:30 AM); excludes voided $60 & refund $100
  membership_revenue: 125.00,  // $125.00
  total_buy_ins: 943.00,       // $750.50 + $67.50 + $125.00
  net_drop: 632.75,            // $943.00 - $310.25
  tournament_fees: 105.00,     // t-main (3 * $25 = $75) + t-late (2 * $15 = $30)
  tournament_prize_pools: 850.00, // t-main ($700) + t-late ($150)
  tournament_payouts: 850.00,  // t-main ($420 + $280) + t-late ($150)
  tournament_entries: 5,       // 3 live + 2 live (excludes cancelled entry & cancelled event)
  tournaments_run: 2,          // t-main + t-late
  total_revenue: 297.50,       // $67.50 + $125.00 + $105.00
  comps_issued: 48.75,         // $30.00 + $18.75 (01:30 AM)
  comps_voided: 12.25,         // -$12.25 award reversal (redemption reversal +$10 ignored)
  comps_net: 36.50,            // $48.75 - $12.25
  toke_pool_cash: 333.33,
  toke_pool_tournament: 100.00,
  toke_pool_total: 433.33,
});

describe('Cross-report financial tie-out law (rolloverHour=4, America/Chicago)', () => {
  afterEach(() => {
    vi.useRealTimers();
    clearVenueTimeZoneCache();
    delete process.env.SUPABASE_JWT_SECRET;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  it('all 7 financial consumers + tournament payouts + dealer tokes agree to the exact cent on Friday 2026-12-11', async () => {
    vi.useFakeTimers();
    // Run on Monday 2026-12-14 09:00 AM CST so lastFullWeek covers 2026-12-07..2026-12-13
    vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
    clearVenueTimeZoneCache();

    process.env.SUPABASE_JWT_SECRET = RELAY_SECRET;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'r4-test-service-key';

    state.sb = createMaxRowsSupabase(buildFixtureTables({ includeAdjacentDaysInWeek: false }));

    // 1. Reports Hub — src/lib/commander/periodMetrics.js
    const dayInstants = periodInstants(DATE_KEY, DATE_KEY, TIME_ZONE, ROLLOVER_HOUR);
    const hub = await computePeriodMetrics(state.sb, VENUE_ID, dayInstants.start, dayInstants.endInclusive);

    // 2. Daily Summary — pages/api/reports/daily.js
    const dailyRes = makeRes();
    await dailyHandler({ method: 'GET', headers: {}, query: { venue_id: String(VENUE_ID), date: DATE_KEY } }, dailyRes);
    expect(dailyRes.statusCode).toBe(200);
    const daily = dailyRes.body.data.report;

    // 3. Revenue Report — pages/api/reports/revenue.js
    const revRes = makeRes();
    await revenueHandler({
      method: 'GET',
      headers: {},
      query: { venue_id: String(VENUE_ID), range: 'custom', start: DATE_KEY, end: DATE_KEY },
    }, revRes);
    expect(revRes.statusCode).toBe(200);
    const rev = revRes.body.data;

    // 4. Close Day & Accounting source — src/lib/commander/dayMoneySummary.js
    const dayMoney = await computeDayMoneySummary(state.sb, VENUE_ID, DATE_KEY, { timeZone: TIME_ZONE, rolloverHour: ROLLOVER_HOUR });

    // 5. Reports Export — pages/api/reports/export.js (JSON + CSV)
    const expJsonRes = makeRes();
    await exportHandler({ method: 'GET', headers: {}, query: { venue_id: String(VENUE_ID), date: DATE_KEY, format: 'json' } }, expJsonRes);
    expect(expJsonRes.statusCode).toBe(200);
    const expJson = expJsonRes.body.data.summary;

    const expCsvRes = makeRes();
    await exportHandler({ method: 'GET', headers: {}, query: { venue_id: String(VENUE_ID), date: DATE_KEY, format: 'csv' } }, expCsvRes);
    expect(expCsvRes.statusCode).toBe(200);

    // 6. Accounting Journal — accountingServer.js + accountingExport.js (QuickBooks + Xero)
    const journal = await buildDayJournal(state.sb, VENUE_ID, DATE_KEY);
    const qbCsv = buildQuickBooksJournalCsv(journal.summary, { date: DATE_KEY, venueName: journal.venueName });
    const xeroCsv = buildXeroJournalCsv(journal.summary, { date: DATE_KEY, venueName: journal.venueName });

    // 7. Weekly Owner Report — pages/api/internal/weekly-owner-report.js (dry run over week 2026-12-07..2026-12-13)
    const payload = JSON.stringify({ dry: true, venue_id: VENUE_ID });
    const ticket = mintRelayTicket(RELAY_SECRET, RELAY_PURPOSE_WEEKLY_REPORT, payload);
    const weeklyRes = makeRes();
    await weeklyOwnerHandler({
      method: 'POST',
      headers: { 'x-relay-ticket': ticket },
      body: { payload },
    }, weeklyRes);
    expect(weeklyRes.statusCode).toBe(200);
    const weeklyRow = weeklyRes.body.results.find((r) => r.venue_id === VENUE_ID);

    // 8. Tournament Payouts & Registration Reports (t-main + t-late)
    const payoutMainRes = makeRes();
    await tournamentPayoutHandler({ method: 'GET', headers: {}, query: { id: 't-main' } }, payoutMainRes);
    expect(payoutMainRes.statusCode).toBe(200);
    const payoutLateRes = makeRes();
    await tournamentPayoutHandler({ method: 'GET', headers: {}, query: { id: 't-late' } }, payoutLateRes);
    expect(payoutLateRes.statusCode).toBe(200);

    const regMainRes = makeRes();
    await tournamentReportsHandler({ method: 'GET', headers: {}, query: { id: 't-main', type: 'registration' } }, regMainRes);
    expect(regMainRes.statusCode).toBe(200);
    const regLateRes = makeRes();
    await tournamentReportsHandler({ method: 'GET', headers: {}, query: { id: 't-late', type: 'registration' } }, regLateRes);
    expect(regLateRes.statusCode).toBe(200);

    // 9. Dealer Toke Pool (GET + POST) on Friday 2026-12-11 w/ rolloverHour=4
    const tokeGetRes = makeRes();
    await tokePoolHandler({ method: 'GET', headers: {}, query: { venue_id: String(VENUE_ID), business_date: DATE_KEY } }, tokeGetRes);
    expect(tokeGetRes.statusCode).toBe(200);
    const tokePostRes = makeRes();
    await tokePoolHandler({
      method: 'POST',
      headers: {},
      body: {
        venue_id: VENUE_ID,
        business_date: DATE_KEY,
        cash_toke_pool: EXPECTED.toke_pool_cash,
        tournament_staff_pool: EXPECTED.toke_pool_tournament,
      },
    }, tokePostRes);
    expect(tokePostRes.statusCode).toBe(200);

    // =========================================================================
    // TIE-OUT ASSERTIONS (EXACT CENT AGREEMENT ACROSS EVERY CONSUMER)
    // =========================================================================

    // A. Time Revenue ($67.50)
    expect(hub.revenue_breakdown.time_revenue).toBe(EXPECTED.time_revenue);
    expect(rev.totals.time_revenue).toBe(EXPECTED.time_revenue);
    expect(dayMoney.revenue.time_revenue).toBe(EXPECTED.time_revenue);
    expect(dayMoney.cage.total_time_sales).toBe(EXPECTED.time_revenue);
    expect(Number(expJson.timeRevenue)).toBe(EXPECTED.time_revenue);
    expect(expCsvRes.rawBody).toContain('Time Sales,$67.50');
    expect(journal.summary.time_revenue).toBe(EXPECTED.time_revenue);
    expect(journal.lines.find((l) => l.account_key === 'timeBillingRevenue').credit).toBe(EXPECTED.time_revenue);

    // B. Membership Revenue ($125.00)
    expect(hub.revenue_breakdown.membership_revenue).toBe(EXPECTED.membership_revenue);
    expect(rev.totals.membership_revenue).toBe(EXPECTED.membership_revenue);
    expect(dayMoney.revenue.membership_revenue).toBe(EXPECTED.membership_revenue);
    expect(dayMoney.cage.total_memberships).toBe(EXPECTED.membership_revenue);
    expect(Number(expJson.membershipRevenue)).toBe(EXPECTED.membership_revenue);
    expect(expCsvRes.rawBody).toContain('Membership Sales,$125.00');
    expect(journal.summary.membership_revenue).toBe(EXPECTED.membership_revenue);
    expect(journal.lines.find((l) => l.account_key === 'membershipRevenue').credit).toBe(EXPECTED.membership_revenue);

    // C. Tournament Fees ($105.00), Prize Pools ($850.00), Payouts ($850.00), Entries (5)
    expect(hub.revenue_breakdown.tournament_fees).toBe(EXPECTED.tournament_fees);
    expect(daily.summary.tournament_fees).toBe(EXPECTED.tournament_fees);
    expect(rev.totals.tournament_fees).toBe(EXPECTED.tournament_fees);
    expect(dayMoney.revenue.tournament_fees).toBe(EXPECTED.tournament_fees);
    expect(journal.summary.tournament_fees).toBe(EXPECTED.tournament_fees);
    expect(journal.lines.find((l) => l.account_key === 'tournamentFeeRevenue').credit).toBe(EXPECTED.tournament_fees);
    expect(payoutMainRes.body.data.house_fees + payoutLateRes.body.data.house_fees).toBe(EXPECTED.tournament_fees);
    expect(regMainRes.body.data.summary.house_fees + regLateRes.body.data.summary.house_fees).toBe(EXPECTED.tournament_fees);

    expect(hub.revenue_breakdown.tournament_prize_pools).toBe(EXPECTED.tournament_prize_pools);
    expect(rev.totals.tournament_prize_pools).toBe(EXPECTED.tournament_prize_pools);
    expect(dayMoney.revenue.tournament_buyins).toBe(EXPECTED.tournament_prize_pools);
    expect(daily.tournaments.reduce((s, t) => s + t.prizepool, 0)).toBe(EXPECTED.tournament_prize_pools);
    expect(payoutMainRes.body.data.prize_pool + payoutLateRes.body.data.prize_pool).toBe(EXPECTED.tournament_prize_pools);
    expect(regMainRes.body.data.summary.prize_pool + regLateRes.body.data.summary.prize_pool).toBe(EXPECTED.tournament_prize_pools);

    const sumPayouts = (res) => res.body.data.payouts.reduce((s, p) => s + (Number(p.payout_amount) || 0), 0);
    expect(sumPayouts(payoutMainRes) + sumPayouts(payoutLateRes)).toBe(EXPECTED.tournament_payouts);

    expect(hub.tournament_entries).toBe(EXPECTED.tournament_entries);
    expect(rev.tournaments.entries).toBe(EXPECTED.tournament_entries);
    expect(dayMoney.revenue.tournament_entries).toBe(EXPECTED.tournament_entries);
    expect(daily.tournaments.reduce((s, t) => s + t.entries, 0)).toBe(EXPECTED.tournament_entries);
    expect(hub.tournaments_run).toBe(EXPECTED.tournaments_run);
    expect(daily.summary.tournaments_run).toBe(EXPECTED.tournaments_run);
    expect(dayMoney.revenue.tournaments_run).toBe(EXPECTED.tournaments_run);

    // D. Total House Revenue ($297.50) across ALL consumers including Weekly Owner Report
    expect(hub.revenue).toBe(EXPECTED.total_revenue);
    expect(rev.totals.total_revenue).toBe(EXPECTED.total_revenue);
    expect(dayMoney.revenue.total_revenue).toBe(EXPECTED.total_revenue);
    expect(journal.lines.find((l) => l.account_key === 'cashClearing').debit).toBe(EXPECTED.total_revenue);
    // Weekly Owner Report must match exact Friday revenue ($297.50) and NEVER leak Monday 04:00:00 AM ($777 + $60)
    expect(weeklyRow.revenue).toBe(EXPECTED.total_revenue);

    // E. Cash Buy-Ins, Cash-Outs, Net Drop & Double-Entry Journal Balance
    expect(dayMoney.cage.buy_ins_only).toBe(EXPECTED.buy_ins_only);
    expect(dayMoney.cage.total_cash_outs).toBe(EXPECTED.total_cash_outs);
    expect(dayMoney.cage.total_buy_ins).toBe(EXPECTED.total_buy_ins);
    expect(dayMoney.cage.net_drop).toBe(EXPECTED.net_drop);
    expect(journal.summary.total_cash_in).toBe(EXPECTED.buy_ins_only);
    expect(journal.summary.total_cash_out).toBe(EXPECTED.total_cash_outs);
    expect(Math.round((journal.summary.total_cash_in - journal.summary.total_cash_out) * 100) / 100).toBe(EXPECTED.net_cash_chips);
    // Double-entry accounting invariant: sum(debits) === sum(credits) to exact cent
    expect(journal.debitCents).toBeGreaterThan(0);
    expect(journal.debitCents).toBe(journal.creditCents);
    expect(journalTotalsCents(journal.lines)).toEqual({ debitCents: journal.debitCents, creditCents: journal.creditCents });
    // QuickBooks & Xero CSV outputs reconcile to exact cent
    const qbDataLines = qbCsv.split('\n').slice(1);
    const qbDebits = Math.round(qbDataLines.reduce((s, r) => s + (Number(r.split(',')[3]) || 0), 0) * 100);
    const qbCredits = Math.round(qbDataLines.reduce((s, r) => s + (Number(r.split(',')[4]) || 0), 0) * 100);
    expect(qbDebits).toBe(journal.debitCents);
    expect(qbCredits).toBe(journal.creditCents);
    const xeroDataLines = xeroCsv.split('\n').slice(1);
    const xeroNetCents = Math.round(xeroDataLines.reduce((s, r) => s + (Number(r.split(',')[5]) || 0), 0) * 100);
    expect(xeroNetCents).toBe(0);

    // F. Comps (Issued $48.75, Voided $12.25, Net $36.50)
    expect(daily.summary.comps_issued).toBe(EXPECTED.comps_issued);
    expect(daily.summary.comps_voided).toBe(EXPECTED.comps_voided);
    expect(daily.summary.comps_net).toBe(EXPECTED.comps_net);
    expect(rev.totals.comps_issued).toBe(EXPECTED.comps_issued);
    expect(rev.totals.comps_voided).toBe(EXPECTED.comps_voided);
    expect(rev.totals.comps_net).toBe(EXPECTED.comps_net);
    expect(dayMoney.revenue.comps_awarded).toBe(EXPECTED.comps_net);
    expect(Number(expJson.totalComps)).toBe(EXPECTED.comps_net);
    expect(expCsvRes.rawBody).toContain('Comps Issued,$36.50');
    expect(journal.summary.comps_redeemed).toBe(EXPECTED.comps_net);
    expect(journal.lines.find((l) => l.account_key === 'compExpense').debit).toBe(EXPECTED.comps_net);

    // G. Dealer Tokes ($433.33) with 01:30 AM CST rollover down included and 04:15 AM CST excluded
    expect(tokeGetRes.body.data.summary.total_cash_downs).toBe(2);
    expect(tokeGetRes.body.data.summary.total_tournament_downs).toBe(1);
    expect(tokeGetRes.body.data.summary.total_downs).toBe(3);
    expect(tokePostRes.body.data.summary.total_pool).toBe(EXPECTED.toke_pool_total);
    expect(tokePostRes.body.data.summary.distributed_total).toBe(EXPECTED.toke_pool_total);
    expect(tokePostRes.body.data.summary.reconciled).toBe(true);
    const adpTotalCents = Math.round(
      tokePostRes.body.data.adp_csv.split('\n').slice(1).reduce((s, r) => s + (Number(r.split(',')[11]) || 0), 0) * 100
    );
    const gustoTotalCents = Math.round(
      tokePostRes.body.data.gusto_csv.split('\n').slice(1).reduce((s, r) => s + (Number(r.split(',')[8]) || 0), 0) * 100
    );
    expect(adpTotalCents).toBe(43333);
    expect(gustoTotalCents).toBe(43333);
  });

  it('weekly owner report equals exact sum of daily business days and never double-counts the exact rollover boundary instant', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T15:00:00.000Z'));
    clearVenueTimeZoneCache();

    process.env.SUPABASE_JWT_SECRET = RELAY_SECRET;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'r4-test-service-key';

    // Includes Thursday ($88) + Friday ($297.50) + Saturday ($44) = $429.50,
    // plus prior-week Sunday ($555) and exact next-week Monday 04:00:00.000 AM CST ($777 + $60 fee).
    state.sb = createMaxRowsSupabase(buildFixtureTables({ includeAdjacentDaysInWeek: true }));

    const win = weeklyReportWindows(
      { timezone: TIME_ZONE, state: 'TX' },
      { business_day_rollover_hour: ROLLOVER_HOUR },
      new Date('2026-12-14T15:00:00.000Z')
    );
    expect(win.current.start).toBe('2026-12-07T10:00:00.000Z');
    expect(win.current.end).toBe('2026-12-14T10:00:00.000Z');
    expect(win.current.endInclusive).toBe('2026-12-14T09:59:59.999Z');

    // Sum individual business days Thu + Fri + Sat through dayMoneySummary
    const [thu, fri, sat] = await Promise.all([
      computeDayMoneySummary(state.sb, VENUE_ID, '2026-12-10', { timeZone: TIME_ZONE, rolloverHour: ROLLOVER_HOUR }),
      computeDayMoneySummary(state.sb, VENUE_ID, '2026-12-11', { timeZone: TIME_ZONE, rolloverHour: ROLLOVER_HOUR }),
      computeDayMoneySummary(state.sb, VENUE_ID, '2026-12-12', { timeZone: TIME_ZONE, rolloverHour: ROLLOVER_HOUR }),
    ]);
    expect(thu.revenue.total_revenue).toBe(88.00);
    expect(fri.revenue.total_revenue).toBe(297.50);
    expect(sat.revenue.total_revenue).toBe(44.00);
    const sumDaysRevenue = Math.round((thu.revenue.total_revenue + fri.revenue.total_revenue + sat.revenue.total_revenue) * 100) / 100;
    expect(sumDaysRevenue).toBe(429.50);

    // Revenue report over the exact week matches the sum of days
    const weekRevRes = makeRes();
    await revenueHandler({
      method: 'GET',
      headers: {},
      query: { venue_id: String(VENUE_ID), range: 'custom', start: '2026-12-07', end: '2026-12-13' },
    }, weekRevRes);
    expect(weekRevRes.statusCode).toBe(200);
    expect(weekRevRes.body.data.totals.total_revenue).toBe(sumDaysRevenue);

    // Weekly Owner Report dry-run matches the exact same $429.50 (never leaking Monday 04:00:00.000 AM CST!)
    const payload = JSON.stringify({ dry: true, venue_id: VENUE_ID });
    const ticket = mintRelayTicket(RELAY_SECRET, RELAY_PURPOSE_WEEKLY_REPORT, payload);
    const weeklyRes = makeRes();
    await weeklyOwnerHandler({
      method: 'POST',
      headers: { 'x-relay-ticket': ticket },
      body: { payload },
    }, weeklyRes);
    expect(weeklyRes.statusCode).toBe(200);
    const weeklyRow = weeklyRes.body.results.find((r) => r.venue_id === VENUE_ID);
    expect(weeklyRow.revenue).toBe(sumDaysRevenue);
  });
});
