/**
 * Owner Board Packet API
 * GET /api/commander/reports/board-packet?venue_id=X&range=today|week|month|quarter|custom&start=&end=&format=json|html
 *
 * Generates a complete branded printable HTML/PDF Owner Board Packet combining:
 *   1. Executive Period Summary (with previous equal period comparison)
 *   2. Revenue Breakdown, Payment Split & Comp-to-Revenue Ratio
 *   3. Table Utilization & Top Tables
 *   4. Waitlist Metrics
 *   5. Tax (W-2G) & Title 31 (CTR) Compliance Status
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { periodInstants, presetPeriodKeys, previousEqualPeriod } from '../../../src/lib/commander/periodComparison';
import { computePeriodMetrics, gamesAsTableIntervals, mergeIntervalsMs } from '../../../src/lib/commander/periodMetrics';
import { normalizeCashTxPaymentMethod } from '../../../src/lib/commander/paymentMethods';
import { isCompAwardReversal } from '../../../src/lib/commander/compVoids';
import { computeCompToRevenueRatio } from '../../../src/lib/commander/churnOutreach';
import { buildOwnerBoardPacketHtml } from '../../../src/lib/commander/ownerBoardPacket';

const ROW_CAP = 50000;
const ALLOWED_RANGES = new Set(['today', 'week', 'month', 'quarter', 'custom']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/board-packet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round1(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

function resolvePeriodKeys(range, customStart, customEnd, timeZone, rolloverHour, now = new Date()) {
  if (!ALLOWED_RANGES.has(range)) return null;
  const todayKey = businessDateKey(now, timeZone, rolloverHour);
  if (!isDateKey(todayKey)) return null;

  if (range === 'custom') {
    if (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd) return null;
    return { startKey: customStart, endKey: customEnd, todayKey };
  }
  const preset = presetPeriodKeys(range, todayKey);
  return preset ? { startKey: preset.startKey, endKey: preset.endKey, todayKey } : null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    const venueId = Number(req.query?.venue_id || staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Owner Board Packet')) return;

    const range = typeof req.query?.range === 'string' && req.query.range.trim()
      ? req.query.range.trim().toLowerCase()
      : 'week';
    const customStart = typeof req.query?.start === 'string' ? req.query.start.trim() : '';
    const customEnd = typeof req.query?.end === 'string' ? req.query.end.trim() : '';

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const now = new Date();
    const keys = resolvePeriodKeys(range, customStart, customEnd, timeZone, rolloverHour, now);
    if (!keys) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const currentWin = periodInstants(keys.startKey, keys.endKey, timeZone, rolloverHour);
    const prevKeys = previousEqualPeriod(keys.startKey, keys.endKey);
    const prevWin = prevKeys ? periodInstants(prevKeys.startKey, prevKeys.endKey, timeZone, rolloverHour) : null;
    if (!currentWin || !prevWin) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const [
      venueRes,
      currentMetrics,
      prevMetrics,
      cashRead,
      compRead,
      tablesRes,
      sessionsRead,
      gamesRead,
      waitlistRead,
      taxRead,
      ctrRead,
    ] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, city, state, timezone')
        .eq('id', venueId)
        .maybeSingle(),
      computePeriodMetrics(supabase, venueId, currentWin.start, currentWin.endInclusive),
      computePeriodMetrics(supabase, venueId, prevWin.start, prevWin.endInclusive),
      readAllPages(
        () => supabase
          .from('commander_cash_transactions')
          .select('id, type, amount, payment_method, voided_at, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', currentWin.start)
          .lt('created_at', currentWin.end),
        { maxRows: ROW_CAP }
      ),
      readAllPages(
        () => supabase
          .from('commander_member_comp_log')
          .select('id, type, amount, comp_category, created_at, notes')
          .eq('venue_id', venueId)
          .gte('created_at', currentWin.start)
          .lt('created_at', currentWin.end),
        { maxRows: ROW_CAP }
      ),
      supabase
        .from('commander_tables')
        .select('id, table_number, table_name, max_seats, status')
        .eq('venue_id', venueId)
        .limit(1000),
      readAllPages(
        () => supabase
          .from('commander_table_sessions')
          .select('id, table_number, started_at, ended_at, total_charge, amount_paid')
          .eq('venue_id', venueId)
          .lte('started_at', currentWin.endInclusive)
          .or(`ended_at.is.null,ended_at.gte.${currentWin.start}`),
        { maxRows: ROW_CAP }
      ),
      readAllPages(
        () => supabase
          .from('commander_games')
          .select('id, table_id, status, started_at, created_at, closed_at')
          .eq('venue_id', venueId)
          .lte('created_at', currentWin.endInclusive)
          .or(`closed_at.is.null,closed_at.gte.${currentWin.start}`),
        { maxRows: ROW_CAP }
      ),
      readAllPages(
        () => supabase
          .from('commander_waitlist')
          .select('id, status, created_at, last_called_at, seated_at')
          .eq('venue_id', venueId)
          .gte('created_at', currentWin.start)
          .lt('created_at', currentWin.end),
        { maxRows: ROW_CAP }
      ),
      readAllPages(
        () => supabase
          .from('commander_tax_events')
          .select('id, event_date, net_amount, withholding_amount, w2g_generated')
          .eq('venue_id', venueId)
          .gte('event_date', keys.startKey)
          .lte('event_date', keys.endKey),
        { maxRows: ROW_CAP }
      ),
      readAllPages(
        () => supabase
          .from('commander_ctr_filings')
          .select('id, business_date, due_date, filed_at')
          .eq('venue_id', venueId)
          .gte('business_date', keys.startKey)
          .lte('business_date', keys.endKey),
        { maxRows: ROW_CAP }
      ),
    ]);

    if (venueRes.error) {
      console.warn('[reports/board-packet] Venue lookup failed:', venueRes.error.message);
      throw venueRes.error;
    }
    if (tablesRes.error) {
      console.warn('[reports/board-packet] Tables lookup failed:', tablesRes.error.message);
      throw tablesRes.error;
    }

    const venue = venueRes.data || { id: venueId, name: staff.venue_name || `Venue #${venueId}`, city: '', state: '', timezone: timeZone };

    // Revenue & Payment split
    const activeCash = (cashRead.rows || []).filter((t) => !t.voided_at && t.type !== 'void');
    const paymentSplit = {};
    let cashBuyins = 0;
    for (const tx of activeCash) {
      const amt = parseFloat(tx.amount) || 0;
      if (tx.type === 'time_purchase' || tx.type === 'membership') {
        const method = normalizeCashTxPaymentMethod(tx.payment_method);
        paymentSplit[method] = roundMoney((paymentSplit[method] || 0) + amt);
      } else if (tx.type === 'buy_in' || tx.type === 'add_on') {
        cashBuyins += amt;
      }
    }

    const compRows = compRead.rows || [];
    const compAwards = compRows.filter((c) => c.type === 'award' || c.type === 'auto_hourly' || !c.type);
    const compVoids = compRows.filter((c) => isCompAwardReversal(c));
    const compsIssued = roundMoney(compAwards.reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0));
    const compsVoided = roundMoney(compVoids.reduce((s, c) => s + Math.abs(parseFloat(c.amount) || 0), 0));
    const compsNet = roundMoney(Math.max(0, compsIssued - compsVoided));

    const revBreakdown = currentMetrics.revenue_breakdown || {};
    const totalRevenue = roundMoney(currentMetrics.revenue);
    const compRatio = computeCompToRevenueRatio({
      compsIssued: compsNet,
      cashBuyins: 0,
      timeRevenue: Number(revBreakdown.time_revenue) || 0,
      tournamentFees: Number(revBreakdown.tournament_fees) || 0,
    });

    // Table utilization per-table breakdown
    const tables = Array.isArray(tablesRes.data) ? tablesRes.data : [];
    const windowStartMs = new Date(currentWin.start).getTime();
    const windowEndMs = Math.min(now.getTime(), new Date(currentWin.endInclusive).getTime());
    const tableMap = new Map();
    for (const t of tables) {
      tableMap.set(String(t.table_number), {
        table_number: t.table_number,
        table_name: t.table_name || `Table ${t.table_number}`,
        max_seats: Number(t.max_seats) || 9,
        intervals: [],
        seatMs: 0,
        session_count: 0,
        revenue: 0,
      });
    }

    for (const s of sessionsRead.rows || []) {
      const tKey = String(s.table_number ?? '');
      if (!tKey) continue;
      if (!tableMap.has(tKey)) {
        tableMap.set(tKey, {
          table_number: s.table_number,
          table_name: `Table ${s.table_number}`,
          max_seats: 9,
          intervals: [],
          seatMs: 0,
          session_count: 0,
          revenue: 0,
        });
      }
      const entry = tableMap.get(tKey);
      entry.session_count += 1;
      entry.revenue = roundMoney(entry.revenue + (Number(s.amount_paid ?? s.total_charge ?? 0) || 0));
      if (s.started_at) {
        const sMs = Math.max(windowStartMs, new Date(s.started_at).getTime());
        const eMs = Math.min(s.ended_at ? new Date(s.ended_at).getTime() : windowEndMs, windowEndMs);
        if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) {
          entry.intervals.push([sMs, eMs]);
          entry.seatMs += eMs - sMs;
        }
      }
    }

    for (const iv of gamesAsTableIntervals(gamesRead.rows || [], tables, windowStartMs, windowEndMs)) {
      const tKey = String(iv.table_number);
      if (tableMap.has(tKey)) {
        tableMap.get(tKey).intervals.push([new Date(iv.started_at).getTime(), new Date(iv.ended_at).getTime()]);
      }
    }

    const windowSpanHours = Math.max(1, (windowEndMs - windowStartMs) / 3600000);
    const perTable = [...tableMap.values()].map((entry) => {
      const mergedHrs = round1(mergeIntervalsMs(entry.intervals) / 3600000);
      const seatHrs = round1(entry.seatMs / 3600000);
      const occ = mergedHrs > 0 && entry.max_seats > 0
        ? Math.min(100, round1((seatHrs / (mergedHrs * entry.max_seats)) * 100))
        : 0;
      const uptime = Math.min(100, round1((mergedHrs / windowSpanHours) * 100));
      return {
        table_number: entry.table_number,
        table_name: entry.table_name,
        total_hours: mergedHrs,
        seat_hours: seatHrs,
        seat_occupancy_percent: occ,
        uptime_percent: uptime,
        session_count: entry.session_count,
        revenue_per_table_hour: mergedHrs > 0 ? roundMoney(entry.revenue / mergedHrs) : 0,
      };
    }).sort((a, b) => b.total_hours - a.total_hours);

    const activeTables = tables.filter((t) => String(t.status || '').toLowerCase() === 'in_use').length;
    const totalTableHours = round1(perTable.reduce((s, t) => s + t.total_hours, 0));
    const totalSeatHours = round1(perTable.reduce((s, t) => s + t.seat_hours, 0));
    const avgOcc = perTable.filter((t) => t.total_hours > 0).length > 0
      ? round1(perTable.filter((t) => t.total_hours > 0).reduce((s, t) => s + t.seat_occupancy_percent, 0) / perTable.filter((t) => t.total_hours > 0).length)
      : 0;
    const avgUptime = perTable.length > 0
      ? round1(perTable.reduce((s, t) => s + t.uptime_percent, 0) / perTable.length)
      : 0;

    // Waitlist funnel
    const wlRows = waitlistRead.rows || [];
    const wlSeated = wlRows.filter((w) => w.status === 'seated');
    const wlNoShows = wlRows.filter((w) => w.status === 'no_show' || w.status === 'passed');
    const wlRemoved = wlRows.filter((w) => w.status === 'removed' || w.status === 'cancelled');
    const wlResolved = wlSeated.length + wlNoShows.length + wlRemoved.length;
    const waits = [];
    const responses = [];
    for (const w of wlRows) {
      const target = w.seated_at || w.last_called_at;
      if (target && w.created_at) {
        const mins = (new Date(target).getTime() - new Date(w.created_at).getTime()) / 60000;
        if (Number.isFinite(mins) && mins >= 0) waits.push(mins);
      }
      if (w.status === 'seated' && w.last_called_at && w.seated_at) {
        const rMins = (new Date(w.seated_at).getTime() - new Date(w.last_called_at).getTime()) / 60000;
        if (Number.isFinite(rMins) && rMins >= 0) responses.push(rMins);
      }
    }
    waits.sort((a, b) => a - b);
    const avgWait = waits.length > 0 ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : 0;
    const medIdx = (waits.length - 1) / 2;
    const medWait = waits.length > 0
      ? Math.round((waits[Math.floor(medIdx)] + waits[Math.ceil(medIdx)]) / 2)
      : 0;
    const maxWait = waits.length > 0 ? Math.round(waits[waits.length - 1]) : 0;
    const avgResp = responses.length > 0
      ? round1(responses.reduce((a, b) => a + b, 0) / responses.length)
      : 0;

    // Tax & Title 31 Compliance
    const taxRows = taxRead.rows || [];
    const w2gGenerated = taxRows.filter((t) => Boolean(t.w2g_generated)).length;
    const w2gPending = taxRows.length - w2gGenerated;
    const w2gNetTotal = roundMoney(taxRows.reduce((s, t) => s + (Number(t.net_amount) || 0), 0));
    const w2gWithholdingTotal = roundMoney(taxRows.reduce((s, t) => s + (Number(t.withholding_amount) || 0), 0));

    const ctrRows = ctrRead.rows || [];
    const ctrFiledCount = ctrRows.filter((c) => Boolean(c.filed_at)).length;
    const ctrOpenCount = ctrRows.length - ctrFiledCount;
    const ctrOverdueCount = ctrRows.filter((c) => !c.filed_at && c.due_date && c.due_date < keys.todayKey).length;

    const packetData = {
      generated_at: now.toISOString(),
      venue: {
        id: venueId,
        name: venue.name || `Venue #${venueId}`,
        city: venue.city || '',
        state: venue.state || '',
        timezone: timeZone,
      },
      period: {
        label: range,
        start_key: keys.startKey,
        end_key: keys.endKey,
        timezone: timeZone,
        rollover_hour: rolloverHour,
      },
      daily_summary: {
        total_players: currentMetrics.total_players,
        cash_players: currentMetrics.cash_players,
        tournament_entries: currentMetrics.tournament_entries,
        tournaments_run: currentMetrics.tournaments_run,
        table_hours: currentMetrics.table_hours,
        seat_hours: currentMetrics.seat_hours,
        revenue: totalRevenue,
      },
      previous_summary: {
        total_players: prevMetrics.total_players,
        cash_players: prevMetrics.cash_players,
        tournament_entries: prevMetrics.tournament_entries,
        tournaments_run: prevMetrics.tournaments_run,
        table_hours: prevMetrics.table_hours,
        seat_hours: prevMetrics.seat_hours,
        revenue: prevMetrics.revenue,
      },
      revenue: {
        total_revenue: totalRevenue,
        time_revenue: roundMoney(revBreakdown.time_revenue),
        membership_revenue: roundMoney(revBreakdown.membership_revenue),
        tournament_fees: roundMoney(revBreakdown.tournament_fees),
        tournament_prize_pools: roundMoney(revBreakdown.tournament_prize_pools),
        cash_buyins: roundMoney(cashBuyins),
        comps_issued: compsIssued,
        comps_voided: compsVoided,
        comps_net: compsNet,
        net_after_comps: roundMoney(totalRevenue - compsNet),
        comp_to_revenue_pct: compRatio.comp_to_revenue_pct,
        comp_roi_status: compRatio.status,
        payment_split: paymentSplit,
      },
      table_utilization: {
        total_tables: tables.length,
        active_tables: activeTables,
        total_table_hours: totalTableHours || currentMetrics.table_hours,
        total_seat_hours: totalSeatHours || currentMetrics.seat_hours,
        avg_seat_occupancy_percent: avgOcc,
        avg_uptime_percent: avgUptime,
        revenue_per_table_hour: (totalTableHours || currentMetrics.table_hours) > 0
          ? roundMoney(totalRevenue / (totalTableHours || currentMetrics.table_hours))
          : 0,
        top_tables: perTable.slice(0, 10),
      },
      waitlist: {
        total_entries: wlRows.length,
        seated: wlSeated.length,
        no_shows: wlNoShows.length,
        removed: wlRemoved.length,
        resolved_entries: wlResolved,
        conversion_rate: wlResolved > 0 ? Math.round((wlSeated.length / wlResolved) * 100) : 0,
        abandonment_rate: wlResolved > 0 ? Math.round(((wlNoShows.length + wlRemoved.length) / wlResolved) * 100) : 0,
        no_show_rate: wlResolved > 0 ? Math.round((wlNoShows.length / wlResolved) * 100) : 0,
        avg_wait_minutes: avgWait,
        median_wait_minutes: medWait,
        max_wait_minutes: maxWait,
        avg_call_to_seat_minutes: avgResp,
        wait_samples: waits.length,
        call_to_seat_samples: responses.length,
      },
      tax_compliance: {
        w2g_events_count: taxRows.length,
        w2g_generated_count: w2gGenerated,
        w2g_pending_count: w2gPending,
        w2g_net_total: w2gNetTotal,
        w2g_withholding_total: w2gWithholdingTotal,
        ctr_total_count: ctrRows.length,
        ctr_filed_count: ctrFiledCount,
        ctr_open_count: ctrOpenCount,
        ctr_overdue_count: ctrOverdueCount,
      },
    };

    const html = buildOwnerBoardPacketHtml(packetData);
    const format = typeof req.query?.format === 'string' ? req.query.format.trim().toLowerCase() : 'json';
    if (format === 'html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:");
      return res.status(200).send(html);
    }

    return res.status(200).json({
      success: true,
      data: {
        ...packetData,
        html,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[reports/board-packet] Error report failed:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/board-packet:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
