/**
 * r3 sweep (2026-12-11): GET /api/commander/reports/floor-shift read each
 * source with .limit(READ_LIMIT = 5000); PostgREST returns 1,000 rows, so a
 * busy business day's floor calls were counted from 1,000.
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
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

describe('Floor shift report', () => {
  it('counts all 1,500 floor calls of the day', async () => {
    const calls = [];
    for (let i = 1; i <= 1500; i += 1) calls.push({ id: i, venue_id: 10, table_number: 1, reason: 'chips', priority: 'normal', status: 'resolved', created_at: '2026-12-02T18:00:00.000Z', responded_at: '2026-12-02T18:01:00.000Z' });
    state.sb = createMaxRowsSupabase({ commander_floor_calls: calls });
    const { default: handler } = await import('../../pages/api/reports/floor-shift.js');
    const res = {
      statusCode: 200, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', date: '2026-12-02' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.unavailable).toEqual([]);
    expect(res.body.data.floor_calls.total).toBe(1500);
  });
});
