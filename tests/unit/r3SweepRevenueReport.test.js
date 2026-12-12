/**
 * r3 sweep (2026-12-11): GET /api/commander/reports/revenue read the range's
 * tournaments and their entries with one .limit(5000) request each; PostgREST
 * returns at most 1,000 rows, so a month of entries undercounted tournament
 * fees on the Revenue page.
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

describe('Revenue report tournament fees', () => {
  it('counts all 1,500 entries of the range', async () => {
    const tournaments = [];
    for (let i = 1; i <= 30; i += 1) tournaments.push({ id: `t-${String(i).padStart(3, '0')}`, venue_id: 10, name: `Day ${i}`, buyin_amount: 100, buyin_fee: 20, status: 'completed', scheduled_start: `2026-11-${String(i).padStart(2, '0')}T23:00:00.000Z` });
    const entries = [];
    for (let i = 1; i <= 1500; i += 1) entries.push({ id: `e-${String(i).padStart(5, '0')}`, tournament_id: tournaments[i % 30].id, status: 'finished', rebuy_count: 0, addon_taken: false });
    state.sb = createMaxRowsSupabase({ commander_tournaments: tournaments, commander_tournament_entries: entries });
    const { default: handler } = await import('../../pages/api/reports/revenue.js');
    const res = {
      statusCode: 200, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', range: 'custom', start: '2026-11-01', end: '2026-11-30' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.tournaments.entries).toBe(1500);
    expect(res.body.data.totals.tournament_fees).toBe(30000);
  });
});
