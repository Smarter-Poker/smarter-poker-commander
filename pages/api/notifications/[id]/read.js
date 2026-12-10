/**
 * Mark Notification Read API
 * PATCH /api/commander/notifications/:id/read
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/[id]/read');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to the notification's venue
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    if (req.method !== 'PATCH') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only PATCH Allowed' }
      });
    }

    const { id } = req.query;

    try {
      const { data: target, error: loadError } = await getSupabase()
        .from('commander_notifications')
        .select('id, venue_id, player_id')
        .eq('id', id)
        .maybeSingle();

      if (loadError) throw loadError;

      if (!target) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Notification Not Found' }
        });
      }

      if (denyCrossVenue(res, _staff, target, 'Notification')) return;
      // 2026-12-10 route audit (CMD-F): PATCH /api/notifications/[id] lets
      // the room mark only its own room-level notifications read; this route
      // marked a player's notification read for them. Same rule here.
      if (target.player_id) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only The Addressee Can Mark This Notification Read' }
        });
      }

      const { data: notification, error } = await getSupabase()
        .from('commander_notifications')
        .update({
          read_at: new Date().toISOString()
        })
        .eq('id', id)
        .eq('venue_id', _staff.venue_id)
        .select()
        .maybeSingle();

      if (error) throw error;

      return res.status(200).json({
        success: true,
        data: { notification }
      });
    } catch (error) {
      console.warn('Mark read error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Mark As Read' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
