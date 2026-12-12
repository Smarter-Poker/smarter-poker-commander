/**
 * r3 sweep (2026-12-11): GET /api/commander/reports/daily (Daily Summary)
 * read each source with one .limit(5000) request; PostgREST returns at most
 * 1,000 rows, so comps and sessions past 1,000 vanished from the day.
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

describe('Daily Summary report', () => {
  it('counts all 1,500 comps and 1,200 player sessions of the day', async () => {
    const comps = [];
    for (let i = 1; i <= 1500; i += 1) comps.push({ id: i, venue_id: 10, type: 'award', amount: 2, created_at: '2026-12-02T18:00:00.000Z' });
    const sessions = [];
    for (let i = 1; i <= 1200; i += 1) sessions.push({ id: i, venue_id: 10, player_id: `p-${i}`, check_in_at: '2026-12-02T17:00:00.000Z', check_out_at: '2026-12-02T18:00:00.000Z' });
    state.sb = createMaxRowsSupabase({ commander_member_comp_log: comps, commander_player_sessions: sessions });
    const { default: handler } = await import('../../pages/api/reports/daily.js');
    const res = {
      statusCode: 200, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', date: '2026-12-02' } }, res);
    expect(res.statusCode).toBe(200);
    const { report } = res.body.data;
    expect(report.comps.issued).toBe(3000);
    expect(report.comps.award_count).toBe(1500);
    expect(report.summary.total_players).toBe(1200);
    expect(report.summary.total_sessions).toBe(1200);
  });
});
