/**
 * Phase 8 Lane A Forensic Root-Cause & Regression Law Suite (`P8-01` .. `P8-05`)
 *
 * Covers:
 *   - P8-01: `pages/api/tax/iris-export.js` cumulative calendar-year `1099-MISC`
 *            (`aggregateVenuePromo1099Misc` + standalone fallback) & fail-closed
 *            `500 AUDIT_LOG_FAILED` before releasing decrypted TIN XML, plus
 *            `IrsFilingAnd8027Panel.jsx` mounted on `pages/commander/reports/tax-compliance.js`.
 *   - P8-02: `UnclaimedEscrowPanel.jsx` + dynamic on-demand mounts of `ChipRunnerPanel`,
 *            `FrontMoneyPanel`, `EmergencyPaperSheet`, and `UnclaimedEscrowPanel` on
 *            `pages/commander/cashier.js` & `pages/commander/td/[tournamentId]/payouts.js`.
 *   - P8-03: Balanced double-entry QuickBooks / Xero GL journal builder
 *            (`src/lib/commander/accountingJournalBuilder.js` + `pages/api/exports/accounting-journal.js`)
 *            with integer-cent conservation, `csvSafeCell` formula-injection defense,
 *            schema-manifest compliance, and UI wiring on `daily-summary.js` & `exports.js`.
 *   - P8-04: `readAllPages` anti-truncation upgrade eliminating all `.limit(>= 500)`
 *            calls across all 12 compliance, payroll, revenue & cashier routes.
 *   - P8-05: `// @ts-check` across >= 25 financial/tax/cage/payout API routes (zero
 *            `@ts-ignore` / `@ts-nocheck`) + `docs/phase8-es-lane-a.json` Spanish coverage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake.js';
import { encryptTinV1 } from '../../src/lib/commander/tinCrypto.js';
import {
  GL_CHART_OF_ACCOUNTS,
  buildBalancedAccountingJournal,
  formatQuickBooksJournalCsv,
  formatXeroJournalCsv,
} from '../../src/lib/commander/accountingJournalBuilder.js';
import { scanApiHygieneFile } from '../../scripts/scan-api-hygiene.mjs';
import { missingSpanish } from '../../scripts/staff-spanish-coverage.mjs';

const ROOT = process.cwd();
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const BANNED_BABY_BLUE_RE = /#(?:1981EC|00D4FF|38BDF8|60A5FA|3B82F6)\b/i;
const FORBIDDEN_DASH_RE = /[\u2013\u2014]/;

const mockState = vi.hoisted(() => ({
  sb: null,
  staff: null,
  approverStaff: null,
  auditImpl: null,
  reportedErrors: [],
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => mockState.sb,
}));

vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'test-service-role-key',
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn((err) => {
    mockState.reportedErrors.push(err);
  }),
}));

vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async (entry) => {
    if (typeof mockState.auditImpl === 'function') {
      return mockState.auditImpl(entry);
    }
    return { ok: true };
  }),
  logAction: vi.fn(async () => ({ ok: true })),
  AuditActions: {},
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Unauthorized' } });
      return null;
    }
    return mockState.staff;
  },
  guardManager: async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Unauthorized' } });
      return null;
    }
    return mockState.staff;
  },
  verifyStaffSession: async (fakeReq) => {
    const token = fakeReq?.headers?.['x-staff-session'];
    if (token === 'valid-second-manager' && mockState.approverStaff) {
      return { staff: mockState.approverStaff };
    }
    return { staff: null };
  },
}));

function createMockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    headersSent: false,
    body: null,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
    send(payload) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
  };
}

const SAVED_ENV = { ...process.env };

beforeEach(() => {
  process.env.ACCOUNTING_TOKEN_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  mockState.staff = {
    id: 'staff-mgr-1',
    user_id: 'user-mgr-1',
    venue_id: 101,
    role: 'manager',
    display_name: 'Primary Manager',
    is_active: true,
  };
  mockState.approverStaff = {
    id: 'staff-mgr-2',
    user_id: 'user-mgr-2',
    venue_id: 101,
    role: 'owner',
    display_name: 'Second Owner Approver',
    is_active: true,
  };
  mockState.auditImpl = null;
  mockState.reportedErrors = [];
  mockState.sb = createMaxRowsSupabase({});
});

afterEach(() => {
  process.env = { ...SAVED_ENV };
});

describe('P8-01: IRS IRIS 1099-MISC Cumulative Aggregator, Fail-Closed Audit & Form 8027 UI Panel', () => {
  it('aggregates split calendar-year promotional payouts (3 x $250 = $750 >= $600) across live promo sources and decrypts stored W-9 v1: TIN', async () => {
    const encryptedTin = encryptTinV1('123-45-6789', { venueId: '101' });

    mockState.sb = createMaxRowsSupabase({
      poker_venues: [
        { id: 101, name: 'Austin Cobalt Card House', address: '100 Congress Ave', city: 'Austin', state: 'TX', zip: '78701' },
      ],
      commander_venue_settings: [
        { venue_id: 101, desk_customization: { ein: '74-1234567', tcc: 'DG777' } },
      ],
      commander_members: [
        { id: 'mem-split-1', venue_id: 101, user_id: 'usr-split-1', first_name: 'Carlos', last_name: 'SplitWinner', member_number: '10045' },
        { id: 'mem-sub-2', venue_id: 101, user_id: 'usr-sub-2', first_name: 'Below', last_name: 'Threshold', member_number: '10046' },
      ],
      // 3 x $250 paid promotion awards = $750.00 YTD (each individual row < $600, cumulative >= $600!)
      commander_promotion_awards: [
        { id: 'aw-1', venue_id: 101, player_id: 'usr-split-1', player_name: 'Carlos SplitWinner', award_type: 'high_hand', prize_value: 250, status: 'paid', paid_at: '2026-03-10T18:00:00Z', metadata: { member_id: 'mem-split-1' } },
        { id: 'aw-2', venue_id: 101, player_id: 'usr-split-1', player_name: 'Carlos SplitWinner', award_type: 'splash_pot', prize_value: 250, status: 'paid', paid_at: '2026-06-15T18:00:00Z', metadata: { member_id: 'mem-split-1' } },
        { id: 'aw-3', venue_id: 101, player_id: 'usr-split-1', player_name: 'Carlos SplitWinner', award_type: 'drawing', prize_value: 250, status: 'paid', paid_at: '2026-09-20T18:00:00Z', metadata: { member_id: 'mem-split-1' } },
        { id: 'aw-4', venue_id: 101, player_id: 'usr-sub-2', player_name: 'Below Threshold', award_type: 'high_hand', prize_value: 500, status: 'paid', paid_at: '2026-10-01T18:00:00Z', metadata: { member_id: 'mem-sub-2' } },
      ],
      // Plus a $150 paid high-hand row in commander_high_hands -> brings Carlos to $900.00 YTD!
      commander_high_hands: [
        { id: 'hh-9', venue_id: 101, player_id: 'usr-split-1', player_name: 'Carlos SplitWinner', prize_amount: 150, status: 'paid', verified_at: '2026-11-05T20:00:00Z', notes: '[PAID $150]' },
      ],
      // Stored W-9 attestation row with gross_amount: 0 (as written by POST /api/commander/tax/w9-tin)
      commander_tax_events: [
        {
          id: 'w9-row-1',
          venue_id: 101,
          member_id: 'mem-split-1',
          player_id: 'usr-split-1',
          event_type: 'promotion',
          event_date: '2026-01-01',
          gross_amount: 0,
          tin_status: 'on_file',
          tin_status_at: '2026-03-10T17:55:00Z',
          tin_last4: '6789',
          tin_ciphertext_v1: encryptedTin,
          notes: '[W9_TIN_ATTESTATION] [Player: Carlos SplitWinner] Encrypted W-9 On File',
        },
      ],
    });

    const { default: irisHandler } = await import('../../pages/api/tax/iris-export.js');
    const res = createMockRes();
    await irisHandler(
      {
        method: 'POST',
        headers: { 'x-second-staff-session': 'valid-second-manager' },
        body: { venue_id: 101, year: 2026, form_type: '1099-MISC', format: 'json' },
      },
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.record_count).toBe(1);
    expect(res.body.data.xml).toContain('<FormTypeCd>1099-MISC</FormTypeCd>');
    expect(res.body.data.xml).toContain('<TIN>123456789</TIN>');
    expect(res.body.data.xml).toContain('<PersonFullNm>Carlos SplitWinner</PersonFullNm>');
    expect(res.body.data.xml).toContain('<OtherIncomeAmt>900.00</OtherIncomeAmt>');
    expect(res.body.data.xml).not.toContain('Below Threshold');
  });

  it('retains standalone commander_tax_events promo fallback (including cumulative split standalone rows)', async () => {
    const encryptedTin = encryptTinV1('987-65-4321', { venueId: '101' });
    mockState.sb = createMaxRowsSupabase({
      poker_venues: [{ id: 101, name: 'Austin Card House', state: 'TX' }],
      commander_venue_settings: [{ venue_id: 101, desk_customization: {} }],
      commander_tax_events: [
        {
          id: 'ste-1',
          venue_id: 101,
          member_id: 'mem-standalone',
          event_type: 'high_hand',
          event_date: '2026-04-01',
          gross_amount: 325,
          tin_status: 'on_file',
          tin_ciphertext_v1: encryptedTin,
          notes: '[Player: Standalone Winner]',
        },
        {
          id: 'ste-2',
          venue_id: 101,
          member_id: 'mem-standalone',
          event_type: 'freeroll',
          event_date: '2026-08-01',
          gross_amount: 350,
          tin_status: 'on_file',
          tin_ciphertext_v1: encryptedTin,
          notes: '[Player: Standalone Winner]',
        },
      ],
    });

    const { default: irisHandler } = await import('../../pages/api/tax/iris-export.js');
    const res = createMockRes();
    await irisHandler(
      {
        method: 'POST',
        headers: { 'x-second-staff-session': 'valid-second-manager' },
        body: { venue_id: 101, year: 2026, form_type: '1099-MISC', format: 'json' },
      },
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.data.record_count).toBe(1);
    expect(res.body.data.xml).toContain('<TIN>987654321</TIN>');
    expect(res.body.data.xml).toContain('<OtherIncomeAmt>675.00</OtherIncomeAmt>');
  });

  it('fails closed with 503 TIN_DECRYPT_FAILED on tampered tin_ciphertext_v1 and 500 AUDIT_LOG_FAILED when logAudit throws or returns { ok: false }', async () => {
    const validCipher = encryptTinV1('555-44-3333', { venueId: '101' });
    const { default: irisHandler } = await import('../../pages/api/tax/iris-export.js');

    // 1. Tampered v1: envelope -> 503 TIN_DECRYPT_FAILED
    mockState.sb = createMaxRowsSupabase({
      poker_venues: [{ id: 101, name: 'Club', state: 'TX' }],
      commander_venue_settings: [{ venue_id: 101, desk_customization: {} }],
      commander_tax_events: [
        {
          id: 'bad-tin-1',
          venue_id: 101,
          event_type: 'tournament_win',
          event_date: '2026-07-04',
          gross_amount: 8000,
          net_amount: 7500,
          tin_status: 'on_file',
          tin_ciphertext_v1: 'v1:aaaa.bbbb.cccc',
          notes: '[Player: Corrupt Envelope]',
        },
      ],
    });
    const badTinRes = createMockRes();
    await irisHandler(
      {
        method: 'POST',
        headers: { 'x-second-staff-session': 'valid-second-manager' },
        body: { venue_id: 101, year: 2026, form_type: 'W-2G' },
      },
      badTinRes,
    );
    expect(badTinRes.statusCode).toBe(503);
    expect(badTinRes.body.code).toBe('TIN_DECRYPT_FAILED');

    // 2. Valid TIN decrypted, but logAudit throws -> 500 AUDIT_LOG_FAILED (zero TIN leakage!)
    mockState.sb = createMaxRowsSupabase({
      poker_venues: [{ id: 101, name: 'Club', state: 'TX' }],
      commander_venue_settings: [{ venue_id: 101, desk_customization: {} }],
      commander_tax_events: [
        {
          id: 'w2g-ok-1',
          venue_id: 101,
          event_type: 'tournament_win',
          event_date: '2026-07-04',
          gross_amount: 8000,
          net_amount: 7500,
          tin_status: 'on_file',
          tin_ciphertext_v1: validCipher,
          notes: '[Player: Audited Winner]',
        },
      ],
    });

    mockState.auditImpl = async () => {
      throw new Error('commander_audit_logs write timeout');
    };
    const thrownAuditRes = createMockRes();
    await irisHandler(
      {
        method: 'POST',
        headers: { 'x-second-staff-session': 'valid-second-manager' },
        body: { venue_id: 101, year: 2026, form_type: 'W-2G', format: 'json' },
      },
      thrownAuditRes,
    );
    expect(thrownAuditRes.statusCode).toBe(500);
    expect(thrownAuditRes.body).toEqual({
      success: false,
      code: 'AUDIT_LOG_FAILED',
      error: {
        code: 'AUDIT_LOG_FAILED',
        message: 'Compliance Audit Write Failed; IRIS XML Export Aborted',
      },
    });
    expect(JSON.stringify(thrownAuditRes.body)).not.toContain('555443333');
    expect(mockState.reportedErrors.length).toBeGreaterThanOrEqual(1);

    // 3. logAudit returns { ok: false } -> also 500 AUDIT_LOG_FAILED
    mockState.auditImpl = async () => ({ ok: false, error: 'rpc_rejected' });
    const falseAuditRes = createMockRes();
    await irisHandler(
      {
        method: 'POST',
        headers: { 'x-second-staff-session': 'valid-second-manager' },
        body: { venue_id: 101, year: 2026, form_type: 'W-2G', format: 'json' },
      },
      falseAuditRes,
    );
    expect(falseAuditRes.statusCode).toBe(500);
    expect(falseAuditRes.body.code).toBe('AUDIT_LOG_FAILED');
    expect(JSON.stringify(falseAuditRes.body)).not.toContain('555443333');

    // 4. Lightweight unit-test mock returning null from logAudit -> succeeds 200
    mockState.auditImpl = async () => null;
    const nullOkRes = createMockRes();
    await irisHandler(
      {
        method: 'POST',
        headers: { 'x-second-staff-session': 'valid-second-manager' },
        body: { venue_id: 101, year: 2026, form_type: 'W-2G', format: 'json' },
      },
      nullOkRes,
    );
    expect(nullOkRes.statusCode).toBe(200);
    expect(nullOkRes.body.data.xml).toContain('<TIN>555443333</TIN>');
  });

  it('builds IrsFilingAnd8027Panel.jsx with Cobalt styling, zero window.open, and mounts dynamically on tax-compliance.js', () => {
    const panelSrc = readRepo('src/components/commander/tax/IrsFilingAnd8027Panel.jsx');
    expect(panelSrc).toContain('/api/commander/tax/form-8027');
    expect(panelSrc).toContain('/api/commander/tax/iris-export');
    expect(panelSrc).toContain('x-approver-pin');
    expect(panelSrc).toContain('approver_pin');
    expect(panelSrc).toContain('new Blob(');
    expect(panelSrc).not.toContain('window.open(');
    expect(panelSrc).not.toMatch(BANNED_BABY_BLUE_RE);
    expect(panelSrc).not.toMatch(FORBIDDEN_DASH_RE);

    const pageSrc = readRepo('pages/commander/reports/tax-compliance.js');
    expect(pageSrc).toMatch(/IrsFilingAnd8027Panel\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    expect(pageSrc).toContain('<IrsFilingAnd8027Panel');
  });
});

describe('P8-02: UnclaimedEscrowPanel & On-Demand Dynamic Cage Mounts on cashier.js & td/[tournamentId]/payouts.js', () => {
  it('wires UnclaimedEscrowPanel.jsx to GET/POST unclaimed-escrow (escrow + claim) with direct & lookup modes', () => {
    const panelSrc = readRepo('src/components/commander/tournaments/UnclaimedEscrowPanel.jsx');
    expect(panelSrc).toContain('/unclaimed-escrow');
    expect(panelSrc).toContain("action: 'escrow'");
    expect(panelSrc).toContain("action: 'claim'");
    expect(panelSrc).toContain('payout_transaction_id');
    expect(panelSrc).toContain('/api/commander/tournaments?venue_id=');
    expect(panelSrc).not.toContain('window.open(');
    expect(panelSrc).not.toMatch(BANNED_BABY_BLUE_RE);
    expect(panelSrc).not.toMatch(FORBIDDEN_DASH_RE);
  });

  it('dynamically mounts ChipRunnerPanel, FrontMoneyPanel, EmergencyPaperSheet, and UnclaimedEscrowPanel behind on-demand toggles on cashier.js & payouts.js', () => {
    const cashierSrc = readRepo('pages/commander/cashier.js');
    for (const comp of ['ChipRunnerPanel', 'FrontMoneyPanel', 'EmergencyPaperSheet', 'UnclaimedEscrowPanel']) {
      expect(cashierSrc).toMatch(new RegExp(`const\\s+${comp}\\s*=\\s*dynamic\\([\\s\\S]*?ssr:\\s*false`));
      expect(cashierSrc).toContain(`<${comp}`);
    }
    expect(cashierSrc).toContain('extraTools.chipRunner &&');
    expect(cashierSrc).toContain('extraTools.frontMoney &&');
    expect(cashierSrc).toContain('extraTools.unclaimedEscrow &&');
    expect(cashierSrc).toContain('extraTools.emergencySheet &&');

    const toolsSrc = readRepo('src/components/commander/cashier/CashierToolsPanel.jsx');
    expect(toolsSrc).toContain('Chip-Runner Queue');
    expect(toolsSrc).toContain('Front-Money & FX Cage');
    expect(toolsSrc).toContain('Unclaimed Prize Escrow');
    expect(toolsSrc).toContain('Emergency Paper Sheet');

    const payoutsSrc = readRepo('pages/commander/td/[tournamentId]/payouts.js');
    expect(payoutsSrc).toMatch(/const\s+UnclaimedEscrowPanel\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    expect(payoutsSrc).toContain('<UnclaimedEscrowPanel');
  });
});

describe('P8-03: Balanced Double-Entry QuickBooks / Xero Daily General-Ledger Journal Export', () => {
  it('produces strictly balanced integer-cent journal lines across all 6 poker-room chart-of-accounts buckets and neutralizes CSV formula injection', () => {
    expect(Object.keys(GL_CHART_OF_ACCOUNTS)).toEqual([
      'cageCashAsset',
      'chipLiabilityInPlay',
      'dealerTokePoolPayable',
      'tournamentPrizeEscrowLiability',
      'timeSeatRentalRevenue',
      'promotionalPrizeExpense',
    ]);

    const journal = buildBalancedAccountingJournal({
      venueId: 101,
      venueName: '=CMD|\' /C calc\'!A0',
      startDate: '2026-12-28',
      endDate: '2026-12-28',
      cashTransactions: [
        { id: 'tx-1', type: 'buy_in', amount: 1250.55, voided_at: null },
        { id: 'tx-2', type: 'cash_out', amount: 420.15, voided_at: null },
        { id: 'tx-3', type: 'time_purchase', amount: 185.00, session_id: 'sess-linked', voided_at: null },
        { id: 'tx-4', type: 'cash_out', amount: 300.00, notes: '[PROMO PAYOUT] High Hand', idempotency_key: 'promo-payout:award:aw-dup', voided_at: null },
        { id: 'tx-5', type: 'buy_in', amount: 550.00, tournament_id: 't-100', voided_at: null },
        { id: 'tx-6', type: 'cash_out', amount: 200.00, tournament_id: 't-100', voided_at: null },
        { id: 'tx-void', type: 'buy_in', amount: 9999.99, voided_at: '2026-12-28T12:00:00Z' },
      ],
      timeSessions: [
        // Linked session already booked via tx-3 -> must NOT double-count
        { id: 'sess-linked', amount_paid: 185.00 },
        // Direct table charge flagged explicitly
        { id: 'sess-direct', amount_paid: 45.25, direct_table_charge: true },
      ],
      promotionAwards: [
        // Linked to tx-4 -> deduplicated!
        { id: 'aw-dup', prize_value: 300.00, status: 'paid', paid_at: '2026-12-28T15:00:00Z' },
        // Standalone paid promotion award -> included!
        { id: 'aw-2', prize_value: 125.50, status: 'paid', paid_at: '2026-12-28T16:00:00Z' },
      ],
      unclaimedEscrow: [
        { id: 'esc-1', amount_dollars: 150.00, status: 'escrowed' },
        { id: 'esc-2', amount_dollars: 75.00, status: 'claimed' },
      ],
      tokeSettlements: [
        { id: 'tk-1', gross_amount_cents: 32000, payment_method: 'payroll', settlement_type: 'tournament_toke_pool' },
        { id: 'tk-2', gross_amount_cents: 8500, payment_method: 'cash', settlement_type: 'cash_chip_tipout' },
      ],
    });

    expect(journal.balanced).toBe(true);
    expect(journal.total_debits_cents).toBeGreaterThan(0);
    expect(journal.total_debits_cents).toBe(journal.total_credits_cents);
    expect(journal.buckets_cents).toEqual({
      chip_buy_in_cents: 125055,
      chip_cash_out_cents: 42015,
      time_seat_rental_revenue_cents: 23025,
      promotional_prize_expense_cents: 42550,
      tournament_prize_escrow_in_cents: 70000,
      tournament_prize_escrow_out_cents: 27500,
      dealer_toke_pool_payable_cents: 40500,
      dealer_toke_cash_disbursed_cents: 8500,
    });

    const qbCsv = formatQuickBooksJournalCsv(journal);
    expect(qbCsv.split('\r\n')[0]).toBe('JournalNo,JournalDate,AccountName,Debits,Credits,Description,Name');
    // Formula-injection trigger `=CMD...` must be prefixed with apostrophe inside quotes
    expect(qbCsv).toContain('"\'=CMD|\' /C calc\'!A0"');

    const xeroCsv = formatXeroJournalCsv(journal);
    expect(xeroCsv.split('\r\n')[0]).toBe('*Narration,*Date,*AccountCode,AccountName,*TaxType,Debit,Credit');
    expect(xeroCsv).toContain('1010,Cage Cash Asset');
    expect(xeroCsv).toContain('2100,Chip Liability In Play');
    expect(xeroCsv).toContain('4000,Time/Seat Rental Revenue');
    expect(xeroCsv).toContain('5150,Promotional Prize Expense');
    expect(xeroCsv).toContain('2350,Tournament Prize Escrow Liability');
    expect(xeroCsv).toContain('2250,Dealer Toke Pool Payable');
  });

  it('reads >1,000 rows via readAllPages in GET /api/exports/accounting-journal, enforces RBAC/cross-venue/security gates, and queries only manifest-valid columns', async () => {
    const manifest = JSON.parse(readRepo('scripts/ci/commander-schema-manifest.json'));
    const manifestTables = manifest.tables || manifest;
    const apiSrc = readRepo('pages/api/exports/accounting-journal.js');

    expect(scanApiHygieneFile(apiSrc)).toEqual({
      missing_no_store: 0,
      raw_error_leak: 0,
      soft_200_failure: 0,
    });

    for (const match of apiSrc.matchAll(/\.from\('([^']+)'\)\s*\.select\('([^']+)'\)/g)) {
      const [, tbl, colsRaw] = match;
      expect(manifestTables[tbl], `Table ${tbl} must exist in commander-schema-manifest.json`).toBeTruthy();
      for (const col of colsRaw.split(',').map((c) => c.trim()).filter(Boolean)) {
        expect(
          col in manifestTables[tbl],
          `Column ${tbl}.${col} must exist in commander-schema-manifest.json`,
        ).toBe(true);
      }
    }

    // Seed 1,250 buy-in rows of $10.00 each ($12,500.00 = 1,250,000 cents) across 2 PostgREST pages
    const cashRows = Array.from({ length: 1250 }, (_, idx) => ({
      id: `tx-${String(idx + 1).padStart(5, '0')}`,
      venue_id: 101,
      player_name: `Player ${idx + 1}`,
      type: 'buy_in',
      amount: 10,
      payment_method: 'cash',
      voided_at: null,
      created_at: '2026-12-28T18:00:00.000Z',
    }));
    mockState.sb = createMaxRowsSupabase({
      poker_venues: [{ id: 101, name: 'Austin Card House' }],
      commander_cash_transactions: cashRows,
    });

    const { default: journalHandler } = await import('../../pages/api/exports/accounting-journal.js');

    // 1. 405 on POST
    const postRes = createMockRes();
    await journalHandler({ method: 'POST', query: {} }, postRes);
    expect(postRes.statusCode).toBe(405);

    // 2. 403 on cross-venue request
    const crossRes = createMockRes();
    await journalHandler({ method: 'GET', query: { venue_id: '999', date: '2026-12-28' } }, crossRes);
    expect(crossRes.statusCode).toBe(403);

    // 3. 403 on non-manager role
    mockState.staff = { id: 'cashier-1', venue_id: 101, role: 'cashier' };
    const roleRes = createMockRes();
    await journalHandler({ method: 'GET', query: { venue_id: '101', date: '2026-12-28' } }, roleRes);
    expect(roleRes.statusCode).toBe(403);

    // 4. 200 JSON across all 1,250 paged rows
    mockState.staff = { id: 'mgr-1', venue_id: 101, role: 'manager' };
    const jsonRes = createMockRes();
    await journalHandler(
      { method: 'GET', query: { venue_id: '101', date: '2026-12-28', format: 'json' } },
      jsonRes,
    );
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.body.data.row_counts.cash_transactions).toBe(1250);
    expect(jsonRes.body.data.balanced).toBe(true);
    expect(jsonRes.body.data.total_debits_cents).toBe(1250000);
    expect(jsonRes.body.data.total_credits_cents).toBe(1250000);

    // 5. 200 QuickBooks & Xero CSV downloads
    const qbRes = createMockRes();
    await journalHandler(
      { method: 'GET', query: { venue_id: '101', date: '2026-12-28', format: 'quickbooks_csv' } },
      qbRes,
    );
    expect(qbRes.statusCode).toBe(200);
    expect(String(qbRes.body)).toContain('JournalNo,JournalDate,AccountName,Debits,Credits,Description,Name');
    expect(String(qbRes.body)).toContain('12500.00');

    const xeroRes = createMockRes();
    await journalHandler(
      { method: 'GET', query: { venue_id: '101', date: '2026-12-28', format: 'xero_csv' } },
      xeroRes,
    );
    expect(xeroRes.statusCode).toBe(200);
    expect(String(xeroRes.body)).toContain('*Narration,*Date,*AccountCode,AccountName,*TaxType,Debit,Credit');

    // UI wiring on daily-summary.js and exports.js
    const dailySrc = readRepo('pages/commander/reports/daily-summary.js');
    expect(dailySrc).toContain('/api/commander/exports/accounting-journal?');
    expect(dailySrc).toContain('QuickBooks GL CSV');
    expect(dailySrc).toContain('Xero GL CSV');

    const exportsSrc = readRepo('pages/commander/exports.js');
    expect(exportsSrc).toContain('/api/commander/exports/accounting-journal?');
    expect(exportsSrc).toContain('QuickBooks GL CSV');
    expect(exportsSrc).toContain('Xero GL CSV');
  });
});

describe('P8-04: readAllPages Anti-Truncation Across All 12 Compliance, Payroll & Revenue Routes', () => {
  const P8_04_ROUTES = [
    'pages/api/reports/revenue.js',
    'pages/api/exports/payroll.js',
    'pages/api/compliance/regulator-audit-binder.js',
    'pages/api/compliance/inspector-packet.js',
    'pages/api/compliance/room-snapshot.js',
    'pages/api/compliance/sar-vault.js',
    'pages/api/compliance/orphan-media-sweep.js',
    'pages/api/reports/corporate-wallboard.js',
    'pages/api/reports/collusion-graph.js',
    'pages/api/reports/scanner-health.js',
    'pages/api/cashier/counterfeit-alerts.js',
    'pages/api/cashier/safe-lockers.js',
  ];

  it.each(P8_04_ROUTES)('%s uses readAllPages and contains zero raw .limit(>= 500) truncation calls', (rel) => {
    const src = readRepo(rel);
    expect(src).toContain('readAllPages');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    const bigLimits = [...codeOnly.matchAll(/\.limit\(\s*(\d[\d_]*)\s*\)/g)]
      .map((m) => Number(m[1].replace(/_/g, '')))
      .filter((n) => n >= 500);
    expect(bigLimits).toEqual([]);
  });

  it('reads >1,000 dealer rotation rows across multiple pages in GET /api/exports/payroll without truncation', async () => {
    const rotations = Array.from({ length: 1205 }, (_, i) => ({
      id: `rot-${String(i + 1).padStart(5, '0')}`,
      venue_id: 101,
      dealer_id: 'dlr-1',
      dealer_name: 'Elena Dealer',
      started_at: '2026-12-20T12:00:00.000Z',
      ended_at: '2026-12-20T12:30:00.000Z',
      duration_minutes: 30,
    }));
    mockState.sb = createMaxRowsSupabase({
      commander_staff: [
        { id: 'st-1', venue_id: 101, display_name: 'Elena Dealer', role: 'dealer', hourly_rate_cents: 1500, dual_rate_floor_cents: 0, is_active: true },
      ],
      commander_dealers: [
        { id: 'dlr-1', venue_id: 101, employee_id: 'st-1', name: 'Elena Dealer', is_active: true },
      ],
      commander_dealer_rotations: rotations,
    });

    const { default: payrollHandler } = await import('../../pages/api/exports/payroll.js');
    const res = createMockRes();
    await payrollHandler(
      {
        method: 'GET',
        query: { venue_id: '101', start_date: '2026-12-15', end_date: '2026-12-28', format: 'json' },
      },
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.data.employees).toHaveLength(1);
    expect(res.body.data.employees[0].downs_dealt).toBe(1205);
  });
});

describe('P8-05: // @ts-check Across >= 25 Financial/Tax/Cage/Payout APIs & Spanish Dictionary Law', () => {
  const TS_CHECKED_API_ROUTES = [
    'pages/api/tax/iris-export.js',
    'pages/api/tax/form-8027.js',
    'pages/api/tax/w9-tin.js',
    'pages/api/tax/w2g.js',
    'pages/api/exports/payroll.js',
    'pages/api/exports/accounting-journal.js',
    'pages/api/reports/revenue.js',
    'pages/api/tournaments/[id]/unclaimed-escrow.js',
    'pages/api/tournaments/[id]/icm-chop.js',
    'pages/api/tournaments/[id]/chop-agreement.js',
    'pages/api/tournaments/[id]/express-redeem.js',
    'pages/api/tournaments/[id]/entries/[entryId]/pay.js',
    'pages/api/cashier/chip-runner.js',
    'pages/api/cashier/front-money.js',
    'pages/api/cashier/dispute-evidence-packet.js',
    'pages/api/cashier/blind-shift-count.js',
    'pages/api/cashier/safe-lockers.js',
    'pages/api/cashier/player-boxes.js',
    'pages/api/cashier/vault-markers.js',
    'pages/api/dealers/toke-settlement.js',
    'pages/api/dealers/toke-pool.js',
    'pages/api/promotions/[id]/awards.js',
    'pages/api/promotions/jackpot-ledger.js',
    'pages/api/promotions/w2g-queue.js',
    'pages/api/comps/redeem.js',
    'pages/api/comps/expiry.js',
    'pages/api/compliance/efiling-export.js',
    'pages/api/compliance/regulator-audit-binder.js',
    'pages/api/compliance/inspector-packet.js',
    'pages/api/compliance/room-snapshot.js',
    'pages/api/compliance/sar-vault.js',
    'pages/api/compliance/orphan-media-sweep.js',
    'pages/api/reports/corporate-wallboard.js',
    'pages/api/reports/collusion-graph.js',
    'pages/api/reports/scanner-health.js',
    'pages/api/cashier/counterfeit-alerts.js',
  ];

  it('enforces // @ts-check with zero @ts-ignore or @ts-nocheck across >= 25 financial, tax, cage & payout API routes', () => {
    expect(TS_CHECKED_API_ROUTES.length).toBeGreaterThanOrEqual(25);
    for (const rel of TS_CHECKED_API_ROUTES) {
      const src = readRepo(rel);
      expect(src.startsWith('// @ts-check'), `${rel} must start with // @ts-check`).toBe(true);
      expect(src, `${rel} must not use @ts-ignore`).not.toContain('@ts-ignore');
      expect(src, `${rel} must not use @ts-nocheck`).not.toContain('@ts-nocheck');
    }
    expect(readRepo('src/lib/commander/accountingJournalBuilder.js').startsWith('// @ts-check')).toBe(true);
  });

  it('validates docs/phase8-es-lane-a.json invariants and proves zero missing Spanish strings across all Lane A UI surfaces', () => {
    const laneADict = JSON.parse(readRepo('docs/phase8-es-lane-a.json'));
    const baseDict = JSON.parse(readRepo('src/lib/commander/i18n/staff-es.json'));
    const entries = Object.entries(laneADict);
    expect(entries.length).toBeGreaterThanOrEqual(50);

    const placeholdersOf = (s) => (String(s).match(/\{\{\w+\}\}/g) || []).sort().join(',');
    for (const [k, v] of entries) {
      expect(typeof v).toBe('string');
      expect(v.trim().length).toBeGreaterThan(0);
      expect(v, `Spanish translation must differ from English key: ${k}`).not.toBe(k);
      expect(placeholdersOf(v), `Placeholder mismatch for key: ${k}`).toBe(placeholdersOf(k));
      expect(v, `Forbidden < or > in Spanish value for ${k}`).not.toMatch(/[<>]/);
      expect(v, `Forbidden em/en dash in Spanish value for ${k}`).not.toMatch(FORBIDDEN_DASH_RE);
    }

    const mergedDict = { ...baseDict, ...laneADict };
    const laneAUiTargets = [
      'src/components/commander/tax/IrsFilingAnd8027Panel.jsx',
      'src/components/commander/tournaments/UnclaimedEscrowPanel.jsx',
      'pages/commander/reports/tax-compliance.js',
      'pages/commander/cashier.js',
      'src/components/commander/cashier/CashierToolsPanel.jsx',
      'pages/commander/td/[tournamentId]/payouts.js',
      'pages/commander/reports/daily-summary.js',
      'pages/commander/exports.js',
      'src/components/commander/cashier/ChipRunnerPanel.jsx',
      'src/components/commander/cashier/FrontMoneyPanel.jsx',
    ];
    const missing = missingSpanish(mergedDict, laneAUiTargets);
    expect(missing).toEqual([]);
  });
});
