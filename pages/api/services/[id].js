/**
 * Commander Service Request API - GET/PATCH /api/commander/services/:id
 * Get or update a service request
 * Reference: Phase 2 - Service Requests
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardUser, getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('services/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const VALID_STATUSES = ['pending', 'acknowledged', 'in_progress', 'completed', 'cancelled'];

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Request ID Required' }
      });
    }

    switch (req.method) {
      case 'GET':
        return handleGet(req, res, id);
      case 'PATCH': {
        // 2026-07-25 audit fix: use the staff object resolved by the guard -
        // the old handlePatch re-queried commander_staff by sessionData.id,
        // which is undefined for owner sessions.
        const staff = await guardStaff(req, res);
        if (!staff) return;
        return handlePatch(req, res, id, staff);
      }
      case 'DELETE':
        // 2026-07-25 audit fix: allow the requesting player to cancel their
        // own service request (Bearer user), as the player UI expects.
        return handleDelete(req, res, id);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, requestId) {
  try {
    // Require either verified staff session (venue-scoped) or authenticated player (owner-only)
    let staff = null;
    let user = null;
    try {
      const staffRes = await verifyStaffSession(req);
      if (!staffRes.error && staffRes.staff) staff = staffRes.staff;
    } catch { /* fall through to player auth */ }

    if (!staff) {
      try {
        user = await getUser(req, res);
      } catch { /* unauthenticated */ }
    }

    if (!staff && !user) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
      });
    }

    const { data: request, error } = await getSupabase()
      .from('commander_service_requests')
      .select(`
        *,
        commander_games (
          id,
          game_type,
          stakes,
          commander_tables!commander_games_table_id_fkey (
            table_number,
            table_name
          )
        ),
        commander_seats (
          seat_number
        ),
        commander_staff (
          id,
          role,
          profiles (
            display_name
          )
        )
      `)
      .eq('id', requestId)
      .maybeSingle();

    if (error) {
      console.warn('Commander service GET query error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Service Request' }
      });
    }

    if (!request) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Service Request Not Found' }
      });
    }

    if (staff) {
      if (denyCrossVenue(res, staff, request, 'Service Request')) return;
    } else if (!request.player_id || String(request.player_id) !== String(user.id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Can Only View Your Own Service Requests' }
      });
    }

    const safeRequest = staff
      ? request
      : (() => {
          const { notes: _staffNotes, ...rest } = request;
          return rest;
        })();

    return res.status(200).json({
      success: true,
      data: { request: safeRequest }
    });
  } catch (error) {
    console.warn('Commander service GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePatch(req, res, requestId, staff) {
  try {
    // 2026-07-25 audit fix: staff is the verified object from guardStaff -
    // no re-query by sessionData.id (undefined for owner sessions).
    if (!staff) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' }
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { status, assigned_to, notes } = body;

    // Get current request
    const { data: request, error: fetchError } = await getSupabase()
      .from('commander_service_requests')
      .select('*')
      .eq('id', requestId)
      .maybeSingle();

    if (fetchError) {
      console.warn('Commander service PATCH fetch error:', fetchError.message || fetchError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Service Request' }
      });
    }

    if (!request) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Service Request Not Found' }
      });
    }

    // Fail-closed cross-venue write protection
    if (denyCrossVenue(res, staff, request, 'Service Request')) return;

    const updates = {};

    if (status !== undefined) {
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `Invalid Status. Must Be: ${VALID_STATUSES.join(', ')}` }
        });
      }
      const repeat = request.status === status && assigned_to === undefined && notes === undefined;
      if (!repeat && ['completed', 'cancelled'].includes(request.status)) {
        return res.status(409).json({ success: false, error: { message: 'This Request Is Already Closed' } });
      }
      if (repeat) {
        if (status === 'acknowledged' && request.assigned_to && String(request.assigned_to) !== String(staff.id)) {
          return res.status(409).json({ success: false, error: { message: 'Another Operator Claimed This Request' } });
        }
        return res.status(200).json({ success: true, data: { request } });
      }
      // Subscription owners without a staff row carry a profile ID, which cannot own the staff foreign key.
      const hasStaffRow = staff.id && !(staff.role === 'owner' && staff.id === staff.user_id);
      if (status === 'acknowledged' && hasStaffRow && !request.assigned_to) updates.assigned_to = staff.id;
      updates.status = status;

      // Set timestamps based on status
      if (status === 'acknowledged' && !request.acknowledged_at) {
        updates.acknowledged_at = new Date().toISOString();
      }
      if (status === 'completed' && !request.completed_at) {
        updates.completed_at = new Date().toISOString();
      }
    }

    if (assigned_to !== undefined) {
      if (assigned_to !== null) {
        const assignee = await getSupabase().from('commander_staff').select('id')
          .eq('venue_id', request.venue_id).eq('id', assigned_to).eq('is_active', true).maybeSingle();
        if (assignee.error) throw assignee.error;
        if (!assignee.data) return res.status(400).json({ success: false, error: { message: 'Choose Active Staff In This Room' } });
      }
      updates.assigned_to = assigned_to;
    }
    if (notes !== undefined) updates.notes = notes;

    if (Object.keys(updates || {}).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields To Update' }
      });
    }

    const { data: updated, error: updateError } = await getSupabase()
      .from('commander_service_requests')
      .update(updates)
      .eq('id', requestId)
      .eq('venue_id', request.venue_id)
      .eq('status', request.status)
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Commander service PATCH error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Service Request' }
      });
    }

    if (!updated) return res.status(409).json({ success: false, error: { message: 'Another Operator Updated This Request' } });
    return res.status(200).json({
      success: true,
      data: { request: updated }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander service PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

// 2026-07-25 audit fix: player cancels their own service request. Identity
// comes from the verified Bearer/cookie user, never the request body.
async function handleDelete(req, res, requestId) {
  try {
    const user = await guardUser(req, res);
    if (!user) return;

    const { data: request, error: fetchError } = await getSupabase()
      .from('commander_service_requests')
      .select('id, player_id, status')
      .eq('id', requestId)
      .maybeSingle();

    if (fetchError || !request) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Service Request Not Found' }
      });
    }

    if (String(request.player_id) !== String(user.id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Can Only Cancel Your Own Service Requests' }
      });
    }

    if (['completed', 'cancelled'].includes(request.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STATE', message: 'Request Is Already Closed' }
      });
    }

    const { data: updated, error: updateError } = await getSupabase()
      .from('commander_service_requests')
      .update({ status: 'cancelled' })
      .eq('id', requestId)
      .eq('player_id', user.id)
      .eq('status', request.status)
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Commander service DELETE error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Cancel Service Request' }
      });
    }

    if (!updated) return res.status(409).json({ success: false, error: { message: 'Request Status Changed. Refresh To See Its Status.' } });
    const { notes: _staffNotes, ...safeUpdated } = updated;
    return res.status(200).json({
      success: true,
      data: { request: safeUpdated }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander service DELETE error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
