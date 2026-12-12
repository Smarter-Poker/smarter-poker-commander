/**
 * r3 sweep (2026-12-11): GET /api/commander/reports/staff-sla (Staff
 * Activity scorecards) read floor calls, rotations, cash, clock and schedule
 * with one .limit(5000) request each; PostgREST returns 1,000, so a busy
 * window scored a cashier on part of their transactions.
 */
import { describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const state = vi.hoisted(() => ({ sb: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardManager: async () => ({ id: 's-1', venue_id: 10, role: 'manager' }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

describe('Staff SLA scorecards', () => {
  it('count all 1,500 of a cashier\'s transactions', async () => {
    const at = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const cash = [];
    for (let i = 1; i <= 1500; i += 1) cash.push({ id: i, venue_id: 10, type: 'buy_in', processed_by: 'st-a', voided_by: null, voided_at: null, created_at: at });
    state.sb = createMaxRowsSupabase({
      commander_staff: [{ id: 'st-a', venue_id: 10, display_name: 'Cashier A', role: 'cashier', is_active: true }],
      commander_cash_transactions: cash,
    });
    const { default: handler } = await import('../../pages/api/reports/staff-sla.js');
    const res = {
      statusCode: 200, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', days: '30' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.unavailable_sources).toEqual([]);
    const card = res.body.data.scorecards.find((c) => c.staff_id === 'st-a' || c.display_name === 'Cashier A');
    expect(card.cashier_txns_count).toBe(1500);
  });
});
