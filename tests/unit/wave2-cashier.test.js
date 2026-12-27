/**
 * Wave 2A Regression Tests: Cashier Cage & Reconciliation
 * Pins every P0 bug fix (C-P0-1 through C-P0-8) and P1 Table Captain 1:1+ upgrade across:
 *   - pages/api/cashier.js
 *   - pages/api/cashier/receipt.js
 *   - pages/api/cashier/session-totals.js
 *   - pages/commander/cashier.js
 *   - src/components/commander/cashier/*
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  extractErrorMessage,
  escapeHtml,
  resolveTxType,
  getTxDisplayMeta,
  getMemberCardQrPayload,
  computeDrawerReconciliation,
  buildThermalReceiptHtml,
  buildMemberCardHtml,
} from '../../src/components/commander/cashier/cashierUtils';
import { readCashierWindow } from './helpers/cashierSource.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ─── Configurable Supabase Mock State for API Handler Tests ───
let mockStaff = { id: 'staff-1', venue_id: 101, role: 'cashier', display_name: 'Alice' };
let mockTxRows = [];
const mockMemberHistory = vi.fn();
let mockRolloverHour = 0;
let mockLedgerBounds = [];
let mockSingleTxRow = null;
let mockSessionRow = null;
let mockActiveSessions = [];
let mockTenderAuditRows = [];
let mockTenderAuditChain;
let mockVenueRow = { name: 'Bellagio Poker Room' };
let mockVenueSettingsRow = null;
let mockInsertCalls = [];
let mockUpdateCalls = [];
let mockSimulateCheckConstraint = false;
let mockConditionalVoidReturnsNull = false;

function makeQueryChain(resolveFn) {
  const chain = {
    _eqs: [],
    _isNulls: [],
    select: vi.fn(() => chain),
    eq: vi.fn((col, val) => { chain._eqs.push([col, val]); return chain; }),
    in: vi.fn(() => chain),
    contains: vi.fn(() => chain),
    like: vi.fn(() => chain),
    gte: vi.fn((col, val) => { mockLedgerBounds.push(['gte', col, val]); return chain; }),
    lt: vi.fn((col, val) => { mockLedgerBounds.push(['lt', col, val]); return chain; }),
    is: vi.fn((col, val) => { chain._isNulls.push([col, val]); return chain; }),
    order: vi.fn(() => chain),
    limit: vi.fn((count) => { chain.bounds = [0, Math.min(1000, count) - 1]; return chain; }),
    range: vi.fn((from, to) => { chain.bounds = [from, to]; return chain; }),
    maybeSingle: vi.fn(async () => resolveFn('maybeSingle', chain)),
    then: (resolve, reject) => Promise.resolve(resolveFn('list', chain)).then(resolve, reject),
  };
  return chain;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    rpc: (...args) => mockMemberHistory(...args),
    from: (tableName) => {
      if (tableName === 'commander_cash_transactions') {
        const base = makeQueryChain((mode, chain) => {
          if (mode === 'maybeSingle') return { data: mockSingleTxRow, error: null };
          return { data: chain.bounds ? mockTxRows.slice(chain.bounds[0], chain.bounds[1] + 1) : mockTxRows, error: null };
        });
        base.insert = vi.fn((payload) => {
          mockInsertCalls.push(payload);
          if (mockSimulateCheckConstraint && (payload.type === 'chip_fill' || payload.type === 'table_credit')) {
            return makeQueryChain(() => ({
              data: null,
              error: { code: '23514', message: 'violates check constraint commander_cash_transactions_type_check' },
            }));
          }
          return makeQueryChain(() => ({
            data: { id: `tx-${mockInsertCalls.length}`, created_at: '2026-12-01T18:00:00Z', ...payload },
            error: null,
          }));
        });
        base.update = vi.fn((payload) => {
          const uChain = makeQueryChain(() => {
            if (mockConditionalVoidReturnsNull) return { data: null, error: null };
            return { data: { ...mockSingleTxRow, ...payload }, error: null };
          });
          mockUpdateCalls.push({ payload, chain: uChain });
          return uChain;
        });
        return base;
      }

      if (tableName === 'commander_table_sessions') {
        return makeQueryChain((mode) => {
          if (mode === 'maybeSingle') return { data: mockSessionRow, error: null };
          return { data: mockActiveSessions, error: null };
        });
      }

      if (tableName === 'commander_audit_logs') {
        mockTenderAuditChain = makeQueryChain(() => ({ data: mockTenderAuditRows, error: null }));
        return mockTenderAuditChain;
      }

      if (tableName === 'poker_venues') {
        return makeQueryChain(() => ({ data: mockVenueRow, error: null }));
      }

      if (tableName === 'commander_venue_settings') {
        return makeQueryChain(() => ({ data: mockVenueSettingsRow, error: null }));
      }

      return makeQueryChain(() => ({ data: null, error: null }));
    },
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  // Cage second factor (lane X3): every Commander policy row is OFF here.
  guardCageSecondFactor: vi.fn(async () => true),
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockStaff) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Staff Session Required' } });
      return null;
    }
    return mockStaff;
  }),
}));

vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: "America/Chicago", rolloverHour: mockRolloverHour }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    headersSent: false,
    body: null,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
}

// ─── 1. Cashier Utility & P0 Unit Tests ───

describe('C-P0-1: Print New Card QR payload never encodes raw UUID', () => {
  it('prefers qr_code, falls back to member_number, and refuses raw id UUID', () => {
    expect(getMemberCardQrPayload({
      id: '11111111-2222-3333-4444-555555555555',
      qr_code: 'CMD-101-ABC99',
      member_number: 'MEM-001',
    })).toBe('CMD-101-ABC99');

    expect(getMemberCardQrPayload({
      id: '11111111-2222-3333-4444-555555555555',
      member_number: 'MEM-001',
    })).toBe('MEM-001');

    // Only UUID present -> must return null so unscannable card is never printed
    expect(getMemberCardQrPayload({
      id: '11111111-2222-3333-4444-555555555555',
    })).toBeNull();
  });

  it('builds escaped member card HTML encoding qr_code and blocking UUID-only cards', () => {
    const uuid = '11111111-2222-3333-4444-555555555555';
    expect(buildMemberCardHtml({ id: uuid, name: 'No QR Player' })).toBeNull();

    const html = buildMemberCardHtml({
      id: uuid,
      qr_code: 'CMD-101-XYZ',
      member_number: 'VIP-42',
      name: 'Phil <script>alert(1)</script> Ivey',
      membership_tier: 'yearly',
    });
    expect(html).toContain('data:image/svg+xml');
    expect(html).not.toContain('api.qrserver.com');
    expect(html).not.toContain(uuid);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
  });
});

describe('C-P0-2: Safe API error extraction prevents React error-object crash', () => {
  it('extracts string message from { code, message } guardStaff 401/403 objects', () => {
    expect(extractErrorMessage({
      success: false,
      error: { status: 401, code: 'UNAUTHORIZED', message: 'Staff Session Expired' },
    })).toBe('Staff Session Expired');

    expect(extractErrorMessage({
      success: false,
      error: { code: 'WRONG_VENUE', message: 'Transaction Belongs To A Different Venue' },
    })).toBe('Transaction Belongs To A Different Venue');

    expect(extractErrorMessage({ success: false, error: 'Too Many Attempts' })).toBe('Too Many Attempts');
    expect(extractErrorMessage({ success: false, error: {} }, 'Fallback Error')).toBe('Fallback Error');
    expect(extractErrorMessage(null, 'Fallback Error')).toBe('Fallback Error');
  });
});

describe('C-P0-5: Type-aware thermal receipts & HTML escaping', () => {
  it.each([
    ['buy_in', 'Cash Game Buy-In Receipt', 'BUY-IN'],
    ['cash_out', 'Cash-Out Receipt', 'CASH-OUT'],
    ['time_purchase', 'Time Purchase Receipt', 'TIME PURCHASE'],
    ['membership', 'Membership Receipt', 'MEMBERSHIP'],
    ['chip_fill', 'Table Chip Fill Receipt', 'CHIP FILL'],
    ['table_credit', 'Table Credit Receipt', 'TABLE CREDIT'],
    ['void', 'Void / Refund Receipt', 'VOID / REFUND'],
  ])('renders correct title and heading for %s transactions', (type, expectedTitle, expectedHeading) => {
    const html = buildThermalReceiptHtml({
      id: 'abcd1234-5678',
      type,
      player_name: 'Daniel <Negreanu>',
      table_number: 4,
      amount: 500,
      payment_method: 'cash',
      staff_name: 'Bob "Cage"',
    });
    expect(html).toContain(`<title>${expectedTitle}</title>`);
    expect(html).toContain(expectedHeading);
    expect(html).toContain('Daniel &lt;Negreanu&gt;');
    expect(html).toContain('Bob &quot;Cage&quot;');
    expect(html).not.toContain('<Negreanu>');
  });

  it('classifies CHECK-fallback chip fill and table credit notes accurately', () => {
    expect(resolveTxType({ type: 'cash_out', notes: '[CHIP FILL] Table #3' })).toBe('chip_fill');
    expect(resolveTxType({ type: 'add_on', notes: '[TABLE CREDIT] Table #3' })).toBe('table_credit');
    expect(getTxDisplayMeta({ type: 'cash_out', voided_at: '2026-12-01T19:00:00Z' }).heading).toBe('CASH-OUT (VOIDED)');
  });
});

describe('P1: Live Daily Cage Drawer Reconciliation calculation', () => {
  it('computes Buy-Ins, Cash-Outs, Net Chip Drop, Time, Memberships, Fills, Credits, Voids, and Expected Cash Drawer', () => {
    const txns = [
      { id: '1', type: 'buy_in', amount: 500, payment_method: 'cash', voided_at: null },
      { id: '2', type: 'buy_in', amount: 300, payment_method: 'card', voided_at: null },
      { id: '3', type: 'cash_out', amount: 250, payment_method: 'cash', voided_at: null },
      { id: '4', type: 'time_purchase', amount: 60, payment_method: 'cash', voided_at: null },
      { id: '5', type: 'membership', amount: 40, payment_method: 'comp', voided_at: null },
      { id: '6', type: 'chip_fill', amount: 2000, payment_method: 'chips', voided_at: null },
      { id: '7', type: 'table_credit', amount: 1500, payment_method: 'chips', voided_at: null },
      // Voided buy-in & void audit row should NOT inflate drawer totals
      { id: '8', type: 'buy_in', amount: 100, payment_method: 'cash', voided_at: '2026-12-01T18:10:00Z' },
      { id: '9', type: 'void', amount: 100, payment_method: 'cash', voided_at: null },
    ];

    const rec = computeDrawerReconciliation(txns, null, 1000);
    expect(rec.buyIns).toBe(800);
    expect(rec.cashOuts).toBe(250);
    expect(rec.netChipDrop).toBe(550);
    expect(rec.timeCollected).toBe(60);
    expect(rec.memberships).toBe(40);
    expect(rec.chipFills).toBe(2000);
    expect(rec.tableCredits).toBe(1500);
    expect(rec.netTableChips).toBe(-500);
    expect(rec.voidCount).toBe(1);
    expect(rec.voidTotal).toBe(100);
    // Expected Cash = Opening Bank ($1000) + Cash In ($500 buy-in + $60 time) - Cash Out ($250) = $1310
    expect(rec.cashIn).toBe(560);
    expect(rec.cashOutCash).toBe(250);
    expect(rec.cardIn).toBe(300);
    expect(rec.compIn).toBe(40);
    expect(rec.expectedCashDrawer).toBe(1310);
  });
});

// ─── 2. API Handler Tests ───

describe('pages/api/cashier.js: venue scoping, chip fill/credit, and atomic double-void guard', () => {
  beforeEach(() => {
    mockStaff = { id: 'staff-1', venue_id: 101, role: 'cashier', display_name: 'Alice' };
    mockTxRows = [];
    mockSingleTxRow = null;
    mockInsertCalls = [];
    mockUpdateCalls = [];
    mockSimulateCheckConstraint = false;
    mockConditionalVoidReturnsNull = false;
    mockVenueSettingsRow = null;
  });

  it('expected_cash_drawer is the opening bank plus the net flow, as in every cage summary (2026-12-17)', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    const { buildCageZReport } = await import('../../src/lib/commander/cageReport.js');
    mockTxRows = [
      { id: '1', type: 'buy_in', amount: 400, payment_method: 'cash', voided_at: null },
      { id: '2', type: 'cash_out', amount: 150, payment_method: 'cash', voided_at: null },
    ];
    mockVenueSettingsRow = { desk_customization: { tc_config: { last_open_day: { business_date: '2026-12-02', opening_bank: 1000 } } } };
    const res = makeRes();
    await handler({ method: 'GET', query: { venue_id: '101', date: '2026-12-02' } }, res);
    expect(res.statusCode).toBe(200);
    const s = res.body.summary;
    expect(s.opening_bank).toBe(1000);
    expect(s.net_cash_flow).toBe(250);
    expect(s.expected_cash_drawer).toBe(1250);
    // The shared Z-report builder gives the same name the same meaning.
    expect(buildCageZReport(mockTxRows, 1000).expected_cash_drawer).toBe(s.expected_cash_drawer);
    // No bank recorded for the day: the bank counts as 0, as in buildCageZReport.
    mockVenueSettingsRow = null;
    const noBank = makeRes();
    await handler({ method: 'GET', query: { venue_id: '101', date: '2026-12-02' } }, noBank);
    expect(noBank.body.summary.opening_bank).toBeNull();
    expect(noBank.body.summary.expected_cash_drawer).toBe(noBank.body.summary.net_cash_flow);
  });

  it('reads member-attributed receipts only with a valid identity, venue and staff role', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    const member = '11111111-1111-4111-8111-111111111111';
    const readHistory = async (query) => {
      const res = makeRes();
      await handler({ method: 'GET', query }, res);
      return res;
    };
    mockMemberHistory.mockReset();
    expect((await readHistory({ member_id: 'invalid' })).statusCode).toBe(400);
    expect((await readHistory({ member_id: [member] })).statusCode).toBe(400);
    expect((await readHistory({ member_id: member, venue_id: '202' })).statusCode).toBe(403);
    mockStaff.role = 'dealer';
    expect((await readHistory({ member_id: member })).statusCode).toBe(403);
    expect(mockMemberHistory).not.toHaveBeenCalled();
    mockStaff.role = 'cashier';
    mockMemberHistory.mockResolvedValueOnce({ data: [{ id: 'receipt', type: 'membership' }] });
    const result = await readHistory({ member_id: member, player_name: 'An Unrelated Namesake', limit: '50' });
    expect(result.statusCode).toBe(200);
    expect(mockMemberHistory).toHaveBeenCalledWith('commander_member_cashier_history', { p_venue: 101, p_member: member, p_limit: 50 });
    expect(result.body.data).toEqual([{ id: 'receipt', type: 'membership', effective_type: 'membership' }]);
    mockMemberHistory.mockResolvedValueOnce({ error: { message: 'unavailable' } });
    expect((await readHistory({ member_id: member })).statusCode).toBe(500);
  });

  it('rejects cross-venue GET, POST, and PATCH with 403 and sets private, no-store', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');

    // Cross-venue GET
    const resGet = makeRes();
    await handler({ method: 'GET', query: { venue_id: '202' } }, resGet);
    expect(resGet.statusCode).toBe(403);
    expect(resGet.body?.error?.code).toBe('WRONG_VENUE');
    expect(resGet.headers['cache-control']).toBe('private, no-store');

    // Cross-venue POST
    const resPost = makeRes();
    await handler({
      method: 'POST',
      body: { venue_id: 202, player_name: 'Jane', type: 'buy_in', amount: 100 },
    }, resPost);
    expect(resPost.statusCode).toBe(403);
    expect(resPost.body?.error?.code).toBe('WRONG_VENUE');

    // Cross-venue PATCH
    mockSingleTxRow = { id: 'tx-foreign', venue_id: 202, voided_at: null, type: 'buy_in' };
    const resPatch = makeRes();
    await handler({ method: 'PATCH', body: { transaction_id: 'tx-foreign' } }, resPatch);
    expect(resPatch.statusCode).toBe(403);
    expect(resPatch.body?.error?.code).toBe('WRONG_VENUE');
  });

  it('records chip_fill and table_credit as the database stores them, in one write', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    mockSimulateCheckConstraint = true;
    // 2026-12-10: a chip fill above the room's dual custody threshold (500
    // when unset) needs a manager or owner, as the cashier screen always
    // asked. This case is about how the row is stored, so a manager
    // records the 2,500 fill.
    mockStaff = { id: 'staff-1', venue_id: 101, role: 'owner', display_name: 'Alice' };

    const resFill = makeRes();
    await handler({
      method: 'POST',
      // 2026-12-09: every cashier write carries an idempotency key.
      headers: { 'x-idempotency-key': 'cashier_cage_fill-0001' },
      body: { venue_id: 101, type: 'chip_fill', table_number: 5, amount: 2500, notes: '100x $25' },
    }, resFill);
    expect(resFill.statusCode).toBe(201);
    expect(resFill.body?.success).toBe(true);
    expect(resFill.body?.data?.type).toBe('chip_fill');
    expect(resFill.body?.data?.notes).toContain('[CHIP FILL] Table #5');
    // 2026-12-27: it was sent as chip_fill, refused by the database, and sent again.
    expect(mockInsertCalls).toHaveLength(1);
    expect(mockInsertCalls[0]).toMatchObject({ type: 'cash_out', payment_method: 'chips' });

    // Rejects chip_fill without table number
    const resMissingTable = makeRes();
    await handler({
      method: 'POST',
      headers: { 'x-idempotency-key': 'cashier_cage_fill-0002' },
      body: { venue_id: 101, type: 'chip_fill', amount: 500 },
    }, resMissingTable);
    expect(resMissingTable.statusCode).toBe(400);
  });

  it('answers whether one press was recorded, by its own key and venue only (2026-12-18)', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    mockSingleTxRow = { id: 'tx-9', type: 'cash_out', amount: 300 };
    const yes = makeRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '101', attempt_key: 'cashier_attempt-0001' } }, yes);
    expect(yes.body).toMatchObject({ success: true, data: { recorded: true, transaction: { id: 'tx-9' } } });
    mockSingleTxRow = null;
    const no = makeRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '101', attempt_key: 'cashier_attempt-0002' } }, no);
    expect(no.body.data).toEqual({ recorded: false, transaction: null });
    const bad = makeRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '101', attempt_key: 'x y' } }, bad);
    expect(bad.statusCode).toBe(400);
  });

  it('prevents double-voids (both already-voided and concurrent race condition)', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');

    // Already voided
    mockSingleTxRow = { id: 'tx-1', venue_id: 101, voided_at: '2026-12-01T18:05:00Z', type: 'buy_in' };
    const resAlready = makeRes();
    await handler({ method: 'PATCH', body: { transaction_id: 'tx-1' } }, resAlready);
    expect(resAlready.statusCode).toBe(400);
    expect(resAlready.body?.error).toBe('Transaction Already Voided');

    // Cannot void a void audit record
    mockSingleTxRow = { id: 'tx-void', venue_id: 101, voided_at: null, type: 'void' };
    const resVoidAudit = makeRes();
    await handler({ method: 'PATCH', body: { transaction_id: 'tx-void' } }, resVoidAudit);
    expect(resVoidAudit.statusCode).toBe(400);

    // Concurrent race: conditional `.is('voided_at', null)` matches 0 rows -> 409
    mockSingleTxRow = { id: 'tx-race', venue_id: 101, voided_at: null, type: 'buy_in' };
    mockConditionalVoidReturnsNull = true;
    const resRace = makeRes();
    await handler({ method: 'PATCH', body: { transaction_id: 'tx-race', void_reason: 'Duplicate Buy-In' } }, resRace);
    expect(resRace.statusCode).toBe(409);
    expect(resRace.body?.error).toBe('Transaction Already Voided');
    expect(mockUpdateCalls[0].chain._isNulls).toContainEqual(['voided_at', null]);
  });

  it('rejects malformed dates instead of returning an unbounded ledger', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    const { default: compliance } = await import('../../pages/api/cashier/title31.js');
    for (const date of ['bad-date', '2026-02-30', '2026-02-30T12:00:00Z']) {
      for (const route of [handler, compliance]) {
        const res = makeRes();
        await route({ method: 'GET', query: { venue_id: '101', date } }, res);
        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ error: 'Invalid Business Date' });
      }
    }
  });

  it('resolves today on the server using the configured rollover', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    mockRolloverHour = 4;
    mockLedgerBounds = [];
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T08:30:00Z'));
    try {
      const res = makeRes();
      await handler({ method: 'GET', query: { venue_id: '101', date: 'today' } }, res);
      expect(res.statusCode).toBe(200);
      expect(res.body.business_date).toBe('2026-12-01');
      expect(mockLedgerBounds).toEqual([
        ['gte', 'created_at', '2026-12-01T10:00:00.000Z'],
        ['lt', 'created_at', '2026-12-02T10:00:00.000Z'],
      ]);
      const { default: compliance } = await import('../../pages/api/cashier/title31.js');
      const result = makeRes();
      await compliance({ method: 'GET', query: { venue_id: '101' } }, result);
      expect(result.statusCode).toBe(200);
      expect(result.body.data.business_date).toBe('2026-12-01');
      expect(mockLedgerBounds.slice(2)).toEqual(mockLedgerBounds.slice(0, 2));
    } finally {
      vi.useRealTimers();
      mockRolloverHour = 0;
      mockLedgerBounds = [];
    }
  });

  it('includes a transaction beyond the gateway row cap in both daily reports', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    const { default: compliance } = await import('../../pages/api/cashier/title31.js');
    mockTxRows = Array.from({ length: 1001 }, (_, i) => ({
      id: String(i).padStart(4, '0'), type: 'buy_in', player_name: 'Test Player',
      amount: i === 1000 ? 50 : 2, payment_method: 'cash', voided_at: null,
    }));
    const req = { method: 'GET', query: { date: '2026-12-02', limit: '5' } };
    const ledger = makeRes();
    const title31 = makeRes();
    await handler(req, ledger);
    await compliance(req, title31);
    expect(ledger.body.data).toHaveLength(5);
    const report = makeRes();
    await handler({ ...req, query: { ...req.query, report: 'daily' } }, report);
    expect(report.body.data).toHaveLength(1001);
    const noDay = makeRes();
    await handler({ ...req, query: { report: 'daily', limit: '5' } }, noDay);
    expect(noDay.body.data).toHaveLength(5);
    expect(ledger.body.total_count).toBe(1001);
    expect(ledger.body.summary.expected_cash_drawer).toBe(2050);
    expect(title31.body.data.players[0]).toMatchObject({ cash_in: 2050, transaction_count: 1001, tier: 'watch' });
  });

  it('returns enriched daily summary on GET', async () => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    mockTxRows = [
      { id: '1', type: 'buy_in', amount: 400, payment_method: 'cash', voided_at: null },
      { id: '2', type: 'cash_out', amount: 150, payment_method: 'cash', voided_at: null },
      { id: '3', type: 'time_purchase', amount: 50, payment_method: 'card', voided_at: null },
      { id: '4', type: 'cash_out', amount: 1000, payment_method: 'chips', notes: '[CHIP FILL] Table #2', voided_at: null },
    ];
    const res = makeRes();
    await handler({ method: 'GET', query: { venue_id: '101' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body?.summary?.buy_ins_only).toBe(400);
    expect(res.body?.summary?.total_cash_outs).toBe(150);
    expect(res.body?.summary?.total_chip_fills).toBe(1000);
    expect(res.body?.summary?.total_time_sales).toBe(50);
    expect(res.body?.summary?.expected_cash_drawer).toBe(250);
  });
});

describe('pages/api/cashier/receipt.js: PIN-terminal compatible & venue-scoped', () => {
  beforeEach(() => {
    mockTenderAuditRows = [];
    mockTenderAuditChain = undefined;
    mockStaff = { id: 'pin-staff-1', venue_id: 101, role: 'cashier' };
    mockSingleTxRow = null;
    mockSessionRow = null;
  });

  it('works on PIN-only terminals (no Authorization header) and returns type-aware label', async () => {
    const { default: handler } = await import('../../pages/api/cashier/receipt.js');
    mockSingleTxRow = {
      id: 'tx-time-1',
      venue_id: 101,
      type: 'time_purchase',
      player_name: 'Chris Moneymaker',
      amount: 60,
      payment_method: 'cash',
      notes: 'Time Purchase: 300 minutes (5 Hr Pack)',
      created_at: '2026-12-01T18:00:00Z',
    };
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { transaction_id: 'tx-time-1' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body?.data?.transaction?.type_label).toBe('TIME PURCHASE');
  });

  it('returns original enrollment tender details on a reprint and daily ledger without changing totals', async () => {
    mockSingleTxRow = {
      id: 'ded98043-b882-4a36-9d06-910b46b1aa10',
      venue_id: 101,
      type: 'membership',
      amount: 25,
      payment_method: 'cash',
    };
    mockTxRows = [mockSingleTxRow];
    mockTenderAuditRows = [{
      target_id: mockSingleTxRow.id,
      metadata: { enrollment: true, amount: 25, method: 'cash', amountCollected: 40, changeDue: 15, ip_address: 'redact' },
    }];
    const { default: receipt } = await import('../../pages/api/cashier/receipt.js');
    const { default: ledger } = await import('../../pages/api/cashier.js');
    const receiptRes = makeRes();
    await receipt({ method: 'GET', headers: {}, query: { transaction_id: mockSingleTxRow.id } }, receiptRes);
    expect(receiptRes.statusCode).toBe(200);
    expect(receiptRes.body.data.transaction).toMatchObject({
      id: mockSingleTxRow.id, amount: 25, amount_collected: 40, change_due: 15,
    });
    expect(receiptRes.body.data.transaction).not.toHaveProperty('metadata');
    expect(mockTenderAuditChain._eqs).toEqual([
      ['venue_id', 101],
      ['action', 'cashier_membership'],
      ['target_type', 'commander_cash_transactions'],
    ]);
    expect(mockTenderAuditChain.in).toHaveBeenCalledWith('target_id', [mockSingleTxRow.id]);

    const ledgerRes = makeRes();
    await ledger({ method: 'GET', headers: {}, query: { date: '2026-12-01', report: 'daily' } }, ledgerRes);
    expect(ledgerRes.statusCode).toBe(200);
    expect(ledgerRes.body.data[0]).toMatchObject({
      id: mockSingleTxRow.id, amount: 25, amount_collected: 40, change_due: 15,
    });
    expect(ledgerRes.body.summary.total_memberships).toBe(25);
  });

  it('leaves tender and change absent on a historical receipt without a matching audit event', async () => {
    const { default: handler } = await import('../../pages/api/cashier/receipt.js');
    mockSingleTxRow = { id: 'legacy-membership', venue_id: 101, type: 'membership', amount: 25, payment_method: 'cash' };
    mockTenderAuditRows = [{
      target_id: mockSingleTxRow.id,
      metadata: { enrollment: true, amount: 50, method: 'cash', amountCollected: 60, changeDue: 10 },
    }];
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { transaction_id: mockSingleTxRow.id } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.transaction).not.toHaveProperty('amount_collected');
    expect(res.body.data.transaction).not.toHaveProperty('change_due');
  });

  it('blocks cross-venue transaction receipt access with 403', async () => {
    const { default: handler } = await import('../../pages/api/cashier/receipt.js');
    mockSingleTxRow = { id: 'tx-other', venue_id: 999, type: 'buy_in', amount: 100 };
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { transaction_id: 'tx-other' } }, res);
    expect(res.statusCode).toBe(403);
    expect(res.body?.error?.code).toBe('WRONG_VENUE');
  });
});

describe('pages/api/cashier/session-totals.js: PIN-terminal compatible, venue-scoped, void-excluding', () => {
  beforeEach(() => {
    mockStaff = { id: 'pin-staff-1', venue_id: 101, role: 'cashier' };
    mockSessionRow = { id: 'sess-1', venue_id: 101 };
    mockTxRows = [];
    mockActiveSessions = [];
  });

  it('excludes voided transactions and chip fills from session totals on PIN terminals', async () => {
    const { default: handler } = await import('../../pages/api/cashier/session-totals.js');
    mockTxRows = [
      { type: 'buy_in', amount: 300, voided_at: null },
      { type: 'buy_in', amount: 200, voided_at: '2026-12-01T18:15:00Z' },
      { type: 'cash_out', amount: 450, voided_at: null },
      { type: 'cash_out', amount: 1000, voided_at: null, notes: '[CHIP FILL] Table #1' },
    ];
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { session_id: 'sess-1' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body?.data?.total_bought).toBe(300);
    expect(res.body?.data?.total_cashed).toBe(450);
  });

  it('counts later transactions for both a session and its table', async () => {
    const { default: handler } = await import('../../pages/api/cashier/session-totals.js');
    mockActiveSessions = [{ id: 'sess-1', player_name: 'Test Player' }];
    mockTxRows = Array.from({ length: 501 }, (_, i) => ({
      id: String(i), session_id: 'sess-1', type: 'buy_in', amount: 20, voided_at: null,
    }));
    const session = makeRes();
    const table = makeRes();
    await handler({ method: 'GET', query: { session_id: 'sess-1' } }, session);
    await handler({ method: 'GET', query: { table_number: '1' } }, table);
    expect(session.body.data).toMatchObject({ total_bought: 10020, buy_in_count: 501 });
    expect(table.body.data[0]).toMatchObject({ total_bought: 10020, transaction_count: 501 });
  });

  it('rejects cross-venue session_id and table_number queries with 403', async () => {
    const { default: handler } = await import('../../pages/api/cashier/session-totals.js');

    mockSessionRow = { id: 'sess-foreign', venue_id: 999 };
    const resSess = makeRes();
    await handler({ method: 'GET', headers: {}, query: { session_id: 'sess-foreign' } }, resSess);
    expect(resSess.statusCode).toBe(403);

    const resTable = makeRes();
    await handler({ method: 'GET', headers: {}, query: { table_number: '3', venue_id: '999' } }, resTable);
    expect(resTable.statusCode).toBe(403);
  });
});

// ─── 3. Source Law & Regression Guards on pages/commander/cashier.js ───

describe('pages/commander/cashier.js P0 & P1 structural invariants', () => {
  const src = readCashierWindow('page');
  const printModalSrc = read('src/components/commander/cashier/PrintMemberCardModal.jsx');

  it('C-P0-1: Print New Card never encodes m.id UUID', () => {
    expect(src).not.toMatch(/encodeURIComponent\(\s*m\.id\s*\)/);
    expect(printModalSrc).not.toMatch(/encodeURIComponent\(\s*m\.id\s*\)/);
    expect(printModalSrc).toMatch(/getMemberCardQrPayload/);
  });

  it('C-P0-2: uses extractErrorMessage and readJson instead of raw json.error rendering', () => {
    expect(src).toMatch(/extractErrorMessage\(/);
    expect(src).toMatch(/readJson\(/);
    expect(src).not.toMatch(/text:\s*json\.error\b/);
  });

  it('C-P0-3: executeVoid calls PATCH before POST and uses requestConfirm instead of confirm()', () => {
    const voidBlock = read('src/components/commander/cashier/cashierVoidAction.js');
    const patchPos = voidBlock.indexOf("method: 'PATCH'");
    const postPos = voidBlock.indexOf("method: 'POST'");
    expect(patchPos).toBeGreaterThan(-1);
    expect(postPos).toBeGreaterThan(patchPos);
    expect(voidBlock).toMatch(/await requestConfirm\(/);
    expect(voidBlock).not.toMatch(/\bconfirm\(/);
  });

  it('C-P0-4: blocks time sales when time rate fails to load and exposes Retry Pricing', () => {
    expect(src).toMatch(/timePricingUnavailable/);
    expect(src).toMatch(/Time Rate Unavailable/);
    expect(src).toMatch(/Retry Pricing/);
  });

  it('C-P0-6, C-P0-7, C-P0-8: auth redirect, LoadError, PIN JSON before !ok, wrapped sync with settings, immutable sort', () => {
    expect(src).toMatch(/router\.replace\(['"]\/commander\/login/);
    expect(src).toMatch(/<LoadError\b[^>]*onRetry=\{fetchData\}/);
    const pinBlock = src.slice(src.indexOf('const verifyPinAndExecute ='), src.indexOf('const executeAction ='));
    expect(pinBlock.indexOf('readJson(pinRes)')).toBeLessThan(pinBlock.indexOf('!pinRes.ok'));
    expect(src).toMatch(/useCommanderSync\(\s*(?:practiceOn\(\) \? null : )?venueId,\s*\(\)\s*=>/);
    expect(src).toMatch(/entities:\s*\[[^\]]*'settings'/);
    expect(src).toContain('const tiers = pricedMembershipTiers(plans);');
    expect(read('src/components/commander/cashier/cashierUtils.js')).toMatch(/const availablePlans = membershipPlans\.filter\([\s\S]*?return availablePlans\s*\.sort\(/);
  });

  it('P1: lazy-loads all heavy cage components via next/dynamic with ssr: false', () => {
    for (const comp of [
      'CageReconciliationBar',
      'CageOperationModal',
      'ThermalReceiptModal',
      'PrintMemberCardModal',
      'PlayerHistoryModal',
    ]) {
      expect(src).toMatch(new RegExp(`const ${comp} = dynamic\\([\\s\\S]*?ssr:\\s*false`));
    }
  });
});
