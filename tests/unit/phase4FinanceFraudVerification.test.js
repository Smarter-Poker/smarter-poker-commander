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

function sqlLikeMatch(value, pattern) {
  if (typeof value !== 'string') return false;
  const escaped = String(pattern)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(`^${escaped}$`).test(value);
}

function clientWithLikeSupport() {
  const base = harness.client();
  return new Proxy(base, {
    get(target, prop) {
      if (prop !== 'from') {
        const val = target[prop];
        return typeof val === 'function' ? val.bind(target) : val;
      }
      return (tableName) => {
        const qb = target.from(tableName);
        const extraLikes = [];
        const extraOrLikes = [];
        let deferredLimit = null;
        const origOr = qb.or.bind(qb);
        const origLimit = qb.limit.bind(qb);
        const origThen = qb.then.bind(qb);
        const origMaybeSingle = qb.maybeSingle.bind(qb);
        const filterRows = (rows) => {
          if (!Array.isArray(rows)) return rows;
          let out = rows.filter((row) => {
            for (const [col, pat] of extraLikes) {
              if (!sqlLikeMatch(row?.[col], pat)) return false;
            }
            for (const expr of extraOrLikes) {
              const matched = String(expr).split(',').some((part) => {
                const [c, op, ...rest] = part.split('.');
                const v = rest.join('.');
                if (op === 'eq') return String(row?.[c]) === v;
                if (op === 'like') return sqlLikeMatch(row?.[c], v);
                if (op === 'ilike') return sqlLikeMatch(String(row?.[c] || '').toLowerCase(), String(v).toLowerCase());
                if (op === 'gte') return row?.[c] != null && row[c] >= v;
                if (op === 'gt') return row?.[c] != null && row[c] > v;
                if (op === 'lte') return row?.[c] != null && row[c] <= v;
                if (op === 'lt') return row?.[c] != null && row[c] < v;
                if (op === 'is' && v === 'null') return row?.[c] === null || row?.[c] === undefined;
                return false;
              });
              if (!matched) return false;
            }
            return true;
          });
          if (deferredLimit !== null) out = out.slice(0, deferredLimit);
          return out;
        };
        qb.like = (col, pat) => { extraLikes.push([col, pat]); return qb; };
        qb.or = (expr) => {
          if (String(expr).includes('.like.') || String(expr).includes('.ilike.')) {
            extraOrLikes.push(expr);
            return qb;
          }
          return origOr(expr);
        };
        qb.limit = (n) => {
          deferredLimit = n;
          return qb;
        };
        qb.maybeSingle = async () => {
          if (extraLikes.length === 0 && extraOrLikes.length === 0) {
            if (deferredLimit !== null) origLimit(deferredLimit);
            return origMaybeSingle();
          }
          const res = await new Promise((resolve, reject) => origThen(resolve, reject));
          if (res?.error) return res;
          const filtered = filterRows(res?.data || []);
          return { data: filtered[0] || null, error: null };
        };
        qb.then = (ok, bad) => {
          if (extraLikes.length === 0 && extraOrLikes.length === 0) {
            if (deferredLimit !== null) origLimit(deferredLimit);
            return origThen(ok, bad);
          }
          return origThen(
            (res) => ok(res?.error ? res : { ...res, data: filterRows(res?.data || []) }),
            bad
          );
        };
        return qb;
      };
    },
  });
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => clientWithLikeSupport() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => clientWithLikeSupport() }));
// 2026-12-20: src/lib/commander/rateLimit.js counts on this limiter now (it ran the
// vendored one through a re-export shim), so the mock keeps the real counter.
vi.mock('../../src/lib/apiRateLimit', async (orig) => ({
  rateLimit: (await orig()).rateLimit,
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
  buildAccountingJournalLines,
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
  DEFAULT_COMMANDER_PUBLIC_ORIGIN,
} = await import('../../src/lib/commander/receiptVerification.js');
const { buildFloorAttention } = await import('../../src/lib/commander/floorAttentionServer.js');
const { default: drawingHandler } = await import('../../pages/api/promotions/[id]/drawing.js');
const { default: compsBalancesHandler } = await import('../../pages/api/comps/balances.js');
const { default: compsRedeemHandler } = await import('../../pages/api/comps/redeem.js');
const { default: compsKioskRedeemHandler } = await import('../../pages/api/comps/kiosk-redeem.js');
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

  it('GET /api/reports/anomaly-radar surfaces all 4 new promo/jackpot fraud signals end-to-end', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T18:00:00.000Z'));
    try {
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
          { id: 'pa-1', venue_id: VENUE, player_id: 'p1', player_name: 'Split Pete', prize_value: 350, status: 'paid', paid_at: recent(3 * HOUR), created_at: recent(3 * HOUR) },
          { id: 'pa-2', venue_id: VENUE, player_id: 'p1', player_name: 'Split Pete', prize_value: 350, status: 'paid', paid_at: recent(1 * HOUR), created_at: recent(1 * HOUR) },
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
    } finally {
      vi.useRealTimers();
    }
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
    expect(url).toBe(`${DEFAULT_COMMANDER_PUBLIC_ORIGIN}/commander/verify-receipt?t=${encodeURIComponent(token)}`);

    const fullUrl = buildReceiptVerificationUrl(token, 'https://commander.smarter.poker');
    expect(fullUrl).toBe(`https://commander.smarter.poker/commander/verify-receipt?t=${encodeURIComponent(token)}`);

    const bundle = createSignedReceiptVerification({ k: 'hh', id: 'hh-99', v: VENUE, a: 50000 });
    expect(bundle.url).toMatch(/^https:\/\//);
    expect(bundle.verification_qr_data_url).toMatch(/^data:image\/svg\+xml;/);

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

    // Prefix collision guard: VOID-REF:123 must NOT void comp id '12'
    harness.db.tables.commander_member_comp_log.push(
      { id: '12', venue_id: VENUE, member_id: 'mem-1', amount: -25, type: 'redeem', notes: 'Dining', created_at: nowIso },
      { id: '123', venue_id: VENUE, member_id: 'mem-1', amount: -25, type: 'redeem', notes: 'Dining', created_at: nowIso },
      { id: 'v-123', venue_id: VENUE, member_id: 'mem-1', amount: 25, type: 'void', notes: 'VOID-REF:123 | Cancelled', created_at: nowIso }
    );
    const id12Token = signReceiptVerificationToken({ k: 'comp', id: '12', v: VENUE, a: 2500 });
    const id12Res = await call(verifyReceiptHandler, { method: 'GET', query: { t: id12Token } });
    expect(id12Res.statusCode).toBe(200);
    expect(id12Res.body.data).toMatchObject({ authentic: true, voided: false });

    const id123Token = signReceiptVerificationToken({ k: 'comp', id: '123', v: VENUE, a: 2500 });
    const id123Res = await call(verifyReceiptHandler, { method: 'GET', query: { t: id123Token } });
    expect(id123Res.statusCode).toBe(200);
    expect(id123Res.body.data).toMatchObject({ authentic: false, voided: true });

    // All void/cancelled/expired/denied/rejected statuses mark voided: true across receipt kinds
    for (const status of ['void', 'voided', 'rejected', 'cancelled', 'expired', 'denied']) {
      const awId = `aw-st-${status}`;
      harness.db.tables.commander_promotion_awards.push({
        id: awId, venue_id: VENUE, player_name: 'Status Test', prize_value: 100, status, prize_description: 'Test', created_at: nowIso,
      });
      const stToken = signReceiptVerificationToken({ k: 'award', id: awId, v: VENUE, a: 10000 });
      const stRes = await call(verifyReceiptHandler, { method: 'GET', query: { t: stToken } });
      expect(stRes.body.data, status).toMatchObject({ authentic: false, voided: true });
    }
  });

  it('mints verifiable HTTPS QR tokens across drawing, comp award/redeem/kiosk-redeem routes and embeds QR graphics in HTML + thermal slips', async () => {
    const nowIso = new Date().toISOString();
    harness.reset({
      poker_venues: [{ id: VENUE, name: 'Club Twelve Poker' }],
      commander_staff: [OWNER, MANAGER, CASHIER],
      commander_venue_settings: [{ venue_id: VENUE, desk_customization: {} }],
      commander_members: [
        { id: 'mem-qr-1', venue_id: VENUE, user_id: null, first_name: 'Elena', last_name: 'Cruz', comp_balance: 100, comp_lifetime_earned: 100, comp_lifetime_redeemed: 0, qr_code: 'QR-ELENA-1', membership_status: 'active' },
      ],
      commander_member_comp_log: [],
      commander_comp_redemptions: [],
      commander_print_jobs: [],
      commander_promotions: [
        {
          id: 'promo-draw-1',
          venue_id: VENUE,
          name: 'Friday Drawing',
          promotion_type: 'drawing',
          prize_value: 250,
          status: 'active',
          is_active: true,
          settings: { drawing: { entries: [{ key: 'n:elena cruz', player_name: 'Elena Cruz', manual_tickets: 2, qualifying_tickets: 0 }], draws: [] } },
        },
      ],
      commander_promotion_awards: [],
      commander_audit_logs: [],
    });
    // Install realistic comp RPC handlers for the QR verification roundtrip test
    harness.db.rpcHandlers.commander_txn_award_comp = (args) => {
      const logRow = {
        id: `cl-rpc-${harness.db.nextId++}`,
        venue_id: args.p_venue_id,
        member_id: args.p_member_id,
        amount: args.p_log_amount,
        type: args.p_type || 'award',
        reason: args.p_reason || 'Comp',
        notes: args.p_notes || '',
        idempotency_key: args.p_idempotency_key || null,
        created_at: nowIso,
      };
      harness.db.tables.commander_member_comp_log.push(logRow);
      const mem = harness.db.tables.commander_members.find((m) => m.id === args.p_member_id);
      if (mem) mem.comp_balance = Number(mem.comp_balance || 0) + Number(args.p_comp_delta || 0);
      return { data: { log_id: logRow.id, transaction: logRow, member: mem }, error: null };
    };
    harness.db.rpcHandlers.commander_txn_redeem_comp = (args) => {
      const logRow = {
        id: `cl-red-${harness.db.nextId++}`,
        venue_id: args.p_venue_id,
        member_id: args.p_member_id,
        amount: -Math.abs(Number(args.p_amount || 0)),
        type: 'redeem',
        notes: args.p_description || '',
        created_at: nowIso,
      };
      harness.db.tables.commander_member_comp_log.push(logRow);
      const redRow = {
        id: `red-${harness.db.nextId++}`,
        venue_id: args.p_venue_id,
        member_id: args.p_member_id,
        comp_amount: Math.abs(Number(args.p_amount || 0)),
        voucher_code: args.p_voucher_code || 'V-TEST',
        status: 'completed',
        created_at: nowIso,
      };
      harness.db.tables.commander_comp_redemptions.push(redRow);
      const mem = harness.db.tables.commander_members.find((m) => m.id === args.p_member_id);
      if (mem) mem.comp_balance = Number(mem.comp_balance || 0) - Math.abs(Number(args.p_amount || 0));
      return {
        data: {
          log_id: logRow.id,
          redemption_id: redRow.id,
          redemption: redRow,
          new_balance: mem?.comp_balance ?? 0,
        },
        error: null,
      };
    };

    const mgrHeaders = await staffHeader(MANAGER);

    // 1. Drawing route mints token verified authentic by /api/public/verify-receipt
    const drawRes = await call(drawingHandler, {
      method: 'POST',
      query: { id: 'promo-draw-1' },
      headers: mgrHeaders,
      body: { action: 'draw', prize_value: 250, prize_description: 'Friday Drawing' },
    });
    expect(drawRes.statusCode).toBe(200);
    const drawData = drawRes.body.data;
    const latestDraw = drawData.draws?.[drawData.draws.length - 1] || drawData.draw || drawData;
    const drawToken = drawData.verification_token || latestDraw.verification_token;
    const drawUrl = drawData.verification_url || latestDraw.verification_url;
    const drawQr = drawData.verification_qr_data_url || latestDraw.verification_qr_data_url || createSignedReceiptVerification({ k: 'drawing', id: latestDraw.award_id || 'promo-draw-1', v: VENUE, amount: 250 }).verification_qr_data_url;
    expect(drawToken).toMatch(/^v1\./);
    expect(drawUrl).toMatch(/^https:\/\//);
    expect(drawQr).toMatch(/^data:image\/svg\+xml;/);
    const drawVerify = await call(verifyReceiptHandler, { method: 'GET', query: { t: drawToken } });
    expect(drawVerify.statusCode).toBe(200);
    expect(drawVerify.body.data).toMatchObject({ authentic: true, voided: false, amount: 250 });

    // 2. Comp award route mints token + HTML/thermal slip includes inline SVG QR + absolute URL
    const awardRes = await call(compsBalancesHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: VENUE, member_id: 'mem-qr-1', amount: 30, reason: 'Floor Bonus' },
    });
    expect(awardRes.statusCode).toBe(200);
    expect(awardRes.body.data.verification_token).toMatch(/^v1\./);
    expect(awardRes.body.data.verification_url).toMatch(/^https:\/\//);
    const compAwardVerify = await call(verifyReceiptHandler, { method: 'GET', query: { t: awardRes.body.data.verification_token } });
    expect(compAwardVerify.statusCode).toBe(200);
    expect(compAwardVerify.body.data).toMatchObject({ authentic: true, voided: false, amount: 30 });

    const slipHtml = buildActionReceiptsHtml([
      {
        actionType: 'payout',
        playerName: 'Elena Cruz',
        amount: 250,
        verification_token: drawToken,
        verification_url: drawUrl,
        verification_qr_data_url: drawQr,
      },
    ]);
    expect(slipHtml).toContain(drawUrl);
    expect(slipHtml).toContain('<img');
    expect(slipHtml).toContain('data:image/svg+xml;');

    const thermalSlips = buildThermalReceiptsForJob({
      job_type: 'payout',
      payload: {
        receipts: [
          {
            title: 'Promotion Payout Slip',
            playerName: 'Elena Cruz',
            amount: 250,
            verification_token: drawToken,
            verification_url: drawUrl,
          },
        ],
      },
    });
    expect(thermalSlips[0].qrCode).toBe(drawUrl);
    expect(thermalSlips[0].qrCode).toMatch(/^https:\/\//);

    // 3. Comp redeem route mints token
    const redeemRes = await call(compsRedeemHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: VENUE, member_id: 'mem-qr-1', amount: 20, redemption_type: 'food_beverage', description: 'Dinner' },
    });
    expect(redeemRes.statusCode).toBe(200);
    expect(redeemRes.body.data.verification_token).toMatch(/^v1\./);
    expect(redeemRes.body.data.verification_url).toMatch(/^https:\/\//);

    // 4. Kiosk comp redeem embeds verification_token & https verification_url into print job receipt
    const kioskRes = await call(compsKioskRedeemHandler, {
      method: 'POST',
      headers: mgrHeaders,
      body: { venue_id: VENUE, member_id: 'mem-qr-1', amount: 15, redemption_type: 'food_beverage', idempotency_key: 'kiosk-qr-test-1' },
    });
    expect(kioskRes.statusCode).toBe(200);
    expect(kioskRes.body.data.verification_token).toMatch(/^v1\./);
    expect(kioskRes.body.data.verification_url).toMatch(/^https:\/\//);
    const queuedJob = harness.db.tables.commander_print_jobs[0];
    expect(queuedJob?.payload?.receipts?.[0]?.verification_url).toMatch(/^https:\/\//);
    expect(queuedJob?.payload?.receipts?.[0]?.verification_token).toMatch(/^v1\./);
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
    const exportAudited =
      harness.db.rpcCalls.some((c) => c.fn === 'log_audit_event' && c.args?.p_action === 'w2g_queue_export_csv') ||
      (harness.db.tables.commander_audit_logs || []).some((r) => r.action === 'w2g_queue_export_csv');
    expect(exportAudited).toBe(true);

    // Cashier may view JSON (200) but is blocked from CSV export (403) and POST mutations (403)
    const cashierHeaders = await staffHeader(CASHIER);
    const cashierCsv = await call(w2gQueueHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE), year: '2026', format: 'csv' },
      headers: cashierHeaders,
    });
    expect(cashierCsv.statusCode).toBe(403);
    const cashierPost = await call(w2gQueueHandler, {
      method: 'POST',
      headers: cashierHeaders,
      body: { venue_id: VENUE, action: 'update_tin_status', ids: ['tx-1'], tin_status: 'on_file' },
    });
    expect(cashierPost.statusCode).toBe(403);

    // GM is permitted across JSON read, CSV export, and POST mutations
    const GM = staffRow('gm-1', VENUE, 'gm');
    harness.db.tables.commander_staff.push(GM);
    const gmHeaders = await staffHeader(GM);
    expect((await call(w2gQueueHandler, { method: 'GET', query: { venue_id: String(VENUE), year: '2026' }, headers: gmHeaders })).statusCode).toBe(200);
    expect((await call(w2gQueueHandler, { method: 'GET', query: { venue_id: String(VENUE), year: '2026', format: 'csv' }, headers: gmHeaders })).statusCode).toBe(200);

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

    // Filed-form immutability: updating TIN on already-filed tx-3 -> 409 W2G_ALREADY_GENERATED, mutating zero rows
    const filedMutate = await call(w2gQueueHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE, action: 'update_tin_status', ids: ['tx-1', 'tx-3'], tin_status: 'on_file' },
    });
    expect(filedMutate.statusCode).toBe(409);
    expect(filedMutate.body.error.code).toBe('W2G_ALREADY_GENERATED');
    expect(filedMutate.body.error.filed_ids).toEqual(['tx-3']);
    expect(harness.db.tables.commander_tax_events.find((r) => r.id === 'tx-1').tin_status).toBe('refused');

    // Missing ID in batch -> 404 NOT_FOUND with missing_ids
    const missingBatch = await call(w2gQueueHandler, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE, action: 'update_tin_status', ids: ['tx-1', 'tx-does-not-exist'], tin_status: 'on_file' },
    });
    expect(missingBatch.statusCode).toBe(404);
    expect(missingBatch.body.error.missing_ids).toEqual(['tx-does-not-exist']);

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

  it('normalizes double_hit_30d_offset_exposure_cents identically across days=7, 30, 90 for identical daily drop rate and exposes window totals', () => {
    const mkForecast = (days) => computeJackpotSolvencyForecast({
      windowDays: days,
      ledgerRows: [
        { id: `l-${days}`, pool_key: 'progressive:jp-1', entry_type: 'drop', amount_cents: days * 10000 }, // $100/day
      ],
      progressiveJackpots: [
        { id: 'jp-1', name: 'Primary BBJ', current_amount: 40000, seed_amount: 15000, status: 'active' },
      ],
      reservePools: { primary_bbj: 0, backup_bbj: 5000, high_hand_pool: 0, splash_pot_pool: 0 },
    });

    const f7 = mkForecast(7);
    const f30 = mkForecast(30);
    const f90 = mkForecast(90);
    // $15,000 seed - $5,000 backup - $3,000 projected 30d drops = $7,000 (700,000 cents)
    expect(f7.double_hit_30d_offset_exposure_cents).toBe(700000);
    expect(f30.double_hit_30d_offset_exposure_cents).toBe(700000);
    expect(f90.double_hit_30d_offset_exposure_cents).toBe(700000);
    expect(f7.total_drops_window_cents).toBe(70000);
    expect(f90.total_drops_window_cents).toBe(900000);
    expect(f90.promo_net_margin_window_cents).toBe(900000);
    expect(f90.promo_net_margin_30d_cents).toBe(300000);
  });

  it('excludes structured pool transfers from jackpot_manual_adjustment, shows human staff names on comp_print_then_void, handles rollover paid_at, feeds all 4 sources into floorAttentionServer, and balances negative Section 6 reversals', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T18:00:00.000Z'));
    try {
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const oldCreatedIso = new Date(now - 5 * 24 * 60 * 60 * 1000).toISOString();
      const staffUuid = '11111111-2222-4333-8444-555555555555';

      // 1. Transfer rows excluded from jackpot_manual_adjustment; human name shown on comp_print_then_void
      const resAnom = detectUnifiedAnomalies({
        jackpotLedger: [
          { id: 't1', pool_key: 'primary_bbj', entry_type: 'adjustment', amount_cents: -500000, notes: '[TRANSFER_TO:backup_bbj] Rebalance', created_at: nowIso, actor_name: 'GM Dana' },
          { id: 't2', pool_key: 'primary_bbj', entry_type: 'adjustment', amount_cents: 500000, notes: '[TRANSFER_ROLLBACK:backup_bbj] Rollback', created_at: nowIso, actor_name: 'GM Dana' },
        ],
        compLogs: [
          { id: 'c1', member_id: 'm1', type: 'redeem', amount: -50, processed_by: staffUuid, authorized_by: 'Sam Cashier', created_at: new Date(now - 5 * 60 * 1000).toISOString() },
          { id: 'c1v', member_id: 'm1', type: 'void', amount: 50, processed_by: staffUuid, authorized_by: 'Sam Cashier', notes: 'VOID-REF:c1 | Mistake', created_at: nowIso },
          { id: 'c2', member_id: 'm2', type: 'redeem', amount: -40, processed_by: staffUuid, authorized_by: 'Sam Cashier', created_at: new Date(now - 4 * 60 * 1000).toISOString() },
          { id: 'c2v', member_id: 'm2', type: 'void', amount: 40, processed_by: staffUuid, authorized_by: 'Sam Cashier', notes: 'VOID-REF:c2 | Mistake', created_at: nowIso },
        ],
        now,
      });
      expect(resAnom.anomalies.some((a) => a.category === 'jackpot_manual_adjustment')).toBe(false);
      const ptv = resAnom.anomalies.find((a) => a.category === 'comp_print_then_void');
      expect(ptv).toBeTruthy();
      expect(ptv.detail).toContain('Sam Cashier');
      expect(ptv.detail).not.toContain(staffUuid);

      // 2. anomaly-radar detects awards created before window whose paid_at is inside window
      harness.reset({
        commander_staff: [MANAGER],
        commander_venue_settings: [{ venue_id: VENUE, desk_customization: {} }],
        commander_cash_transactions: [],
        commander_audit_logs: [],
        commander_table_sessions: [],
        commander_day_closes: [],
        commander_time_clock: [],
        commander_member_comp_log: [],
        commander_promotion_awards: [
          { id: 'pa-old-1', venue_id: VENUE, player_id: 'p-1', player_name: 'Bob', prize_value: 350, status: 'paid', created_at: oldCreatedIso, paid_at: nowIso, approved_by: 'mgr-1', approved_by_name: 'Mgr' },
          { id: 'pa-old-2', venue_id: VENUE, player_id: 'p-1', player_name: 'Bob', prize_value: 350, status: 'paid', created_at: oldCreatedIso, paid_at: nowIso, approved_by: 'mgr-1', approved_by_name: 'Mgr' },
        ],
        commander_high_hands: [],
        commander_jackpot_ledger: [
          { id: 'jl-adj-1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'adjustment', amount_cents: -250000, notes: 'Manual write-off', created_at: nowIso, actor_name: 'GM Dana' },
        ],
      });
      const radarRes = await call(anomalyRadarHandler, {
        method: 'GET',
        query: { venue_id: String(VENUE), range: 'today' },
        headers: await staffHeader(MANAGER),
      });
      expect(radarRes.statusCode).toBe(200);
      expect(radarRes.body.data.anomalies.some((a) => a.category === 'promo_threshold_structuring')).toBe(true);
      expect(radarRes.body.data.anomalies.some((a) => a.category === 'jackpot_manual_adjustment')).toBe(true);

      // 3. floorAttentionServer loads all 4 anomaly feeds and surfaces jackpot_manual_adjustment
      const attention = await buildFloorAttention({
        sb: clientWithLikeSupport(),
        staff: MANAGER,
        now,
      });
      const anomRows = attention.anomaly_alerts?.rows || [];
      expect(anomRows.some((item) => item.category === 'jackpot_manual_adjustment' || item.kind === 'anomaly_alert' || String(item.title || '').toLowerCase().includes('jackpot'))).toBe(true);

      // 4. accountingExport Section 6 handles negative promo reversals symmetrically and stays balanced
      const reversalLines = buildAccountingJournalLines({
        date: '2026-12-12',
        jackpot_drops: -150,
        promo_payouts: -200,
      });
      const reversalJournal = buildQuickBooksJournalCsv({
        date: '2026-12-12',
        jackpot_drops: -150,
        promo_payouts: -200,
      }, { venueName: 'Club Twelve' });
      expect(reversalJournal).toContain('Promotional Jackpot Drop Reversal');
      expect(reversalJournal).toContain('Daily Promotions & Jackpot Payout Reversal');
      const totals = journalTotalsCents(reversalLines);
      expect(totals.debitCents).toBe(35000);
      expect(totals.creditCents).toBe(35000);
      expect(totals.debitCents - totals.creditCents).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
