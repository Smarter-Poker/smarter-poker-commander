// @ts-check
/**
 * Revenue Report API
 * GET /api/commander/reports/revenue?venue_id=X&range=today|week|month|quarter|custom&start=&end=
 * Returns revenue breakdown: time charges, memberships, tournament fees/add-ons, payment split, comps
 */
// Auth: STAFF (guardManager) - venue manager or owner revenue report
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { normalizeCashTxPaymentMethod } from '../../../src/lib/commander/paymentMethods';
import { businessDateKey, businessDayRange, isDateKey, reportRangeStartISO } from '../../../src/lib/commander/businessDate';
import { tournamentMoney, TOURNAMENT_ENTRY_MONEY_COLUMNS } from '../../../src/lib/commander/tournamentMoney';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { isCompAwardReversal } from '../../../src/lib/commander/compVoids';
import { readVenueAdjustmentsDelta } from '../../../src/lib/commander/accountingPeriodLock';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { computeLeagueEscrowReconciliation, loadVenueLeagueEscrowSummary } from '../../../src/lib/commander/leagueEscrow';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/revenue');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

function parseSafeIsoBound(raw, timeZone, bound, rolloverHour = 0) {
  if (!raw) return null;
  if (isDateKey(String(raw))) {
    const r = businessDayRange(String(raw), timeZone, rolloverHour);
    return r ? r[bound] : null;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return undefined; // explicitly invalid
  return d.toISOString();
}

const RANGES = ['today', 'week', 'month', 'quarter', 'custom'];

/**
 * The report window, or null when the request does not describe one. A preset
 * window ends at the close of the current business day, not at the request
 * instant: ending at "now" left out tonight's tournament although its entries
 * were already sold, so "Today" here disagreed with the Daily Summary.
 */
export function getDateRange(range, customStart, customEnd, timeZone, rolloverHour = 0, now = new Date()) {
  if (!RANGES.includes(range)) return null;
  if (range === 'custom') {
    const parsedStart = customStart ? parseSafeIsoBound(customStart, timeZone, 'start', rolloverHour) : reportRangeStartISO('month', timeZone, now, rolloverHour);
    const parsedEnd = customEnd ? parseSafeIsoBound(customEnd, timeZone, 'end', rolloverHour) : now.toISOString();
    if (parsedStart === undefined || parsedEnd === undefined || !parsedStart || !parsedEnd) return null;
    if (new Date(parsedStart).getTime() > new Date(parsedEnd).getTime()) return null;
    return { start: parsedStart, end: parsedEnd };
  }
  const todayRange = businessDayRange(businessDateKey(now, timeZone, rolloverHour), timeZone, rolloverHour);
  if (!todayRange) return null;
  return { start: reportRangeStartISO(range, timeZone, now, rolloverHour), end: todayRange.end };
}

/**
 * Days of the chart that carry money. A free tournament used to add a row of
 * $0.00 for its day, so a 30-day report read "1 Days" over an empty bar.
 */
export function buildDailyChart({ timeByDay = {}, membershipByDay = {}, tourneyFeesByDay = {}, compByDay = {}, adjustmentsByDay = {} } = {}) {
  const allDays = new Set([
    ...Object.keys(timeByDay),
    ...Object.keys(membershipByDay),
    ...Object.keys(tourneyFeesByDay),
    ...Object.keys(compByDay),
    ...Object.keys(adjustmentsByDay),
  ]);
  return [...allDays].sort().map((day) => {
    const tr = timeByDay[day] || 0;
    const mr = membershipByDay[day] || 0;
    const tf = tourneyFeesByDay[day] || 0;
    const cc = compByDay[day] || 0;
    const adj = adjustmentsByDay[day] || 0;
    const total = roundMoney(tr + mr + tf);
    const adjustedTotal = roundMoney(total + adj);
    return {
      date: day,
      time_revenue: tr,
      membership_revenue: mr,
      tournament_fees: tf,
      comps_cost: cc,
      total_revenue: total,
      net_revenue: roundMoney(total - cc),
      adjustments_net_delta: adj,
      adjusted_total_revenue: adjustedTotal,
      adjusted_net_revenue: roundMoney(adjustedTotal - cc),
    };
  }).filter((d) => d.total_revenue !== 0 || d.comps_cost !== 0 || d.adjustments_net_delta !== 0);
}

/**
 * @param {() => any} buildQuery
 * @returns {Promise<Array<Record<string, any>>>}
 */
async function readSnapshotRows(buildQuery) {
  const out = await readAllPages(buildQuery);
  return Array.isArray(out?.rows) ? out.rows : [];
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const { start: customStart, end: customEnd } = req.query;
    const range = typeof req.query.range === 'string' && req.query.range ? req.query.range : 'month';
    const venueId = req.query.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Revenue Report')) return;

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
    const dateRange = getDateRange(range, customStart, customEnd, timeZone, rolloverHour);
    if (!dateRange) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }
    const start = dateRange.start || new Date(0).toISOString();
    const end = dateRange.end || new Date().toISOString();
    const startDateKey = businessDateKey(new Date(start), timeZone, rolloverHour) || '1970-01-01';
    const endDateKey = businessDateKey(new Date(Math.max(new Date(start).getTime(), new Date(end).getTime() - 1)), timeZone, rolloverHour) || startDateKey;

    // 1. Cashier revenue transactions: time_purchase + membership (exclude voided)
    // Cash, sessions and comps are read page by page via readAllPages to the last row.
    const [cashRows, sessionRows, tournamentsRes, compRows, adjustmentsSummary] = await Promise.all([
      readSnapshotRows(() => getSupabase()
        .from('commander_cash_transactions')
        .select('id, type, amount, payment_method, created_at, voided_at')
        .eq('venue_id', venueId)
        .in('type', ['time_purchase', 'membership'])
        .gte('created_at', start)
        .lt('created_at', end)),
      readSnapshotRows(() => getSupabase()
        .from('commander_table_sessions')
        .select('id, time_allocated_minutes, time_added_minutes, duration_minutes, started_at, ended_at, status')
        .eq('venue_id', venueId)
        .gte('started_at', start)
        .lt('started_at', end)),
      readSnapshotRows(() => getSupabase()
        .from('commander_tournaments')
        .select('id, name, buyin_amount, buyin_fee, rebuy_amount, addon_amount, status, scheduled_start, actual_start')
        .eq('venue_id', venueId)
        .gte('scheduled_start', start)
        .lt('scheduled_start', end))
        .then((rows) => ({ data: rows, error: null }), (error) => ({ data: null, error })),
      readSnapshotRows(() => getSupabase()
        .from('commander_member_comp_log')
        .select('id, type, amount, comp_category, created_at, notes')
        .eq('venue_id', venueId)
        .gte('created_at', start)
        .lt('created_at', end)),
      readVenueAdjustmentsDelta(getSupabase(), venueId, startDateKey, endDateKey),
    ]);

    if (tournamentsRes.error) throw tournamentsRes.error;

    const activePayments = cashRows.filter((t) => !t.voided_at);
    const timePayments = activePayments.filter((t) => t.type === 'time_purchase');
    const membershipPayments = activePayments.filter((t) => t.type === 'membership');

    const timeRevenue = roundMoney(timePayments.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0));
    const membershipRevenue = roundMoney(membershipPayments.reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0));

    // Payment method split across active room revenue transactions
    const paymentSplit = {};
    activePayments.forEach((t) => {
      const method = normalizeCashTxPaymentMethod(t.payment_method);
      paymentSplit[method] = roundMoney((paymentSplit[method] || 0) + (parseFloat(t.amount) || 0));
    });

    const timeSessions = sessionRows;
    const timeSessionCount = timeSessions.length;
    // Billed minutes: a stopped session records its billable duration; an
    // open-clock session has no allocation, so counting only prepaid minutes
    // reported 0 for every pay-as-you-go session.
    const totalMinutes = timeSessions.reduce((sum, s) => {
      const billed = Number(s.duration_minutes);
      if (Number.isFinite(billed) && billed > 0) return sum + billed;
      return sum + (Number(s.time_allocated_minutes) || 0) + (Number(s.time_added_minutes) || 0);
    }, 0);

    const timeByDay = {};
    timePayments.forEach((t) => {
      const day = t.created_at ? businessDateKey(new Date(t.created_at), timeZone, rolloverHour) : null;
      if (day) timeByDay[day] = roundMoney((timeByDay[day] || 0) + (parseFloat(t.amount) || 0));
    });

    const membershipByDay = {};
    membershipPayments.forEach((t) => {
      const day = t.created_at ? businessDateKey(new Date(t.created_at), timeZone, rolloverHour) : null;
      if (day) membershipByDay[day] = roundMoney((membershipByDay[day] || 0) + (parseFloat(t.amount) || 0));
    });

    // 2. Tournament revenue — single batch query on entries (no N+1!)
    const tournaments = tournamentsRes.data || [];
    const tournamentIds = tournaments.map((t) => t.id).filter(Boolean);
    let allEntries = [];
    if (tournamentIds.length > 0) {
      for (let i = 0; i < tournamentIds.length; i += 100) {
        const chunk = tournamentIds.slice(i, i + 100);
        allEntries.push(...await readSnapshotRows(() => getSupabase()
          .from('commander_tournament_entries')
          .select(TOURNAMENT_ENTRY_MONEY_COLUMNS)
          .in('tournament_id', chunk)));
      }
    }

    // One shared rule for tournament money (src/lib/commander/tournamentMoney.js)
    // so this report, the summaries and Close Day agree for the same day.
    const tm = tournamentMoney(tournaments, allEntries);
    const tournamentFees = tm.fees;
    const tournamentBuyins = tm.prize_pools;
    const tournamentEntryCount = tm.entries;
    const tournamentRebuyCount = tm.rebuys;
    const tournamentAddonCount = tm.addons;
    const tourneyFeesByDay = {};

    const tournamentRows = tournaments.filter((t) => tm.perEvent.has(String(t.id))).map((t) => {
      const ev = tm.perEvent.get(String(t.id));
      const count = ev.entries;
      const rebuys = ev.rebuys;
      const addons = ev.addons;
      const buyinAmt = Number(t.buyin_amount) || 0;
      const feeAmt = Number(t.buyin_fee) || 0;
      const tPrizePool = ev.prize_pool;
      const tFees = ev.fees;

      const tStamp = t.scheduled_start || t.actual_start;
      const day = tStamp ? businessDateKey(new Date(tStamp), timeZone, rolloverHour) : null;
      if (day && tFees !== 0) {
        tourneyFeesByDay[day] = roundMoney((tourneyFeesByDay[day] || 0) + tFees);
      }

      return {
        id: t.id,
        name: t.name,
        buyin: buyinAmt,
        fee: feeAmt,
        entries: count,
        rebuys,
        addons,
        fees_collected: tFees,
        prize_pool: tPrizePool,
        status: t.status,
        scheduled_start: t.scheduled_start,
      };
    });

    // 3. Comp costs
    const compTxns = compRows;
    const compAwards = compTxns.filter((c) => c.type === 'award' || c.type === 'auto_hourly' || !c.type);
    const compVoids = compTxns.filter((c) => isCompAwardReversal(c));
    const compsIssued = roundMoney(compAwards.reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0));
    const compsVoided = roundMoney(compVoids.reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0));
    const compsNet = roundMoney(Math.max(0, compsIssued - compsVoided));
    const compsAutoHourly = roundMoney(
      compAwards.filter((c) => c.type === 'auto_hourly').reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0)
    );
    const compsManual = roundMoney(
      compAwards.filter((c) => c.type !== 'auto_hourly').reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0)
    );

    const compsByCategory = {};
    compAwards.forEach((c) => {
      const cat = c.comp_category || 'cash_bonus';
      compsByCategory[cat] = roundMoney((compsByCategory[cat] || 0) + Math.abs(parseFloat(c.amount) || 0));
    });
    compVoids.forEach((c) => {
      const cat = c.comp_category || 'cash_bonus';
      compsByCategory[cat] = roundMoney(Math.max(0, (compsByCategory[cat] || 0) - Math.abs(parseFloat(c.amount) || 0)));
    });

    const compByDay = {};
    compAwards.forEach((c) => {
      const day = c.created_at ? businessDateKey(new Date(c.created_at), timeZone, rolloverHour) : null;
      if (day) compByDay[day] = roundMoney((compByDay[day] || 0) + Math.abs(parseFloat(c.amount) || 0));
    });
    compVoids.forEach((c) => {
      const day = c.created_at ? businessDateKey(new Date(c.created_at), timeZone, rolloverHour) : null;
      if (day) compByDay[day] = roundMoney(Math.max(0, (compByDay[day] || 0) - Math.abs(parseFloat(c.amount) || 0)));
    });

    // 4. Venue-timezone daily revenue chart (incorporating manager adjusting entries per business date)
    const adjustmentsByDay = {};
    for (const [dayKey, info] of Object.entries(adjustmentsSummary?.by_date || {})) {
      if (info && info.net_delta) adjustmentsByDay[dayKey] = info.net_delta;
    }
    const dailyData = buildDailyChart({ timeByDay, membershipByDay, tourneyFeesByDay, compByDay, adjustmentsByDay });

    const totalRevenue = roundMoney(timeRevenue + membershipRevenue + tournamentFees);
    const adjustmentsNetDelta = adjustmentsSummary?.adjustments_net_delta || 0;
    const adjustedTotalRevenue = roundMoney(totalRevenue + adjustmentsNetDelta);

    let leagueEscrow = null;
    try {
      leagueEscrow = await loadVenueLeagueEscrowSummary(getSupabase(), venueId, { sinceIso: start, untilIso: end });
    } catch (escrowErr) {
      console.warn('[reports/revenue] league escrow summary unavailable:', escrowErr?.message || escrowErr);
      const fallback = computeLeagueEscrowReconciliation();
      leagueEscrow = { ...fallback, period_filtered: true, cumulative: fallback };
    }

    return res.status(200).json({
      success: true,
      data: {
        range: { start, end, label: range, timezone: timeZone },
        totals: {
          total_revenue: totalRevenue,
          adjustments_net_delta: adjustmentsNetDelta,
          adjustments_count: adjustmentsSummary?.adjustments_count || 0,
          adjusted_total_revenue: adjustedTotalRevenue,
          time_revenue: timeRevenue,
          membership_revenue: membershipRevenue,
          tournament_fees: tournamentFees,
          tournament_prize_pools: tournamentBuyins,
          comps_issued: compsIssued,
          comps_voided: compsVoided,
          comps_net: compsNet,
          net_after_comps: roundMoney(totalRevenue - compsNet),
          adjusted_net_after_comps: roundMoney(adjustedTotalRevenue - compsNet),
        },
        manager_adjustments: adjustmentsSummary,
        payment_split: paymentSplit,
        memberships: {
          count: membershipPayments.length,
          revenue: membershipRevenue,
          avg_per_sale: membershipPayments.length > 0 ? roundMoney(membershipRevenue / membershipPayments.length) : 0,
        },
        time_billing: {
          sessions: timeSessionCount,
          payments_count: timePayments.length,
          total_minutes: totalMinutes,
          revenue: timeRevenue,
          avg_per_session: timeSessionCount > 0 ? roundMoney(timeRevenue / timeSessionCount) : 0,
        },
        tournaments: {
          // Cancelled events carry no money and are not listed below, so they
          // are not counted here either (the card read "3 Events" over 2 rows).
          count: tm.events,
          events_run: tm.events_run,
          entries: tournamentEntryCount,
          rebuys: tournamentRebuyCount,
          addons: tournamentAddonCount,
          fees: tournamentFees,
          prize_pools: tournamentBuyins,
          tournaments: tournamentRows,
        },
        comps: {
          issued: compsIssued,
          voided: compsVoided,
          net: compsNet,
          auto_hourly: compsAutoHourly,
          manual: compsManual,
          count: compAwards.length,
          void_count: compVoids.length,
          by_category: compsByCategory,
        },
        daily_chart: dailyData,
        league_escrow: leagueEscrow,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/revenue:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
