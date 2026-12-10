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
const DUAL_A = staffRow('dual-a', 12, 'dualrate');
const MANAGER_A = staffRow('mgr-a', 12, 'manager');

const tx = (id, amount, extra = {}) => ({
  id, venue_id: 12, type: 'buy_in', amount, player_name: 'Jane Doe', payment_method: 'cash',
  processed_by: 'cashier-a', voided_at: null, created_at: '2026-12-10T18:00:00Z', ...extra,
});

beforeEach(() => {
  const db = harness.reset({
    commander_staff: [CASHIER_A, DUAL_A, MANAGER_A],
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

  it('allowed: a cashier still voids their own transaction at or below the threshold', async () => {
    expect((await voidTx(CASHIER_A, 'tx-small')).statusCode).toBe(200);
    expect((await voidTx(CASHIER_A, 'tx-edge')).statusCode).toBe(200);
    expect(row('tx-small').voided_at).toBeTruthy();
  });

  it('allowed: a room that raised its threshold lets the cashier void up to it', async () => {
    setThreshold(10000);
    expect((await voidTx(CASHIER_A, 'tx-big')).statusCode).toBe(200);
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

  it('unchanged: buy-ins and cash-outs are not dual custody actions on the screen, so not here', async () => {
    const res = await call(cashier, {
      method: 'POST',
      headers: { ...(await staffHeader(CASHIER_A)), 'x-idempotency-key': 'cage_buy_in_9000' },
      body: { venue_id: 12, type: 'buy_in', amount: 9000, player_name: 'Jane Doe' },
    });
    expect(res.statusCode).toBe(201);
  });
});
