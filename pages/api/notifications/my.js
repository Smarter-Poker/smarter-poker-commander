/**
 * Player & Venue Notifications API
 * GET /api/commander/notifications/my
 *
 * NT-P0-1: Resolve verifyStaffSession() FIRST (whenever x-staff-session is present)
 * so signed-in venue owners & managers see venue notifications instead of only
 * personal player_id rows. Falls back to Bearer/cookie getUser() for players.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { hasPermission } from '../../../src/lib/commander/roleGuard';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/my');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    // NT-P0-1: Check verified staff session FIRST so signed-in owners/managers
    // calling via commanderFetch (which sends both x-staff-session + Bearer)
    // receive venue-scoped notifications rather than personal player rows.
    let staff = null;
    let user = null;
    const preferPersonal = req.query?.scope === 'personal';

    if (!preferPersonal && req.headers?.['x-staff-session']) {
      const sessionResult = await verifyStaffSession(req);
      if (sessionResult?.staff) {
        staff = sessionResult.staff;
      }
    }

    if (!staff) {
      user = await getUser(req, res);
    }

    if (!staff && !user) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
      });
    }

    try {
      const { unread_only, channel, status, notification_type, type, limit = 50 } = req.query || {};
      const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
      const filterType = notification_type || type;

      let query = getSupabase()
        .from('commander_notifications')
        .select(`
          *,
          poker_venues (id, name)
        `)
        .order('created_at', { ascending: false })
        .limit(parsedLimit);

      if (staff) {
        query = query.eq('venue_id', staff.venue_id);
        // Route audit 2026-12-10 (CMD-G): the room's whole log (texts sent to
        // players, with their wording) is the Notifications page, which needs
        // Send Notifications. Any other staff session gets the room-wide rows
        // only, the same rows its unread count already counts.
        if (!hasPermission(staff, 'send_notifications')) query = query.is('player_id', null);
      } else {
        query = query.eq('player_id', user.id);
      }

      if (unread_only === 'true') {
        query = query.is('read_at', null);
        // 2026-12-09: a row addressed to one player is that player's to read;
        // the room's unread view holds only room-addressed rows.
        if (staff) query = query.is('player_id', null);
      }
      if (channel && channel !== 'all') {
        query = query.eq('channel', channel);
      }
      if (status && status !== 'all') {
        query = query.eq('status', status);
      }
      if (filterType && filterType !== 'all') {
        query = query.eq('notification_type', filterType);
      }

      const { data: notifications, error } = await query;
      if (error) throw error;

      // Count unread with the same scope
      let countQuery = getSupabase()
        .from('commander_notifications')
        .select('id', { count: 'exact', head: true })
        .is('read_at', null);
      if (staff) {
        // 2026-12-09: the room's count is the room's own unread rows. Rows
        // addressed to one player (a waitlist call, a booking request, a
        // composer message) count for that player, never for every staff
        // member of the room that sent them.
        countQuery = countQuery.eq('venue_id', staff.venue_id).is('player_id', null);
      } else {
        countQuery = countQuery.eq('player_id', user.id);
      }
      const { count: unreadCount, error: countError } = await countQuery;
      if (countError) throw countError;

      return res.status(200).json({
        success: true,
        data: {
          notifications: notifications || [],
          unread_count: unreadCount || 0,
          scope: staff ? 'venue' : 'personal'
        }
      });
    } catch (error) {
      console.warn('Get notifications error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Notifications' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
