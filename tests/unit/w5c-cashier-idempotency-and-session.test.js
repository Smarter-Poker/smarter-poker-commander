/**
 * Security wave 5 (2026-12-09), POST /api/cashier:
 *  - Idempotency: a cashier write accepted a retry with no key, so a double
 *    tap, a network retry or an offline-queue replay recorded two buy-ins.
 *    A client key is now required and stored room-scoped in
 *    commander_cash_transactions.idempotency_key, whose partial unique index
 *    (20260728180053) makes the database refuse the second row.
 *  - Session binding: a caller-supplied session_id was stored without being
 *    checked to be a table session of the caller's room.
 * Real handler and real auth.js over the in-memory database, with the unique
 * index emulated (db.uniqueKeys).
 * Pre-fix run: W5C_CASHIER=<path to the origin/main copy> npx vitest run <this file>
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

const { default: cashier } = await import(process.env.W5C_CASHIER || '../../pages/api/cashier.js');

const CASHIER_A = staffRow('cashier-a', 12, 'cashier');
const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  const db = harness.reset({
    commander_staff: [CASHIER_A],
    commander_venue_settings: [],
    commander_cash_transactions: [],
    commander_table_sessions: [
      { id: SESSION_A, venue_id: 12, table_number: 3, seat_number: 2, status: 'active' },
      { id: SESSION_B, venue_id: 34, table_number: 1, seat_number: 5, status: 'active' },
    ],
  });
  db.uniqueKeys = { commander_cash_transactions: ['idempotency_key'] };
});

const rows = () => harness.db.tables.commander_cash_transactions;
const buyIn = (extra = {}) => ({ venue_id: 12, player_name: 'Jane Doe', type: 'buy_in', amount: 300, payment_method: 'cash', ...extra });
const post = async (body, key) => call(cashier, {
  method: 'POST',
  body,
  headers: { ...(await staffHeader(CASHIER_A)), ...(key ? { 'x-idempotency-key': key } : {}) },
});

describe('POST /api/cashier idempotency', () => {
  it('restricted: a write with no idempotency key is refused and records nothing', async () => {
    const res = await post(buyIn());
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(rows()).toHaveLength(0);
  });

  it('restricted: the same submit sent twice records ONE buy-in and returns the original', async () => {
    const first = await post(buyIn(), 'cashier_tx_0b6f3c1e-retry');
    const second = await post(buyIn(), 'cashier_tx_0b6f3c1e-retry');
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].idempotency_key).toBe('cashier:12:cashier_tx_0b6f3c1e-retry');
  });

  it('restricted: a key reused for a different transaction is refused', async () => {
    await post(buyIn(), 'cashier_tx_reused-key-1');
    const other = await post(buyIn({ amount: 900 }), 'cashier_tx_reused-key-1');
    expect(other.statusCode).toBe(409);
    expect(other.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].amount).toBe(300);
  });

  it('legitimate: two different buy-ins with their own keys are both recorded', async () => {
    expect((await post(buyIn(), 'cashier_tx_first-key-1')).statusCode).toBe(201);
    expect((await post(buyIn(), 'cashier_tx_second-key-2')).statusCode).toBe(201);
    expect(rows()).toHaveLength(2);
  });

  it('legitimate: the key may come in the body (offline queue replays carry the header)', async () => {
    const res = await post(buyIn({ idempotency_key: 'cashier_tx_body-key-01' }));
    expect(res.statusCode).toBe(201);
  });
});

describe('POST /api/cashier session binding', () => {
  it('restricted: a session of another room is refused and nothing is written', async () => {
    const res = await post(buyIn({ session_id: SESSION_B }), 'cashier_tx_cross-session');
    expect(res.statusCode).toBe(404);
    expect(res.body.code).toBe('SESSION_NOT_FOUND');
    expect(rows()).toHaveLength(0);
  });

  it('restricted: a session id that is not a table session id is refused', async () => {
    const missing = await post(buyIn({ session_id: '33333333-3333-4333-8333-333333333333' }), 'cashier_tx_missing-session');
    expect(missing.statusCode).toBe(404);
    const junk = await post(buyIn({ session_id: 'not-a-session' }), 'cashier_tx_junk-session');
    expect(junk.statusCode).toBe(400);
    expect(rows()).toHaveLength(0);
  });

  it('restricted: a session lookup that fails is a refusal, not a pass', async () => {
    harness.db.failTables.commander_table_sessions = true;
    const res = await post(buyIn({ session_id: SESSION_A }), 'cashier_tx_lookup-down');
    expect(res.statusCode).toBe(503);
    expect(rows()).toHaveLength(0);
  });

  it('legitimate: a session of this room is stored and its totals come back', async () => {
    const res = await post(buyIn({ session_id: SESSION_A }), 'cashier_tx_own-session');
    expect(res.statusCode).toBe(201);
    expect(rows()[0].session_id).toBe(SESSION_A);
    expect(res.body.player_totals).toMatchObject({ total_bought: 300 });
  });
});
