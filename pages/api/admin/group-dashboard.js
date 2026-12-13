/**
 * Multi-Property Enterprise Group Command Center API
 * GET /api/commander/admin/group-dashboard
 *
 * Aggregates per-property and rolled-up enterprise KPIs strictly scoped to the
 * venues authorized for the authenticated operator (single venue for a venue
 * manager, multi-venue group for owners/multi-venue managers, all enabled
 * venues for Platform Super-Admins).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { resolveAdminScope } from '../../../src/lib/commander/adminAuth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  businessDayStartISO,
  venueTimeZone,
  DEFAULT_TIME_ZONE,
} from '../../../src/lib/commander/businessDate';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';
import { isTvDevice, TV_OFFLINE_AFTER_MS } from '../../../src/lib/commander/tvSchedule';
import { classifyTvHealth } from '../../../src/lib/commander/displayPrefs';

const ACTIVE_GAME_STATUSES = new Set(['waiting', 'running', 'active']);
const ACTIVE_WAITLIST_STATUSES = new Set(['waiting', 'called']);
const ACTIVE_TOURNAMENT_STATUSES = new Set(['registering', 'running', 'late_reg', 'paused', 'break', 'active']);
const DROP_TX_TYPES = new Set(['buy_in', 'add_on', 'time_purchase', 'membership', 'drop', 'rake']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/group-dashboard');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function toFiniteNonNegative(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Pure helper computing per-property KPIs and rolled-up enterprise totals.
 */
export function aggregateGroupMetrics(
  venues = [],
  { activeGames = [], waitlist = [], tournaments = [], cageSummary = [], displays = [] } = {}
) {
  const safeVenues = Array.isArray(venues) ? venues.filter((v) => v && v.id !== undefined && v.id !== null) : [];
  const safeGames = Array.isArray(activeGames) ? activeGames : [];
  const safeWaitlist = Array.isArray(waitlist) ? waitlist : [];
  const safeTournaments = Array.isArray(tournaments) ? tournaments : [];
  const safeCage = Array.isArray(cageSummary) ? cageSummary : [];
  const safeDisplays = Array.isArray(displays) ? displays : [];

  const gamesByVenue = {};
  const seatedByVenue = {};
  for (const g of safeGames) {
    if (!g || g.venue_id === undefined || g.venue_id === null) continue;
    if (g.status && !ACTIVE_GAME_STATUSES.has(String(g.status).toLowerCase())) continue;
    const vid = String(g.venue_id);
    gamesByVenue[vid] = (gamesByVenue[vid] || 0) + 1;
    const seated = toFiniteNonNegative(g.current_players ?? g.seated_players ?? 0);
    seatedByVenue[vid] = (seatedByVenue[vid] || 0) + Math.round(seated);
  }

  const waitlistByVenue = {};
  for (const w of safeWaitlist) {
    if (!w || w.venue_id === undefined || w.venue_id === null) continue;
    if (w.status && !ACTIVE_WAITLIST_STATUSES.has(String(w.status).toLowerCase())) continue;
    const vid = String(w.venue_id);
    waitlistByVenue[vid] = (waitlistByVenue[vid] || 0) + 1;
  }

  const tournamentsByVenue = {};
  for (const t of safeTournaments) {
    if (!t || t.venue_id === undefined || t.venue_id === null) continue;
    if (t.status && !ACTIVE_TOURNAMENT_STATUSES.has(String(t.status).toLowerCase())) continue;
    const vid = String(t.venue_id);
    tournamentsByVenue[vid] = (tournamentsByVenue[vid] || 0) + 1;
  }

  const dropByVenue = {};
  for (const c of safeCage) {
    if (!c || c.venue_id === undefined || c.venue_id === null) continue;
    if (c.voided_at) continue;
    if (c.type && !DROP_TX_TYPES.has(String(c.type).toLowerCase())) continue;
    const vid = String(c.venue_id);
    const amount = toFiniteNonNegative(c.daily_drop ?? c.total_drop ?? c.amount ?? 0);
    dropByVenue[vid] = (dropByVenue[vid] || 0) + amount;
  }

  const nowMs = Date.now();
  const tvByVenue = {};
  for (const d of safeDisplays) {
    if (!d || d.venue_id === undefined || d.venue_id === null) continue;
    if (isInternalPairingRow(d) || !isTvDevice(d)) continue;
    const vid = String(d.venue_id);
    if (!tvByVenue[vid]) tvByVenue[vid] = { total: 0, online: 0, degraded: 0 };
    tvByVenue[vid].total += 1;
    const hbMs = d.last_heartbeat ? Date.parse(d.last_heartbeat) : NaN;
    const liveOnline = Boolean(d.is_online && Number.isFinite(hbMs) && nowMs - hbMs < TV_OFFLINE_AFTER_MS);
    if (liveOnline) {
      tvByVenue[vid].online += 1;
      const health = classifyTvHealth({ ...d, is_online: true }, nowMs);
      if (health.status === 'degraded') tvByVenue[vid].degraded += 1;
    }
  }

  let totalActiveTables = 0;
  let totalSeatedPlayers = 0;
  let totalWaitlist = 0;
  let totalActiveTournaments = 0;
  let totalDailyDrop = 0;
  let totalTvs = 0;
  let totalOnlineTvs = 0;
  let totalDegradedTvs = 0;

  const properties = safeVenues.map((v) => {
    const vid = String(v.id);
    const activeTables = gamesByVenue[vid] || 0;
    const seatedPlayers = seatedByVenue[vid] || 0;
    const waitlistCount = waitlistByVenue[vid] || 0;
    const activeTournaments = tournamentsByVenue[vid] || 0;
    const dailyDrop = Math.round((dropByVenue[vid] || 0) * 100) / 100;
    const tvStats = tvByVenue[vid] || { total: 0, online: 0, degraded: 0 };
    const isOnline =
      activeTables > 0 ||
      seatedPlayers > 0 ||
      activeTournaments > 0 ||
      waitlistCount > 0 ||
      dailyDrop > 0;

    totalActiveTables += activeTables;
    totalSeatedPlayers += seatedPlayers;
    totalWaitlist += waitlistCount;
    totalActiveTournaments += activeTournaments;
    totalDailyDrop += dailyDrop;
    totalTvs += tvStats.total;
    totalOnlineTvs += tvStats.online;
    totalDegradedTvs += tvStats.degraded;

    const alerts = [];
    if (waitlistCount >= 10) {
      alerts.push({ code: 'high_waitlist', label: 'High Waitlist' });
    }
    if (!isOnline) {
      alerts.push({ code: 'quiet_floor', label: 'Quiet Floor' });
    }
    if (activeTables > 0 && waitlistCount >= activeTables * 5) {
      alerts.push({ code: 'open_table_recommended', label: 'Open Table Recommended' });
    }
    if (tvStats.total > 0 && tvStats.online < tvStats.total) {
      const offCount = tvStats.total - tvStats.online;
      alerts.push({ code: 'tv_offline', label: `${offCount} TV${offCount === 1 ? '' : 's'} Offline` });
    } else if (tvStats.degraded > 0) {
      alerts.push({ code: 'tv_degraded', label: `${tvStats.degraded} TV${tvStats.degraded === 1 ? '' : 's'} Degraded` });
    }

    return {
      venue_id: v.id,
      venue_name: v.name || v.venue_name || `Venue #${v.id}`,
      city: v.city || '',
      state: v.state || '',
      timezone: venueTimeZone(v, DEFAULT_TIME_ZONE),
      commander_tier: v.commander_tier || 'standard',
      active_tables: activeTables,
      seated_players: seatedPlayers,
      waitlist_count: waitlistCount,
      active_tournaments: activeTournaments,
      daily_drop: dailyDrop,
      total_tvs: tvStats.total,
      online_tvs: tvStats.online,
      degraded_tvs: tvStats.degraded,
      status: isOnline ? 'online' : 'quiet',
      alerts,
    };
  });

  let busiestProperty = null;
  let bestScore = -1;
  for (const prop of properties) {
    const activityScore =
      prop.seated_players * 2 +
      prop.active_tables * 5 +
      prop.waitlist_count +
      prop.active_tournaments * 10;
    if (
      activityScore > bestScore ||
      (activityScore === bestScore && busiestProperty && prop.daily_drop > busiestProperty.daily_drop)
    ) {
      bestScore = activityScore;
      busiestProperty = {
        venue_id: prop.venue_id,
        venue_name: prop.venue_name,
        city: prop.city,
        state: prop.state,
        active_tables: prop.active_tables,
        seated_players: prop.seated_players,
        waitlist_count: prop.waitlist_count,
        active_tournaments: prop.active_tournaments,
        daily_drop: prop.daily_drop,
        status: prop.status,
      };
    }
  }

  const roundedTotalDrop = Math.round(totalDailyDrop * 100) / 100;
  const totals = {
    total_properties: properties.length,
    total_active_tables: totalActiveTables,
    total_seated_players: totalSeatedPlayers,
    total_waitlist: totalWaitlist,
    total_active_tournaments: totalActiveTournaments,
    total_daily_drop: roundedTotalDrop,
    total_tvs: totalTvs,
    total_online_tvs: totalOnlineTvs,
    total_degraded_tvs: totalDegradedTvs,
    busiest_property: busiestProperty,
  };

  return {
    properties,
    totals,
    ...totals,
  };
}

// Auth: STAFF/ADMIN (resolveAdminScope enforces verified owner/manager/admin session + strict multi-venue isolation)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const scope = await resolveAdminScope(req, res, supabase);
    if (!scope.ok) {
      return res.status(scope.status || 401).json({
        success: false,
        error: scope.error?.message || scope.error || 'Unauthorized',
      });
    }

    const { isSuperAdmin, allowedVenueIds, roleByVenue, staff } = scope;

    if (!isSuperAdmin && (!allowedVenueIds || allowedVenueIds.length === 0)) {
      const emptyMetrics = aggregateGroupMetrics([]);
      return res.status(200).json({
        success: true,
        data: {
          ...emptyMetrics,
          is_platform_admin: false,
          generated_at: new Date().toISOString(),
        },
      });
    }

    let venueQuery = supabase
      .from('poker_venues')
      .select('id, name, city, state, timezone, commander_tier, commander_enabled')
      .eq('commander_enabled', true)
      .order('name');

    if (!isSuperAdmin) {
      venueQuery = venueQuery.in('id', allowedVenueIds);
    }

    const { data: venuesData, error: venuesErr } = await venueQuery;
    if (venuesErr) {
      console.error('[GroupDashboard] Venues query error:', venuesErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Authorized Properties' });
    }

    const venues = venuesData || [];
    const venueIds = venues.map((v) => v.id);

    if (venueIds.length === 0) {
      const emptyMetrics = aggregateGroupMetrics([]);
      return res.status(200).json({
        success: true,
        data: {
          ...emptyMetrics,
          is_platform_admin: isSuperAdmin,
          generated_at: new Date().toISOString(),
        },
      });
    }

    const now = new Date();
    const startByVenue = {};
    let earliestStartIso = businessDayStartISO(now, DEFAULT_TIME_ZONE);
    for (const v of venues) {
      const tz = venueTimeZone(v, DEFAULT_TIME_ZONE);
      const startIso = businessDayStartISO(now, tz) || earliestStartIso;
      startByVenue[String(v.id)] = startIso;
      if (startIso && (!earliestStartIso || startIso < earliestStartIso)) {
        earliestStartIso = startIso;
      }
    }

    const paged = (buildQuery, maxRows = 50000) => readAllPages(buildQuery, { maxRows })
      .then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error }));

    const [gamesRes, waitlistRes, tournamentsRes, cageRes, displaysRes] = await Promise.all([
      paged(() => supabase
        .from('commander_games')
        .select('id, venue_id, status, current_players, table_id')
        .in('venue_id', venueIds)
        .in('status', ['waiting', 'running'])),
      paged(() => supabase
        .from('commander_waitlist')
        .select('id, venue_id, status')
        .in('venue_id', venueIds)
        .in('status', ['waiting', 'called'])),
      paged(() => supabase
        .from('commander_tournaments')
        .select('id, venue_id, status, current_entries, players_remaining')
        .in('venue_id', venueIds)
        .in('status', ['registration', 'running', 'paused', 'final_table'])),
      paged(() => supabase
        .from('commander_cash_transactions')
        .select('id, venue_id, amount, type, voided_at, created_at')
        .in('venue_id', venueIds)
        .in('type', ['buy_in', 'add_on', 'time_purchase', 'membership'])
        .gte('created_at', earliestStartIso)),
      paged(() => supabase
        .from('commander_table_displays')
        .select('venue_id, device_id, device_type, is_online, last_heartbeat, config')
        .in('venue_id', venueIds)),
    ]);

    const { data: activeGames, error: gamesErr } = gamesRes;
    const { data: waitlist, error: waitlistErr } = waitlistRes;
    const { data: tournaments, error: tournamentsErr } = tournamentsRes;
    const { data: cageRows, error: cageErr } = cageRes;
    const { data: displayRows, error: displaysErr } = displaysRes;

    if (gamesErr) {
      console.error('[GroupDashboard] Games query error:', gamesErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Active Games' });
    }
    if (waitlistErr) {
      console.error('[GroupDashboard] Waitlist query error:', waitlistErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Waitlist Metrics' });
    }
    if (tournamentsErr) {
      console.error('[GroupDashboard] Tournaments query error:', tournamentsErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Tournament Metrics' });
    }
    if (cageErr) {
      console.error('[GroupDashboard] Cage query error:', cageErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Cage Drop Metrics' });
    }
    if (displaysErr) {
      console.warn('[GroupDashboard] Displays fleet query warning:', displaysErr?.message || displaysErr);
    }

    const filteredCage = (cageRows || []).filter((tx) => {
      if (!tx || tx.voided_at) return false;
      const venueStart = startByVenue[String(tx.venue_id)] || earliestStartIso;
      return !venueStart || (tx.created_at && tx.created_at >= venueStart);
    });

    const aggregated = aggregateGroupMetrics(venues, {
      activeGames: activeGames || [],
      waitlist: waitlist || [],
      tournaments: tournaments || [],
      cageSummary: filteredCage,
      displays: displayRows || [],
    });

    const enrichedProperties = aggregated.properties.map((prop) => ({
      ...prop,
      role: isSuperAdmin ? 'admin' : roleByVenue[String(prop.venue_id)] || staff?.role || 'manager',
    }));

    return res.status(200).json({
      success: true,
      data: {
        ...aggregated,
        properties: enrichedProperties,
        is_platform_admin: isSuperAdmin,
        generated_at: now.toISOString(),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[GroupDashboard] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    console.error('[pages/api/admin/group-dashboard.js]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
