/**
 * LAW (2026-12-25): every real room's finished day is stored without anybody
 * pressing Refresh, and a rollup that could not read says so.
 *
 * The old job filtered poker_venues on a column that does not exist, read the
 * error as "no venues" and answered 200 for months, so no real room had one
 * stored day.
 */
import { describe, expect, it } from 'vitest';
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
const rooms = [{ id: 1996, is_sandbox: false }, { id: 3712, is_sandbox: true }];
const at = (id, venue_id, column, stamp) => ({ id, venue_id, [column]: stamp });
const run = async (tables, options = {}) => {
  const stored = [];
  const report = await runNightlyAnalyticsRollup(database({ poker_venues: rooms, ...tables }, options.broken), {
    now: NOW, contextFor, rollUpDay: async (_db, job) => { stored.push(`${job.venueId} ${job.date}`); }, ...options,
  });
  return { report, stored };
};

describe('the nightly rollup of commander_analytics_daily', () => {
  it('stores last night, repairs a missed day, and leaves stored, running and sandbox days alone', async () => {
    const { report, stored } = await run({
      commander_player_sessions: [
        at('a', 1996, 'check_in_at', '2026-12-23T02:00:00.000Z'), // the 22nd, never stored
        at('b', 1996, 'check_in_at', '2026-12-24T02:00:00.000Z'), // the 23rd, stored
        at('c', 1996, 'check_in_at', '2026-12-26T08:00:00.000Z'), // 02:00 on the 26th is still the 25th
        at('d', 1996, 'check_in_at', '2026-12-26T11:05:00.000Z'), // today is not finished
      ],
      commander_cash_transactions: [at('e', 3712, 'created_at', '2026-12-25T20:00:00.000Z')],
      commander_analytics_daily: [{ venue_id: 1996, date: '2026-12-23' }],
    });
    expect(stored).toEqual(['1996 2026-12-25', '1996 2026-12-22']);
    expect(report).toMatchObject({ ok: true, venues: 1, days_stored: 2, days_left: 0, errors: [] });
  });

  it('every source of activity makes a day', async () => {
    for (const [table, column] of ACTIVITY_SOURCES) {
      const { stored } = await run({ [table]: [at('a', 1996, column, '2026-12-25T20:00:00.000Z')] });
      expect(stored, table).toEqual(['1996 2026-12-25']);
    }
  });

  it('a read that fails is a failed run, never "no venues"', async () => {
    const tables = { commander_player_sessions: [at('a', 1996, 'check_in_at', '2026-12-25T20:00:00.000Z')] };
    for (const broken of ['poker_venues', 'commander_player_sessions', 'commander_analytics_daily']) {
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
