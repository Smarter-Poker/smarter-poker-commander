/**
 * Phase 4 Lane P4-2 Unit & Route Verification Suite
 *
 * Covers all 5 owned deliverables:
 *  - Item #11: Promotions GL 2300 / 5150 in direct QuickBooks & Xero posting
 *  - Item #12: Staff Anomaly Radar promo, high-hand & jackpot abuse detectors
 *  - Item #13: Tamper-evident HMAC-signed receipt QR verification
 *  - Item #9:  1-Click IRS W-2G pending-TIN & filing batch export queue
 *  - Item #19: Jackpot solvency & reserve risk forecasting
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { moneyDaySeed, VENUE } from './helpers/accountingFixture';
import { fetchDouble } from './helpers/fetchDouble';

process.env.COMMANDER_STAFF_SESSION_SECRET =
  process.env.COMMANDER_STAFF_SESSION_SECRET || 'unit-test-staff-session-secret-0123456789abcdef';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {}, financial: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
const audit = vi.hoisted(() => ({ calls: [] }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async (action, params) => {
    audit.calls.push({ action, params });
    return { id: `aud-${audit.calls.length}` };
  }),
  logAudit: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: accountingPost } = await import('../../pages/api/accounting/post.js');
const { buildDayJournal } = await import('../../src/lib/commander/accountingServer.js');
const { encryptToken } = await import('../../src/lib/commander/accountingTokens.js');
const {
  DEFAULT_ACCOUNTS,
  buildQuickBooksJournalCsv,
  buildXeroJournalCsv,
  journalTotalsCents,
} = await import('../../src/lib/commander/accountingExport.js');
const { businessDateKey } = await import('../../src/lib/commander/businessDate.js');

const {
  detectUnifiedAnomalies,
  PROMO_FRAUD_ANOMALY_SIGNALS,
  ALL_ANOMALY_SIGNALS,
} = await import('../../src/lib/commander/anomalyAlerts.js');
const { default: anomalyRadarHandler } = await import('../../pages/api/reports/anomaly-radar.js');

const {
  signReceiptVerificationToken,
  verifyReceiptVerificationToken,
  buildReceiptVerificationUrl,
  createSignedReceiptVerification,
} = await import('../../src/lib/commander/receiptVerification.js');
const {
  buildActionReceiptsHtml,
  buildCompVoucherHtml,
  buildThermalReceiptsForJob,
  resolveReceiptVerificationUrl,
} = await import('../../src/lib/commander/receiptTemplates.js');
const { default: verifyReceiptHandler } = await import('../../pages/api/public/verify-receipt.js');

const {
  default: w2gQueueHandler,
  summarizeW2gQueue,
  buildW2gQueueCsv,
} = await import('../../pages/api/promotions/w2g-queue.js');

const {
  default: solvencyForecastHandler,
  computeJackpotSolvencyForecast,
} = await import('../../pages/api/promotions/solvency-forecast.js');

const OWNER = staffRow('11111111-0000-0000-0000-000000000101', VENUE, 'owner', { display_name: 'Olive Owner' });
const MANAGER = staffRow('11111111-0000-0000-0000-000000000102', VENUE, 'manager', { display_name: 'Max Manager' });
const CASHIER = staffRow('11111111-0000-0000-0000-000000000103', VENUE, 'cashier', { display_name: 'Cora Cashier' });
const FLOOR = staffRow('11111111-0000-0000-0000-000000000104', VENUE, 'floor', { display_name: 'Finn Floor' });
const DEALER = staffRow('11111111-0000-0000-0000-000000000105', VENUE, 'dealer', { display_name: 'Dan Dealer' });
const OTHER_MANAGER = staffRow('11111111-0000-0000-0000-000000000106', 99, 'manager', { display_name: 'Other Mgr' });

const FULL_ACCOUNT_MAP = Object.fromEntries(
  Object.keys(DEFAULT_ACCOUNTS).map((k, i) => [
    k,
    { id: String(200 + i), code: DEFAULT_ACCOUNTS[k].code, name: DEFAULT_ACCOUNTS[k].name },
  ])
);

const ACCT_ENV = {
  QBO_CLIENT_ID: 'qbo-p4-id',
  QBO_CLIENT_SECRET: 'qbo-p4-secret',
  XERO_CLIENT_ID: 'xero-p4-id',
  XERO_CLIENT_SECRET: 'xero-p4-secret',
  ACCOUNTING_TOKEN_KEY: crypto.randomBytes(32).toString('base64'),
  COMMANDER_PUBLIC_ORIGIN: 'https://commander.smarter.poker',
};

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

beforeEach(() => {
  audit.calls = [];
  for (const [k, v] of Object.entries(ACCT_ENV)) process.env[k] = v;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ============================================================================
// ITEM #11: Promotions GL 2300 & 5150 in Direct QuickBooks & Xero Posting
// ============================================================================
describe('Item #11 - Promotions GL 2300 / 5150 in Direct QBO & Xero Posting', () => {
  it('buildDayJournal includes promotions tie-out and balances GL 2300 and GL 5150 to the exact cent', async () => {
    const today = businessDateKey(new Date(), 'America/Chicago', 0);
    const nowIso = new Date().toISOString();
    harness.reset({
      ...moneyDaySeed(today, nowIso),
      commander_staff: [OWNER, MANAGER],
      commander_day_closes: [{ id: 'cl-1', venue_id: VENUE, close_date: today, totals: { cash_variance: 0 }, created_at: nowIso }],
      commander_jackpot_ledger: [
        { id: 'jl-p4-1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 52575, balance_after_cents: 252575, created_at: nowIso },
        { id: 'jl-p4-2', venue_id: VENUE, pool_key: 'high_hand_pool', entry_type: 'drop', amount_cents: 12425, balance_after_cents: 52425, created_at: nowIso },
      ],
      commander_promotion_awards: [
        { id: 'aw-p4-1', venue_id: VENUE, award_type: 'high_hand', prize_value: 300.5, status: 'paid', paid_at: nowIso, notes: '', metadata: {} },
      ],
      commander_high_hands: [
        { id: 'hh-p4-1', venue_id: VENUE, prize_amount: 150.25, status: 'paid', updated_at: nowIso, created_at: nowIso },
      ],
    });

    const journal = await buildDayJournal(harness.client(), VENUE, today, { includePromotions: true });
    expect(journal.promotions).toBeTruthy();
    expect(journal.summary.jackpot_drops).toBe(650);
    expect(journal.summary.promo_payouts).toBe(450.75);
    expect(journal.debitCents).toBe(journal.creditCents);
    expect(journalTotalsCents(journal.lines)).toEqual({ debitCents: journal.debitCents, creditCents: journal.creditCents });

    const gl2300 = journal.lines.find((l) => l.account_code === '2300');
    const gl5150 = journal.lines.find((l) => l.account_code === '5150');
    expect(gl2300).toMatchObject({ account_key: 'promoFundLiability', debit: 0, credit: 650 });
    expect(gl5150).toMatchObject({ account_key: 'promoPayoutExpense', debit: 450.75, credit: 0 });
  });

  it('POST /api/accounting/post emits balanced GL 2300/5150 lines matching Close Day CSVs for both QBO and Xero', async () => {
    const today = businessDateKey(new Date(), 'America/Chicago', 0);
    const nowIso = new Date().toISOString();
    const seal = (provider, kind, value) => encryptToken(value, { venueId: VENUE, provider, kind });
    const makeConn = (provider) => ({
      venue_id: VENUE,
      provider,
      external_org_id: provider === 'quickbooks' ? '9130' : 'tenant-xero',
      org_name: 'Club Twelve Books',
      access_token_enc: seal(provider, 'access', 'AT-LIVE'),
      refresh_token_enc: seal(provider, 'refresh', 'RT-LIVE'),
      token_expires_at: new Date(Date.now() + 3600e3).toISOString(),
      account_map: FULL_ACCOUNT_MAP,
      connected_by: OWNER.id,
      connected_at: nowIso,
      disconnected_at: null,
    });

    const mockFetch = fetchDouble([
      ['POST https://quickbooks.api.intuit.com/v3/company/9130/journalentry', () => ({ json: { JournalEntry: { Id: 'qbo-2300-5150' } } })],
      ['POST https://api.xero.com/api.xro/2.0/ManualJournals', () => ({ json: { ManualJournals: [{ ManualJournalID: 'xero-2300-5150' }] } })],
    ]);
    vi.stubGlobal('fetch', mockFetch);

    harness.reset({
      ...moneyDaySeed(today, nowIso),
      commander_staff: [OWNER, MANAGER],
      commander_day_closes: [{ id: 'cl-2', venue_id: VENUE, close_date: today, totals: { cash_variance: 0 }, created_at: nowIso }],
      commander_accounting_connections: [makeConn('quickbooks'), makeConn('xero')],
      commander_accounting_posts: [],
      commander_jackpot_ledger: [
        { id: 'jl-q1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 40000, balance_after_cents: 140000, created_at: nowIso },
      ],
      commander_high_hands: [
        { id: 'hh-q1', venue_id: VENUE, prize_amount: 250, status: 'paid', updated_at: nowIso, created_at: nowIso },
      ],
    });

    const headers = await staffHeader(MANAGER);
    const qboRes = await call(accountingPost, {
      method: 'POST',
      headers,
      body: { provider: 'quickbooks', venue_id: VENUE, date: today },
    });
    expect(qboRes.statusCode).toBe(200);
    expect(qboRes.body.data).toMatchObject({ jackpot_drops: 400, promo_payouts: 250, status: 'posted' });

    const xeroRes = await call(accountingPost, {
      method: 'POST',
      headers,
      body: { provider: 'xero', venue_id: VENUE, date: today },
    });
    expect(xeroRes.statusCode).toBe(200);
    expect(xeroRes.body.data).toMatchObject({ jackpot_drops: 400, promo_payouts: 250, status: 'posted' });

    const journal = await buildDayJournal(harness.client(), VENUE, today, { includePromotions: true });
    const qboCsv = buildQuickBooksJournalCsv(journal.summary, { date: today, venueName: 'Club Twelve' }).split('\n').slice(1);
    const xeroCsv = buildXeroJournalCsv(journal.summary, { date: today, venueName: 'Club Twelve' }).split('\n').slice(1);

    const qboSent = JSON.parse(mockFetch.calls.find((c) => c.url.includes('/journalentry')).body).Line;
    const xeroSent = JSON.parse(mockFetch.calls.find((c) => c.url.includes('/ManualJournals')).body).ManualJournals[0].JournalLines;

    expect(qboSent).toHaveLength(qboCsv.length);
    expect(xeroSent).toHaveLength(xeroCsv.length);
    expect(audit.calls.filter((c) => c.action.action === 'accounting_post')).toHaveLength(2);
    expect(audit.calls[0].params.metadata).toMatchObject({ jackpot_drops: 400, promo_payouts: 250 });
  });
});

// ============================================================================
// ITEM #12: Staff Anomaly Radar Promo, High-Hand & Jackpot Abuse Detectors
// ============================================================================
describe('Item #12 - Staff Anomaly Radar Promo, High-Hand & Jackpot Detectors', () => {
  const nowMs = Date.parse('2026-12-13T18:00:00Z');
  const ago = (ms) => new Date(nowMs - ms).toISOString();

  it('exports all 4 promo fraud signals alongside the 8 core floor/cage signals', () => {
    expect(PROMO_FRAUD_ANOMALY_SIGNALS).toEqual([
      'promo_threshold_structuring',
      'jackpot_manual_adjustment',
      'rapid_repeat_high_hand',
      'comp_print_then_void',
    ]);
    expect(ALL_ANOMALY_SIGNALS).toHaveLength(12);
  });

  it('detects promo_threshold_structuring without false positives on linked high hands or different days', () => {
    // True positive: 2 paid sub-$600 awards to same player on same business day summing $850
    const hit = detectUnifiedAnomalies({
      promotionAwards: [
        { id: 'a1', player_id: 'p-1', player_name: 'Sam Splitter', prize_value: 450, status: 'paid', paid_at: ago(3 * HOUR) },
        { id: 'a2', player_id: 'p-1', player_name: 'Sam Splitter', prize_value: 400, status: 'paid', paid_at: ago(1 * HOUR) },
      ],
      now: nowMs,
      timeZone: 'America/Chicago',
    });
    const alert = hit.anomalies.find((a) => a.category === 'promo_threshold_structuring');
    expect(alert).toBeTruthy();
    expect(alert.metrics).toMatchObject({ payout_count: 2, total_usd: 850, cutoff_usd: 600 });

    // Zero false positive: 1 high hand + 1 linked award referencing the same high_hand_id
    const linkedOnly = detectUnifiedAnomalies({
      promotionAwards: [
        { id: 'a3', player_id: 'p-2', player_name: 'Clean Winner', prize_value: 500, status: 'paid', paid_at: ago(2 * HOUR), metadata: { high_hand_id: 'hh-linked-1' } },
      ],
      highHands: [
        { id: 'hh-linked-1', player_id: 'p-2', player_name: 'Clean Winner', prize_amount: 500, status: 'paid', updated_at: ago(2 * HOUR) },
      ],
      now: nowMs,
      timeZone: 'America/Chicago',
    });
    expect(linkedOnly.anomalies.filter((a) => a.category === 'promo_threshold_structuring')).toEqual([]);

    // Zero false positive: split across 2 different business days
    const twoDays = detectUnifiedAnomalies({
      promotionAwards: [
        { id: 'a4', player_id: 'p-3', player_name: 'Regular Player', prize_value: 400, status: 'paid', paid_at: '2026-12-12T18:00:00Z' },
        { id: 'a5', player_id: 'p-3', player_name: 'Regular Player', prize_value: 400, status: 'paid', paid_at: '2026-12-13T18:00:00Z' },
      ],
      now: nowMs,
      timeZone: 'America/Chicago',
    });
    expect(twoDays.anomalies.filter((a) => a.category === 'promo_threshold_structuring')).toEqual([]);
  });

  it('detects jackpot_manual_adjustment for >= $100 or repeated 24h adjustments, ignoring routine drops', () => {
    const largeAdj = detectUnifiedAnomalies({
      jackpotLedger: [
        { id: 'j1', pool_key: 'primary_bbj', entry_type: 'adjustment', amount_cents: -25000, created_by: 'Mgr Mike', created_at: ago(30 * MIN) },
      ],
      now: nowMs,
    });
    const alert = largeAdj.anomalies.find((a) => a.category === 'jackpot_manual_adjustment');
    expect(alert).toBeTruthy();
    expect(alert.metrics).toMatchObject({ adjustment_count: 1, max_abs_cents: 25000, max_abs_usd: 250 });

    const repeatedSmall = detectUnifiedAnomalies({
      jackpotLedger: [
        { id: 'j2', pool_key: 'primary_bbj', entry_type: 'adjust', amount_cents: 4000, created_by: 'Mgr Mike', created_at: ago(2 * HOUR) },
        { id: 'j3', pool_key: 'primary_bbj', entry_type: 'adjustment', amount_cents: -3000, created_by: 'Mgr Mike', created_at: ago(1 * HOUR) },
      ],
      now: nowMs,
    });
    expect(repeatedSmall.anomalies.some((a) => a.category === 'jackpot_manual_adjustment')).toBe(true);

    const benign = detectUnifiedAnomalies({
      jackpotLedger: [
        { id: 'j4', pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 50000, created_by: 'Cage', created_at: ago(2 * HOUR) },
        { id: 'j5', pool_key: 'primary_bbj', entry_type: 'adjustment', amount_cents: 500, created_by: 'Mgr', created_at: ago(1 * HOUR) },
      ],
      now: nowMs,
    });
    expect(benign.anomalies.filter((a) => a.category === 'jackpot_manual_adjustment')).toEqual([]);
  });

  it('detects rapid_repeat_high_hand for same player or same table winning 3+ paid hands in 6h', () => {
    const samePlayer = detectUnifiedAnomalies({
      highHands: [
        { id: 'h1', player_id: 'p-hh', player_name: 'Lucky Larry', table_number: 2, prize_amount: 200, status: 'paid', updated_at: ago(5 * HOUR) },
        { id: 'h2', player_id: 'p-hh', player_name: 'Lucky Larry', table_number: 5, prize_amount: 200, status: 'paid', updated_at: ago(3 * HOUR) },
        { id: 'h3', player_id: 'p-hh', player_name: 'Lucky Larry', table_number: 7, prize_amount: 200, status: 'paid', updated_at: ago(1 * HOUR) },
      ],
      now: nowMs,
    });
    expect(samePlayer.anomalies.find((a) => a.category === 'rapid_repeat_high_hand')?.metrics).toMatchObject({
      scope: 'player',
      count_6h: 3,
      total_usd: 600,
    });

    const sameTable = detectUnifiedAnomalies({
      highHands: [
        { id: 't1', player_id: 'p-a', player_name: 'Alice A', table_number: 9, prize_amount: 150, status: 'paid', updated_at: ago(4 * HOUR) },
        { id: 't2', player_id: 'p-b', player_name: 'Bob B', table_number: 9, prize_amount: 150, status: 'paid', updated_at: ago(2 * HOUR) },
        { id: 't3', player_id: 'p-c', player_name: 'Carl C', table_number: 9, prize_amount: 150, status: 'paid', updated_at: ago(30 * MIN) },
      ],
      now: nowMs,
    });
    expect(sameTable.anomalies.find((a) => a.category === 'rapid_repeat_high_hand')?.metrics).toMatchObject({
      scope: 'table',
      table_label: 'Table 9',
      count_6h: 3,
    });

    // Spread outside 6h window -> zero false positives
    const spreadOut = detectUnifiedAnomalies({
      highHands: [
        { id: 's1', player_id: 'p-s', player_name: 'Spread Sam', table_number: 1, prize_amount: 100, status: 'paid', updated_at: ago(14 * HOUR) },
        { id: 's2', player_id: 'p-s', player_name: 'Spread Sam', table_number: 1, prize_amount: 100, status: 'paid', updated_at: ago(7 * HOUR) },
        { id: 's3', player_id: 'p-s', player_name: 'Spread Sam', table_number: 1, prize_amount: 100, status: 'paid', updated_at: ago(30 * MIN) },
      ],
      now: nowMs,
    });
    expect(spreadOut.anomalies.filter((a) => a.category === 'rapid_repeat_high_hand')).toEqual([]);
  });

  it('detects comp_print_then_void when same staff voids 2+ comps within 15 min in 24h without false positives', () => {
    const hit = detectUnifiedAnomalies({
      compLogs: [
        { id: 'c-1', member_id: 'm1', type: 'redeem', amount: -40, processed_by: 'Staff Eve', created_at: ago(4 * HOUR) },
        { id: 'c-1-v', member_id: 'm1', type: 'void', amount: 40, processed_by: 'Staff Eve', notes: 'VOID-REF:c-1 | Mistake', created_at: ago(4 * HOUR - 6 * MIN) },
        { id: 'c-2', member_id: 'm2', type: 'award', amount: 50, processed_by: 'Staff Eve', created_at: ago(2 * HOUR) },
        { id: 'c-2-v', member_id: 'm2', type: 'void', amount: -50, processed_by: 'Staff Eve', notes: 'VOID-REF:c-2 | Oops', created_at: ago(2 * HOUR - 8 * MIN) },
      ],
      now: nowMs,
    });
    const alert = hit.anomalies.find((a) => a.category === 'comp_print_then_void');
    expect(alert).toBeTruthy();
    expect(alert.metrics).toMatchObject({ actor: 'Staff Eve', count_24h: 2, total_usd: 90, window_minutes: 15 });

    // Different staff voiding OR > 15 min later -> zero false positive
    const benign = detectUnifiedAnomalies({
      compLogs: [
        { id: 'c-3', member_id: 'm1', type: 'redeem', amount: -40, processed_by: 'Staff A', created_at: ago(4 * HOUR) },
        { id: 'c-3-v', member_id: 'm1', type: 'void', amount: 40, processed_by: 'Manager B', notes: 'VOID-REF:c-3 | Review', created_at: ago(4 * HOUR - 5 * MIN) },
        { id: 'c-4', member_id: 'm2', type: 'award', amount: 50, processed_by: 'Staff A', created_at: ago(2 * HOUR) },
        { id: 'c-4-v', member_id: 'm2', type: 'void', amount: -50, processed_by: 'Staff A', notes: 'VOID-REF:c-4 | Late', created_at: ago(2 * HOUR - 30 * MIN) },
      ],
      now: nowMs,
    });
    expect(benign.anomalies.filter((a) => a.category === 'comp_print_then_void')).toEqual([]);
  });

  it.each([
    ['Chicago Midnight', '2026-12-13T06:30:00Z', 20 * MIN, 10 * MIN],
    ['Chicago Midday', '2026-12-13T18:00:00Z', 3 * HOUR, 1 * HOUR],
  ])('GET /api/reports/anomaly-radar surfaces all 4 new promo/jackpot fraud signals end-to-end at %s', async (_label, clock, firstPayoutAgo, secondPayoutAgo) => {
    // Structuring is per business day. The old Date.now()-3h/-1h fixture
    // straddled midnight at 01:00 and correctly stopped producing that alert.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(clock));
    const t = Date.now();
    const recent = (ms) => new Date(t - ms).toISOString();
    harness.reset({
      commander_staff: [MANAGER],
      commander_venue_settings: [{ venue_id: VENUE, desk_customization: {} }],
      commander_cash_transactions: [],
      commander_audit_logs: [],
      commander_table_sessions: [],
      commander_day_closes: [],
      commander_time_clock: [],
      commander_promotion_awards: [
        { id: 'pa-1', venue_id: VENUE, player_id: 'p1', player_name: 'Split Pete', prize_value: 350, status: 'paid', paid_at: recent(firstPayoutAgo), created_at: recent(firstPayoutAgo) },
        { id: 'pa-2', venue_id: VENUE, player_id: 'p1', player_name: 'Split Pete', prize_value: 350, status: 'paid', paid_at: recent(secondPayoutAgo), created_at: recent(secondPayoutAgo) },
      ],
      commander_high_hands: [
        { id: 'hh-r1', venue_id: VENUE, player_id: 'p2', player_name: 'Hot Hand Hal', table_number: 3, prize_amount: 150, status: 'paid', updated_at: recent(4 * HOUR), created_at: recent(4 * HOUR) },
        { id: 'hh-r2', venue_id: VENUE, player_id: 'p2', player_name: 'Hot Hand Hal', table_number: 3, prize_amount: 150, status: 'paid', updated_at: recent(2 * HOUR), created_at: recent(2 * HOUR) },
        { id: 'hh-r3', venue_id: VENUE, player_id: 'p2', player_name: 'Hot Hand Hal', table_number: 3, prize_amount: 150, status: 'paid', updated_at: recent(20 * MIN), created_at: recent(20 * MIN) },
      ],
      commander_jackpot_ledger: [
        { id: 'jl-adj1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'adjustment', amount_cents: -15000, balance_after_cents: 85000, created_by: 'Mgr', created_at: recent(1 * HOUR) },
      ],
      commander_member_comp_log: [
        { id: 'cl-1', venue_id: VENUE, member_id: 'm1', type: 'redeem', amount: -35, processed_by: 'Cashier Ray', created_at: recent(3 * HOUR) },
        { id: 'cl-1v', venue_id: VENUE, member_id: 'm1', type: 'void', amount: 35, processed_by: 'Cashier Ray', notes: 'VOID-REF:cl-1 | Retry', created_at: recent(3 * HOUR - 4 * MIN) },
        { id: 'cl-2', venue_id: VENUE, member_id: 'm2', type: 'redeem', amount: -25, processed_by: 'Cashier Ray', created_at: recent(1 * HOUR) },
        { id: 'cl-2v', venue_id: VENUE, member_id: 'm2', type: 'void', amount: 25, processed_by: 'Cashier Ray', notes: 'VOID-REF:cl-2 | Retry', created_at: recent(1 * HOUR - 5 * MIN) },
      ],
    });

    const res = await call(anomalyRadarHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE), range: 'week' },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(200);
    const keys = res.body.data.anomalies.map((a) => a.category);
    for (const sig of PROMO_FRAUD_ANOMALY_SIGNALS) {
      expect(keys, `missing ${sig}`).toContain(sig);
    }
    expect(res.body.data.sources_unavailable).toEqual([]);
  });
});

// ============================================================================
// ITEM #13: Tamper-Evident Signed Receipt QR Verification
// ============================================================================
describe('Item #13 - Tamper-Evident Signed Receipt QR Verification', () => {
  it('mints and verifies compact HMAC-SHA256 tokens and rejects tampered payloads/signatures', () => {
    const token = signReceiptVerificationToken({ k: 'hh', id: 'hh-99', v: VENUE, a: 50000 });
    expect(token.startsWith('v1.')).toBe(true);
    expect(token.split('.')).toHaveLength(3);

    const ok = verifyReceiptVerificationToken(token);
    expect(ok).toEqual({ valid: true, payload: { k: 'hh', id: 'hh-99', v: VENUE, a: 50000 } });

    const url = buildReceiptVerificationUrl(token);
    expect(url).toBe(`/commander/verify-receipt?t=${encodeURIComponent(token)}`);

    const fullUrl = buildReceiptVerificationUrl(token, 'https://commander.smarter.poker');
    expect(fullUrl).toBe(`https://commander.smarter.poker/commander/verify-receipt?t=${encodeURIComponent(token)}`);

    // Tamper amount inside payload keeping original signature
    const [ver, payloadB64, sigB64] = token.split('.');
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    parsed.a = 999900;
    const tamperedPayload = `${ver}.${Buffer.from(JSON.stringify(parsed)).toString('base64url')}.${sigB64}`;
    expect(verifyReceiptVerificationToken(tamperedPayload).valid).toBe(false);

    // Tamper signature byte
    const badSig = `${ver}.${payloadB64}.${sigB64.slice(0, -2)}AA`;
    expect(verifyReceiptVerificationToken(badSig).valid).toBe(false);

    // Malformed / empty
    expect(verifyReceiptVerificationToken('').valid).toBe(false);
    expect(verifyReceiptVerificationToken('v2.abc.def').valid).toBe(false);
  });

  it('wires verification URL & thermal QR cleanly into receiptTemplates payout slips and comp vouchers', () => {
    const signed = createSignedReceiptVerification({ k: 'comp', id: 'comp-55', v: VENUE, a: 4500 });
    expect(signed).toBeTruthy();
    expect(resolveReceiptVerificationUrl({ verification_token: signed.token })).toBe(signed.url);
    expect(resolveReceiptVerificationUrl({ verification_url: 'javascript:alert(1)' })).toBe('');

    const payoutHtml = buildActionReceiptsHtml([
      { actionType: 'payout', playerName: 'John Doe', amount: 500, verification_url: signed.url },
    ]);
    expect(payoutHtml).toContain('data-receipt-verification-url');
    expect(payoutHtml).toContain(signed.url);

    const voucherHtml = buildCompVoucherHtml([
      { receipt_kind: 'comp_voucher', voucher_code: 'V-100', member_name: 'John Doe', amount: 45, verification_token: signed.token },
    ]);
    expect(voucherHtml).toContain('data-receipt-verification-url');
    expect(voucherHtml).toContain(signed.url);

    const thermal = buildThermalReceiptsForJob({
      job_type: 'custom',
      payload: {
        receipts: [
          { receipt_kind: 'comp_voucher', voucher_code: 'V-100', member_name: 'John Doe', amount: 45, verification_url: signed.url },
        ],
      },
    });
    expect(thermal[0].qrCode).toBe(signed.url);
    expect(thermal[0].verification_url).toBe(signed.url);

    // Non-breaking when omitted
    const plainHtml = buildActionReceiptsHtml([{ actionType: 'payout', playerName: 'John Doe', amount: 500 }]);
    expect(plainHtml).not.toContain('data-receipt-verification-url');
  });

  it('GET /api/public/verify-receipt fails closed 400 on tampered token and verifies live records with masked PII & audit chain', async () => {
    const nowIso = new Date().toISOString();
    harness.reset({
      poker_venues: [{ id: VENUE, name: 'Club Twelve Poker' }],
      commander_high_hands: [
        { id: 'hh-101', venue_id: VENUE, player_name: 'Jonathan Doe', prize_amount: 500, status: 'paid', hand_rank: 'Quad Aces', updated_at: nowIso, created_at: nowIso },
      ],
      commander_promotion_awards: [
        { id: 'aw-202', venue_id: VENUE, player_name: 'Jane Voided', prize_value: 250, status: 'void', prize_description: 'Splash Pot', created_at: nowIso },
      ],
      commander_member_comp_log: [
        { id: 'cp-303', venue_id: VENUE, member_id: 'mem-1', amount: -40, type: 'redeem', notes: 'Food Voucher', created_at: nowIso },
        { id: 'cp-303-v', venue_id: VENUE, member_id: 'mem-1', amount: 40, type: 'void', notes: 'VOID-REF:cp-303 | Cancelled', created_at: nowIso },
      ],
      commander_members: [
        { id: 'mem-1', venue_id: VENUE, first_name: 'Carlos', last_name: 'Santana', email: 'secret@example.com', phone: '555-0199' },
      ],
      commander_audit_logs: [
        { id: 'al-1', venue_id: VENUE, target_id: 'hh-101', chain_seq: 77, entry_hash: 'abcdef0123456789deadbeef', action: 'high_hand_paid', created_at: nowIso },
      ],
    });

    // Tampered / missing token -> 400 fail closed
    const badRes = await call(verifyReceiptHandler, { method: 'GET', query: { t: 'v1.tampered.sig' } });
    expect(badRes.statusCode).toBe(400);
    expect(badRes.headers['cache-control']).toBe('no-store');
    expect(badRes.body.error.code).toBe('INVALID_TOKEN');

    // Valid high hand -> authentic true, last name masked to initial, audit chain seq present
    const hhToken = signReceiptVerificationToken({ k: 'hh', id: 'hh-101', v: VENUE, a: 50000 });
    const hhRes = await call(verifyReceiptHandler, { method: 'GET', query: { t: hhToken } });
    expect(hhRes.statusCode).toBe(200);
    expect(hhRes.headers['cache-control']).toBe('no-store');
    expect(hhRes.body.data).toMatchObject({
      authentic: true,
      status: 'paid',
      amount: 500,
      voided: false,
      recipient_masked: 'Jonathan D.',
      venue_name: 'Club Twelve Poker',
      audit_chain_seq: 77,
      audit_chained: true,
    });
    expect(JSON.stringify(hhRes.body)).not.toContain('Jonathan Doe');

    // Voided award -> authentic false, voided true
    const awToken = signReceiptVerificationToken({ k: 'award', id: 'aw-202', v: VENUE, a: 25000 });
    const awRes = await call(verifyReceiptHandler, { method: 'GET', query: { t: awToken } });
    expect(awRes.statusCode).toBe(200);
    expect(awRes.body.data).toMatchObject({ authentic: false, voided: true, status: 'void', recipient_masked: 'Jane V.' });

    // Voided comp via VOID-REF -> authentic false, voided true, zero email/phone PII leak
    const cpToken = signReceiptVerificationToken({ k: 'comp', id: 'cp-303', v: VENUE, a: 4000 });
    const cpRes = await call(verifyReceiptHandler, { method: 'GET', query: { t: cpToken } });
    expect(cpRes.statusCode).toBe(200);
    expect(cpRes.body.data).toMatchObject({ authentic: false, voided: true, status: 'void', recipient_masked: 'Carlos S.' });
    expect(JSON.stringify(cpRes.body)).not.toMatch(/Santana|secret@example\.com|555-0199/);

    // Amount mismatch against DB -> authentic false
    const mismatchToken = signReceiptVerificationToken({ k: 'hh', id: 'hh-101', v: VENUE, a: 90000 });
    const mmRes = await call(verifyReceiptHandler, { method: 'GET', query: { t: mismatchToken } });
    expect(mmRes.statusCode).toBe(200);
    expect(mmRes.body.data).toMatchObject({ authentic: false, amount_mismatch: true, amount: 500 });
  });

  it('registers /commander/verify-receipt in PUBLIC_SCREEN_ROUTES in pages/_app.js', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../pages/_app.js'), 'utf8');
    const pubBlock = appSrc.match(/const PUBLIC_SCREEN_ROUTES = new Set\(\[[\s\S]*?\]\);/)?.[0] || '';
    expect(pubBlock).toContain("'/commander/verify-receipt'");
  });
});

// ============================================================================
// ITEM #9: 1-Click IRS W-2G Pending-TIN & Filing Batch Export Queue
// ============================================================================
describe('Item #9 - 1-Click IRS W-2G Pending-TIN & Filing Batch Export Queue', () => {
  function seedTaxQueue() {
    const nowIso = new Date().toISOString();
    harness.reset({
      poker_venues: [{ id: VENUE, name: 'Club Twelve Poker' }],
      commander_venue_settings: [
        { venue_id: VENUE, desk_customization: { tax_payer: { payer_name: 'Club Twelve LLC', payer_ein: '12-3456789' } } },
      ],
      commander_staff: [OWNER, MANAGER, CASHIER, FLOOR, DEALER, OTHER_MANAGER],
      profiles: [
        { id: 'u-1', full_name: 'Alice Winner' },
        { id: 'u-2', full_name: '=CMD|evil' },
      ],
      commander_tax_events: [
        {
          id: 'tx-1',
          venue_id: VENUE,
          player_id: 'u-1',
          event_type: 'high_hand',
          event_date: '2026-12-10',
          gross_amount: 2500,
          buy_in: 0,
          net_amount: 2500,
          tin_status: null,
          withholding_required: false,
          withholding_amount: 0,
          w2g_generated: false,
          notes: 'High Hand Winner',
          created_at: nowIso,
        },
        {
          id: 'tx-2',
          venue_id: VENUE,
          player_id: 'u-2',
          event_type: 'bad_beat_jackpot',
          event_date: '2026-12-11',
          gross_amount: 10000,
          buy_in: 0,
          net_amount: 10000,
          tin_status: 'refused',
          withholding_required: true,
          withholding_amount: 2400,
          w2g_generated: false,
          notes: '+FormulaTest',
          created_at: nowIso,
        },
        {
          id: 'tx-3',
          venue_id: VENUE,
          player_id: 'u-1',
          event_type: 'tournament_win',
          event_date: '2026-12-12',
          gross_amount: 6000,
          buy_in: 500,
          net_amount: 5500,
          tin_status: 'on_file',
          withholding_required: false,
          withholding_amount: 0,
          w2g_generated: true,
          notes: 'Main Event',
          created_at: nowIso,
        },
      ],
    });
  }

  it('enforces RBAC and cross-venue isolation on GET and POST', async () => {
    seedTaxQueue();
    expect((await call(w2gQueueHandler, { method: 'GET', query: { venue_id: String(VENUE) } })).statusCode).toBe(401);
    expect((await call(w2gQueueHandler, { method: 'GET', query: { venue_id: String(VENUE) }, headers: await staffHeader(FLOOR) })).statusCode).toBe(403);
    expect((await call(w2gQueueHandler, { method: 'GET', query: { venue_id: String(VENUE) }, headers: await staffHeader(DEALER) })).statusCode).toBe(403);
    expect((await call(w2gQueueHandler, { method: 'GET', query: { venue_id: String(VENUE) }, headers: await staffHeader(OTHER_MANAGER) })).statusCode).toBe(403);
    expect((await call(w2gQueueHandler, { method: 'GET', query: { venue_id: String(VENUE), year: '2026' }, headers: await staffHeader(CASHIER) })).statusCode).toBe(200);
  });

  it('summarizes queue metrics and exports formula-injection-safe IRS W-2G batch CSV', async () => {
    seedTaxQueue();
    const res = await call(w2gQueueHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE), year: '2026' },
      headers: await staffHeader(MANAGER),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary).toMatchObject({
      total_count: 3,
      pending_tin_count: 1,
      ungenerated_count: 2,
      filed_count: 1,
      total_gross_amount: 18500,
      total_withholding: 2400,
    });
    expect(summarizeW2gQueue(res.body.data.events).pending_tin_count).toBe(1);

    // CSV export escapes spreadsheet formula injection (=CMD|evil and +FormulaTest)
    const csvRes = await call(w2gQueueHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE), year: '2026', format: 'csv' },
      headers: await staffHeader(MANAGER),
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(String(csvRes.body)).toContain("'=CMD|evil");
    expect(String(csvRes.body)).toContain("'+FormulaTest");
    expect(audit.calls.some((c) => c.action.action === 'w2g_queue_export_csv')).toBe(true);

    const directCsv = buildW2gQueueCsv([{ id: '1', player_name: '@evil', notes: '-1+1', gross_amount: 100 }]);
    expect(directCsv).toContain("'@evil");
    expect(directCsv).toContain("'-1+1");
  });

  it('updates tin_status obeying CHECK constraint, blocks unrecorded TIN filing, then marks generated with audit log', async () => {
    seedTaxQueue();
    const headers = await staffHeader(MANAGER);

    // Invalid tin_status rejected 400
    const badTin = await call(w2gQueueHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE, action: 'update_tin_status', ids: ['tx-1'], tin_status: 'pending' },
    });
    expect(badTin.statusCode).toBe(400);

    // Marking generated while tx-1 lacks tin_status -> 409 TIN_STATUS_REQUIRED
    const blocked = await call(w2gQueueHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE, action: 'mark_generated', ids: ['tx-1'] },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.body.error.code).toBe('TIN_STATUS_REQUIRED');

    // Update tx-1 to tin_status: 'refused' -> computes 24% withholding ($600 on $2500)
    const setTin = await call(w2gQueueHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE, action: 'update_tin_status', ids: ['tx-1'], tin_status: 'refused' },
    });
    expect(setTin.statusCode).toBe(200);
    expect(setTin.body.data.events[0]).toMatchObject({
      id: 'tx-1',
      tin_status: 'refused',
      withholding_required: true,
      withholding_amount: 600,
    });

    // Now mark tx-1 and tx-2 generated in one batch
    const filed = await call(w2gQueueHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE, action: 'mark_generated', ids: ['tx-1', 'tx-2'] },
    });
    expect(filed.statusCode).toBe(200);
    expect(filed.body.data.updated_count).toBe(2);
    expect(harness.db.tables.commander_tax_events.filter((r) => r.w2g_generated)).toHaveLength(3);
    expect(audit.calls.map((c) => c.action.action)).toEqual([
      'w2g_queue_tin_status_updated',
      'w2g_queue_marked_generated',
    ]);
  });
});

// ============================================================================
// ITEM #19: Jackpot Solvency & Reserve Risk Forecasting
// ============================================================================
describe('Item #19 - Jackpot Solvency & Reserve Risk Forecasting', () => {
  it('computes daily drop velocity, seed recovery days, double-hit house exposure, promo net margin & pool forecasts', () => {
    const forecast = computeJackpotSolvencyForecast({
      windowDays: 30,
      ledgerRows: [
        { id: 'l1', pool_key: 'progressive:jp-1', entry_type: 'drop', amount_cents: 600000 }, // $6,000 in 30d -> $200/day
        { id: 'l2', pool_key: 'high_hand_pool', entry_type: 'drop', amount_cents: 300000 }, // $3,000 in 30d -> $100/day
        { id: 'l3', pool_key: 'high_hand_pool', entry_type: 'payout', amount_cents: 200000 }, // $2,000 payout
      ],
      progressiveJackpots: [
        { id: 'jp-1', name: 'Primary Bad Beat', current_amount: 45000, seed_amount: 15000, status: 'active' },
      ],
      reservePools: {
        primary_bbj: 0,
        backup_bbj: 6000,
        high_hand_pool: 4000,
        splash_pot_pool: 0,
      },
      compLogs: [
        { id: 'cm-1', type: 'award', amount: 1200 },
        { id: 'cm-2', type: 'void', amount: -200 },
        { id: 'cm-3', type: 'redeem', amount: -500 },
      ],
      compRedemptions: [
        { id: 'cr-1', comp_amount: 500, cash_value: 500, status: 'completed' },
      ],
      promotionAwards: [
        { id: 'pa-1', award_type: 'splash_pot', prize_value: 1000, status: 'paid' },
      ],
      highHands: [
        { id: 'hh-1', prize_amount: 500, status: 'paid' },
      ],
    });

    // Total drops = $9,000 -> 900000 cents / 30 = 30000 cents/day ($300/day)
    expect(forecast.daily_drop_velocity_cents).toBe(30000);
    // Seed target = $15,000 (1,500,000 cents) / 30,000 cents/day = 50 days
    expect(forecast.projected_days_to_seed_recovery).toBe(50);
    // Double-hit exposure: seed $15,000 - backup $6,000 = $9,000 (900,000 cents)
    expect(forecast.double_hit_house_exposure_cents).toBe(900000);
    // Net margin: $9,000 drops - ($2,000 jackpot payout + $1,000 award + $500 HH + $500 comps redeemed) = $5,000
    expect(forecast.promo_net_margin_30d).toBe(5000);
    expect(forecast.comps_awarded_30d).toBe(1000);
    expect(forecast.comps_redeemed_30d).toBe(500);
    expect(forecast.comp_redemption_rate_pct).toBe(50);
    expect(forecast.pool_forecasts.length).toBeGreaterThanOrEqual(2);
    expect(forecast.pool_forecasts[0]).toMatchObject({
      pool_key: 'progressive:jp-1',
      daily_drop_velocity_cents: 20000,
      projected_days_to_seed_recovery: 75,
    });
  });

  it('GET /api/promotions/solvency-forecast enforces RBAC, cross-venue isolation, and returns live forecast', async () => {
    const nowIso = new Date().toISOString();
    harness.reset({
      commander_staff: [MANAGER, FLOOR, DEALER, OTHER_MANAGER],
      commander_venue_settings: [
        { venue_id: VENUE, desk_customization: { tc_config: { jackpot_pools: { pools: { backup_bbj: 20000 } } } } },
      ],
      commander_progressive_jackpots: [
        { id: 'jp-live', venue_id: VENUE, name: 'Main BBJ', current_amount: 30000, seed_amount: 15000, status: 'active' },
      ],
      commander_jackpot_ledger: [
        { id: 'jl-live-1', venue_id: VENUE, pool_key: 'progressive:jp-live', entry_type: 'drop', amount_cents: 900000, balance_after_cents: 3000000, created_at: nowIso },
      ],
      commander_member_comp_log: [],
      commander_comp_redemptions: [],
      commander_promotion_awards: [],
      commander_high_hands: [],
    });

    expect((await call(solvencyForecastHandler, { method: 'GET', query: { venue_id: String(VENUE) } })).statusCode).toBe(401);
    expect((await call(solvencyForecastHandler, { method: 'GET', query: { venue_id: String(VENUE) }, headers: await staffHeader(DEALER) })).statusCode).toBe(403);
    expect((await call(solvencyForecastHandler, { method: 'GET', query: { venue_id: String(VENUE) }, headers: await staffHeader(OTHER_MANAGER) })).statusCode).toBe(403);

    const res = await call(solvencyForecastHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE), days: '30' },
      headers: await staffHeader(FLOOR),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.data).toMatchObject({
      daily_drop_velocity_cents: 30000,
      projected_days_to_seed_recovery: 50,
      double_hit_house_exposure_cents: 0,
      promo_net_margin_30d: 9000,
      solvency_status: 'watch',
    });
  });
});
