/**
 * Mark All Notifications Read API
 * POST - Mark all notifications as read within caller's scope
 *
 * NT-P0-1: Resolve verifyStaffSession() FIRST before getUser() so signed-in
 * venue owners and managers mark their venue's notifications as read.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/mark-all-read');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // NT-P0-1: Check verified staff session FIRST whenever x-staff-session is present
    let staff = null;
    let user = null;
    const preferPersonal = req.query?.scope === 'personal' || req.body?.scope === 'personal';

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
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    let query = getSupabase()
      .from('commander_notifications')
      .update({
        read_at: new Date().toISOString()
      })
      .is('read_at', null);

    if (staff) {
      // 2026-12-09: only the room's own rows. A row addressed to one player
      // stays unread until that player reads it; marking the room read used
      // to clear every player's unread badge for messages the room sent.
      query = query.eq('venue_id', staff.venue_id).is('player_id', null);
    } else {
      query = query.eq('player_id', user.id);
    }

    const { data, error } = await query.select();

    if (error) {
      console.warn('Mark all read error:', error);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

    return res.status(200).json({
      success: true,
      data: {
        updated_count: data?.length || 0,
        scope: staff ? 'venue' : 'personal'
      }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/commander/notifications/mark-all-read.js]', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
