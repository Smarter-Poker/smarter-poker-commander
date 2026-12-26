/**
 * LAW (2026-12-25): every real room's finished day is stored without anybody
 * pressing Refresh, and a rollup that could not read says so.
 *
 * The old job filtered poker_venues on a column that does not exist, read the
 * error as "no venues" and answered 200 for months, so no real room had one
 * stored day.
 */
import { describe, expect, it } from 'vitest';
import { computeMergedTableHours, rollUpVenueDay } from '../../pages/api/analytics/daily';
import { ACTIVITY_SOURCES, runNightlyAnalyticsRollup } from '../../src/lib/commander/dailyAnalyticsRollup';

const NOW = new Date('2026-12-26T11:10:00Z'); // 05:10 in Chicago on the 26th
const contextFor = async () => ({ timeZone: 'America/Chicago', rolloverHour: 5 });

/** Tables in memory; `broken` answers an error the way PostgREST does. */
function database(tables, broken = null) {
  return { from(table) {
    const tests = [];
    let max = Infinity;
    const add = (fn) => { tests.push(fn); return q; };
    const q = {
      select: () => q,
      eq: (c, v) => add((r) => r[c] === v),
      in: (c, v) => add((r) => v.includes(r[c])),
      gt: (c, v) => add((r) => r[c] > v),
      gte: (c, v) => add((r) => r[c] >= v),
      lte: (c, v) => add((r) => r[c] <= v),
      order: () => q,
      limit: (n) => { max = n; return q; },
      then: (ok, no) => Promise.resolve(table === broken
        ? { data: null, error: { message: `column ${table}.status does not exist` } }
        : { data: (tables[table] || []).filter((r) => tests.every((t) => t(r))).slice(0, max), error: null }).then(ok, no),
    };
    return q;
  } };
}
const at = (id, venue_id, column, stamp) => ({ id, venue_id, [column]: stamp });
const run = async (tables, options = {}) => {
  const stored = [];
  const report = await runNightlyAnalyticsRollup(database(tables, options.broken), {
    now: NOW, contextFor, rollUpDay: async (_db, job) => { stored.push(`${job.venueId} ${job.date}`); }, ...options,
  });
  return { report, stored };
};

describe('the nightly rollup of commander_analytics_daily', () => {
  it('stores last night, repairs a missed day, and leaves stored and running days alone', async () => {
    const { report, stored } = await run({
      commander_player_sessions: [
        at('a', 1996, 'check_in_at', '2026-12-23T02:00:00.000Z'), // the 22nd, never stored
        at('b', 1996, 'check_in_at', '2026-12-24T02:00:00.000Z'), // the 23rd, stored
        at('c', 1996, 'check_in_at', '2026-12-26T08:00:00.000Z'), // 02:00 on the 26th is still the 25th
        at('d', 1996, 'check_in_at', '2026-12-26T11:05:00.000Z'), // today is not finished
      ],
      commander_cash_transactions: [at('e', 3710, 'created_at', '2026-12-25T20:00:00.000Z'), at('f', null, 'created_at', '2026-12-25T20:00:00.000Z')],
      commander_analytics_daily: [{ venue_id: 1996, date: '2026-12-23' }],
    });
    expect(stored).toEqual(['1996 2026-12-25', '3710 2026-12-25', '1996 2026-12-22']);
    expect(report).toMatchObject({ ok: true, venues: 2, days_stored: 3, days_left: 0, errors: [] });
  });

  it('every source of activity makes a day', async () => {
    for (const [table, column] of ACTIVITY_SOURCES) {
      const { stored } = await run({ [table]: [at('a', 1996, column, '2026-12-25T20:00:00.000Z')] });
      expect(stored, table).toEqual(['1996 2026-12-25']);
    }
  });

  it('a read that fails is a failed run, never "no venues"', async () => {
    const tables = { commander_player_sessions: [at('a', 1996, 'check_in_at', '2026-12-25T20:00:00.000Z')] };
    for (const broken of ['commander_player_sessions', 'commander_analytics_daily']) {
      const { report } = await run(tables, { broken });
      expect(report.ok, broken).toBe(false);
      expect(report.errors[0].error, broken).toContain('does not exist');
    }
  });

  it('a day that cannot be stored names its venue and date, and the others are still stored', async () => {
    const stored = [];
    const { report } = await run({ commander_player_sessions: [
      at('a', 1996, 'check_in_at', '2026-12-25T20:00:00.000Z'), at('b', 1996, 'check_in_at', '2026-12-24T20:00:00.000Z'),
    ] }, { rollUpDay: async (_db, job) => { if (job.date === '2026-12-25') throw new Error('timeout'); stored.push(job.date); } });
    expect(report).toMatchObject({ ok: false, days_stored: 1, errors: [{ venue_id: 1996, error: 'Daily Analytics: 2026-12-25: timeout' }] });
    expect(stored).toEqual(['2026-12-24']);
  });

  it('a long backlog stops at its time budget and says how much is left', async () => {
    let tick = 0;
    const { report, stored } = await run({ commander_player_sessions: ['23', '24', '25'].map((d) => at(d, 1996, 'check_in_at', `2026-12-${d}T20:00:00.000Z`)) },
      { budgetMs: 15, clock: () => (tick += 10) });
    expect(stored).toEqual(['1996 2026-12-25']);
    expect(report.days_left).toBe(2);
  });
});

describe('a session nobody ended (2026-12-26, alert 464138)', () => {
  const START = '2026-12-12T16:00:00.000Z';
  const table = (id, started_at, ended_at) => ({ id, member_id: id, table_number: 1, started_at, ended_at });
  const store = async (tables) => {
    let saved = null;
    const db = { from(name) {
      const q = {};
      for (const m of ['select', 'eq', 'gt', 'gte', 'lt', 'lte', 'or', 'order', 'limit', 'range']) q[m] = () => q;
      q.gt = () => { q.rest = true; return q; };
      q.upsert = (row) => { saved = row; return q; };
      q.maybeSingle = async () => ({ data: saved, error: null });
      q.then = (ok, no) => Promise.resolve({ data: q.rest ? [] : tables[name] || [], error: null }).then(ok, no);
      return q;
    } };
    await rollUpVenueDay(db, { venueId: 1996, date: '2026-12-12', timeZone: 'America/Chicago', rolloverHour: 5 });
    return saved;
  };

  it('counts for one day, so the day fits its columns and is stored', async () => {
    const late = '2026-12-21T19:14:09.000Z';
    const byTable = await store({ commander_table_sessions: [table('a', START, late), table('b', START, late)] });
    expect(byTable).toMatchObject({ total_sessions: 2, total_play_hours: 48, avg_session_hours: 24, table_hours: 24 });
    const byPlayer = await store({ commander_player_sessions: [
      { id: 'a', player_id: 'p', check_in_at: START, total_time_minutes: 16438, games_played: ['NLH'] }] });
    expect(byPlayer).toMatchObject({ total_play_hours: 24, avg_session_hours: 24, nlhe_hours: 24 });
  });

  it('an ordinary overnight session counts in full', async () => {
    const end = '2026-12-13T06:30:00.000Z';
    expect(await store({ commander_table_sessions: [table('a', START, end)] }))
      .toMatchObject({ total_play_hours: 14.5, avg_session_hours: 14.5, table_hours: 14.5 });
    expect(computeMergedTableHours([table('a', START, end)])).toBe(14.5);
  });
});
