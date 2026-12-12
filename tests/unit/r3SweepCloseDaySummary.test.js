/**
 * r3 sweep (2026-12-11): Close Day's summary (GET /api/close-day?include_summary=1)
 * read the day's comps with one .limit(2000) request and the day's tournament
 * entries with one .limit(5000) request. PostgREST returns at most 1,000 rows,
 * so Comps Awarded and tournament fees silently undercounted on a busy day.
 */
import { describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';
import { businessDateKey, businessDayRange } from '../../src/lib/commander/businessDate';

const state = vi.hoisted(() => ({ sb: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => ({ id: 's-1', venue_id: 10, role: 'manager' }),
  guardManager: async () => ({ id: 's-1', venue_id: 10, role: 'manager' }),
  verifyPin: async () => null,
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  fetchVenueTimeZone: async () => 'America/Chicago',
}));

describe('Close Day summary', () => {
  it('counts all 1,500 comps and all 1,200 entries of the day', async () => {
    // Inside today's business day whatever the clock says.
    const day = businessDayRange(businessDateKey(new Date(), 'America/Chicago', 0), 'America/Chicago', 0);
    const at = new Date(Date.parse(day.start) + 1000).toISOString();
    const comps = [];
    for (let i = 1; i <= 1500; i += 1) comps.push({ id: i, venue_id: 10, type: 'award', amount: 1, created_at: at });
    const entries = [];
    for (let i = 1; i <= 1200; i += 1) entries.push({ id: `e-${String(i).padStart(5, '0')}`, tournament_id: 't-1', status: 'active', rebuy_count: 0, addon_taken: false });
    state.sb = createMaxRowsSupabase({
      commander_day_closes: [],
      commander_cash_transactions: [],
      commander_tournaments: [{ id: 't-1', venue_id: 10, name: 'Daily', status: 'running', buyin_amount: 100, buyin_fee: 20, scheduled_start: at }],
      commander_tournament_entries: entries,
      commander_member_comp_log: comps,
      commander_time_clock: [],
      commander_floor_calls: [],
      commander_shift_handoffs: [],
      commander_venue_settings: [{ venue_id: 10, room_open: true, desk_customization: {} }],
    });
    const { default: handler } = await import('../../pages/api/close-day.js');
    const res = {
      statusCode: 200, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', include_summary: '1' } }, res);
    expect(res.statusCode).toBe(200);
    const rev = res.body.data.summary.revenue;
    expect(rev.comps_awarded).toBe(1500);
    expect(rev.tournament_entries).toBe(1200);
    expect(rev.tournament_fees).toBe(24000);
  });
});
