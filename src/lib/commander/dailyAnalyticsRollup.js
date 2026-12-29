/**
 * Nightly rollup of commander_analytics_daily (2026-12-25).
 *
 * The Daily, venue and league reports and the exports read stored days, and
 * for months the only thing that stored one was a manager pressing Refresh:
 * the scheduled job asked poker_venues for a column it does not have, took the
 * error for "no venues", and answered 200. This one asks the activity itself
 * which venues there are.
 *
 * Runs inside /api/internal/cage-reconciliation. For every venue it
 * stores the last finished business day, and any day in the look-back that had
 * activity and has no stored row, so a missed night repairs itself. The
 * figures are rollUpVenueDay's (pages/api/analytics/daily.js), the same ones
 * Refresh stores. A read that fails is an error, never an empty room.
 */
import { addDaysToKey, businessDateKey } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { readAllPages } from './pagedRead';

export const LOOK_BACK_DAYS = 30;
export const ROLLUP_BUDGET_MS = 25_000;

/** What makes a day worth storing: the rows rollUpVenueDay counts, and when each happened. */
export const ACTIVITY_SOURCES = Object.freeze([
  ['commander_player_sessions', 'check_in_at'],
  ['commander_table_sessions', 'started_at'],
  ['commander_cash_transactions', 'created_at'],
  ['commander_tournaments', 'scheduled_start'],
  ['commander_waitlist', 'created_at'],
  ['commander_games', 'created_at'],
]);

/**
 * @param {any} db
 * @param {Record<string, any>} [opts]
 */
export async function runNightlyAnalyticsRollup(db, {
  now = new Date(), rollUpDay, contextFor = fetchVenueBusinessContext, budgetMs = ROLLUP_BUDGET_MS, clock = Date.now,
} = {}) {
  /** @type {{ ok: boolean, venues: number, days_stored: number, days_left: number, errors: Array<{ venue_id: any, error: string }> }} */
  const report = { ok: true, venues: 0, days_stored: 0, days_left: 0, errors: [] };
  /**
   * @param {any} venueId
   * @param {any} err
   */
  const fail = (venueId, err) => {
    report.ok = false;
    report.errors.push({ venue_id: venueId, error: `Daily Analytics: ${String(err?.message || err).slice(0, 200)}` });
  };
  const deadline = clock() + budgetMs;
  try {
    if (typeof rollUpDay !== 'function') throw new TypeError('runNightlyAnalyticsRollup needs the day calculation');
    const since = new Date(now.getTime() - (LOOK_BACK_DAYS + 1) * 86_400_000).toISOString();
    const reads = await Promise.all(ACTIVITY_SOURCES.map(([table, at]) => readAllPages(
      () => db.from(table).select(`id, venue_id, ${at}`).gte(at, since).lte(at, now.toISOString()),
    ).then(({ rows }) => rows.map((row) => [row.venue_id, row[at]]))));

    const stamps = new Map();
    for (const [venueId, at] of reads.flat()) {
      if (venueId === null || venueId === undefined || !at) continue;
      if (!stamps.has(venueId)) stamps.set(venueId, []);
      stamps.get(venueId).push(at);
    }
    report.venues = stamps.size;

    const work = [];
    for (const venueId of stamps.keys()) {
      try {
        const { timeZone, rolloverHour } = await contextFor(db, venueId);
        const today = businessDateKey(now, timeZone, rolloverHour);
        const yesterday = addDaysToKey(today, -1);
        const first = addDaysToKey(today, -LOOK_BACK_DAYS);
        const { data: stored, error } = await db.from('commander_analytics_daily')
          .select('date').eq('venue_id', venueId).gte('date', first);
        if (error) throw error;
        const have = new Set((stored || []).map((/** @type {any} */ row) => String(row.date).slice(0, 10)));
        const active = new Set(stamps.get(venueId).map((/** @type {any} */ at) => businessDateKey(new Date(at), timeZone, rolloverHour)));
        for (const date of active) {
          if (!date || !first || !today || date < first || date >= today) continue;
          if (date === yesterday || !have.has(date)) work.push({ venueId, date, timeZone, rolloverHour });
        }
      } catch (err) {
        fail(venueId, err);
      }
    }

    // Newest first, so last night is stored even when a long backlog is cut short.
    work.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    for (const [index, job] of work.entries()) {
      if (clock() >= deadline) { report.days_left = work.length - index; break; }
      try {
        await rollUpDay(db, job);
        report.days_stored += 1;
      } catch (err) {
        fail(job.venueId, new Error(`${job.date}: ${/** @type {any} */ (err)?.message || err}`));
      }
    }
  } catch (err) {
    fail(null, err);
  }
  return report;
}
