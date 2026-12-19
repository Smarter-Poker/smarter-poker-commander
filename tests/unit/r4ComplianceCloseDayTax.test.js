/**
 * Round 4 Compliance, Close Day Reconciliation/Lock, Audit Witness, Export RBAC & IRS W-2G E-File Suite
 * (Items #6, #7, #8, #9, #10, #11)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSchemaAwareSupabaseMock } from '../helpers/schemaAwareSupabaseMock.js';

import {
  classifyCtrDeadline,
  ctrEscalationTag,
  validateCtrBatchFilings,
  buildFincenCtrCsv,
  buildFincenCtrXml,
} from '../../src/lib/commander/fincenExport.js';
import {
  computeCageReconciliation,
  isBusinessDateLocked,
  assertBusinessDateUnlocked,
  validateAdjustingEntry,
} from '../../src/lib/commander/accountingPeriodLock.js';
import {
  AUDIT_RETENTION_POLICY,
  isLawfulErasureTombstone,
  summarizeErasureTombstones,
  buildAuditChainWitness,
  verifyAuditChainWitness,
} from '../../src/lib/commander/auditWitness.js';
import {
  EXPORT_ROLE_POLICY,
  assertExportPermission,
  logExportAudit,
} from '../../src/lib/commander/exportPermissions.js';
import {
  IRS_FIRE_RECORD_LENGTH,
  W2G_DELIVERY_METHODS,
  parseW2gDeliveryReceipt,
  stampW2gDeliveryNotes,
  buildIrsIrisW2gCsv,
  buildIrsFireW2gText,
} from '../../src/lib/commander/irsEfileExport.js';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

// ── Shared controllable route-test boundary ──────────────────────────────────
const boundary = vi.hoisted(() => ({
  client: null,
  staff: { id: 'mgr-1', venue_id: 77, role: 'manager', display_name: 'Dana Manager' },
  auditCalls: [],
  staffAuditCalls: [],
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (...args) => boundary.client.from(...args),
    rpc: (...args) => boundary.client.rpc(...args),
  }),
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'unit-test-service-role-key',
}));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/commander/rateLimit', () => ({
  withRateLimit: (fn) => fn,
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async (_req, res) => {
    if (!boundary.staff) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return null;
    }
    return boundary.staff;
  },
  guardManager: async (_req, res) => {
    if (!boundary.staff) {
      res.status(403).json({ success: false, error: 'Forbidden' });
      return null;
    }
    return boundary.staff;
  },
  verifyPin: async () => null,
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async (params) => {
    boundary.auditCalls.push(params);
    return { ok: true };
  }),
  logAction: vi.fn(async (act, params) => {
    boundary.auditCalls.push({ ...params, action: act?.action || act });
    return { ok: true };
  }),
  AuditActions: {
    EXPORT_DOWNLOAD: { action: 'download', category: 'export' },
    EXPORT_REQUEST: { action: 'request', category: 'export' },
  },
}));
vi.mock('../../src/lib/commander/staffAudit', () => ({
  recordStaffAction: vi.fn(async (params) => {
    boundary.staffAuditCalls.push(params);
  }),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 }),
  fetchVenueTimeZone: async () => 'America/Chicago',
}));
vi.mock('../../src/lib/commander/scheduledReports', () => ({
  sendDailyReportsAfterClose: async () => ({ sent: 0, skipped: 'test' }),
}));
vi.mock('../../src/lib/commander/dualCustody', () => ({
  resolveApprovingStaff: async (_req, staff) => ({ staff }),
}));

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
    send(payload) { this.body = payload; this.headersSent = true; return this; },
  };
}

async function invoke(handler, { method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  const res = makeRes();
  await handler({ method, query, body, headers, socket: { remoteAddress: '127.0.0.1' } }, res);
  return res;
}

const TEST_SECRET = 'r4-witness-signing-secret-0123456789abcdef';

beforeEach(() => {
  boundary.staff = { id: 'mgr-1', venue_id: 77, role: 'manager', display_name: 'Dana Manager' };
  boundary.auditCalls = [];
  boundary.staffAuditCalls = [];
  boundary.client = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ═════════════════════════════════════════════════════════════════════════════
// ITEM #6 — CTR Deadline Escalation & FinCEN BSA E-Filing Batch Export
// ═════════════════════════════════════════════════════════════════════════════
describe('Item #6 — CTR Deadline Escalation & FinCEN Batch Export', () => {
  it('classifies filed, on_track, warning_day_12 (Day 12..15), and overdue_day_15 accurately', () => {
    // Business day 2026-12-01 -> due 2026-12-16 (15 days)
    expect(classifyCtrDeadline('2026-12-16', '2026-12-05T12:00:00Z', '2026-12-20')).toMatchObject({
      escalation_status: 'filed',
      status: 'filed',
      days_until_due: null,
      days_overdue: 0,
    });
    expect(classifyCtrDeadline('2026-12-16', null, '2026-12-10')).toMatchObject({
      escalation_status: 'on_track',
      status: 'open',
      days_until_due: 6,
      days_overdue: 0,
    });
    // Day 12 (3 days remaining)
    expect(classifyCtrDeadline('2026-12-16', null, '2026-12-13')).toMatchObject({
      escalation_status: 'warning_day_12',
      status: 'open',
      days_until_due: 3,
      days_overdue: 0,
      due_today: false,
    });
    // Day 15 (due today, 0 days remaining)
    expect(classifyCtrDeadline('2026-12-16', null, '2026-12-16')).toMatchObject({
      escalation_status: 'warning_day_12',
      status: 'open',
      days_until_due: 0,
      due_today: true,
    });
    // Past Day 15 deadline (Day 16, 1 day overdue)
    expect(classifyCtrDeadline('2026-12-16', null, '2026-12-17')).toMatchObject({
      escalation_status: 'overdue_day_15',
      status: 'overdue',
      days_until_due: -1,
      days_overdue: 1,
    });
  });

  it('builds formula-safe FinCEN CTR CSV and XML-escaped FinCEN BSA XML with validation', () => {
    const filings = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        business_date: '2026-12-01',
        due_date: '2026-12-16',
        player_key: 'name:=cmd()',
        player_name: '=SUM(A1:A5) & <script>',
        total_cash_in: 12500.5,
        total_cash_out: 0,
        filed_at: null,
        notes: '+EVIL() <tag>',
      },
    ];
    const venue = {
      name: 'Club & Aces',
      payer_ein: '12-3456789',
      address: '100 Main St',
      city: 'Austin',
      state: 'TX',
      zip: '78701',
    };

    const validation = validateCtrBatchFilings(filings);
    expect(validation).toMatchObject({ valid: true, filingsCount: 1, totalCashIn: 12500.5, totalCashOut: 0 });
    expect(validateCtrBatchFilings([{ id: 'x', business_date: 'bad', player_name: '', total_cash_in: 5000 }]).valid).toBe(false);

    const csv = buildFincenCtrCsv(filings, venue, { now: '2026-12-14' });
    expect(csv).toContain(`"'=SUM(A1:A5) & <script>"`);
    expect(csv).toContain(`"'+EVIL() <tag>"`);
    expect(csv).toContain('warning_day_12');
    expect(csv).toContain('12500.50');

    const xml = buildFincenCtrXml(filings, venue, { now: '2026-12-14', generatedAt: '2026-12-14T12:00:00.000Z' });
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<fc2:EFilingBatchXML');
    expect(xml).toContain('ActivityCount="1"');
    expect(xml).toContain('Club &amp; Aces');
    expect(xml).toContain('&lt;script&gt;');
    expect(xml).not.toContain('<script>');
    expect(xml).toContain('<fc2:TotalCashInReceiveAmountText usd="12500.50">12501</fc2:TotalCashInReceiveAmountText>');
    expect(xml).toContain('<fc2:PartyIdentificationNumberText>123456789</fc2:PartyIdentificationNumberText>');
  });

  it('GET /api/reports/ctr-filings returns escalation_status, warning_count, overdue_count, and FinCEN CSV/XML exports', async () => {
    const today = '2026-12-15';
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(`${today}T18:00:00Z`));
      const rows = [
        { id: '00000000-0000-4000-8000-000000000001', venue_id: 77, business_date: '2026-11-28', due_date: '2026-12-13', player_key: 'name:over', player_name: 'Overdue Player', total_cash_in: 14000, total_cash_out: 0, filed_at: null },
        { id: '00000000-0000-4000-8000-000000000002', venue_id: 77, business_date: '2026-12-02', due_date: '2026-12-17', player_key: 'name:warn', player_name: 'Warning Player', total_cash_in: 0, total_cash_out: 11500, filed_at: null },
        { id: '00000000-0000-4000-8000-000000000003', venue_id: 77, business_date: '2026-12-12', due_date: '2026-12-27', player_key: 'name:ok', player_name: 'On Track Player', total_cash_in: 10500, total_cash_out: 0, filed_at: null },
      ];
      const insertedAudit = [];
      boundary.client = createSchemaAwareSupabaseMock({
        rpcHandlers: {
          log_audit_event: (args) => {
            insertedAudit.push(args);
            return { data: `audit-${insertedAudit.length}`, error: null };
          },
        },
        fixtures: {
          commander_ctr_filings: rows,
          poker_venues: [{ id: 77, name: 'Club JAQK', address: '1 Main St', city: 'Austin', state: 'TX', zip: '78701' }],
          commander_venue_settings: [{ venue_id: 77, desk_customization: { tax_payer: { payer_ein: '12-3456789' } } }],
          commander_audit_logs: (ctx) => {
            if (ctx.op === 'insert') insertedAudit.push(ctx.payload);
            return { data: [ctx.payload], error: null };
          },
        },
      });

      const { default: handler } = await import('../../pages/api/reports/ctr-filings.js');
      const jsonRes = await invoke(handler, { query: { venue_id: '77', status: 'open' } });
      expect(jsonRes.statusCode).toBe(200);
      expect(jsonRes.body.data).toMatchObject({ open_count: 3, warning_count: 1, overdue_count: 1 });
      expect(jsonRes.body.data.filings.map((f) => f.escalation_status)).toEqual(['overdue_day_15', 'warning_day_12', 'on_track']);

      const csvRes = await invoke(handler, { query: { venue_id: '77', status: 'open', format: 'fincen-csv' } });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.body).toContain('Overdue Player');
      expect(csvRes.body).toContain('overdue_day_15');

      const xmlRes = await invoke(handler, { query: { venue_id: '77', status: 'open', format: 'fincen-xml' } });
      expect(xmlRes.statusCode).toBe(200);
      expect(xmlRes.headers['content-type']).toContain('application/xml');
      expect(xmlRes.body).toContain('<fc2:EFilingBatchXML');
      expect(insertedAudit.length).toBe(2);

      // Invalid format refused
      const badFmt = await invoke(handler, { query: { venue_id: '77', format: 'pdf' } });
      expect(badFmt.statusCode).toBe(400);

      // Floor role refused from CTR FinCEN batch export
      boundary.staff = { id: 'flr-1', venue_id: 77, role: 'floor', display_name: 'Floor Guy' };
      const denied = await invoke(handler, { query: { venue_id: '77', format: 'fincen-csv' } });
      expect(denied.statusCode).toBe(403);
      expect(denied.body.error.code).toBe('EXPORT_FORBIDDEN');
    } finally {
      vi.useRealTimers();
    }
  });

  it('POST /api/reports/ctr-filings escalate_overdue logs commander_incidents idempotently without duplicates', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-15T18:00:00Z'));
      const incidents = [];
      const rows = [
        { id: '00000000-0000-4000-8000-000000000001', venue_id: 77, business_date: '2026-11-28', due_date: '2026-12-13', player_key: 'name:over', player_name: 'Overdue Player', total_cash_in: 14000, total_cash_out: 0, filed_at: null },
        { id: '00000000-0000-4000-8000-000000000002', venue_id: 77, business_date: '2026-12-02', due_date: '2026-12-17', player_key: 'name:warn', player_name: 'Warning Player', total_cash_in: 0, total_cash_out: 11500, filed_at: null },
        { id: '00000000-0000-4000-8000-000000000003', venue_id: 77, business_date: '2026-12-12', due_date: '2026-12-27', player_key: 'name:ok', player_name: 'On Track Player', total_cash_in: 10500, total_cash_out: 0, filed_at: null },
      ];
      boundary.client = createSchemaAwareSupabaseMock({
        fixtures: {
          commander_ctr_filings: rows,
          commander_incidents: (ctx) => {
            if (ctx.op === 'insert') {
              const row = { id: `inc-${incidents.length + 1}`, created_at: '2026-12-15T18:00:00Z', ...ctx.payload };
              incidents.push(row);
              return { data: row, error: null };
            }
            return { data: incidents, error: null };
          },
        },
      });

      const { default: handler } = await import('../../pages/api/reports/ctr-filings.js');
      const first = await invoke(handler, { method: 'POST', body: { venue_id: 77, action: 'escalate_overdue' } });
      expect(first.statusCode).toBe(200);
      expect(first.body.data).toMatchObject({ escalated_count: 2, skipped_existing_count: 0, warning_count: 1, overdue_count: 1 });
      expect(incidents).toHaveLength(2);
      expect(incidents[0].severity).toBe('critical');
      expect(incidents[0].description).toContain(ctrEscalationTag('00000000-0000-4000-8000-000000000001', 'overdue_day_15'));
      expect(incidents[1].severity).toBe('high');
      expect(incidents[1].description).toContain(ctrEscalationTag('00000000-0000-4000-8000-000000000002', 'warning_day_12'));

      // Second invocation must create ZERO duplicate incidents
      const second = await invoke(handler, { method: 'POST', body: { venue_id: 77, action: 'escalate_overdue' } });
      expect(second.statusCode).toBe(200);
      expect(second.body.data).toMatchObject({ escalated_count: 0, skipped_existing_count: 2 });
      expect(incidents).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// ITEMS #7 & #8 — Cage Reconciliation, Accounting Period Lock & Adjusting Entries
// ═════════════════════════════════════════════════════════════════════════════
describe('Items #7 & #8 — Cage Reconciliation, Period Lock & Manager Adjusting Entries', () => {
  it('computeCageReconciliation computes expected closing cash, variance, and reason requirement', () => {
    const balanced = computeCageReconciliation({
      startingBank: 10000,
      cashIn: 5000,
      timeRevenue: 600,
      tournamentFees: 400,
      rake: 250,
      cashOut: 4000,
      payouts: 1000,
      comps: 150,
      tokes: 100,
      countedCash: 11000,
      varianceThreshold: 25,
    });
    expect(balanced).toMatchObject({
      expected_closing_cash: 11000,
      counted_cash: 11000,
      variance: 0,
      abs_variance: 0,
      requires_reason: false,
      balanced: true,
    });

    const withinTolerance = computeCageReconciliation({
      startingBank: 5000,
      cashIn: 1000,
      cashOut: 500,
      countedCash: 5480,
      varianceThreshold: 25,
    });
    expect(withinTolerance).toMatchObject({
      expected_closing_cash: 5500,
      variance: -20,
      abs_variance: 20,
      requires_reason: false,
      balanced: false,
    });

    const overThreshold = computeCageReconciliation({
      startingBank: 5000,
      cashIn: 1000,
      cashOut: 500,
      countedCash: 5420,
      varianceThreshold: 25,
    });
    expect(overThreshold).toMatchObject({
      expected_closing_cash: 5500,
      variance: -80,
      abs_variance: 80,
      requires_reason: true,
      balanced: false,
    });
  });

  it('isBusinessDateLocked and assertBusinessDateUnlocked read commander_day_closes accurately', async () => {
    const sb = createSchemaAwareSupabaseMock({
      fixtures: {
        commander_day_closes: (ctx) => {
          const d = ctx.filters.find((f) => f.col === 'close_date')?.val;
          if (d === '2026-12-10') {
            return {
              data: { id: 'close-10', venue_id: 77, close_date: '2026-12-10', closed_by: 'mgr-1', closed_by_name: 'Dana Manager', created_at: '2026-12-11T04:00:00Z', totals: { adjustments: [] } },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      },
    });
    expect(await isBusinessDateLocked(sb, 77, '2026-12-10')).toBe(true);
    expect(await isBusinessDateLocked(sb, 77, '2026-12-11')).toBe(false);
    expect(await assertBusinessDateUnlocked(sb, 77, '2026-12-10')).toMatchObject({
      locked: true,
      closeId: 'close-10',
      closedByName: 'Dana Manager',
    });
  });

  it('POST /api/close-day enforces VARIANCE_REASON_REQUIRED (400), persists reconciliation + period_locked, and refuses duplicate/backdated overwrites (409 PERIOD_LOCKED)', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-12T22:00:00Z')); // business date 2026-12-12 in America/Chicago
      const closes = [
        {
          id: 'close-old',
          venue_id: 77,
          close_date: '2026-12-10',
          closed_by: 'mgr-1',
          closed_by_name: 'Dana Manager',
          created_at: '2026-12-11T03:00:00Z',
          totals: { period_locked: true, adjustments: [] },
        },
      ];
      boundary.client = createSchemaAwareSupabaseMock({
        fixtures: {
          commander_day_closes: (ctx) => {
            if (ctx.op === 'upsert') {
              const row = { id: `close-${closes.length + 1}`, created_at: new Date().toISOString(), ...ctx.payload };
              const idx = closes.findIndex((c) => c.close_date === row.close_date);
              if (idx >= 0) closes[idx] = row;
              else closes.push(row);
              return { data: row, error: null };
            }
            if (ctx.op === 'update') {
              const id = ctx.filters.find((f) => f.col === 'id')?.val;
              const target = closes.find((c) => c.id === id);
              if (target) Object.assign(target, ctx.payload);
              return { data: target || null, error: null };
            }
            const dateFilter = ctx.filters.find((f) => f.col === 'close_date')?.val;
            if (dateFilter) {
              const hit = closes.find((c) => c.close_date === dateFilter) || null;
              return { data: ctx.maybeSingle ? hit : (hit ? [hit] : []), error: null };
            }
            return { data: closes, error: null };
          },
          commander_tables: [],
          commander_table_sessions: [],
          commander_waitlist: [],
          commander_cashier_drawers: [],
          commander_cash_transactions: [
            { id: 1, venue_id: 77, type: 'buy_in', amount: 1000, payment_method: 'cash', voided_at: null, created_at: '2026-12-12T20:00:00Z' },
          ],
          commander_tournaments: [],
          commander_member_comp_log: [],
          commander_venue_settings: [{ venue_id: 77, room_open: true, desk_customization: { tc_config: { last_open_day: { business_date: '2026-12-12', opening_bank: 5000 } } } }],
        },
      });

      const { default: handler } = await import('../../pages/api/close-day.js');

      // 1. Over-threshold variance ($6,000 expected vs $5,900 counted -> -$100) without reason -> 400 VARIANCE_REASON_REQUIRED
      const refused = await invoke(handler, {
        method: 'POST',
        body: { venue_id: 77, counted_cash: 5900, variance_threshold: 25 },
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.body.error.code).toBe('VARIANCE_REASON_REQUIRED');
      expect(closes.find((c) => c.close_date === '2026-12-12')).toBeUndefined();

      // 2. With variance_reason supplied -> 200, persists reconciliation & period_locked
      const closed = await invoke(handler, {
        method: 'POST',
        body: {
          venue_id: 77,
          counted_cash: 5900,
          variance_threshold: 25,
          variance_reason: 'Verified $100 bill misfiled in secondary chip tray',
        },
      });
      expect(closed.statusCode).toBe(200);
      expect(closed.body.data.period_locked).toBe(true);
      expect(closed.body.data.reconciliation).toMatchObject({
        expected_closing_cash: 6000,
        counted_cash: 5900,
        variance: -100,
        requires_reason: true,
        variance_reason: 'Verified $100 bill misfiled in secondary chip tray',
      });
      expect(boundary.auditCalls.some((c) => c.action === 'close_day')).toBe(true);

      // 3. Duplicate rewrite of today's locked close without override -> 409 PERIOD_LOCKED
      const dup = await invoke(handler, {
        method: 'POST',
        body: { venue_id: 77, counted_cash: 6000 },
      });
      expect(dup.statusCode).toBe(409);
      expect(dup.body.error.code).toBe('PERIOD_LOCKED');

      // 4. Backdated rewrite of historical locked close (2026-12-10) -> ALWAYS 409 PERIOD_LOCKED
      const backdated = await invoke(handler, {
        method: 'POST',
        body: { venue_id: 77, close_date: '2026-12-10', counted_cash: 5000 },
      });
      expect(backdated.statusCode).toBe(409);
      expect(backdated.body.error.code).toBe('PERIOD_LOCKED');

      // 5. Manager Adjusting Entry validation refusals
      expect(validateAdjustingEntry({ close_date: '2026-12-10', category: 'cash_count_correction', amount_delta: 0, reason: 'Too short' }).error).toBeTruthy();
      const shortReason = await invoke(handler, {
        method: 'POST',
        body: { venue_id: 77, action: 'record_adjustment', close_date: '2026-12-10', category: 'cash_count_correction', amount_delta: 100, reason: 'short' },
      });
      expect(shortReason.statusCode).toBe(400);

      // Floor role refused from recording adjusting entry
      boundary.staff = { id: 'flr-1', venue_id: 77, role: 'floor', display_name: 'Floor' };
      const floorDenied = await invoke(handler, {
        method: 'POST',
        body: { venue_id: 77, action: 'record_adjustment', close_date: '2026-12-10', category: 'cash_count_correction', amount_delta: 100, reason: 'Recounted vault strap found next morning' },
      });
      expect(floorDenied.statusCode).toBe(403);

      // 6. Authorized Manager Adjusting Entry appends immutably + writes chained audit log
      boundary.staff = { id: 'mgr-1', venue_id: 77, role: 'manager', display_name: 'Dana Manager' };
      const adj1 = await invoke(handler, {
        method: 'POST',
        body: { venue_id: 77, action: 'record_adjustment', close_date: '2026-12-10', category: 'cash_count_correction', amount_delta: 100, reason: 'Found $100 strap in secondary cage tray during morning audit' },
      });
      expect(adj1.statusCode).toBe(201);
      expect(adj1.body.data.adjustments).toHaveLength(1);
      expect(adj1.body.data.adjustments_net_delta).toBe(100);
      expect(boundary.auditCalls.some((c) => c.action === 'close_day_adjusting_entry')).toBe(true);

      // Second adjusting entry appends without removing the first
      const adj2 = await invoke(handler, {
        method: 'POST',
        body: { venue_id: 77, action: 'record_adjustment', close_date: '2026-12-10', category: 'payout_correction', amount_delta: -25, reason: 'Corrected duplicate promo payout slip entry from night shift' },
      });
      expect(adj2.statusCode).toBe(201);
      expect(adj2.body.data.adjustments).toHaveLength(2);
      expect(adj2.body.data.adjustments_net_delta).toBe(75);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// ITEM #9 — Audit Retention, Lawful-Erasure Tombstones & Signed Daily Witness
// ═════════════════════════════════════════════════════════════════════════════
describe('Item #9 — Audit Retention, Tombstones & Cryptographic Daily Chain Witness', () => {
  const sampleAnchors = [
    { id: 1, venue_key: 77, anchor_date: '2026-12-10', head_seq: 120, head_hash: 'a'.repeat(64), verified: true, reason: null, anchored_at: '2026-12-10T04:35:00Z' },
    { id: 2, venue_key: 77, anchor_date: '2026-12-11', head_seq: 245, head_hash: 'b'.repeat(64), verified: true, reason: null, anchored_at: '2026-12-11T04:35:00Z' },
  ];

  it('defines explicit retention policy, classifies lawful_erasure_tombstone rows, and detects witness tampering', () => {
    expect(AUDIT_RETENTION_POLICY).toMatchObject({
      retention_years: 7,
      append_only_enforced: true,
      erasure_mechanism: 'lawful_erasure_tombstone',
    });

    const tomb = {
      id: 'row-tomb',
      chain_seq: 42,
      prev_hash: 'a'.repeat(64),
      entry_hash: 'c'.repeat(64),
      action: 'lawful_erasure_tombstone',
      metadata: { erasure_reason: 'CCPA Verified Deletion', redacted_fields: ['player_name', 'email'] },
      created_at: '2026-12-11T10:00:00Z',
    };
    const normal = { id: 'row-ok', chain_seq: 43, action: 'cash_out', metadata: {} };
    expect(isLawfulErasureTombstone(tomb)).toBe(true);
    expect(isLawfulErasureTombstone(normal)).toBe(false);
    const summary = summarizeErasureTombstones([tomb, normal]);
    expect(summary).toMatchObject({ count: 1, sequences: [42] });
    expect(summary.entries[0]).toMatchObject({ erasure_reason: 'CCPA Verified Deletion', chain_preserved: true });

    // Fails closed if signing secret is missing
    expect(() => buildAuditChainWitness({ venueId: 77, anchors: sampleAnchors, signingSecret: '' })).toThrow(/Signing Secret/i);

    const witness = buildAuditChainWitness({
      venueId: 77,
      anchors: sampleAnchors,
      signingSecret: TEST_SECRET,
      generatedAt: '2026-12-12T00:00:00Z',
    });
    expect(witness.signed).toBe(true);
    expect(witness.merkle_root).toMatch(/^[0-9a-f]{64}$/);
    expect(witness.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyAuditChainWitness(witness, TEST_SECRET)).toMatchObject({ valid: true, anchor_count: 2 });

    // Tamper tests: modified anchor hash, wrong secret, corrupted signature
    const tamperedAnchor = structuredClone(witness);
    tamperedAnchor.anchors[0].head_hash = 'f'.repeat(64);
    expect(verifyAuditChainWitness(tamperedAnchor, TEST_SECRET).valid).toBe(false);

    const tamperedVenue = { ...witness, venue_id: 99 };
    expect(verifyAuditChainWitness(tamperedVenue, TEST_SECRET).valid).toBe(false);

    expect(verifyAuditChainWitness(witness, 'wrong-secret').valid).toBe(false);
    expect(verifyAuditChainWitness({ ...witness, signature: '0'.repeat(64) }, TEST_SECRET).valid).toBe(false);
  });

  it('GET /api/reports/audit-witness fails closed without secret (503), enforces RBAC, and returns signed receipt', async () => {
    boundary.client = createSchemaAwareSupabaseMock({
      fixtures: {
        commander_audit_chain_anchors: sampleAnchors,
        commander_audit_logs: [],
      },
    });
    const { default: witnessHandler } = await import('../../pages/api/reports/audit-witness.js');

    // Missing secret -> 503 fail closed
    vi.stubEnv('COMMANDER_PIN_SESSION_SECRET', '');
    vi.stubEnv('SUPABASE_JWT_SECRET', '');
    const noSecret = await invoke(witnessHandler, { query: { venue_id: '77' } });
    expect(noSecret.statusCode).toBe(503);
    expect(noSecret.body.error.code).toBe('WITNESS_SECRET_UNAVAILABLE');

    // Floor role -> 403 EXPORT_FORBIDDEN
    vi.stubEnv('COMMANDER_PIN_SESSION_SECRET', TEST_SECRET);
    boundary.staff = { id: 'flr-1', venue_id: 77, role: 'floor' };
    const forbidden = await invoke(witnessHandler, { query: { venue_id: '77' } });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.body.error.code).toBe('EXPORT_FORBIDDEN');

    // Manager -> 200 signed + verified receipt with attachment header when download=1
    boundary.staff = { id: 'mgr-1', venue_id: 77, role: 'manager', display_name: 'Dana Manager' };
    const ok = await invoke(witnessHandler, { query: { venue_id: '77', download: '1' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.verification.valid).toBe(true);
    expect(ok.body.data.witness.signed).toBe(true);
    expect(ok.headers['content-disposition']).toContain('audit-chain-witness-venue-77-');
    expect(ok.headers['x-audit-witness-verified']).toBe('true');
  });

  it('regulatory-audit-pack and regulatory-packet embed retention_policy, erasure_tombstones, and signed chain_witness', async () => {
    vi.stubEnv('COMMANDER_PIN_SESSION_SECRET', TEST_SECRET);
    const tombRow = {
      id: '00000000-0000-4000-8000-000000000001',
      venue_id: 77,
      chain_seq: 1,
      prev_hash: 'GENESIS',
      entry_hash: 'a'.repeat(64),
      action: 'lawful_erasure_tombstone',
      action_category: 'admin',
      actor_name: 'Compliance Officer',
      actor_type: 'staff',
      status: 'success',
      changes: {},
      metadata: { lawful_erasure_tombstone: true, erasure_reason: 'Statutory Erasure', redacted_fields: ['player_name'] },
      created_at: '2026-12-10T15:00:00Z',
    };
    boundary.client = createSchemaAwareSupabaseMock({
      fixtures: {
        poker_venues: [{ id: 77, name: 'Club JAQK', timezone: 'America/Chicago' }],
        commander_audit_logs: (ctx) => (ctx.op === 'insert' ? { data: [ctx.payload], error: null } : { data: [tombRow], error: null }),
        commander_tax_events: [],
        commander_cash_transactions: [],
        commander_venue_settings: [{ venue_id: 77, desk_customization: {} }],
        commander_incidents: [],
        commander_tournaments: [],
        commander_audit_chain_anchors: sampleAnchors,
      },
      rpcHandlers: {
        commander_verify_audit_chain: () => ({
          data: [{ valid: true, checked: 1, head_seq: 1, head_hash: 'a'.repeat(64), historical_rows: 0 }],
          error: null,
        }),
      },
    });

    const { default: auditPackHandler } = await import('../../pages/api/reports/regulatory-audit-pack.js');
    const packRes = await invoke(auditPackHandler, {
      query: { venue_id: '77', startDate: '2026-12-01', endDate: '2026-12-12', format: 'json' },
    });
    expect(packRes.statusCode).toBe(200);
    expect(packRes.body.data.retention_policy.retention_years).toBe(7);
    expect(packRes.body.data.erasure_tombstones.count).toBe(1);
    expect(packRes.body.data.chain_witness.signed).toBe(true);
    expect(verifyAuditChainWitness(packRes.body.data.chain_witness, TEST_SECRET).valid).toBe(true);

    const { default: packetHandler } = await import('../../pages/api/exports/regulatory-packet.js');
    const pktRes = await invoke(packetHandler, { query: { date: '2026-12-10', format: 'json' } });
    expect(pktRes.statusCode).toBe(200);
    expect(pktRes.body.data.retention_policy.erasure_mechanism).toBe('lawful_erasure_tombstone');
    expect(pktRes.body.data.erasure_tombstones.count).toBe(1);
    expect(pktRes.body.data.chain_witness.signed).toBe(true);
    expect(pktRes.body.data.manifest.files.some((f) => f.file === '08-audit-retention-and-witness.json')).toBe(true);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// ITEM #10 — Role-Scoped Export Permissions & Chained Download Audit Log
// ═════════════════════════════════════════════════════════════════════════════
describe('Item #10 — Role-Scoped Export Permissions & Download Audit Log', () => {
  it('enforces the export RBAC matrix across floor, cage, manager, owner, and lower roles', () => {
    expect(EXPORT_ROLE_POLICY.hendon_mob).toContain('floor');
    expect(EXPORT_ROLE_POLICY.w2g).not.toContain('floor');
    expect(EXPORT_ROLE_POLICY.w2g).not.toContain('cashier');

    // Operational tier: floor allowed, dealer/brush/cashier blocked
    expect(assertExportPermission({ role: 'floor' }, 'hendon_mob').allowed).toBe(true);
    expect(assertExportPermission({ role: 'supervisor' }, 'table_utilization').allowed).toBe(true);
    expect(assertExportPermission({ role: 'dealer' }, 'hendon_mob').allowed).toBe(false);
    expect(assertExportPermission({ role: 'brush' }, 'waitlist').allowed).toBe(false);
    expect(assertExportPermission({ role: 'cashier' }, 'waitlist').allowed).toBe(false);

    // Financial tier: manager/cage/owner allowed, floor/dealer/cashier blocked
    expect(assertExportPermission({ role: 'cage' }, 'daily_summary').allowed).toBe(true);
    expect(assertExportPermission({ role: 'manager' }, 'ctr_filings').allowed).toBe(true);
    expect(assertExportPermission({ role: 'floor' }, 'daily_summary').allowed).toBe(false);
    expect(assertExportPermission({ role: 'cashier' }, 'revenue').allowed).toBe(false);

    // Sensitive compliance / tax / audit tier: manager/gm/owner/admin allowed; floor/cage/cashier/dealer/staff blocked
    for (const exportType of ['tax_compliance', 'w2g', 'tax_packet', 'regulatory_audit_pack', 'regulatory_packet', 'audit_logs', 'audit_witness']) {
      expect(assertExportPermission({ role: 'owner' }, exportType).allowed, `owner:${exportType}`).toBe(true);
      expect(assertExportPermission({ role: 'gm' }, exportType).allowed, `gm:${exportType}`).toBe(true);
      expect(assertExportPermission({ role: 'manager' }, exportType).allowed, `manager:${exportType}`).toBe(true);
      for (const blocked of ['floor', 'supervisor', 'cage', 'cashier', 'dealer', 'brush', 'staff', 'security', '']) {
        expect(assertExportPermission({ role: blocked }, exportType).allowed, `${blocked}:${exportType}`).toBe(false);
      }
    }

    // Unknown export type fails closed to owner/gm/admin
    expect(assertExportPermission({ role: 'manager' }, 'unknown_secret_dump').allowed).toBe(false);
    expect(assertExportPermission({ role: 'owner' }, 'unknown_secret_dump').allowed).toBe(true);
  });

  it('logExportAudit inserts a schema-valid chained audit record without leaking staff.id into user_id', async () => {
    const rpcAudits = [];
    const sb = createSchemaAwareSupabaseMock({
      rpcHandlers: {
        log_audit_event: (args) => {
          rpcAudits.push(args);
          return { data: 'audit-rpc-1', error: null };
        },
      },
      fixtures: {
        commander_audit_logs: (ctx) => ({ data: [ctx.payload], error: null }),
      },
    });
    const out = await logExportAudit(sb, {
      venueId: 77,
      staff: { id: 'pin-staff-1', venue_id: 77, role: 'manager', display_name: 'Dana' },
      exportType: 'daily_summary',
      format: 'csv',
      dateFrom: '2026-12-10',
      dateTo: '2026-12-10',
      rowCount: 42,
      action: 'export_daily_report',
    });
    expect(out.ok).toBe(true);
    expect(out.via).toBe('rpc');
    expect(rpcAudits).toHaveLength(1);
    expect(rpcAudits[0]).toMatchObject({
      p_venue_id: 77,
      p_staff_id: 'pin-staff-1',
      p_user_id: null,
      p_actor_type: 'staff',
      p_action: 'export_daily_report',
      p_action_category: 'export',
    });
    expect(rpcAudits[0].p_metadata).toMatchObject({
      export_type: 'daily_summary',
      format: 'csv',
      row_count: 42,
      actor_role: 'manager',
    });
  });

  it('blocks unauthorized roles on reports/export, regulatory-packet, regulatory-audit-pack, and hendon-mob', async () => {
    const { default: reportExport } = await import('../../pages/api/reports/export.js');
    const { default: regPacket } = await import('../../pages/api/exports/regulatory-packet.js');
    const { default: regAuditPack } = await import('../../pages/api/reports/regulatory-audit-pack.js');
    const { default: hendonMob } = await import('../../pages/api/exports/hendon-mob.js');

    boundary.staff = { id: 'dlr-1', venue_id: 77, role: 'dealer' };
    expect((await invoke(reportExport, { query: { venue_id: '77', date: '2026-12-10' } })).statusCode).toBe(403);
    expect((await invoke(regPacket, { query: { date: '2026-12-10' } })).statusCode).toBe(403);
    expect((await invoke(regAuditPack, { query: { venue_id: '77' } })).statusCode).toBe(403);
    expect((await invoke(hendonMob, { query: { tournament_id: 't-1' } })).statusCode).toBe(403);

    boundary.staff = { id: 'flr-1', venue_id: 77, role: 'floor' };
    expect((await invoke(reportExport, { query: { venue_id: '77', date: '2026-12-10' } })).statusCode).toBe(403);
    expect((await invoke(regPacket, { query: { date: '2026-12-10' } })).statusCode).toBe(403);
    expect((await invoke(regAuditPack, { query: { venue_id: '77' } })).statusCode).toBe(403);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// ITEM #11 — IRS IRIS CSV / FIRE 750-Char W-2G Batch Export & Delivery Receipt
// ═════════════════════════════════════════════════════════════════════════════
describe('Item #11 — IRS IRIS CSV, FIRE Fixed-Width W-2G Export & Delivery Receipts', () => {
  const sampleEvents = [
    {
      id: 'w2g-1',
      venue_id: 77,
      player_id: null,
      player_name: '=HYPERLINK("http://evil","Alice Winner")',
      event_type: 'tournament_win',
      event_date: '2026-07-04',
      gross_amount: 12000,
      buy_in: 500,
      net_amount: 11500,
      withholding_required: false,
      withholding_amount: 0,
      tin_status: 'on_file',
      w2g_generated: true,
      player_acknowledged: true,
      acknowledged_at: '2026-07-04T23:00:00Z',
      notes: '[Player: Alice Winner] [W2G-DELIVERY: method=handed; by=Dana Manager; by_id=mgr-1; at=2026-07-04T23:00:00Z]',
    },
    {
      id: 'w2g-2',
      venue_id: 77,
      player_id: null,
      player_name: 'Bob Refused',
      event_type: 'bad_beat_jackpot',
      event_date: '2026-08-15',
      gross_amount: 10000,
      buy_in: 0,
      net_amount: 10000,
      withholding_required: true,
      withholding_amount: 2400,
      tin_status: 'refused',
      w2g_generated: true,
      player_acknowledged: false,
      acknowledged_at: null,
      notes: '[Player: Bob Refused]',
    },
  ];
  const sampleVenue = {
    name: 'Club JAQK LLC',
    payer_ein: '12-3456789',
    address: '100 Main St, Austin, TX 78701',
    city: 'Austin',
    state: 'TX',
    zip: '78701',
  };

  it('builds formula-safe IRS IRIS W-2G CSV and validates delivery receipt notes tagging', () => {
    const irisCsv = buildIrsIrisW2gCsv(sampleEvents, sampleVenue);
    expect(irisCsv).toContain('Tax Year,Form Type,Payer Name,Payer TIN (EIN)');
    // Formula injection escaped
    expect(irisCsv).toContain(`"'=HYPERLINK(""http://evil"",""Alice Winner"")"`);
    expect(irisCsv).toContain('11500.00');
    expect(irisCsv).toContain('2400.00');
    expect(irisCsv).toContain('handed');

    const stamped = stampW2gDeliveryNotes('[Player: Bob Refused]', {
      deliveryMethod: 'emailed',
      deliveredByName: 'Dana Manager',
      deliveredById: 'mgr-1',
      deliveredAt: '2026-08-16T01:00:00Z',
    });
    expect(stamped).toContain('[Player: Bob Refused]');
    expect(
      parseW2gDeliveryReceipt({
        notes: stamped,
        player_acknowledged: true,
        acknowledged_at: '2026-08-16T01:00:00Z',
      })
    ).toEqual({
      acknowledged: true,
      acknowledged_at: '2026-08-16T01:00:00Z',
      delivery_method: 'emailed',
      delivered_by_name: 'Dana Manager',
      delivered_by: 'mgr-1',
      delivered_at: '2026-08-16T01:00:00Z',
    });
  });

  it('emits exact 750-character T, A, B..., C, F records with accurate Box 1, Box 4, and control totals', () => {
    const fireTxt = buildIrsFireW2gText(sampleEvents, sampleVenue, { year: 2026 });
    const lines = fireTxt.split('\r\n');
    expect(lines).toHaveLength(6);
    expect(lines.map((l) => l[0])).toEqual(['T', 'A', 'B', 'B', 'C', 'F']);
    for (const line of lines) {
      expect(line.length).toBe(IRS_FIRE_RECORD_LENGTH);
    }
    // T record: year 2026, TIN 123456789, 2 payees
    expect(lines[0].slice(1, 5)).toBe('2026');
    expect(lines[0].slice(6, 15)).toBe('123456789');
    expect(lines[0].slice(295, 303)).toBe('00000002');
    // A record: Type of Return 'W ', IRS Pub 1220 valid W-2G Amount Codes '12'
    // (1 = Box 1 Reportable Winnings, 2 = Box 4 Federal Income Tax Withheld)
    expect(lines[1].slice(25, 27)).toBe('W ');
    expect(lines[1].slice(27, 29)).toBe('12');
    // B1 record: $11,500.00 = 000001150000 cents (Amount 1 pos 55-66), $0 withheld (Amount 2 pos 67-78), Amount 4 zeroed, Date Won 20260704, Wager Code '5'
    expect(lines[2].slice(54, 66)).toBe('000001150000');
    expect(lines[2].slice(66, 78)).toBe('000000000000');
    expect(lines[2].slice(90, 102)).toBe('000000000000');
    expect(lines[2].slice(546, 547)).toBe('5');
    expect(lines[2].slice(547, 555)).toBe('20260704');
    // B2 record: $10,000.00 = 000001000000 cents (Amount 1), $2,400.00 withheld = 000000240000 cents (Amount 2 pos 67-78), Amount 4 zeroed, Wager Code '8'
    expect(lines[3].slice(54, 66)).toBe('000001000000');
    expect(lines[3].slice(66, 78)).toBe('000000240000');
    expect(lines[3].slice(90, 102)).toBe('000000000000');
    expect(lines[3].slice(546, 547)).toBe('8');
    // C record: 2 payees, Control Total 1 = $21,500.00 (pos 16-33), Control Total 2 = $2,400.00 (pos 34-51), Control Total 4 zeroed
    expect(lines[4].slice(1, 9)).toBe('00000002');
    expect(lines[4].slice(15, 33)).toBe('000000000002150000');
    expect(lines[4].slice(33, 51)).toBe('000000000000240000');
    expect(lines[4].slice(69, 87)).toBe('000000000000000000');
    // F record: 1 A-record, 2 total payees
    expect(lines[5].slice(1, 9)).toBe('00000001');
    expect(lines[5].slice(49, 57)).toBe('00000002');
  });

  it('GET /api/tax/w2g supports iris-csv & fire-txt with export RBAC, and POST record_delivery / PATCH tracks delivery receipts', async () => {
    const events = [
      {
        id: 'evt-100',
        venue_id: 77,
        player_id: null,
        event_type: 'tournament_win',
        event_date: '2026-07-04',
        gross_amount: 12000,
        buy_in: 500,
        net_amount: 11500,
        withholding_required: false,
        withholding_amount: 0,
        withholding_rate: null,
        tin_status: 'on_file',
        w2g_generated: true,
        player_acknowledged: false,
        acknowledged_at: null,
        notes: '[Player: Alice Winner] Verified ID',
        created_at: '2026-07-04T20:00:00Z',
      },
    ];
    const exportAudits = [];
    boundary.client = createSchemaAwareSupabaseMock({
      rpcHandlers: {
        log_audit_event: (args) => {
          exportAudits.push(args);
          return { data: `audit-w2g-${exportAudits.length}`, error: null };
        },
      },
      fixtures: {
        commander_tax_events: (ctx) => {
          if (ctx.op === 'update') {
            Object.assign(events[0], ctx.payload);
            return { data: events[0], error: null };
          }
          return { data: ctx.maybeSingle ? events[0] : events, error: null };
        },
        poker_venues: [{ id: 77, name: 'Club JAQK', address: '1 Main St', city: 'Austin', state: 'TX', zip: '78701' }],
        commander_venue_settings: [{ venue_id: 77, desk_customization: { tax_payer: { payer_name: 'Club JAQK LLC', payer_ein: '12-3456789' } } }],
        commander_audit_logs: (ctx) => {
          if (ctx.op === 'insert') exportAudits.push(ctx.payload);
          return { data: [ctx.payload], error: null };
        },
      },
    });

    const { default: w2gHandler } = await import('../../pages/api/tax/w2g.js');

    // Cashier is blocked from IRS batch e-file export (403 EXPORT_FORBIDDEN)
    boundary.staff = { id: 'cash-1', venue_id: 77, role: 'cashier', display_name: 'Casey Cashier' };
    const cashierDenied = await invoke(w2gHandler, { query: { venue_id: '77', year: '2026', format: 'iris-csv' } });
    expect(cashierDenied.statusCode).toBe(403);
    expect(cashierDenied.body.error.code).toBe('EXPORT_FORBIDDEN');

    // Manager can download IRIS CSV & FIRE TXT and both write export audit rows
    boundary.staff = { id: 'mgr-1', venue_id: 77, role: 'manager', display_name: 'Dana Manager' };
    const irisRes = await invoke(w2gHandler, { query: { venue_id: '77', year: '2026', format: 'iris-csv' } });
    expect(irisRes.statusCode).toBe(200);
    expect(irisRes.headers['content-type']).toContain('text/csv');
    expect(irisRes.body).toContain('Alice Winner');

    const fireRes = await invoke(w2gHandler, { query: { venue_id: '77', year: '2026', format: 'fire-txt' } });
    expect(fireRes.statusCode).toBe(200);
    expect(fireRes.headers['content-type']).toContain('text/plain');
    expect(fireRes.body.split('\r\n').every((l) => l.length === 750)).toBe(true);
    expect(exportAudits).toHaveLength(2);

    // Invalid delivery method rejected with 400
    const badMethod = await invoke(w2gHandler, {
      method: 'POST',
      body: { action: 'record_delivery', tax_event_id: 'evt-100', delivery_method: 'carrier_pigeon' },
    });
    expect(badMethod.statusCode).toBe(400);

    // Valid delivery receipt recorded and player tag preserved
    const delivered = await invoke(w2gHandler, {
      method: 'POST',
      body: { action: 'record_delivery', tax_event_id: 'evt-100', delivery_method: 'emailed' },
    });
    expect(delivered.statusCode).toBe(200);
    expect(delivered.body.data.delivery_receipt).toMatchObject({
      acknowledged: true,
      delivery_method: 'emailed',
      delivered_by: 'mgr-1',
      delivered_by_name: 'Dana Manager',
    });
    expect(events[0].player_acknowledged).toBe(true);
    expect(events[0].notes).toContain('[Player: Alice Winner]');
    expect(events[0].notes).toContain('[W2G-DELIVERY:');
    expect(boundary.auditCalls.some((c) => c.action === 'w2g_delivery_recorded')).toBe(true);

    // Pure stamp & parse round-trip
    expect(W2G_DELIVERY_METHODS).toEqual(['printed', 'handed', 'emailed']);
    const stamped = stampW2gDeliveryNotes('[Player: Jane] Note', {
      deliveryMethod: 'printed',
      deliveredById: 's-9',
      deliveredByName: 'Pat Mgr',
      deliveredAt: '2026-12-12T00:00:00Z',
    });
    expect(parseW2gDeliveryReceipt({ player_acknowledged: true, acknowledged_at: '2026-12-12T00:00:00Z', notes: stamped })).toMatchObject({
      acknowledged: true,
      delivery_method: 'printed',
      delivered_by: 's-9',
      delivered_by_name: 'Pat Mgr',
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// UI WIRING CHECKS
// ═════════════════════════════════════════════════════════════════════════════
describe('UI wiring for Items #6, #7, #8, #9, #11 uses SatinButton and has no raw dialog additions', () => {
  it('CurrencyReportsPanel renders escalation badges and FinCEN CSV/XML SatinButton actions', () => {
    const src = read('src/components/commander/reports/CurrencyReportsPanel.jsx');
    expect(src).toContain('SatinButton');
    expect(src).toContain('Day 12 Warning');
    expect(src).toContain('Day 15 Overdue');
    expect(src).toContain('FinCEN CSV');
    expect(src).toContain('FinCEN XML');
    expect(src).toContain("action: 'escalate_overdue'");
  });

  it('Close Day UI wires cage reconciliation inputs, mandatory variance reason, period lock banner, and adjusting entry form with SatinButton', () => {
    const src = [
      'pages/commander/close-day.js',
      'src/components/commander/close-day/CloseDayStep2ZReport.jsx',
      'src/components/commander/close-day/CloseDayHistoryModal.jsx',
      'src/components/commander/close-day/useDayAdjustment.js',
    ].map(read).join('\n');
    expect(src).toContain("from '../../src/components/commander/shared/Satin'");
    expect(src).toContain('computeCageReconciliation');
    expect(src).toContain('Starting Cage Bank ($)');
    expect(src).toContain('Variance Reason Required');
    expect(src).toContain('Record Adjusting Entry');
    expect(src).toContain("action: 'record_adjustment'");
    expect(src).not.toContain('role="dialog"');
  });

  it('Tax Compliance UI wires IRIS CSV, FIRE (.txt), Signed Chain Witness, and W-2G Delivery Receipt controls with SatinButton', () => {
    const src = read('pages/commander/reports/tax-compliance.js');
    expect(src).toContain("from '../../../src/components/commander/shared/Satin'");
    expect(src).toContain('Download IRS IRIS CSV');
    expect(src).toContain('Download IRS FIRE (.txt)');
    expect(src).toContain('Download Signed Chain Witness');
    expect(src).toContain('Record Player Receipt / Delivery');
    expect(src).toContain("action: 'record_delivery'");
  });
});
