/**
 * One period's room numbers: players, table hours, tournaments, house revenue.
 * Lifted out of pages/api/reports/summary.js so the Reports Hub and the weekly
 * owner email compute the same week with the same code.
 */
import { tournamentMoney, TOURNAMENT_MONEY_COLUMNS, TOURNAMENT_ENTRY_MONEY_COLUMNS } from './tournamentMoney';
import { readAllPages } from './pagedRead';

const PERIOD_METRICS_ROW_CAP = 50000;
const TOURNAMENT_ID_CHUNK = 100;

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

/**
 * Games that ran, as table-open intervals clipped to a window (2026-12-08).
 * A rake room seats from the desk with no timed session, so table-open time
 * has to come from the games themselves. Used by Reports, the weekly owner
 * email and the daily analytics rollup (pages/api/analytics/daily.js).
 * Returns [{ table_number, started_at, ended_at }] in ISO, the same shape as a
 * table session, so callers merge it with their session intervals.
 */
export function gamesAsTableIntervals(games, tables, windowStartMs, windowEndMs) {
  const tableNumberById = new Map((tables || []).map((t) => [String(t.id), t.table_number]));
  const out = [];
  for (const g of games || []) {
    // A game marked closed without a closed_at has no knowable end; skip it
    // rather than count it open forever.
    if (!g || (g.status === 'closed' && !g.closed_at)) continue;
    const startRaw = g.started_at || g.created_at;
    if (!startRaw) continue;
    const sMs = Math.max(windowStartMs, new Date(startRaw).getTime());
    const eMs = Math.min(g.closed_at ? new Date(g.closed_at).getTime() : windowEndMs, windowEndMs);
    if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) continue;
    const tNum = g.table_id ? tableNumberById.get(String(g.table_id)) : null;
    out.push({ table_number: tNum ?? `game:${g.id}`, started_at: new Date(sMs).toISOString(), ended_at: new Date(eMs).toISOString() });
  }
  return out;
}

export function pctDelta(current, previous) {
  const c = Number(current) || 0;
  const p = Number(previous) || 0;
  if (p === 0) return c > 0 ? 100 : 0;
  return Math.round(((c - p) / p) * 100);
}

export async function computePeriodMetrics(supabase, venueId, startIso, endIso) {
  const windowStartMs = new Date(startIso).getTime();
  const windowEndMs = Math.min(Date.now(), new Date(endIso).getTime());

  // 2026-12-08: cash play used to be read from commander_table_sessions only,
  // which hold TIMED (seat-rental) seats. A rake room seats from the waitlist
  // desk with no session, so its Reports and weekly owner email showed 0 cash
  // players and 0 table-open hours. Table hours now also come from the games
  // that ran (open time per table, merged), and cash players also from desk
  // seatings in the window. Seat hours stay billed seat time.
  const [tournamentsRead, sessionsRead, cashierRead, gamesRead, tablesRes, seatedRead] = await Promise.all([
    readAllPages(
      () => supabase
        .from('commander_tournaments')
        .select(`${TOURNAMENT_MONEY_COLUMNS}, actual_prizepool, guaranteed_pool`)
        .eq('venue_id', venueId)
        .gte('scheduled_start', startIso)
        .lte('scheduled_start', endIso),
      { maxRows: PERIOD_METRICS_ROW_CAP }
    ),
    readAllPages(
      () => supabase
        .from('commander_table_sessions')
        .select('id, table_number, member_id, player_name, started_at, ended_at, status')
        .eq('venue_id', venueId)
        .gte('started_at', startIso)
        .lte('started_at', endIso),
      { maxRows: PERIOD_METRICS_ROW_CAP }
    ),
    readAllPages(
      () => supabase
        .from('commander_cash_transactions')
        .select('id, type, amount, payment_method, voided_at')
        .eq('venue_id', venueId)
        .gte('created_at', startIso)
        .lte('created_at', endIso),
      { maxRows: PERIOD_METRICS_ROW_CAP }
    ),
    readAllPages(
      () => supabase
        .from('commander_games')
        .select('id, table_id, status, started_at, created_at, closed_at')
        .eq('venue_id', venueId)
        .lte('created_at', endIso)
        .or(`closed_at.is.null,closed_at.gte.${startIso}`),
      { maxRows: PERIOD_METRICS_ROW_CAP }
    ),
    supabase
      .from('commander_tables')
      .select('id, table_number')
      .eq('venue_id', venueId)
      .limit(1000),
    readAllPages(
      () => supabase
        .from('commander_waitlist')
        .select('id, player_id, player_name, seated_at')
        .eq('venue_id', venueId)
        .gte('seated_at', startIso)
        .lte('seated_at', endIso),
      { maxRows: PERIOD_METRICS_ROW_CAP }
    ),
  ]);

  if (tablesRes.error) throw tablesRes.error;

  const tournaments = tournamentsRead.rows || [];
  const sessions = sessionsRead.rows || [];
  const cashTxns = cashierRead.rows || [];
  const games = gamesRead.rows || [];
  const seated = seatedRead.rows || [];


  // Batch tournament entries query (chunked 100 ids, paged past 1,000-row cap)
  const tournamentIds = tournaments.map((t) => t.id).filter(Boolean);
  let entries = [];
  if (tournamentIds.length > 0) {
    for (let i = 0; i < tournamentIds.length; i += TOURNAMENT_ID_CHUNK) {
      const chunk = tournamentIds.slice(i, i + TOURNAMENT_ID_CHUNK);
      const { rows: entryRows } = await readAllPages(
        () => supabase
          .from('commander_tournament_entries')
          .select(TOURNAMENT_ENTRY_MONEY_COLUMNS)
          .in('tournament_id', chunk),
        { maxRows: PERIOD_METRICS_ROW_CAP }
      );
      entries.push(...entryRows);
    }
  }

  // One shared rule for tournament money (src/lib/commander/tournamentMoney.js).
  const tm = tournamentMoney(tournaments, entries);
  const tournamentFees = tm.fees;
  const tournamentPrizePools = tm.prize_pools;
  const tournamentsRun = tm.events_run;
  const tournamentPlayerKeys = new Set();
  entries.forEach((e) => {
    if (e.status === 'cancelled' || !tm.perEvent.has(String(e.tournament_id))) return;
    const pKey = e.player_id ? `u:${e.player_id}` : (e.player_name ? `n:${String(e.player_name).toLowerCase()}` : `e:${e.id}`);
    tournamentPlayerKeys.add(pKey);
  });

  // Table hours (merged overlapping intervals per table) + seat hours + cash players
  const intervalsByTable = new Map();
  let totalSeatMs = 0;
  const cashPlayerKeys = new Set();

  sessions.forEach((s) => {
    // Keyed by name first so a timed seat and a desk seating of the same
    // player count once.
    if (s.player_name) cashPlayerKeys.add(`n:${String(s.player_name).toLowerCase()}`);
    else if (s.member_id) cashPlayerKeys.add(`m:${s.member_id}`);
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

  // Desk seatings (untimed seats) count as cash players.
  seated.forEach((w) => {
    if (w.player_name) cashPlayerKeys.add(`n:${String(w.player_name).toLowerCase()}`);
    else if (w.player_id) cashPlayerKeys.add(`u:${w.player_id}`);
  });

  // Games that ran count as table-open time, merged with timed sessions.
  for (const iv of gamesAsTableIntervals(games, tablesRes.data, windowStartMs, windowEndMs)) {
    const tKey = String(iv.table_number);
    if (!intervalsByTable.has(tKey)) intervalsByTable.set(tKey, []);
    intervalsByTable.get(tKey).push([new Date(iv.started_at).getTime(), new Date(iv.ended_at).getTime()]);
  }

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
    tournament_entries: tm.entries,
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

