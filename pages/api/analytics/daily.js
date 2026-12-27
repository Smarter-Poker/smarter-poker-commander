/**
 * Daily Analytics API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET  /api/commander/analytics/daily - Get daily analytics for venue
 * POST /api/commander/analytics/daily - Calculate/refresh daily analytics rollup
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  addDaysToKey,
  businessDateKey,
  businessDayRange,
  isDateKey,
  zonedParts,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { gamesAsTableIntervals } from '../../../src/lib/commander/periodMetrics';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('analytics/daily');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * One session counts for at most one day of play. A session nobody ended is
 * closed days later (nine, on December 21), and its whole length used to land
 * on the day it started: 219 hours of play in one day, and an average the
 * column refuses, so the day was never stored (2026-12-26).
 */
export const LONGEST_SESSION_MS = 24 * 3600 * 1000;
const sessionMinutes = (minutes) => Math.min(Math.max(Number(minutes) || 0, 0), LONGEST_SESSION_MS / 60000);

/**
 * Merge overlapping [startMs, endMs] intervals per table to compute real table-open hours
 * instead of multiplying by seated player count.
 */
export function computeMergedTableHours(tableSessions, dayEndMs = Date.now()) {
  const byTable = new Map();
  for (const s of tableSessions || []) {
    const startMs = s.started_at ? new Date(s.started_at).getTime() : NaN;
    if (!Number.isFinite(startMs)) continue;
    let endMs = s.ended_at ? new Date(s.ended_at).getTime() : NaN;
    if (!Number.isFinite(endMs)) {
      const allocMins = (Number(s.time_allocated_minutes) || 0) + (Number(s.time_added_minutes) || 0);
      endMs = allocMins > 0 ? Math.min(startMs + allocMins * 60000, dayEndMs) : dayEndMs;
    }
    endMs = Math.min(endMs, startMs + LONGEST_SESSION_MS);
    if (endMs <= startMs) continue;
    const key = String(s.table_number ?? s.table_id ?? 'unknown');
    if (!byTable.has(key)) byTable.set(key, []);
    byTable.get(key).push([startMs, endMs]);
  }

  let totalMs = 0;
  for (const intervals of byTable.values()) {
    intervals.sort((a, b) => a[0] - b[0]);
    let [curStart, curEnd] = intervals[0];
    for (let i = 1; i < intervals.length; i++) {
      const [nextStart, nextEnd] = intervals[i];
      if (nextStart <= curEnd) {
        if (nextEnd > curEnd) curEnd = nextEnd;
      } else {
        totalMs += curEnd - curStart;
        curStart = nextStart;
        curEnd = nextEnd;
      }
    }
    totalMs += curEnd - curStart;
  }

  return Math.round((totalMs / 3600000) * 100) / 100;
}

function classifyGameBucket(rawType) {
  const g = String(rawType || '').toLowerCase();
  if (!g) return 'other';
  if (g.includes('plo') || g.includes('omaha')) return 'plo';
  if (g.includes('nlh') || g.includes('hold') || g.includes('texas')) return 'nlhe';
  return 'other';
}

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

async function fetchSinglePassVenueRollup(sb, venueId, pDays) {
  if (!sb || typeof sb.rpc !== 'function') return null;
  try {
    const { data, error } = await sb.rpc('commander_analytics_venue_rollup', {
      p_venue_id: Number(venueId),
      p_days: Math.max(1, Math.min(365, Number(pDays) || 30)),
    });
    if (error) {
      console.warn('[analytics/daily] commander_analytics_venue_rollup fallback:', error.message || error);
      return null;
    }
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

// Auth: MANAGER (PIN terminal manager, linked manager, or owner session)
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') {
      return getDailyAnalytics(req, res, staff);
    }

    if (req.method === 'POST') {
      return calculateDailyAnalytics(req, res, staff);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getDailyAnalytics(req, res, staff) {
  try {
    const { venue_id, start_date, end_date, days = 30 } = req.query;

    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
    const today = businessDateKey(new Date(), timeZone, rolloverHour);

    let query = getSupabase()
      .from('commander_analytics_daily')
      .select('*')
      .eq('venue_id', venue_id)
      .order('date', { ascending: false });

    let rollupWindowDays = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
    if (start_date || end_date) {
      if (start_date && !isDateKey(start_date)) {
        return res.status(400).json({ success: false, error: 'Invalid Start Date Format' });
      }
      if (end_date && !isDateKey(end_date)) {
        return res.status(400).json({ success: false, error: 'Invalid End Date Format' });
      }
      if (start_date && end_date && start_date > end_date) {
        return res.status(400).json({ success: false, error: 'Start Date Must Be On Or Before End Date' });
      }
      if (start_date) query = query.gte('date', start_date);
      if (end_date) query = query.lte('date', end_date);
      if (start_date && end_date) {
        const span = Math.round((Date.parse(end_date) - Date.parse(start_date)) / 86_400_000) + 1;
        if (Number.isFinite(span) && span >= 1) {
          rollupWindowDays = Math.min(365, span);
        }
      }
    } else {
      const parsedDays = Math.min(Math.max(parseInt(days, 10) || 30, 1), 730);
      query = query.gte('date', addDaysToKey(today, -parsedDays));
      rollupWindowDays = Math.min(365, parsedDays);
    }

    const [{ data, error }, venueRollup] = await Promise.all([
      query,
      fetchSinglePassVenueRollup(getSupabase(), venue_id, rollupWindowDays),
    ]);
    if (error) throw error;

    const rows = Array.isArray(data) ? data : [];

    const summary = rows.reduce((acc, day) => {
      acc.total_sessions += Number(day.total_sessions) || 0;
      acc.unique_players += Number(day.unique_players) || 0;
      acc.total_play_hours += parseFloat(day.total_play_hours) || 0;
      acc.table_hours += parseFloat(day.table_hours) || 0;
      acc.total_buyin += Number(day.total_buyin) || 0;
      acc.total_cashout += Number(day.total_cashout || day.cash_out) || 0;
      acc.time_revenue += parseFloat(day.time_revenue) || 0;
      acc.membership_revenue += parseFloat(day.membership_revenue) || 0;
      acc.tournament_fees += parseFloat(day.tournament_fees) || 0;
      acc.tournaments_run += Number(day.tournaments_run) || 0;
      acc.promotions_awarded += Number(day.promotions_awarded) || 0;
      acc.promotion_value_awarded += parseFloat(day.promotion_value_awarded) || 0;
      return acc;
    }, {
      total_sessions: 0,
      unique_players: 0,
      total_play_hours: 0,
      table_hours: 0,
      total_buyin: 0,
      total_cashout: 0,
      time_revenue: 0,
      membership_revenue: 0,
      tournament_fees: 0,
      tournaments_run: 0,
      promotions_awarded: 0,
      promotion_value_awarded: 0,
    });

    summary.total_play_hours = Math.round(summary.total_play_hours * 100) / 100;
    summary.table_hours = Math.round(summary.table_hours * 100) / 100;
    summary.time_revenue = roundMoney(summary.time_revenue);
    summary.membership_revenue = roundMoney(summary.membership_revenue);
    summary.tournament_fees = roundMoney(summary.tournament_fees);
    summary.promotion_value_awarded = roundMoney(summary.promotion_value_awarded);

    const period = {
      start: rows.length > 0 ? rows[rows.length - 1].date : null,
      end: rows.length > 0 ? rows[0].date : null,
      days: rows.length,
    };

    const payload = {
      analytics: rows,
      summary,
      period,
      today,
      timezone: timeZone,
      ...(venueRollup ? { venue_rollup: venueRollup } : {}),
    };

    return res.status(200).json({
      success: true,
      data: payload,
      ...payload,
    });
  } catch (error) {
    console.warn('Get daily analytics error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function calculateDailyAnalytics(req, res, staff) {
  try {
    const { venue_id, date } = req.body || {};

    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;

    if (date && !isDateKey(date)) {
      return res.status(400).json({ success: false, error: 'Invalid Date Format' });
    }

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
    const targetDate = isDateKey(date) ? date : businessDateKey(new Date(), timeZone, rolloverHour);
    const result = await rollUpVenueDay(getSupabase(), { venueId: venue_id, date: targetDate, timeZone, rolloverHour });

    return res.status(200).json({
      success: true,
      data: { analytics: result },
      analytics: result,
      message: `Analytics Calculated For ${targetDate}`,
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Calculate daily analytics error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * Compute one venue's business day from its own rows and store it. The one
 * calculation: the manager's Refresh and the nightly rollup
 * (src/lib/commander/dailyAnalyticsRollup.js) both use it. Throws rather than
 * storing zeros over a day it could not read.
 */
export async function rollUpVenueDay(sb, { venueId: venue_id, date: targetDate, timeZone, rolloverHour }) {
  const day = businessDayRange(targetDate, timeZone, rolloverHour);
  const dayEndMs = Math.min(new Date(day.end).getTime(), Date.now());

  // Fetch all operational sources for the venue's business day (paged past PostgREST 1,000-row cap)
  const paged = (build) => readAllPages(build, { maxRows: 50000 })
    .then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error }));
  const [
    sessionsRes,
    tableSessionsRes,
    cashierRes,
    tournamentsRes,
    awardsRes,
    waitlistRes,
    incidentsRes,
    gamesRes,
    tablesRes,
  ] = await Promise.all([
    paged(() => sb.from('commander_player_sessions')
      .select('id, player_id, check_in_at, total_time_minutes, total_buyin, games_played')
      .eq('venue_id', venue_id)
      .gte('check_in_at', day.start)
      .lt('check_in_at', day.end)),
    paged(() => sb.from('commander_table_sessions')
      .select('id, member_id, player_name, table_number, started_at, ended_at, time_allocated_minutes, time_added_minutes, status')
      .eq('venue_id', venue_id)
      .gte('started_at', day.start)
      .lt('started_at', day.end)),
    paged(() => sb.from('commander_cash_transactions')
      .select('id, type, amount, voided_at, notes')
      .eq('venue_id', venue_id)
      .gte('created_at', day.start)
      .lt('created_at', day.end)),
    paged(() => sb.from('commander_tournaments')
      .select('id, current_entries, buyin_fee, buyin_amount')
      .eq('venue_id', venue_id)
      .gte('scheduled_start', day.start)
      .lt('scheduled_start', day.end)),
    paged(() => sb.from('commander_promotion_awards')
      .select('id, prize_value')
      .eq('venue_id', venue_id)
      .gte('created_at', day.start)
      .lt('created_at', day.end)),
    paged(() => sb.from('commander_waitlist')
      .select('id, status')
      .eq('venue_id', venue_id)
      .gte('created_at', day.start)
      .lt('created_at', day.end)),
    paged(() => sb.from('commander_incidents')
      .select('id')
      .eq('venue_id', venue_id)
      .gte('created_at', day.start)
      .lt('created_at', day.end)),
    // Untimed (desk-seated) cash play has no table session; the games that
    // ran are the table-open time (2026-12-08, periodMetrics.gamesAsTableIntervals).
    paged(() => sb.from('commander_games')
      .select('id, table_id, status, started_at, created_at, closed_at')
      .eq('venue_id', venue_id)
      .lt('created_at', day.end)
      .or(`closed_at.is.null,closed_at.gte.${day.start}`)),
    sb.from('commander_tables')
      .select('id, table_number')
      .eq('venue_id', venue_id)
      .limit(1000),
  ]);

  // Never swallow source query errors before upserting (would overwrite historical day with zeros)
  for (const [label, qRes] of [
    ['player_sessions', sessionsRes],
    ['table_sessions', tableSessionsRes],
    ['cash_transactions', cashierRes],
    ['tournaments', tournamentsRes],
    ['promotion_awards', awardsRes],
    ['waitlist', waitlistRes],
    ['incidents', incidentsRes],
    ['games', gamesRes],
    ['tables', tablesRes],
  ]) {
    if (qRes?.error) {
      console.warn(`[analytics/daily] ${label} query error:`, qRes.error.message || qRes.error);
      throw qRes.error;
    }
  }

  const playerSessions = Array.isArray(sessionsRes?.data) ? sessionsRes.data : [];
  const tableSessions = Array.isArray(tableSessionsRes?.data) ? tableSessionsRes.data : [];
  const cashTxns = (Array.isArray(cashierRes?.data) ? cashierRes.data : [])
    .filter(t => !t.voided_at && t.type !== 'void');
  const tournaments = Array.isArray(tournamentsRes?.data) ? tournamentsRes.data : [];
  const awards = Array.isArray(awardsRes?.data) ? awardsRes.data : [];
  const waitlist = Array.isArray(waitlistRes?.data) ? waitlistRes.data : [];
  const incidents = Array.isArray(incidentsRes?.data) ? incidentsRes.data : [];

  // Combine player_sessions and table_sessions for sessions / unique players / hours / peak hour
  const uniquePlayerSet = new Set();
  let totalMinutes = 0;
  let totalBuyin = 0;
  const hourCounts = new Array(24).fill(0);
  let nlheMinutes = 0;
  let ploMinutes = 0;
  let otherMinutes = 0;

  for (const s of playerSessions) {
    if (s.player_id) uniquePlayerSet.add(`p:${s.player_id}`);
    const mins = sessionMinutes(s.total_time_minutes);
    totalMinutes += mins;
    totalBuyin += Number(s.total_buyin) || 0;
    if (s.check_in_at) {
      const parts = zonedParts(new Date(s.check_in_at), timeZone);
      if (parts && parts.hour >= 0 && parts.hour < 24) hourCounts[parts.hour] += 1;
    }
    const primaryGame = Array.isArray(s.games_played) && s.games_played.length > 0 ? s.games_played[0] : null;
    const bucket = classifyGameBucket(primaryGame);
    if (bucket === 'nlhe') nlheMinutes += mins;
    else if (bucket === 'plo') ploMinutes += mins;
    else otherMinutes += mins;
  }

  // If room primarily uses card-scan table sessions, enrich from commander_table_sessions
  let tableSessionMinutes = 0;
  for (const ts of tableSessions) {
    // Walk-ins have no member row; count them by the name the desk typed so
    // a room that bills walk-ins does not report zero players (QA 2026-12-07).
    if (ts.member_id) uniquePlayerSet.add(`m:${ts.member_id}`);
    else if (String(ts.player_name || '').trim()) uniquePlayerSet.add(`w:${String(ts.player_name).trim().toLowerCase()}`);
    if (playerSessions.length === 0 && ts.started_at) {
      const parts = zonedParts(new Date(ts.started_at), timeZone);
      if (parts && parts.hour >= 0 && parts.hour < 24) hourCounts[parts.hour] += 1;
    }
    const startMs = ts.started_at ? new Date(ts.started_at).getTime() : NaN;
    let endMs = ts.ended_at ? new Date(ts.ended_at).getTime() : NaN;
    if (Number.isFinite(startMs)) {
      if (!Number.isFinite(endMs)) {
        const alloc = (Number(ts.time_allocated_minutes) || 0) + (Number(ts.time_added_minutes) || 0);
        endMs = alloc > 0 ? Math.min(startMs + alloc * 60000, dayEndMs) : dayEndMs;
      }
      if (endMs > startMs) tableSessionMinutes += sessionMinutes((endMs - startMs) / 60000);
    }
  }

  const totalSessions = playerSessions.length > 0 ? playerSessions.length : tableSessions.length;
  const effectiveMinutes = playerSessions.length > 0 ? totalMinutes : tableSessionMinutes;
  const tableHours = computeMergedTableHours(
    [...tableSessions, ...gamesAsTableIntervals(gamesRes.data, tablesRes.data, new Date(day.start).getTime(), dayEndMs)],
    dayEndMs
  );

  // Peak hour in venue timezone (null when no activity)
  let peakHour = null;
  let peakCount = 0;
  for (let h = 0; h < 24; h++) {
    if (hourCounts[h] > peakCount) {
      peakCount = hourCounts[h];
      peakHour = h;
    }
  }

  // Cashier revenue & drop breakdown
  let timeRevenue = 0;
  let membershipRevenue = 0;
  let cashBuyIns = 0;
  let cashOut = 0;
  for (const t of cashTxns) {
    // Voided rows and table chip movements are not money in or out of the
    // cage. Chip fills / table credits can be stored as cash_out / add_on
    // with a [CHIP FILL] / [TABLE CREDIT] tag (pages/api/cashier.js); counting
    // them made a $1,000 fill read as a $1,000 cash-out (QA 2026-12-07).
    if (t.voided_at || t.type === 'void' || t.type === 'chip_fill' || t.type === 'table_credit') continue;
    // Promotion prizes paid from the cage are not player cash-outs either.
    if (/^\[(CHIP FILL|TABLE CREDIT|PROMO PAYOUT)\]/.test(String(t.notes || ''))) continue;
    const amt = parseFloat(t.amount) || 0;
    if (t.type === 'time_purchase') timeRevenue += amt;
    else if (t.type === 'membership') membershipRevenue += amt;
    else if (t.type === 'buy_in' || t.type === 'add_on') cashBuyIns += amt;
    else if (t.type === 'cash_out') cashOut += amt;
  }
  const cashIn = roundMoney(cashBuyIns + timeRevenue + membershipRevenue);
  const roundedCashOut = roundMoney(cashOut);
  const netDrop = roundMoney(cashIn - roundedCashOut);
  const effectiveBuyin = totalBuyin > 0 ? totalBuyin : Math.round(cashBuyIns);

  // Tournaments
  const tournamentEntries = tournaments.reduce((sum, t) => sum + (Number(t.current_entries) || 0), 0);
  const tournamentFees = roundMoney(
    tournaments.reduce((sum, t) => sum + (Number(t.buyin_fee) || 0) * (Number(t.current_entries) || 0), 0)
  );

  // Waitlist metrics
  const waitlistEntries = waitlist.length;
  const waitlistSeated = waitlist.filter(w => w.status === 'seated').length;
  const waitlistNoShows = waitlist.filter(w => ['no_show', 'removed', 'expired', 'cancelled'].includes(w.status)).length;

  const coreRecord = {
    venue_id,
    date: targetDate,
    total_sessions: totalSessions,
    unique_players: uniquePlayerSet.size,
    total_play_hours: Number((effectiveMinutes / 60).toFixed(2)),
    avg_session_hours: totalSessions > 0 ? Number((effectiveMinutes / 60 / totalSessions).toFixed(2)) : 0,
    total_buyin: Math.round(effectiveBuyin),
    total_cashout: Math.round(roundedCashOut),
    avg_buyin: totalSessions > 0 ? Math.round(effectiveBuyin / totalSessions) : 0,
    tournaments_run: tournaments.length,
    tournament_entries: tournamentEntries,
    promotions_awarded: awards.length,
    promotion_value_awarded: roundMoney(awards.reduce((sum, a) => sum + (parseFloat(a.prize_value) || 0), 0)),
    calculated_at: new Date().toISOString(),
  };

  const extendedFields = {
    peak_hour: peakHour,
    nlhe_hours: Number((nlheMinutes / 60).toFixed(2)),
    plo_hours: Number((ploMinutes / 60).toFixed(2)),
    other_hours: Number((otherMinutes / 60).toFixed(2)),
    table_hours: tableHours,
    time_revenue: roundMoney(timeRevenue),
    membership_revenue: roundMoney(membershipRevenue),
    tournament_fees: tournamentFees,
    cash_in: cashIn,
    cash_out: roundedCashOut,
    net_drop: netDrop,
    waitlist_entries: waitlistEntries,
    waitlist_seated: waitlistSeated,
    waitlist_no_shows: waitlistNoShows,
    incidents_count: incidents.length,
  };

  const fullPayload = { ...coreRecord, ...extendedFields };

  let result = null;
  const { data: upserted, error: upsertErr } = await sb
    .from('commander_analytics_daily')
    .upsert(fullPayload, { onConflict: 'venue_id,date' })
    .select()
    .maybeSingle();

  if (upsertErr) {
    // If production table lacks optional extended columns (42703 / PGRST204), persist core columns honestly
    // without fabricating unpersisted extended fields into the returned DB record.
    const isMissingCol =
      upsertErr.code === '42703' ||
      upsertErr.code === 'PGRST204' ||
      /column .* does not exist/i.test(String(upsertErr.message || ''));
    if (!isMissingCol) throw upsertErr;

    const { data: fallbackUpserted, error: fallbackErr } = await sb
      .from('commander_analytics_daily')
      .upsert(coreRecord, { onConflict: 'venue_id,date' })
      .select()
      .maybeSingle();
    if (fallbackErr) throw fallbackErr;
    result = fallbackUpserted || coreRecord;
  } else {
    result = upserted || fullPayload;
  }

  return result;
}
