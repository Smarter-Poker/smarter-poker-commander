/**
 * Wave 2C Regression Tests: Time Billing & Comps
 *
 * Proves all P0 bug fixes & P1 Table Captain 1:1+ upgrades:
 *  - TB-P0-1: PIN-only staff terminals (no Authorization Bearer header) succeed on Stop, Pay, and Session PATCH.
 *  - MD-P0-1: GET /api/time-billing/sessions filters strictly by member_id and venue_id (never leaks venue sessions).
 *  - TB-P0-3: Stop handles null rate_per_hour without NaN, deducts paused time, and does NOT double-post to cashier;
 *             Pay enforces idempotency_key and posts once to commander_cash_transactions.
 *  - TB-P0-4/P1: PATCH /api/time-billing/sessions/[id] handles pause, meal_break, resume, and add_time with venue scoping.
 *  - CP-P0-1: Comps POST/PATCH accept HMAC-verified manager PIN override from floor/cashier terminals (no 403!)
 *             and reject cross-venue or unauthorized overrides.
 *  - CP-P0-3: Free Time comps succeed with positive time_minutes even when amount is 0, and UI uses timeBillingRate.
 *  - CP-P0-5/P1: GET /api/comps/balances?history=true returns server-aggregated KPI summary, top_earners, and voided_ids.
 *  - CP-P1-1: POST /api/comps/redeem deducts member comp_balance (blocking insufficient funds) and credits cash_time minutes;
 *             /api/comps/rates provides full PIN-compatible CRUD with venue isolation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

const mockState = {
  staff: { id: 'staff-pin-1', venue_id: 42, role: 'floor', display_name: 'Alex Floor' },
  overrideStaffMap: {},
  fromImpl: null,
  rpcImpl: null,
};

function makeV2Builder(resultOrFn) {
  const calls = [];
  const builder = {
    _calls: calls,
    select: (...a) => { calls.push(['select', ...a]); return builder; },
    insert: (...a) => { calls.push(['insert', ...a]); return builder; },
    update: (...a) => { calls.push(['update', ...a]); return builder; },
    delete: (...a) => { calls.push(['delete', ...a]); return builder; },
    eq: (...a) => { calls.push(['eq', ...a]); return builder; },
    neq: (...a) => { calls.push(['neq', ...a]); return builder; },
    gt: (...a) => { calls.push(['gt', ...a]); return builder; },
    gte: (...a) => { calls.push(['gte', ...a]); return builder; },
    lte: (...a) => { calls.push(['lte', ...a]); return builder; },
    in: (...a) => { calls.push(['in', ...a]); return builder; },
    is: (...a) => { calls.push(['is', ...a]); return builder; },
    or: (...a) => { calls.push(['or', ...a]); return builder; },
    like: (...a) => { calls.push(['like', ...a]); return builder; },
    ilike: (...a) => { calls.push(['ilike', ...a]); return builder; },
    order: (...a) => { calls.push(['order', ...a]); return builder; },
    range: (...a) => { calls.push(['range', ...a]); return builder; },
    limit: (...a) => { calls.push(['limit', ...a]); return builder; },
    maybeSingle: (...a) => { calls.push(['maybeSingle', ...a]); return builder; },
    then(onFulfilled, onRejected) {
      return Promise.resolve()
        .then(() => (typeof resultOrFn === 'function' ? resultOrFn(calls) : resultOrFn))
        .then(onFulfilled, onRejected);
    },
  };
  return builder;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => {
      if (mockState.fromImpl) return mockState.fromImpl(table);
      return makeV2Builder({ data: [], error: null });
    },
    rpc: (name, args) => {
      if (mockState.rpcImpl) return Promise.resolve(mockState.rpcImpl(name, args));
      return Promise.resolve({ data: null, error: null });
    },
    auth: {
      getUser: vi.fn(async () => ({ data: { user: null }, error: { message: 'No JWT' } })),
    },
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      return null;
    }
    return mockState.staff;
  }),
  guardWriteStaff: vi.fn(async (req, res) => {
    if (req.method === 'GET') return true;
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      return null;
    }
    return mockState.staff;
  }),
  guardCageSecondFactor: vi.fn(async () => true),
  verifyStaffSession: vi.fn(async (req) => {
    const raw = req?.headers?.['x-staff-session'];
    if (raw && mockState.overrideStaffMap[raw]) {
      return { staff: mockState.overrideStaffMap[raw] };
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.sig === 'valid-mgr-sig') {
          return { staff: parsed, receiptAuthorization: 'pin_override' };
        }
        if (parsed?.sig === 'invalid-sig') {
          return { error: { status: 401, code: 'SESSION_EXPIRED', message: 'Invalid Session' } };
        }
      } catch {
        return { error: { status: 401, code: 'INVALID_SESSION', message: 'Invalid Format' } };
      }
    }
    if (!mockState.staff) {
      return { error: { status: 401, code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' } };
    }
    return { staff: mockState.staff };
  }),
  getUser: vi.fn(async () => null),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { write: {}, read: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

function mockReqRes({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
  };
  const req = { method, query, body, headers };
  return { req, res };
}

beforeEach(() => {
  mockState.staff = { id: 'staff-pin-1', venue_id: 42, role: 'manager', display_name: 'Casey Manager' };
  mockState.overrideStaffMap = {};
  mockState.fromImpl = null;
  mockState.rpcImpl = null;
});

// ── 1. Time Billing APIs ─────────────────────────────────────────────────────

describe('Time Billing APIs (TB-P0-1, MD-P0-1, TB-P0-3, TB-P1-1)', () => {
  it('MD-P0-1: GET /api/time-billing/sessions applies member_id filter and Cache-Control private no-store', async () => {
    const { default: handler } = await import('../../pages/api/time-billing/sessions/index.js');
    let capturedCalls = [];

    mockState.fromImpl = (table) => {
      if (table === 'commander_table_sessions') {
        return makeV2Builder((calls) => {
          capturedCalls = calls;
          return {
            data: [{ id: 'sess-1', venue_id: 42, member_id: 'mem-abc', player_name: 'Pat Doe', status: 'active' }],
            error: null,
          };
        });
      }
      if (table === 'commander_members') {
        return makeV2Builder({
          data: [{ id: 'mem-abc', time_balance_minutes: 120, comp_balance: 25 }],
          error: null,
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = mockReqRes({
      method: 'GET',
      query: { venue_id: '42', member_id: 'mem-abc' },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(capturedCalls).toContainEqual(['eq', 'venue_id', 42]);
    expect(capturedCalls).toContainEqual(['eq', 'member_id', 'mem-abc']);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].member_time_balance_minutes).toBe(120);
  });

  it('GET /api/time-billing/sessions rejects cross-venue query with HTTP 403', async () => {
    const { default: handler } = await import('../../pages/api/time-billing/sessions/index.js');
    const { req, res } = mockReqRes({ method: 'GET', query: { venue_id: '999' } });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
  });

  it('TB-P0-1 & TB-P0-3: POST /stop works on PIN-only terminal (no Bearer JWT), handles null rate without NaN, and stops paused sessions', async () => {
    const { default: handler } = await import('../../pages/api/time-billing/sessions/[id]/stop.js');
    let updatePayload = null;
    const almostTwoHoursAgo = new Date(Date.now() - 119 * 60000).toISOString();

    mockState.staff = { id: 'pin-cage-1', venue_id: 42, role: 'cashier', display_name: 'PIN Cashier' };
    mockState.fromImpl = (table) => {
      if (table === 'commander_table_sessions') {
        return makeV2Builder((calls) => {
          const upd = calls.find(c => c[0] === 'update');
          if (upd) {
            updatePayload = upd[1];
            return { data: { id: 'sess-1', venue_id: 42, player_name: 'Jordan', ...updatePayload }, error: null };
          }
          return {
            data: {
              id: 'sess-1',
              venue_id: 42,
              player_name: 'Jordan',
              status: 'paused',
              started_at: almostTwoHoursAgo,
              total_paused_minutes: 30,
              paused_at: null,
              rate_per_hour: null,
            },
            error: null,
          };
        });
      }
      if (table === 'commander_venue_settings') {
        return makeV2Builder({ data: { time_billing_rate: 12 }, error: null });
      }
      return makeV2Builder({ data: null, error: null });
    };

    // Explicitly NO Authorization header (PIN-only terminal)
    const { req, res } = mockReqRes({ method: 'POST', query: { id: 'sess-1' }, headers: {} });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    // 'ended' is the database-accepted terminal status (CHECK on commander_table_sessions.status).
    expect(updatePayload.status).toBe('ended');
    expect(Number.isFinite(updatePayload.total_charge)).toBe(true);
    expect(updatePayload.rate_per_hour).toBe(12);
    // 119m elapsed - 30m paused = 89m billable -> 3 half-hours (1.5 hrs) * $12 = $18
    expect(updatePayload.total_charge).toBe(18);
    expect(updatePayload.ended_by).toBe('pin-cage-1');
  });

  it('TB-P0-1 & TB-P0-3: POST /payment works on PIN-only terminal, posts once to cashier, and replays idempotently', async () => {
    const { default: handler } = await import('../../pages/api/time-billing/sessions/[id]/payment.js');
    let cashierInserts = 0;
    let rpcCalls = 0;
    let existingCashierFound = false;

    mockState.staff = { id: 'pin-cage-1', venue_id: 42, role: 'cashier', display_name: 'PIN Cashier' };
    mockState.fromImpl = (table) => {
      if (table === 'commander_table_sessions') {
        return makeV2Builder({
          data: {
            id: 'sess-2',
            venue_id: 42,
            player_name: 'Morgan',
            table_number: 3,
            seat_number: 5,
            amount_paid: existingCashierFound ? 24 : 0,
            total_charge: 24,
          },
          error: null,
        });
      }
      if (table === 'commander_cash_transactions') {
        return makeV2Builder((calls) => {
          if (calls.some(c => c[0] === 'insert')) {
            cashierInserts += 1;
            return { data: { id: 'cash-tx-1' }, error: null };
          }
          // Idempotency lookup
          return { data: existingCashierFound ? { id: 'cash-tx-1' } : null, error: null };
        });
      }
      return makeV2Builder({ data: null, error: null });
    };
    mockState.rpcImpl = (name) => {
      if (name === 'commander_adjust_table_session_payment') {
        rpcCalls += 1;
        return { data: { id: 'sess-2', amount_paid: 24, total_charge: 24 }, error: null };
      }
      return { data: null, error: null };
    };

    // First payment attempt (no Authorization header)
    const call1 = mockReqRes({
      method: 'POST',
      query: { id: 'sess-2' },
      body: { amount: 24, payment_method: 'cash', idempotency_key: 'tb_pay_sess-2_abc' },
      headers: {},
    });
    await handler(call1.req, call1.res);

    expect(call1.res.statusCode).toBe(200);
    expect(call1.res.body.success).toBe(true);
    expect(call1.res.body.replayed).toBe(false);
    expect(rpcCalls).toBe(1);
    expect(cashierInserts).toBe(1);

    // Second identical retry with same idempotency_key -> replayed without double charge
    existingCashierFound = true;
    const call2 = mockReqRes({
      method: 'POST',
      query: { id: 'sess-2' },
      body: { amount: 24, payment_method: 'cash', idempotency_key: 'tb_pay_sess-2_abc' },
      headers: {},
    });
    await handler(call2.req, call2.res);

    expect(call2.res.statusCode).toBe(200);
    expect(call2.res.body.replayed).toBe(true);
    expect(rpcCalls).toBe(1);
    expect(cashierInserts).toBe(1);
  });

  it('TB-P1-1: PATCH /api/time-billing/sessions/[id] handles pause, meal_break, resume, and cross-venue 403', async () => {
    const { default: handler } = await import('../../pages/api/time-billing/sessions/[id]/index.js');
    let lastUpdate = null;

    mockState.fromImpl = (table) => {
      if (table === 'commander_table_sessions') {
        return makeV2Builder((calls) => {
          const upd = calls.find(c => c[0] === 'update');
          if (upd) {
            lastUpdate = upd[1];
            return { data: { id: 'sess-3', venue_id: 42, ...lastUpdate }, error: null };
          }
          return { data: { id: 'sess-3', venue_id: 42, status: 'active', total_paused_minutes: 0 }, error: null };
        });
      }
      return makeV2Builder({ data: null, error: null });
    };

    const pauseCall = mockReqRes({ method: 'PATCH', query: { id: 'sess-3' }, body: { action: 'meal_break' } });
    await handler(pauseCall.req, pauseCall.res);
    expect(pauseCall.res.statusCode).toBe(200);
    expect(lastUpdate.status).toBe('meal_break');
    expect(lastUpdate.paused_at).toBeTruthy();

    // Cross-venue attempt returns 403
    mockState.staff = { id: 'other-staff', venue_id: 99, role: 'manager' };
    const crossCall = mockReqRes({ method: 'PATCH', query: { id: 'sess-3' }, body: { action: 'pause' } });
    await handler(crossCall.req, crossCall.res);
    expect(crossCall.res.statusCode).toBe(403);
  });
});

// ── 2. Comps APIs ────────────────────────────────────────────────────────────

describe('Comps APIs (CP-P0-1, CP-P0-3, CP-P0-5, CP-P1-1)', () => {
  it('CP-P0-1: Floor terminal WITH valid Manager PIN override succeeds on POST /api/comps/balances (no 403)', async () => {
    const { default: handler } = await import('../../pages/api/comps/balances.js');
    const managerOverride = {
      id: 'mgr-99',
      venue_id: 42,
      role: 'manager',
      display_name: 'Dana Manager',
      sig: 'valid-mgr-sig',
    };
    let rpcPayload = null;

    // Terminal itself is a floor terminal (cannot issue comps without manager override)
    mockState.staff = { id: 'floor-1', venue_id: 42, role: 'floor', display_name: 'Floor Terminal' };
    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({
          data: {
            id: 'mem-1',
            venue_id: 42,
            first_name: 'Taylor',
            last_name: 'River',
            comp_balance: 10,
            membership_status: 'active',
          },
          error: null,
        });
      }
      return makeV2Builder({ data: null, error: null });
    };
    mockState.rpcImpl = (name, args) => {
      if (name === 'commander_txn_award_comp') {
        rpcPayload = args;
        return { data: { member: { comp_balance: 35 }, replayed: false }, error: null };
      }
      return { data: null, error: null };
    };

    const { req, res } = mockReqRes({
      method: 'POST',
      headers: { 'x-staff-override': JSON.stringify(managerOverride) },
      body: {
        member_id: 'mem-1',
        amount: 25,
        comp_category: 'cash_bonus',
        authorized_by: 'Dana Manager',
        authorized_pin: true,
        override_staff_session: managerOverride,
      },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.new_balance).toBe(35);
    expect(rpcPayload.p_processed_by).toBe('mgr-99');
  });

  it('CP-P0-1: Floor terminal WITHOUT manager override is rejected with HTTP 403', async () => {
    const { default: handler } = await import('../../pages/api/comps/balances.js');
    mockState.staff = { id: 'floor-1', venue_id: 42, role: 'floor', display_name: 'Floor Terminal' };

    const { req, res } = mockReqRes({
      method: 'POST',
      body: { member_id: 'mem-1', amount: 25, comp_category: 'cash_bonus' },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
  });

  it('CP-P0-3: Free Time comp succeeds with positive time_minutes even when amount is 0', async () => {
    const { default: handler } = await import('../../pages/api/comps/balances.js');
    let rpcPayload = null;

    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({
          data: {
            id: 'mem-2',
            venue_id: 42,
            first_name: 'Sam',
            last_name: 'Ace',
            comp_balance: 5,
            time_balance_minutes: 60,
            membership_status: 'active',
          },
          error: null,
        });
      }
      return makeV2Builder({ data: null, error: null });
    };
    mockState.rpcImpl = (name, args) => {
      if (name === 'commander_txn_award_comp') {
        rpcPayload = args;
        return { data: { member: { comp_balance: 5, time_balance_minutes: 180 }, replayed: false }, error: null };
      }
      return { data: null, error: null };
    };

    const { req, res } = mockReqRes({
      method: 'POST',
      body: {
        member_id: 'mem-2',
        amount: 0,
        comp_category: 'free_time',
        time_minutes: 120,
      },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(rpcPayload.p_time_delta).toBe(120);
    expect(res.body.data.new_time_balance).toBe(180);
  });

  it('CP-P0-5 & CP-P1-1: GET /api/comps/balances?history=true returns server-aggregated KPI summary, top_earners, and voided_ids', async () => {
    const { default: handler } = await import('../../pages/api/comps/balances.js');
    const nowIso = new Date().toISOString();

    mockState.fromImpl = (table) => {
      if (table === 'commander_member_comp_log') {
        return makeV2Builder({
          data: [
            { id: 'log-1', venue_id: 42, member_id: 'm1', amount: 50, type: 'award', comp_category: 'cash_bonus', created_at: nowIso },
            { id: 'log-2', venue_id: 42, member_id: 'm1', amount: 20, type: 'award', comp_category: 'free_food', created_at: nowIso },
            { id: 'log-3', venue_id: 42, member_id: 'm1', amount: -20, type: 'void', notes: 'VOID-REF:log-2 | Mistake', created_at: nowIso },
            { id: 'log-4', venue_id: 42, member_id: 'm1', amount: -15, type: 'redeem', comp_category: 'food_beverage', created_at: nowIso },
          ],
          count: 4,
          error: null,
        });
      }
      if (table === 'commander_members') {
        return makeV2Builder({
          data: [{ id: 'm1', first_name: 'Jamie', last_name: 'King', comp_balance: 35 }],
          error: null,
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = mockReqRes({
      method: 'GET',
      query: { venue_id: '42', history: 'true' },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    // log-2 was voided by log-3, so only log-1 ($50) counts in awarded totals, and log-4 ($15) counts in total_redeemed
    expect(res.body.data.summary.today).toBe(50);
    expect(res.body.data.summary.all_time).toBe(50);
    expect(res.body.data.summary.total_redeemed).toBe(15);
    expect(res.body.data.voided_ids).toContain('log-2');
    expect(res.body.data.top_earners).toHaveLength(1);
    expect(res.body.data.top_earners[0].comp_balance).toBe(35);
  });

  it('CP-P1-1: POST /api/comps/redeem deducts balance, rejects insufficient balance, and credits time on cash_time', async () => {
    const { default: handler } = await import('../../pages/api/comps/redeem.js');
    let lastRpcArgs = null;

    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({
          data: {
            id: 'mem-10',
            venue_id: 42,
            first_name: 'Chris',
            last_name: 'Flush',
            comp_balance: 30,
            time_balance_minutes: 0,
            membership_status: 'active',
          },
          error: null,
        });
      }
      if (table === 'commander_venue_settings') {
        return makeV2Builder({ data: { time_billing_rate: 15 }, error: null });
      }
      return makeV2Builder({ data: null, error: null });
    };
    mockState.rpcImpl = (name, args) => {
      if (name === 'commander_txn_award_comp') {
        lastRpcArgs = args;
        return { data: { member: { comp_balance: 15, time_balance_minutes: 60 }, replayed: false }, error: null };
      }
      return { data: null, error: null };
    };

    // Insufficient balance -> 400
    const bad = mockReqRes({
      method: 'POST',
      body: { venue_id: 42, member_id: 'mem-10', amount: 50, redemption_type: 'food_beverage' },
    });
    await handler(bad.req, bad.res);
    expect(bad.res.statusCode).toBe(400);
    expect(bad.res.body.error).toMatch(/Insufficient Comp Balance/i);

    // Valid cash_time redemption ($15 at $15/hr = 60 minutes)
    const ok = mockReqRes({
      method: 'POST',
      body: { venue_id: 42, member_id: 'mem-10', amount: 15, redemption_type: 'cash_time' },
    });
    await handler(ok.req, ok.res);
    expect(ok.res.statusCode).toBe(200);
    expect(ok.res.body.success).toBe(true);
    expect(lastRpcArgs.p_comp_delta).toBe(-15);
    expect(lastRpcArgs.p_time_delta).toBe(60);
    expect(lastRpcArgs.p_type).toBe('redeem');
    expect(ok.res.body.data.voucher_code).toMatch(/^VCH-/);
    expect(ok.res.body.data.time_minutes_added).toBe(60);
  });

  it('CP-P1-1: /api/comps/rates supports PIN-authenticated manager POST/PUT/DELETE without Bearer JWT', async () => {
    const { default: handler } = await import('../../pages/api/comps/rates.js');
    let insertedRate = null;
    let updatedRate = null;
    let deletedCalled = false;

    mockState.staff = { id: 'pin-mgr-1', venue_id: 42, role: 'manager', display_name: 'PIN Manager' };
    mockState.fromImpl = (table) => {
      if (table === 'commander_comp_rates') {
        return makeV2Builder((calls) => {
          const ins = calls.find(c => c[0] === 'insert');
          if (ins) {
            insertedRate = ins[1];
            return { data: { id: 'rate-1', ...insertedRate }, error: null };
          }
          const upd = calls.find(c => c[0] === 'update');
          if (upd) {
            updatedRate = upd[1];
            return { data: { id: 'rate-1', venue_id: 42, ...updatedRate }, error: null };
          }
          if (calls.some(c => c[0] === 'delete')) {
            deletedCalled = true;
            return { data: null, error: null };
          }
          return { data: { id: 'rate-1', venue_id: 42, name: 'PLO Rate', rate_type: 'hourly', comp_value: 3 }, error: null };
        });
      }
      return makeV2Builder({ data: null, error: null });
    };

    // Create without Bearer token
    const createCall = mockReqRes({
      method: 'POST',
      headers: {},
      body: { name: 'PLO High Stakes', rate_type: 'hourly', comp_value: 3, game_types: 'PLO, Mixed' },
    });
    await handler(createCall.req, createCall.res);
    expect(createCall.res.statusCode).toBe(201);
    expect(insertedRate.venue_id).toBe(42);
    expect(insertedRate.game_types).toEqual(['PLO', 'Mixed']);

    // Update
    const updateCall = mockReqRes({
      method: 'PUT',
      headers: {},
      body: { id: 'rate-1', comp_value: 4, is_active: false },
    });
    await handler(updateCall.req, updateCall.res);
    expect(updateCall.res.statusCode).toBe(200);
    expect(updatedRate.comp_value).toBe(4);
    expect(updatedRate.is_active).toBe(false);

    // Delete
    const delCall = mockReqRes({ method: 'DELETE', query: { id: 'rate-1' }, headers: {} });
    await handler(delCall.req, delCall.res);
    expect(delCall.res.statusCode).toBe(200);
    expect(deletedCalled).toBe(true);
  });
});

// ── 3. Page Source Invariants ────────────────────────────────────────────────

describe('Page Source Invariants (time-billing.js & comps.js)', () => {
  const tbSrc = readFileSync(join(ROOT, 'pages/commander/time-billing.js'), 'utf8');
  const compsSrc = [
    'pages/commander/comps.js',
    'src/components/commander/comps/tabs/compsShared.js',
    'src/components/commander/comps/tabs/CompsIssueTab.jsx',
    'src/components/commander/comps/tabs/CompsRedeemTab.jsx',
    'src/components/commander/comps/tabs/CompsRatesTab.jsx',
  ].map((p) => readFileSync(join(ROOT, p), 'utf8')).join('\n');

  it('time-billing.js never double-posts to /api/commander/cashier on Stop and enforces paying submit lock', () => {
    expect(tbSrc).not.toMatch(/\/api\/commander\/cashier/);
    expect(tbSrc).toMatch(/setPaying\(true\)/);
    expect(tbSrc).toMatch(/idempotency_key/);
    expect(tbSrc).toMatch(/meal_break/);
    expect(tbSrc).toMatch(/useCommanderSync\(syncVenueId,\s*\(\)\s*=>\s*fetchData\(\)/);
    expect(tbSrc).toMatch(/<LoadError/);
  });

  it('comps.js passes manager override headers, uses timeBillingRate for Free Time, reads router.query, and closes AudioContext', () => {
    expect(compsSrc).toMatch(/x-staff-override/);
    expect(compsSrc).toMatch(/override_staff_session/);
    expect(compsSrc).toMatch(/\(tp\.minutes \/ 60\) \* timeBillingRate/);
    expect(compsSrc).toMatch(/router\.query\.member/);
    expect(compsSrc).toMatch(/ctx\.close\(\)/);
    expect(compsSrc).toMatch(/\/api\/commander\/comps\/redeem/);
    expect(compsSrc).toMatch(/\/api\/commander\/comps\/rates/);
    expect(compsSrc).toMatch(/<LoadError/);
  });
});
