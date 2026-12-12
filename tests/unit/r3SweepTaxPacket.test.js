/**
 * r3 sweep (2026-12-11): GET /api/commander/reports/tax-packet reads every
 * entry, tax event and tournament of the year, past PostgREST's 1,000-row
 * page, and fails rather than print "Unknown Player" when names cannot load.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const state = vi.hoisted(() => ({ sb: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => ({ id: 's-1', venue_id: 12, role: 'manager' }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

function res() {
  return {
    statusCode: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; },
  };
}
async function read(query = {}) {
  vi.resetModules();
  const { default: handler } = await import('../../pages/api/reports/tax-packet.js');
  const r = res();
  await handler({ method: 'GET', headers: {}, query: { year: '2026', ...query } }, r);
  return r;
}

function room() {
  const tournaments = [];
  for (let i = 1; i <= 150; i += 1) {
    tournaments.push({ id: `t-${String(i).padStart(4, '0')}`, venue_id: 12, name: `Event ${i}`, buyin_amount: 100, status: 'completed', scheduled_start: `2026-0${(i % 9) + 1}-10T18:00:00Z` });
  }
  const entries = [];
  for (let i = 1; i <= 1400; i += 1) {
    entries.push({ id: `e-${String(i).padStart(5, '0')}`, tournament_id: tournaments[i % 150].id, player_id: null, player_name: `Player ${i}`, status: 'finished', total_invested: 100, payout_amount: 0 });
  }
  // The only reportable cash, on the last entry by id.
  entries.push({ id: 'e-99999', tournament_id: 't-0150', player_id: 'p-1', player_name: 'Late Winner', status: 'finished', total_invested: 100, payout_amount: 9000, finish_position: 1 });
  return {
    poker_venues: [{ id: 12, name: 'Test Room', timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_tournaments: tournaments,
    commander_tournament_entries: entries,
    commander_tax_events: [],
    profiles: [{ id: 'p-1', display_name: 'Late Winner', full_name: 'Late Winner' }],
  };
}

beforeEach(() => { state.sb = null; });

describe('tax packet reads the whole year', () => {
  it('evaluates all 1,401 entries and finds the W-2G on the last one', async () => {
    state.sb = createMaxRowsSupabase(room());
    const r = await read();
    expect(r.statusCode).toBe(200);
    expect(r.body.data.summary.total_entries_evaluated).toBe(1401);
    expect(r.body.data.summary.w2g_count).toBe(1);
    expect(r.body.data.w2g_events[0].player_name).toBe('Late Winner');
  });

  it('fails instead of printing Unknown Player when the name lookup fails', async () => {
    const sb = createMaxRowsSupabase(room());
    const from = sb.from;
    sb.from = (table) => {
      if (table !== 'profiles') return from(table);
      const q = from(table);
      q.then = (resolve) => Promise.resolve({ data: null, error: { message: 'boom' } }).then(resolve);
      return q;
    };
    state.sb = sb;
    const r = await read();
    expect(r.statusCode).toBe(500);
  });
});
