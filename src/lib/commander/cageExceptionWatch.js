/**
 * Cage exception watch (2026-12-22): one cashier's voids, refunds and manual
 * payouts against that same person's own history.
 *
 * WHY
 * ---
 * Every void, reversed buy-in, manual cash-out and refund in
 * commander_cash_transactions is audited on its own (void reason, PIN, dual
 * custody, the void slip), but nothing looked ACROSS them. An unusual run for
 * one member of staff (a burst of voids of their own sales, buy-ins reversed
 * minutes after they were rung, a prior day's sale voided after its Z report)
 * is how cage theft is usually found, and no screen showed it.
 *
 * WHAT THIS MODULE DOES
 * ---------------------
 * Pure: no I/O. Given one venue's ledger rows covering a business day and the
 * 28 business days before it, it turns each row into events, counts and sums
 * them per member of staff per business day, and flags a person when today's
 * count or amount for a metric is well above their own baseline AND above an
 * absolute floor. The read lives in cageExceptionWatchRead.js; the manager
 * route is pages/api/cashier/exception-watch.js.
 *
 * Who an event belongs to:
 *   a void      voided_by (the verified actor written by PATCH /api/cashier
 *               and by the membership / prepaid void RPCs), on the business
 *               day of voided_at;
 *   a payout    processed_by, on the business day of created_at.
 * Void audit rows (type 'void') are the paper trail of a void already counted
 * on the original row, so they are never counted again.
 *
 * Classification reuses the cashier's own rules: classifyCashTxType
 * (cageReport.js, the same function as pages/api/cashier.js), noteBody
 * (cashMemberTag.js) for the prepaid card sale test PATCH uses, and the
 * 15 minute Void / Refund boundary of pages/commander/cashier.js authorizeVoid.
 *
 * Read-only. Findings are for a manager's review: nothing here blocks a
 * transaction, pages anyone or changes a row.
 */
import { addDaysToKey, businessDateKey } from './businessDate';
import { classifyCashTxType } from './cageReport';
import { noteBody } from './cashMemberTag';
import { stripInternalTags } from './cageTags';

/** Business days of history each person is compared with. */
export const BASELINE_DAYS = 28;

/**
 * pages/commander/cashier.js authorizeVoid labels a void "Refund" once the
 * original is more than 15 minutes old. The watch uses the same boundary so a
 * manager reads the same word the cashier saw.
 */
export const REFUND_AFTER_MINUTES = 15;

/**
 * Ring-and-void: a sale voided within a few minutes of being rung, the cash
 * kept. Five minutes covers a genuine keying mistake corrected on the spot
 * and a cashier who rings, takes the money and voids before the next player.
 */
export const QUICK_VOID_MINUTES = 5;

/**
 * "Well above their own baseline": today must be above the person's 90th
 * percentile day AND at least twice their median day. The p90 test keeps an
 * ordinary busy day from flagging; the median test keeps a heavy but steady
 * voider from flagging on a day that is only a little above their usual.
 */
export const SPIKE_MULTIPLIER = 2;

/**
 * An amount flag also needs at least this many events, so one large void on
 * a quiet day never flags on its amount alone (a single large void of one's
 * own sale is covered by OWN_VOID_FLAG_AMOUNT instead).
 */
export const MIN_EVENTS_FOR_AMOUNT_FLAG = 2;

/**
 * Any void of one's OWN earlier transaction at or above this amount is always
 * flagged, whatever the baseline: voiding your own large sale needs a second
 * look every time. A venue may set its own figure in
 * desk_customization.tc_config.cage_exception_own_void_flag_amount.
 */
export const OWN_VOID_FLAG_AMOUNT = 500;

/**
 * Absolute floors per metric: today's count / amount must reach these before
 * a spike counts, so a person with an empty history is not flagged for one or
 * two ordinary corrections. Chosen from what a single shift at a busy room
 * legitimately produces:
 *   voids              4 / $500   a cashier fixes one or two keying errors a shift
 *   own_voids          3 / $300   correcting your own sale twice is normal, three is a pattern
 *   buy_in_voids       3 / $500   reversed buy-ins are the classic skim
 *   refunds            3 / $300   refunds of older sales leave the drawer short with paper cover
 *   quick_voids        3 / $300   ring-and-void within QUICK_VOID_MINUTES
 *   after_close_voids  2 / $200   a finished day's figure changed; rarer, so a lower floor
 *   manual_payouts    15 / $5000  cash-outs are routine cage work; only a large burst matters
 */
export const METRIC_FLOORS = Object.freeze({
  voids: Object.freeze({ count: 4, amount: 500 }),
  own_voids: Object.freeze({ count: 3, amount: 300 }),
  buy_in_voids: Object.freeze({ count: 3, amount: 500 }),
  refunds: Object.freeze({ count: 3, amount: 300 }),
  quick_voids: Object.freeze({ count: 3, amount: 300 }),
  after_close_voids: Object.freeze({ count: 2, amount: 200 }),
  manual_payouts: Object.freeze({ count: 15, amount: 5000 }),
});

/** Metric keys in the order findings are listed. */
export const METRICS = Object.freeze(Object.keys(METRIC_FLOORS));

/** English names, for logs and the reconciliation run record. */
export const METRIC_NAMES = Object.freeze({
  voids: 'Voids',
  own_voids: 'Voids Of Own Transactions',
  buy_in_voids: 'Buy-Ins Voided',
  refunds: 'Refunds',
  quick_voids: 'Quick Voids',
  after_close_voids: 'Voids After The Day Ended',
  manual_payouts: 'Manual Cash-Outs',
  own_void_large: 'Large Void Of Own Transaction',
});

/**
 * A whole event cancelled before it started voids every buy-in at once
 * (pages/api/tournaments/[id].js refundTournamentMoney reason). That is one
 * decision, not one person's run of voids, so those rows are excluded and
 * counted separately (tests/unit/cageExceptionWatch.test.js pins the string).
 */
export const EVENT_CANCEL_VOID_REASON = 'Tournament Cancelled Before Start';

export const REASON_ABOVE_BASELINE = 'ABOVE_BASELINE';
export const REASON_OWN_VOID_OVER_LIMIT = 'OWN_VOID_OVER_LIMIT';

const cents = (v) => Math.round((Number(v) || 0) * 100);
const fromCents = (c) => Math.round(c) / 100;
const staffKey = (id) => (id === null || id === undefined || id === '' ? '' : String(id));
const stamp = (v) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** Prepaid card time sale: the same test PATCH /api/cashier applies before a refund. */
export function isPrepaidCardSale(row) {
  return Boolean(row) && row.type === 'time_purchase' && !row.session_id
    && Boolean(row.prepaid_receipt_id || /^Time Purchase:/i.test(noteBody(row.notes)));
}

/**
 * A cash-out tied to a tournament entry (pay.js: idempotency key
 * `tournament-payout:<entry>`, note "Tournament Payout: ...") or a promotion
 * ([PROMO PAYOUT], cageTags.js). Everything else is a manual payout.
 */
export function isEntryOrPromotionPayout(row) {
  if (!row) return false;
  if (classifyCashTxType(row) === 'promo_payout') return true;
  if (String(row.idempotency_key || '').startsWith('tournament-payout:')) return true;
  return /^Tournament Payout:/i.test(noteBody(row.notes).trim());
}

/**
 * The events one ledger row produces. Each event: { kind, staff_id,
 * business_date, amount_cents, metrics: [metric keys], row_id }. Returns
 * { events, excluded } where excluded counts event-cancellation voids.
 */
export function rowEvents(row, { timeZone, rolloverHour }) {
  if (!row || row.type === 'void') return { events: [], excluded: 0 };
  const events = [];
  let excluded = 0;
  const kind = classifyCashTxType(row);
  const amount = Math.abs(cents(row.amount));
  const created = stamp(row.created_at);
  const voided = stamp(row.voided_at);

  if (voided !== null) {
    if (String(row.void_reason || '').startsWith(EVENT_CANCEL_VOID_REASON)) {
      excluded += 1;
    } else {
      const voidDay = businessDateKey(new Date(voided), timeZone, rolloverHour);
      const metrics = ['voids'];
      const voider = staffKey(row.voided_by);
      if (voider && voider === staffKey(row.processed_by)) metrics.push('own_voids');
      if (kind === 'buy_in' || kind === 'add_on') metrics.push('buy_in_voids');
      const delayMin = created !== null ? (voided - created) / 60000 : null;
      const refund = row.type === 'membership' || isPrepaidCardSale(row)
        || (delayMin !== null && delayMin > REFUND_AFTER_MINUTES);
      if (refund) metrics.push('refunds');
      else if (delayMin !== null && delayMin >= 0 && delayMin <= QUICK_VOID_MINUTES) metrics.push('quick_voids');
      if (created !== null && voidDay > businessDateKey(new Date(created), timeZone, rolloverHour)) {
        metrics.push('after_close_voids');
      }
      events.push({ kind: 'void', staff_id: voider, business_date: voidDay, amount_cents: amount, metrics, row_id: row.id });
    }
  }

  if (voided === null && kind === 'cash_out' && created !== null && !isEntryOrPromotionPayout(row)) {
    events.push({
      kind: 'payout',
      staff_id: staffKey(row.processed_by),
      business_date: businessDateKey(new Date(created), timeZone, rolloverHour),
      amount_cents: amount,
      metrics: ['manual_payouts'],
      row_id: row.id,
    });
  }
  return { events, excluded };
}

/** Median of numbers (mean of the middle two for an even count). */
export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Nearest-rank percentile (p in 0..100). */
export function percentile(values, p) {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const rank = Math.max(1, Math.ceil((p / 100) * s.length));
  return s[Math.min(rank, s.length) - 1];
}

/**
 * Is today's value a spike? today >= floor, today > p90 and
 * today >= SPIKE_MULTIPLIER * median. Returns { flagged, median, p90 }.
 */
export function judgeSpike(today, series, floor) {
  const med = median(series);
  const p90 = percentile(series, 90);
  const flagged = today >= floor && today > p90 && today >= SPIKE_MULTIPLIER * med;
  return { flagged, median: med, p90 };
}

function money(v) {
  return `$${Number(v).toFixed(2)}`;
}

function spikeReason(metric, basis, today, med, p90, floor) {
  const fmt = basis === 'amount' ? money : (v) => String(Math.round(v * 100) / 100);
  return `${METRIC_NAMES[metric]} ${basis === 'amount' ? 'Amount' : 'Count'} ${fmt(today)} Today; `
    + `Own ${BASELINE_DAYS}-Day Median ${fmt(med)}, 90th Percentile ${fmt(p90)}; `
    + `Flags Above The 90th Percentile, At ${SPIKE_MULTIPLIER}x The Median And At ${fmt(floor)} Or More`;
}

/**
 * Build the watch for one business day.
 *
 * rows       every relevant ledger row (voided in, or cash-outs created in,
 *            the window [dayKey - BASELINE_DAYS, dayKey]); extra rows outside
 *            it are ignored, duplicates by id are counted once.
 * options    { dayKey, timeZone, rolloverHour, staffNames?: {id: name},
 *              ownVoidFlagAmount? }
 *
 * Returns { business_date, baseline: { start_date, end_date, days },
 * thresholds, staff: [...], findings: [...], rows: [...], excluded }.
 */
export function buildCageExceptionWatch(rows, options) {
  const { dayKey, timeZone, rolloverHour = 0 } = options || {};
  if (typeof dayKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
    throw new TypeError('buildCageExceptionWatch needs dayKey (YYYY-MM-DD)');
  }
  const names = options.staffNames || {};
  const ownLimit = resolveOwnVoidFlagAmount(options.ownVoidFlagAmount);
  const startKey = addDaysToKey(dayKey, -BASELINE_DAYS);
  const baselineDays = Array.from({ length: BASELINE_DAYS }, (_, i) => addDaysToKey(startKey, i));

  const seen = new Set();
  const byId = new Map();
  let excluded = 0;
  // per staff -> per day -> per metric -> { count, cents, rowIds }
  const tally = new Map();
  for (const row of rows || []) {
    if (!row || row.id === undefined || row.id === null) continue;
    const id = String(row.id);
    if (seen.has(id)) continue;
    seen.add(id);
    byId.set(id, row);
    const out = rowEvents(row, { timeZone, rolloverHour });
    excluded += out.excluded;
    for (const ev of out.events) {
      if (ev.business_date < startKey || ev.business_date > dayKey) continue;
      if (!tally.has(ev.staff_id)) tally.set(ev.staff_id, new Map());
      const days = tally.get(ev.staff_id);
      if (!days.has(ev.business_date)) days.set(ev.business_date, {});
      const day = days.get(ev.business_date);
      for (const m of ev.metrics) {
        const cell = day[m] || (day[m] = { count: 0, cents: 0, rowIds: [] });
        cell.count += 1;
        cell.cents += ev.amount_cents;
        cell.rowIds.push(id);
      }
    }
  }

  const nameOf = (sid) => (sid ? (names[sid] || `Staff ID ${sid}`) : 'Unattributed');
  const staff = [];
  const findings = [];
  const flaggedRowIds = new Set();

  for (const [sid, days] of tally) {
    const todayCells = days.get(dayKey) || {};
    const summary = {};
    for (const m of METRICS) {
      const c = todayCells[m];
      summary[m] = { count: c ? c.count : 0, amount: fromCents(c ? c.cents : 0) };
    }
    let staffFlagged = false;
    for (const m of METRICS) {
      const cell = todayCells[m];
      if (!cell) continue;
      const countSeries = baselineDays.map((d) => days.get(d)?.[m]?.count || 0);
      const amountSeries = baselineDays.map((d) => fromCents(days.get(d)?.[m]?.cents || 0));
      const floor = METRIC_FLOORS[m];
      const countJudge = judgeSpike(cell.count, countSeries, floor.count);
      const todayAmount = fromCents(cell.cents);
      const amountJudge = judgeSpike(todayAmount, amountSeries, floor.amount);
      const amountFlag = amountJudge.flagged && cell.count >= MIN_EVENTS_FOR_AMOUNT_FLAG;
      for (const [basis, judge, today, fl, flag] of [
        ['count', countJudge, cell.count, floor.count, countJudge.flagged],
        ['amount', amountJudge, todayAmount, floor.amount, amountFlag],
      ]) {
        if (!flag) continue;
        staffFlagged = true;
        cell.rowIds.forEach((r) => flaggedRowIds.add(r));
        findings.push({
          staff_id: sid || null,
          staff_name: nameOf(sid),
          metric: m,
          basis,
          today,
          baseline_median: judge.median,
          baseline_p90: judge.p90,
          floor: fl,
          reason_code: REASON_ABOVE_BASELINE,
          reason: spikeReason(m, basis, today, judge.median, judge.p90, fl),
          row_ids: [...cell.rowIds].sort(),
        });
      }
    }
    // Always: a void of one's own transaction at or above the limit.
    for (const rid of todayCells.own_voids?.rowIds || []) {
      const row = byId.get(rid);
      const amount = fromCents(Math.abs(cents(row?.amount)));
      if (amount < ownLimit) continue;
      staffFlagged = true;
      flaggedRowIds.add(rid);
      findings.push({
        staff_id: sid || null,
        staff_name: nameOf(sid),
        metric: 'own_void_large',
        basis: 'amount',
        today: amount,
        baseline_median: null,
        baseline_p90: null,
        floor: ownLimit,
        reason_code: REASON_OWN_VOID_OVER_LIMIT,
        reason: `Voided Their Own Transaction #${rid} For ${money(amount)}; Every Own Void Of ${money(ownLimit)} Or More Is Flagged`,
        row_ids: [rid],
      });
    }
    if (Object.keys(todayCells).length) {
      staff.push({ staff_id: sid || null, staff_name: nameOf(sid), flagged: staffFlagged, today: summary });
    }
  }

  const metricOrder = [...METRICS, 'own_void_large'];
  findings.sort((a, b) => a.staff_name.localeCompare(b.staff_name)
    || String(a.staff_id ?? '').localeCompare(String(b.staff_id ?? ''))
    || metricOrder.indexOf(a.metric) - metricOrder.indexOf(b.metric)
    || a.basis.localeCompare(b.basis)
    || String(a.row_ids[0] ?? '').localeCompare(String(b.row_ids[0] ?? '')));
  staff.sort((a, b) => Number(b.flagged) - Number(a.flagged) || a.staff_name.localeCompare(b.staff_name));

  const drill = [...flaggedRowIds].sort().map((rid) => presentRow(byId.get(rid), names));

  return {
    business_date: dayKey,
    baseline: { start_date: startKey, end_date: addDaysToKey(dayKey, -1), days: BASELINE_DAYS },
    thresholds: {
      floors: METRIC_FLOORS,
      spike_multiplier: SPIKE_MULTIPLIER,
      percentile: 90,
      min_events_for_amount_flag: MIN_EVENTS_FOR_AMOUNT_FLAG,
      own_void_flag_amount: ownLimit,
      quick_void_minutes: QUICK_VOID_MINUTES,
      refund_after_minutes: REFUND_AFTER_MINUTES,
    },
    staff,
    findings,
    rows: drill,
    excluded_event_cancellation_voids: excluded,
  };
}

/** A row as the drill-down shows it: no internal tags. */
function presentRow(row, names) {
  const nm = (id) => (id ? (names[String(id)] || `Staff ID ${id}`) : null);
  return {
    id: row.id,
    type: classifyCashTxType(row),
    amount: fromCents(Math.abs(cents(row.amount))),
    player_name: row.player_name || null,
    payment_method: row.payment_method || null,
    created_at: row.created_at || null,
    voided_at: row.voided_at || null,
    void_reason: row.void_reason || null,
    notes: stripInternalTags(row.notes),
    processed_by: row.processed_by || null,
    processed_by_name: nm(row.processed_by),
    voided_by: row.voided_by || null,
    voided_by_name: nm(row.voided_by),
  };
}

/** The own-void limit: a finite positive venue value, else OWN_VOID_FLAG_AMOUNT. */
export function resolveOwnVoidFlagAmount(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return OWN_VOID_FLAG_AMOUNT;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : OWN_VOID_FLAG_AMOUNT;
}

/** Every staff id the watch will name, for one names read. */
export function staffIdsInRows(rows) {
  const ids = new Set();
  for (const r of rows || []) {
    if (r?.processed_by) ids.add(String(r.processed_by));
    if (r?.voided_by) ids.add(String(r.voided_by));
  }
  return [...ids].sort();
}
