/**
 * Reports Summary API
 * GET /api/commander/reports/summary?range=today|week|month|quarter|custom&date=&start=&end=&venue_id=
 * Returns aggregate stats + period-over-period deltas for the Reports Hub & Daily Summary.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { businessDayRange, isDateKey, reportRangeStartISO } from '../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function roundMoney(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Merge overlapping [startMs, endMs] intervals so table-open hours are never
 * inflated by concurrent seated players at the same table.
 */
export function mergeIntervalsMs(intervals) {
  if (!Array.isArray(intervals) || intervals.length === 0) return 0;
  const valid = intervals
    .filter((iv) => Array.isArray(iv) && Number.isFinite(iv[0]) && Number.isFinite(iv[1]) && iv[1] > iv[0])
    .sort((a, b) => a[0] - b[0]);
  if (valid.length === 0) return 0;

  let totalMs = 0;
  let curStart = valid[0][0];
  let curEnd = valid[0][1];
  for (let i = 1; i < valid.length; i++) {
    const [s, e] = valid[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      totalMs += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  totalMs += curEnd - curStart;
  return totalMs;
}

function getDateRange(range, timeZone, date, customStart, customEnd) {
  const now = new Date();
  if (range === 'custom' && isDateKey(customStart)) {
    const startRange = businessDayRange(customStart, timeZone);
    const endRange = isDateKey(customEnd) ? businessDayRange(customEnd, timeZone) : null;
    return {
      start: startRange.start,
      end: endRange ? endRange.end : now.toISOString(),
    };
  }
  if (range === 'today' && isDateKey(date)) {
    return businessDayRange(date, timeZone);
  }
  return { start: reportRangeStartISO(range, timeZone, now), end: now.toISOString() };
}

function pctDelta(current, previous) {
  const c = Number(current) || 0;
  const p = Number(previous) || 0;
  if (p === 0) return c > 0 ? 100 : 0;
  return Math.round(((c - p) / p) * 100);
}

async function computePeriodMetrics(supabase, venueId, startIso, endIso) {
  const windowStartMs = new Date(startIso).getTime();
  const windowEndMs = Math.min(Date.now(), new Date(endIso).getTime());

  const [tournamentsRes, sessionsRes, cashierRes] = await Promise.all([
    supabase
      .from('commander_tournaments')
      .select('id, status, buyin_amount, buyin_fee, actual_prizepool, guaranteed_pool, scheduled_start')
      .eq('venue_id', venueId)
      .gte('scheduled_start', startIso)
      .lte('scheduled_start', endIso)
      .limit(5000),
    supabase
      .from('commander_table_sessions')
      .select('id, table_number, member_id, player_name, started_at, ended_at, status')
      .eq('venue_id', venueId)
      .gte('started_at', startIso)
      .lte('started_at', endIso)
      .limit(5000),
    supabase
      .from('commander_cash_transactions')
      .select('id, type, amount, payment_method, voided_at')
      .eq('venue_id', venueId)
      .gte('created_at', startIso)
      .lte('created_at', endIso)
      .limit(5000),
  ]);

  if (tournamentsRes.error) throw tournamentsRes.error;
  if (sessionsRes.error) throw sessionsRes.error;
  if (cashierRes.error) throw cashierRes.error;

  const tournaments = tournamentsRes.data || [];
  const sessions = sessionsRes.data || [];
  const cashTxns = cashierRes.data || [];

  const tournamentsRun = tournaments.filter((t) =>
    ['completed', 'running', 'final_table', 'paused', 'break', 'hand_for_hand'].includes(t.status)
  ).length;

  // Batch tournament entries query (no N+1)
  const tournamentIds = tournaments.map((t) => t.id).filter(Boolean);
  let entries = [];
  if (tournamentIds.length > 0) {
    const { data: entryRows, error: entriesErr } = await supabase
      .from('commander_tournament_entries')
      .select('id, tournament_id, player_id, player_name, rebuy_count, addon_taken')
      .in('tournament_id', tournamentIds)
      .limit(5000);
    if (entriesErr) throw entriesErr;
    entries = entryRows || [];
  }

  const tournamentById = new Map(tournaments.map((t) => [String(t.id), t]));
  let tournamentFees = 0;
  let tournamentPrizePools = 0;
  const tournamentPlayerKeys = new Set();

  entries.forEach((e) => {
    const t = tournamentById.get(String(e.tournament_id));
    if (!t) return;
    const bullets = 1 + (Number(e.rebuy_count) || 0);
    tournamentFees += bullets * (Number(t.buyin_fee) || 0);
    tournamentPrizePools += bullets * (Number(t.buyin_amount) || 0);
    const pKey = e.player_id ? `u:${e.player_id}` : (e.player_name ? `n:${String(e.player_name).toLowerCase()}` : `e:${e.id}`);
    tournamentPlayerKeys.add(pKey);
  });

  // Table hours (merged overlapping intervals per table) + seat hours + cash players
  const intervalsByTable = new Map();
  let totalSeatMs = 0;
  const cashPlayerKeys = new Set();

  sessions.forEach((s) => {
    if (s.member_id) cashPlayerKeys.add(`m:${s.member_id}`);
    else if (s.player_name) cashPlayerKeys.add(`n:${String(s.player_name).toLowerCase()}`);
    else cashPlayerKeys.add(`s:${s.id}`);

    if (!s.started_at) return;
    const sMs = Math.max(windowStartMs, new Date(s.started_at).getTime());
    const rawEnd = s.ended_at ? new Date(s.ended_at).getTime() : windowEndMs;
    const eMs = Math.min(rawEnd, windowEndMs);
    if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) return;

    totalSeatMs += eMs - sMs;
    const tKey = String(s.table_number ?? 'unassigned');
    if (!intervalsByTable.has(tKey)) intervalsByTable.set(tKey, []);
    intervalsByTable.get(tKey).push([sMs, eMs]);
  });

  let totalTableMs = 0;
  for (const intervals of intervalsByTable.values()) {
    totalTableMs += mergeIntervalsMs(intervals);
  }

  const tableHours = round1(totalTableMs / 3600000);
  const seatHours = round1(totalSeatMs / 3600000);

  // Cashier revenue: exclude voided rows; room revenue = time_purchase + membership (never buy-in chips or prize pools)
  const activeCashTxns = cashTxns.filter((t) => !t.voided_at && t.type !== 'void');
  const timeRevenue = roundMoney(
    activeCashTxns
      .filter((t) => t.type === 'time_purchase')
      .reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0)
  );
  const membershipRevenue = roundMoney(
    activeCashTxns
      .filter((t) => t.type === 'membership')
      .reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0)
  );
  const tournamentFeesRounded = roundMoney(tournamentFees);
  const houseRevenue = roundMoney(timeRevenue + membershipRevenue + tournamentFeesRounded);

  const allPlayerKeys = new Set([...cashPlayerKeys, ...tournamentPlayerKeys]);

  return {
    total_players: allPlayerKeys.size,
    cash_players: cashPlayerKeys.size,
    tournament_entries: entries.length,
    table_hours: tableHours,
    seat_hours: seatHours,
    tournaments_run: tournamentsRun,
    revenue: houseRevenue,
    revenue_breakdown: {
      time_revenue: timeRevenue,
      membership_revenue: membershipRevenue,
      tournament_fees: tournamentFeesRounded,
      tournament_prize_pools: roundMoney(tournamentPrizePools),
    },
  };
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

    const { range = 'today', date, start: customStart, end: customEnd } = req.query;
    const venueId = req.query.venue_id || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Report')) return;

    const timeZone = await fetchVenueTimeZone(getSupabase(), venueId);
    const currentWindow = getDateRange(range, timeZone, date, customStart, customEnd);
    if (!currentWindow) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const durationMs = Math.max(
      60 * 1000,
      new Date(currentWindow.end).getTime() - new Date(currentWindow.start).getTime()
    );
    const prevEnd = currentWindow.start;
    const prevStart = new Date(new Date(currentWindow.start).getTime() - durationMs).toISOString();

    const [current, prev] = await Promise.all([
      computePeriodMetrics(getSupabase(), venueId, currentWindow.start, currentWindow.end),
      computePeriodMetrics(getSupabase(), venueId, prevStart, prevEnd),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        ...current,
        prev_period: {
          total_players: prev.total_players,
          table_hours: prev.table_hours,
          tournaments_run: prev.tournaments_run,
          revenue: prev.revenue,
        },
        deltas: {
          players_pct: pctDelta(current.total_players, prev.total_players),
          table_hours_pct: pctDelta(current.table_hours, prev.table_hours),
          tournaments_pct: pctDelta(current.tournaments_run, prev.tournaments_run),
          revenue_pct: pctDelta(current.revenue, prev.revenue),
        },
        date_range: {
          start: currentWindow.start,
          end: currentWindow.end,
          label: range,
          timezone: timeZone,
        },
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/summary:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
