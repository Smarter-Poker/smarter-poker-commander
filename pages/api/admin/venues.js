/**
 * Admin Venues API
 * GET /api/commander/admin/venues - List authorized Commander venues with live/today/week KPIs
 *
 * Wave 5E hardening:
 *  - Strict multi-tenant isolation: Platform Super-Admins see all commander_enabled
 *    venues; venue owners/managers see ONLY their own authorized venues.
 *  - Computes real live active games, waitlist count, today's sessions/players/buyins,
 *    and 7-day trends so MultiVenueDashboard never shows permanently-0 KPIs.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { resolveAdminScope } from '../../../src/lib/commander/adminAuth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, addDaysToKey, businessDayRange, DEFAULT_TIME_ZONE } from '../../../src/lib/commander/businessDate';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/venues');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const scope = await resolveAdminScope(req, res, supabase);
    if (!scope.ok) {
      return res.status(scope.status || 401).json({ success: false, error: scope.error });
    }
    const { isSuperAdmin: isPlatformAdmin, allowedVenueIds: authorizedVenueIds, roleByVenue, staff } = scope;

    if (!isPlatformAdmin && (!authorizedVenueIds || authorizedVenueIds.length === 0)) {
      return res.status(200).json({
        success: true,
        data: {
          venues: [],
          summary: {
            total: 0,
            total_venues: 0,
            by_tier: {},
            total_active_games: 0,
            total_waitlist: 0,
            today: { sessions: 0, players: 0, buyin: 0 },
            week: { sessions: 0, players: 0, hours: 0, buyin: 0 },
          },
          is_platform_admin: false,
        },
      });
    }

    let venueQuery = supabase
      .from('poker_venues')
      .select('id, name, city, state, timezone, commander_tier, commander_activated_at')
      .eq('commander_enabled', true)
      .order('name');

    if (!isPlatformAdmin) {
      venueQuery = venueQuery.in('id', authorizedVenueIds);
    }

    const { data, error } = await venueQuery;
    if (error) {
      return res.status(500).json({ success: false, error: 'Failed To Load Venues' });
    }

    const baseVenues = data || [];
    const venueIds = baseVenues.map((v) => v.id);

    // Date boundaries using venue-safe businessDate helpers
    const todayKey = businessDateKey(new Date(), DEFAULT_TIME_ZONE);
    const weekStartKey = addDaysToKey(todayKey, -6);
    const { start: todayStartIso } = businessDayRange(todayKey, DEFAULT_TIME_ZONE);
    const { start: weekStartIso } = businessDayRange(weekStartKey, DEFAULT_TIME_ZONE);

    // Fetch live metrics in parallel for all authorized venues
    let gamesRows = [];
    let waitlistRows = [];
    let settingsRows = [];
    let weekSessionsRows = [];
    let weekCashRows = [];

    if (venueIds.length > 0) {
      const paged = (buildQuery, maxRows = 50000) => readAllPages(buildQuery, { maxRows })
        .then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error }));

      const [gamesRes, waitlistRes, settingsRes, sessionsRes, cashRes] = await Promise.all([
        paged(() => supabase
          .from('commander_games')
          .select('id, venue_id, status')
          .in('venue_id', venueIds)
          .in('status', ['waiting', 'running'])),
        paged(() => supabase
          .from('commander_waitlist')
          .select('id, venue_id, status')
          .in('venue_id', venueIds)
          .in('status', ['waiting', 'called'])),
        supabase
          .from('commander_venue_settings')
          .select('venue_id, club_logo_url')
          .in('venue_id', venueIds)
          .limit(1000),
        // Real columns on commander_table_sessions: started_at (not created_at), member_id (not player_id)
        paged(() => supabase
          .from('commander_table_sessions')
          .select('id, venue_id, member_id, duration_minutes, total_charge, started_at, ended_at')
          .in('venue_id', venueIds)
          .gte('started_at', weekStartIso)),
        // Real cash/buy-in totals live on commander_cash_transactions
        paged(() => supabase
          .from('commander_cash_transactions')
          .select('id, venue_id, amount, type, voided_at, created_at')
          .in('venue_id', venueIds)
          .in('type', ['buy_in', 'add_on', 'time_purchase', 'membership'])
          .gte('created_at', weekStartIso)),
      ]);

      for (const [label, qRes] of [
        ['games', gamesRes],
        ['waitlist', waitlistRes],
        ['settings', settingsRes],
        ['sessions', sessionsRes],
        ['cash_transactions', cashRes],
      ]) {
        if (qRes?.error) {
          console.warn(`[admin/venues] ${label} query error:`, qRes.error.message || qRes.error);
          return res.status(500).json({ success: false, error: 'Failed To Load Venue Metrics' });
        }
      }

      gamesRows = gamesRes.data || [];
      waitlistRows = waitlistRes.data || [];
      settingsRows = settingsRes.data || [];
      weekSessionsRows = sessionsRes.data || [];
      weekCashRows = (cashRes.data || []).filter((t) => !t.voided_at);
    }

    const logoByVenue = {};
    for (const row of settingsRows) {
      if (row.club_logo_url) logoByVenue[String(row.venue_id)] = row.club_logo_url;
    }

    const activeGamesByVenue = {};
    for (const g of gamesRows) {
      const vid = String(g.venue_id);
      activeGamesByVenue[vid] = (activeGamesByVenue[vid] || 0) + 1;
    }

    const waitlistByVenue = {};
    for (const w of waitlistRows) {
      const vid = String(w.venue_id);
      waitlistByVenue[vid] = (waitlistByVenue[vid] || 0) + 1;
    }

    const todayByVenue = {};
    const weekByVenue = {};
    const todayPlayersGlobal = new Set();
    const weekPlayersGlobal = new Set();
    const nowMs = Date.now();

    for (const s of weekSessionsRows) {
      const vid = String(s.venue_id);
      let mins = Number(s.duration_minutes);
      if (!Number.isFinite(mins) || mins <= 0) {
        const sMs = s.started_at ? new Date(s.started_at).getTime() : NaN;
        const eMs = s.ended_at ? new Date(s.ended_at).getTime() : nowMs;
        mins = Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs ? (eMs - sMs) / 60000 : 0;
      }
      const hours = mins / 60;
      const playerKey = String(s.member_id || s.id);
      const ts = s.started_at || '';

      if (!weekByVenue[vid]) {
        weekByVenue[vid] = { sessions: 0, players: new Set(), hours: 0, buyin: 0 };
      }
      weekByVenue[vid].sessions += 1;
      weekByVenue[vid].players.add(playerKey);
      weekByVenue[vid].hours += hours;
      weekPlayersGlobal.add(`${vid}:${playerKey}`);

      if (ts && ts >= todayStartIso) {
        if (!todayByVenue[vid]) {
          todayByVenue[vid] = { sessions: 0, players: new Set(), buyin: 0 };
        }
        todayByVenue[vid].sessions += 1;
        todayByVenue[vid].players.add(playerKey);
        todayPlayersGlobal.add(`${vid}:${playerKey}`);
      }
    }

    for (const tx of weekCashRows) {
      const vid = String(tx.venue_id);
      const amt = Number(tx.amount) || 0;
      if (!weekByVenue[vid]) {
        weekByVenue[vid] = { sessions: 0, players: new Set(), hours: 0, buyin: 0 };
      }
      weekByVenue[vid].buyin += amt;

      if (tx.created_at && tx.created_at >= todayStartIso) {
        if (!todayByVenue[vid]) {
          todayByVenue[vid] = { sessions: 0, players: new Set(), buyin: 0 };
        }
        todayByVenue[vid].buyin += amt;
      }
    }

    const by_tier = {};
    let totalActiveGames = 0;
    let totalWaitlist = 0;
    let totalTodaySessions = 0;
    let totalTodayBuyin = 0;
    let totalWeekSessions = 0;
    let totalWeekHours = 0;
    let totalWeekBuyin = 0;

    const venues = baseVenues.map((v) => {
      const vid = String(v.id);
      const tier = v.commander_tier || 'unknown';
      by_tier[tier] = (by_tier[tier] || 0) + 1;

      const activeGames = activeGamesByVenue[vid] || 0;
      const waitlistCount = waitlistByVenue[vid] || 0;
      const t = todayByVenue[vid] || { sessions: 0, players: new Set(), buyin: 0 };
      const w = weekByVenue[vid] || { sessions: 0, players: new Set(), hours: 0, buyin: 0 };

      totalActiveGames += activeGames;
      totalWaitlist += waitlistCount;
      totalTodaySessions += t.sessions;
      totalTodayBuyin += t.buyin;
      totalWeekSessions += w.sessions;
      totalWeekHours += w.hours;
      totalWeekBuyin += w.buyin;

      return {
        ...v,
        logo_url: logoByVenue[vid] || null,
        role: isPlatformAdmin ? 'admin' : roleByVenue[vid] || staff.role || 'manager',
        stats: {
          active_games: activeGames,
          waitlist_count: waitlistCount,
          today: {
            sessions: t.sessions,
            players: t.players.size,
            buyin: Math.round(t.buyin),
          },
          week: {
            sessions: w.sessions,
            players: w.players.size,
            hours: Math.round(w.hours * 10) / 10,
            buyin: Math.round(w.buyin),
          },
        },
      };
    });

    const summary = {
      total: venues.length,
      total_venues: venues.length,
      by_tier,
      total_active_games: totalActiveGames,
      total_waitlist: totalWaitlist,
      today: {
        sessions: totalTodaySessions,
        players: todayPlayersGlobal.size,
        buyin: Math.round(totalTodayBuyin),
      },
      week: {
        sessions: totalWeekSessions,
        players: weekPlayersGlobal.size,
        hours: Math.round(totalWeekHours * 10) / 10,
        buyin: Math.round(totalWeekBuyin),
      },
    };

    return res.status(200).json({
      success: true,
      data: {
        venues,
        summary,
        is_platform_admin: isPlatformAdmin,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
