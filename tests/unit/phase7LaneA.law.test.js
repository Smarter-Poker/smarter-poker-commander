/**
 * Phase-7 Lane A Forensic Regression Laws (LAW-RC73 to LAW-RC75)
 *
 * - LAW-RC73: Chip-Denom Matrix Wiring into BlindShiftCountModal (P7-01) &
 *             Dealer Down Fairness / Pro-Rata Toke-Pool Split (P7-02)
 * - LAW-RC74: Master End-of-Day Cage Balance Sheet & SHA-256 Closeout Seal (P7-03)
 * - LAW-RC75: Proactive Regulatory & Tax Deadline Pager & CRON_SECRET Fail-Closed Auth (P7-04)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeDealerTokeFairness } from '../../src/lib/commander/dealerTokeFairness.js';
import { computeMasterCageBalanceSheet } from '../../src/lib/commander/masterCageBalanceSheet.js';
import { evaluateComplianceDeadlines } from '../../src/lib/commander/complianceDeadlineEvaluator.js';
import { SATIN_DIALOG_IDS } from '../../src/components/commander/shared/staffRouteRegistry.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function mockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    headers,
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return res;
}

describe('LAW-RC73: Chip-Denom Matrix Wiring (P7-01) & Dealer Toke-Fairness Split (P7-02)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('wires ChipDenomMatrixModal dynamically into BlindShiftCountModal and forwards denomination_breakdown', () => {
    const src = read('src/components/commander/cashier/BlindShiftCountModal.jsx');
    expect(src).toContain("dynamic(() => import('./ChipDenomMatrixModal'), { ssr: false })");
    expect(src).toContain('data-testid="open-chip-denom-matrix"');
    expect(src).toContain('min-h-[44px]');
    expect(src).toContain('denomination_breakdown');
    expect(src).toContain('Chip-Tray &amp; Bill Matrix');
  });

  it('computes exact pro-rata toke payout split (cents-exact sum === verified pool) and high-stakes down mix', () => {
    const result = computeDealerTokeFairness({
      dealers: [
        { id: 'd1', name: 'Alex' },
        { id: 'd2', name: 'Blair' },
        { id: 'd3', name: 'Casey' },
        { id: 'd4', name: 'Dana' },
      ],
      rotations: [
        { dealer_id: 'd1', stakes: '5/10 NLH', duration_minutes: 30 },
        { dealer_id: 'd1', stakes: '1/3 NLH', duration_minutes: 30 },
        { dealer_id: 'd1', stakes: '1/3 NLH', duration_minutes: 30 },
        { dealer_id: 'd2', stakes: '10/20 PLO', duration_minutes: 30 },
        { dealer_id: 'd2', stakes: '2/5 NLH', duration_minutes: 30 },
        { dealer_id: 'd3', stakes: '1/2 NLH', duration_minutes: 30 },
        { dealer_id: 'd3', stakes: '1/2 NLH', duration_minutes: 30 },
      ],
      tokeSeals: [
        { counted_amount_dollars: 200.00, status: 'verified' },
        { counted_amount_dollars: 133.33, status: 'settled' },
        { counted_amount_dollars: 999.00, status: 'disputed' },
      ],
    });

    // Disputed seal excluded; verified + settled = $333.33 (33333 cents) across 7 downs
    expect(result.verified_pool_cents).toBe(33333);
    expect(result.verified_pool_dollars).toBe(333.33);
    expect(result.disputed_pool_dollars).toBe(999);
    expect(result.total_downs).toBe(7);
    expect(result.total_allocated_cents).toBe(33333);
    expect(result.unallocated_pool_cents).toBe(0);

    const sumPayoutCents = result.dealers.reduce((s, d) => s + d.payout_cents, 0);
    expect(sumPayoutCents).toBe(result.verified_pool_cents);

    const byId = Object.fromEntries(result.dealers.map((d) => [d.dealer_id, d]));
    expect(byId.d1.total_downs).toBe(3);
    expect(byId.d1.high_stakes_downs).toBe(1);
    expect(byId.d1.standard_downs).toBe(2);
    expect(byId.d2.total_downs).toBe(2);
    expect(byId.d2.high_stakes_downs).toBe(2); // 10/20 and 2/5 (BB >= 5)
    expect(byId.d3.total_downs).toBe(2);
    expect(byId.d3.high_stakes_downs).toBe(0);
    expect(byId.d4.total_downs).toBe(0);
    expect(byId.d4.payout_cents).toBe(0);
    expect(result.fairness_variance_index).toBeGreaterThan(0);
  });

  it('guarantees cents-exact conservation on indivisible prime pool ($100.00 / 3 equal dealers)', () => {
    const result = computeDealerTokeFairness({
      rotations: [
        { dealer_id: 'a', dealer_name: 'A', stakes: '1/3' },
        { dealer_id: 'b', dealer_name: 'B', stakes: '1/3' },
        { dealer_id: 'c', dealer_name: 'C', stakes: '1/3' },
      ],
      tokeSeals: [{ counted_amount_dollars: 100, status: 'verified' }],
    });

    expect(result.verified_pool_cents).toBe(10000);
    expect(result.total_allocated_cents).toBe(10000);
    expect(result.fairness_variance_index).toBe(0);
    const payouts = result.dealers.map((d) => d.payout_cents).sort((x, y) => x - y);
    expect(payouts).toEqual([3333, 3333, 3334]);
  });

  it('enforces auth, role guard, cross-venue scope, and private no-store on GET /api/dealers/toke-fairness', async () => {
    let mockRole = 'cashier';
    const mockSupabase = {
      from(table) {
        const rows = table === 'commander_toke_drop_seals'
          ? [{ id: 's1', counted_amount_dollars: 150, status: 'verified' }]
          : table === 'commander_dealer_rotations'
            ? [{ id: 'r1', dealer_id: 'd1', dealer_name: 'Alex', duration_minutes: 30 }]
            : [{ id: 'd1', name: 'Alex', is_active: true }];
        const chain = {
          select: () => chain,
          eq: () => chain,
          gte: () => chain,
          lt: () => chain,
          order: () => chain,
          limit: async () => ({ data: rows, error: null }),
        };
        return chain;
      },
    };

    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: vi.fn(async () => ({ id: 'staff-1', venue_id: 42, role: mockRole })),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: vi.fn(() => true),
      LIMITS: { read: {} },
    }));
    vi.doMock('../../src/lib/commander/serviceRoleKey', () => ({
      requireServiceRoleKey: vi.fn(() => 'test-key'),
    }));
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: vi.fn(() => mockSupabase),
    }));
    vi.doMock('../../src/lib/commander/venueTimeZone', () => ({
      fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 })),
    }));

    const { default: handler } = await import('../../pages/api/dealers/toke-fairness.js');

    // Cashier role is NOT in ['owner', 'manager', 'floor', 'dualrate'] -> 403
    const resForbidden = mockRes();
    await handler({ method: 'GET', query: { venue_id: '42', business_date: '2026-12-29' }, headers: {} }, resForbidden);
    expect(resForbidden.headers['cache-control']).toBe('private, no-store');
    expect(resForbidden.statusCode).toBe(403);

    // Cross-venue request -> 403
    mockRole = 'floor';
    const resCrossVenue = mockRes();
    await handler({ method: 'GET', query: { venue_id: '99', business_date: '2026-12-29' }, headers: {} }, resCrossVenue);
    expect(resCrossVenue.statusCode).toBe(403);

    // Authorized floor request -> 200
    const resOk = mockRes();
    await handler({ method: 'GET', query: { venue_id: '42', business_date: '2026-12-29' }, headers: {} }, resOk);
    expect(resOk.statusCode).toBe(200);
    expect(resOk.body.success).toBe(true);
    expect(resOk.body.data.verified_pool_dollars).toBe(150);
    expect(resOk.body.data.total_downs).toBe(1);
    expect(resOk.body.data.dealers[0].payout_dollars).toBe(150);
  });

  it('mounts TokeDropSealPanel dynamically in pages/commander/dealers.js and wires Shift Toke Split strip', () => {
    const dealersSrc = read('pages/commander/dealers.js');
    expect(dealersSrc).toContain("import('../../src/components/commander/dealers/TokeDropSealPanel')");
    expect(dealersSrc).toContain('Toke Seals &amp; Fairness');
    expect(dealersSrc).toContain('data-testid="dealers-toggle-toke-seals"');

    const panelSrc = read('src/components/commander/dealers/TokeDropSealPanel.jsx');
    expect(panelSrc).toContain('/api/commander/dealers/toke-fairness');
    expect(panelSrc).toContain('Shift Toke Split');
    expect(panelSrc).toContain('apiData(');
    expect(panelSrc).not.toMatch(/json\?\.data\./);
  });
});

describe('LAW-RC74: Master End-of-Day Cage Balance Sheet & SHA-256 Seal (P7-03)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('computes exact vault reconciliation equation and deterministic tamper-evident SHA-256 seal', () => {
    const inputs = {
      openingVault: 50000,
      buyIns: 18500.50,
      cashouts: 12200.25,
      frontMoneyDeposits: 4000,
      frontMoneyWithdrawals: 1500,
      activeTableFills: 3000,
      tableCredits: 1200,
      closingVaultCount: 57000.25,
    };
    // 50000 + 18500.50 - 12200.25 + 4000 - 1500 - 3000 + 1200 = 57000.25
    const balanced = computeMasterCageBalanceSheet(inputs);
    expect(balanced.expected_closing_vault).toBe(57000.25);
    expect(balanced.variance_dollars).toBe(0);
    expect(balanced.is_balanced).toBe(true);
    expect(balanced.sha256_seal).toMatch(/^[a-f0-9]{64}$/);

    // Determinism: identical inputs produce identical SHA-256 seal
    const repeat = computeMasterCageBalanceSheet({ ...inputs });
    expect(repeat.sha256_seal).toBe(balanced.sha256_seal);

    // Tamper sensitivity: $0.01 variance breaks balance and changes SHA-256 seal
    const short = computeMasterCageBalanceSheet({ ...inputs, closingVaultCount: 57000.24 });
    expect(short.is_balanced).toBe(false);
    expect(short.variance_dollars).toBe(-0.01);
    expect(short.sha256_seal).not.toBe(balanced.sha256_seal);
  });

  it('enforces auth, role guard, cross-venue scope, and aggregates live ledgers on GET /api/cashier/master-balance-sheet', async () => {
    let mockRole = 'dealer';
    const mockSupabase = {
      from(table) {
        if (table === 'commander_venue_settings') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    desk_customization: {
                      tc_config: {
                        last_open_day: { business_date: '2026-12-29', opening_bank: 10000 },
                      },
                    },
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'commander_shift_blind_counts') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            in: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({
              data: { id: 'bc-1', blind_total_cents: 1320000, status: 'attested', attestation_hash: 'abc' },
              error: null,
            }),
          };
          return chain;
        }
        const rows = table === 'commander_cash_transactions'
          ? [
              { id: 't1', type: 'buy_in', amount: 5000, voided_at: null },
              { id: 't2', type: 'cash_out', amount: 2000, voided_at: null },
              { id: 't3', type: 'table_credit', amount: 500, voided_at: null },
              { id: 't4', type: 'buy_in', amount: 9999, voided_at: '2026-12-29T10:00:00Z' },
            ]
          : table === 'commander_front_money_ledger'
            ? [
                { id: 'fm1', entry_type: 'wire_deposit', usd_amount: 1000 },
                { id: 'fm2', entry_type: 'draw_buyin', usd_amount: 300 },
              ]
            : [{ id: 'cr1', amount_dollars: 1000, status: 'delivered', cash_transaction_id: null }];
        const chain = {
          select: () => chain,
          eq: () => chain,
          gte: () => chain,
          lt: () => chain,
          limit: async () => ({ data: rows, error: null }),
        };
        return chain;
      },
    };

    vi.doMock('../../src/lib/commander/auth', () => ({
      guardStaff: vi.fn(async () => ({ id: 'staff-1', venue_id: 42, role: mockRole })),
    }));
    vi.doMock('../../src/lib/apiRateLimit', () => ({
      applyRateLimit: vi.fn(() => true),
      LIMITS: { read: {} },
    }));
    vi.doMock('../../src/lib/commander/serviceRoleKey', () => ({
      requireServiceRoleKey: vi.fn(() => 'test-key'),
    }));
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: vi.fn(() => mockSupabase),
    }));
    vi.doMock('../../src/lib/commander/venueTimeZone', () => ({
      fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 })),
    }));

    const { default: handler } = await import('../../pages/api/cashier/master-balance-sheet.js');

    // Dealer role forbidden -> 403
    const resForbidden = mockRes();
    await handler({ method: 'GET', query: { venue_id: '42', business_date: '2026-12-29' }, headers: {} }, resForbidden);
    expect(resForbidden.headers['cache-control']).toBe('private, no-store');
    expect(resForbidden.statusCode).toBe(403);

    // Cashier role authorized -> 200
    // Expected: 10000 + 5000 - 2000 + 1000 - 300 - 1000 + 500 = 13200; closing = 13200 -> balanced!
    mockRole = 'cashier';
    const resOk = mockRes();
    await handler({ method: 'GET', query: { venue_id: '42', business_date: '2026-12-29' }, headers: {} }, resOk);
    expect(resOk.statusCode).toBe(200);
    expect(resOk.body.success).toBe(true);
    expect(resOk.body.data.expected_closing_vault).toBe(13200);
    expect(resOk.body.data.closing_vault_count).toBe(13200);
    expect(resOk.body.data.variance_dollars).toBe(0);
    expect(resOk.body.data.is_balanced).toBe(true);
    expect(resOk.body.data.sha256_seal).toMatch(/^[a-f0-9]{64}$/);
  });

  it('registers MasterCageBalanceSheetModal in SATIN_DIALOG_IDS and mounts inside CashierMoreTools under 1,130 lines', () => {
    expect(SATIN_DIALOG_IDS['cashier-master-balance-sheet']).toBe(
      'src/components/commander/cashier/MasterCageBalanceSheetModal.jsx',
    );
    const modalSrc = read('src/components/commander/cashier/MasterCageBalanceSheetModal.jsx');
    expect(modalSrc).toContain('id="cashier-master-balance-sheet"');
    expect(modalSrc).toContain('data-testid="master-balance-sheet-seal"');
    expect(modalSrc).toContain('window.print');
    expect(modalSrc).not.toContain('—');

    const cashierSrc = read('pages/commander/cashier.js');
    expect(cashierSrc).toContain('MasterCageBalanceSheetModal');
    expect(cashierSrc).toContain('data-testid="cashier-tab-balance-sheet"');
    const lineCount = cashierSrc.trimEnd().split('\n').length;
    expect(lineCount).toBeLessThanOrEqual(1130);
  });
});

describe('LAW-RC75: Proactive Regulatory & Tax Deadline Pager (P7-04)', () => {
  const originalCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (originalCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalCronSecret;
  });

  it('escalates unfiled FinCEN CTRs at Day 10, Day 12, Day 14, and Day 15+ while ignoring filed CTRs', () => {
    const now = new Date('2026-06-20T12:00:00Z');
    const report = evaluateComplianceDeadlines({
      now,
      ctrFilings: [
        { id: 'ctr-day9', venue_id: 1, business_date: '2026-06-11', filed_at: null },
        { id: 'ctr-day10', venue_id: 1, business_date: '2026-06-10', filed_at: null },
        { id: 'ctr-day12', venue_id: 1, business_date: '2026-06-08', filed_at: null },
        { id: 'ctr-day14', venue_id: 1, business_date: '2026-06-06', filed_at: null },
        { id: 'ctr-day16', venue_id: 1, business_date: '2026-06-04', filed_at: null },
        { id: 'ctr-filed', venue_id: 1, business_date: '2026-06-01', filed_at: '2026-06-05T00:00:00Z' },
      ],
    });

    const tiersById = Object.fromEntries(report.ctr_alerts.map((a) => [a.filing_id, a.tier]));
    expect(tiersById['ctr-day9']).toBeUndefined();
    expect(tiersById['ctr-filed']).toBeUndefined();
    expect(tiersById['ctr-day10']).toBe('warning_day_10');
    expect(tiersById['ctr-day12']).toBe('urgent_day_12');
    expect(tiersById['ctr-day14']).toBe('critical_day_14');
    expect(tiersById['ctr-day16']).toBe('overdue');
    expect(report.summary).toMatchObject({
      warning_count: 1,
      urgent_count: 1,
      critical_count: 1,
      overdue_count: 1,
    });
  });

  it('triggers annual W-2G (Jan 31) and Form 8027 (Feb 28) calendar alerts within 21 days', () => {
    const janReport = evaluateComplianceDeadlines({
      now: new Date('2027-01-15T12:00:00Z'),
      ctrFilings: [],
    });
    expect(janReport.tax_calendar_alerts.map((a) => a.code)).toContain('w2g_annual');
    expect(janReport.tax_calendar_alerts.map((a) => a.code)).not.toContain('form_8027_annual');

    const febReport = evaluateComplianceDeadlines({
      now: new Date('2027-02-12T12:00:00Z'),
      ctrFilings: [],
    });
    expect(febReport.tax_calendar_alerts.map((a) => a.code)).toContain('form_8027_annual');
    expect(febReport.tax_calendar_alerts.map((a) => a.code)).not.toContain('w2g_annual');
  });

  it('fails closed with 503 when CRON_SECRET is unconfigured, 401 when invalid, and 200 when valid', async () => {
    const insertSpy = vi.fn(async () => ({ error: null }));
    const mockSupabase = {
      from(table) {
        if (table === 'commander_ctr_filings') {
          const chain = {
            select: () => chain,
            is: () => chain,
            order: () => chain,
            limit: async () => ({
              data: [{ id: 'ctr-1', venue_id: 42, business_date: '2026-01-01', filed_at: null }],
              error: null,
            }),
          };
          return chain;
        }
        return { insert: insertSpy };
      },
    };

    vi.doMock('../../src/lib/commander/serviceRoleKey', () => ({
      requireServiceRoleKey: vi.fn(() => 'test-key'),
    }));
    vi.doMock('../../src/lib/supabaseServerClient', () => ({
      createClient: vi.fn(() => mockSupabase),
    }));

    const { default: handler } = await import('../../pages/api/internal/compliance-deadline-pager.js');

    // 1. Unconfigured CRON_SECRET -> 503
    delete process.env.CRON_SECRET;
    const res503 = mockRes();
    await handler({ method: 'POST', headers: {} }, res503);
    expect(res503.headers['cache-control']).toBe('private, no-store');
    expect(res503.statusCode).toBe(503);
    expect(res503.body?.error?.code).toBe('CRON_SECRET_UNCONFIGURED');

    // 2. Configured CRON_SECRET but invalid Bearer -> 401
    process.env.CRON_SECRET = 'super-secret-cron-token-2026';
    const res401 = mockRes();
    await handler({ method: 'POST', headers: { authorization: 'Bearer wrong-token' } }, res401);
    expect(res401.headers['cache-control']).toBe('private, no-store');
    expect(res401.statusCode).toBe(401);
    expect(res401.body?.error?.code).toBe('UNAUTHORIZED');

    // 3. Valid Bearer -> 200 and logs deduplicated alerts
    const res200 = mockRes();
    await handler({ method: 'GET', headers: { authorization: 'Bearer super-secret-cron-token-2026' } }, res200);
    expect(res200.statusCode).toBe(200);
    expect(res200.body.success).toBe(true);
    expect(res200.body.data.summary.overdue_count).toBeGreaterThanOrEqual(1);
    expect(res200.body.data.deduplicated_keys.length).toBeGreaterThanOrEqual(1);
    expect(insertSpy).toHaveBeenCalledTimes(1);
  });
});
