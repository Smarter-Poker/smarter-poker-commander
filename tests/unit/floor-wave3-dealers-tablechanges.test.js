/**
 * Wave 3 Lane 2 Comprehensive Unit, API & UI Contract Tests:
 *  1. Atomic Dealer Swap API (`pages/api/dealers/swap.js` -> `commander_floor_swap_dealers`)
 *  2. Atomic Undo Last Push API (`pages/api/dealers/undo-push.js` -> `commander_floor_undo_push`)
 *  3. Pre-Push Dealer Certification & Workload Helper (`src/lib/commander/dealerPushPreview.js`)
 *  4. Atomic Table-Change Transfer API (`pages/api/floor/table-changes.js` -> `commander_floor_table_change_seat`)
 *  5. Lazy Modal Split, Write Recovery, SmarterDesign, Zero Em-Dash & Flat-Button Guardrail Contracts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  computeDealerWorkload,
  evaluatePushStringCertifications,
  buildCertifiedPushAdjustment,
  isDealerCertifiedForGame,
} from '../../src/lib/commander/dealerPushPreview.js';
import { findFlatButtons } from '../../scripts/scan-flat-buttons.mjs';

const ROOT = join(__dirname, '..', '..');

const UUID_STAFF = '99999999-9999-4999-8999-999999999999';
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
const UUID_G1 = '44444444-4444-4444-8444-444444444401';
const UUID_G2 = '44444444-4444-4444-8444-444444444402';
const UUID_G3 = '44444444-4444-4444-8444-444444444403';
const UUID_OP1 = '55555555-5555-4555-8555-555555555501';
const UUID_OP2 = '55555555-5555-4555-8555-555555555502';
const UUID_MEM1 = '66666666-6666-4666-8666-666666666601';
const UUID_SEAT1 = '77777777-7777-4777-8777-777777777701';
const UUID_REQ1 = '88888888-8888-4888-8888-888888888801';

const mockState = {
  staff: {
    id: UUID_STAFF,
    venue_id: 42,
    role: 'floor',
    display_name: 'Elena Floor',
    permissions: {},
  },
  fromImpl: null,
  rpcImpl: null,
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
    id: UUID_STAFF,
    venue_id: 42,
    role: 'floor',
    display_name: 'Elena Floor',
    permissions: {},
  };
  mockState.fromImpl = null;
  mockState.rpcImpl = null;
});

afterEach(() => {
  vi.clearAllMocks();
});

// ── 1. Atomic Dealer Swap RPC Wiring ─────────────────────────────────────────

describe('Wave 3: POST /api/dealers/swap -> commander_floor_swap_dealers', () => {
  it('invokes commander_floor_swap_dealers with locked p_change contract, propagates P0409 conflicts, and replays idempotently', async () => {
    const { default: handler } = await import('../../pages/api/dealers/swap.js');

    // Invalid operation_key rejected 400
    const rBadKey = mockReqRes({
      method: 'POST',
      body: { table_a: UUID_T1, table_b: UUID_T2, operation_key: 'not-a-uuid' },
    });
    await handler(rBadKey.req, rBadKey.res);
    expect(rBadKey.res.statusCode).toBe(400);
    expect(rBadKey.res.body.error.code).toBe('INVALID_REQUEST_ID');

    const rpcCalls = [];
    const audits = [];
    let rpcMode = 'ok';

    mockState.rpcImpl = async (fn, args) => {
      rpcCalls.push({ fn, args });
      if (fn !== 'commander_floor_swap_dealers') return { data: null, error: null };
      if (rpcMode === 'conflict') {
        return {
          data: null,
          error: {
            code: 'P0409',
            details: 'ROTATION_CHANGED',
            message: 'The dealer assignment changed. Refresh the roster.',
          },
        };
      }
      return {
        data: {
          message: 'Swapped Sarah To Table 2 And Carlos To Table 1',
          swapped_at: '2026-12-12T12:00:00Z',
          table_a: {
            id: UUID_T1,
            table_number: 1,
            previous_dealer_id: UUID_D1,
            previous_dealer_name: 'Sarah',
            new_dealer_id: UUID_D2,
            new_dealer_name: 'Carlos',
            new_rotation_id: 'rot-new-a',
          },
          table_b: {
            id: UUID_T2,
            table_number: 2,
            previous_dealer_id: UUID_D2,
            previous_dealer_name: 'Carlos',
            new_dealer_id: UUID_D1,
            new_dealer_name: 'Sarah',
            new_rotation_id: 'rot-new-b',
          },
        },
        error: null,
      };
    };

    mockState.fromImpl = (table) => {
      if (table === 'commander_floor_operation_receipts') {
        return makeBuilder({ data: null, error: null });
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
      if (table === 'commander_games') {
        return makeBuilder({
          data: [
            { id: UUID_G1, table_id: UUID_T1, game_type: 'nlh', status: 'running' },
            { id: UUID_G2, table_id: UUID_T2, game_type: 'nlh', status: 'running' },
          ],
          error: null,
        });
      }
      if (table === 'commander_dealers') {
        return makeBuilder({
          data: [
            { id: UUID_D1, venue_id: 42, name: 'Sarah', certified_games: ['nlh'], current_status: 'dealing', is_active: true },
            { id: UUID_D2, venue_id: 42, name: 'Carlos', certified_games: ['nlh', 'plo'], current_status: 'dealing', is_active: true },
          ],
          error: null,
        });
      }
      if (table === 'commander_dealer_rotations') {
        return makeBuilder({
          data: [
            { id: UUID_R1, venue_id: 42, dealer_id: UUID_D1, dealer_name: 'Sarah', table_id: UUID_T1, table_number: 1, started_at: '2026-12-12T11:30:00Z', ended_at: null },
            { id: UUID_R2, venue_id: 42, dealer_id: UUID_D2, dealer_name: 'Carlos', table_id: UUID_T2, table_number: 2, started_at: '2026-12-12T11:30:00Z', ended_at: null },
          ],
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

    // Success call sends exact p_venue, p_key, p_change
    const rOk = mockReqRes({
      method: 'POST',
      body: {
        table_a_id: UUID_T1,
        table_b_id: UUID_T2,
        expected_rotation_a_id: UUID_R1,
        expected_rotation_b_id: UUID_R2,
        request_id: UUID_OP1,
      },
    });
    await handler(rOk.req, rOk.res);
    expect(rOk.res.statusCode).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]).toEqual({
      fn: 'commander_floor_swap_dealers',
      args: {
        p_venue: 42,
        p_key: UUID_OP1,
        p_change: {
          table_a_id: UUID_T1,
          table_b_id: UUID_T2,
          expected_rotation_a_id: UUID_R1,
          expected_rotation_b_id: UUID_R2,
          actor: UUID_STAFF,
        },
      },
    });
    expect(rOk.res.body.data.table_a.new_rotation_id).toBe('rot-new-a');
    expect(rOk.res.body.data.table_a.dealer_id).toBe(UUID_D2);
    expect(rOk.res.body.data.table_b.new_rotation_id).toBe('rot-new-b');
    expect(rOk.res.body.data.rotations).toHaveLength(2);
    expect(audits).toHaveLength(1);

    // P0409 conflict maps via floorRejection to 409 Title Case and skips audit log
    rpcMode = 'conflict';
    const rConflict = mockReqRes({
      method: 'POST',
      body: { table_a: UUID_T1, table_b: UUID_T2, expected_rotation_a: UUID_R1, expected_rotation_b: UUID_R2 },
    });
    await handler(rConflict.req, rConflict.res);
    expect(rConflict.res.statusCode).toBe(409);
    expect(rConflict.res.body.error.code).toBe('ROTATION_CHANGED');
    expect(rConflict.res.body.error.message).toBe('The Dealer Assignment Changed. Refresh The Roster.');
    expect(audits).toHaveLength(1);
  });
});

// ── 2. Atomic Undo Last Push RPC Wiring ──────────────────────────────────────

describe('Wave 3: GET/POST /api/dealers/undo-push -> commander_floor_undo_push', () => {
  it('builds deterministic p_change payload, maps P0409 cleanly, and replays idempotent operation_key', async () => {
    const { default: handler } = await import('../../pages/api/dealers/undo-push.js');
    const nowMs = Date.now();
    const pushIso = new Date(nowMs - 45_000).toISOString();
    const priorStartIso = new Date(nowMs - 1_800_000).toISOString();

    const rpcCalls = [];
    const audits = [];
    let rpcError = null;
    let storedReceipt = null;

    mockState.rpcImpl = async (fn, args) => {
      rpcCalls.push({ fn, args });
      if (rpcError) return { data: null, error: rpcError };
      const result = {
        message: 'Last Push Undone. Restored 2 Dealer Assignments.',
        undone_at: '2026-12-12T12:05:00Z',
        restored_count: 2,
        restored: [
          { table_id: UUID_T1, table_number: 1, dealer_id: UUID_D1, dealer_name: 'Sarah', rotation_id: 'r-rest-1' },
          { table_id: UUID_T2, table_number: 2, dealer_id: UUID_D2, dealer_name: 'Carlos', rotation_id: 'r-rest-2' },
        ],
      };
      storedReceipt = { operation: 'undo_push', intent: args.p_change, result };
      return { data: result, error: null };
    };

    mockState.fromImpl = (table) => {
      if (table === 'commander_floor_operation_receipts') {
        return makeBuilder({ data: storedReceipt, error: null });
      }
      if (table === 'commander_dealer_rotations') {
        return makeBuilder((calls) => {
          if (calls.some((c) => c[0] === 'is' && c[1] === 'ended_at')) {
            return {
              data: [
                { id: UUID_R3, venue_id: 42, dealer_id: UUID_D3, dealer_name: 'Devon', table_id: UUID_T1, table_number: 1, started_at: pushIso, ended_at: null },
                { id: UUID_R4, venue_id: 42, dealer_id: UUID_D1, dealer_name: 'Sarah', table_id: UUID_T2, table_number: 2, started_at: pushIso, ended_at: null },
              ],
              error: null,
            };
          }
          return {
            data: [
              // Deliberately out of table order to prove deterministic sorting by table_number ASC
              { id: UUID_R2, venue_id: 42, dealer_id: UUID_D2, dealer_name: 'Carlos', table_id: UUID_T2, table_number: 2, started_at: priorStartIso, ended_at: pushIso },
              { id: UUID_R1, venue_id: 42, dealer_id: UUID_D1, dealer_name: 'Sarah', table_id: UUID_T1, table_number: 1, started_at: priorStartIso, ended_at: pushIso },
            ],
            error: null,
          };
        });
      }
      if (table === 'commander_dealers') {
        return makeBuilder({
          data: [
            { id: UUID_D1, venue_id: 42, name: 'Sarah', current_status: 'dealing', is_active: true },
            { id: UUID_D2, venue_id: 42, name: 'Carlos', current_status: 'on_break', is_active: true },
            { id: UUID_D3, venue_id: 42, name: 'Devon', current_status: 'dealing', is_active: true },
          ],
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

    // 1) POST invokes commander_floor_undo_push with exact locked schema
    const rOk = mockReqRes({ method: 'POST', body: { venue_id: 42, operation_key: UUID_OP1 } });
    await handler(rOk.req, rOk.res);
    expect(rOk.res.statusCode).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe('commander_floor_undo_push');
    expect(rpcCalls[0].args.p_venue).toBe(42);
    expect(rpcCalls[0].args.p_key).toBe(UUID_OP1);
    expect(rpcCalls[0].args.p_change).toEqual({
      push_timestamp: pushIso,
      current_rotation_ids: [UUID_R3, UUID_R4],
      restore_assignments: [
        { table_id: UUID_T1, dealer_id: UUID_D1 },
        { table_id: UUID_T2, dealer_id: UUID_D2 },
      ],
      break_dealer_id: UUID_D2,
      entered_dealer_id: UUID_D3,
      actor: UUID_STAFF,
      max_age_seconds: 300,
    });
    expect(rOk.res.body.data.restored).toHaveLength(2);
    expect(rOk.res.body.data.restored_count).toBe(2);
    expect(audits).toHaveLength(1);

    // 2) Retry with same operation_key replays cleanly without writing duplicate audit
    const rReplay = mockReqRes({ method: 'POST', body: { venue_id: 42, operation_key: UUID_OP1 } });
    await handler(rReplay.req, rReplay.res);
    expect(rReplay.res.statusCode).toBe(200);
    expect(rReplay.res.headers['x-idempotent-replay']).toBe('true');
    expect(rReplay.res.body.data.restored_count).toBe(2);
    expect(audits).toHaveLength(1);

    // 3) Cross-operation receipt reuse fails closed with 409 REQUEST_CHANGED
    storedReceipt = { operation: 'swap_dealers', intent: {}, result: { swapped: true } };
    const rWrongOp = mockReqRes({ method: 'POST', body: { venue_id: 42, operation_key: UUID_OP1 } });
    await handler(rWrongOp.req, rWrongOp.res);
    expect(rWrongOp.res.statusCode).toBe(409);
    expect(rWrongOp.res.body.error.code).toBe('REQUEST_CHANGED');
    expect(rpcCalls).toHaveLength(1);

    // 4) P0409 from RPC maps cleanly to 409 without audit
    storedReceipt = null;
    rpcError = { code: 'P0409', details: 'UNDO_STALE', message: 'A dealer assignment changed. Review the rotation again.' };
    const rConflict = mockReqRes({ method: 'POST', body: { venue_id: 42, operation_key: UUID_OP2 } });
    await handler(rConflict.req, rConflict.res);
    expect(rConflict.res.statusCode).toBe(409);
    expect(rConflict.res.body.error.code).toBe('UNDO_STALE');
    expect(rConflict.res.body.error.message).toBe('A Dealer Assignment Changed. Review The Rotation Again.');
    expect(audits).toHaveLength(1);
  });
});

// ── 3. Pre-Push Dealer Certification & Break-Fairness Helper ─────────────────

describe('Wave 3: src/lib/commander/dealerPushPreview.js', () => {
  it('computes accurate downsToday, minutesSinceLastBreak, and currentDownMinutes across breaks and gaps', () => {
    const nowMs = Date.parse('2026-12-12T20:00:00Z');
    const dealers = [
      { id: UUID_D1, name: 'Sarah' },
      { id: UUID_D2, name: 'Carlos' },
      { id: UUID_D3, name: 'Devon' },
    ];
    const rotations = [
      // Sarah: 1 down before a 30m break, then 2 consecutive downs (total 3 downs today, 60m since break, 28m current down)
      { dealer_id: UUID_D1, started_at: '2026-12-12T18:00:00Z', ended_at: '2026-12-12T18:30:00Z', break_after: true },
      { dealer_id: UUID_D1, started_at: '2026-12-12T19:00:00Z', ended_at: '2026-12-12T19:32:00Z', break_after: false },
      { dealer_id: UUID_D1, started_at: '2026-12-12T19:32:00Z', ended_at: null, break_after: false },
      // Carlos: 4 consecutive downs with no break (125m since break -> overdueForBreak: true)
      { dealer_id: UUID_D2, started_at: '2026-12-12T17:55:00Z', ended_at: '2026-12-12T18:25:00Z', break_after: false },
      { dealer_id: UUID_D2, started_at: '2026-12-12T18:25:00Z', ended_at: '2026-12-12T18:55:00Z', break_after: false },
      { dealer_id: UUID_D2, started_at: '2026-12-12T18:55:00Z', ended_at: '2026-12-12T19:28:00Z', break_after: false },
      { dealer_id: UUID_D2, started_at: '2026-12-12T19:28:00Z', ended_at: null, break_after: false },
    ];

    const wl = computeDealerWorkload(rotations, dealers, nowMs);
    expect(wl[UUID_D1]).toMatchObject({
      downsToday: 3,
      consecutiveDowns: 2,
      minutesSinceLastBreak: 60,
      currentDownMinutes: 28,
      overdueForBreak: false,
    });
    expect(wl[UUID_D2]).toMatchObject({
      downsToday: 4,
      consecutiveDowns: 4,
      minutesSinceLastBreak: 125,
      currentDownMinutes: 32,
      overdueForBreak: true,
    });
    expect(wl[UUID_D3]).toMatchObject({
      downsToday: 0,
      consecutiveDowns: 0,
      minutesSinceLastBreak: 0,
      currentDownMinutes: 0,
      overdueForBreak: false,
    });
  });

  it('detects pre-push cert mismatches and computes one-tap swap_tables and assign_relief adjustments', () => {
    const dealers = [
      { id: UUID_D1, name: 'Sarah', certified_games: ['nlh'], current_status: 'dealing', is_active: true },
      { id: UUID_D2, name: 'Carlos', certified_games: ['nlh', 'plo'], current_status: 'dealing', is_active: true },
      { id: UUID_D3, name: 'Devon', certified_games: [], current_status: 'available', is_active: true }, // empty = unrestricted
    ];
    const dealersById = Object.fromEntries(dealers.map((d) => [d.id, d]));

    // Empty certified_games treated as unrestricted
    expect(isDealerCertifiedForGame(dealers[2], 'plo')).toBe(true);
    expect(isDealerCertifiedForGame(dealers[0], 'plo')).toBe(false);

    // String: T8 (NLH, Sarah) -> T9 (PLO, Carlos). On next push Sarah moves from T8 to T9 (PLO) -> mismatch!
    // Swapping Sarah (T8) with Carlos (T9) puts Carlos on T8 (pushes to T9 PLO) and Sarah on T9 (pushes to Break)!
    const stringSlots = [
      { table_id: UUID_T1, table_number: 8, rotation_id: UUID_R1, dealer_id: UUID_D1, dealer_name: 'Sarah', game_type: 'nlh' },
      { table_id: UUID_T2, table_number: 9, rotation_id: UUID_R2, dealer_id: UUID_D2, dealer_name: 'Carlos', game_type: 'plo' },
    ];
    const tableGameMap = { [UUID_T1]: 'nlh', [UUID_T2]: 'plo' };

    const evalRes = evaluatePushStringCertifications(stringSlots, dealers[2], tableGameMap, dealersById);
    expect(evalRes.hasMismatches).toBe(true);
    expect(evalRes.mismatchCount).toBe(1);
    expect(evalRes.mismatches[0].message).toBe('Table 9 Is PLO - Sarah Is Certified For NLH');
    expect(evalRes.mismatches[0].message).not.toContain('—');

    const adjustments = buildCertifiedPushAdjustment(
      evalRes.mismatches,
      stringSlots,
      [dealers[2]],
      tableGameMap,
      dealersById
    );
    expect(adjustments).toHaveLength(1);
    expect(adjustments[0].type).toBe('swap_tables');
    expect(adjustments[0].tableAId).toBe(UUID_T1);
    expect(adjustments[0].tableBId).toBe(UUID_T2);
    expect(adjustments[0].buttonLabel).toBe('Swap To Certified Dealer');

    // On-deck dealer uncertified for Table 1 (PLO) -> recommends assign_relief using certified available dealer
    const onDeckNlhOnly = { id: 'd-on-deck', name: 'Mina', certified_games: ['nlh'], current_status: 'available', is_active: true };
    const reliefPlo = { id: 'd-relief', name: 'Tariq', certified_games: ['nlh', 'plo'], current_status: 'available', is_active: true };
    const ploFirstSlots = [
      { table_id: UUID_T2, table_number: 9, rotation_id: UUID_R2, dealer_id: UUID_D2, dealer_name: 'Carlos', game_type: 'plo' },
    ];
    const evalOnDeck = evaluatePushStringCertifications(ploFirstSlots, onDeckNlhOnly, { [UUID_T2]: 'plo' }, {
      ...dealersById,
      [onDeckNlhOnly.id]: onDeckNlhOnly,
    });
    expect(evalOnDeck.hasMismatches).toBe(true);
    expect(evalOnDeck.mismatches[0].isFromOnDeck).toBe(true);

    const reliefAdj = buildCertifiedPushAdjustment(
      evalOnDeck.mismatches,
      ploFirstSlots,
      [onDeckNlhOnly, reliefPlo],
      { [UUID_T2]: 'plo' },
      dealersById
    );
    expect(reliefAdj).toHaveLength(1);
    expect(reliefAdj[0].type).toBe('assign_relief');
    expect(reliefAdj[0].reliefDealerId).toBe(reliefPlo.id);
    expect(reliefAdj[0].targetTableId).toBe(UUID_T2);
  });
});

// ── 4. Atomic Table-Change Transfer Preview & Execution ──────────────────────

describe('Wave 3: GET/PATCH /api/floor/table-changes -> commander_floor_table_change_seat', () => {
  it('previews live open seats excluding commander_seats, commander_table_seats, and commander_table_sessions', async () => {
    const { default: handler } = await import('../../pages/api/floor/table-changes.js');

    const queue = [{
      id: UUID_REQ1,
      player_name: 'Phil Ivey',
      member_id: UUID_MEM1,
      from_table: 4,
      to_table: 1,
      game_type: 'NLH',
      stakes: '2/5',
      status: 'waiting',
      priority: 1,
      created_at: '2026-12-12T10:00:00Z',
    }];

    mockState.fromImpl = (table) => {
      if (table === 'commander_venue_settings') {
        return makeBuilder({ data: { desk_customization: { table_change_queue: queue }, updated_at: '2026-12-12T10:00:00Z' }, error: null });
      }
      if (table === 'commander_tables') {
        return makeBuilder({
          data: [
            { id: UUID_T1, table_number: 1, max_seats: 6, game_type: 'nlh', stakes: '2/5', status: 'in_use' },
            { id: UUID_T2, table_number: 4, max_seats: 9, game_type: 'nlh', stakes: '2/5', status: 'in_use' },
          ],
          error: null,
        });
      }
      if (table === 'commander_games') {
        return makeBuilder({
          data: [
            { id: UUID_G1, table_id: UUID_T1, game_type: 'nlh', stakes: '2/5', status: 'running', max_players: 6 },
            { id: UUID_G2, table_id: UUID_T2, game_type: 'nlh', stakes: '2/5', status: 'running', max_players: 9 },
          ],
          error: null,
        });
      }
      if (table === 'commander_seats') {
        return makeBuilder({
          data: [
            { id: UUID_SEAT1, game_id: UUID_G2, seat_number: 3, player_id: UUID_MEM1, player_name: 'Phil Ivey', status: 'occupied', seated_at: '2026-12-12T09:00:00Z' },
            { id: 's-t1-1', game_id: UUID_G1, seat_number: 1, player_id: null, player_name: 'Seat One', status: 'occupied' },
          ],
          error: null,
        });
      }
      if (table === 'commander_table_seats') {
        return makeBuilder({
          data: [
            { table_number: 1, seat_number: 2, status: 'occupied', player_name: 'Physical Two' },
          ],
          error: null,
        });
      }
      if (table === 'commander_table_sessions') {
        return makeBuilder({
          data: [
            { id: 'ses-1', table_number: 1, seat_number: 4, status: 'active', player_name: 'Timed Four' },
          ],
          error: null,
        });
      }
      return makeBuilder({ data: [], error: null });
    };

    const rPreview = mockReqRes({
      method: 'GET',
      query: { venue_id: '42', preview_transfer_id: UUID_REQ1 },
    });
    await handler(rPreview.req, rPreview.res);
    expect(rPreview.res.statusCode).toBe(200);
    const preview = rPreview.res.body.data.transfer_preview;
    expect(preview).toMatchObject({
      request_id: UUID_REQ1,
      source_game_id: UUID_G2,
      source_seat_number: 3,
      seat_id: UUID_SEAT1,
      target_game_id: UUID_G1,
      target_table_number: 1,
      can_execute_seat_move: true,
      reason: null,
    });
    // Seats 1 (commander_seats), 2 (commander_table_seats), 4 (commander_table_sessions) excluded out of 1..6
    expect(preview.open_seats).toEqual([3, 5, 6]);
  });

  it('executes commander_floor_table_change_seat BEFORE completing queue row, blocks completion on 409 conflict, and supports replay + mark_only', async () => {
    const { default: handler } = await import('../../pages/api/floor/table-changes.js');

    let storedQueue = [{
      id: UUID_REQ1,
      player_name: 'Phil Ivey',
      member_id: UUID_MEM1,
      from_table: 4,
      to_table: 1,
      game_type: 'NLH',
      stakes: '2/5',
      status: 'waiting',
      priority: 1,
      created_at: '2026-12-12T10:00:00Z',
    }];
    let deskPatches = 0;
    const rpcCalls = [];
    const audits = [];
    let rpcConflict = true;

    mockState.fromImpl = (table) => {
      if (table === 'commander_venue_settings') {
        return makeBuilder({
          data: { desk_customization: { table_change_queue: storedQueue }, updated_at: '2026-12-12T10:00:00Z' },
          error: null,
        });
      }
      if (table === 'commander_tables') {
        return makeBuilder({
          data: [
            { id: UUID_T1, table_number: 1, max_seats: 9, game_type: 'nlh', stakes: '2/5', status: 'in_use' },
            { id: UUID_T2, table_number: 4, max_seats: 9, game_type: 'nlh', stakes: '2/5', status: 'in_use' },
          ],
          error: null,
        });
      }
      if (table === 'commander_games') {
        return makeBuilder({
          data: [
            { id: UUID_G1, table_id: UUID_T1, game_type: 'nlh', stakes: '2/5', status: 'running', max_players: 9 },
            { id: UUID_G2, table_id: UUID_T2, game_type: 'nlh', stakes: '2/5', status: 'running', max_players: 9 },
          ],
          error: null,
        });
      }
      if (table === 'commander_seats') {
        return makeBuilder({
          data: [
            { id: UUID_SEAT1, game_id: UUID_G2, seat_number: 3, player_id: UUID_MEM1, player_name: 'Phil Ivey', status: 'occupied', seated_at: '2026-12-12T09:00:00Z' },
          ],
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
      rpcCalls.push({ fn, args });
      if (fn === 'commander_floor_table_change_seat') {
        if (rpcConflict) {
          return {
            data: null,
            error: { code: 'P0409', details: 'SEAT_TAKEN', message: 'The target seat is no longer open.' },
          };
        }
        return {
          data: {
            from_table: 4,
            from_seat: 3,
            to_table: 1,
            to_seat: 5,
            player_name: 'Phil Ivey',
            player_id: UUID_MEM1,
            source_players: 7,
            target_players: 8,
            session_moved: true,
            message: 'Moved Phil Ivey From Table 4 Seat 3 To Table 1 Seat 5',
          },
          error: null,
        };
      }
      if (fn === 'fn_commander_desk_patch') {
        deskPatches += 1;
        storedQueue = args.p_value;
        return { data: { ok: true, updated_at: '2026-12-12T10:05:00Z' }, error: null };
      }
      return { data: true, error: null };
    };

    // 1) RPC 409 conflict leaves table-change queue untouched (does NOT mark completed!)
    const rConflict = mockReqRes({
      method: 'PATCH',
      body: {
        id: UUID_REQ1,
        action: 'complete',
        target_table_number: 1,
        destination_seat_number: 5,
        request_id: UUID_OP1,
        execute_seat_move: true,
      },
    });
    await handler(rConflict.req, rConflict.res);
    expect(rConflict.res.statusCode).toBe(409);
    expect(rConflict.res.body.error.code).toBe('SEAT_TAKEN');
    expect(rConflict.res.body.error.message).toBe('The Target Seat Is No Longer Open.');
    expect(deskPatches).toBe(0);
    expect(storedQueue[0].status).toBe('waiting');

    // 2) RPC succeeds -> completes queue row with transfer_receipt + writes audit log
    rpcConflict = false;
    const rOk = mockReqRes({
      method: 'PATCH',
      body: {
        id: UUID_REQ1,
        action: 'complete',
        target_table_number: 1,
        destination_seat_number: 5,
        request_id: UUID_OP1,
        execute_seat_move: true,
      },
    });
    await handler(rOk.req, rOk.res);
    expect(rOk.res.statusCode).toBe(200);
    expect(deskPatches).toBe(1);
    const seatRpc = rpcCalls.find((c) => c.fn === 'commander_floor_table_change_seat');
    expect(seatRpc.args).toEqual({
      p_venue: 42,
      p_key: UUID_OP1,
      p_change: {
        source_game_id: UUID_G2,
        target_game_id: UUID_G1,
        source_seat_number: 3,
        target_seat_number: 5,
        seat_id: UUID_SEAT1,
        expected: {
          player_id: UUID_MEM1,
          player_name: 'Phil Ivey',
          seated_at: '2026-12-12T09:00:00Z',
        },
        actor: UUID_STAFF,
      },
    });
    expect(rOk.res.body.data.transfer_receipt).toMatchObject({
      from_table: 4,
      from_seat: 3,
      to_table: 1,
      to_seat: 5,
      session_moved: true,
      operation_key: UUID_OP1,
    });
    expect(rOk.res.body.data.request.status).toBe('completed');
    expect(rOk.res.body.data.request.transfer_receipt.to_seat).toBe(5);
    expect(audits).toHaveLength(1);
    expect(audits[0].metadata.transfer_receipt.session_moved).toBe(true);

    // 3) Idempotent replay with same request_id returns 200 + X-Idempotent-Replay: true
    const rReplay = mockReqRes({
      method: 'PATCH',
      body: {
        id: UUID_REQ1,
        action: 'complete',
        target_table_number: 1,
        destination_seat_number: 5,
        request_id: UUID_OP1,
        execute_seat_move: true,
      },
    });
    await handler(rReplay.req, rReplay.res);
    expect(rReplay.res.statusCode).toBe(200);
    expect(rReplay.res.headers['x-idempotent-replay']).toBe('true');
    expect(rReplay.res.body.data.transfer_receipt.to_seat).toBe(5);

    // 4) mark_only: true bypasses seat RPC cleanly
    storedQueue = [{
      id: 'req-mark-only',
      player_name: 'Maria Ho',
      from_table: 4,
      to_table: 1,
      game_type: 'NLH',
      stakes: '2/5',
      status: 'waiting',
      priority: 1,
      created_at: '2026-12-12T10:10:00Z',
    }];
    const seatRpcCountBefore = rpcCalls.filter((c) => c.fn === 'commander_floor_table_change_seat').length;
    const rMarkOnly = mockReqRes({
      method: 'PATCH',
      body: { id: 'req-mark-only', action: 'complete', mark_only: true },
    });
    await handler(rMarkOnly.req, rMarkOnly.res);
    expect(rMarkOnly.res.statusCode).toBe(200);
    expect(rMarkOnly.res.body.data.seat_move_skipped).toBe(true);
    expect(rpcCalls.filter((c) => c.fn === 'commander_floor_table_change_seat').length).toBe(seatRpcCountBefore);
  });
});

// ── 5. Wave 3 UI, Lazy Split, Palette, Em-Dash & Flat-Button Guardrails ─────

describe('Wave 3 Lane 2 UI & Guardrail Contracts', () => {
  it('dealer-rotation.js lazy-loads DealerRotationModals, wires cert guardrails, workload pills, and write recovery', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/dealer-rotation.js'), 'utf8');
    expect(src).toMatch(/dynamic\(\(\) => import\('\.\.\/\.\.\/src\/components\/commander\/dealers\/DealerRotationModals'\), \{ ssr: false \}\)/);
    expect(src).toContain('computeDealerWorkload');
    expect(src).toContain('evaluatePushStringCertifications');
    expect(src).toContain('buildCertifiedPushAdjustment');
    expect(src).toContain('Pre-Push Certification Warning');
    expect(src).toContain('Swap To Certified Dealer');
    expect(src).toContain('Since Break');
    expect(src).toContain('useFloorWriteRecovery');
    expect(src).toContain('FloorWriteRecoveryBanner');
  });

  it('must-move.js lazy-loads TableChangeTransferModal and wires useFloorWriteRecovery', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/must-move.js'), 'utf8');
    expect(src).toMatch(/dynamic\(\s*\(\) => import\('\.\.\/\.\.\/src\/components\/commander\/mustmove\/TableChangeTransferModal'\),\s*\{ ssr: false \}\s*\)/);
    expect(src).toContain('TableChangeTransferModal');
    expect(src).toContain('Move Seat');
    expect(src).toContain('useFloorWriteRecovery');
    expect(src).toContain('FloorWriteRecoveryBanner');
  });

  it('new lazy modals use zero raw flat buttons, 44px+ Satin controls, and zero em dashes across all owned files', () => {
    for (const rel of [
      'src/components/commander/dealers/DealerRotationModals.jsx',
      'src/components/commander/mustmove/TableChangeTransferModal.jsx',
    ]) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(findFlatButtons(src, rel), `${rel} must have 0 raw flat buttons`).toEqual([]);
      expect(src).toContain('SatinButton');
      expect(src).toContain('min-h-[44px]');
      expect(src).not.toContain('\u2014');
    }

    for (const rel of [
      'pages/api/dealers/swap.js',
      'pages/api/dealers/undo-push.js',
      'pages/api/floor/table-changes.js',
      'src/lib/commander/dealerPushPreview.js',
      'pages/commander/dealer-rotation.js',
      'pages/commander/must-move.js',
    ]) {
      const src = readFileSync(join(ROOT, rel), 'utf8');
      expect(src, `${rel} must contain zero em dashes`).not.toContain('\u2014');
    }
  });
});
