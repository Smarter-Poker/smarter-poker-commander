/**
 * r3 sweep (2026-12-11): GET /api/commander/reports/audit-logs (Staff
 * Activity page).
 *  - The shift summary read clock, cash and incident rows with one
 *    .limit(5000) request each (PostgREST returns 1,000), so a busy week's
 *    transactions per staff member undercounted.
 *  - Its date range and the audit log's date filters ran midnight to
 *    midnight, ignoring the venue rollover hour.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const state = vi.hoisted(() => ({ sb: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardManager: async () => ({ id: 's-1', venue_id: 10, role: 'manager' }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 }),
}));

async function call(query) {
  vi.resetModules();
  const { default: handler } = await import('../../pages/api/reports/audit-logs.js');
  const res = {
    statusCode: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  await handler({ method: 'GET', headers: {}, query: { venue_id: '10', ...query } }, res);
  return res;
}

beforeEach(() => { state.sb = null; });

describe('Staff Activity shift summary', () => {
  it('counts all 1,500 transactions of the range', async () => {
    const cash = [];
    for (let i = 1; i <= 1500; i += 1) cash.push({ id: i, venue_id: 10, type: 'buy_in', amount: 10, processed_by: 'st-a', created_at: '2026-12-02T18:00:00.000Z', voided_at: null });
    state.sb = createMaxRowsSupabase({
      commander_staff: [{ id: 'st-a', venue_id: 10, display_name: 'Cashier A', role: 'cashier' }],
      commander_cash_transactions: cash,
    });
    const r = await call({ view: 'shifts', date_from: '2026-12-02', date_to: '2026-12-02' });
    expect(r.statusCode).toBe(200);
    expect(r.body.data.totals.total_transactions).toBe(1500);
    expect(r.body.data.totals.total_volume).toBe(15000);
  });

  it('runs business days 4 AM to 4 AM', async () => {
    state.sb = createMaxRowsSupabase({
      commander_staff: [{ id: 'st-a', venue_id: 10, display_name: 'Cashier A', role: 'cashier' }],
      commander_cash_transactions: [
        // 2 AM Dec 3 Central: business day Dec 2.
        { id: 1, venue_id: 10, type: 'buy_in', amount: 10, processed_by: 'st-a', created_at: '2026-12-03T08:00:00.000Z', voided_at: null },
        // 2 AM Dec 2 Central: business day Dec 1.
        { id: 2, venue_id: 10, type: 'buy_in', amount: 10, processed_by: 'st-a', created_at: '2026-12-02T08:00:00.000Z', voided_at: null },
      ],
    });
    const r = await call({ view: 'shifts', date_from: '2026-12-02', date_to: '2026-12-02' });
    expect(r.body.data.totals.total_transactions).toBe(1);
  });
});
