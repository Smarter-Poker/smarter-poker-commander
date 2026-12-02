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
import { guardManager, getUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, addDaysToKey, businessDayRange, DEFAULT_TIME_ZONE } from '../../../src/lib/commander/businessDate';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseAllowlist(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

async function resolveAdminScope(supabase, req, res, staff) {
  const user = await getUser(req, res).catch(() => null);
  const emailAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_EMAILS || process.env.PLATFORM_ADMIN_EMAILS
  );
  const idAllowlist = parseAllowlist(
    process.env.COMMANDER_PLATFORM_ADMIN_IDS || process.env.PLATFORM_ADMIN_IDS
  );

  const userId = user?.id || staff.user_id || staff.linked_user_id || null;
  const appMeta = user?.app_metadata || {};

  let isPlatformAdmin = Boolean(
    staff.role === 'admin' ||
      (user?.email && emailAllowlist.has(user.email.toLowerCase())) ||
      (userId && idAllowlist.has(String(userId).toLowerCase())) ||
      appMeta.role === 'super_admin' ||
      appMeta.is_platform_admin === true ||
      appMeta.platform_admin === true
  );

  if (!isPlatformAdmin && userId) {
    const { data: adminRow } = await supabase
      .from('commander_staff')
      .select('id')
      .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
      .eq('role', 'admin')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle();
    if (adminRow) isPlatformAdmin = true;
  }

  if (isPlatformAdmin) {
    return { isPlatformAdmin: true, authorizedVenueIds: null, roleByVenue: {} };
  }

  const venueIds = new Set();
  const roleByVenue = {};
  if (staff.venue_id !== undefined && staff.venue_id !== null) {
    const vid = String(staff.venue_id);
    venueIds.add(vid);
    roleByVenue[vid] = staff.role || 'manager';
  }

  if (userId) {
    const [{ data: staffRows }, { data: subRows }] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('venue_id, role')
        .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
        .in('role', ['owner', 'manager', 'admin'])
        .eq('is_active', true),
      supabase
        .from('commander_subscriptions')
        .select('venue_id')
        .eq('owner_id', userId)
        .in('status', ['active', 'trialing']),
    ]);

    for (const row of staffRows || []) {
      if (row.venue_id !== null && row.venue_id !== undefined) {
        const vid = String(row.venue_id);
        venueIds.add(vid);
        if (!roleByVenue[vid] || row.role === 'owner') {
          roleByVenue[vid] = row.role;
        }
      }
    }
    for (const row of subRows || []) {
      if (row.venue_id !== null && row.venue_id !== undefined) {
        const vid = String(row.venue_id);
        venueIds.add(vid);
        roleByVenue[vid] = 'owner';
      }
    }
  }

  return {
    isPlatformAdmin: false,
    authorizedVenueIds: Array.from(venueIds),
    roleByVenue,
  };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const { isPlatformAdmin, authorizedVenueIds, roleByVenue } = await resolveAdminScope(
      supabase,
      req,
      res,
      staff
    );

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

    if (venueIds.length > 0) {
      const [gamesRes, waitlistRes, settingsRes, sessionsRes] = await Promise.all([
        supabase
          .from('commander_games')
          .select('id, venue_id, status')
          .in('venue_id', venueIds)
          .in('status', ['waiting', 'running']),
        supabase
          .from('commander_waitlist')
          .select('id, venue_id, status')
          .in('venue_id', venueIds)
          .in('status', ['waiting', 'called']),
        supabase
          .from('commander_venue_settings')
          .select('venue_id, club_logo_url')
          .in('venue_id', venueIds),
        supabase
          .from('commander_table_sessions')
          .select('id, venue_id, player_id, member_id, total_buyin, buyin_amount, duration_minutes, started_at, created_at')
          .in('venue_id', venueIds)
          .gte('created_at', weekStartIso)
          .limit(5000),
      ]);

      gamesRows = gamesRes.data || [];
      waitlistRows = waitlistRes.data || [];
      settingsRows = settingsRes.data || [];
      weekSessionsRows = sessionsRes.data || [];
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

    for (const s of weekSessionsRows) {
      const vid = String(s.venue_id);
      const buyin = Number(s.total_buyin ?? s.buyin_amount ?? 0) || 0;
      const hours = (Number(s.duration_minutes ?? 0) || 0) / 60;
      const playerKey = String(s.member_id || s.player_id || s.id);
      const ts = s.started_at || s.created_at || '';

      if (!weekByVenue[vid]) {
        weekByVenue[vid] = { sessions: 0, players: new Set(), hours: 0, buyin: 0 };
      }
      weekByVenue[vid].sessions += 1;
      weekByVenue[vid].players.add(playerKey);
      weekByVenue[vid].hours += hours;
      weekByVenue[vid].buyin += buyin;
      weekPlayersGlobal.add(`${vid}:${playerKey}`);

      if (ts && ts >= todayStartIso) {
        if (!todayByVenue[vid]) {
          todayByVenue[vid] = { sessions: 0, players: new Set(), buyin: 0 };
        }
        todayByVenue[vid].sessions += 1;
        todayByVenue[vid].players.add(playerKey);
        todayByVenue[vid].buyin += buyin;
        todayPlayersGlobal.add(`${vid}:${playerKey}`);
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
