// An 8 PM to 4 AM floor shift across midnight and across the room's business
// day cutoff (2026-12-11, floor resilience).
//
//  - Shift handoff (pages/api/shift-handoff.js) and the daily floor report
//    (pages/api/reports/daily.js) take the business date and its range from
//    businessDateKey / businessDayRange with the room's rollover hour.
//  - Push-due timing (Needs Attention, Dealer Rotation, the push countdown)
//    is elapsed time between instants, so midnight and DST cannot move it.
//  - Rotation History (GET /api/dealers/rotations?include_ended=1) starts at
//    the business day start. It ignored the rollover hour, so at 12:00 AM an
//    overnight shift lost every rotation from before midnight. Fixed here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessDateKey, businessDayRange, businessDayStartISO } from '../../src/lib/commander/businessDate';
import { DEALER_PUSH_DUE_MINUTES, floorAttentionRows, floorFeeds } from '../../src/lib/commander/floorAttention';

const TZ = 'America/Chicago';
// Friday 11 Dec 2026 is CST (UTC-6): local 8 PM = 02:00Z on the 12th.
const local = (day, hh, mm = 0) => new Date(Date.UTC(2026, 11, day, hh + 6, mm));
const shift = {
  start: local(11, 20),        // Fri 8:00 PM
  beforeMidnight: local(11, 23, 59),
  afterMidnight: local(12, 0, 1),
  beforeCutoff: local(12, 2, 59),
  afterCutoff: local(12, 3, 0),
  end: local(12, 4),           // Sat 4:00 AM
};

describe('shift handoff and floor report business date', () => {
  it('midnight rollover: the shift spans two business dates', () => {
    expect(businessDateKey(shift.start, TZ, 0)).toBe('2026-12-11');
    expect(businessDateKey(shift.beforeMidnight, TZ, 0)).toBe('2026-12-11');
    expect(businessDateKey(shift.afterMidnight, TZ, 0)).toBe('2026-12-12');
    expect(businessDateKey(shift.end, TZ, 0)).toBe('2026-12-12');
  });

  it('6 AM cutoff: the whole 8 PM to 4 AM shift is one business date', () => {
    for (const at of Object.values(shift)) expect(businessDateKey(at, TZ, 6)).toBe('2026-12-11');
    const range = businessDayRange('2026-12-11', TZ, 6);
    expect(range).toEqual({ start: '2026-12-11T12:00:00.000Z', end: '2026-12-12T12:00:00.000Z' });
    // Every instant of the shift is inside the range the handoff and report filter on.
    for (const at of Object.values(shift)) {
      expect(at.toISOString() >= range.start && at.toISOString() < range.end).toBe(true);
    }
  });

  it('3 AM cutoff: the date turns at the cutoff, not at midnight', () => {
    expect(businessDateKey(shift.afterMidnight, TZ, 3)).toBe('2026-12-11');
    expect(businessDateKey(shift.beforeCutoff, TZ, 3)).toBe('2026-12-11');
    expect(businessDateKey(shift.afterCutoff, TZ, 3)).toBe('2026-12-12');
    expect(businessDateKey(shift.end, TZ, 3)).toBe('2026-12-12');
    const yesterday = businessDayRange('2026-12-11', TZ, 3);
    expect(yesterday.end).toBe(shift.afterCutoff.toISOString());
  });

  it('a report day with a cutoff stays 24 hours across the fall DST change', () => {
    // 1 Nov 2026: clocks fall back at 2 AM; the business day is 25 hours.
    const range = businessDayRange('2026-10-31', TZ, 6);
    expect((Date.parse(range.end) - Date.parse(range.start)) / 3600000).toBe(25);
  });
});

describe('push-due timing across midnight', () => {
  const dealers = floorFeeds.find(feed => feed.key === 'dealers');
  const slot = (startedAt) => ({ string_slots: [{ table_id: 't1', table_number: 1, dealer_id: 'd1', dealer_name: 'Dee', started_at: startedAt.toISOString() }] });

  it('a dealer down at 11:45 PM is due at 12:15 AM, not before', () => {
    const down = local(11, 23, 45);
    expect(floorAttentionRows(dealers, slot(down), false, local(12, 0, 14).getTime())).toEqual([]);
    const due = floorAttentionRows(dealers, slot(down), false, local(12, 0, DEALER_PUSH_DUE_MINUTES - 15).getTime());
    expect(due).toEqual([expect.objectContaining({ label: 'Table 1 Dealer Push Due', detail: 'Dee · 30 Min On Table' })]);
  });

  it('the fall-back hour does not hide or invent a push', () => {
    const down = new Date('2026-11-01T06:20:00Z');            // 1:20 AM CDT
    const sameWallLater = new Date('2026-11-01T07:10:00Z');   // 1:10 AM CST, 50 minutes later
    expect(floorAttentionRows(dealers, slot(down), false, sameWallLater.getTime())[0].detail).toBe('Dee · 50 Min On Table');
  });
});

// ── Rotation History window (the bug) ─────────────────────────────────────
const state = vi.hoisted(() => ({ orFilters: [], rollover: 6 }));
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: () => {
      const builder = {
        select: () => builder, eq: () => builder, is: () => builder, in: () => builder, order: () => builder,
        or: (f) => { state.orFilters.push(f); return builder; },
        then: (resolve, reject) => Promise.resolve({ data: [], error: null }).then(resolve, reject),
      };
      return builder;
    },
  }),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => ({ id: 's1', venue_id: 42, role: 'manager' }),
  guardWriteStaff: async () => ({ id: 's1', venue_id: 42, role: 'manager' }),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => TZ,
  fetchVenueRolloverHour: async () => state.rollover,
  fetchVenueBusinessContext: async () => ({ timeZone: TZ, rolloverHour: state.rollover }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

function call(handler, query) {
  const res = {
    statusCode: 200, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; },
  };
  return Promise.resolve(handler({ method: 'GET', query, headers: {} }, res)).then(() => res);
}

describe('Rotation History follows the room cutoff', () => {
  beforeEach(() => { state.orFilters = []; vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('at 12:30 AM with a 6 AM cutoff, history still starts at 6 AM yesterday', async () => {
    vi.setSystemTime(local(12, 0, 30));
    const { default: handler } = await import('../../pages/api/dealers/rotations.js');
    const res = await call(handler, { venue_id: '42', include_ended: '1' });
    expect(res.statusCode).toBe(200);
    expect(state.orFilters).toEqual([`ended_at.is.null,started_at.gte.${businessDayStartISO(local(12, 0, 30), TZ, 6)}`]);
    expect(state.orFilters[0]).toContain('2026-12-11T12:00:00.000Z');
  });

  it('a room on a midnight rollover still turns at midnight', async () => {
    state.rollover = 0;
    vi.setSystemTime(local(12, 0, 30));
    const { default: handler } = await import('../../pages/api/dealers/rotations.js');
    await call(handler, { venue_id: '42', include_ended: '1' });
    expect(state.orFilters[0]).toContain('2026-12-12T06:00:00.000Z');
  });
});
