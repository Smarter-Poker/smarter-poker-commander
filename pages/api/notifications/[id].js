/**
 * Notification Detail API
 * PATCH - Mark notification as read
 * DELETE - Delete a notification
 *
 * NT-P0-1: Resolve verifyStaffSession() FIRST before getUser() so signed-in
 * venue owners and managers can mark read / delete venue notifications without 403.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { isSameVenue } from '../../../src/lib/commander/venueScope';
import { hasPermission } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/[id]');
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

    const { id } = req.query;

    if (!['PATCH', 'DELETE'].includes(req.method)) {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // NT-P0-1: Verify staff session FIRST whenever x-staff-session is present
    let staff = null;
    if (req.headers?.['x-staff-session']) {
      const sessionResult = await verifyStaffSession(req);
      if (sessionResult?.staff) {
        staff = sessionResult.staff;
      }
    }

    // Fall back to Bearer/cookie user if no valid staff session
    let user = null;
    if (!staff) {
      user = await getUser(req, res);
    }

    if (!staff && !user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    // Load the notification and verify ownership
    const { data: notification, error: loadError } = await getSupabase()
      .from('commander_notifications')
      .select('id, player_id, venue_id')
      .eq('id', id)
      .maybeSingle();

    if (loadError) {
      console.warn('Notification load error:', loadError);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
    if (!notification) {
      return res.status(404).json({ success: false, error: 'Notification Not Found' });
    }

    const ownedByVenue = staff ? isSameVenue(staff, notification) : false;
    // 2026-12-09: a row addressed to one player carries that player's read
    // state. Room staff may still retract (DELETE) a message the room sent,
    // but only the addressee marks it read.
    const roomMayMarkRead = ownedByVenue && !notification.player_id;
    let ownedByUser = user && notification.player_id && String(notification.player_id) === String(user.id);

    // If staff session is present for a different venue, still allow mutating own personal row if Bearer matches
    if (!ownedByVenue && !ownedByUser && staff && req.headers?.authorization) {
      const bearerUser = await getUser(req, res);
      if (bearerUser && notification.player_id && String(notification.player_id) === String(bearerUser.id)) {
        ownedByUser = true;
      }
    }

    if (!ownedByVenue && !ownedByUser) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    if (req.method === 'PATCH') {
      if (!ownedByUser && !roomMayMarkRead) {
        return res.status(403).json({ success: false, error: 'Only The Addressee Can Mark This Notification Read' });
      }
      // 2026-12-09: the server sets read_at. A caller-supplied timestamp was
      // stored as sent (any value, any date). `read: false` or an explicit
      // `read_at: null` marks unread; anything else marks read now.
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const markUnread = body.read === false
        || (Object.prototype.hasOwnProperty.call(body, 'read_at') && body.read_at === null);

      const { data, error } = await getSupabase()
        .from('commander_notifications')
        .update({
          read_at: markUnread ? null : new Date().toISOString()
        })
        .eq('id', id)
        .select()
        .maybeSingle();

      if (error) {
        console.warn('Mark read error:', error);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

      return res.status(200).json({ success: true, data: { notification: data } });
    }

    if (req.method === 'DELETE') {
      // 2026-12-10 route audit (CMD-F): any staff session of the room could
      // delete any of its notifications, the record of texts sent to players
      // included. Deleting is done from the Notifications page, which is
      // open to the roles that hold Send Notifications. A player deleting
      // their own notification is unchanged.
      if (!ownedByUser && !hasPermission(staff, 'send_notifications')) {
        return res.status(403).json({ success: false, error: 'Deleting Notifications Is Not Available For Your Role' });
      }
      const { error } = await getSupabase()
        .from('commander_notifications')
        .delete()
        .eq('id', id);

      if (error) {
        console.warn('Delete error:', error);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

      return res.status(200).json({ success: true });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/commander/notifications/[id].js]', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
