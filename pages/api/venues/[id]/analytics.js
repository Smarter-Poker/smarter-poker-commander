/**
 * Venue Analytics API - GET /api/commander/venues/[id]/analytics
 * Returns analytics summary for a venue
 *
 * Security & Timezone Hardening (Round 2A):
 *  - Supports BOTH PIN staff (`x-staff-session` via `guardStaff` + `denyCrossVenue`)
 *    AND Bearer JWT staff (`requireStaff`) so PIN terminals are never locked out
 *  - Computes `today`, `week`, and `month` ranges in the venue's IANA timezone
 *    using `fetchVenueTimeZone`, `businessDateKey`, `addDaysToKey`, and `businessDayRange`
 *  - Checks `{ error }` on all parallel queries and sets `Cache-Control: private, no-store`
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, requireStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../../src/lib/commander/roleGuard';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { businessDateKey, addDaysToKey, businessDayRange } from '../../../../src/lib/commander/businessDate';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('venues/[id]/analytics');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const { id: venueId } = req.query;
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' },
      });
    }

    // Support both PIN-terminal `x-staff-session` and Bearer JWT `requireStaff`
    let staff = null;
    if (req.headers['x-staff-session']) {
      staff = await guardStaff(req, res);
      if (!staff) return;
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;
    } else {
      staff = await requireStaff(req, res, venueId);
      if (!staff) return;
    }

    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Venue Analytics')) return;

    try {
      const { period = 'today' } = req.query;
      const supabase = getSupabase();
      const { timeZone: tz, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
      const todayKey = businessDateKey(new Date(), tz, rolloverHour);

      let startDateKey;
      switch (period) {
        case 'week':
          startDateKey = addDaysToKey(todayKey, -6);
          break;
        case 'month':
          startDateKey = `${todayKey.slice(0, 7)}-01`;
          break;
        case 'today':
        default:
          startDateKey = todayKey;
          break;
      }

      const { start: dateFrom } = businessDayRange(startDateKey, tz, rolloverHour);

      const safePaged = (buildQuery, maxRows = 50000) =>
        readAllPages(buildQuery, { maxRows }).then(
          ({ rows }) => ({ data: rows, error: null }),
          (error) => ({ data: null, error })
        );

      // Fetch data in parallel with keyset pagination so busy venues never truncate at 1,000 rows
      const [
        tablesResult,
        gamesResult,
        waitlistResult,
        sessionsResult,
        tournamentsResult,
        analyticsResult,
      ] = await Promise.all([
        safePaged(() =>
          supabase
            .from('commander_tables')
            .select('id, status')
            .eq('venue_id', venueId)
        ),

        safePaged(() =>
          supabase
            .from('commander_games')
            .select('id, game_type, stakes, status, player_count:current_players, max_players')
            .eq('venue_id', venueId)
            .in('status', ['waiting', 'running'])
        ),

        safePaged(() =>
          supabase
            .from('commander_waitlist')
            .select('id, game_type, stakes, status')
            .eq('venue_id', venueId)
            .eq('status', 'waiting')
        ),

        safePaged(() =>
          supabase
            .from('commander_player_sessions')
            .select('id, status, check_in_at, total_time_minutes')
            .eq('venue_id', venueId)
            .gte('check_in_at', dateFrom)
        ),

        safePaged(() =>
          supabase
            .from('commander_tournaments')
            .select('id, status, current_entries, buyin_amount')
            .eq('venue_id', venueId)
            .gte('scheduled_start', dateFrom)
        ),

        safePaged(() =>
          supabase
            .from('commander_analytics_daily')
            .select('*')
            .eq('venue_id', venueId)
            .gte('date', startDateKey)
        ),
      ]);

      const queryErrors = [
        ['commander_tables', tablesResult.error],
        ['commander_games', gamesResult.error],
        ['commander_waitlist', waitlistResult.error],
        ['commander_player_sessions', sessionsResult.error],
        ['commander_tournaments', tournamentsResult.error],
        ['commander_analytics_daily', analyticsResult.error],
      ].filter(([, err]) => Boolean(err));

      if (queryErrors.length > 0) {
        for (const [table, err] of queryErrors) {
          console.error(`[venues/analytics] ${table} read failed`, { venueId, code: err.code, message: err.message });
        }
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Analytics' },
        });
      }

      const tables = tablesResult.data || [];
      const games = gamesResult.data || [];
      const waitlist = waitlistResult.data || [];
      const sessions = sessionsResult.data || [];
      const tournaments = tournamentsResult.data || [];
      const dailyAnalytics = sortRows(analyticsResult.data || [], [['date', 'desc']]).slice(0, 31);

      // Compute summary
      const activeTables = tables.filter((t) => t.status === 'active').length;
      const totalTables = tables.length;
      const runningGames = games.filter((g) => g.status === 'running').length;
      const totalSeated = games.reduce((sum, g) => sum + (g.player_count || 0), 0);
      const totalCapacity = games.reduce((sum, g) => sum + (g.max_players || 0), 0);
      const waitingPlayers = waitlist.length;
      const totalSessions = sessions.length;
      const activeSessions = sessions.filter((s) => s.status === 'active').length;
      const avgSessionMinutes =
        sessions.length > 0
          ? Math.round(sessions.reduce((sum, s) => sum + (s.total_time_minutes || 0), 0) / sessions.length)
          : 0;
      const tournamentsToday = tournaments.length;
      const tournamentEntries = tournaments.reduce((sum, t) => sum + (t.current_entries || 0), 0);

      return res.status(200).json({
        success: true,
        data: {
          summary: {
            period,
            timezone: tz,
            startDate: startDateKey,
            activeTables,
            totalTables,
            runningGames,
            totalSeated,
            totalCapacity,
            occupancyRate: totalCapacity > 0 ? Math.round((totalSeated / totalCapacity) * 100) : 0,
            waitingPlayers,
            totalSessions,
            activeSessions,
            avgSessionMinutes,
            tournamentsToday,
            tournamentEntries,
          },
          games,
          waitlistByGame: waitlist.reduce((acc, w) => {
            const key = `${w.game_type}-${w.stakes}`;
            acc[key] = (acc[key] || 0) + 1;
            return acc;
          }, {}),
          dailyAnalytics,
        },
      });
    } catch (error) {
      console.warn('Venue analytics error:', error?.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Analytics' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
