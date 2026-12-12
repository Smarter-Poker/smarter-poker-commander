/**
 * Cage Reconciliation & Immutable Accounting Lock Periods (Round 4 — Items #7 & #8)
 *
 * Pure cage expected-vs-counted cash reconciliation math and server-side
 * business-date lock checks against `commander_day_closes`.
 */
import { isDateKey } from './businessDate';
import { roundMoney } from './cageReport';
import { readAllPages } from './pagedRead';

export const DEFAULT_VARIANCE_THRESHOLD_USD = 25;
export const MAX_VARIANCE_THRESHOLD_USD = 100_000;
export const MIN_ADJUSTMENT_REASON_LENGTH = 10;
export const MAX_ADJUSTMENT_REASON_LENGTH = 1000;
export const MAX_ADJUSTMENT_DELTA_USD = 1_000_000;

/**
 * Authoritatively derive the Close Day cash variance threshold from venue
 * settings on the server (NEVER from req.body). Falls back to $25.
 */
export function resolveServerVarianceThreshold(venueSettingsRow) {
  const desk = venueSettingsRow && typeof venueSettingsRow === 'object'
    ? (venueSettingsRow.desk_customization && typeof venueSettingsRow.desk_customization === 'object'
      ? venueSettingsRow.desk_customization
      : {})
    : {};
  const candidates = [
    desk?.close_day?.variance_threshold,
    desk?.tc_config?.close_day_variance_threshold,
    desk?.variance_threshold,
  ];
  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0 && n <= MAX_VARIANCE_THRESHOLD_USD) {
      return roundMoney(n);
    }
  }
  return DEFAULT_VARIANCE_THRESHOLD_USD;
}

/**
 * True only when the venue explicitly configured uncounted closes in settings.
 * Default is false: counted_cash is required whenever expected closing cash > 0.
 */
export function isUncountedCloseAllowed(venueSettingsRow) {
  const desk = venueSettingsRow && typeof venueSettingsRow === 'object'
    ? (venueSettingsRow.desk_customization && typeof venueSettingsRow.desk_customization === 'object'
      ? venueSettingsRow.desk_customization
      : {})
    : {};
  return Boolean(
    desk?.close_day?.allow_uncounted_close === true
    || desk?.tc_config?.allow_uncounted_close === true
  );
}

/**
 * Summarize immutable Manager Adjusting Entries stored in `commander_day_closes.totals`.
 * Pure helper shared across dayMoneySummary, Daily/Revenue/Summary reports, and Accounting.
 */
export function summarizeDayCloseAdjustments(closeRows = []) {
  const entries = [];
  const byDate = {};
  const byCategory = {};
  let totalDelta = 0;

  for (const row of Array.isArray(closeRows) ? closeRows : []) {
    if (!row || typeof row !== 'object') continue;
    const closeDate = typeof row.close_date === 'string' ? row.close_date : null;
    const totals = row.totals && typeof row.totals === 'object' ? row.totals : {};
    const hasAdjustmentsArray = Array.isArray(totals.adjustments);
    const list = hasAdjustmentsArray ? totals.adjustments : [];

    if (list.length > 0) {
      for (const adj of list) {
        if (!adj || typeof adj !== 'object') continue;
        const delta = Number(adj.amount_delta);
        if (!Number.isFinite(delta) || delta === 0) continue;
        const rounded = roundMoney(delta);
        const category = typeof adj.category === 'string' && adj.category.trim()
          ? adj.category.trim().toLowerCase()
          : 'other';
        const normalized = {
          id: adj.id || null,
          close_date: adj.close_date || closeDate,
          category,
          amount_delta: rounded,
          reason: typeof adj.reason === 'string' ? adj.reason : '',
          recorded_by: adj.recorded_by || null,
          recorded_by_name: adj.recorded_by_name || null,
          recorded_by_role: adj.recorded_by_role || null,
          recorded_at: adj.recorded_at || null,
        };
        entries.push(normalized);
        totalDelta = roundMoney(totalDelta + rounded);
        byCategory[category] = roundMoney((byCategory[category] || 0) + rounded);
        if (normalized.close_date) {
          if (!byDate[normalized.close_date]) {
            byDate[normalized.close_date] = { net_delta: 0, count: 0, entries: [] };
          }
          byDate[normalized.close_date].net_delta = roundMoney(byDate[normalized.close_date].net_delta + rounded);
          byDate[normalized.close_date].count += 1;
          byDate[normalized.close_date].entries.push(normalized);
        }
      }
    } else if (!hasAdjustmentsArray && Number.isFinite(Number(totals.adjustments_net_delta)) && roundMoney(totals.adjustments_net_delta) !== 0) {
      const rounded = roundMoney(totals.adjustments_net_delta);
      totalDelta = roundMoney(totalDelta + rounded);
      byCategory.other = roundMoney((byCategory.other || 0) + rounded);
      if (closeDate) {
        if (!byDate[closeDate]) byDate[closeDate] = { net_delta: 0, count: 0, entries: [] };
        byDate[closeDate].net_delta = roundMoney(byDate[closeDate].net_delta + rounded);
        byDate[closeDate].count += 1;
      }
    }
  }

  return {
    adjustments_net_delta: roundMoney(totalDelta),
    adjustments_count: entries.length,
    entries,
    by_date: byDate,
    by_category: byCategory,
  };
}

/**
 * Read all Manager Adjusting Entries for a venue across an inclusive business-date range
 * `[startDateKey, endDateKey]` using paginated reads (`readAllPages`). Fails closed on DB error.
 */
export async function readVenueAdjustmentsDelta(supabase, venueId, startDateKey, endDateKey = startDateKey) {
  const numericVenueId = Number(venueId);
  const startKey = String(startDateKey || '').trim();
  const endKey = String(endDateKey || startDateKey || '').trim();
  if (!Number.isInteger(numericVenueId) || numericVenueId <= 0 || !isDateKey(startKey) || !isDateKey(endKey)) {
    return summarizeDayCloseAdjustments([]);
  }
  if (startKey === endKey) {
    const { data, error } = await supabase
      .from('commander_day_closes')
      .select('id, close_date, totals')
      .eq('venue_id', numericVenueId)
      .eq('close_date', startKey)
      .maybeSingle();
    if (error) throw error;
    return summarizeDayCloseAdjustments(data ? [data] : []);
  }
  const { rows } = await readAllPages(() => supabase
    .from('commander_day_closes')
    .select('id, close_date, totals')
    .eq('venue_id', numericVenueId)
    .gte('close_date', startKey)
    .lte('close_date', endKey)
    .order('close_date', { ascending: true }));
  return summarizeDayCloseAdjustments(rows);
}

export const ADJUSTMENT_CATEGORIES = Object.freeze([
  'cash_count_correction',
  'cage_fill_adjustment',
  'payout_correction',
  'tournament_fee_adjustment',
  'comp_adjustment',
  'rake_adjustment',
  'toke_adjustment',
  'other',
]);

function safeNonNeg(value) {
  const n = Number(value);
  return Number.isFinite(n) ? roundMoney(n) : 0;
}

/**
 * Compute expected vs. counted cage cash reconciliation for Close Day.
 *
 * Expected closing cash =
 *   (startingBank + cashIn + timeRevenue + tournamentFees + rake)
 *   - (cashOut + payouts + comps + tokes)
 *
 * When `countedCash` is null/undefined/empty, variance fields remain null and
 * `requires_reason` is false. When `countedCash` is provided, `requires_reason`
 * is true whenever `|countedCash - expected_closing_cash| > varianceThreshold`.
 */
export function computeCageReconciliation({
  startingBank = 0,
  cashIn = 0,
  timeRevenue = 0,
  tournamentFees = 0,
  rake = 0,
  cashOut = 0,
  payouts = 0,
  comps = 0,
  tokes = 0,
  countedCash = null,
  varianceThreshold = DEFAULT_VARIANCE_THRESHOLD_USD,
} = {}) {
  const bank = safeNonNeg(startingBank);
  const inflows = roundMoney(
    bank
    + safeNonNeg(cashIn)
    + safeNonNeg(timeRevenue)
    + safeNonNeg(tournamentFees)
    + safeNonNeg(rake)
  );
  const outflows = roundMoney(
    safeNonNeg(cashOut)
    + safeNonNeg(payouts)
    + safeNonNeg(comps)
    + safeNonNeg(tokes)
  );
  const expectedClosingCash = roundMoney(inflows - outflows);

  const parsedThreshold = Number(varianceThreshold);
  const threshold = Number.isFinite(parsedThreshold) && parsedThreshold >= 0
    ? roundMoney(parsedThreshold)
    : DEFAULT_VARIANCE_THRESHOLD_USD;

  const hasCounted = countedCash !== null
    && countedCash !== undefined
    && countedCash !== ''
    && Number.isFinite(Number(countedCash));

  if (!hasCounted) {
    return {
      starting_bank: bank,
      total_inflows: inflows,
      total_outflows: outflows,
      expected_closing_cash: expectedClosingCash,
      counted_cash: null,
      variance: null,
      abs_variance: null,
      variance_threshold: threshold,
      requires_reason: false,
      balanced: null,
    };
  }

  const counted = roundMoney(Number(countedCash));
  const variance = roundMoney(counted - expectedClosingCash);
  const absVariance = roundMoney(Math.abs(variance));

  return {
    starting_bank: bank,
    total_inflows: inflows,
    total_outflows: outflows,
    expected_closing_cash: expectedClosingCash,
    counted_cash: counted,
    variance,
    abs_variance: absVariance,
    variance_threshold: threshold,
    requires_reason: absVariance > threshold,
    balanced: absVariance === 0,
  };
}

/**
 * Inspect whether `(venueId, businessDate)` already has a closed day row in
 * `commander_day_closes`. Throws on database error (fail closed).
 */
export async function assertBusinessDateUnlocked(supabase, venueId, businessDate) {
  const dateKey = String(businessDate || '').trim();
  const numericVenueId = Number(venueId);
  if (!Number.isInteger(numericVenueId) || numericVenueId <= 0 || !isDateKey(dateKey)) {
    return {
      locked: false,
      closeId: null,
      closeDate: dateKey || null,
      closedAt: null,
      closedBy: null,
      closedByName: null,
      adjustmentsCount: 0,
      closeRow: null,
    };
  }

  const { data, error } = await supabase
    .from('commander_day_closes')
    .select('id, venue_id, close_date, closed_by, closed_by_name, totals, created_at')
    .eq('venue_id', numericVenueId)
    .eq('close_date', dateKey)
    .maybeSingle();

  if (error) throw error;

  if (!data || !data.id) {
    return {
      locked: false,
      closeId: null,
      closeDate: dateKey,
      closedAt: null,
      closedBy: null,
      closedByName: null,
      adjustmentsCount: 0,
      closeRow: null,
    };
  }

  const existingAdjustments = Array.isArray(data.totals?.adjustments) ? data.totals.adjustments : [];
  return {
    locked: true,
    closeId: data.id,
    closeDate: data.close_date,
    closedAt: data.created_at || null,
    closedBy: data.closed_by || null,
    closedByName: data.closed_by_name || null,
    adjustmentsCount: existingAdjustments.length,
    closeRow: data,
  };
}

/** Boolean helper: true when `(venueId, businessDate)` is locked in `commander_day_closes`. */
export async function isBusinessDateLocked(supabase, venueId, businessDate) {
  const state = await assertBusinessDateUnlocked(supabase, venueId, businessDate);
  return state.locked;
}

/** Validate a Manager Adjusting Entry payload. Returns `{ value }` or `{ error }`. */
export function validateAdjustingEntry(input = {}) {
  const body = input && typeof input === 'object' ? input : {};
  const closeDate = typeof body.close_date === 'string' ? body.close_date.trim() : '';
  if (!isDateKey(closeDate)) {
    return { error: 'A Valid Closed Business Date (YYYY-MM-DD) Is Required' };
  }

  const category = typeof body.category === 'string' ? body.category.trim().toLowerCase() : '';
  if (!ADJUSTMENT_CATEGORIES.includes(category)) {
    return { error: 'Select A Valid Adjustment Category' };
  }

  const deltaNum = Number(body.amount_delta);
  if (!Number.isFinite(deltaNum) || roundMoney(deltaNum) === 0) {
    return { error: 'Enter A Non-Zero Dollar Delta For The Adjusting Entry' };
  }
  if (Math.abs(deltaNum) > MAX_ADJUSTMENT_DELTA_USD) {
    return { error: 'Adjusting Entry Amount Exceeds Allowed Limit' };
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < MIN_ADJUSTMENT_REASON_LENGTH) {
    return { error: 'Adjusting Entry Reason Must Be At Least 10 Characters' };
  }
  if (reason.length > MAX_ADJUSTMENT_REASON_LENGTH) {
    return { error: 'Adjusting Entry Reason Must Be 1,000 Characters Or Fewer' };
  }

  return {
    value: {
      closeDate,
      category,
      amountDelta: roundMoney(deltaNum),
      reason,
    },
  };
}

export default {
  DEFAULT_VARIANCE_THRESHOLD_USD,
  MAX_VARIANCE_THRESHOLD_USD,
  MIN_ADJUSTMENT_REASON_LENGTH,
  MAX_ADJUSTMENT_REASON_LENGTH,
  MAX_ADJUSTMENT_DELTA_USD,
  ADJUSTMENT_CATEGORIES,
  resolveServerVarianceThreshold,
  isUncountedCloseAllowed,
  summarizeDayCloseAdjustments,
  readVenueAdjustmentsDelta,
  computeCageReconciliation,
  assertBusinessDateUnlocked,
  isBusinessDateLocked,
  validateAdjustingEntry,
};
