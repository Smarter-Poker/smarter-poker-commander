/**
 * Resolve Incident API
 * POST /api/commander/incidents/:id/resolve
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, INCIDENT_ROLES } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

export const MAX_RESOLUTION_NOTES = 4000;
export const MAX_ACTION_TAKEN = 2000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('incidents/[id]/resolve');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session (PIN or owner login)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _staff = await guardStaff(req, res);
    if (!_staff) return;
    // Route audit 2026-12-10 (CMD-G): GET/PATCH /api/incidents/[id] answer
    // the Incidents page roles only; this route closed any incident (and sent
    // the whole report back) for a dealer, brush or cashier session too.
    if (denyUnlessRole(res, _staff, INCIDENT_ROLES, 'Incident Reports')) return;

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }

    const { id } = req.query;
    const {
      resolution,
      resolution_notes,
      action_taken,
      follow_up_required = false,
    } = req.body || {};

    const notes = String(resolution || resolution_notes || '').trim();
    if (!notes) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Resolution Notes Required' },
      });
    }
    // 2026-12-10 route audit (CMD-J): both texts were stored at any length.
    const actionText = action_taken !== undefined && action_taken !== null ? String(action_taken).trim() : '';
    if (notes.length > MAX_RESOLUTION_NOTES || actionText.length > MAX_ACTION_TAKEN) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `Resolution Notes Must Be At Most ${MAX_RESOLUTION_NOTES} Characters And Action Taken At Most ${MAX_ACTION_TAKEN}`,
        },
      });
    }

    try {
      const supabase = getSupabase();
      const { data: existing, error: loadError } = await supabase
        .from('commander_incidents')
        .select('id, venue_id')
        .eq('id', id)
        .maybeSingle();

      if (loadError) throw loadError;
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Incident Not Found' },
        });
      }
      if (denyCrossVenue(res, _staff, existing, 'Incident')) return;

      const updateFields = {
        incident_status: 'resolved',
        resolved_by: _staff.id,
        resolution_notes: notes,
        follow_up_required: Boolean(follow_up_required),
        resolved_at: new Date().toISOString(),
      };
      if (actionText) {
        updateFields.action_taken = actionText;
      }

      const { data: incident, error } = await supabase
        .from('commander_incidents')
        .update(updateFields)
        .eq('id', id)
        .eq('venue_id', existing.venue_id)
        .select()
        .maybeSingle();

      if (error) throw error;

      return res.status(200).json({
        success: true,
        data: {
          incident: incident
            ? {
                ...incident,
                resolved: true,
                resolution: incident.resolution_notes || notes,
                resolved_by_name: _staff.display_name || _staff.name || 'Floor Staff',
              }
            : null,
        },
      });
    } catch (error) {
      console.warn('Resolve incident error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Resolve Incident' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
