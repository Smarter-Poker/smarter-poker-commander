/**
 * Wave 2 Lane 4 Regression & Hardening Tests:
 *  - Dealer Rotation Upgrades:
 *    - POST /api/dealers/swap (auth, roles, UUID validation, 409 conflict, cert override,
 *      clean close+insert, idempotent replay, rollback + partial-failure surfacing, audit log)
 *    - GET/POST /api/dealers/undo-push (5-min strict bound, drift detection naming changed tables,
 *      prior restoration preserving started_at, dealer status sync, audit log)
 *    - GET /api/dealers/rotation (backwards compatibility, break_queue + overdue flag,
 *      certified suggested_relief_dealer, tournament_tables + ?include_tournaments=true pool_tables)
 *  - Must-Move & Room-Wide Table-Change Queue:
 *    - POST /api/games/[id]/must-move-notify (grace bounds 1..15, settings preservation,
 *      graceful SMS degradation, Twilio+smsSendGuard+smsSafety send, activity log, no PII leak)
 *    - GET/POST /api/games/must-move-priority (supervisor role, venue scope, feeder validation,
 *      settings.must_move_priority 1..N preserving existing keys, audit log)
 *    - GET/POST/PATCH /api/floor/table-changes (duplicate guard, patchDeskKeyIfUnchanged CAS,
 *      move_up/move_down/complete/cancel, active + last 25 bounded history, audit log)
 *  - UI & Law Contracts on pages/commander/dealer-rotation.js & pages/commander/must-move.js
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

const UUID_T1 = '11111111-1111-4111-8111-111111111101';
const UUID_T2 = '11111111-1111-4111-8111-111111111102';
const UUID_T3 = '11111111-1111-4111-8111-111111111103';
const UUID_D1 = '22222222-2222-4222-8222-222222222201';
const UUID_D2 = '22222222-2222-4222-8222-222222222202';
const UUID_D3 = '22222222-2222-4222-8222-222222222203';
const UUID_R1 = '33333333-3333-4333-8333-333333333301';
const UUID_R2 = '33333333-3333-4333-8333-333333333302';
const UUID_R3 = '33333333-3333-4333-8333-333333333303';
const UUID_R4 = '33333333-3333-4333-8333-333333333304';
const UUID_G_MAIN = '44444444-4444-4444-8444-444444444401';
const UUID_G_F1 = '44444444-4444-4444-8444-444444444402';
const UUID_G_F2 = '44444444-4444-4444-8444-444444444403';
const UUID_G_OTHER = '44444444-4444-4444-8444-444444444499';
const UUID_OP1 = '55555555-5555-4555-8555-555555555501';
const UUID_MEM1 = '66666666-6666-4666-8666-666666666601';

const mockState = {
  staff: {
    id: '99999999-9999-4999-8999-999999999999',
    venue_id: 42,
    role: 'floor',
    display_name: 'Marcus Floor',
    permissions: {},
  },
  fromImpl: null,
  rpcImpl: null,
  twilioConfigured: false,
  smsResult: { success: true, messageId: 'SM123', status: 'queued' },
  smsCalls: [],
};

function makeBuilder(resultOrFn) {
  const calls = [];
  const builder = {
    _calls: calls,
    select: (...a) => { calls.push(['select', ...a]); return builder; },
    insert: (...a) => { calls.push(['insert', ...a]); return builder; },
    update: (...a) => { calls.push(['update', ...a]); return builder; },
    delete: (...a) => { calls.push(['delete', ...a]); return builder; },
    eq: (...a) => { calls.push(['eq', ...a]); return builder; },
    neq: (...a) => { calls.push(['neq', ...a]); return builder; },
    in: (...a) => { calls.push(['in', ...a]); return builder; },
    is: (...a) => { calls.push(['is', ...a]); return builder; },
    not: (...a) => { calls.push(['not', ...a]); return builder; },
    or: (...a) => { calls.push(['or', ...a]); return builder; },
    gte: (...a) => { calls.push(['gte', ...a]); return builder; },
    lt: (...a) => { calls.push(['lt', ...a]); return builder; },
    ilike: (...a) => { calls.push(['ilike', ...a]); return builder; },
    order: (...a) => { calls.push(['order', ...a]); return builder; },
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
    rpc: (...args) => (mockState.rpcImpl ? mockState.rpcImpl(...args) : Promise.resolve({ data: true, error: null })),
    from: (table) => (mockState.fromImpl ? mockState.fromImpl(table) : makeBuilder({ data: [], error: null })),
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Auth Required' } });
      return null;
    }
    return mockState.staff;
  }),
  guardWriteStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Auth Required' } });
      return null;
    }
    return mockState.staff;
  }),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { write: {}, read: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 })),
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
}));

vi.mock('../../src/lib/commander/twilio', () => ({
  isTwilioConfigured: () => mockState.twilioConfigured,
  sendSMS: vi.fn(async (to, body, opts) => {
    mockState.smsCalls.push({ to, body, opts });
    return mockState.smsResult;
  }),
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
  return { req: { method, query, body, headers }, res };
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';
  mockState.staff = {
    id: '99999999-9999-4999-8999-999999999999',
    venue_id: 42,
    role: 'floor',
    display_name: 'Marcus Floor',
    permissions: {},
  };
  mockState.fromImpl = null;
  mockState.rpcImpl = null;
  mockState.twilioConfigured = false;
  mockState.smsResult = { success: true, messageId: 'SM123', status: 'queued' };
  mockState.smsCalls = [];
});

afterEach(() => {
  vi.clearAllMocks();
});

// ── 1. Swap Two Dealers API ──────────────────────────────────────────────────

describe('POST /api/dealers/swap', () => {
  it('enforces supervisor role, distinct UUIDs, certification check + override, swap writes, and audit log', async () => {
    const { default: handler } = await import('../../pages/api/dealers/swap.js');

    // Non-supervisor role rejected 403
    mockState.staff.role = 'dealer';
    const rDealer = mockReqRes({ method: 'POST', body: { table_a: UUID_T1, table_b: UUID_T2 } });
    await handler(rDealer.req, rDealer.res);
    expect(rDealer.res.statusCode).toBe(403);

    // Same table rejected 400
    mockState.staff.role = 'floor';
    const rSame = mockReqRes({ method: 'POST', body: { table_a: UUID_T1, table_b: UUID_T1 } });
    await handler(rSame.req, rSame.res);
    expect(rSame.res.statusCode).toBe(400);

    const audits = [];
    let insertedRotations = [];
    const closedIds = [];

    mockState.fromImpl = (table) => {
      if (table === 'commander_seats') {
        return makeBuilder({
          data: [{
            id: '77777777-7777-4777-8777-777777777703',
            game_id: UUID_G_F1,
            seat_number: 3,
            player_id: UUID_MEM1,
            player_name: 'Phil Ivey',
            status: 'occupied',
            seated_at: '2026-12-12T00:00:00Z',
          }],
          error: null,
        });
      }
      if (table === 'commander_tables') {
        return makeBuilder({
          data: [
            { id: UUID_T1, venue_id: 42, table_number: 1, game_type: 'nlh', status: 'in_use' },
            { id: UUID_T2, venue_id: 42, table_number: 2, game_type: 'plo', status: 'in_use' },
          ],
          error: null,
        });
      }
      if (table === 'commander_games') {
        return makeBuilder({
          data: [
            { id: UUID_G_MAIN, table_id: UUID_T1, game_type: 'nlh', status: 'running' },
            { id: UUID_G_F1, table_id: UUID_T2, game_type: 'plo', status: 'running' },
          ],
          error: null,
        });
      }
      if (table === 'commander_dealers') {
        return makeBuilder((calls) => {
          if (calls.some((c) => c[0] === 'update')) return { data: [], error: null };
          return {
            data: [
              // Alice is only certified for NLH — moving her onto PLO Table 2 must warn unless overridden
              { id: UUID_D1, venue_id: 42, name: 'Alice', certified_games: ['nlh'], current_status: 'dealing', is_active: true },
              { id: UUID_D2, venue_id: 42, name: 'Bob', certified_games: ['nlh', 'plo'], current_status: 'dealing', is_active: true },
            ],
            error: null,
          };
        });
      }
      if (table === 'commander_dealer_rotations') {
        return makeBuilder((calls) => {
          const upd = calls.find((c) => c[0] === 'update');
          if (upd) {
            const idEq = calls.find((c) => c[0] === 'eq' && c[1] === 'id');
            if (idEq) closedIds.push(idEq[2]);
            return { data: { id: idEq?.[2] || UUID_R1 }, error: null };
          }
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) {
            insertedRotations = ins[1].map((row, idx) => ({ id: `new-rot-${idx + 1}`, ...row }));
            return { data: insertedRotations, error: null };
          }
          return {
            data: [
              { id: UUID_R1, venue_id: 42, dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T1, table_number: 1, started_at: new Date(Date.now() - 600_000).toISOString(), ended_at: null },
              { id: UUID_R2, venue_id: 42, dealer_id: UUID_D2, dealer_name: 'Bob', table_id: UUID_T2, table_number: 2, started_at: new Date(Date.now() - 600_000).toISOString(), ended_at: null },
            ],
            error: null,
          };
        });
      }
      if (table === 'commander_audit_logs') {
        return makeBuilder((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) audits.push(ins[1]);
          return { data: [], error: null };
        });
      }
      return makeBuilder({ data: [], error: null });
    };

    // Without override_certification -> 409 CERTIFICATION_REQUIRED
    const rCert = mockReqRes({ method: 'POST', body: { table_a: UUID_T1, table_b: UUID_T2 } });
    await handler(rCert.req, rCert.res);
    expect(rCert.res.statusCode).toBe(409);
    expect(rCert.res.body.error.code).toBe('CERTIFICATION_REQUIRED');
    expect(rCert.res.body.data.certification_warnings).toHaveLength(1);
    expect(insertedRotations).toHaveLength(0);

    // With override_certification: true -> 200 clean swap + audit log
    const rOk = mockReqRes({
      method: 'POST',
      body: { table_a: UUID_T1, table_b: UUID_T2, override_certification: true },
    });
    await handler(rOk.req, rOk.res);
    expect(rOk.res.statusCode).toBe(200);
    expect(rOk.res.headers['cache-control']).toBe('private, no-store');
    expect(closedIds).toEqual(expect.arrayContaining([UUID_R1, UUID_R2]));
    expect(insertedRotations).toHaveLength(2);
    expect(insertedRotations.find((r) => r.dealer_id === UUID_D1)?.table_number).toBe(2);
    expect(insertedRotations.find((r) => r.dealer_id === UUID_D2)?.table_number).toBe(1);
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe('dealer_swap');
    expect(audits[0].action_category).toBe('staff');
  });

  it('supports operation_key idempotent replay and rolls back original rotations if insert fails', async () => {
    const { default: handler } = await import('../../pages/api/dealers/swap.js');

    // Idempotent replay via floor receipts
    mockState.fromImpl = (table) => {
      if (table === 'commander_floor_operation_receipts') {
        return makeBuilder((calls) => {
          if (calls.some((c) => c[0] === 'insert')) return { data: null, error: { code: '23505', message: 'duplicate' } };
          return {
            data: {
              operation: 'dealer_swap',
              intent: { table_a: UUID_T1, table_b: UUID_T2, override_certification: false },
              result: { message: 'Replayed Swap', swapped_at: '2026-12-12T00:00:00Z' },
              created_at: new Date().toISOString(),
            },
            error: null,
          };
        });
      }
      return makeBuilder({ data: [], error: null });
    };

    const rReplay = mockReqRes({
      method: 'POST',
      body: { table_a: UUID_T1, table_b: UUID_T2, operation_key: UUID_OP1 },
    });
    await handler(rReplay.req, rReplay.res);
    expect(rReplay.res.statusCode).toBe(200);
    expect(rReplay.res.headers['x-idempotent-replay']).toBe('true');
    expect(rReplay.res.body.data.message).toBe('Replayed Swap');

    // Rollback on insert failure reopens original rows
    let reopenedOriginal = false;
    mockState.fromImpl = (table) => {
      if (table === 'commander_seats') {
        return makeBuilder({
          data: [{
            id: '77777777-7777-4777-8777-777777777703',
            game_id: UUID_G_F1,
            seat_number: 3,
            player_id: UUID_MEM1,
            player_name: 'Phil Ivey',
            status: 'occupied',
            seated_at: '2026-12-12T00:00:00Z',
          }],
          error: null,
        });
      }
      if (table === 'commander_tables') {
        return makeBuilder({
          data: [
            { id: UUID_T1, venue_id: 42, table_number: 1, game_type: 'nlh', status: 'in_use' },
            { id: UUID_T2, venue_id: 42, table_number: 2, game_type: 'nlh', status: 'in_use' },
          ],
          error: null,
        });
      }
      if (table === 'commander_games') return makeBuilder({ data: [], error: null });
      if (table === 'commander_dealers') {
        return makeBuilder({
          data: [
            { id: UUID_D1, venue_id: 42, name: 'Alice', certified_games: ['nlh'], current_status: 'dealing', is_active: true },
            { id: UUID_D2, venue_id: 42, name: 'Bob', certified_games: ['nlh'], current_status: 'dealing', is_active: true },
          ],
          error: null,
        });
      }
      if (table === 'commander_dealer_rotations') {
        return makeBuilder((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) return { data: null, error: { message: 'Simulated DB insert failure' } };
          const upd = calls.find((c) => c[0] === 'update');
          if (upd) {
            if (upd[1]?.ended_at === null) {
              reopenedOriginal = true;
              return { data: [], error: null };
            }
            const idEq = calls.find((c) => c[0] === 'eq' && c[1] === 'id');
            return { data: { id: idEq?.[2] }, error: null };
          }
          return {
            data: [
              { id: UUID_R1, venue_id: 42, dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T1, table_number: 1, started_at: new Date().toISOString(), ended_at: null },
              { id: UUID_R2, venue_id: 42, dealer_id: UUID_D2, dealer_name: 'Bob', table_id: UUID_T2, table_number: 2, started_at: new Date().toISOString(), ended_at: null },
            ],
            error: null,
          };
        });
      }
      return makeBuilder({ data: [], error: null });
    };

    const rFail = mockReqRes({ method: 'POST', body: { table_a: UUID_T1, table_b: UUID_T2 } });
    await handler(rFail.req, rFail.res);
    expect(rFail.res.statusCode).toBe(500);
    expect(rFail.res.body.error.code).toBe('SWAP_INSERT_FAILED');
    expect(reopenedOriginal).toBe(true);
  });
});

// ── 2. Undo Last Push API ────────────────────────────────────────────────────

describe('GET/POST /api/dealers/undo-push', () => {
  it('restores prior mapping within 5 min, rejects expired (>5 min), and fails closed 409 naming changed tables', async () => {
    const { default: handler, analyzeRecentPushForUndo, UNDO_WINDOW_MS } = await import('../../pages/api/dealers/undo-push.js');
    expect(UNDO_WINDOW_MS).toBe(300_000);

    const nowMs = Date.now();
    const pushTsIso = new Date(nowMs - 90_000).toISOString(); // 90s ago
    const origStartIso = new Date(nowMs - 1_500_000).toISOString();

    // Pure check: push older than 5 min is ineligible
    const expiredIso = new Date(nowMs - 360_000).toISOString();
    const expiredAnalysis = analyzeRecentPushForUndo({
      activeRotations: [{ id: UUID_R3, dealer_id: UUID_D3, dealer_name: 'Charlie', table_id: UUID_T1, table_number: 1, started_at: expiredIso }],
      recentEndedRotations: [{ id: UUID_R1, dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T1, table_number: 1, started_at: origStartIso, ended_at: expiredIso }],
      nowMs,
    });
    expect(expiredAnalysis.eligible).toBe(false);

    // Pure check: manual reassignment after push fails closed naming Table 2
    const afterPushIso = new Date(nowMs - 30_000).toISOString();
    const drifted = analyzeRecentPushForUndo({
      activeRotations: [
        { id: UUID_R3, dealer_id: UUID_D3, dealer_name: 'Charlie', table_id: UUID_T1, table_number: 1, started_at: pushTsIso },
        { id: UUID_R4, dealer_id: UUID_D2, dealer_name: 'Bob', table_id: UUID_T2, table_number: 2, started_at: afterPushIso },
      ],
      recentEndedRotations: [
        { id: UUID_R1, dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T1, table_number: 1, started_at: origStartIso, ended_at: pushTsIso },
        { id: UUID_R2, dealer_id: UUID_D2, dealer_name: 'Bob', table_id: UUID_T2, table_number: 2, started_at: origStartIso, ended_at: pushTsIso },
      ],
      nowMs,
    });
    expect(drifted.eligible).toBe(false);
    expect(drifted.code).toBe('ASSIGNMENTS_CHANGED_SINCE_PUSH');
    expect(drifted.changed_tables).toContain(2);

    // Full HTTP POST undo within 5 min restores Alice->T1, Bob->T2, sets Charlie->available, logs dealer_push_undo
    const audits = [];
    const dealerStatusUpdates = [];
    let restoredInserts = [];

    mockState.fromImpl = (table) => {
      if (table === 'commander_dealer_rotations') {
        return makeBuilder((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) {
            restoredInserts = ins[1].map((row, idx) => ({ id: `restored-${idx + 1}`, ...row }));
            return { data: restoredInserts, error: null };
          }
          if (calls.some((c) => c[0] === 'update')) {
            return { data: [{ id: UUID_R3 }, { id: UUID_R4 }], error: null };
          }
          if (calls.some((c) => c[0] === 'is' && c[1] === 'ended_at')) {
            return {
              data: [
                { id: UUID_R3, venue_id: 42, dealer_id: UUID_D3, dealer_name: 'Charlie', table_id: UUID_T1, table_number: 1, started_at: pushTsIso, ended_at: null },
                { id: UUID_R4, venue_id: 42, dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T2, table_number: 2, started_at: pushTsIso, ended_at: null },
              ],
              error: null,
            };
          }
          return {
            data: [
              { id: UUID_R1, venue_id: 42, dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T1, table_number: 1, started_at: origStartIso, ended_at: pushTsIso },
              { id: UUID_R2, venue_id: 42, dealer_id: UUID_D2, dealer_name: 'Bob', table_id: UUID_T2, table_number: 2, started_at: origStartIso, ended_at: pushTsIso },
            ],
            error: null,
          };
        });
      }
      if (table === 'commander_dealers') {
        return makeBuilder((calls) => {
          const upd = calls.find((c) => c[0] === 'update');
          if (upd) {
            const inCall = calls.find((c) => c[0] === 'in');
            dealerStatusUpdates.push({ status: upd[1].current_status, ids: inCall?.[2] || [] });
            return { data: [], error: null };
          }
          return {
            data: [
              { id: UUID_D1, venue_id: 42, name: 'Alice', current_status: 'dealing', is_active: true },
              { id: UUID_D2, venue_id: 42, name: 'Bob', current_status: 'on_break', is_active: true },
              { id: UUID_D3, venue_id: 42, name: 'Charlie', current_status: 'dealing', is_active: true },
            ],
            error: null,
          };
        });
      }
      if (table === 'commander_audit_logs') {
        return makeBuilder((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) audits.push(ins[1]);
          return { data: [], error: null };
        });
      }
      return makeBuilder({ data: [], error: null });
    };

    const rPost = mockReqRes({ method: 'POST', body: { venue_id: 42 } });
    await handler(rPost.req, rPost.res);
    expect(rPost.res.statusCode).toBe(200);
    expect(rPost.res.body.data.restored_count).toBe(2);
    expect(restoredInserts.find((r) => r.dealer_id === UUID_D1)?.table_number).toBe(1);
    expect(restoredInserts.find((r) => r.dealer_id === UUID_D1)?.started_at).toBe(origStartIso);
    expect(restoredInserts.find((r) => r.dealer_id === UUID_D2)?.table_number).toBe(2);
    expect(dealerStatusUpdates.find((u) => u.status === 'available')?.ids).toEqual([UUID_D3]);
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe('dealer_push_undo');
  });
});

// ── 3. Dealer Rotation Break Queue & Cash+Tournament Pool ────────────────────

describe('GET /api/dealers/rotation upgrades', () => {
  it('returns backwards-compatible keys plus break_queue, certified suggested_relief_dealer, and tournament pool tables', async () => {
    const { default: handler } = await import('../../pages/api/dealers/rotation.js');
    const nowMs = Date.now();

    mockState.fromImpl = (table) => {
      if (table === 'commander_dealers') {
        return makeBuilder({
          data: [
            { id: UUID_D1, name: 'Alice', certified_games: ['plo'], current_status: 'dealing', is_active: true },
            { id: UUID_D2, name: 'Bob', certified_games: ['nlh'], current_status: 'available', is_active: true },
            { id: UUID_D3, name: 'Charlie', certified_games: ['nlh', 'plo'], current_status: 'available', is_active: true },
          ],
          error: null,
        });
      }
      if (table === 'commander_seats') {
        return makeBuilder({
          data: [{
            id: '77777777-7777-4777-8777-777777777703',
            game_id: UUID_G_F1,
            seat_number: 3,
            player_id: UUID_MEM1,
            player_name: 'Phil Ivey',
            status: 'occupied',
            seated_at: '2026-12-12T00:00:00Z',
          }],
          error: null,
        });
      }
      if (table === 'commander_tables') {
        return makeBuilder({
          data: [
            { id: UUID_T1, table_number: 1, game_type: 'plo', stakes: '2/5', status: 'in_use', mode: 'cash', tournament_id: null },
            { id: UUID_T2, table_number: 10, game_type: 'nlh', stakes: 'Tmt', status: 'in_use', mode: 'tournament', tournament_id: 'trn-1' },
          ],
          error: null,
        });
      }
      if (table === 'commander_dealer_rotations') {
        return makeBuilder({
          data: [
            // Alice has 4 consecutive downs (~125m without a break) -> overdue_for_break = true
            { id: 'rot-4', dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T1, table_number: 1, started_at: new Date(nowMs - 25 * 60_000).toISOString(), ended_at: null, break_after: false },
            { id: 'rot-3', dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T1, table_number: 1, started_at: new Date(nowMs - 56 * 60_000).toISOString(), ended_at: new Date(nowMs - 26 * 60_000).toISOString(), break_after: false },
            { id: 'rot-2', dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T1, table_number: 1, started_at: new Date(nowMs - 88 * 60_000).toISOString(), ended_at: new Date(nowMs - 58 * 60_000).toISOString(), break_after: false },
            { id: 'rot-1', dealer_id: UUID_D1, dealer_name: 'Alice', table_id: UUID_T1, table_number: 1, started_at: new Date(nowMs - 125 * 60_000).toISOString(), ended_at: new Date(nowMs - 90 * 60_000).toISOString(), break_after: false },
            // Bob was idle longer, but is ONLY certified for NLH — Charlie (PLO-certified) must be suggested!
            { id: 'rot-b', dealer_id: UUID_D2, dealer_name: 'Bob', table_id: UUID_T2, table_number: 10, started_at: new Date(nowMs - 180 * 60_000).toISOString(), ended_at: new Date(nowMs - 150 * 60_000).toISOString(), break_after: true },
            { id: 'rot-c', dealer_id: UUID_D3, dealer_name: 'Charlie', table_id: UUID_T1, table_number: 1, started_at: new Date(nowMs - 120 * 60_000).toISOString(), ended_at: new Date(nowMs - 90 * 60_000).toISOString(), break_after: true },
          ],
          error: null,
        });
      }
      return makeBuilder({ data: [], error: null });
    };

    const rPool = mockReqRes({ method: 'GET', query: { venue_id: '42', include_tournaments: 'true' } });
    await handler(rPool.req, rPool.res);

    expect(rPool.res.statusCode).toBe(200);
    const d = rPool.res.body.data;
    // Backwards-compatible keys preserved
    expect(d.venue_id).toBe(42);
    expect(d.current_string).toBeTruthy();
    expect(d.schedule).toBeTruthy();
    expect(d.down_summary).toBeTruthy();
    // Break queue & relief
    expect(d.break_queue).toHaveLength(1);
    expect(d.break_queue[0].dealer_id).toBe(UUID_D1);
    expect(d.break_queue[0].consecutive_downs).toBe(4);
    expect(d.break_queue[0].overdue_for_break).toBe(true);
    expect(d.suggested_relief_dealer?.dealer_id).toBe(UUID_D3); // PLO-certified Charlie, not NLH-only Bob!
    // Tournament tables unified in pool_tables when include_tournaments=true
    expect(d.tournament_tables).toHaveLength(1);
    expect(d.tournament_tables[0].table_number).toBe(10);
    expect(d.pool_tables).toHaveLength(2);
  });
});

// ── 4. Must-Move Notify & Grace Countdown API ────────────────────────────────

describe('POST /api/games/[id]/must-move-notify', () => {
  it('persists must_move_notice preserving settings keys, degrades gracefully without Twilio, and sends SMS when configured', async () => {
    const { default: handler } = await import('../../pages/api/games/[id]/must-move-notify.js');

    // Out-of-range grace_minutes rejected 400
    const rBadGrace = mockReqRes({
      method: 'POST',
      query: { id: UUID_G_F1 },
      body: { player_name: 'Phil Ivey', seat_number: 3, destination_table: 1, grace_minutes: 30 },
    });
    await handler(rBadGrace.req, rBadGrace.res);
    expect(rBadGrace.res.statusCode).toBe(400);

    let savedSettings = null;
    const activities = [];

    mockState.fromImpl = (table) => {
      if (table === 'commander_games') {
        return makeBuilder((calls) => {
          const upd = calls.find((c) => c[0] === 'update');
          if (upd) {
            savedSettings = upd[1].settings;
            return { data: { id: UUID_G_F1, settings: savedSettings }, error: null };
          }
          return {
            data: {
              id: UUID_G_F1,
              venue_id: 42,
              table_id: UUID_T2,
              game_type: 'nlh',
              stakes: '1/3',
              status: 'running',
              is_must_move: true,
              parent_game_id: UUID_G_MAIN,
              settings: { must_move_priority: 2, straddle: true },
            },
            error: null,
          };
        });
      }
      if (table === 'commander_seats') {
        return makeBuilder({
          data: [{
            id: '77777777-7777-4777-8777-777777777703',
            game_id: UUID_G_F1,
            seat_number: 3,
            player_id: UUID_MEM1,
            player_name: 'Phil Ivey',
            status: 'occupied',
            seated_at: '2026-12-12T00:00:00Z',
          }],
          error: null,
        });
      }
      if (table === 'commander_tables') {
        return makeBuilder({ data: [{ id: UUID_T2, table_number: 4 }], error: null });
      }
      if (table === 'commander_members') {
        return makeBuilder({ data: { id: UUID_MEM1, phone: '(512) 555-0199' }, error: null });
      }
      if (table === 'commander_activity_log') {
        return makeBuilder((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) activities.push(ins[1]);
          return { data: [], error: null };
        });
      }
      return makeBuilder({ data: [], error: null });
    };

    // Case 1: Twilio not configured -> graceful degradation, preserves existing settings
    mockState.twilioConfigured = false;
    const rDegraded = mockReqRes({
      method: 'POST',
      query: { id: UUID_G_F1 },
      body: {
        player_name: 'Phil Ivey',
        seat_number: 3,
        member_id: UUID_MEM1,
        destination_table: 1,
        send_sms: true,
      },
    });
    await handler(rDegraded.req, rDegraded.res);
    expect(rDegraded.res.statusCode).toBe(200);
    expect(rDegraded.res.body.data.notified).toBe(true);
    expect(rDegraded.res.body.data.sms_sent).toBe(false);
    expect(rDegraded.res.body.data.reason).toContain('Twilio');
    expect(savedSettings.must_move_priority).toBe(2);
    expect(savedSettings.straddle).toBe(true);
    expect(savedSettings.must_move_notice.grace_minutes).toBe(5);
    expect(JSON.stringify(rDegraded.res.body)).not.toContain('555-0199');
    expect(activities).toHaveLength(1);

    // Case 2: Twilio configured + verified US mobile phone -> SMS sent via twilio.js
    mockState.twilioConfigured = true;
    mockState.rpcImpl = async (fn) => {
      if (fn === 'fn_sms_number_is_suppressed') return { data: false, error: null };
      if (fn === 'check_rate_limit_strict') return { data: true, error: null };
      return { data: true, error: null };
    };
    const rSms = mockReqRes({
      method: 'POST',
      query: { id: UUID_G_F1 },
      body: {
        player_name: 'Phil Ivey',
        seat_number: 3,
        member_id: UUID_MEM1,
        destination_table: 1,
        grace_minutes: 7,
        send_sms: true,
      },
    });
    await handler(rSms.req, rSms.res);
    expect(rSms.res.statusCode).toBe(200);
    expect(rSms.res.body.data.sms_sent).toBe(true);
    expect(mockState.smsCalls).toHaveLength(1);
    expect(mockState.smsCalls[0].to).toBe('+15125550199');
    expect(mockState.smsCalls[0].body).toContain('Table 1');

    // Case 3 (Security Regression): caller-supplied phishing player_name cannot override DB seat name,
    // mismatched member_id is rejected 409, unoccupied seat is rejected 409, and brush is rejected 403
    const rPhish = mockReqRes({
      method: 'POST',
      query: { id: UUID_G_F1 },
      body: {
        player_name: '% Click Evil Link',
        seat_number: 3,
        destination_table: 1,
        send_sms: true,
      },
    });
    await handler(rPhish.req, rPhish.res);
    expect(rPhish.res.statusCode).toBe(200);
    expect(rPhish.res.body.data.must_move_notice.player_name).toBe('Phil Ivey');
    expect(mockState.smsCalls[1].body).toContain('Phil Ivey');
    expect(mockState.smsCalls[1].body).not.toContain('Evil Link');

    const rMismatch = mockReqRes({
      method: 'POST',
      query: { id: UUID_G_F1 },
      body: {
        seat_number: 3,
        member_id: '66666666-6666-4666-8666-666666666699',
        destination_table: 1,
      },
    });
    await handler(rMismatch.req, rMismatch.res);
    expect(rMismatch.res.statusCode).toBe(409);

    const rEmptySeat = mockReqRes({
      method: 'POST',
      query: { id: UUID_G_F1 },
      body: {
        seat_number: 8,
        destination_table: 1,
      },
    });
    await handler(rEmptySeat.req, rEmptySeat.res);
    expect(rEmptySeat.res.statusCode).toBe(409);

    const prevRole = mockState.staff.role;
    mockState.staff.role = 'brush';
    const rBrush = mockReqRes({
      method: 'POST',
      query: { id: UUID_G_F1 },
      body: { seat_number: 3, destination_table: 1 },
    });
    await handler(rBrush.req, rBrush.res);
    mockState.staff.role = prevRole;
    expect(rBrush.res.statusCode).toBe(403);
    expect(mockState.smsCalls[0].body).toContain('7 Minutes');
    expect(JSON.stringify(rSms.res.body)).not.toContain('5550199');
  });
});

// ── 5. Feeder Chain Priority Reorder API ─────────────────────────────────────

describe('GET/POST /api/games/must-move-priority', () => {
  it('validates supervisor role, feeder ownership, updates settings.must_move_priority 1..N, and logs audit', async () => {
    const { default: handler } = await import('../../pages/api/games/must-move-priority.js');

    // Non-supervisor rejected 403
    mockState.staff.role = 'brush';
    const rBrush = mockReqRes({
      method: 'POST',
      body: { main_game_id: UUID_G_MAIN, ordered_feeder_ids: [UUID_G_F2, UUID_G_F1] },
    });
    await handler(rBrush.req, rBrush.res);
    expect(rBrush.res.statusCode).toBe(403);

    mockState.staff.role = 'manager';
    const updatedByGame = {};
    const audits = [];

    mockState.fromImpl = (table) => {
      if (table === 'commander_games') {
        return makeBuilder((calls) => {
          const upd = calls.find((c) => c[0] === 'update');
          if (upd) {
            const idEq = calls.find((c) => c[0] === 'eq' && c[1] === 'id');
            updatedByGame[idEq[2]] = upd[1].settings;
            return { data: { id: idEq[2], settings: upd[1].settings }, error: null };
          }
          return {
            data: [
              { id: UUID_G_MAIN, venue_id: 42, status: 'running', is_must_move: false, parent_game_id: null, settings: {} },
              { id: UUID_G_F1, venue_id: 42, status: 'running', is_must_move: true, parent_game_id: UUID_G_MAIN, settings: { keep_me: 'yes' } },
              { id: UUID_G_F2, venue_id: 42, status: 'running', is_must_move: true, parent_game_id: UUID_G_MAIN, settings: {} },
              { id: UUID_G_OTHER, venue_id: 42, status: 'running', is_must_move: false, parent_game_id: null, settings: {} },
            ],
            error: null,
          };
        });
      }
      if (table === 'commander_audit_logs') {
        return makeBuilder((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) audits.push(ins[1]);
          return { data: [], error: null };
        });
      }
      return makeBuilder({ data: [], error: null });
    };

    // Unlinked game rejected 400 INVALID_FEEDER
    const rUnlinked = mockReqRes({
      method: 'POST',
      body: { main_game_id: UUID_G_MAIN, ordered_feeder_ids: [UUID_G_OTHER] },
    });
    await handler(rUnlinked.req, rUnlinked.res);
    expect(rUnlinked.res.statusCode).toBe(400);
    expect(rUnlinked.res.body.error.code).toBe('INVALID_FEEDER');

    // Valid reorder updates priorities [F2 -> 1, F1 -> 2] preserving keep_me
    const rOk = mockReqRes({
      method: 'POST',
      body: { main_game_id: UUID_G_MAIN, ordered_feeder_ids: [UUID_G_F2, UUID_G_F1] },
    });
    await handler(rOk.req, rOk.res);
    expect(rOk.res.statusCode).toBe(200);
    expect(updatedByGame[UUID_G_F2].must_move_priority).toBe(1);
    expect(updatedByGame[UUID_G_F1].must_move_priority).toBe(2);
    expect(updatedByGame[UUID_G_F1].keep_me).toBe('yes');
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe('must_move_priority_reordered');
  });
});

// ── 6. Room-Wide Table-Change Request Queue API ──────────────────────────────

describe('GET/POST/PATCH /api/floor/table-changes', () => {
  it('creates requests with duplicate guard, reorders FIFO priority, completes/cancels, bounds to 25 closed, and audits', async () => {
    const { default: handler, compactTableChangeQueue, MAX_RECENT_CLOSED_REQUESTS } = await import('../../pages/api/floor/table-changes.js');
    expect(MAX_RECENT_CLOSED_REQUESTS).toBe(25);

    // Pure bound check: 35 closed + 2 active compacts to 2 active + 25 most recent closed
    const manyClosed = Array.from({ length: 35 }, (_, i) => ({
      id: `closed-${i}`,
      player_name: `P${i}`,
      status: i % 2 === 0 ? 'completed' : 'canceled',
      updated_at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
    }));
    const compacted = compactTableChangeQueue([
      { id: 'act-1', player_name: 'Active One', status: 'waiting', priority: 2 },
      { id: 'act-2', player_name: 'Active Two', status: 'waiting', priority: 1 },
      ...manyClosed,
    ]);
    expect(compacted.filter((x) => x.status === 'waiting').map((x) => x.id)).toEqual(['act-2', 'act-1']);
    expect(compacted.filter((x) => x.status !== 'waiting')).toHaveLength(25);

    // Stateful mock for desk_customization.table_change_queue + fn_commander_desk_patch
    let storedQueue = [];
    const audits = [];
    let deskUpdatedAt = '2026-12-12T01:00:00Z';

    mockState.fromImpl = (table) => {
      if (table === 'commander_venue_settings') {
        return makeBuilder({
          data: {
            desk_customization: { table_change_queue: storedQueue },
            updated_at: deskUpdatedAt,
          },
          error: null,
        });
      }
      if (table === 'commander_audit_logs') {
        return makeBuilder((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) audits.push(ins[1]);
          return { data: [], error: null };
        });
      }
      return makeBuilder({ data: [], error: null });
    };

    mockState.rpcImpl = async (fn, args) => {
      if (fn === 'fn_commander_desk_patch') {
        expect(args.p_path).toEqual(['table_change_queue']);
        storedQueue = args.p_value;
        deskUpdatedAt = new Date().toISOString();
        return { data: { ok: true, updated_at: deskUpdatedAt }, error: null };
      }
      return { data: true, error: null };
    };

    // POST first request
    const r1 = mockReqRes({
      method: 'POST',
      body: { player_name: 'Daniel Negreanu', from_table: 4, to_table: 1, game_type: 'NLH', stakes: '2/5' },
    });
    await handler(r1.req, r1.res);
    expect(r1.res.statusCode).toBe(201);
    const id1 = r1.res.body.data.request.id;

    // Duplicate guard rejects same player from same table with 409
    const rDup = mockReqRes({
      method: 'POST',
      body: { player_name: 'daniel negreanu', from_table: 4, to_table: 2, game_type: 'NLH', stakes: '2/5' },
    });
    await handler(rDup.req, rDup.res);
    expect(rDup.res.statusCode).toBe(409);
    expect(rDup.res.body.error.code).toBe('DUPLICATE_TABLE_CHANGE_REQUEST');

    // POST second request
    const r2 = mockReqRes({
      method: 'POST',
      body: { player_name: 'Maria Ho', from_table: 6, to_table: 1, game_type: 'NLH', stakes: '2/5' },
    });
    await handler(r2.req, r2.res);
    expect(r2.res.statusCode).toBe(201);
    const id2 = r2.res.body.data.request.id;

    // PATCH move_up puts Maria Ho ahead of Daniel Negreanu
    const rMoveUp = mockReqRes({ method: 'PATCH', body: { id: id2, action: 'move_up' } });
    await handler(rMoveUp.req, rMoveUp.res);
    expect(rMoveUp.res.statusCode).toBe(200);
    expect(rMoveUp.res.body.data.active_requests.map((x) => x.id)).toEqual([id2, id1]);

    // PATCH complete marks Maria Ho moved
    const rComplete = mockReqRes({ method: 'PATCH', body: { id: id2, action: 'complete' } });
    await handler(rComplete.req, rComplete.res);
    expect(rComplete.res.statusCode).toBe(200);
    expect(rComplete.res.body.data.active_requests.map((x) => x.id)).toEqual([id1]);
    expect(rComplete.res.body.data.recent_history[0].status).toBe('completed');

    // PATCH cancel marks Daniel canceled
    const rCancel = mockReqRes({ method: 'PATCH', body: { id: id1, action: 'cancel' } });
    await handler(rCancel.req, rCancel.res);
    expect(rCancel.res.statusCode).toBe(200);
    expect(rCancel.res.body.data.active_requests).toHaveLength(0);
    expect(rCancel.res.body.data.recent_history).toHaveLength(2);
    expect(audits.map((a) => a.action)).toEqual([
      'table_change_queue_added',
      'table_change_queue_added',
      'table_change_queue_move_up',
      'table_change_queue_complete',
      'table_change_queue_cancel',
    ]);
  });
});

// ── 7. UI & API Hygiene Contracts ────────────────────────────────────────────

describe('Wave 2 Lane 4 UI & Hygiene Contracts', () => {
  it('dealer-rotation.js wires Swap Dealers, Undo Last Push, 30-Min Down Chime, Break Queue, Pool Tabs, and Online Reconcile', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/dealer-rotation.js'), 'utf8');
    expect(src).toContain('/api/commander/dealers/swap');
    expect(src).toContain('/api/commander/dealers/undo-push');
    expect(src).toContain('/api/commander/dealers/rotation');
    expect(src).toContain('Swap Dealers');
    expect(src).toContain('Undo Last Push');
    expect(src).toContain('Test Chime');
    expect(src).toContain('Break Queue');
    expect(src).toContain('Break Overdue');
    expect(src).toContain('Swap Relief');
    expect(src).toContain('Tournament Pool');
    expect(src).toContain('Combined Pool');
    expect(src).toContain("addEventListener('online'");
    expect(src).toContain('Connection Interrupted - Confirming Whether Action Landed...');
    expect(src).toContain("from '../../src/components/commander/shared/Satin'");
  });

  it('must-move.js wires Notify Player + Grace Countdown, Feeder Priority Reorder, Table-Change Queue, and Online Reconcile', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/must-move.js'), 'utf8');
    expect(src).toContain('/must-move-notify');
    expect(src).toContain('/api/commander/games/must-move-priority');
    expect(src).toContain('/api/commander/floor/table-changes');
    expect(src).toContain('Notify Player');
    expect(src).toContain('Grace Expired - Stalled Move');
    expect(src).toContain('Move Up');
    expect(src).toContain('Move Down');
    expect(src).toContain('Table-Change Requests');
    expect(src).toContain('Mark Moved');
    expect(src).toContain("addEventListener('online'");
    expect(src).toContain('Connection Interrupted - Confirming Whether Action Landed...');
    expect(src).toContain("from '../../src/components/commander/shared/Satin'");
  });

  it('all 5 new API routes set private no-store, apply rate limits, and use requireServiceRoleKey', () => {
    for (const rel of [
      'pages/api/dealers/swap.js',
      'pages/api/dealers/undo-push.js',
      'pages/api/games/[id]/must-move-notify.js',
      'pages/api/games/must-move-priority.js',
      'pages/api/floor/table-changes.js',
    ]) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, rel).toContain("res.setHeader('Cache-Control', 'private, no-store')");
      expect(src, rel).toContain('applyRateLimit');
      expect(src, rel).toContain('requireServiceRoleKey');
      expect(src, rel).not.toContain('NEXT_PUBLIC_SUPABASE_ANON_KEY');
    }
  });
});
