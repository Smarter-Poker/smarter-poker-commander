/**
 * Route audit 2026-12-10 (CMD-B), POST /api/kiosk/buy-time: the minutes and
 * the price both came from the request, so a staff PIN approved whatever pair
 * was sent (720 minutes for one dollar). The price is now the room's Time
 * Billing Rate for the minutes bought, worked out as the kiosk works it out
 * (12 an hour when the room has set no rate); any other amount is refused and
 * the ledger records the room's price.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDB_BUYTIME=<path to the origin/main copy>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

import { installPinLimiter } from './helpers/w2cHarness';

const { default: buyTime } = await import(process.env.CMDB_BUYTIME || '../../pages/api/kiosk/buy-time.js');

const BRUSH = staffRow('brush-a', 12, 'brush');
const CASHIER = staffRow('cashier-a', 12, 'cashier', { pin: '4821' });

let purchases;
beforeEach(() => {
  harness.reset({
    commander_staff: [BRUSH, CASHIER],
    commander_members: [{ id: 'm-1', venue_id: 12, first_name: 'Pat', last_name: 'Player', membership_status: 'active', time_balance_minutes: 0 }],
    commander_table_sessions: [],
    commander_venue_settings: [{ venue_id: 12, time_billing_rate: 10 }],
  });
  installPinLimiter(harness.db);
  purchases = [];
  harness.db.rpcHandlers.commander_txn_member_time_purchase = (a) => { purchases.push(a); return { data: { new_balance: a.p_minutes, previous_balance: 0, replayed: false }, error: null }; };
});

const buy = async (body) => call(buyTime, {
  method: 'POST',
  headers: await staffHeader(BRUSH),
  body: { member_id: 'm-1', payment_method: 'kiosk', staff_pin: '4821', idempotency_key: `k-${Math.random()}`, ...body },
});

describe('POST /api/kiosk/buy-time', () => {
  it('restricted: 720 minutes cannot be bought for one dollar', async () => {
    const res = await buy({ minutes: 720, amount: 1 });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('PRICE_MISMATCH');
    expect(purchases).toHaveLength(0);
  });

  it('restricted: an amount above the room price is refused too, so the ledger is the room price', async () => {
    const res = await buy({ minutes: 60, amount: 9999 });
    expect(res.statusCode).toBe(409);
    expect(purchases).toHaveLength(0);
  });

  it('restricted: a room with no rate set charges the kiosk default of 12 an hour, not what the request names', async () => {
    harness.db.tables.commander_venue_settings[0].time_billing_rate = 0;
    const cheap = await buy({ minutes: 120, amount: 2 });
    expect(cheap.statusCode).toBe(409);
    expect(purchases).toHaveLength(0);
    const right = await buy({ minutes: 120, amount: 24 });
    expect(right.statusCode).toBe(200);
    expect(purchases[0].p_amount_paid).toBe(24);
  });

  it('restricted: a rate that cannot be read refuses the sale', async () => {
    harness.db.failTables.commander_venue_settings = true;
    const res = await buy({ minutes: 60, amount: 10 });
    expect(res.statusCode).toBe(503);
    expect(purchases).toHaveLength(0);
  });

  it('allowed: the amount the kiosk works out for each package is accepted and recorded', async () => {
    for (const [minutes, amount] of [[30, 5], [60, 10], [90, 15], [240, 40]]) {
      const res = await buy({ minutes, amount });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.amount_paid).toBe(amount);
    }
    expect(purchases.map((p) => [p.p_minutes, p.p_amount_paid])).toEqual([[30, 5], [60, 10], [90, 15], [240, 40]]);
  });

  it('allowed: a wrong staff PIN is still refused after the price is right', async () => {
    const res = await buy({ minutes: 60, amount: 10, staff_pin: '0000' });
    expect(res.statusCode).toBe(403);
    expect(purchases).toHaveLength(0);
  });
});
