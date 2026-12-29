/**
 * Recording and chasing Currency Transaction Reports (2026-12-24).
 *
 * A player over $10,000 in a business day was written to commander_ctr_filings
 * only when a manager opened that day's Title 31 report, and the day 12 and
 * day 15 alerts only when a manager pressed a button. On a day nobody looked,
 * the 15-day federal deadline (31 CFR 1010.306(a)(1)) passed with no record
 * and no alert. The report route, the button and the nightly job
 * (/api/internal/cage-reconciliation, 05:10 Chicago) now all run this code.
 *
 * Both steps are safe to repeat: one row per venue, day and player in the
 * database, and one incident per filing and stage (the tag in its text).
 */
import { addDaysToKey, businessDateKey, businessDayRange } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { readSnapshotRows } from './cageReport';
import { readAllPages, sortRows } from './pagedRead';
import { runInBatches } from './batchAsync';
import { ctrDueDate, evaluateTitle31DailyCash } from './complianceGuard';
import { classifyCtrDeadline, ctrEscalationTag } from './fincenExport';

/** Closed days the nightly job goes back over, so one missed run loses nothing. */
export const NIGHTLY_CTR_DAYS = 3;

const FILING_COLUMNS = 'id, venue_id, business_date, player_key, player_name, total_cash_in, total_cash_out, due_date, filed_at, filed_by_name, bsa_id, notes';

/**
 * Public shape of one CTR tracking row.
 * @param {any} row
 * @param {string | null | undefined} todayKey
 */
export function shapeCtrFiling(row, todayKey) {
  if (!row || !row.id) return null;
  const due = row.due_date || ctrDueDate(row.business_date);
  const filed = Boolean(row.filed_at);
  return {
    id: row.id,
    business_date: row.business_date,
    player_key: row.player_key,
    player_name: row.player_name,
    total_cash_in: Number(row.total_cash_in) || 0,
    total_cash_out: Number(row.total_cash_out) || 0,
    due_date: due,
    filed_at: row.filed_at || null,
    filed_by_name: row.filed_by_name || null,
    bsa_id: row.bsa_id || null,
    notes: row.notes || null,
    status: filed ? 'filed' : (todayKey && due && due < todayKey ? 'overdue' : 'open'),
  };
}

/**
 * The day's cash per player with its Title 31 flags. Throws when the ledger cannot be read whole.
 * @param {any} db
 * @param {{ venueId: any, bounds: any }} params
 */
export async function readTitle31Day(db, { venueId, bounds }) {
  const rows = await readSnapshotRows(() => db
    .from('commander_cash_transactions')
    .select('id, player_name, type, amount, payment_method, notes, voided_at, created_at')
    .eq('venue_id', venueId)
    .is('voided_at', null)
    .gte('created_at', bounds.start)
    .lt('created_at', bounds.end));
  return evaluateTitle31DailyCash(rows);
}

/**
 * Writes the day's CTR players and returns every record for that venue and day. Throws on failure.
 * @param {any} db
 * @param {{ venueId: any, businessDate: any, day: any }} params
 */
export async function recordCtrsForDay(db, { venueId, businessDate, day }) {
  const { data, error } = await db.rpc('commander_record_ctr_candidates', {
    p_venue_id: Number(venueId),
    p_business_date: businessDate,
    p_candidates: day.ctr_entries.map((/** @type {any} */ p) => ({
      player_key: p.player_key,
      player_name: p.player_name,
      total_cash_in: p.cash_in_usd,
      total_cash_out: p.cash_out_usd,
    })),
  });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

/**
 * Logs one incident for each open CTR that has reached day 12 or passed day
 * 15 and has none for that stage. Throws on a failed read or write.
 * @param {any} db
 * @param {{ venueId: any, todayKey: any, reportedBy?: any }} params
 */
export async function escalateCtrDeadlines(db, { venueId, todayKey, reportedBy = null }) {
  const { rows: rawOpenRows } = await readAllPages(() => db
    .from('commander_ctr_filings')
    .select(FILING_COLUMNS)
    .eq('venue_id', venueId)
    .is('filed_at', null));
  const classified = sortRows(rawOpenRows || [], [['due_date', 'asc'], ['id', 'asc']])
    .map((r) => {
      const shaped = shapeCtrFiling(r, todayKey);
      return shaped && { ...shaped, ...classifyCtrDeadline(shaped.due_date, shaped.filed_at, todayKey) };
    })
    .filter(Boolean);
  const warnings = classified.filter((f) => f.escalation_status === 'warning_day_12');
  const overdue = classified.filter((f) => f.escalation_status === 'overdue_day_15');
  const actionable = [...overdue, ...warnings];

  /** @type {string[]} */
  let existing = [];
  if (actionable.length > 0) {
    const { rows } = await readAllPages(() => db
      .from('commander_incidents')
      .select('id, description')
      .eq('venue_id', venueId)
      .ilike('description', '%[CTR-ESCALATION:%'));
    existing = (rows || []).map((row) => String(row?.description || ''));
  }

  const pending = actionable
    .map((filing) => ({ filing, tag: ctrEscalationTag(filing.id, filing.escalation_status) }))
    .filter(({ tag }) => !existing.some((d) => d.includes(tag)));

  // Bounded parallel batches of 8 instead of serial N+1 round-trips
  const created = await runInBatches(pending, 8, async ({ filing, tag }) => {
    const isOverdue = filing.escalation_status === 'overdue_day_15';
    const money = `Cash In $${filing.total_cash_in.toFixed(2)} / Cash Out $${filing.total_cash_out.toFixed(2)}`;
    const severity = isOverdue ? 'critical' : 'high';
    const { data, error } = await db
      .from('commander_incidents')
      .insert({
        venue_id: Number(venueId),
        incident_type: 'other',
        severity,
        incident_status: 'open',
        follow_up_required: true,
        reported_by: reportedBy != null ? String(reportedBy) : null,
        players_involved: filing.player_name ? [filing.player_name] : [],
        description: isOverdue
          ? `CTR Day 15 Overdue Alert: ${filing.player_name} (Business Day ${filing.business_date}, Due ${filing.due_date}, ${filing.days_overdue} Day(s) Overdue). ${money}. ${tag}`
          : `CTR Day 12 Warning Alert: ${filing.player_name} (Business Day ${filing.business_date}, Due ${filing.due_date}, ${filing.days_until_due} Day(s) Remaining). ${money}. ${tag}`,
      })
      .select('id, severity, description, created_at')
      .maybeSingle();
    if (error) throw error;
    return { incident_id: data?.id || null, filing_id: filing.id, escalation_status: filing.escalation_status, severity };
  });

  return {
    warning_count: warnings.length,
    overdue_count: overdue.length,
    escalated_count: created.length,
    skipped_existing_count: actionable.length - pending.length,
    incidents_created: created,
  };
}

/**
 * The nightly pass: record the last closed business days of every venue with
 * cash activity, then chase every venue that has an open CTR. Never throws.
 * A venue that could not be read is in `errors`, which fails the run: a day
 * that was not checked is not a day without a CTR.
 * @param {any} db
 * @param {{ now?: Date, days?: number }} [opts]
 */
export async function runNightlyCtrTracking(db, { now = new Date(), days = NIGHTLY_CTR_DAYS } = {}) {
  /** @type {{ venues: number, days_checked: number, ctrs_recorded: number, alerts_logged: number, open_overdue: number, errors: Array<{ venue_id: any, error: string }> }} */
  const result = { venues: 0, days_checked: 0, ctrs_recorded: 0, alerts_logged: 0, open_overdue: 0, errors: [] };
  /**
   * @param {any} venueId
   * @param {string} step
   * @param {any} err
   */
  const fail = (venueId, step, err) => {
    result.errors.push({ venue_id: venueId, error: `CTR ${step}: ${String(err?.message || err).slice(0, 200)}` });
  };
  let active = [];
  let open = [];
  try {
    const since = new Date(now.getTime() - (days + 2) * 24 * 3600 * 1000).toISOString();
    const [cash, filings] = await Promise.all([
      readSnapshotRows(() => db.from('commander_cash_transactions').select('id, venue_id')
        .gte('created_at', since).lt('created_at', now.toISOString())),
      readAllPages(() => db.from('commander_ctr_filings').select('id, venue_id').is('filed_at', null)),
    ]);
    active = cash.map((r) => r.venue_id);
    open = (filings.rows || []).map((r) => r.venue_id);
  } catch (err) {
    fail(null, 'venues', err);
    return { ok: false, ...result };
  }
  const activeSet = new Set(active.filter((v) => v !== null && v !== undefined));
  const venues = [...new Set([...activeSet, ...open])].sort((a, b) => Number(a) - Number(b));
  result.venues = venues.length;

  await runInBatches(venues, 4, async (venueId) => {
    let todayKey = null;
    try {
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(db, venueId);
      todayKey = businessDateKey(now, timeZone, rolloverHour);
      if (activeSet.has(venueId)) {
        for (let back = days; back >= 1; back -= 1) {
          const businessDate = addDaysToKey(todayKey, -back);
          const bounds = businessDayRange(businessDate, timeZone, rolloverHour);
          const day = await readTitle31Day(db, { venueId, bounds });
          result.days_checked += 1;
          if (day.ctr_entries.length === 0) continue;
          await recordCtrsForDay(db, { venueId, businessDate, day });
          result.ctrs_recorded += day.ctr_entries.length;
        }
      }
    } catch (err) {
      fail(venueId, 'recording', err);
    }
    if (!todayKey) return;
    try {
      const chased = await escalateCtrDeadlines(db, { venueId, todayKey });
      result.alerts_logged += chased.escalated_count;
      result.open_overdue += chased.overdue_count;
    } catch (err) {
      fail(venueId, 'deadlines', err);
    }
  });
  return { ok: result.errors.length === 0, ...result };
}
