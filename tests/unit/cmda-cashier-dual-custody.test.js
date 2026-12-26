/**
 * Route audit 2026-12-10, /api/cashier: dual custody lived in the cashier
 * screen only. The screen asks for a manager or owner PIN before a void, a
 * chip fill or a table credit above the room's Dual Custody Threshold
 * (Settings; 500 when unset); the route never looked, so a cage session could
 * void its own 5,000 buy-in, or send a 50,000 chip fill, by calling the route
 * directly. The route now applies the room's own rule to the person who
 * approved (the PIN override when there is one). Voids at or below the
 * threshold are unchanged, a cashier's own included.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDA_CASHIER=<path to the origin/main copy> npx vitest run <this file>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));
vi.mock('../../src/lib/commander/closedDayGuard', () => ({
  refuseIfDayClosed: async () => false,
  transactionDayIsClosed: async () => false,
  CLOSED_DAY_VOID_MESSAGE: 'Closed',
}));

const { default: cashier } = await import(process.env.CMDA_CASHIER || '../../pages/api/cashier.js');

const CASHIER_A = staffRow('cashier-a', 12, 'cashier');
const CASHIER_B = staffRow('cashier-b', 12, 'cashier');
const DUAL_A = staffRow('dual-a', 12, 'dualrate');
const MANAGER_A = staffRow('mgr-a', 12, 'manager');
const MANAGER_B = staffRow('mgr-b', 12, 'manager');

const tx = (id, amount, extra = {}) => ({
  id, venue_id: 12, type: 'buy_in', amount, player_name: 'Jane Doe', payment_method: 'cash',
  processed_by: 'cashier-a', voided_at: null, created_at: '2026-12-10T18:00:00Z', ...extra,
});

beforeEach(() => {
  const db = harness.reset({
    commander_staff: [CASHIER_A, CASHIER_B, DUAL_A, MANAGER_A, MANAGER_B],
    commander_venue_settings: [],
    commander_cash_transactions: [tx('tx-big', 5000), tx('tx-small', 200), tx('tx-edge', 500)],
    commander_table_sessions: [],
  });
  db.uniqueKeys = { commander_cash_transactions: ['idempotency_key'] };
});

const row = (id) => harness.db.tables.commander_cash_transactions.find((r) => r.id === id);
const override = async (r) => ({ 'x-staff-override': (await staffHeader(r))['x-staff-session'] });
const voidTx = async (session, id, extra = {}) => call(cashier, {
  method: 'PATCH', headers: { ...(await staffHeader(session)), ...extra }, body: { transaction_id: id, void_reason: 'Test' },
});
const chipOp = async (session, type, amount, extra = {}) => call(cashier, {
  method: 'POST',
  headers: { ...(await staffHeader(session)), 'x-idempotency-key': `cage_${type}_${amount}_${session.id}`, ...extra },
  body: { venue_id: 12, type, amount, table_number: 4 },
});
const setThreshold = (n) => {
  harness.db.tables.commander_venue_settings.push({ venue_id: 12, desk_customization: { tc_config: { dual_custody_threshold: n } } });
};

describe('PATCH /api/cashier void above the dual custody threshold', () => {
  it('restricted: a cashier cannot void their own 5,000 buy-in without a manager', async () => {
    const res = await voidTx(CASHIER_A, 'tx-big');
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(row('tx-big').voided_at).toBeNull();
  });

  it('restricted: a dual rate PIN is not a manager PIN', async () => {
    const res = await voidTx(CASHIER_A, 'tx-big', await override(DUAL_A));
    expect(res.statusCode).toBe(403);
    expect(row('tx-big').voided_at).toBeNull();
  });

  it('restricted: the room\'s own lower threshold is the one applied', async () => {
    setThreshold(100);
    const res = await voidTx(CASHIER_A, 'tx-small');
    expect(res.statusCode).toBe(403);
    expect(row('tx-small').voided_at).toBeNull();
  });

  it('restricted: a threshold that cannot be read refuses the void', async () => {
    harness.db.failTables.commander_venue_settings = { message: 'settings down' };
    const res = await voidTx(CASHIER_A, 'tx-big');
    expect(res.statusCode).toBe(503);
    expect(row('tx-big').voided_at).toBeNull();
  });

  it('allowed: a manager PIN on the cashier terminal voids it', async () => {
    const res = await voidTx(CASHIER_A, 'tx-big', await override(MANAGER_A));
    expect(res.statusCode).toBe(200);
    expect(row('tx-big').voided_at).toBeTruthy();
    expect(row('tx-big').voided_by).toBe('mgr-a');
  });

  it('requires a recorded void reason and reports the employee and verified authorizer', async () => {
    const headers = { ...(await staffHeader(CASHIER_A)), ...(await override(MANAGER_A)) };
    const invalid = await call(cashier, { method: 'PATCH', headers, body: {
      transaction_id: 'tx-big', void_reason: '   ',
    } });
    expect(invalid.body.code).toBe('VOID_REASON_REQUIRED');
    expect(row('tx-big').voided_at).toBeNull();

    const valid = await call(cashier, { method: 'PATCH', headers, body: {
      transaction_id: 'tx-big', void_reason: '  Duplicate Cash Tender  ',
    } });
    expect(valid.body.data).toMatchObject({
      id: 'tx-big', void_reason: 'Duplicate Cash Tender',
      staff_name: CASHIER_A.display_name, authorized_by: MANAGER_A.display_name,
    });
    expect(row('tx-big')).toMatchObject({ voided_by: MANAGER_A.id, void_reason: 'Duplicate Cash Tender' });
  });

  it('allowed: a distinct cashier voids a peer transaction at or below the threshold while self-void requires manager override', async () => {
    expect((await voidTx(CASHIER_A, 'tx-small')).statusCode).toBe(403);
    expect((await voidTx(CASHIER_A, 'tx-small', await override(MANAGER_A))).statusCode).toBe(200);
    expect((await voidTx(CASHIER_B, 'tx-edge')).statusCode).toBe(200);
    expect(row('tx-small').voided_at).toBeTruthy();
  });

  it('allowed: a room that raised its threshold lets a distinct cashier void up to it', async () => {
    setThreshold(10000);
    expect((await voidTx(CASHIER_B, 'tx-big')).statusCode).toBe(200);
  });
});

describe('POST /api/cashier chip fill and table credit above the threshold', () => {
  const chipRows = () => harness.db.tables.commander_cash_transactions.filter((r) => String(r.notes || '').startsWith('['));

  it('restricted: a cashier cannot record a 50,000 chip fill or table credit alone', async () => {
    expect((await chipOp(CASHIER_A, 'chip_fill', 50000)).statusCode).toBe(403);
    expect((await chipOp(CASHIER_A, 'table_credit', 50000)).statusCode).toBe(403);
    expect(chipRows()).toHaveLength(0);
  });

  it('allowed: a manager PIN records it, and a fill at or below the threshold needs none', async () => {
    expect((await chipOp(CASHIER_A, 'chip_fill', 50000, await override(MANAGER_A))).statusCode).toBe(201);
    expect((await chipOp(CASHIER_A, 'chip_fill', 500)).statusCode).toBe(201);
    expect(chipRows()).toHaveLength(2);
  });

  it('snapshots the previous dealer for the exact room and table, preserving it on retry', async () => {
    const rotation = (id, endedAt, extra = {}) => ({
      id, dealer_id: 'dealer-' + id, dealer_name: id, venue_id: 12, table_number: 4,
      started_at: '2026-12-10T09:00:00Z', ended_at: endedAt, ...extra,
    });
    harness.db.tables.commander_dealer_rotations = [
      rotation('Current Dealer', null),
      rotation('Different Room', '2026-12-10T12:00:00Z', { venue_id: 99 }),
      rotation('Different Table', '2026-12-10T12:00:00Z', { table_number: 5 }),
      rotation('Previous Dealer', '2026-12-10T11:00:00Z', { started_at: '2026-12-10T10:00:00Z' }),
      rotation('Earlier Dealer', '2026-12-10T10:00:00Z'),
    ];
    const authorization = await override(MANAGER_A);
    const first = await chipOp(CASHIER_A, 'table_credit', 50000, authorization);
    expect(first.statusCode).toBe(201);
    expect(first.body.data).toMatchObject({
      staff_name: MANAGER_A.display_name, authorized_by: MANAGER_A.display_name,
      previous_dealer_name: 'Previous Dealer',
    });
    expect(chipRows()[0].receipt_previous_dealer).toMatchObject({
      rotation_id: 'Previous Dealer', dealer_name: 'Previous Dealer',
    });

    harness.db.tables.commander_dealer_rotations.push(rotation('Later Dealer', '2026-12-10T13:00:00Z'));
    const replay = await chipOp(CASHIER_A, 'table_credit', 50000, authorization);
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data).toMatchObject({ id: first.body.data.id, previous_dealer_name: 'Previous Dealer' });
    expect(chipRows()).toHaveLength(1);
  });

  it('rejects a table credit when no completed dealer rotation is recorded', async () => {
    const res = await chipOp(CASHIER_A, 'table_credit', 50000, await override(MANAGER_A));
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('PREVIOUS_DEALER_UNCONFIRMED');
    expect(chipRows()).toHaveLength(0);
  });

  it('rejects a table credit when two different dealers have overlapping completed rotations', async () => {
    harness.db.tables.commander_dealer_rotations = [
      { id: 'rotation-a', dealer_id: 'dealer-a', dealer_name: 'Dealer A', venue_id: 12, table_number: 4,
        started_at: '2026-12-10T09:00:00Z', ended_at: '2026-12-10T10:30:00Z' },
      { id: 'rotation-b', dealer_id: 'dealer-b', dealer_name: 'Dealer B', venue_id: 12, table_number: 4,
        started_at: '2026-12-10T10:00:00Z', ended_at: '2026-12-10T11:00:00Z' },
    ];
    const res = await chipOp(CASHIER_A, 'table_credit', 50000, await override(MANAGER_A));
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('PREVIOUS_DEALER_UNCONFIRMED');
    expect(chipRows()).toHaveLength(0);
  });

  it('unchanged: buy-ins and cash-outs are not dual custody actions on the screen, so not here', async () => {
    const res = await call(cashier, {
      method: 'POST',
      headers: { ...(await staffHeader(CASHIER_A)), 'x-idempotency-key': 'cage_buy_in_9000' },
      body: { venue_id: 12, type: 'buy_in', amount: 9000, player_name: 'Jane Doe' },
    });
    expect(res.statusCode).toBe(201);
  });
});

describe('prepaid card purchase and void share the cashier authority', () => {
  const operation = 'a33cf809-b5c9-4218-95f2-53ffe3db75c9';
  const member = '51dc1e8d-4e13-4feb-b662-78f7d8251639';
  const send = async (actor,method,body,extraHeaders={}) => {
    const {default: prepaid} = await import('../../pages/api/cashier/prepaid');
    const headers = {...await staffHeader(actor),'x-idempotency-key':`prepaid_${operation}`,...extraHeaders};
    return call(prepaid,{method,headers,body});
  };
  const purchase = { venue_id:12, type:'time_purchase', player_name:'Member', payment_method:'cash', amount:12,
    prepaid_card:{member_id:member,minutes:60,operation_id:operation} };
  it('sends a verified sale to exactly one transactional writer and returns its receipts', async () => {
    const rpc = vi.fn(() => ({data:{transaction:{id:'sale',venue_id:12,type:'time_purchase',amount:12},balance:60,replayed:false}}));
    harness.db.rpcHandlers.commander_purchase_card_time = rpc;
    const res = await send(CASHIER_A,'POST',purchase);
    expect(res.statusCode).toBe(201);
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({p_member:member,p_actor:CASHIER_A.id,p_operation:operation,p_price:12,p_minutes:60}));
    expect(res.body).toMatchObject({data:{id:'sale'},prepaid_settled:true,prepaid_balance:60});
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(3);
  });
  it('refuses wrong-room purchases before the database operation', async () => {
    const rpc = vi.fn();
    harness.db.rpcHandlers.commander_purchase_card_time=rpc;
    expect((await send(CASHIER_A,'POST',{...purchase,venue_id:999})).statusCode).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('rejects a stale client and enforces dual custody before a card void', async () => {
    Object.assign(row('tx-big'), {type:'time_purchase',prepaid_receipt_id:'receipt'});
    const rpc = vi.fn(() => ({data:{transaction:{id:'tx-big',venue_id:12,type:'time_purchase'},balance:0,member_id:member,replayed:false}}));
    harness.db.rpcHandlers.commander_void_card_time_purchase = rpc;
    expect((await voidTx(MANAGER_A,'tx-big')).statusCode).toBe(409);
    expect((await send(CASHIER_A,'PATCH',{transaction_id:'tx-big',prepaid_void:true,void_reason:'Duplicate Sale'})).statusCode).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    expect((await send(MANAGER_A,'PATCH',{transaction_id:'tx-big',prepaid_void:true,void_reason:'Duplicate Sale'},{'x-second-staff-session':(await staffHeader(MANAGER_B))['x-staff-session']})).body.prepaid_settled).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
