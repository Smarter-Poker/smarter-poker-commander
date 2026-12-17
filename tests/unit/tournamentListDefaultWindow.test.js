/**
 * GET /api/commander/tournaments with no sort, status or date range used to
 * return the first 50 rows by scheduled_start ascending: the venue's OLDEST
 * tournaments. Past 50 events, every caller that then looked for open or
 * running statuses found nothing (the Cashier's Tournament Registration dialog
 * listed no events). These tests pin the replacement:
 *  (a) the unfiltered window is anchored on now, so today's and open events
 *      are in it however long the venue's history is;
 *  (b) truncation is always reported;
 *  (c) callers that name sort, status, dates or limit get what they did before;
 *  (d) the read-only is_stale_schedule flag.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const NOW = Date.parse('2026-12-17T20:00:00.000Z');
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const VENUE = '42';

const state = { staff: null, rows: [], queries: [], withCount: true, refuseWindow: false };

const LIVE = ['running', 'paused', 'break', 'final_table', 'hand_for_hand'];
const CURRENT_OR = /^status\.in\.\(running,paused,break,final_table,hand_for_hand\),scheduled_start\.gte\.(\S+)$/;
const REST_OR = /^status\.in\.\(completed,cancelled\),and\(status\.not\.in\.\(running,paused,break,final_table,hand_for_hand\),or\(scheduled_start\.lt\.([^,]+),scheduled_start\.is\.null\)\)$/;
const BROADCAST_OR = 'broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true';

/** Applies the recorded PostgREST calls to the in-memory rows. */
function run(calls) {
  let rows = state.rows.slice();
  const orders = [];
  let limit = null;
  for (const [op, ...a] of calls) {
    if (op === 'eq' && a[0] === 'venue_id') rows = rows.filter((r) => String(r.venue_id) === String(a[1]));
    else if (op === 'eq' && a[0] === 'poker_venues.is_active') rows = rows.filter((r) => r.poker_venues?.is_active !== false);
    else if (op === 'is' && a[0] === 'settings->>test_batch') rows = rows.filter((r) => r.settings?.test_batch == null);
    else if (op === 'not' && a[0] === 'status' && a[1] === 'in') {
      const out = a[2].replace(/[()"]/g, '').split(',');
      rows = rows.filter((r) => !out.includes(r.status));
    } else if (op === 'in' && a[0] === 'status') rows = rows.filter((r) => a[1].includes(r.status));
    else if (op === 'gte' && a[0] === 'scheduled_start') rows = rows.filter((r) => r.scheduled_start >= a[1]);
    else if (op === 'lt' && a[0] === 'scheduled_start') rows = rows.filter((r) => r.scheduled_start < a[1]);
    else if (op === 'lte' && a[0] === 'scheduled_start') rows = rows.filter((r) => r.scheduled_start <= a[1]);
    else if (op === 'or') {
      const current = CURRENT_OR.exec(a[0]);
      const rest = REST_OR.exec(a[0]);
      if (state.refuseWindow && (current || rest)) {
        return { data: null, error: { code: 'PGRST100', message: 'failed to parse logic tree' } };
      }
      if (current) rows = rows.filter((r) => LIVE.includes(r.status) || (r.scheduled_start != null && r.scheduled_start >= current[1]));
      else if (rest) {
        rows = rows.filter((r) => ['completed', 'cancelled'].includes(r.status)
          || (!LIVE.includes(r.status) && (r.scheduled_start == null || r.scheduled_start < rest[1])));
      } else if (a[0] === BROADCAST_OR) rows = rows.filter((r) => r.broadcast_to_smarter !== false);
      else throw new Error('Unexpected or() filter: ' + a[0]);
    } else if (op === 'order') orders.push([a[0], a[1]?.ascending !== false]);
    else if (op === 'limit') limit = a[0];
    else if (op !== 'select') throw new Error('Unexpected call: ' + op + ' ' + JSON.stringify(a));
  }
  rows.sort((x, y) => {
    for (const [col, asc] of orders) {
      if (x[col] === y[col]) continue;
      return (x[col] < y[col] ? -1 : 1) * (asc ? 1 : -1);
    }
    return 0;
  });
  const count = rows.length;
  if (limit != null) rows = rows.slice(0, limit);
  const select = calls.find((c) => c[0] === 'select');
  const wantsCount = select?.[2]?.count === 'exact';
  return { data: rows, error: null, ...(wantsCount && state.withCount ? { count } : {}) };
}

function builder(table) {
  const calls = [];
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') {
        return (ok, fail) => Promise.resolve().then(() => {
          if (table !== 'commander_tournaments') return { data: [], error: null };
          state.queries.push(calls);
          return run(calls);
        }).then(ok, fail);
      }
      return (...a) => { calls.push([prop, ...a]); return b; };
    },
  });
  return b;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({ from: (table) => builder(table) }),
}));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'test-key' }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => state.staff),
  guardWriteStaff: vi.fn(async (req) => (req.method === 'GET' ? true : state.staff)),
  verifyStaffSession: vi.fn(async () => ({ staff: state.staff })),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/errorMonitoring', () => ({ captureException: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: handler, isStaleSchedule, STALE_SCHEDULE_MS } = await import('../../pages/api/tournaments/index.js');

const iso = (ms) => new Date(ms).toISOString();
let seq = 0;
function row(status, startMs, extra = {}) {
  seq += 1;
  return {
    id: '00000000-0000-4000-8000-' + String(seq).padStart(12, '0'),
    venue_id: 42, name: 'Event ' + seq, status,
    scheduled_start: startMs == null ? null : iso(startMs),
    buyin_amount: 100, guaranteed_pool: 0, settings: {},
    poker_venues: { id: 42, name: 'Test Room', is_active: true },
    ...extra,
  };
}

/** 70 finished events, then two left-behind schedules, a running event and five still to come. */
function seedBusyVenue() {
  const history = Array.from({ length: 70 }, (_, n) => row('completed', NOW - (400 - n) * DAY));
  const staleScheduled = row('scheduled', NOW - 9 * DAY);
  const staleRegistration = row('registration', NOW - 3 * DAY);
  const running = row('running', NOW - 30 * HOUR);
  const openToday = row('registration', NOW - 2 * HOUR);
  const tonight = row('scheduled', NOW + 3 * HOUR);
  const upcoming = [1, 2, 3].map((d) => row('scheduled', NOW + d * DAY));
  state.rows = [...history, staleScheduled, staleRegistration, running, openToday, tonight, ...upcoming,
    row('registration', NOW, { venue_id: 99 })];
  return { history, staleScheduled, staleRegistration, running, openToday, tonight, upcoming };
}

async function get(query) {
  const res = {
    statusCode: 200, headers: {}, body: null, headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
    send(b) { this.body = b; this.headersSent = true; return this; },
  };
  await handler({ method: 'GET', query: { venue_id: VENUE, ...query }, headers: {} }, res);
  return res;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  seq = 0;
  state.staff = { id: 's1', venue_id: 42, role: 'manager' };
  state.rows = [];
  state.queries = [];
  state.withCount = true;
  state.refuseWindow = false;
});
afterEach(() => { vi.useRealTimers(); });

describe('unfiltered list: the window is anchored on now', () => {
  it('serves the plain list and says so if the database refuses the window, never a 500', async () => {
    seedBusyVenue();
    state.refuseWindow = true;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await get({});
    expect(res.statusCode).toBe(200);
    expect(res.body.data.list_window).toBe('plain_fallback');
    expect(res.body.data.tournaments).toHaveLength(50);
    expect(res.body.data.truncated).toBe(true);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('current-first window failed'), 'PGRST100', expect.any(String));
    spy.mockRestore();
  });

  it('returns running, open and upcoming events first for a venue with 70+ finished events', async () => {
    const v = seedBusyVenue();
    const res = await get({});
    expect(res.statusCode).toBe(200);
    const list = res.body.data.tournaments;
    expect(list).toHaveLength(50);
    // Soonest first: the running event, today's open registration, tonight, then the days ahead.
    expect(list.slice(0, 6).map((t) => t.id)).toEqual(
      [v.running, v.openToday, v.tonight, ...v.upcoming].map((t) => t.id));
    // The room left over goes to the most recent of everything else, newest first.
    expect(list[6].id).toBe(v.staleRegistration.id);
    expect(list[7].id).toBe(v.staleScheduled.id);
    expect(list[8].id).toBe(v.history[69].id);
    expect(list[49].id).toBe(v.history[28].id);
    expect(list.some((t) => t.id === v.history[0].id)).toBe(false);
    expect(new Set(list.map((t) => t.id)).size).toBe(50);
    expect(list.every((t) => t.venue_id === 42)).toBe(true);
  });

  it('asks for two disjoint reads that together cover the venue', async () => {
    seedBusyVenue();
    await get({});
    const cutoff = iso(NOW - STALE_SCHEDULE_MS);
    const ors = state.queries.map((q) => q.filter((c) => c[0] === 'or').map((c) => c[1]));
    expect(ors).toEqual([
      ['status.in.(running,paused,break,final_table,hand_for_hand),scheduled_start.gte.' + cutoff],
      ['status.in.(completed,cancelled),and(status.not.in.(running,paused,break,final_table,hand_for_hand),or(scheduled_start.lt.' + cutoff + ',scheduled_start.is.null))'],
    ]);
    expect(state.queries[0]).toContainEqual(['not', 'status', 'in', '("completed","cancelled")']);
    for (const q of state.queries) {
      expect(q).toContainEqual(['eq', 'venue_id', VENUE]);
      expect(q).toContainEqual(['limit', 50]);
    }
    // Every row of the venue belongs to exactly one of the two reads.
    const [a, b] = state.queries.map((q) => run(q.filter((c) => c[0] !== 'limit')).data.map((t) => t.id));
    expect(a.filter((id) => b.includes(id))).toEqual([]);
    expect(a.length + b.length).toBe(state.rows.filter((r) => r.venue_id === 42).length);
  });

  it('keeps a running event with no scheduled start, and a schedule with none, without repeating either', async () => {
    state.rows = [row('running', null), row('scheduled', null), row('completed', NOW - DAY)];
    const res = await get({});
    expect(res.body.data.tournaments.map((t) => t.status)).toEqual(['running', 'completed', 'scheduled']);
    expect(res.body.data.truncated).toBe(false);
  });

  it('honours the caller limit and still starts with current events', async () => {
    const v = seedBusyVenue();
    const res = await get({ limit: '5' });
    expect(res.body.data.tournaments.map((t) => t.id)).toEqual(
      [v.running, v.openToday, v.tonight, v.upcoming[0], v.upcoming[1]].map((t) => t.id));
    expect(res.body.data.truncated).toBe(true);
    expect(res.body.data.total_count).toBe(78);
  });

  it('gives a signed-out caller the same window with the public field set', async () => {
    const v = seedBusyVenue();
    state.staff = null;
    const res = await get({});
    const list = res.body.data.tournaments;
    expect(list.slice(0, 3).map((t) => t.id)).toEqual([v.running, v.openToday, v.tonight].map((t) => t.id));
    expect(list[0]).not.toHaveProperty('settings');
    expect(list[0]).not.toHaveProperty('is_stale_schedule');
    expect(res.body.data.truncated).toBe(true);
    expect(res.body.data).not.toHaveProperty('total_count');
    for (const q of state.queries) expect(q).toContainEqual(['or', BROADCAST_OR]);
  });

  it('feeds the calendar export from the same window', async () => {
    const v = seedBusyVenue();
    const res = await get({ format: 'ics' });
    expect(res.headers['content-type']).toMatch(/text\/calendar/);
    expect(res.body).toContain(v.tonight.name + '\r\n');
  });
});

describe('truncation is never silent', () => {
  it('reports the total and the cut on the unfiltered list', async () => {
    seedBusyVenue();
    const { data } = (await get({})).body;
    expect(data.list_window).toBe('current_first');
    expect(data.truncated).toBe(true);
    expect(data.total_count).toBe(78);
  });

  it('reports no cut when everything fits', async () => {
    state.rows = [row('scheduled', NOW + DAY), row('completed', NOW - 5 * DAY)];
    const { data } = (await get({})).body;
    expect(data.tournaments).toHaveLength(2);
    expect(data.truncated).toBe(false);
    expect(data.total_count).toBe(2);
  });

  it('reports the cut on a filtered list too', async () => {
    seedBusyVenue();
    const cut = (await get({ status: 'completed', sort: 'desc', limit: '50' })).body.data;
    expect(cut.list_window).toBe('requested');
    expect(cut.tournaments).toHaveLength(50);
    expect(cut.truncated).toBe(true);
    expect(cut.total_count).toBe(70);
    const whole = (await get({ status: 'completed', sort: 'desc', limit: '500' })).body.data;
    expect(whole.tournaments).toHaveLength(70);
    expect(whole.truncated).toBe(false);
  });

  it('treats a full page as cut when the database gives no count', async () => {
    seedBusyVenue();
    state.withCount = false;
    const unfiltered = (await get({})).body.data;
    expect(unfiltered.truncated).toBe(true);
    expect(unfiltered.total_count).toBeNull();
    const filtered = (await get({ status: 'completed', limit: '50' })).body.data;
    expect(filtered.truncated).toBe(true);
    expect(filtered.total_count).toBeNull();
    state.rows = [row('scheduled', NOW + DAY)];
    expect((await get({})).body.data.truncated).toBe(false);
  });
});

describe('callers that name what they want are unchanged', () => {
  const single = async (query) => {
    state.queries = [];
    const res = await get(query);
    expect(state.queries).toHaveLength(1);
    return { res, calls: state.queries[0] };
  };

  it('sort=asc is the oldest-first walk it always was', async () => {
    const v = seedBusyVenue();
    const { res, calls } = await single({ sort: 'asc' });
    expect(calls.filter((c) => c[0] === 'order')).toEqual([['order', 'scheduled_start', { ascending: true }]]);
    expect(calls).toContainEqual(['limit', 50]);
    expect(calls.some((c) => c[0] === 'or')).toBe(false);
    expect(res.body.data.tournaments.map((t) => t.id)).toEqual(v.history.slice(0, 50).map((t) => t.id));
    expect(res.body.data.truncated).toBe(true);
  });

  it('sort=desc, status and limit read one ordered page', async () => {
    const v = seedBusyVenue();
    const { res, calls } = await single({ status: 'completed', sort: 'desc', limit: '10' });
    expect(calls).toContainEqual(['in', 'status', ['completed']]);
    expect(calls).toContainEqual(['order', 'scheduled_start', { ascending: false }]);
    expect(calls).toContainEqual(['limit', 10]);
    expect(res.body.data.tournaments.map((t) => t.id)).toEqual(v.history.slice(-10).reverse().map((t) => t.id));
  });

  it('the Cashier query (status list, limit 500) returns every open event, oldest first', async () => {
    const v = seedBusyVenue();
    const { res, calls } = await single({ status: 'scheduled,registration,running', limit: '500' });
    expect(calls).toContainEqual(['in', 'status', ['scheduled', 'registration', 'running']]);
    expect(calls).toContainEqual(['order', 'scheduled_start', { ascending: true }]);
    expect(res.body.data.tournaments.map((t) => t.id)).toEqual(
      [v.staleScheduled, v.staleRegistration, v.running, v.openToday, v.tonight, ...v.upcoming].map((t) => t.id));
    expect(res.body.data.truncated).toBe(false);
  });

  it('status=current_future and status=all keep their single ascending read', async () => {
    seedBusyVenue();
    const future = await single({ status: 'current_future', limit: '200' });
    expect(future.calls).toContainEqual(['not', 'status', 'in', '("completed","cancelled")']);
    expect(future.res.body.data.tournaments).toHaveLength(8);
    const all = await single({ status: 'all' });
    expect(all.calls.some((c) => c[0] === 'in' || c[0] === 'not')).toBe(false);
    expect(all.res.body.data.tournaments[0].status).toBe('completed');
  });

  it('a date range alone keeps its single ascending read', async () => {
    seedBusyVenue();
    const { calls } = await single({ from_date: iso(NOW - 2 * DAY) });
    expect(calls).toContainEqual(['gte', 'scheduled_start', iso(NOW - 2 * DAY)]);
    expect(calls).toContainEqual(['order', 'scheduled_start', { ascending: true }]);
  });

  it('the limit is still capped at 500 and defaults to 50', async () => {
    seedBusyVenue();
    expect((await single({ sort: 'asc', limit: '9999' })).calls).toContainEqual(['limit', 500]);
    expect((await single({ sort: 'asc', limit: 'abc' })).calls).toContainEqual(['limit', 50]);
  });

  it('the manager view still pages by id cursor and carries no window fields', async () => {
    seedBusyVenue();
    const { res, calls } = await single({ view: 'manager', history: '1' });
    expect(calls).toContainEqual(['order', 'id', { ascending: true }]);
    expect(calls).toContainEqual(['limit', 101]);
    expect(calls.find((c) => c[0] === 'select')[2]).toBeUndefined();
    expect(res.body.data.tournaments).toHaveLength(78);
    expect(res.body.data.next_cursor).toBeNull();
    expect(res.body.data).not.toHaveProperty('truncated');
    expect(res.body.data).not.toHaveProperty('list_window');
  });
});

describe('is_stale_schedule', () => {
  it('is true only for scheduled or registration more than 24 hours past the start', () => {
    const at = (status, offset) => isStaleSchedule({ status, scheduled_start: iso(NOW + offset) }, NOW);
    expect(STALE_SCHEDULE_MS).toBe(DAY);
    expect(at('scheduled', -DAY - 1000)).toBe(true);
    expect(at('registration', -9 * DAY)).toBe(true);
    expect(at('scheduled', -DAY)).toBe(false);
    expect(at('registration', -23 * HOUR)).toBe(false);
    expect(at('scheduled', DAY)).toBe(false);
    for (const status of ['running', 'paused', 'break', 'final_table', 'hand_for_hand', 'completed', 'cancelled']) {
      expect(at(status, -30 * DAY)).toBe(false);
    }
    expect(isStaleSchedule({ status: 'scheduled', scheduled_start: null }, NOW)).toBe(false);
    expect(isStaleSchedule({ status: 'scheduled', scheduled_start: 'not a date' }, NOW)).toBe(false);
    expect(isStaleSchedule(null, NOW)).toBe(false);
  });

  it('is on every staff row, in the default, filtered and manager lists, and changes no status', async () => {
    const v = seedBusyVenue();
    const before = JSON.stringify(state.rows);
    for (const query of [{}, { status: 'scheduled,registration,running', limit: '500' }, { view: 'manager', history: '1' }]) {
      const list = (await get(query)).body.data.tournaments;
      const flag = (t) => list.find((r) => r.id === t.id).is_stale_schedule;
      expect(list.every((t) => typeof t.is_stale_schedule === 'boolean')).toBe(true);
      expect(flag(v.staleScheduled)).toBe(true);
      expect(flag(v.staleRegistration)).toBe(true);
      expect(flag(v.openToday)).toBe(false);
      expect(flag(v.tonight)).toBe(false);
      // Started 30 hours ago and still running: that is a live event, not a stale schedule.
      expect(flag(v.running)).toBe(false);
      expect(list.find((r) => r.id === v.staleScheduled.id).status).toBe('scheduled');
    }
    expect(JSON.stringify(state.rows)).toBe(before);
  });
});
