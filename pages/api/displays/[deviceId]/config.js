/**
 * Display Config API
 * GET /api/commander/displays/:deviceId/config - Get display config
 * PATCH /api/commander/displays/:deviceId/config - Update display config
 * DELETE /api/commander/displays/:deviceId/config - Remove display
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
        const key = requireServiceRoleKey('displays/[deviceId]/config');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Auth guard: require staff auth
    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    const { deviceId } = req.query;

    if (req.method === 'GET') {
      return handleGet(req, res, deviceId, _staff);
    } else if (req.method === 'PATCH') {
      // 2026-07-25 audit fix: pass the verified staff for venue scoping
      return handlePatch(req, res, deviceId, _staff);
    } else if (req.method === 'DELETE') {
      return handleDelete(req, res, deviceId, _staff);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, deviceId, staff) {
  try {
    const { data: display, error } = await getSupabase()
      .from('commander_table_displays')
      .select(`
        *,
        commander_tables (
          id,
          table_number,
          table_name
        )
      `)
      .eq('device_id', deviceId)
      .maybeSingle();

    if (error) {
      console.warn('Get config query error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Get Config' }
      });
    }

    if (!display) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' }
      });
    }

    if (denyCrossVenue(res, staff, display, 'Display')) return;

    return res.status(200).json({
      success: true,
      data: { display }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[displays/config] Get config error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Get Config' }
    });
  }
}

async function handlePatch(req, res, deviceId, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const {
    table_id,
    device_name,
    device_type,
    display_mode,
    rotation_screens,
    rotation_interval,
    config
  } = body;

  try {
    // 2026-07-25 audit fix: the display must belong to the staff member's
    // venue - a valid session at any venue could previously edit any display.
    const { data: existing, error: loadError } = await getSupabase()
      .from('commander_table_displays')
      .select('id, venue_id')
      .eq('device_id', deviceId)
      .maybeSingle();

    if (loadError) {
      console.warn('Load display for patch error:', loadError.message || loadError);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load Display' }
      });
    }

    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' }
      });
    }
    if (denyCrossVenue(res, staff, existing, 'Display')) return;

    // Validate table_id belongs to this venue when non-null
    if (table_id !== undefined && table_id !== null && table_id !== '') {
      const { data: tableRow, error: tableErr } = await getSupabase()
        .from('commander_tables')
        .select('id, venue_id')
        .eq('id', table_id)
        .maybeSingle();

      if (tableErr) {
        console.warn('Validate display table_id error:', tableErr.message || tableErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Validate Table' }
        });
      }
      if (!tableRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Not Found' }
        });
      }
      if (denyCrossVenue(res, staff, tableRow, 'Table')) return;
    }

    // 2026-07-25 audit fix: dropped updated_at - commander_table_displays has
    // no such column and the write errored against production.
    const updates = {};

    if (table_id !== undefined) updates.table_id = table_id || null;
    if (device_name !== undefined) updates.device_name = device_name;
    if (device_type !== undefined) updates.device_type = device_type;
    if (display_mode !== undefined) updates.display_mode = display_mode;
    if (rotation_screens !== undefined) updates.rotation_screens = rotation_screens;
    if (rotation_interval !== undefined) updates.rotation_interval = rotation_interval;
    if (config !== undefined) updates.config = config;

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Fields To Update' }
      });
    }

    const { data: display, error } = await getSupabase()
      .from('commander_table_displays')
      .update(updates)
      .eq('device_id', deviceId)
      .eq('venue_id', existing.venue_id)
      .select()
      .maybeSingle();

    if (error) {
      console.warn('Update config DB error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Update Config' }
      });
    }

    if (!display) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' }
      });
    }

    return res.status(200).json({
      success: true,
      data: { display }
    });
  } catch (error) {
    console.warn('Update config error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update Config' }
    });
  }
}

async function handleDelete(req, res, deviceId, staff) {
  try {
    // 2026-07-25 audit fix: the display must belong to the staff member's venue
    const { data: existing, error: loadError } = await getSupabase()
      .from('commander_table_displays')
      .select('id, venue_id')
      .eq('device_id', deviceId)
      .maybeSingle();

    if (loadError) {
      console.warn('Load display for delete error:', loadError.message || loadError);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load Display' }
      });
    }

    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' }
      });
    }
    if (denyCrossVenue(res, staff, existing, 'Display')) return;

    const { error } = await getSupabase()
      .from('commander_table_displays')
      .delete()
      .eq('device_id', deviceId)
      .eq('venue_id', existing.venue_id);

    if (error) throw error;

    return res.status(200).json({
      success: true,
      data: { message: 'Display Removed' }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Delete display error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Remove Display' }
    });
  }
}
