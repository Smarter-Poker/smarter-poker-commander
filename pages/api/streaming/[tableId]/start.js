/**
 * Start Stream API
 * POST /api/commander/streaming/:tableId/start
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' }
      });
    }

    const { tableId } = req.query;
    const { venue_id, platforms = ['youtube'], delay_minutes = 15, overlay_config } = req.body || {};

    if (!tableId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Table ID Required' }
      });
    }

    // Reject cross-venue body venue_id immediately (ST-P0-1)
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

      // Check if stream already live for this table
      const { data: existing } = await getSupabase()
        .from('commander_streams')
        .select('id')
        .eq('table_id', tableId)
        .eq('venue_id', targetVenueId)
        .eq('status', 'live')
        .maybeSingle();

      if (existing) {
        return res.status(400).json({
          success: false,
          error: { code: 'ALREADY_STREAMING', message: 'Table Is Already Streaming' }
        });
      }

      // Preserve saved config (platforms/delay_minutes/overlay_config) on existing rows
      const { data: existingRow, error: existingError } = await getSupabase()
        .from('commander_streams')
        .select('id')
        .eq('table_id', tableId)
        .eq('venue_id', targetVenueId)
        .maybeSingle();

      if (existingError) throw existingError;

      const resolvedDelay = delay_minutes !== undefined && delay_minutes !== null ? Number(delay_minutes) : 15;

      let stream;
      if (existingRow) {
        const { data, error } = await getSupabase()
          .from('commander_streams')
          .update({
            status: 'live',
            started_at: new Date().toISOString(),
            ended_at: null
          })
          .eq('id', existingRow.id)
          .eq('venue_id', targetVenueId)
          .select()
          .maybeSingle();
        if (error) throw error;
        stream = data;
      } else {
        const { data, error } = await getSupabase()
          .from('commander_streams')
          .insert({
            venue_id: targetVenueId,
            table_id: tableId,
            status: 'live',
            platforms: Array.isArray(platforms) ? platforms : ['youtube'],
            delay_minutes: Number.isFinite(resolvedDelay) ? resolvedDelay : 15,
            overlay_config: overlay_config && typeof overlay_config === 'object' ? overlay_config : {},
            started_at: new Date().toISOString(),
            viewer_count: 0
          })
          .select()
          .maybeSingle();
        if (error) throw error;
        stream = data;
      }

      return res.status(200).json({
        success: true,
        data: { stream }
      });
    } catch (error) {
      console.warn('Start stream error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Start Stream' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
