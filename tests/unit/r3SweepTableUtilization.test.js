/**
 * r3 sweep (2026-12-11): GET /api/commander/reports/table-utilization read
 * sessions, time purchases and games with one .limit(5000) request each.
 * PostgREST returns at most 1,000 rows a request, so a busy range lost rows
 * and `sessions_truncated` (>= 5,000) could never be true. Each source is now
 * read 1,000 a page.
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

describe('table utilization', () => {
  it('counts all 1,500 sessions and 1,200 time purchases of the range', async () => {
    const sessions = [];
    for (let i = 1; i <= 1500; i += 1) {
      const h = String(10 + (i % 10)).padStart(2, '0');
      sessions.push({ id: i, venue_id: 10, table_number: 1, started_at: `2026-12-02T${h}:00:00.000Z`, ended_at: `2026-12-02T${h}:30:00.000Z`, status: 'ended' });
    }
    const purchases = [];
    for (let i = 1; i <= 1200; i += 1) {
      purchases.push({ id: i, venue_id: 10, type: 'time_purchase', amount: 10, table_number: 1, voided_at: null, created_at: '2026-12-02T15:00:00.000Z' });
    }
    state.sb = createMaxRowsSupabase({
      commander_tables: [{ id: 't1', venue_id: 10, table_number: 1, table_name: 'One', max_seats: 9, mode: 'cash', status: 'open' }],
      commander_table_sessions: sessions,
      commander_cash_transactions: purchases,
      commander_games: [],
    });
    const { default: handler } = await import('../../pages/api/reports/table-utilization.js');
    const res = {
      statusCode: 200, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', range: 'custom', start: '2026-12-02', end: '2026-12-02' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary.total_sessions).toBe(1500);
    expect(res.body.data.tables[0].revenue).toBe(12000);
    expect(res.body.data.summary.sessions_truncated).toBe(false);
  });
});
