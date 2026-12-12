/**
 * r3 sweep (2026-12-11): GET /api/commander/reports/anomaly-radar
 *  - read cash and audit rows with one .limit(2000) request each (PostgREST
 *    returns 1,000), so a month's radar judged the newest 1,000 events;
 *  - scored the room on zeros when the day-close, time-clock or settings read
 *    failed. It now names those sources and the panel says Incomplete.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';
import { radarIncompleteNote } from '../../src/components/commander/reports/AnomalyRadarPanel.jsx';

const state = vi.hoisted(() => ({ sb: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => ({ id: 's-1', venue_id: 10, role: 'manager' }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

async function call() {
  vi.resetModules();
  const { default: handler } = await import('../../pages/api/reports/anomaly-radar.js');
  const res = {
    statusCode: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  await handler({ method: 'GET', headers: {}, query: { venue_id: '10', range: 'week' } }, res);
  return res;
}

beforeEach(() => { state.sb = null; });

describe('anomaly radar route', () => {
  it('evaluates every cash row of the range', async () => {
    const at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const cash = [];
    for (let i = 1; i <= 1500; i += 1) cash.push({ id: i, venue_id: 10, type: 'buy_in', amount: 10, processed_by: 'st-a', created_at: at, voided_at: null });
    state.sb = createMaxRowsSupabase({ commander_cash_transactions: cash, commander_venue_settings: [{ venue_id: 10, desk_customization: {} }] });
    const r = await call();
    expect(r.statusCode).toBe(200);
    expect(r.body.data.evaluated_counts.cash_transactions).toBe(1500);
    expect(r.body.data.sources_unavailable).toEqual([]);
  });

  it('names a source it could not read', async () => {
    const sb = createMaxRowsSupabase({ commander_venue_settings: [{ venue_id: 10, desk_customization: {} }] });
    const from = sb.from;
    sb.from = (table) => {
      const q = from(table);
      if (table === 'commander_time_clock') q.then = (resolve) => Promise.resolve({ data: null, error: { message: 'down' } }).then(resolve);
      return q;
    };
    state.sb = sb;
    const r = await call();
    expect(r.statusCode).toBe(200);
    expect(r.body.data.sources_unavailable).toEqual(['time_clock']);
    expect(radarIncompleteNote(r.body.data)).toBe('Incomplete: Time Clock Unavailable');
  });

  it('says nothing extra when every source was read', () => {
    expect(radarIncompleteNote({ sources_unavailable: [], rows_truncated: false })).toBe('');
  });
});
