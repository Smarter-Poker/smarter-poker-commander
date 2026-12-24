/**
 * Free Roll qualification sync (2026-12-23): off-peak hours on the room's own
 * clock, a window nobody has played in yet, players who no longer have hours
 * in it, and more sessions than one database page.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness } from './helpers/w2cHarness';
import { runFreerollQualificationSync } from '../../src/lib/commander/freerollSyncEngine';
import { computeOffPeakOverlapMinutes, isWithinOffPeakWindow } from '../../src/lib/commander/freerollOffPeak';
import { computeTableSeatFreerollProgress } from '../../pages/api/freerolls/seat-progress';

vi.mock('../../src/lib/commander/selfExclusionGuard', () => ({
  getExcludedPlayerIdsForVenue: async () => [], EXCLUSION_CHECK_UNAVAILABLE_MESSAGE: 'x',
}));

const NY = 'America/New_York';
const AS_OF = '2026-12-16T12:00:00.000Z';
let venueSeq = 700; // the time zone read is cached per venue
let venue;
const event = (extra = {}) => ({
  id: 'fr-1', venue_id: venue, name: 'Weekly Grind', qualification_type: 'cash_hours', qualification_threshold: 5,
  qualification_period: 'weekly', qualification_start: '2026-12-14T05:00:00.000Z', qualification_end: '2026-12-21T05:00:00.000Z',
  status: 'qualifying', prize_pool: 1000, settings: {}, ...extra,
});
const stats = (player_id, extra = {}) => ({ id: `st-${player_id}`, venue_id: venue, player_id, hours_this_month: 40, hours_this_year: 400, total_hours: 400, is_vip: false, ...extra });
const session = (id, player_id, from, to) => ({ id, venue_id: venue, player_id, player_name: player_id, status: 'completed', check_in_at: from, check_out_at: to });
const seed = (tables) => {
  harness.reset({
    poker_venues: [{ id: venue, timezone: NY }], commander_freerolls: [], commander_freeroll_qualifications: [],
    commander_player_sessions: [], commander_player_stats: [], commander_table_seats: [], profiles: [], ...tables,
  });
  const from = harness.db.client.from;
  harness.db.client.from = (name) => {
    const b = from(name);
    const upsert = b.upsert;
    // One row per player, as the unique key makes it.
    b.upsert = (rows, opts) => {
      if (name !== 'commander_freeroll_qualifications') return upsert(rows, opts);
      const table = harness.db.tables[name];
      for (const r of rows) {
        const hit = table.find((t) => t.player_id === r.player_id && t.freeroll_id === r.freeroll_id);
        if (hit) Object.assign(hit, r); else table.push({ ...r });
      }
      return Promise.resolve({ data: null, error: null });
    };
    return b;
  };
  harness.db.rpcHandlers.commander_freeroll_aggregate_sessions = () => ({ data: null, error: { message: 'not installed' } });
};
const sync = (fr) => runFreerollQualificationSync(harness.client(), fr, { asOfIso: AS_OF });
const row = (id) => harness.db.tables.commander_freeroll_qualifications.find((q) => q.player_id === id);
beforeEach(() => { venue = ++venueSeq; vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('a new window nobody has played in yet', () => {
  it('qualifies nobody from month-to-date hours', async () => {
    seed({ commander_player_stats: [stats('p-1')] });
    const summary = await sync(event());
    expect(summary.qualified_count).toBe(0);
    expect(row('p-1')).toBeUndefined();
  });

  it('still uses the running stats when the event has no window', async () => {
    seed({ commander_player_stats: [stats('p-1')] });
    await sync(event({ qualification_start: null, qualification_end: null }));
    expect(row('p-1')).toMatchObject({ is_qualified: true, hours_logged: 40 });
  });

  it('keeps the VIP list, with no hours', async () => {
    seed({ commander_player_stats: [stats('vip', { is_vip: true }), stats('p-1')], commander_player_sessions: [session('s-1', 'p-1', '2026-12-14T15:00:00Z', '2026-12-14T17:00:00Z')] });
    await sync(event({ qualification_type: 'vip_tier', qualification_threshold: 0 }));
    expect(row('vip')).toMatchObject({ is_qualified: true, hours_logged: 0 });
    expect(row('p-1')).toBeUndefined();
  });
});

describe('a listed player with nothing in the window', () => {
  const listed = (player_id, extra = {}) => ({ id: `q-${player_id}`, freeroll_id: 'fr-1', player_id, player_name: player_id, hours_logged: 40, is_qualified: true, manually_added: false, notes: null, ...extra });

  it('is worked out again at zero; rows added by staff, carried over or paid for stay', async () => {
    seed({ commander_freeroll_qualifications: [
      listed('stale'), listed('by-staff', { manually_added: true }), listed('carried', { hours_logged: 6, rollover_hours: 6 }),
      listed('redeemed', { points_redeemed: 50, points_refunded: false }),
    ] });
    await sync(event());
    expect(row('stale')).toMatchObject({ is_qualified: false, hours_logged: 0, qualified_at: null });
    expect(row('by-staff')).toMatchObject({ is_qualified: true, hours_logged: 40 });
    expect(row('carried')).toMatchObject({ is_qualified: true, hours_logged: 6 });
    expect(row('redeemed').is_qualified).toBe(true);
  });

  it('adds carried hours to the hours played, the same after every sync, and leaves them out of the pool', async () => {
    seed({
      commander_freerolls: [event()],
      commander_freeroll_qualifications: [listed('p-1', { hours_logged: 3, rollover_hours: 3, is_qualified: false })],
      commander_player_sessions: [session('s-1', 'p-1', '2026-12-14T15:00:00Z', '2026-12-14T17:00:00Z')],
    });
    const fr = event({ settings: { progressive_pool: { enabled: true, amount_per_hour: 1 } } });
    await sync(fr);
    const pool = () => harness.db.tables.commander_freerolls[0].progressive_pool_accrued;
    expect(row('p-1')).toMatchObject({ hours_logged: 5, rollover_hours: 3, is_qualified: true });
    const first = pool();
    await sync(fr);
    expect(row('p-1')).toMatchObject({ hours_logged: 5, rollover_hours: 3 });
    expect(pool()).toBe(first);
  });

  it("leaves a 'custom' event's hand-kept list alone", async () => {
    seed({ commander_freeroll_qualifications: [listed('kept')] });
    await sync(event({ qualification_type: 'custom' }));
    expect(row('kept')).toMatchObject({ is_qualified: true, hours_logged: 40 });
  });
});

describe('more sessions than one database page', () => {
  // 1,150 half-hour sessions; ten of them belong to the player who needs them all.
  const many = (lateFrom) => Array.from({ length: 1150 }, (_, i) => ({
    id: `s-${String(i).padStart(5, '0')}`, player_id: i >= lateFrom && i < lateFrom + 10 ? 'late' : 'bulk', minutes: 30,
  }));

  it('counts all of them from the database function', async () => {
    seed({});
    let requests = 0;
    const rows = many(1140).map((m) => ({
      session_id: m.id, player_id: m.player_id, player_name: m.player_id, check_in_at: '2026-12-14T15:00:00Z', check_out_at: '2026-12-14T15:30:00Z',
      effective_start: '2026-12-14T15:00:00Z', effective_end: '2026-12-14T15:30:00Z', clamped_minutes: m.minutes, paused_minutes: 0, stakes: '1/3',
    }));
    harness.db.client.rpc = () => {
      let out = [...rows].reverse(); // no promised order
      const q = {
        gt: (c, v) => { out = out.filter((r) => r[c] > v); return q; },
        order: (c) => { out.sort((a, b) => (a[c] < b[c] ? -1 : 1)); return q; },
        limit: (n) => { out = out.slice(0, n); return q; },
        then: (ok, bad) => { requests += 1; return Promise.resolve({ data: out.slice(0, 1000), error: null }).then(ok, bad); },
      };
      return q;
    };
    await sync(event());
    expect(requests).toBe(2);
    expect(row('late')).toMatchObject({ hours_logged: 5, is_qualified: true });
    expect(row('bulk').hours_logged).toBe(570);
  });

  it('counts all of them from the table when the function is missing', async () => {
    seed({ commander_player_sessions: many(700).map((m) => session(m.id, m.player_id, '2026-12-14T15:00:00Z', '2026-12-14T15:30:00Z')).reverse() });
    // Postgres promises no order between two requests that ask for none.
    const from = harness.db.client.from;
    harness.db.client.from = (name) => {
      const b = from(name);
      if (name !== 'commander_player_sessions') return b;
      let ordered = false;
      const { order, then } = b;
      b.order = (...args) => { ordered = true; return order(...args); };
      b.then = (ok, bad) => { if (!ordered) harness.db.tables[name].reverse(); return then(ok, bad); };
      return b;
    };
    await sync(event());
    expect(row('late').hours_logged).toBe(5);
    expect(row('bulk').hours_logged).toBe(570);
  });
});

describe('off-peak hours', () => {
  const settings = { off_peak_multiplier: 2, off_peak_schedule: 'Mon-Thu 10AM-4PM' };

  it('pays the bonus on the venue clock, not UTC', async () => {
    // Monday 10 AM to 2 PM in New York is 15:00-19:00 UTC: UTC reading paid one hour.
    seed({ commander_player_sessions: [session('s-1', 'p-1', '2026-12-14T15:00:00Z', '2026-12-14T19:00:00Z')] });
    await sync(event({ settings }));
    expect(row('p-1').session_breakdown[0].off_peak_minutes).toBe(240);
  });

  it('the seat display counts only the minutes inside the hours', () => {
    const [seat] = computeTableSeatFreerollProgress({
      freeroll: event({ settings, qualification_threshold: 20 }), tableNumber: 1, timeZone: NY, nowMs: Date.parse('2026-12-14T22:00:00Z'),
      tableSeats: [{ table_number: 1, seat_number: 1, status: 'occupied', player_id: 'p-1', player_name: 'Pat' }],
      // 3 PM to 5 PM: one of the two hours is off-peak.
      openPlayerSessions: [{ player_id: 'p-1', check_in_at: '2026-12-14T20:00:00Z', check_out_at: null }],
    });
    expect(seat.hours_logged_live).toBe(3);
  });

  it('honors the hours the room typed', () => {
    const at = (iso, text) => isWithinOffPeakWindow(iso, text, NY);
    expect(at('2026-12-18T13:00:00Z', 'Fri 7AM-9AM')).toBe(true); // Friday 8 AM
    expect(at('2026-12-18T16:00:00Z', 'Fri 7AM-9AM')).toBe(false);
    expect(at('2026-12-14T19:00:00Z', 'Mon 1-5PM')).toBe(true); // 2 PM
    expect(at('2026-12-14T16:30:00Z', 'Mon 11-12PM')).toBe(true); // 11:30 AM
  });

  it('reads every window of the example the editor shows', () => {
    const text = 'Mon–Thu 10:00 AM – 4:00 PM & Late Night 1AM–6AM';
    expect(isWithinOffPeakWindow('2026-12-14T17:00:00Z', text, NY)).toBe(true); // Mon noon
    expect(isWithinOffPeakWindow('2026-12-19T07:00:00Z', text, NY)).toBe(true); // Sat 2 AM
    expect(isWithinOffPeakWindow('2026-12-19T17:00:00Z', text, NY)).toBe(false); // Sat noon
    expect(isWithinOffPeakWindow('2026-12-16T17:00:00Z', 'Mon & Wed 10AM-2PM', NY)).toBe(true);
    expect(isWithinOffPeakWindow('2026-12-15T17:00:00Z', 'Mon & Wed 10AM-2PM', NY)).toBe(false);
  });

  it('counts overlapping windows once, and the short night of a clock change as it was', () => {
    expect(computeOffPeakOverlapMinutes('2026-12-14T15:00:00Z', '2026-12-14T21:00:00Z', 'Mon 10AM-3PM & Mon 1PM-4PM', NY)).toBe(360);
    // 2026-03-08: 2 AM becomes 3 AM, so 1 AM to 6 AM is four hours long.
    expect(computeOffPeakOverlapMinutes('2026-03-08T05:00:00Z', '2026-03-08T14:00:00Z', 'Late Night', NY)).toBe(240);
  });
});
