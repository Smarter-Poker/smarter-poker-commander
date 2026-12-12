/**
 * r3 sweep (2026-12-11): the Exports page counted its date presets from the
 * device's Chicago calendar date. The list route now returns the venue's
 * business today (zone and rollover hour) and the presets count from it.
 */
import { describe, expect, it, vi } from 'vitest';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';
import { exportPresetRange } from '../../src/lib/commander/exportPresets';
import { businessDateKey } from '../../src/lib/commander/businessDate';

const state = vi.hoisted(() => ({ sb: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => {
  const manager = async () => ({ id: 's-1', venue_id: 10, role: 'manager' });
  return { guardManager: manager, guardStaff: manager };
});
vi.mock('../../src/lib/commander/rateLimit', () => ({ withRateLimit: (fn) => fn }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Los_Angeles', rolloverHour: 4 }),
}));

describe('exports date presets', () => {
  it('count from the given business today', () => {
    expect(exportPresetRange('today', '2026-12-02')).toEqual({ from: '2026-12-02', to: '2026-12-02' });
    expect(exportPresetRange('7d', '2026-12-02')).toEqual({ from: '2026-11-26', to: '2026-12-02' });
    expect(exportPresetRange('30d', '2026-12-02')).toEqual({ from: '2026-11-03', to: '2026-12-02' });
    expect(exportPresetRange('ytd', '2026-12-02')).toEqual({ from: '2026-01-01', to: '2026-12-02' });
    expect(exportPresetRange('all', '2026-12-02')).toEqual({ from: '', to: '' });
  });

  it('the list route returns the venue business today', async () => {
    state.sb = createMaxRowsSupabase({ commander_export_jobs: [] });
    const { default: handler } = await import('../../pages/api/exports/index.js');
    const res = {
      statusCode: 200, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.business_today).toBe(businessDateKey(new Date(), 'America/Los_Angeles', 4));
  });

  it('the page counts presets from it', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync('pages/commander/exports.js', 'utf8');
    expect(src).toContain('exportPresetRange(key, businessToday ||');
    expect(src).toContain('setBusinessToday(apiData(expJson).business_today)');
  });
});
