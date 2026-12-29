/**
 * Phase-3 Lane C Comprehensive Unit, Multi-Tenant Isolation & Zero-PII/TIN Suite
 * Covers:
 *   - P3-05: Weekly Pre-Friday Full-Lifecycle Sandbox Canary (`pages/api/internal/sandbox-lifecycle-canary.js`)
 *   - P3-20: Rolling 24-Hour Title 31 / Form 8300 Cash Aggregation (`src/lib/commander/rolling24hTitle31.js`, `pages/api/cashier/title31.js`, `pages/api/cashier.js`)
 *   - P3-21: 1-Click Chargeback & Patron Dispute Defense Evidence Packet (`pages/api/cashier/dispute-evidence-packet.js`)
 *   - P3-30: 1-Click State Gaming / Charity Poker Regulator Inspection Binder (`pages/api/compliance/regulator-audit-binder.js`, `pages/commander/exports.js`)
 *   - P3-24: Unified Online-To-Live Club Arena <-> Club Commander Loyalty & Comp Tier Flywheel (`pages/api/loyalty/arena-flywheel.js`)
 *   - P3-25: Multi-Property Corporate Command Wallboard (`pages/api/reports/corporate-wallboard.js`, `pages/commander/corporate-wallboard.js`)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mintProbeTicket } from '../../src/lib/probe/ticket';
import {
  PRE_THRESHOLD_CENTS,
  CTR_STOP_CENTS,
  TITLE31_ROLLING_24H_STOP_CODE,
  evaluateRolling24hCashThresholds,
  fetchRolling24hPatronCash,
} from '../../src/lib/commander/rolling24hTitle31';
import { verifyDisputeEvidencePacket } from '../../pages/api/cashier/dispute-evidence-packet';
import { verifyRegulatorAuditBinder } from '../../pages/api/compliance/regulator-audit-binder';
import {
  RING_FENCE_NOTICE,
  POINTS_PER_LIVE_HOUR,
  computeArenaFlywheelTier,
} from '../../pages/api/loyalty/arena-flywheel';

const ROOT = join(__dirname, '..', '..');

const mockState = vi.hoisted(() => ({
  staff: null,
  user: null,
  tables: {},
  inserts: [],
  rpcHandler: null,
  rpcCalls: [],
}));

function buildInMemoryQuery(tableName) {
  const filters = [];
  let orExpr = null;
  let orderSpec = null;
  let rowLimit = null;
  let singleMode = false;

  const evaluateRows = () => {
    let rows = [...(mockState.tables[tableName] || [])].map((r) => ({ ...r }));

    for (const fn of filters) {
      rows = rows.filter(fn);
    }

    if (orExpr) {
      const clauses = String(orExpr).split(',').map((s) => s.trim()).filter(Boolean);
      rows = rows.filter((row) =>
        clauses.some((clause) => {
          const m = clause.match(/^([a-zA-Z0-9_]+)\.(eq|is)\.(.+)$/);
          if (!m) return true;
          const [, col, op, val] = m;
          if (op === 'is' && val === 'null') return row[col] === null || row[col] === undefined;
          return String(row[col] ?? '') === val;
        }),
      );
    }

    if (orderSpec) {
      const { col, ascending } = orderSpec;
      rows.sort((a, b) => {
        const av = a?.[col] ?? '';
        const bv = b?.[col] ?? '';
        if (av === bv) return 0;
        const cmp = String(av).localeCompare(String(bv));
        return ascending ? cmp : -cmp;
      });
    }

    if (rowLimit !== null) {
      rows = rows.slice(0, rowLimit);
    }

    if (singleMode) {
      return { data: rows[0] || null, error: null };
    }
    return { data: rows, error: null };
  };

  let selectColumns = null;
  const applySelectProjection = (out) => {
    if (!selectColumns || selectColumns === '*' || !out.data) return out;
    const cols = selectColumns
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !s.includes('('));
    if (cols.length === 0) return out;
    const project = (row) => {
      if (!row || typeof row !== 'object') return row;
      const picked = {};
      for (const c of cols) {
        if (c in row) picked[c] = row[c];
      }
      return picked;
    };
    return {
      ...out,
      data: Array.isArray(out.data) ? out.data.map(project) : project(out.data),
    };
  };

  const chain = {
    select(cols) {
      selectColumns = cols;
      return chain;
    },
    eq(col, val) {
      filters.push((r) => String(r?.[col]) === String(val));
      return chain;
    },
    neq(col, val) {
      filters.push((r) => String(r?.[col]) !== String(val));
      return chain;
    },
    in(col, vals) {
      const set = new Set((vals || []).map((v) => String(v)));
      filters.push((r) => set.has(String(r?.[col])));
      return chain;
    },
    is(col, val) {
      if (val === null) {
        filters.push((r) => r?.[col] === null || r?.[col] === undefined);
      } else {
        filters.push((r) => r?.[col] === val);
      }
      return chain;
    },
    not(col, op, val) {
      if (op === 'is' && val === null) {
        filters.push((r) => r?.[col] !== null && r?.[col] !== undefined);
      }
      return chain;
    },
    gte(col, val) {
      filters.push((r) => r?.[col] === undefined || String(r?.[col]) >= String(val));
      return chain;
    },
    lte(col, val) {
      filters.push((r) => r?.[col] === undefined || String(r?.[col]) <= String(val));
      return chain;
    },
    lt(col, val) {
      filters.push((r) => r?.[col] === undefined || String(r?.[col]) < String(val));
      return chain;
    },
    ilike(col, pattern) {
      const needle = String(pattern || '').replace(/%/g, '').toLowerCase();
      filters.push((r) => String(r?.[col] || '').toLowerCase().includes(needle));
      return chain;
    },
    like(col, pattern) {
      const needle = String(pattern || '').replace(/%/g, '');
      filters.push((r) => String(r?.[col] || '').includes(needle));
      return chain;
    },
    or(expr) {
      orExpr = expr;
      return chain;
    },
    order(col, opts = {}) {
      orderSpec = { col, ascending: opts.ascending !== false };
      return chain;
    },
    limit(n) {
      rowLimit = Number(n);
      return chain;
    },
    range(from, to) {
      const all = applySelectProjection(evaluateRows());
      const list = Array.isArray(all.data) ? all.data.slice(from, to + 1) : [];
      return Promise.resolve({ data: list, error: null });
    },
    maybeSingle() {
      singleMode = true;
      return Promise.resolve(applySelectProjection(evaluateRows()));
    },
    single() {
      singleMode = true;
      return Promise.resolve(applySelectProjection(evaluateRows()));
    },
    insert(payload) {
      const rows = Array.isArray(payload) ? payload : [payload];
      const inserted = rows.map((row, idx) => ({
        id: row.id || `ins-${mockState.inserts.length + idx + 1}`,
        created_at: row.created_at || new Date().toISOString(),
        ...row,
      }));
      mockState.inserts.push({ table: tableName, rows: inserted });
      if (!mockState.tables[tableName]) mockState.tables[tableName] = [];
      mockState.tables[tableName].push(...inserted);

      const insResult = {
        data: Array.isArray(payload) ? inserted : inserted[0],
        error: null,
        abortSignal() {
          return Promise.resolve({ data: inserted, error: null });
        },
        select() {
          return {
            maybeSingle: () => Promise.resolve({ data: inserted[0], error: null }),
            single: () => Promise.resolve({ data: inserted[0], error: null }),
            then: (onOk, onErr) => Promise.resolve({ data: inserted, error: null }).then(onOk, onErr),
          };
        },
        then(onOk, onErr) {
          return Promise.resolve({ data: inserted, error: null }).then(onOk, onErr);
        },
      };
      return insResult;
    },
    then(onOk, onErr) {
      return Promise.resolve(applySelectProjection(evaluateRows())).then(onOk, onErr);
    },
  };

  return chain;
}

function createFakeSupabase() {
  return {
    from(table) {
      return buildInMemoryQuery(table);
    },
    async rpc(fnName, params) {
      mockState.rpcCalls.push({ fnName, params });
      if (typeof mockState.rpcHandler === 'function') {
        return mockState.rpcHandler(fnName, params);
      }
      if (fnName === 'commander_member_cash_tag') {
        const m = (mockState.tables.commander_members || []).find(
          (row) => String(row.id) === String(params?.p_member_id) && String(row.venue_id) === String(params?.p_venue_id),
        );
        return { data: m ? `[MEMBER:${m.id}]` : null, error: null };
      }
      return { data: [], error: null };
    },
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => createFakeSupabase(),
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'test-service-role-key',
}));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => ({ ok: true })),
  logAudit: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
}));
vi.mock('../../src/lib/commander/closedDayGuard', () => ({
  isDayClosedForWrites: () => false,
  refuseIfDayClosed: async () => false,
  transactionDayIsClosed: async () => false,
  CLOSED_DAY_VOID_MESSAGE: 'Day Closed',
}));
vi.mock('../../src/lib/commander/auth', () => ({
  extractCommanderApiKey: () => '',
  guardCageSecondFactor: async () => true,
  verifyStaffSession: async () => (mockState.staff ? { staff: mockState.staff } : { error: { status: 401 } }),
  guardStaff: async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } });
      return null;
    }
    return mockState.staff;
  },
  guardUser: async (_req, res) => {
    if (!mockState.user) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' } });
      return null;
    }
    return mockState.user;
  },
}));

function invokeApi(handler, { method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
      return this;
    },
    status(c) {
      this.statusCode = c;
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
  return handler({ method, query, body, headers }, res).then(() => res);
}

const SAVED_ENV = { ...process.env };

beforeEach(() => {
  mockState.staff = {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: 'aaaa1111-1111-4111-8111-111111111111',
    linked_user_id: 'aaaa1111-1111-4111-8111-111111111111',
    venue_id: 101,
    role: 'owner',
    display_name: 'Owner Alex',
  };
  mockState.user = null;
  mockState.tables = {};
  mockState.inserts = [];
  mockState.rpcHandler = null;
  mockState.rpcCalls = [];
  process.env.COMMANDER_PIN_SESSION_SECRET = 'unit-test-witness-signing-secret-32bytes-minimum!!';
  process.env.CRON_SECRET = 'unit-test-cron-secret-value-2026';
  process.env.SUPABASE_JWT_SECRET = 'unit-test-jwt-secret-value-2026';
});

afterEach(() => {
  process.env = { ...SAVED_ENV };
});

describe('P3-05: Weekly Pre-Friday Full-Lifecycle Sandbox Canary', () => {
  it('enforces dual auth (503 unconfigured, 401 bad auth, 200 Bearer CRON_SECRET, 200 X-Probe-Ticket) and runs all 6 stages non-destructively', async () => {
    const {
      default: canaryHandler,
      runSandboxLifecycleCanary,
      CRON_JOB_NAME,
    } = await import('../../pages/api/internal/sandbox-lifecycle-canary.js');

    mockState.rpcHandler = (fnName, params) => {
      if (fnName === 'commander_rolling_24h_cash_aggregation') {
        expect(params).toEqual({
          p_venue_id: 1828,
          p_patron_key: '__canary_probe_nonexistent__',
          p_additional_cents: 1_000_100,
        });
        return {
          data: {
            cash_in_24h_cents: 0,
            cash_out_24h_cents: 0,
            projected_requires_ctr: true,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    };

    // 1. Direct pure/testable function check
    const directReport = await runSandboxLifecycleCanary(createFakeSupabase());
    expect(directReport.all_passed).toBe(true);
    expect(directReport.stage_count).toBe(6);
    expect(directReport.writes_executed).toBe(0);
    expect(directReport.stages.map((s) => s.stage)).toEqual([
      'waitlist_hazard_calibration',
      'time_billing_and_preset_guard',
      'tournament_payout_conservation',
      'w2g_tin_encryption_roundtrip',
      'title31_rolling_24h_rpc_probe',
      'close_day_sha256_root',
    ]);

    // 2. 503 when neither secret is configured
    delete process.env.CRON_SECRET;
    delete process.env.INTERNAL_API_KEY;
    delete process.env.SUPABASE_JWT_SECRET;
    const unconfigured = await invokeApi(canaryHandler, { method: 'GET' });
    expect(unconfigured.statusCode).toBe(503);
    expect(unconfigured.headers['cache-control']).toBe('private, no-store');

    // 3. 401 on invalid token
    process.env.CRON_SECRET = 'real-cron-secret';
    process.env.SUPABASE_JWT_SECRET = 'real-jwt-secret';
    const unauthorized = await invokeApi(canaryHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer wrong-secret' },
    });
    expect(unauthorized.statusCode).toBe(401);

    // 4. 200 via Bearer CRON_SECRET + records cron_execution_log
    const viaBearer = await invokeApi(canaryHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer real-cron-secret' },
    });
    expect(viaBearer.statusCode).toBe(200);
    expect(viaBearer.body.all_passed).toBe(true);
    expect(viaBearer.body.metadata.auth).toBe('cron-secret');
    expect(mockState.inserts).toHaveLength(1);
    expect(mockState.inserts[0].table).toBe('cron_execution_log');
    expect(mockState.inserts[0].rows[0]).toMatchObject({
      job_name: CRON_JOB_NAME,
      status: 'success',
    });

    // 5. 200 via X-Probe-Ticket
    const ticket = mintProbeTicket('real-jwt-secret');
    const viaTicket = await invokeApi(canaryHandler, {
      method: 'POST',
      headers: { 'x-probe-ticket': ticket },
    });
    expect(viaTicket.statusCode).toBe(200);
    expect(viaTicket.body.metadata.auth).toBe('hub-ticket');

    // 6. Returns 500 and logs status: 'error' when RPC stage fails so Open Claw alerts
    mockState.rpcHandler = () => ({ data: null, error: { message: 'rpc offline' } });
    const failing = await invokeApi(canaryHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer real-cron-secret' },
    });
    expect(failing.statusCode).toBe(500);
    expect(failing.body.status).toBe('error');
    const lastLog = mockState.inserts[mockState.inserts.length - 1].rows[0];
    expect(lastLog.status).toBe('error');
  });
});

describe('P3-20: Rolling 24-Hour Title 31 / Form 8300 Cash Aggregation', () => {
  it('aggregates cash-in and cash-out strictly separately per 31 CFR 1021.313', () => {
    expect(PRE_THRESHOLD_CENTS).toBe(800_000);
    expect(CTR_STOP_CENTS).toBe(1_000_000);

    // $6,000 cash-in + $5,500 cash-out -> neither side reaches $8,000 or >$10,000!
    const splitSides = evaluateRolling24hCashThresholds({
      cashIn24hCents: 600_000,
      cashOut24hCents: 550_000,
    });
    expect(splitSides.pre_threshold_alert).toBe(false);
    expect(splitSides.projected_requires_ctr).toBe(false);
    expect(splitSides.tier).toBe('below_threshold');

    // Exactly $8,000 triggers pre-threshold alert, NOT CTR stop
    const at8k = evaluateRolling24hCashThresholds({
      cashIn24hCents: 500_000,
      additionalInCents: 300_000,
    });
    expect(at8k.pre_threshold_alert).toBe(true);
    expect(at8k.projected_requires_ctr).toBe(false);
    expect(at8k.tier).toBe('pre_threshold_8k');

    // Exactly $10,000.00 is NOT a CTR under 31 CFR 1021.311 ("more than $10,000")
    const exact10k = evaluateRolling24hCashThresholds({
      cashIn24hCents: 600_000,
      additionalInCents: 400_000,
    });
    expect(exact10k.pre_threshold_alert).toBe(true);
    expect(exact10k.projected_requires_ctr).toBe(false);

    // $10,000.01 triggers mandatory CTR stop
    const above10k = evaluateRolling24hCashThresholds({
      cashOut24hCents: 600_000,
      additionalOutCents: 400_001,
    });
    expect(above10k.cash_out_requires_ctr).toBe(true);
    expect(above10k.projected_requires_ctr).toBe(true);
    expect(above10k.tier).toBe('ctr_required');
  });

  it('attaches rolling_24h on GET /api/cashier/title31 and enforces $8k alert + >$10k stop on POST /api/cashier', async () => {
    const { default: title31Handler } = await import('../../pages/api/cashier/title31.js');
    const { default: cashierHandler } = await import('../../pages/api/cashier.js');

    const memberId = '22222222-2222-4222-8222-222222222222';
    const recentIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();

    mockState.tables.commander_members = [
      {
        id: memberId,
        venue_id: 101,
        first_name: 'Jordan',
        last_name: 'Stacks',
        id_type: null,
        id_number: null,
        id_expiry: null,
      },
    ];
    mockState.tables.commander_cash_transactions = [
      {
        id: 'tx-prev-1',
        venue_id: 101,
        player_name: 'Jordan Stacks',
        type: 'buy_in',
        amount: 6500,
        payment_method: 'cash',
        notes: `[MEMBER:${memberId}]`,
        voided_at: null,
        created_at: recentIso,
      },
    ];

    // Graceful fallback when RPC is unmocked: reads trailing-24h transactions cleanly
    const fallbackSummary = await fetchRolling24hPatronCash(createFakeSupabase(), {
      venueId: 101,
      memberId,
      additionalCents: 200_000,
    });
    expect(fallbackSummary.cash_in_24h_cents).toBe(650_000);
    expect(fallbackSummary.projected_cash_in_24h_cents).toBe(850_000);
    expect(fallbackSummary.pre_threshold_alert).toBe(true);
    expect(fallbackSummary.projected_requires_ctr).toBe(false);

    // GET /api/cashier/title31?venue_id=101&member_id=... includes rolling_24h
    const getRes = await invokeApi(title31Handler, {
      method: 'GET',
      query: { venue_id: '101', member_id: memberId },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.rolling_24h).toMatchObject({
      cash_in_24h_cents: 650_000,
      projected_requires_ctr: false,
    });

    // POST /api/cashier adding $2,000 -> total $8,500 -> succeeds (201) with rolling_24h_alert
    const alertPost = await invokeApi(cashierHandler, {
      method: 'POST',
      headers: { 'x-idempotency-key': 'idem-rolling-8500-test' },
      body: {
        venue_id: 101,
        member_id: memberId,
        player_name: 'Jordan Stacks',
        type: 'buy_in',
        amount: 2000,
        payment_method: 'cash',
      },
    });
    expect(alertPost.statusCode).toBe(201);
    expect(alertPost.body.rolling_24h_alert).toMatchObject({
      code: 'TITLE31_ROLLING_24H_PRE_THRESHOLD_8K',
      projected_cash_in_24h_cents: 850_000,
    });

    // POST /api/cashier adding another $2,000 -> projected $10,500 without verified ID/TIN -> 422 stop!
    const blockedPost = await invokeApi(cashierHandler, {
      method: 'POST',
      headers: { 'x-idempotency-key': 'idem-rolling-10500-blocked' },
      body: {
        venue_id: 101,
        member_id: memberId,
        player_name: 'Jordan Stacks',
        type: 'buy_in',
        amount: 2000,
        payment_method: 'cash',
      },
    });
    expect(blockedPost.statusCode).toBe(422);
    expect(blockedPost.body.code).toBe(TITLE31_ROLLING_24H_STOP_CODE);

    // Put valid non-expired ID + TIN on file -> allowed (201)!
    mockState.tables.commander_members[0].id_type = 'drivers_license';
    mockState.tables.commander_members[0].id_number = 'DL-99887766';
    mockState.tables.commander_members[0].id_expiry = '2030-12-31';
    mockState.tables.commander_tax_events = [
      {
        id: 'tax-verified-1',
        venue_id: 101,
        member_id: memberId,
        tin_status: 'verified',
        tin_ciphertext_v1: 'v1:encrypted',
        tin_last4: '6789',
      },
    ];

    const verifiedPost = await invokeApi(cashierHandler, {
      method: 'POST',
      headers: { 'x-idempotency-key': 'idem-rolling-10500-verified' },
      body: {
        venue_id: 101,
        member_id: memberId,
        player_name: 'Jordan Stacks',
        type: 'buy_in',
        amount: 2000,
        payment_method: 'cash',
      },
    });
    expect(verifiedPost.statusCode).toBe(201);
    expect(verifiedPost.body.rolling_24h_alert).toMatchObject({
      code: 'TITLE31_ROLLING_24H_CTR_THRESHOLD',
      projected_requires_ctr: true,
    });
  }, 25_000);
});

describe('P3-21: 1-Click Chargeback & Patron Dispute Defense Evidence Packet', () => {
  it('enforces manager/owner RBAC, denies cross-venue access, redacts raw ID/TIN/address/storage URLs, and signs with HMAC-SHA256', async () => {
    const { default: disputeHandler } = await import('../../pages/api/cashier/dispute-evidence-packet.js');

    const memberId = '33333333-3333-4333-8333-333333333333';
    mockState.tables.commander_cash_transactions = [
      {
        id: '10101010-1010-4010-8010-101010101010',
        venue_id: 101,
        table_number: 4,
        seat_number: 2,
        type: 'buy_in',
        amount: 2500,
        chip_count: 2500,
        payment_method: 'card',
        created_at: '2026-12-27T15:00:30.000Z',
        processed_by: 'staff-cage-1',
        voided_at: null,
        notes: `[MEMBER:${memberId}] Cage Card Sale`,
      },
      {
        id: '20202020-2020-4020-8020-202020202020',
        venue_id: 202,
        type: 'buy_in',
        amount: 1000,
        payment_method: 'cash',
        created_at: '2026-12-27T15:00:30.000Z',
      },
    ];
    mockState.tables.commander_members = [
      {
        id: memberId,
        venue_id: 101,
        member_number: 'M-1042',
        membership_tier: 'Gold',
        membership_status: 'active',
        id_type: 'drivers_license',
        id_state: 'TX',
        id_number: 'SECRET-RAW-DL-88442211',
        id_expiry: '2029-08-15',
        address: '742 Evergreen Terrace Austin TX',
        id_front_storage_path: 'private-bucket/id-front-secret.jpg',
        id_back_storage_path: 'private-bucket/id-back-secret.jpg',
        waiver_signature_storage_path: 'private-bucket/waiver-sig-secret.png',
        id_images_captured_at: '2026-10-01T12:00:00.000Z',
        waiver_signed_at: '2026-10-01T12:01:00.000Z',
        waiver_version: 'v2',
      },
    ];
    mockState.tables.commander_tax_events = [
      {
        id: 'tax-ev-1',
        venue_id: 101,
        member_id: memberId,
        signature_sha256: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
        signed_at: '2026-12-27T15:00:25.000Z',
        player_acknowledged: true,
        tin_ciphertext_v1: 'v1:SUPER_SECRET_TIN_CIPHERTEXT',
      },
    ];
    mockState.tables.commander_audit_logs = [
      {
        id: 'aud-1',
        venue_id: 101,
        action: 'cashier_buy_in',
        action_category: 'cashier',
        actor_type: 'staff',
        staff_id: 'staff-cage-1',
        target_type: 'commander_cash_transactions',
        target_id: '10101010-1010-4010-8010-101010101010',
        status: 'success',
        chain_seq: 42,
        prev_hash: '0000',
        entry_hash: '1111',
        metadata: {
          amount: 2500,
          dual_custody_approver_id: 'mgr-2',
          id_number: 'SECRET-RAW-DL-88442211',
          tin: '999-88-7777',
        },
        created_at: '2026-12-27T15:00:31.000Z',
      },
    ];
    mockState.tables.commander_venue_settings = [
      {
        venue_id: 101,
        nvr_camera_map: {
          provider: 'unifi_protect',
          base_url: 'https://nvr.austinclub.example',
          tables: { '4': 'cam-pit-table-4' },
        },
      },
    ];

    // 1. Cashier role is denied (owner/manager only)
    mockState.staff.role = 'cashier';
    const cashierDenied = await invokeApi(disputeHandler, {
      method: 'GET',
      query: { venue_id: '101', transaction_id: '10101010-1010-4010-8010-101010101010' },
    });
    expect(cashierDenied.statusCode).toBe(403);

    // 2. Cross-venue query is denied
    mockState.staff.role = 'manager';
    const crossVenueDenied = await invokeApi(disputeHandler, {
      method: 'GET',
      query: { venue_id: '202', transaction_id: '20202020-2020-4020-8020-202020202020' },
    });
    expect(crossVenueDenied.statusCode).toBe(403);

    const foreignTxDenied = await invokeApi(disputeHandler, {
      method: 'GET',
      query: { venue_id: '101', transaction_id: '20202020-2020-4020-8020-202020202020' },
    });
    expect(foreignTxDenied.statusCode).toBe(403);

    // 3. Authorized manager retrieves signed evidence packet with strict PII/TIN redaction
    const okRes = await invokeApi(disputeHandler, {
      method: 'GET',
      query: { venue_id: '101', transaction_id: '10101010-1010-4010-8010-101010101010' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers['cache-control']).toBe('private, no-store');

    const packet = okRes.body.data;
    expect(packet.transaction.id).toBe('10101010-1010-4010-8010-101010101010');
    expect(packet.patron_verification).toMatchObject({
      member_id: memberId,
      member_number: 'M-1042',
      id_type: 'drivers_license',
      id_state: 'TX',
      id_expiry: '2029-08-15',
      id_verified: true,
      pii_redacted: true,
    });
    expect(packet.esignature_proof.tablet_signature_sha256).toBe(
      'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    );
    expect(packet.surveillance_bookmark.t_minus_30s_utc).toBe('2026-12-27T15:00:00.000Z');
    expect(packet.surveillance_bookmark.clip_jump_url).toContain('https://nvr.austinclub.example/protect/timelapse/cam-pit-table-4');

    // Verify zero leakage of raw ID number, TIN, address, or storage paths anywhere in JSON
    const serialized = JSON.stringify(okRes.body);
    expect(serialized).not.toContain('SECRET-RAW-DL-88442211');
    expect(serialized).not.toContain('SUPER_SECRET_TIN_CIPHERTEXT');
    expect(serialized).not.toContain('999-88-7777');
    expect(serialized).not.toContain('742 Evergreen Terrace');
    expect(serialized).not.toContain('private-bucket/');

    // Cryptographic signature verifies and detects tampering
    expect(verifyDisputeEvidencePacket(packet, process.env.COMMANDER_PIN_SESSION_SECRET)).toBe(true);
    expect(
      verifyDisputeEvidencePacket(
        { ...packet, transaction: { ...packet.transaction, amount: 9999 } },
        process.env.COMMANDER_PIN_SESSION_SECRET,
      ),
    ).toBe(false);
  });
});

describe('P3-30: 1-Click State Gaming / Charity Poker Regulator Inspection Binder', () => {
  it('compiles all 5 statutory sections, enforces cross-venue & RBAC guards, leaks ZERO TINs or SAR narratives, and wires into exports.js', async () => {
    const { default: binderHandler } = await import('../../pages/api/compliance/regulator-audit-binder.js');

    mockState.tables.poker_venues = [
      { id: 101, name: 'Lone Star Social Poker Club', city: 'Austin', state: 'TX', timezone: 'America/Chicago', venue_type: 'social_club' },
    ];
    mockState.tables.commander_venue_settings = [
      {
        venue_id: 101,
        jurisdiction_preset: 'texas_social_club',
        texas_compliance_mode: true,
        charity_max_buyin: null,
        time_billing_rate: 12,
        hard_stop_enabled: false,
      },
    ];
    mockState.tables.commander_day_closes = [
      {
        id: 'close-1',
        venue_id: 101,
        close_date: '2026-12-26',
        closed_by: 'mgr-1',
        totals: { expected_cash: 15000, counted_cash: 15000, cash_variance: 0, period_locked: true },
        created_at: '2026-12-27T05:00:00.000Z',
      },
    ];
    mockState.tables.commander_game_types = [
      { id: 'gt-1', venue_id: 101, name: '1/3 NLH', stakes: '1/3', rake_type: 'time', rake_percent: 0, rake_cap: 0, time_rate: 12, is_active: true },
    ];
    mockState.tables.commander_games = [
      { id: 'g-1', venue_id: 101, game_type: 'NLH', stakes: '1/3', status: 'running', settings: { rake_percent: 0 } },
    ];
    mockState.tables.commander_self_exclusions = [
      {
        id: 'se-1',
        venue_id: 101,
        player_id: 'secret-patron-uuid',
        exclusion_type: 'self_exclusion',
        exclusion_status: 'active',
        scope: 'venue_group',
        reason: 'PRIVATE_PATRON_REASON_DO_NOT_LEAK',
        lifted_at: null,
        created_at: '2026-12-20T12:00:00.000Z',
      },
    ];
    mockState.tables.commander_tax_events = [
      {
        id: 'w2g-1',
        venue_id: 101,
        event_date: '2026-12-26',
        event_type: 'tournament_win',
        gross_amount: 8500,
        buy_in: 500,
        net_amount: 8000,
        withholding_required: true,
        withholding_amount: 1920,
        w2g_generated: true,
        tin_ciphertext_v1: 'v1:SECRET_W2G_CIPHERTEXT_999',
        tin_last4: '4321',
        notes: 'SSN 123-45-4321 CONFIDENTIAL',
      },
    ];
    mockState.tables.commander_ctr_filings = [
      {
        id: 'ctr-1',
        venue_id: 101,
        business_date: '2026-12-26',
        due_date: '2027-01-10',
        filed_at: '2026-12-27T01:00:00.000Z',
        player_name: 'CONFIDENTIAL_CTR_SUBJECT_NAME',
        bsa_id: 'BSA-SECRET-777',
        total_cash_in: 12500,
        total_cash_out: 0,
      },
    ];
    mockState.tables.commander_fincen_sar_cases = [
      {
        id: 'sar-1',
        venue_id: 101,
        status: 'investigating',
        subject_name: 'CONFIDENTIAL_SAR_SUBJECT',
        narrative: 'HIGHLY_CONFIDENTIAL_SAR_NARRATIVE_31_USC_5318',
        detected_at: '2026-12-25T18:00:00.000Z',
      },
    ];
    mockState.tables.commander_tournaments = [
      {
        id: 'tourn-done-1',
        venue_id: 101,
        name: 'Friday Championship',
        status: 'completed',
        buyin_amount: 200,
        buyin_fee: 30,
        rebuy_amount: 200,
        addon_amount: 100,
        guaranteed_pool: 1000,
        actual_prizepool: 1000,
        current_entries: 5,
        scheduled_start: '2026-12-26T19:00:00.000Z',
        ended_at: '2026-12-27T01:00:00.000Z',
      },
    ];
    mockState.tables.commander_tournament_entries = [
      { id: 'te-1', tournament_id: 'tourn-done-1', status: 'eliminated', payout_amount: 600, bounty_winnings: 0 },
      { id: 'te-2', tournament_id: 'tourn-done-1', status: 'eliminated', payout_amount: 400, bounty_winnings: 0 },
      { id: 'te-3', tournament_id: 'tourn-done-1', status: 'eliminated', payout_amount: 0, bounty_winnings: 0 },
      { id: 'te-4', tournament_id: 'tourn-done-1', status: 'eliminated', payout_amount: 0, bounty_winnings: 0 },
      { id: 'te-5', tournament_id: 'tourn-done-1', status: 'eliminated', payout_amount: 0, bounty_winnings: 0 },
    ];

    // Cross-venue denial
    const crossDenied = await invokeApi(binderHandler, {
      method: 'GET',
      query: { venue_id: '999', from: '2026-12-01', to: '2026-12-27' },
    });
    expect(crossDenied.statusCode).toBe(403);

    // Non-manager denial
    mockState.staff.role = 'floor';
    const floorDenied = await invokeApi(binderHandler, {
      method: 'GET',
      query: { venue_id: '101', from: '2026-12-01', to: '2026-12-27' },
    });
    expect(floorDenied.statusCode).toBe(403);

    mockState.staff.role = 'owner';
    const res = await invokeApi(binderHandler, {
      method: 'GET',
      query: { venue_id: '101', from: '2026-12-01', to: '2026-12-27' },
    });
    expect(res.statusCode).toBe(200);

    const binder = res.body.data;
    expect(binder.close_day_seals.closed_days_count).toBe(1);
    expect(binder.jurisdiction_compliance).toMatchObject({
      jurisdiction_preset: 'texas_social_club',
      texas_compliance_mode: true,
      adheres_to_preset_rules: true,
      violations_count: 0,
    });
    expect(binder.responsible_gaming_proof).toMatchObject({
      active_self_exclusion_roster_count: 1,
      patron_pii_included: false,
    });
    expect(binder.statutory_tax_and_aml_summary).toMatchObject({
      w2g_event_count: 1,
      federal_tax_withheld_total_usd: 1920,
      title31_ctr_count: 1,
      raw_tins_redacted: true,
      sar_narratives_redacted: true,
    });
    expect(binder.statutory_tax_and_aml_summary.sar_filing_status_counts).toMatchObject({
      total_cases: 1,
      investigating: 1,
    });
    expect(binder.tournament_prize_conservation).toMatchObject({
      completed_tournaments_count: 1,
      total_collected_pool_usd: 1000,
      total_paid_or_credited_pool_usd: 1000,
      conservation_delta_usd: 0,
      all_events_conserved: true,
    });

    // Zero TIN, SSN, patron PII, or SAR narrative leakage
    const rawJson = JSON.stringify(res.body);
    expect(rawJson).not.toContain('SECRET_W2G_CIPHERTEXT_999');
    expect(rawJson).not.toContain('123-45-4321');
    expect(rawJson).not.toContain('CONFIDENTIAL_CTR_SUBJECT_NAME');
    expect(rawJson).not.toContain('CONFIDENTIAL_SAR_SUBJECT');
    expect(rawJson).not.toContain('HIGHLY_CONFIDENTIAL_SAR_NARRATIVE_31_USC_5318');
    expect(rawJson).not.toContain('PRIVATE_PATRON_REASON_DO_NOT_LEAK');

    expect(verifyRegulatorAuditBinder(binder, process.env.COMMANDER_PIN_SESSION_SECRET)).toBe(true);

    // UI Export wiring check
    const exportsPageSrc = readFileSync(join(ROOT, 'pages/commander/exports.js'), 'utf8');
    expect(exportsPageSrc).toContain('/api/commander/compliance/regulator-audit-binder');
    expect(exportsPageSrc).toContain('Regulator Inspection Binder');
  });
});

describe('P3-24: Unified Online-To-Live Club Arena <-> Club Commander Loyalty & Comp Tier Flywheel', () => {
  it('computes Bronze/Silver/Gold/Platinum/Diamond tiers (1 live hr = 25 pts), supports player & staff auth, and enforces real-money ring-fencing', async () => {
    const { default: flywheelHandler } = await import('../../pages/api/loyalty/arena-flywheel.js');

    expect(POINTS_PER_LIVE_HOUR).toBe(25);
    expect(computeArenaFlywheelTier({ liveHours: 0 }).vip_tier).toBe('Bronze');
    expect(computeArenaFlywheelTier({ liveHours: 10 }).vip_tier).toBe('Silver'); // 250 pts
    expect(computeArenaFlywheelTier({ liveHours: 40 }).vip_tier).toBe('Gold'); // 1000 pts
    expect(computeArenaFlywheelTier({ liveHours: 100 }).vip_tier).toBe('Platinum'); // 2500 pts
    expect(computeArenaFlywheelTier({ liveHours: 200 }).vip_tier).toBe('Diamond'); // 5000 pts

    const playerUserId = 'bbbb2222-2222-4222-8222-222222222222';
    const memberA = 'cccc3333-3333-4333-8333-333333333333';
    const memberB = 'dddd4444-4444-4444-8444-444444444444';

    mockState.tables.commander_members = [
      { id: memberA, venue_id: 101, user_id: playerUserId, total_hours_played: 20 },
      { id: memberB, venue_id: 202, user_id: playerUserId, total_hours_played: 16 },
    ];
    mockState.tables.commander_table_sessions = [
      { id: 's-1', venue_id: 101, member_id: memberA, duration_minutes: 1200, status: 'ended' }, // 20h
      { id: 's-2', venue_id: 202, member_id: memberB, duration_minutes: 1200, status: 'ended' }, // 20h => 40h = 1000 pts
    ];
    mockState.tables.profiles = [
      { id: playerUserId, display_name: 'Arena Grinder', total_hands_played: 4000, vip_tier: 'gold' }, // +200 pts => 1200 pts (Gold)
    ];

    // 1. Player Bearer auth
    mockState.staff = null;
    mockState.user = { id: playerUserId };
    const playerRes = await invokeApi(flywheelHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer player-jwt' },
    });
    expect(playerRes.statusCode).toBe(200);
    expect(playerRes.body.data).toMatchObject({
      auth_mode: 'player',
      vip_tier: 'Gold',
      live_hours: 40,
      live_tier_points: 1000,
      online_tier_points: 200,
      total_tier_points: 1200,
      partnered_venue_count: 2,
      real_money_ring_fenced: true,
      ring_fence_notice: RING_FENCE_NOTICE,
    });

    // Player cannot query another user's flywheel
    const crossUserDenied = await invokeApi(flywheelHandler, {
      method: 'GET',
      query: { user_id: 'eeee5555-5555-4555-8555-555555555555' },
      headers: { authorization: 'Bearer player-jwt' },
    });
    expect(crossUserDenied.statusCode).toBe(403);

    // 2. Staff lookup + cross-venue isolation
    mockState.user = null;
    mockState.staff = { id: 'staff-1', venue_id: 101, role: 'manager' };

    const staffCrossVenue = await invokeApi(flywheelHandler, {
      method: 'GET',
      query: { venue_id: '202', member_id: memberB },
      headers: { 'x-staff-session': 'signed-staff-session' },
    });
    expect(staffCrossVenue.statusCode).toBe(403);

    const staffForeignMember = await invokeApi(flywheelHandler, {
      method: 'GET',
      query: { venue_id: '101', member_id: memberB },
      headers: { 'x-staff-session': 'signed-staff-session' },
    });
    expect(staffForeignMember.statusCode).toBe(404);

    const staffOwnMember = await invokeApi(flywheelHandler, {
      method: 'GET',
      query: { venue_id: '101', member_id: memberA },
      headers: { 'x-staff-session': 'signed-staff-session' },
    });
    expect(staffOwnMember.statusCode).toBe(200);
    expect(staffOwnMember.body.data.real_money_ring_fenced).toBe(true);
    expect(staffOwnMember.body.data.ring_fence_notice).toBe(RING_FENCE_NOTICE);
  });
});

describe('P3-25: Multi-Property Corporate Command Wallboard', () => {
  it('strictly scopes regional director to authorized commander_staff venues, denies unauthorized venue_ids, and aggregates group totals', async () => {
    const { default: wallboardHandler } = await import('../../pages/api/reports/corporate-wallboard.js');
    const { businessDateKey } = await import('../../src/lib/commander/businessDate.js');

    const directorUserId = 'aaaa1111-1111-4111-8111-111111111111';
    const recentIso = new Date(Date.now() - 3600 * 1000).toISOString();
    const todayDate = businessDateKey(new Date());

    mockState.staff = {
      id: 'staff-dir-101',
      user_id: directorUserId,
      linked_user_id: directorUserId,
      venue_id: 101,
      role: 'manager',
    };

    // Director manages 101 and 202, NOT 303 (303 belongs to a different owner!)
    mockState.tables.commander_staff = [
      { id: 'staff-dir-101', venue_id: 101, user_id: directorUserId, role: 'manager', is_active: true },
      { id: 'staff-dir-202', venue_id: 202, user_id: directorUserId, role: 'owner', is_active: true },
      { id: 'staff-dir-inactive', venue_id: 404, user_id: directorUserId, role: 'manager', is_active: false },
      { id: 'staff-other-303', venue_id: 303, user_id: 'ffff9999-9999-4999-8999-999999999999', role: 'owner', is_active: true },
    ];
    mockState.tables.poker_venues = [
      { id: 101, name: 'Austin Flagship', city: 'Austin', state: 'TX' },
      { id: 202, name: 'Dallas North', city: 'Dallas', state: 'TX' },
      { id: 303, name: 'Competitor Club', city: 'Houston', state: 'TX' },
    ];
    mockState.tables.commander_tables = [
      { id: 't-101-1', venue_id: 101, status: 'in_use', max_seats: 9, mode: 'cash' },
      { id: 't-101-2', venue_id: 101, status: 'available', max_seats: 9, mode: 'cash' },
      { id: 't-202-1', venue_id: 202, status: 'in_use', max_seats: 9, mode: 'cash' },
      { id: 't-303-1', venue_id: 303, status: 'in_use', max_seats: 9, mode: 'cash' },
    ];
    mockState.tables.commander_table_seats = [
      ...Array.from({ length: 8 }, (_, idx) => ({
        venue_id: 101,
        table_number: 1,
        seat_number: idx + 1,
        status: 'occupied',
      })),
      ...Array.from({ length: 9 }, (_, idx) => ({
        venue_id: 202,
        table_number: 1,
        seat_number: idx + 1,
        status: 'occupied',
      })),
      ...Array.from({ length: 9 }, (_, idx) => ({
        venue_id: 303,
        table_number: 1,
        seat_number: idx + 1,
        status: 'occupied',
      })),
    ];
    mockState.tables.commander_waitlist = [
      { id: 'w-1', venue_id: 101, status: 'waiting' },
      { id: 'w-2', venue_id: 101, status: 'called' },
      { id: 'w-3', venue_id: 202, status: 'waiting' },
      { id: 'w-303', venue_id: 303, status: 'waiting' },
    ];
    mockState.tables.commander_cash_transactions = [
      { id: 'c-1', venue_id: 101, player_name: 'Structurer One', type: 'buy_in', amount: 4500, payment_method: 'cash', voided_at: null, created_at: recentIso },
      { id: 'c-2', venue_id: 101, player_name: 'Structurer One', type: 'buy_in', amount: 4500, payment_method: 'cash', voided_at: null, created_at: recentIso },
      { id: 'c-3', venue_id: 202, player_name: 'Time Buyer', type: 'time_purchase', amount: 240, payment_method: 'cash', voided_at: null, created_at: recentIso },
      { id: 'c-303', venue_id: 303, player_name: 'Secret Whale', type: 'buy_in', amount: 99000, payment_method: 'cash', voided_at: null, created_at: recentIso },
    ];
    mockState.tables.commander_day_closes = [
      { id: 'dc-1', venue_id: 202, close_date: todayDate, totals: { cash_variance: -45 } },
    ];
    mockState.tables.commander_duress_alerts = [
      { id: 'da-1', venue_id: 101, acknowledged_at: null, created_at: recentIso, surface: 'cage' },
    ];
    mockState.tables.commander_self_exclusions = [
      { id: 'se-202', venue_id: 202, exclusion_type: 'self_exclusion', exclusion_status: 'active', scope: 'venue_group', lifted_at: null, created_at: recentIso },
    ];

    // 1. Requesting an unauthorized venue_id (303) is strictly refused with 403!
    const unauthorizedFilter = await invokeApi(wallboardHandler, {
      method: 'GET',
      query: { venue_ids: '101,303' },
    });
    expect(unauthorizedFilter.statusCode).toBe(403);

    // 2. Default request returns ONLY authorized properties [101, 202] and NEVER leaks 303 or inactive 404
    const res = await invokeApi(wallboardHandler, { method: 'GET' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');

    const data = res.body.data;
    expect(data.authorized_venue_ids.sort()).toEqual([101, 202]);
    expect(data.properties.map((p) => p.venue_id)).toEqual([101, 202]);
    expect(JSON.stringify(data)).not.toContain('Competitor Club');

    expect(data.group_totals).toMatchObject({
      property_count: 2,
      active_tables: 2,
      seated_players: 17,
      waiting_list_count: 3,
      cash_in_24h_usd: 9000,
      time_drop_24h_usd: 240,
      total_drop_24h_usd: 9240,
      cage_variance_alerts: 1,
      active_duress_alerts: 1,
      active_structuring_alerts: 1,
      duress_and_structuring_alerts: 2,
      cross_venue_self_exclusion_hits: 1,
    });

    // 3. Terminal-only owner PIN session (no user_id) falls back strictly to [staff.venue_id]
    mockState.staff = {
      id: 'terminal-pin-only',
      user_id: null,
      linked_user_id: null,
      venue_id: 101,
      role: 'owner',
    };
    const terminalRes = await invokeApi(wallboardHandler, { method: 'GET' });
    expect(terminalRes.statusCode).toBe(200);
    expect(terminalRes.body.data.authorized_venue_ids).toEqual([101]);

    // 4. Verify UI wallboard page wiring
    const pageSrc = readFileSync(join(ROOT, 'pages/commander/corporate-wallboard.js'), 'utf8');
    expect(pageSrc).toContain('CommanderLayout');
    expect(pageSrc).toContain('useCommanderSync');
    expect(pageSrc).toContain('/api/commander/reports/corporate-wallboard');
    expect(pageSrc).toContain('#040D18');
    expect(pageSrc).toContain('#0A1829');
    expect(pageSrc).toContain('#445E77');
  });
});
