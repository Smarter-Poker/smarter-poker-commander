/**
 * r3 sweep (2026-12-11): /api/commander/tax/w2g.
 *  1. The whole tax year is read, past PostgREST's 1,000-row page.
 *  2. Box 4 follows the recorded taxpayer-ID answer, never a stale
 *     withholding_required flag.
 *  3. The old manual withholding switch is refused once a TIN answer exists.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const state = vi.hoisted(() => ({ sb: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => ({ id: 's-1', venue_id: 10, role: 'manager' }) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/deskCustomizationWrite', () => ({ setDeskKey: async () => ({ error: null }) }));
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
  };
}
async function call(req) {
  vi.resetModules();
  const { default: handler } = await import('../../pages/api/tax/w2g.js');
  const r = res();
  await handler({ headers: {}, query: {}, ...req }, r);
  return r;
}
const event = (over = {}) => ({
  id: 'ev-1', venue_id: 10, player_id: null, event_type: 'tournament_win', event_date: '2026-06-01',
  gross_amount: 25000, buy_in: 550, net_amount: 24450, withholding_required: false, withholding_amount: 0,
  withholding_rate: null, tin_status: null, w2g_generated: false, notes: '[Player: Ann Winner]', created_at: '2026-06-01T20:00:00Z', ...over,
});

beforeEach(() => { state.sb = null; });

describe('tax year list', () => {
  it('totals every event of the year, not the first 1,000', async () => {
    const rows = [];
    for (let i = 1; i <= 1500; i += 1) {
      rows.push(event({ id: `ev-${String(i).padStart(5, '0')}`, gross_amount: 6000, buy_in: 0, net_amount: 6000, event_date: `2026-0${(i % 9) + 1}-15` }));
    }
    state.sb = createMaxRowsSupabase({ commander_tax_events: rows, poker_venues: [{ id: 10, name: 'Room' }], commander_venue_settings: [] });
    const r = await call({ method: 'GET', query: { venue_id: '10', year: '2026' } });
    expect(r.statusCode).toBe(200);
    expect(r.body.data.summary.total_events).toBe(1500);
    expect(r.body.data.summary.total_net).toBe(9000000);
    expect(r.body.data.summary.year_truncated).toBe(false);
  });
});

describe('W-2G box 4', () => {
  it('withholds nothing for a furnished TIN even when the stored flag says withhold', async () => {
    state.sb = createMaxRowsSupabase({ commander_tax_events: [event({ tin_status: 'on_file', withholding_required: true, withholding_amount: 6000, withholding_rate: 0.24 })] });
    const r = await call({ method: 'POST', body: { tax_event_id: 'ev-1' } });
    expect(r.statusCode).toBe(200);
    expect(r.body.data.w2g.box4_federal_withheld).toBe(0);
    expect(r.body.data.tax_event.withholding_required).toBe(false);
    expect(r.body.data.tax_event.withholding_amount).toBe(0);
  });

  it('withholds 24% of the full tournament winnings for a refused TIN even when the stored flag says not to', async () => {
    state.sb = createMaxRowsSupabase({ commander_tax_events: [event({ tin_status: 'refused', withholding_required: false })] });
    const r = await call({ method: 'POST', body: { tax_event_id: 'ev-1' } });
    expect(r.statusCode).toBe(200);
    expect(r.body.data.w2g.box4_federal_withheld).toBe(6000);
    expect(r.body.data.tax_event.withholding_required).toBe(true);
  });
});

describe('manual withholding switch', () => {
  it('is refused once the TIN answer is recorded', async () => {
    state.sb = createMaxRowsSupabase({ commander_tax_events: [event({ tin_status: 'on_file' })] });
    const r = await call({ method: 'PATCH', body: { tax_event_id: 'ev-1', withholding_required: true } });
    expect(r.statusCode).toBe(409);
    expect(r.body.error.code).toBe('TIN_STATUS_DECIDES');
    expect(state.sb.tables.commander_tax_events[0].withholding_required).toBe(false);
  });

  it('still works for an event with no TIN answer', async () => {
    state.sb = createMaxRowsSupabase({ commander_tax_events: [event()] });
    const r = await call({ method: 'PATCH', body: { tax_event_id: 'ev-1', withholding_required: true } });
    expect(r.statusCode).toBe(200);
    expect(state.sb.tables.commander_tax_events[0].withholding_amount).toBe(6000);
  });
});
