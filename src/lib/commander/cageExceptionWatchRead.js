/**
 * Cage exception watch: the database read (2026-12-22).
 *
 * readCageExceptionWatch      one venue's business day, for the manager route
 *                             (pages/api/cashier/exception-watch.js). Throws on
 *                             any failed read: the route answers 503, never an
 *                             empty list that would read as "nothing unusual".
 * cageExceptionFlagsForLog    every venue with recent cage activity, previous
 *                             business day, for the nightly reconciliation run
 *                             record. NEVER throws: flags are for review, not
 *                             paging, so they can never fail that run.
 *
 * The rows read are exactly what the pure watch counts: rows VOIDED in the
 * window (by voided_at, so a prior day's sale voided today is seen) and
 * cash-outs CREATED in it. Ordinary buy-ins that were never voided are not
 * read, which keeps 29 business days of history small.
 */
import { addDaysToKey, businessDateKey, businessDayRange } from './businessDate';
import { readSnapshotRows } from './cageReport';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { venuesWithRecentCageActivity } from './cageReconciliationCheck';
import { BASELINE_DAYS, buildCageExceptionWatch, METRIC_NAMES, staffIdsInRows } from './cageExceptionWatch';

export const WATCH_ROW_COLUMNS = 'id, type, amount, payment_method, player_name, notes, created_at, voided_at, voided_by, void_reason, processed_by, idempotency_key, session_id, prepaid_receipt_id';

/** Default time budget for the nightly log, so it never crowds the reconciliation's own 60 s. */
export const LOG_BUDGET_MS = 15000;

/**
 * The window [dayKey - BASELINE_DAYS start, dayKey end) as ISO instants.
 * @param {string} dayKey
 * @param {string} timeZone
 * @param {number} rolloverHour
 */
export function watchWindow(dayKey, timeZone, rolloverHour) {
  const first = businessDayRange(addDaysToKey(dayKey, -BASELINE_DAYS), timeZone, rolloverHour);
  const last = businessDayRange(dayKey, timeZone, rolloverHour);
  return { start: first?.start || '', end: last?.end || '' };
}

/**
 * @param {any} db
 * @param {any} venueId
 * @param {string[]} ids
 */
async function readStaffNames(db, venueId, ids) {
  /** @type {Record<string, string>} */
  const names = {};
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from('commander_staff').select('id, display_name')
      .eq('venue_id', venueId).in('id', ids.slice(i, i + 200));
    if (error) throw error;
    for (const row of data || []) if (row.display_name) names[String(row.id)] = row.display_name;
  }
  return names;
}

/**
 * Returns true if the venue is flagged `poker_venues.is_sandbox = true`
 * (e.g. Venue 3712 "Cashier Probe"). Throws on DB read error so callers
 * never silently swallow a failed read as non-sandbox.
 * @param {any} db
 * @param {any} venueId
 */
export async function isSandboxVenue(db, venueId) {
  const res = await db.from('poker_venues')
    .select('id, is_sandbox')
    .eq('id', venueId)
    .maybeSingle();
  if (res?.error) throw res.error;
  return res?.data?.is_sandbox === true;
}

/**
 * Returns the Set of numeric venue IDs from `venueIds` where
 * `poker_venues.is_sandbox = true`. Throws on DB read error.
 * @param {any} db
 * @param {any[]} venueIds
 */
export async function readSandboxVenueIds(db, venueIds) {
  const ids = [...new Set((venueIds || []).map((/** @type {any} */ v) => Number(v)).filter((/** @type {number} */ n) => Number.isInteger(n) && n > 0))];
  const sandbox = new Set();
  for (let i = 0; i < ids.length; i += 200) {
    const res = await db.from('poker_venues')
      .select('id, is_sandbox')
      .in('id', ids.slice(i, i + 200))
      .eq('is_sandbox', true);
    if (res?.error) throw res.error;
    for (const row of res?.data || []) {
      if (row && row.is_sandbox === true) sandbox.add(Number(row.id));
    }
  }
  return sandbox;
}

/**
 * One venue's watch for dayKey. ctx: { timeZone, rolloverHour }.
 * Throws on any failed read. Sandbox venues (`poker_venues.is_sandbox = true`)
 * are excluded from anomaly flags so synthetic probes never pollute alerts.
 * @param {any} db
 * @param {any} venueId
 * @param {string} dayKey
 * @param {{ timeZone: string, rolloverHour: number }} ctx
 */
export async function readCageExceptionWatch(db, venueId, dayKey, ctx) {
  const { timeZone, rolloverHour } = ctx;
  if (await isSandboxVenue(db, venueId)) {
    return {
      ...buildCageExceptionWatch([], { dayKey, timeZone, rolloverHour }),
      sandbox_excluded: true,
    };
  }
  const win = watchWindow(dayKey, timeZone, rolloverHour);
  const [voided, payouts, settingsRes] = await Promise.all([
    readSnapshotRows(() => db.from('commander_cash_transactions').select(WATCH_ROW_COLUMNS)
      .eq('venue_id', venueId).neq('type', 'void').gte('voided_at', win.start).lt('voided_at', win.end)),
    readSnapshotRows(() => db.from('commander_cash_transactions').select(WATCH_ROW_COLUMNS)
      .eq('venue_id', venueId).eq('type', 'cash_out').gte('created_at', win.start).lt('created_at', win.end)),
    db.from('commander_venue_settings')
      .select('own_void_flag_amount:desk_customization->tc_config->>cage_exception_own_void_flag_amount')
      .eq('venue_id', venueId).maybeSingle(),
  ]);
  if (settingsRes?.error) throw settingsRes.error;
  const rows = [...voided, ...payouts];
  const staffNames = await readStaffNames(db, venueId, staffIdsInRows(rows));
  return buildCageExceptionWatch(rows, {
    dayKey, timeZone, rolloverHour, staffNames,
    ownVoidFlagAmount: settingsRes?.data?.own_void_flag_amount,
  });
}

/**
 * One line per finding, for a run record.
 * @param {any} venueId
 * @param {any} watch
 */
export function describeFlags(venueId, watch) {
  return watch.findings.map((/** @type {any} */ f) => ({
    venue_id: venueId,
    business_date: watch.business_date,
    staff_id: f.staff_id,
    staff_name: f.staff_name,
    metric: f.metric,
    metric_name: METRIC_NAMES[f.metric] || f.metric,
    basis: f.basis,
    today: f.today,
    reason: f.reason,
    row_ids: f.row_ids,
  }));
}

/**
 * For the nightly reconciliation's run record: the previous business day's
 * flags for every venue with recent cage activity. Never throws and never
 * decides the run's outcome. Returns
 *   { ok, flags: [...], errors: [{ venue_id?, error }], venues_checked, skipped_for_time }
 * where ok only says whether every venue could be read.
 * deps: { now?, fetchVenueBusinessContext?, budgetMs? }
 * @param {any} db
 * @param {Record<string, any>} [deps]
 */
export async function cageExceptionFlagsForLog(db, deps = {}) {
  const started = Date.now();
  const budget = Number.isFinite(deps.budgetMs) ? deps.budgetMs : LOG_BUDGET_MS;
  const now = deps.now ? new Date(deps.now) : new Date();
  const contextFor = deps.fetchVenueBusinessContext || fetchVenueBusinessContext;
  /** @type {{ ok: boolean, flags: any[], errors: any[], venues_checked: number, skipped_for_time: number, sandbox_venues_excluded: any[] }} */
  const out = { ok: true, flags: [], errors: [], venues_checked: 0, skipped_for_time: 0, sandbox_venues_excluded: [] };
  let venues;
  try {
    venues = await venuesWithRecentCageActivity(db, now);
  } catch (err) {
    out.ok = false;
    out.errors.push({ error: `Cage Exception Watch Could Not List Venues: ${String(/** @type {any} */ (err)?.message || err).slice(0, 200)}` });
    return out;
  }
  let sandboxIds;
  try {
    sandboxIds = await readSandboxVenueIds(db, venues);
  } catch (err) {
    out.ok = false;
    out.errors.push({ error: `Cage Exception Watch Could Not Check Sandbox Venues: ${String(/** @type {any} */ (err)?.message || err).slice(0, 200)}` });
    return out;
  }
  const liveVenues = [];
  for (const venueId of venues) {
    if (sandboxIds.has(Number(venueId))) out.sandbox_venues_excluded.push(venueId);
    else liveVenues.push(venueId);
  }
  for (const venueId of liveVenues) {
    if (Date.now() - started > budget) { out.skipped_for_time += 1; continue; }
    try {
      const { timeZone, rolloverHour } = await contextFor(db, venueId);
      const dayKey = addDaysToKey(businessDateKey(now, timeZone, rolloverHour), -1) || '';
      const watch = await readCageExceptionWatch(db, venueId, dayKey, { timeZone, rolloverHour });
      out.flags.push(...describeFlags(venueId, watch));
      out.venues_checked += 1;
    } catch (err) {
      out.ok = false;
      out.errors.push({ venue_id: venueId, error: String(/** @type {any} */ (err)?.message || err).slice(0, 200) });
    }
  }
  if (out.skipped_for_time) out.ok = false;
  return out;
}
