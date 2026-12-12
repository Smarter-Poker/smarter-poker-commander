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
import { readVenueAdjustmentsDelta, summarizeDayCloseAdjustments } from './accountingPeriodLock';

export { readVenueAdjustmentsDelta, summarizeDayCloseAdjustments };

/**
 * @param {object} supabase  service-role client
 * @param {number} venueId
 * @param {string} dateKey   business day, YYYY-MM-DD
 * @param {{ timeZone?: string, rolloverHour?: number }} ctx
 * @returns {Promise<{ room_open: boolean, cage: object, revenue: object }>}
 */
export async function computeDayMoneySummary(supabase, venueId, dateKey, { timeZone, rolloverHour } = {}) {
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

  return {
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
}

export default { computeDayMoneySummary, readVenueAdjustmentsDelta, summarizeDayCloseAdjustments };
