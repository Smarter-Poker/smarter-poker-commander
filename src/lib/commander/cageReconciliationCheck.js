/**
 * Nightly cage reconciliation (2026-12-18).
 *
 * Four screens tell a cashier how much cash should be in the drawer, and each
 * computes it with its own code:
 *   cashier_summary  the Cashier page bar: pages/api/cashier.js GET summary,
 *                    expected_cash_drawer = opening_bank + net_cash_flow
 *                    (expectedDrawerCash.js)
 *   close_day        Close Day: computeDayMoneySummary -> computeCageReconciliation
 *                    (accountingPeriodLock.js), as POST /api/close-day does
 *   z_report         Shift Handoff and the Z tape: buildCageZReport (cageReport.js)
 *   raw_ledger       an independent signed sum over the day's non-voided
 *                    commander_cash_transactions
 * They have disagreed before (2026-12-17: the cashier bar left out the bank).
 * For every venue with cage activity in its previous business day this check
 * computes all four with the SAME functions the screens use and reports any
 * venue-day where two differ by more than one cent. A finding is not repaired
 * here: it is reported, and the run fails so the dispatcher alerts.
 *
 * The comparison (compareDrawerFigures, rawLedgerDrawer) is pure and tested
 * on its own. Runbook: docs/runbooks/cashier.md
 */
import { addDaysToKey, businessDateKey, businessDayRange } from './businessDate';
import { buildCageZReport, openingBankForDay, readCageTransactions, readSnapshotRows, roundMoney } from './cageReport';
import { computeCageReconciliation } from './accountingPeriodLock';
import { computeDayMoneySummary } from './dayMoneySummary';
import { expectedDrawerCash } from './expectedDrawerCash';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { runInBatches } from './batchAsync';

export const RUNBOOK_PATH = 'docs/runbooks/cashier.md';
/** Differences of up to one cent are rounding, not findings. */
export const TOLERANCE_CENTS = 1;
export const LEGS = Object.freeze(['cashier_summary', 'close_day', 'z_report', 'raw_ledger']);
/** Look-back that covers "yesterday" in every time zone and rollover hour. */
export const ACTIVITY_LOOKBACK_HOURS = 56;

const cents = (v) => Math.round((Number(v) || 0) * 100);

/**
 * Cash in the drawer by summing the ledger directly: money in paid in cash
 * (+), cash-outs paid in cash (-), promotion payouts paid in cash (-). Table
 * chip movements, voided rows and void audit rows move no drawer cash.
 * `classify` is the ledger's one row classifier (pages/api/cashier.js
 * classifyCashTxType): legacy [CHIP FILL] / [TABLE CREDIT] / [PROMO PAYOUT]
 * rows are stored under another type with a note tag.
 */
export function rawLedgerDrawer(rows, openingBank, classify) {
  let total = cents(openingBank);
  for (const row of rows || []) {
    if (!row || row.voided_at || row.type === 'void') continue;
    const kind = classify(row);
    if (String(row.payment_method || 'cash').toLowerCase() !== 'cash') continue;
    const amount = cents(row.amount);
    if (['buy_in', 'add_on', 'time_purchase', 'membership'].includes(kind)) total += amount;
    else if (kind === 'cash_out' || kind === 'promo_payout') total -= amount;
  }
  return total / 100;
}

/**
 * Do the figures agree to within one cent? `figures` maps leg -> number (a
 * leg that is absent or null is skipped). The reference is the value most
 * legs share (ties: the raw ledger, then the first leg); every leg more than
 * a cent from it disagrees.
 */
export function compareDrawerFigures(figures, toleranceCents = TOLERANCE_CENTS) {
  const present = LEGS.filter((leg) => figures[leg] !== undefined && figures[leg] !== null && Number.isFinite(Number(figures[leg])));
  if (present.length < 2) return { agree: true, reference: null, disagreeing: [], spread: 0, compared: present };
  const values = present.map((leg) => cents(figures[leg]));
  const spread = (Math.max(...values) - Math.min(...values)) / 100;
  if (Math.max(...values) - Math.min(...values) <= toleranceCents) {
    return { agree: true, reference: null, disagreeing: [], spread, compared: present };
  }
  const support = (v) => values.filter((w) => Math.abs(w - v) <= toleranceCents).length;
  let refLeg = present.includes('raw_ledger') ? 'raw_ledger' : present[0];
  for (const leg of present) {
    if (support(cents(figures[leg])) > support(cents(figures[refLeg]))) refLeg = leg;
  }
  const ref = cents(figures[refLeg]);
  const disagreeing = present.filter((leg) => Math.abs(cents(figures[leg]) - ref) > toleranceCents);
  return { agree: false, reference: refLeg, disagreeing, spread, compared: present };
}

/**
 * The four figures for one venue's business day.
 * deps: { classify, cashierSummary?, computeDayMoneySummary?, timeZone, rolloverHour }
 */
export async function drawerFiguresForDay(db, venueId, dayKey, deps) {
  const { timeZone, rolloverHour, classify } = deps;
  const range = businessDayRange(dayKey, timeZone, rolloverHour);
  const [rows, settingsRes] = await Promise.all([
    readCageTransactions(db, venueId, range),
    db.from('commander_venue_settings').select('desk_customization').eq('venue_id', venueId).maybeSingle(),
  ]);
  if (settingsRes?.error) throw settingsRes.error;
  if (rows.length === 0) return { activity: false };
  const bank = openingBankForDay(settingsRes?.data || null, dayKey);

  const figures = {};
  const unavailable = {};

  // Cashier page: GET /api/cashier summary for the day.
  if (typeof deps.cashierSummary === 'function') {
    // The raw rows: the Cashier summary classifies them its own way.
    const summary = deps.cashierSummary(rows);
    figures.cashier_summary = expectedDrawerCash({ openingBank: bank ?? 0, netCashFlow: summary?.net_cash_flow });
  } else {
    unavailable.cashier_summary = 'no cashier summary builder was given';
  }

  // Close Day: the day's money summary, then the reconciliation with the
  // recorded bank (what POST /api/close-day computes before a count).
  const dayMoney = await (deps.computeDayMoneySummary || computeDayMoneySummary)(db, venueId, dayKey, { timeZone, rolloverHour });
  figures.close_day = computeCageReconciliation({
    startingBank: dayMoney.cage.opening_bank,
    cashIn: dayMoney.cage.cash_in,
    cashOut: dayMoney.cage.cash_out_cash,
    payouts: dayMoney.cage.promo_payout_cash,
  }).expected_closing_cash;

  // Shift Handoff / Z report.
  figures.z_report = buildCageZReport(rows, bank ?? 0).expected_cash_drawer;

  figures.raw_ledger = roundMoney(rawLedgerDrawer(rows, bank ?? 0, classify));

  return { activity: true, rows: rows.length, opening_bank: bank, figures, unavailable };
}

/** Venues with any cage row in the look-back window. */
export async function venuesWithRecentCageActivity(db, now) {
  const since = new Date(now.getTime() - ACTIVITY_LOOKBACK_HOURS * 3600 * 1000).toISOString();
  const rows = await readSnapshotRows(() => db.from('commander_cash_transactions')
    .select('id, venue_id')
    .gte('created_at', since)
    .lt('created_at', now.toISOString()));
  return [...new Set(rows.map((r) => r.venue_id).filter((v) => v !== null && v !== undefined))]
    .sort((a, b) => Number(a) - Number(b));
}

/**
 * Run the check. Returns { ok, checked, findings, errors, legs_unavailable }.
 * A venue whose figures cannot be read is an error, and errors fail the run
 * like findings do: a check that could not run is not a check that passed.
 */
export async function runCageReconciliation(db, deps = {}) {
  const now = deps.now ? new Date(deps.now()) : new Date();
  const contextFor = deps.fetchVenueBusinessContext || fetchVenueBusinessContext;
  if (typeof deps.classify !== 'function') throw new TypeError('runCageReconciliation needs the ledger classifier');
  const venues = await venuesWithRecentCageActivity(db, now);
  const results = await runInBatches(venues, 4, async (venueId) => {
    try {
      const { timeZone, rolloverHour } = await contextFor(db, venueId);
      const dayKey = addDaysToKey(businessDateKey(now, timeZone, rolloverHour), -1);
      const day = await drawerFiguresForDay(db, venueId, dayKey, { ...deps, timeZone, rolloverHour });
      if (!day.activity) return { venueId, dayKey, skipped: true };
      const verdict = compareDrawerFigures(day.figures);
      const drawers = deps.drawerRecords ? await deps.drawerRecords(db, venueId, dayKey) : [];
      return { venueId, dayKey, day, verdict, drawers };
    } catch (err) {
      return { venueId, error: String(err?.message || err).slice(0, 240) };
    }
  });

  const findings = [];
  const errors = [];
  const legsUnavailable = {};
  let checked = 0;
  for (const r of results) {
    if (r.error) { errors.push({ venue_id: r.venueId, error: r.error }); continue; }
    if (r.skipped) continue;
    checked += 1;
    Object.assign(legsUnavailable, r.day.unavailable);
    // A cashier's closed drawer whose recorded figure no longer follows from its rows.
    for (const d of r.drawers) {
      findings.push({
        venue_id: r.venueId, business_date: r.dayKey, drawer_id: d.drawer_id,
        figures: { recorded: d.recorded, recomputed: d.recomputed },
        disagreeing: [`${d.staff_name} drawer`], reference: 'recomputed', spread: Math.abs(d.recorded - d.recomputed),
      });
    }
    if (!r.verdict.agree) {
      findings.push({
        venue_id: r.venueId,
        business_date: r.dayKey,
        figures: r.day.figures,
        opening_bank: r.day.opening_bank,
        disagreeing: r.verdict.disagreeing,
        reference: r.verdict.reference,
        spread: r.verdict.spread,
      });
    }
  }
  return {
    ok: findings.length === 0 && errors.length === 0,
    venues_seen: venues.length,
    checked,
    findings,
    errors,
    legs_unavailable: legsUnavailable,
    runbook: RUNBOOK_PATH,
  };
}
