/**
 * r3 sweep (2026-12-11): the cage's Title 31 tab (GET /api/cashier/title31)
 * kept its own aggregation. It counted only 'cash_out' as cash out (the
 * shared rule also counts 'payout'), so a $12,000 cash payout was a CTR on
 * Close Day and nothing at the cage, and it never raised a structuring review.
 * It now aggregates with complianceGuard.evaluateTitle31DailyCash.
 */
import { describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';
import { evaluateTitle31DailyCash } from '../../src/lib/commander/complianceGuard';

const state = vi.hoisted(() => ({ sb: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => ({ id: 's-1', venue_id: 10, role: 'cashier' }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const rows = [
  { id: 1, venue_id: 10, type: 'payout', amount: 12000, payment_method: 'cash', player_name: 'Big Cash', created_at: '2026-12-02T20:00:00.000Z', voided_at: null },
  { id: 2, venue_id: 10, type: 'buy_in', amount: 4500, payment_method: 'cash', player_name: 'Splitter', created_at: '2026-12-02T18:00:00.000Z', voided_at: null },
  { id: 3, venue_id: 10, type: 'buy_in', amount: 4500, payment_method: 'cash', player_name: 'Splitter', created_at: '2026-12-02T19:00:00.000Z', voided_at: null },
  { id: 4, venue_id: 10, type: 'buy_in', amount: 2500, payment_method: 'cash', player_name: 'Watcher', created_at: '2026-12-02T19:30:00.000Z', voided_at: null },
];

describe('cage Title 31 tab', () => {
  it('flags what Close Day flags, plus its Watch tier', async () => {
    state.sb = createMaxRowsSupabase({ commander_cash_transactions: rows.map((r) => ({ ...r })) });
    const { default: handler } = await import('../../pages/api/cashier/title31.js');
    const res = {
      statusCode: 200, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', date: '2026-12-02' } }, res);
    expect(res.statusCode).toBe(200);
    const shared = evaluateTitle31DailyCash(rows);
    expect(res.body.data.ctr_count).toBe(shared.ctr_count);
    expect(res.body.data.ctr_count).toBe(1);
    expect(res.body.data.players.find((p) => p.player_name === 'Big Cash').tier).toBe('ctr');
    expect(res.body.data.mtl_count).toBe(1);
    expect(res.body.data.structuring_count).toBe(1);
    expect(res.body.data.players.find((p) => p.player_name === 'Splitter').structuring_review).toBe(true);
    expect(res.body.data.watch_count).toBe(1);
  });
});
