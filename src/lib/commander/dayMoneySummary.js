/**
 * The money figures of one business day (2026-12-11, round 3 lane 8).
 *
 * Moved out of GET /api/close-day (listCloses) unchanged, so the Close Day
 * summary and the accounting journal posted to QuickBooks / Xero are computed
 * by the same code from the same rows: the cage Z-report, tournament fees,
 * buy-ins, entries and events run (src/lib/commander/tournamentMoney.js), and
 * comps awarded net of reversals (src/lib/commander/compVoids.js).
 *
 * Server only. Throws the first query error, as listCloses always did.
 */
import { businessDayRange } from './businessDate';
import { buildCageZReport, openingBankForDay, readCageTransactions, readSnapshotRows, roundMoney } from './cageReport';
import { tournamentMoney, TOURNAMENT_MONEY_COLUMNS, TOURNAMENT_ENTRY_MONEY_COLUMNS } from './tournamentMoney';
import { isCompAwardReversal } from './compVoids';
import { fromCents, toVenueIdInt } from './dedicatedLedgerAdapter';
import { computePromoFundSolvency } from './promotionsLedger';
import { readVenueAdjustmentsDelta, summarizeDayCloseAdjustments } from './accountingPeriodLock';

export { readVenueAdjustmentsDelta, summarizeDayCloseAdjustments };

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

function isMissingTable(err) {
  return Boolean(err && MISSING_TABLE_CODES.has(String(err.code || '')));
}

async function readSnapshotSafe(buildQuery, { allowMissingTable = false } = {}) {
  try {
    const rows = await readSnapshotRows(buildQuery);
    return { data: rows, error: null };
  } catch (error) {
    if (allowMissingTable && isMissingTable(error)) {
      return { data: [], error: null };
    }
    return { data: null, error };
  }
}

/**
 * Computes the business-day promotions, high hands, jackpot drops/payouts, and
 * comp redemptions tie-out for Close Day and accounting exports.
 */
export async function computeDayPromotionsTieOut(
  supabase,
  venueId,
  dateKey,
  { timeZone, rolloverHour, range: precomputedRange, compRows = null, cage = null } = {}
) {
  const range = precomputedRange || businessDayRange(dateKey, timeZone, rolloverHour);
  const venueInt = toVenueIdInt(venueId);

  const [awardsRes, handsRes, jackpotLedgerRes, compRedemptionsRes, compLogRes] = await Promise.all([
    readSnapshotSafe(() => supabase
      .from('commander_promotion_awards')
      .select('id, award_type, prize_value, status, paid_at, notes')
      .eq('venue_id', venueId)
      .eq('status', 'paid')
      .gte('paid_at', range.start)
      .lt('paid_at', range.end)),
    readSnapshotSafe(() => supabase
      .from('commander_high_hands')
      .select('id, prize_amount, status, updated_at, created_at')
      .eq('venue_id', venueId)
      .eq('status', 'paid')
      .gte('updated_at', range.start)
      .lt('updated_at', range.end)),
    readSnapshotSafe(() => supabase
      .from('commander_jackpot_ledger')
      .select('id, pool_key, entry_type, amount_cents, balance_after_cents, created_at')
      .eq('venue_id', venueInt)
      .gte('created_at', range.start)
      .lt('created_at', range.end), { allowMissingTable: true }),
    readSnapshotSafe(() => supabase
      .from('commander_comp_redemptions')
      .select('id, comp_amount, cash_value, status, processed_at, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', range.start)
      .lt('created_at', range.end), { allowMissingTable: true }),
    compRows !== null
      ? Promise.resolve({ data: compRows, error: null })
      : readSnapshotSafe(() => supabase
        .from('commander_member_comp_log')
        .select('id, type, amount, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', range.start)
        .lt('created_at', range.end)),
  ]);

  for (const [label, qRes] of [
    ['promotion_awards', awardsRes],
    ['high_hands', handsRes],
    ['jackpot_ledger', jackpotLedgerRes],
    ['comp_redemptions', compRedemptionsRes],
    ['comp_log', compLogRes],
  ]) {
    if (qRes?.error) {
      console.warn(`[day-money] ${label} query error:`, qRes.error.message || qRes.error);
      throw qRes.error;
    }
  }

  const paidAwards = awardsRes.data || [];
  const paidHands = handsRes.data || [];
  const ledgerRows = jackpotLedgerRes.data || [];
  const allRedemptions = compRedemptionsRes.data || [];
  const allCompLog = compLogRes.data || [];

  const awardsPaidTotal = roundMoney(
    paidAwards.reduce((sum, a) => sum + Math.max(0, Number(a.prize_value) || 0), 0)
  );
  // High hands paid that already wrote a linked award row (notes = "High Hand ID <id>")
  // are tracked separately so total_promo_payouts never double-counts them.
  const linkedHighHandAwardTotal = roundMoney(
    paidAwards
      .filter((a) => String(a.award_type || '').toLowerCase() === 'high_hand')
      .reduce((sum, a) => sum + Math.max(0, Number(a.prize_value) || 0), 0)
  );
  const highHandsPaidTotal = roundMoney(
    paidHands.reduce((sum, h) => sum + Math.max(0, Number(h.prize_amount) || 0), 0)
  );
  const standaloneHighHandsTotal = roundMoney(Math.max(0, highHandsPaidTotal - linkedHighHandAwardTotal));

  const sumLedgerCents = (types) => roundMoney(
    fromCents(
      ledgerRows
        .filter((r) => types.includes(String(r.entry_type || '').toLowerCase()))
        .reduce((sum, r) => sum + Math.max(0, Number(r.amount_cents) || 0), 0)
    )
  );
  const jackpotDropsTotal = sumLedgerCents(['drop']);
  const jackpotSeedsTotal = sumLedgerCents(['seed', 'seed_in']);
  const jackpotPayoutsTotal = sumLedgerCents(['payout']);
  const jackpotTransfersTotal = sumLedgerCents(['transfer', 'transfer_out']);
  const jackpotNetFlow = roundMoney(jackpotDropsTotal - jackpotPayoutsTotal);

  // Bad Beat award rows linked to a jackpot payout are avoided in double-counting
  const linkedBbjAwardTotal = roundMoney(
    paidAwards
      .filter((a) => String(a.award_type || '').toLowerCase() === 'bad_beat')
      .reduce((sum, a) => sum + Math.max(0, Number(a.prize_value) || 0), 0)
  );
  const nonBbjAwardsTotal = roundMoney(Math.max(0, awardsPaidTotal - linkedBbjAwardTotal));
  const totalPromoPayouts = roundMoney(nonBbjAwardsTotal + standaloneHighHandsTotal + Math.max(jackpotPayoutsTotal, linkedBbjAwardTotal));

  const compAwards = allCompLog.filter((c) => c.type === 'award' || c.type === 'auto_hourly' || !c.type);
  const compVoids = allCompLog.filter((c) => isCompAwardReversal(c));
  const compLogRedemptions = allCompLog.filter((c) => String(c.type || '').toLowerCase() === 'redeem');
  const compsAwardedGross = roundMoney(compAwards.reduce((s, c) => s + Math.abs(Number(c.amount) || 0), 0));
  const compsVoidedTotal = roundMoney(compVoids.reduce((s, c) => s + Math.abs(Number(c.amount) || 0), 0));
  const compsAwardedNet = roundMoney(Math.max(0, compsAwardedGross - compsVoidedTotal));
  const compsRedeemedFromLog = roundMoney(compLogRedemptions.reduce((s, c) => s + Math.abs(Number(c.amount) || 0), 0));

  const validRedemptions = allRedemptions.filter((r) => !['denied', 'voided'].includes(String(r.status || '').toLowerCase()));
  const compRedemptionsTotal = roundMoney(validRedemptions.reduce((s, r) => s + Math.max(0, Number(r.comp_amount) || 0), 0));
  const compRedemptionsCashValue = roundMoney(
    validRedemptions.reduce((s, r) => s + Math.max(0, Number(r.cash_value ?? r.comp_amount) || 0), 0)
  );

  const cagePromoPayoutsTotal = roundMoney(Number(cage?.total_promo_payouts) || 0);
  const cagePromoPayoutCash = roundMoney(Number(cage?.promo_payout_cash) || 0);
  const cageTieOutVariance = roundMoney(cagePromoPayoutsTotal - totalPromoPayouts);

  return {
    awards_paid_count: paidAwards.length,
    awards_paid_total: awardsPaidTotal,
    high_hands_paid_count: paidHands.length,
    high_hands_paid_total: highHandsPaidTotal,
    jackpot_drops_total: jackpotDropsTotal,
    jackpot_seeds_total: jackpotSeedsTotal,
    jackpot_payouts_total: jackpotPayoutsTotal,
    jackpot_transfers_total: jackpotTransfersTotal,
    jackpot_net_flow: jackpotNetFlow,
    comps_awarded_gross: compsAwardedGross,
    comps_voided_total: compsVoidedTotal,
    comps_awarded_net: compsAwardedNet,
    comps_redeemed_log_total: compsRedeemedFromLog,
    comp_redemptions_count: validRedemptions.length,
    comp_redemptions_total: compRedemptionsTotal,
    comp_redemptions_cash_value: compRedemptionsCashValue,
    cage_promo_payouts_total: cagePromoPayoutsTotal,
    cage_promo_payout_cash: cagePromoPayoutCash,
    total_promo_payouts: totalPromoPayouts,
    cage_tie_out_variance: cageTieOutVariance,
    solvency: computePromoFundSolvency({
      dropsCollected: jackpotDropsTotal,
      totalPayouts: totalPromoPayouts,
      reservesHeld: Math.max(0, jackpotNetFlow),
    }),
  };
}

/**
 * @param {object} supabase  service-role client
 * @param {number} venueId
 * @param {string} dateKey   business day, YYYY-MM-DD
 * @param {{ timeZone?: string, rolloverHour?: number, includePromotions?: boolean }} ctx
 * @returns {Promise<{ room_open: boolean, cage: object, revenue: object, promotions?: object }>}
 */
export async function computeDayMoneySummary(
  supabase,
  venueId,
  dateKey,
  { timeZone, rolloverHour, includePromotions = false } = {}
) {
  const range = businessDayRange(dateKey, timeZone, rolloverHour);
  const [cashRows, tourneysTodayRes, compsRes, settingsRes, adjustmentsSummary] = await Promise.all([
    readCageTransactions(supabase, venueId, range),
    supabase
      .from('commander_tournaments')
      .select(TOURNAMENT_MONEY_COLUMNS)
      .eq('venue_id', venueId)
      .gte('scheduled_start', range.start)
      .lt('scheduled_start', range.end)
      .limit(100),
    // Every comp of the day, 500 a page (r3 sweep 2026-12-11): one .limit(2000)
    // request was cut to 1,000 rows by PostgREST, so Close Day and posted
    // accounting journals silently undercounted Comps Awarded on a busy day.
    readSnapshotRows(() => supabase
      .from('commander_member_comp_log')
      .select('id, type, amount, created_at')
      .eq('venue_id', venueId)
      .gte('created_at', range.start)
      .lt('created_at', range.end))
      .then((rows) => ({ data: rows, error: null }), (error) => ({ data: null, error })),
    supabase
      .from('commander_venue_settings')
      .select('room_open, desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle(),
    readVenueAdjustmentsDelta(supabase, venueId, dateKey, dateKey),
  ]);

  for (const [label, qRes] of [
    ['tournaments', tourneysTodayRes],
    ['comps', compsRes],
    ['settings', settingsRes],
  ]) {
    if (qRes?.error) {
      console.warn(`[day-money] ${label} query error:`, qRes.error.message || qRes.error);
      throw qRes.error;
    }
  }

  const openingBank = openingBankForDay(settingsRes.data, dateKey);
  const cage = buildCageZReport(cashRows, openingBank ?? 0);
  cage.opening_bank_recorded = openingBank !== null;

  // One shared rule for tournament money (src/lib/commander/tournamentMoney.js)
  // so Close Day, every report and the posted journal give the same figure.
  const todayTourneys = tourneysTodayRes.data || [];
  let tournamentFees = 0;
  let tournamentBuyins = 0;
  let tournamentEntries = 0;
  let tournamentsRun = 0;
  if (todayTourneys.length > 0) {
    const tIds = todayTourneys.map((t) => t.id);
    // Every entry of the day's events, 100 tournament ids and 500 rows a page
    // (r3 sweep; was one .limit(5000) request that PostgREST cut to 1,000 rows).
    const entries = [];
    for (let i = 0; i < tIds.length; i += 100) {
      const chunk = tIds.slice(i, i + 100);
      const chunkRows = await readSnapshotRows(() => supabase
        .from('commander_tournament_entries')
        .select(TOURNAMENT_ENTRY_MONEY_COLUMNS)
        .in('tournament_id', chunk));
      entries.push(...chunkRows);
    }
    const tm = tournamentMoney(todayTourneys, entries);
    tournamentEntries = tm.entries;
    tournamentBuyins = tm.prize_pools;
    tournamentFees = tm.fees;
    tournamentsRun = tm.events_run;
  }

  const compRows = compsRes.data || [];
  const compAwards = compRows.filter((c) => c.type === 'award' || c.type === 'auto_hourly' || !c.type);
  const compVoids = compRows.filter((c) => isCompAwardReversal(c));
  const compsAwarded = roundMoney(
    Math.max(
      0,
      compAwards.reduce((s, c) => s + Math.abs(Number(c.amount) || 0), 0) -
      compVoids.reduce((s, c) => s + Math.abs(Number(c.amount) || 0), 0)
    )
  );

  const totalRevenue = roundMoney(cage.total_time_sales + cage.total_memberships + tournamentFees);
  const adjustmentsNetDelta = adjustmentsSummary?.adjustments_net_delta || 0;
  const adjustedTotalRevenue = roundMoney(totalRevenue + adjustmentsNetDelta);

  const baseSummary = {
    room_open: settingsRes.data?.room_open ?? false,
    cage,
    revenue: {
      time_revenue: cage.total_time_sales,
      membership_revenue: cage.total_memberships,
      tournament_fees: roundMoney(tournamentFees),
      tournament_buyins: roundMoney(tournamentBuyins),
      tournament_entries: tournamentEntries,
      tournaments_run: tournamentsRun,
      comps_awarded: compsAwarded,
      total_revenue: totalRevenue,
      ...(adjustmentsNetDelta !== 0 || (adjustmentsSummary?.adjustments_count || 0) > 0
        ? {
            adjustments_net_delta: adjustmentsNetDelta,
            adjusted_total_revenue: adjustedTotalRevenue,
          }
        : {}),
    },
    ...(adjustmentsNetDelta !== 0 || (adjustmentsSummary?.adjustments_count || 0) > 0
      ? {
          adjustments_net_delta: adjustmentsNetDelta,
          manager_adjustments: adjustmentsSummary,
        }
      : {}),
  };

  if (includePromotions) {
    baseSummary.promotions = await computeDayPromotionsTieOut(supabase, venueId, dateKey, {
      timeZone,
      rolloverHour,
      range,
      compRows,
      cage,
    });
  }

  return baseSummary;
}

export default { computeDayMoneySummary, computeDayPromotionsTieOut, readVenueAdjustmentsDelta, summarizeDayCloseAdjustments };
