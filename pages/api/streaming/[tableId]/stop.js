/**
 * Mark Table Off Air API (records only; the video itself runs in OBS or vMix)
 * POST /api/commander/streaming/:tableId/stop
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('streaming/[tableId]/stop');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to table's venue
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Auth guard: require staff auth
    const _staff = await guardStaff(req, res);
    if (!_staff) return;
    // 2026-12-10 route audit: any staff session could start, stop or
    // reconfigure a table stream (hole-card display included). The Streaming
    // screen is open to owner, manager, dual rate and floor only.
    if (denyUnlessRole(res, _staff, SUPERVISOR_ROLES, 'Marking A Table Off Air')) return;

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' }
      });
    }

    const { tableId } = req.query;
    const { venue_id } = req.body || {};

    if (!tableId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Table ID Required' }
      });
    }

    // Reject explicit cross-venue body parameter immediately (ST-P0-1)
    if (venue_id !== undefined && venue_id !== null && venue_id !== '') {
      if (denyCrossVenue(res, _staff, { venue_id }, 'Stream')) return;
    }

    try {
      // Verify table exists and belongs to the verified staff member's venue (ST-P0-1)
      const { data: table, error: tableError } = await getSupabase()
        .from('commander_tables')
        .select('id, venue_id')
        .eq('id', tableId)
        .maybeSingle();

      if (tableError) throw tableError;
      if (!table) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Not Found' }
        });
      }

      if (denyCrossVenue(res, _staff, table, 'Table')) return;
      const targetVenueId = table.venue_id;

      const { data: stream, error } = await getSupabase()
        .from('commander_streams')
        .update({
          status: 'offline',
          ended_at: new Date().toISOString()
        })
        .eq('table_id', tableId)
        .eq('venue_id', targetVenueId)
        .eq('status', 'live')
        .select()
        .maybeSingle();

      if (error) throw error;

      // .maybeSingle() returns { data: null, error: null } when no live row matched (ST-P0-4)
      if (!stream) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Is Not Marked Live' }
        });
      }

      return res.status(200).json({
        success: true,
        data: { stream }
      });
    } catch (error) {
      console.warn('Stop stream error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Mark Table Off Air' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
