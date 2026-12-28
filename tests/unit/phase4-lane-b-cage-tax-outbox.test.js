/**
 * Phase-4 Lane B Comprehensive Unit & Contract Suite
 *
 * Covers all 7 Phase-4 Lane B deliverables:
 *   1. P4-06: Overnight Ghost-Seat & Stale Time-Session (>18h) Auto-Quarantine
 *   2. P4-11: Outstanding Cage Marker / Credit-Line Cash-Out Intercept
 *   3. P4-12: Blind Dual-Cashier Shift-Handoff Drawer Count & Variance Attestation
 *   4. P4-14: Unified Carded Cash-Game + Tournament + W-2G Annual CPA Win/Loss Statement
 *   5. P4-15: Automated Dealer Tip-Pool / Toke-Drop Digital Sign-Off & Payroll Export Integration
 *   6. P4-16: ISP-Outage Cage & Brush-Desk Degraded-Mode Outbox
 *   7. P4-26: Cage Express Pay QR Redemption API (EXPR1 HMAC-SHA256)
 */
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const mockState = vi.hoisted(() => ({
  staff: null,
  overrideSessions: new Map(),
  tables: {},
  rpcHandlers: {},
  selectColumnsLog: [],
  staffAuditLog: [],
  pulsesLog: [],
}));

function cloneRow(r) {
  return r && typeof r === 'object' ? JSON.parse(JSON.stringify(r)) : r;
}

function createInMemorySupabase() {
  const buildQuery = (tableName) => {
    let op = 'select';
    let writePayload = null;
    const predicates = [];
    let orderCol = null;
    let orderAsc = true;
    let limitCount = null;
    let singleMode = null;

    const getRows = () => {
      const list = Array.isArray(mockState.tables[tableName]) ? mockState.tables[tableName] : [];
      return list;
    };

    const applyPredicates = (rows) => rows.filter((r) => predicates.every((fn) => fn(r)));

    const execute = async () => {
      if (op === 'insert') {
        if (!Array.isArray(mockState.tables[tableName])) mockState.tables[tableName] = [];
        const items = Array.isArray(writePayload) ? writePayload : [writePayload];
        const inserted = items.map((item, idx) => ({
          id: item?.id || `${tableName}-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
          created_at: item?.created_at || new Date().toISOString(),
          ...cloneRow(item),
        }));
        mockState.tables[tableName].push(...inserted);
        if (singleMode) {
          return { data: inserted[0] || null, error: null };
        }
        return { data: inserted, error: null };
      }

      if (op === 'update') {
        const list = getRows();
        const updated = [];
        for (let i = 0; i < list.length; i += 1) {
          if (predicates.every((fn) => fn(list[i]))) {
            list[i] = { ...list[i], ...cloneRow(writePayload) };
            updated.push(cloneRow(list[i]));
          }
        }
        if (singleMode) {
          return { data: updated[0] || null, error: null };
        }
        return { data: updated, error: null };
      }

      let matched = applyPredicates(getRows()).map(cloneRow);
      if (orderCol) {
        matched.sort((a, b) => {
          const va = String(a?.[orderCol] ?? '');
          const vb = String(b?.[orderCol] ?? '');
          return orderAsc ? va.localeCompare(vb) : vb.localeCompare(va);
        });
      }
      if (limitCount !== null) {
        matched = matched.slice(0, limitCount);
      }
      if (singleMode) {
        return { data: matched[0] ?? null, error: null };
      }
      return { data: matched, error: null };
    };

    const builder = {
      select(cols = '*') {
        mockState.selectColumnsLog.push({ table: tableName, columns: String(cols) });
        return builder;
      },
      insert(payload) {
        op = 'insert';
        writePayload = payload;
        return builder;
      },
      update(payload) {
        op = 'update';
        writePayload = payload;
        return builder;
      },
      eq(col, val) {
        predicates.push((r) => String(r?.[col]) === String(val));
        return builder;
      },
      neq(col, val) {
        predicates.push((r) => String(r?.[col]) !== String(val));
        return builder;
      },
      in(col, vals) {
        const set = new Set((vals || []).map(String));
        predicates.push((r) => set.has(String(r?.[col])));
        return builder;
      },
      is(col, val) {
        predicates.push((r) => (val === null ? r?.[col] == null : r?.[col] === val));
        return builder;
      },
      gte(col, val) {
        predicates.push((r) => String(r?.[col] ?? '') >= String(val));
        return builder;
      },
      lte(col, val) {
        predicates.push((r) => String(r?.[col] ?? '') <= String(val));
        return builder;
      },
      lt(col, val) {
        predicates.push((r) => String(r?.[col] ?? '') < String(val));
        return builder;
      },
      gt(col, val) {
        predicates.push((r) => String(r?.[col] ?? '') > String(val));
        return builder;
      },
      ilike(col, pattern) {
        const escaped = String(pattern)
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          .replace(/%/g, '.*')
          .replace(/_/g, '.');
        const re = new RegExp(`^${escaped}$`, 'i');
        predicates.push((r) => re.test(String(r?.[col] ?? '')));
        return builder;
      },
      like(col, pattern) {
        const escaped = String(pattern)
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          .replace(/%/g, '.*');
        const re = new RegExp(`^${escaped}$`);
        predicates.push((r) => re.test(String(r?.[col] ?? '')));
        return builder;
      },
      or() {
        return builder;
      },
      order(col, opts = {}) {
        orderCol = col;
        orderAsc = opts.ascending !== false;
        return builder;
      },
      range(from, to) {
        limitCount = Math.max(0, Number(to) - Number(from) + 1);
        return builder;
      },
      limit(n) {
        limitCount = n;
        return builder;
      },
      maybeSingle() {
        singleMode = 'maybeSingle';
        return execute();
      },
      single() {
        singleMode = 'single';
        return execute();
      },
      then(onFulfilled, onRejected) {
        return execute().then(onFulfilled, onRejected);
      },
    };
    return builder;
  };

  return {
    from(tableName) {
      if (mockState.tables[tableName] === '__OMIT_TABLE__') {
        return null;
      }
      return buildQuery(tableName);
    },
    async rpc(fnName, args = {}) {
      if (typeof mockState.rpcHandlers[fnName] === 'function') {
        return mockState.rpcHandlers[fnName](args);
      }
      return { data: null, error: null };
    },
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => createInMemorySupabase(),
}));

vi.mock('../../src/lib/apiRateLimit', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    applyRateLimit: () => true,
  };
});

vi.mock('../../src/lib/commander/auth', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    guardStaff: async (_req, res) => {
      if (!mockState.staff) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return null;
      }
      return mockState.staff;
    },
    guardCageSecondFactor: async () => true,
    verifyStaffSession: async (reqLike) => {
      const token = reqLike?.headers?.['x-staff-session'];
      if (!token) return null;
      if (mockState.overrideSessions.has(String(token))) {
        return { staff: mockState.overrideSessions.get(String(token)) };
      }
      try {
        const parsed = JSON.parse(String(token));
        if (parsed && parsed.id && parsed.venue_id) return { staff: parsed };
      } catch {
        // invalid session
      }
      return null;
    },
  };
});

vi.mock('../../src/lib/commander/staffAudit', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    recordStaffAction: async (payload) => {
      mockState.staffAuditLog.push(payload);
    },
  };
});

vi.mock('../../src/lib/commander/audit', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    logAction: async () => {},
    logAudit: async () => {},
  };
});

vi.mock('../../src/lib/commander/venueRealtimePulse', () => ({
  fireServerVenuePulse: async (venueId, entities) => {
    mockState.pulsesLog.push({ venueId, entities });
    return { ok: true, count: Array.isArray(entities) ? entities.length : 1 };
  },
  emitServerVenuePulse: async () => ({ ok: true }),
  emitServerVenuePulses: async () => ({ ok: true }),
}));

import staleQuarantineHandler from '../../pages/api/floor/stale-session-quarantine';
import markerCheckHandler from '../../pages/api/cashier/marker-intercept-check';
import cashierHandler from '../../pages/api/cashier';
import blindShiftCountHandler from '../../pages/api/cashier/blind-shift-count';
import corporateWallboardHandler from '../../pages/api/reports/corporate-wallboard';
import memberWinLossHandler from '../../pages/api/members/[id]/win-loss-statement';
import tokeSettlementHandler from '../../pages/api/dealers/toke-settlement';
import exportsPayrollHandler, { aggregateVenuePayroll } from '../../pages/api/exports/payroll';
import staffPayrollHandler from '../../pages/api/staff/payroll';
import expressRedeemHandler from '../../pages/api/tournaments/[id]/express-redeem';

import { evaluateCashoutMarkerIntercept } from '../../src/lib/commander/cashier/markerCashoutIntercept';
import {
  buildAnnualPlayerWinLossStatement,
  buildPrintableAnnualWinLossHtml,
} from '../../src/lib/commander/printStructureSheet';
import {
  OUTBOX_GENESIS_HASH,
  cacheVenueMembersSnapshot,
  enqueueDeskCageOfflineAction,
  listDeskCageOfflineActions,
  purgeOfflineDeskCageState,
  replayDeskCageOfflineOutbox,
  searchOfflineCachedMembers,
  sha256HexSync,
  verifyDeskCageOutboxChain,
} from '../../src/lib/commander/offlineDeskCageOutbox';
import {
  mintExpressPayToken,
  verifyExpressPayToken,
} from '../../src/lib/commander/expressPayQr';

function createMockStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(idx) {
      return Array.from(map.keys())[idx] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
  };
}

async function invokeApi(handler, { method = 'GET', query = {}, body = undefined, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    rawBody: null,
    headersSent: false,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
      return this;
    },
    getHeader(k) {
      return this.headers[String(k).toLowerCase()];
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
      this.rawBody = payload;
      this.headersSent = true;
      return this;
    },
  };
  const req = {
    method,
    query,
    body,
    headers: {
      'x-forwarded-for': '127.0.0.1',
      ...headers,
    },
    socket: { remoteAddress: '127.0.0.1' },
  };
  await handler(req, res);
  return res;
}

const SAVED_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SAVED_JWT_SECRET = process.env.SUPABASE_JWT_SECRET;

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key-phase4-lane-b';
  process.env.SUPABASE_JWT_SECRET = 'test-supabase-jwt-secret-phase4-express-qr-key';
  mockState.staff = {
    id: '11111111-1111-4111-8111-111111111111',
    venue_id: 77,
    role: 'manager',
    display_name: 'Morgan Manager',
    is_active: true,
  };
  mockState.overrideSessions = new Map();
  mockState.tables = {};
  mockState.rpcHandlers = {};
  mockState.selectColumnsLog = [];
  mockState.staffAuditLog = [];
  mockState.pulsesLog = [];
});

afterEach(() => {
  if (SAVED_SERVICE_KEY === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = SAVED_SERVICE_KEY;
  if (SAVED_JWT_SECRET === undefined) delete process.env.SUPABASE_JWT_SECRET;
  else process.env.SUPABASE_JWT_SECRET = SAVED_JWT_SECRET;
});

describe('P4-06: Overnight Ghost-Seat & Stale Time-Session (>18h) Auto-Quarantine', () => {
  it('runs dry_run preview on GET, executes quarantine + audit + venue pulses on POST, and enforces role & venue guards', async () => {
    const rpcCalls = [];
    mockState.rpcHandlers.commander_quarantine_stale_sessions = async (args) => {
      rpcCalls.push(args);
      return {
        data: {
          venue_id: args.p_venue_id,
          max_hours: args.p_max_hours,
          cutoff_at: '2026-12-27T20:00:00.000Z',
          dry_run: args.p_dry_run,
          stale_seats_count: 2,
          stale_time_sessions_count: 1,
          stale_seats: [
            { table_number: 3, seat_number: 4, player_name: 'Ghost One' },
            { table_number: 5, seat_number: 8, player_name: 'Ghost Two' },
          ],
          stale_time_sessions: [
            { id: 'ts-99', player_name: 'Ghost One', table_number: 3, seat_number: 4 },
          ],
        },
        error: null,
      };
    };

    // Dealer role must be rejected with 403
    mockState.staff = { id: 'dlr-1', venue_id: 77, role: 'dealer', display_name: 'Dealer Dan' };
    const denied = await invokeApi(staleQuarantineHandler, {
      method: 'GET',
      query: { venue_id: '77' },
    });
    expect(denied.statusCode).toBe(403);

    // Floor role is authorized
    mockState.staff = {
      id: '22222222-2222-4222-8222-222222222222',
      venue_id: 77,
      role: 'floor',
      display_name: 'Floor Fiona',
    };

    // Cross-venue must be rejected
    const crossVenue = await invokeApi(staleQuarantineHandler, {
      method: 'GET',
      query: { venue_id: '88' },
    });
    expect(crossVenue.statusCode).toBe(403);

    // GET runs p_dry_run: true without auditing or pulsing
    const previewRes = await invokeApi(staleQuarantineHandler, {
      method: 'GET',
      query: { venue_id: '77', max_hours: '18' },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.body.data.dry_run).toBe(true);
    expect(previewRes.body.data.stale_seats_count).toBe(2);
    expect(rpcCalls[0]).toEqual({ p_venue_id: 77, p_max_hours: 18, p_dry_run: true });
    expect(mockState.pulsesLog).toHaveLength(0);

    // POST runs p_dry_run: false, records staff action, and pulses tables + waitlist + time_billing
    const postRes = await invokeApi(staleQuarantineHandler, {
      method: 'POST',
      body: { venue_id: 77, max_hours: 18 },
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.body.data.dry_run).toBe(false);
    expect(rpcCalls[1]).toEqual({ p_venue_id: 77, p_max_hours: 18, p_dry_run: false });
    expect(mockState.staffAuditLog).toHaveLength(1);
    expect(mockState.staffAuditLog[0].action).toBe('quarantine_stale_sessions');
    expect(mockState.pulsesLog).toEqual([
      { venueId: 77, entities: ['tables', 'waitlist', 'time_billing'] },
    ]);

    // Verify lazy-wiring in pages/commander/close-day.js
    const closeDaySrc = readRepo('pages/commander/close-day.js');
    expect(closeDaySrc).toContain("dynamic(() => import('../../src/components/commander/closeday/StaleSessionQuarantineCard'), { ssr: false })");
    expect(closeDaySrc).toContain('<StaleSessionQuarantineCard');
  });
});

describe('P4-11: Outstanding Cage Marker / Credit-Line Cash-Out Intercept', () => {
  const sampleMarkers = [
    {
      id: 'mrk-1',
      marker_number: 'MRK-1001',
      member_id: 'aaaa1111-1111-4111-8111-111111111111',
      player_name: 'Alex Patron',
      amount_usd: 1500,
      remaining_usd: 1200,
      status: 'active',
      issued_at: '2026-12-10T12:00:00.000Z',
    },
    {
      id: 'mrk-paid',
      marker_number: 'MRK-1000',
      member_id: 'aaaa1111-1111-4111-8111-111111111111',
      player_name: 'Alex Patron',
      amount_usd: 500,
      remaining_usd: 0,
      status: 'paid',
    },
  ];

  it('evaluates open & overdue markers, blocks cash-out with 409 OPEN_MARKER_INTERCEPT, and permits offset_acknowledged or verified Manager override', async () => {
    const pureBlocked = evaluateCashoutMarkerIntercept({
      markers: sampleMarkers,
      memberId: 'aaaa1111-1111-4111-8111-111111111111',
      playerName: 'Alex Patron',
      cashoutAmountUsd: 2000,
      nowMs: Date.parse('2026-12-28T12:00:00.000Z'),
    });
    expect(pureBlocked.blocked).toBe(true);
    expect(pureBlocked.outstanding_usd).toBe(1200);
    expect(pureBlocked.overdue_markers_count).toBe(1);
    expect(pureBlocked.suggested_offset_usd).toBe(1200);
    expect(pureBlocked.net_payout_after_offset_usd).toBe(800);

    mockState.tables.commander_venue_settings = [
      {
        venue_id: 77,
        room_open: true,
        desk_customization: {
          tc_config: {
            player_markers: sampleMarkers,
          },
        },
      },
    ];
    mockState.tables.commander_members = [
      {
        id: 'aaaa1111-1111-4111-8111-111111111111',
        venue_id: 77,
        first_name: 'Alex',
        last_name: 'Patron',
        membership_status: 'active',
        membership_active: true,
      },
    ];
    mockState.rpcHandlers.commander_member_cash_tag = async () => ({
      data: '[MEMBER:aaaa1111-1111-4111-8111-111111111111]',
      error: null,
    });

    // GET precheck route returns open/overdue balance and suggested offset
    const checkRes = await invokeApi(markerCheckHandler, {
      method: 'GET',
      query: {
        venue_id: '77',
        member_id: 'aaaa1111-1111-4111-8111-111111111111',
        cashout_amount: '900',
      },
    });
    expect(checkRes.statusCode).toBe(200);
    expect(checkRes.body.data.outstanding_usd).toBe(1200);
    expect(checkRes.body.data.suggested_offset_usd).toBe(900);

    // Cashier POST cash_out without override or offset acknowledgment -> 409 OPEN_MARKER_INTERCEPT
    mockState.staff = {
      id: '33333333-3333-4333-8333-333333333333',
      venue_id: 77,
      role: 'cashier',
      display_name: 'Casey Cashier',
      is_active: true,
    };

    const blockedCashout = await invokeApi(cashierHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        member_id: 'aaaa1111-1111-4111-8111-111111111111',
        player_name: 'Alex Patron',
        type: 'cash_out',
        amount: 800,
        payment_method: 'cash',
        idempotency_key: 'idem-cashout-blocked-1',
      },
    });
    expect(blockedCashout.statusCode).toBe(409);
    expect(blockedCashout.body.code).toBe('OPEN_MARKER_INTERCEPT');
    expect(blockedCashout.body.error).toBe('Patron Has Outstanding House Marker Balance');
    expect(blockedCashout.body.intercept.outstanding_usd).toBe(1200);

    // Unverified cashier attempting marker_override_approved: true without manager credential MUST STILL BE BLOCKED!
    const forgedOverride = await invokeApi(cashierHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        member_id: 'aaaa1111-1111-4111-8111-111111111111',
        player_name: 'Alex Patron',
        type: 'cash_out',
        amount: 800,
        payment_method: 'cash',
        marker_action: 'manager_override',
        marker_override_approved: true,
        idempotency_key: 'idem-cashout-forged-1',
      },
    });
    expect(forgedOverride.statusCode).toBe(409);
    expect(forgedOverride.body.code).toBe('OPEN_MARKER_INTERCEPT');

    // Cashier acknowledging offset (`marker_action: 'offset_acknowledged'`) succeeds (201)
    const offsetAckRes = await invokeApi(cashierHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        member_id: 'aaaa1111-1111-4111-8111-111111111111',
        player_name: 'Alex Patron',
        type: 'cash_out',
        amount: 800,
        payment_method: 'cash',
        marker_action: 'offset_acknowledged',
        idempotency_key: 'idem-cashout-offset-ack-1',
      },
    });
    expect(offsetAckRes.statusCode).toBe(201);
    expect(offsetAckRes.body.success).toBe(true);

    // Verified Manager session with `marker_action: 'manager_override'` succeeds (201)
    mockState.overrideSessions.set('mgr-override-token', {
      id: '44444444-4444-4444-8444-444444444444',
      venue_id: 77,
      role: 'manager',
      display_name: 'Morgan Manager',
      is_active: true,
    });
    const managerOverrideRes = await invokeApi(cashierHandler, {
      method: 'POST',
      headers: { 'x-staff-override': 'mgr-override-token' },
      body: {
        venue_id: 77,
        member_id: 'aaaa1111-1111-4111-8111-111111111111',
        player_name: 'Alex Patron',
        type: 'cashout',
        amount: 500,
        payment_method: 'cash',
        marker_action: 'manager_override',
        marker_override_approved: true,
        idempotency_key: 'idem-cashout-mgr-override-1',
      },
    });
    expect(managerOverrideRes.statusCode).toBe(201);

    // Verify lazy-wiring in pages/commander/cashier.js
    const cashierPageSrc = readRepo('pages/commander/cashier.js');
    expect(cashierPageSrc).toContain('MarkerCashoutInterceptBanner');
  });
});

describe('P4-12: Blind Dual-Cashier Shift-Handoff Drawer Count & Variance Attestation', () => {
  const drawerId = 'dddd1111-1111-4111-8111-111111111111';
  const outgoingId = 'cccc1111-1111-4111-8111-111111111111';
  const incomingId = 'cccc2222-2222-4222-8222-222222222222';
  const managerId = 'mmmm3333-3333-4333-8333-333333333333';

  it('enforces separation of duties, keeps expected drawer sealed on GET & variance refusal, attests with SHA-256, and feeds Corporate Wallboard', async () => {
    mockState.staff = {
      id: outgoingId,
      venue_id: 77,
      role: 'cashier',
      display_name: 'Outgoing Olivia',
      is_active: true,
    };
    mockState.tables.commander_staff = [
      { id: outgoingId, venue_id: 77, role: 'cashier', is_active: true, display_name: 'Outgoing Olivia' },
      { id: incomingId, venue_id: 77, role: 'cashier', is_active: true, display_name: 'Incoming Ian' },
      { id: managerId, venue_id: 77, role: 'manager', is_active: true, display_name: 'Manager Maya' },
    ];
    mockState.tables.commander_cashier_drawers = [
      {
        id: drawerId,
        venue_id: 77,
        staff_id: outgoingId,
        staff_name: 'Outgoing Olivia',
        status: 'open',
        opening_cash: 2500, // $2,500.00 -> 250,000 cents expected with 0 txns
      },
    ];
    mockState.tables.commander_cash_transactions = [];
    mockState.tables.commander_cashier_drawer_moves = [];
    mockState.tables.commander_shift_blind_counts = [
      {
        id: 'pending-row-1',
        venue_id: 77,
        drawer_id: drawerId,
        business_date: '2026-12-28',
        outgoing_staff_id: outgoingId,
        incoming_staff_id: incomingId,
        blind_cash_cents: 100000,
        blind_chips_cents: 0,
        blind_total_cents: 100000,
        expected_total_cents: 250000,
        variance_cents: -150000,
        status: 'pending_manager',
        attestation_hash: 'a'.repeat(64),
        created_at: new Date().toISOString(),
      },
    ];

    mockState.rpcHandlers.fn_verify_staff_pin = async ({ p_pin }) => {
      if (p_pin === '1111') return { data: outgoingId, error: null };
      if (p_pin === '2222') return { data: incomingId, error: null };
      if (p_pin === '9999') return { data: managerId, error: null };
      return { data: null, error: null };
    };

    // 1. GET must NEVER expose uncounted open-drawer expected_total_cents or pending_manager rows
    const getBefore = await invokeApi(blindShiftCountHandler, {
      method: 'GET',
      query: { venue_id: '77' },
    });
    expect(getBefore.statusCode).toBe(200);
    expect(getBefore.body.data.counts).toEqual([]);
    expect(JSON.stringify(getBefore.body)).not.toContain('250000');

    // 2. Separation of Duties: same person entering their own PIN as incoming cashier -> 403
    const samePersonRes = await invokeApi(blindShiftCountHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        drawer_id: drawerId,
        blind_cash_cents: 250000,
        blind_chips_cents: 0,
        incoming_pin: '1111',
      },
    });
    expect(samePersonRes.statusCode).toBe(403);
    expect(samePersonRes.body.error.code).toBe('SEPARATION_OF_DUTIES_VIOLATION');

    // 3. Exact blind count ($2,500.00 = 250000 cents) with distinct incoming cashier -> 201 attested
    const exactRes = await invokeApi(blindShiftCountHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        drawer_id: drawerId,
        blind_cash_cents: 200000,
        blind_chips_cents: 50000,
        incoming_pin: '2222',
      },
    });
    expect(exactRes.statusCode).toBe(201);
    expect(exactRes.body.data.status).toBe('attested');
    expect(exactRes.body.data.variance_cents).toBe(0);
    expect(exactRes.body.data.attestation_hash).toMatch(/^[a-f0-9]{64}$/);

    // 4. Non-zero variance ($2,450 vs $2,500) without manager override or flagged escalation -> 409 WITHOUT leaking expected_total_cents
    const shortNoMgr = await invokeApi(blindShiftCountHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        drawer_id: drawerId,
        blind_cash_cents: 245000,
        blind_chips_cents: 0,
        incoming_pin: '2222',
      },
    });
    expect(shortNoMgr.statusCode).toBe(409);
    expect(shortNoMgr.body.error.code).toBe('VARIANCE_MANAGER_OVERRIDE_REQUIRED');
    expect(JSON.stringify(shortNoMgr.body)).not.toContain('250000');

    // 5. Non-zero variance with allow_flagged_escalation: true -> 201 status: 'flagged'
    const flaggedRes = await invokeApi(blindShiftCountHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        drawer_id: drawerId,
        blind_cash_cents: 245000,
        blind_chips_cents: 0,
        incoming_pin: '2222',
        allow_flagged_escalation: true,
        notes: 'Short $50 On Shift Handoff',
      },
    });
    expect(flaggedRes.statusCode).toBe(201);
    expect(flaggedRes.body.data.status).toBe('flagged');
    expect(flaggedRes.body.data.variance_cents).toBe(-5000);

    // 6. Non-zero variance with verified Manager PIN -> 201 status: 'attested' with manager_override_staff_id
    const mgrApprovedRes = await invokeApi(blindShiftCountHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        drawer_id: drawerId,
        blind_cash_cents: 248000,
        blind_chips_cents: 0,
        incoming_pin: '2222',
        manager_pin: '9999',
      },
    });
    expect(mgrApprovedRes.statusCode).toBe(201);
    expect(mgrApprovedRes.body.data.status).toBe('attested');
    expect(mgrApprovedRes.body.data.manager_override_staff_id).toBe(managerId);

    // 7. Corporate Wallboard includes non-zero / flagged blind shift count metrics
    mockState.staff = {
      id: managerId,
      venue_id: 77,
      role: 'owner',
      display_name: 'Manager Maya',
    };
    mockState.tables.poker_venues = [{ id: 77, name: 'Flagship Club', city: 'Austin', state: 'TX' }];
    const wallRes = await invokeApi(corporateWallboardHandler, { method: 'GET' });
    expect(wallRes.statusCode).toBe(200);
    // Notice pending-row-1 + flaggedRes (-5000) + mgrApprovedRes (-2000) are non-zero in mock table; let's check > 0
    expect(wallRes.body.data.properties[0].blind_shift_variance_count).toBeGreaterThanOrEqual(2);
    expect(wallRes.body.data.properties[0].blind_shift_flagged_count).toBe(1);
    expect(wallRes.body.data.group_totals.blind_shift_flagged_count).toBe(1);
  });
});

describe('P4-14: Unified Carded Cash-Game + Tournament + W-2G Annual CPA Win/Loss Statement', () => {
  const memberId = 'bbbb4444-4444-4444-8444-444444444444';

  it('preserves 100% tournament-only backward compatibility, computes combinedNetWinLoss, renders cash & W-2G HTML tables, and NEVER leaks TIN/SSN', async () => {
    // Backward compatibility when cashSummary & w2gSummary omitted
    const legacyStmt = buildAnnualPlayerWinLossStatement({
      playerName: 'Jordan CPA',
      taxYear: 2026,
      entries: [
        { event_date: '2026-04-10', tournament_name: 'Spring Classic', buyin_amount: 500, payout_amount: 2200 },
      ],
    });
    expect(legacyStmt.net_profit_loss).toBe(1700);
    expect(legacyStmt.cashSummary).toBeUndefined();
    expect(legacyStmt.w2gSummary).toBeUndefined();

    // Unified statement with cashSummary + w2gSummary
    mockState.tables.commander_members = [
      {
        id: memberId,
        venue_id: 77,
        user_id: memberId,
        member_number: 'M-2026',
        first_name: 'Jordan',
        last_name: 'Rivera',
      },
    ];
    mockState.tables.poker_venues = [{ id: 77, name: 'Austin Card House' }];
    mockState.tables.commander_cash_transactions = [
      {
        id: 'ctx-1',
        venue_id: 77,
        session_id: 'sess-1',
        type: 'buy_in',
        amount: 1000,
        notes: `[MEMBER:${memberId}] Cash Buy-In`,
        voided_at: null,
        created_at: '2026-05-01T18:00:00.000Z',
      },
      {
        id: 'ctx-2',
        venue_id: 77,
        session_id: 'sess-1',
        type: 'cash_out',
        amount: 1850,
        notes: `[MEMBER:${memberId}] Cash-Out`,
        voided_at: null,
        created_at: '2026-05-01T23:00:00.000Z',
      },
      {
        id: 'ctx-void',
        venue_id: 77,
        session_id: 'sess-1',
        type: 'cash_out',
        amount: 9999,
        notes: `[MEMBER:${memberId}] Voided`,
        voided_at: '2026-05-01T23:05:00.000Z',
        created_at: '2026-05-01T23:01:00.000Z',
      },
    ];
    mockState.tables.commander_tournaments = [
      {
        id: 'trn-1',
        venue_id: 77,
        name: 'Austin Championship',
        buyin_amount: 1000,
        buyin_fee: 100,
        scheduled_start: '2026-06-15T18:00:00.000Z',
        status: 'completed',
      },
    ];
    mockState.tables.commander_tournament_entries = [
      {
        id: 'ent-1',
        tournament_id: 'trn-1',
        player_id: memberId,
        player_name: 'Jordan Rivera',
        status: 'cashed',
        payout_amount: 8500,
        bounty_winnings: 0,
        created_at: '2026-06-15T17:30:00.000Z',
      },
    ];
    // Include poison TIN fields in mock table to prove both SELECT projection AND serializer strip them!
    mockState.tables.commander_tax_events = [
      {
        id: 'tax-1',
        venue_id: 77,
        member_id: memberId,
        event_type: 'tournament_win',
        event_date: '2026-06-15',
        gross_amount: 8500,
        buy_in: 1100,
        net_amount: 7400,
        withholding_amount: 1776,
        tin_encrypted: 'SECRET-ENCRYPTED-TIN-123456789',
        tin_ciphertext_v1: 'v1:SECRET-CIPHERTEXT-999887777',
        tin_hmac_sha256: 'deadbeef'.repeat(8),
        tin_last4: '6789',
        created_at: '2026-06-15T23:45:00.000Z',
      },
    ];

    const jsonRes = await invokeApi(memberWinLossHandler, {
      method: 'GET',
      query: { id: memberId, venue_id: '77', tax_year: '2026', format: 'json' },
    });
    expect(jsonRes.statusCode).toBe(200);
    const d = jsonRes.body.data;
    // Cash net = 1850 - 1000 = +850; Tournament net = 8500 - 1100 = +7400; Combined = +8250
    expect(d.cash_summary).toEqual({
      buyInTotal: 1000,
      cashOutTotal: 1850,
      netCashWinLoss: 850,
      sessionCount: 1,
    });
    expect(d.w2g_summary).toEqual({
      formsCount: 1,
      reportableGrossTotal: 8500,
      federalWithheldTotal: 1776,
    });
    expect(d.statement.netWinLoss).toBe(7400);
    expect(d.combined_net_win_loss).toBe(8250);

    // Zero TIN leak verification (both SELECT clause and JSON response payload)
    const taxSelects = mockState.selectColumnsLog.filter((s) => s.table === 'commander_tax_events');
    expect(taxSelects.length).toBeGreaterThan(0);
    for (const s of taxSelects) {
      expect(s.columns).not.toMatch(/tin_/i);
    }
    const serializedJson = JSON.stringify(jsonRes.body);
    expect(serializedJson).not.toContain('SECRET-ENCRYPTED-TIN');
    expect(serializedJson).not.toContain('SECRET-CIPHERTEXT');
    expect(serializedJson).not.toContain('tin_encrypted');
    expect(serializedJson).not.toContain('tin_ciphertext_v1');

    // HTML printable statement verification
    const htmlRes = await invokeApi(memberWinLossHandler, {
      method: 'GET',
      query: { id: memberId, venue_id: '77', tax_year: '2026', format: 'html' },
    });
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.rawBody).toContain('Tracked Carded Cash-Game Activity');
    expect(htmlRes.rawBody).toContain('IRS Form W-2G Summary');
    expect(htmlRes.rawBody).toContain('Combined Net Win / Loss');
    expect(htmlRes.rawBody).toContain('$8,250');
    expect(htmlRes.rawBody).not.toContain('SECRET-ENCRYPTED-TIN');

    const directHtml = buildPrintableAnnualWinLossHtml(d.statement, [
      { event_date: '2026-06-15', tournament_name: 'Austin Championship', buyin_amount: 1100, payout_amount: 8500 },
    ]);
    expect(directHtml).toContain('Tracked Carded Cash-Game Activity');
    expect(directHtml).toContain('IRS Form W-2G Summary');
  });
});

describe('P4-15: Automated Dealer Tip-Pool Digital Sign-Off & Payroll Export Integration', () => {
  const dealerOneStaffId = 'dddd5555-5555-4555-8555-555555555555';
  const dealerTwoStaffId = 'dddd6666-6666-4666-8666-666666666666';

  it('allows dealers to sign off their own settlements, blocks cross-dealer sign-off, permits Manager sign-off, and aggregates payroll toke acknowledgement metrics', async () => {
    mockState.tables.commander_dealer_toke_settlements = [
      {
        id: 'settle-1',
        venue_id: 77,
        business_date: '2026-12-27',
        settlement_type: 'cash_chip_tipout',
        staff_id: dealerOneStaffId,
        dealer_name: 'Dana Dealer',
        downs_dealt: 8,
        gross_amount_cents: 42000,
        declared_tips_cents: 42000,
        dealer_acknowledged_at: null,
        dealer_acknowledged_by: null,
        dealer_ack_method: null,
      },
      {
        id: 'settle-2',
        venue_id: 77,
        business_date: '2026-12-28',
        settlement_type: 'tournament_toke_pool',
        staff_id: dealerOneStaffId,
        dealer_name: 'Dana Dealer',
        downs_dealt: 6,
        gross_amount_cents: 18000,
        declared_tips_cents: 18000,
        dealer_acknowledged_at: null,
        dealer_acknowledged_by: null,
        dealer_ack_method: null,
      },
      {
        id: 'settle-other',
        venue_id: 77,
        business_date: '2026-12-28',
        settlement_type: 'cash_chip_tipout',
        staff_id: dealerTwoStaffId,
        dealer_name: 'Other Dealer',
        downs_dealt: 5,
        gross_amount_cents: 25000,
        declared_tips_cents: 25000,
        dealer_acknowledged_at: null,
      },
    ];

    // Dealer Two cannot sign off Dealer One's settlement
    mockState.staff = {
      id: dealerTwoStaffId,
      venue_id: 77,
      role: 'dealer',
      display_name: 'Other Dealer',
    };
    const crossDealerRes = await invokeApi(tokeSettlementHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        action: 'acknowledge_dealer_tips',
        settlement_ids: ['settle-1'],
        ack_method: 'pin',
      },
    });
    expect(crossDealerRes.statusCode).toBe(403);
    expect(crossDealerRes.body.error.code).toBe('FORBIDDEN_SETTLEMENT_SIGN_OFF');

    // Dealer One signs off settle-1 via 'badge'
    mockState.staff = {
      id: dealerOneStaffId,
      venue_id: 77,
      role: 'dealer',
      display_name: 'Dana Dealer',
    };
    const ownAckRes = await invokeApi(tokeSettlementHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        action: 'acknowledge_dealer_tips',
        settlement_ids: ['settle-1'],
        ack_method: 'badge',
      },
    });
    expect(ownAckRes.statusCode).toBe(200);
    expect(ownAckRes.body.data.acknowledged_count).toBe(1);
    expect(ownAckRes.body.data.ack_method).toBe('badge');
    expect(ownAckRes.body.data.dealer_acknowledged_by).toBe(dealerOneStaffId);

    // Manager can sign off settle-other via 'portal'
    mockState.staff = {
      id: '11111111-1111-4111-8111-111111111111',
      venue_id: 77,
      role: 'manager',
      display_name: 'Morgan Manager',
    };
    const mgrAckRes = await invokeApi(tokeSettlementHandler, {
      method: 'POST',
      body: {
        venue_id: 77,
        action: 'acknowledge_dealer_tips',
        settlement_ids: ['settle-other'],
        ack_method: 'portal',
      },
    });
    expect(mgrAckRes.statusCode).toBe(200);

    // Payroll aggregation includes toke_gross_cents, declared_tips_cents, acknowledged_tips_cents, unacknowledged_toke_count
    mockState.tables.commander_staff = [
      { id: dealerOneStaffId, venue_id: 77, display_name: 'Dana Dealer', role: 'dealer', hourly_rate_cents: 1500, is_active: true },
      { id: dealerTwoStaffId, venue_id: 77, display_name: 'Other Dealer', role: 'dealer', hourly_rate_cents: 1500, is_active: true },
    ];
    mockState.tables.commander_time_clock = [
      { id: 'clk-1', venue_id: 77, staff_id: dealerOneStaffId, clock_in: '2026-12-27T18:00:00.000Z', hours_worked: 8 },
    ];

    const staffPayrollRes = await invokeApi(staffPayrollHandler, {
      method: 'GET',
      query: { venue_id: '77', start_date: '2026-12-20', end_date: '2026-12-28', format: 'json' },
    });
    expect(staffPayrollRes.statusCode).toBe(200);
    const danaRow = staffPayrollRes.body.data.employees.find((e) => e.staff_id === dealerOneStaffId);
    expect(danaRow).toMatchObject({
      toke_gross_cents: 60000,
      declared_tips_cents: 60000,
      acknowledged_tips_cents: 42000,
      unacknowledged_toke_count: 1,
    });

    const exportJsonRes = await invokeApi(exportsPayrollHandler, {
      method: 'GET',
      query: { venue_id: '77', start_date: '2026-12-20', end_date: '2026-12-28', format: 'json' },
    });
    expect(exportJsonRes.statusCode).toBe(200);

    // Graceful degradation to 0 when commander_dealer_toke_settlements mock is omitted
    mockState.tables.commander_dealer_toke_settlements = '__OMIT_TABLE__';
    const fallbackPayroll = await invokeApi(staffPayrollHandler, {
      method: 'GET',
      query: { venue_id: '77', start_date: '2026-12-20', end_date: '2026-12-28', format: 'json' },
    });
    expect(fallbackPayroll.statusCode).toBe(200);
    const fallbackDana = fallbackPayroll.body.data.employees.find((e) => e.staff_id === dealerOneStaffId);
    expect(fallbackDana.toke_gross_cents).toBe(0);
    expect(fallbackDana.acknowledged_tips_cents).toBe(0);
    expect(fallbackDana.unacknowledged_toke_count).toBe(0);
    expect(aggregateVenuePayroll({ staffRows: mockState.tables.commander_staff, clockRows: mockState.tables.commander_time_clock })[0].toke_gross_cents).toBe(0);
  });
});

describe('P4-16: ISP-Outage Cage & Brush-Desk Degraded-Mode Outbox', () => {
  it('matches Node SHA-256 byte-for-byte, bounds & isolates member lookup cache, hash-chains offline actions, replays FIFO with Idempotency-Key, fails closed on chain tamper, and purges on logout', async () => {
    for (const sample of ['', 'abc', 'Club Commander Phase 4 SHA-256 Hash Chain Vector 2026-12-28']) {
      const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
      expect(sha256HexSync(sample)).toBe(expected);
    }

    const storage = createMockStorage();

    // 1. Bounded per-venue member snapshot cache + PII stripping + venue isolation
    const snap = cacheVenueMembersSnapshot(
      77,
      [
        {
          id: 'mem-1',
          venue_id: 77,
          first_name: 'Elena',
          last_name: 'Vega',
          member_number: '10442',
          qr_code: 'CMDR-QR-77-10442',
          membership_tier: 'vip',
          ssn: '999-00-1111',
          id_photo_url: 'https://secret.example/id.png',
        },
        {
          id: 'mem-cross',
          venue_id: 99,
          first_name: 'Wrong',
          last_name: 'Venue',
          member_number: '99999',
        },
        {
          id: 'mem-2',
          venue_id: 77,
          first_name: 'Marcus',
          last_name: 'Cole',
          member_number: '10888',
          qr_code: 'CMDR-QR-77-10888',
        },
      ],
      { storage, maxMembers: 2 },
    );
    expect(snap.count).toBe(2);

    // Search by name, member_number, and qr_code
    expect(searchOfflineCachedMembers(77, 'elena vega', { storage })).toHaveLength(1);
    expect(searchOfflineCachedMembers(77, '10442', { storage })[0].id).toBe('mem-1');
    expect(searchOfflineCachedMembers(77, 'cmdr-qr-77-10888', { storage })[0].id).toBe('mem-2');
    expect(searchOfflineCachedMembers(77, '99999', { storage })).toEqual([]);
    // Verify PII was stripped
    expect(JSON.stringify(searchOfflineCachedMembers(77, '10442', { storage })[0])).not.toContain('999-00-1111');

    // 2. Enqueue SHA-256 hash-chained mutations
    const first = enqueueDeskCageOfflineAction(
      {
        venueId: 77,
        surface: 'desk',
        actionType: 'waitlist_add',
        endpoint: '/api/commander/waitlist',
        payload: { venue_id: 77, player_name: 'Elena Vega', game_type: 'NLH', stakes: '1/3' },
        idempotencyKey: 'idem-desk-1',
      },
      { storage },
    );
    const second = enqueueDeskCageOfflineAction(
      {
        venueId: 77,
        surface: 'cashier',
        actionType: 'time_purchase',
        endpoint: '/api/commander/cashier',
        payload: { venue_id: 77, player_name: 'Marcus Cole', type: 'time_purchase', amount: 60 },
        idempotencyKey: 'idem-cage-2',
      },
      { storage },
    );

    expect(first.prev_hash).toBe(OUTBOX_GENESIS_HASH);
    expect(second.prev_hash).toBe(first.entry_hash);

    const listed = listDeskCageOfflineActions(77, { storage });
    expect(listed).toHaveLength(2);
    expect(verifyDeskCageOutboxChain(listed).valid).toBe(true);

    // 3. Tamper detection fails closed on replay
    const tamperedStorage = createMockStorage();
    enqueueDeskCageOfflineAction(
      {
        venueId: 77,
        surface: 'cashier',
        actionType: 'buy_in',
        endpoint: '/api/commander/cashier',
        payload: { amount: 100 },
      },
      { storage: tamperedStorage },
    );
    const rawKey = 'commander_offline_outbox_v1:77';
    const hacked = JSON.parse(tamperedStorage.getItem(rawKey));
    hacked[0].payload.amount = 99999;
    tamperedStorage.setItem(rawKey, JSON.stringify(hacked));

    const tamperOutcome = await replayDeskCageOfflineOutbox(77, {
      storage: tamperedStorage,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ success: true }) }),
    });
    expect(tamperOutcome.ok).toBe(false);
    expect(tamperOutcome.code).toBe('OUTBOX_CHAIN_TAMPERED');
    expect(tamperOutcome.replayed).toBe(0);

    // 4. Sequential FIFO replay with deterministic Idempotency-Key headers
    const replayCalls = [];
    const replayOutcome = await replayDeskCageOfflineOutbox(77, {
      storage,
      fetchImpl: async (url, init) => {
        replayCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        return { ok: true, status: 201, json: async () => ({ success: true }) };
      },
    });
    expect(replayOutcome.ok).toBe(true);
    expect(replayOutcome.replayed).toBe(2);
    expect(replayOutcome.remaining).toBe(0);
    expect(replayCalls.map((c) => c.headers['Idempotency-Key'])).toEqual(['idem-desk-1', 'idem-cage-2']);
    expect(listDeskCageOfflineActions(77, { storage })).toEqual([]);

    // 5. Purge on logout clears all cached members & queued actions
    enqueueDeskCageOfflineAction(
      {
        venueId: 77,
        surface: 'desk',
        actionType: 'waitlist_add',
        endpoint: '/api/commander/waitlist',
        payload: { player_name: 'Temp' },
      },
      { storage },
    );
    const purged = purgeOfflineDeskCageState(null, { storage });
    expect(purged.purged).toBe(true);
    expect(purged.removedKeys).toBeGreaterThanOrEqual(2);
    expect(searchOfflineCachedMembers(77, 'elena', { storage })).toEqual([]);
    expect(listDeskCageOfflineActions(77, { storage })).toEqual([]);

    // Verify lazy-wiring in desk.js and cashier.js
    expect(readRepo('pages/commander/waitlist/desk.js')).toContain('OfflineDeskOutboxBanner');
    expect(readRepo('pages/commander/cashier.js')).toContain('OfflineDeskOutboxBanner');
  });
});

describe('P4-26: Cage Express Pay QR Redemption API (EXPR1)', () => {
  const tournamentId = 'eeee7777-7777-4777-8777-777777777777';
  const reservationId = 'ffff8888-8888-4888-8888-888888888888';
  const memberUuid = 'aaaa9999-9999-4999-8999-999999999999';

  it('mints & constant-time verifies EXPR1 tokens, rejects tampered or expired tokens, redeems reservation once, creates tournament entry, and fires venue pulses', async () => {
    const nowMs = Date.now();
    const expiresAtMs = nowMs + 15 * 60 * 1000;

    const validToken = mintExpressPayToken({
      reservationId,
      venueId: 77,
      tournamentId,
      buyinCents: 30000,
      feeCents: 4000,
      expiresAtMs,
    });
    expect(validToken.startsWith('EXPR1.')).toBe(true);

    const check = verifyExpressPayToken(validToken, {
      nowMs,
      expectedVenueId: 77,
      expectedTournamentId: tournamentId,
    });
    expect(check.valid).toBe(true);
    expect(check.payload.buyinCents).toBe(30000);

    // Tampered signature must fail closed
    const tamperedToken = `${validToken.slice(0, -4)}0000`;
    expect(verifyExpressPayToken(tamperedToken, { nowMs }).valid).toBe(false);

    // Expired token must fail closed with TOKEN_EXPIRED
    const expiredCheck = verifyExpressPayToken(validToken, { nowMs: expiresAtMs + 1000 });
    expect(expiredCheck.valid).toBe(false);
    expect(expiredCheck.code).toBe('TOKEN_EXPIRED');

    // End-to-end POST /api/tournaments/[id]/express-redeem
    mockState.staff = {
      id: '33333333-3333-4333-8333-333333333333',
      venue_id: 77,
      role: 'cashier',
      display_name: 'Casey Cashier',
      is_active: true,
    };
    mockState.tables.commander_tournaments = [
      {
        id: tournamentId,
        venue_id: 77,
        name: 'Nightly $340 Express',
        starting_chips: 30000,
        status: 'registering',
      },
    ];
    mockState.tables.commander_tournament_express_reservations = [
      {
        id: reservationId,
        venue_id: 77,
        tournament_id: tournamentId,
        member_id: memberUuid,
        user_id: memberUuid,
        player_name: 'Taylor SwiftStack',
        entry_type: 'initial',
        buyin_cents: 30000,
        fee_cents: 4000,
        express_qr_hmac: check.hmacHex,
        status: 'reserved',
        expires_at: new Date(expiresAtMs).toISOString(),
      },
    ];
    mockState.tables.commander_tournament_entries = [];

    const redeemRes = await invokeApi(expressRedeemHandler, {
      method: 'POST',
      query: { id: tournamentId },
      body: {
        venue_id: 77,
        express_qr_token: validToken,
        payment_method: 'cash',
      },
    });
    expect(redeemRes.statusCode).toBe(201);
    expect(redeemRes.body.data.total_paid_cents).toBe(34000);
    expect(redeemRes.body.data.entry.player_name).toBe('Taylor SwiftStack');
    expect(redeemRes.body.data.entry.current_chips).toBe(30000);
    expect(redeemRes.body.data.reservation.status).toBe('redeemed');
    expect(mockState.tables.commander_tournament_entries).toHaveLength(1);
    expect(mockState.pulsesLog).toContainEqual({
      venueId: 77,
      entities: ['tournaments', 'cashier'],
    });

    // Second scan of the same QR token MUST fail closed with 409 RESERVATION_ALREADY_REDEEMED!
    const replayScan = await invokeApi(expressRedeemHandler, {
      method: 'POST',
      query: { id: tournamentId },
      body: {
        venue_id: 77,
        express_qr_token: validToken,
        payment_method: 'cash',
      },
    });
    expect(replayScan.statusCode).toBe(409);
    expect(replayScan.body.error.code).toBe('RESERVATION_ALREADY_REDEEMED');
    expect(mockState.tables.commander_tournament_entries).toHaveLength(1);
  });
});
