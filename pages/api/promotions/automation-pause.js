/**
 * Room Automation Pause Kill Switch API
 * GET /api/commander/promotions/automation-pause?venue_id=... - Read room automation pause state (Staff)
 * PUT /api/commander/promotions/automation-pause - Toggle auto-comps & promo automation pause (Owner/Manager/Admin)
 *
 * Persists `automation_pause` in `commander_venue_settings.desk_customization`
 * via atomic `setDeskKey` and records an audited entry in `commander_audit_logs`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAction } from '../../../src/lib/commander/audit';
import {
  readAutomationPause,
  setAutomationPause,
} from '../../../src/lib/commander/automationPause';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/automation-pause');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: GET -> guardStaff, PUT -> guardManager (owner/manager/admin)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'PUT') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'PUT']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff =
      req.method === 'GET' ? await guardStaff(req, res) : await guardManager(req, res);
    if (!staff) return;

    const requestedVenueId =
      req.method === 'GET' ? req.query?.venue_id : (req.body?.venue_id ?? req.query?.venue_id);
    if (requestedVenueId !== undefined && requestedVenueId !== null && requestedVenueId !== '') {
      if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Automation Pause')) return;
    }

    const venueId =
      staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null
        ? staff.venue_id
        : requestedVenueId;

    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Automation Pause')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const state = await readAutomationPause(supabase, venueId);
      if (state.error) {
        return res.status(503).json({
          success: false,
          code: 'AUTOMATION_PAUSE_UNAVAILABLE',
          error: 'Could Not Verify Room Automation Pause State. Please Try Again.',
        });
      }
      const { error: _ignoredErr, ...safeState } = state;
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          ...safeState,
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (typeof body.paused !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'A Boolean Paused Value Is Required',
      });
    }

    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 240) : '';
    const saved = await setAutomationPause(supabase, {
      venueId,
      paused: body.paused,
      staff,
      reason,
    });

    if (!saved.ok) {
      console.warn('[promotions/automation-pause] save error:', saved.error?.message || saved.error);
      return res.status(500).json({
        success: false,
        error: 'Failed To Update Automation Pause State',
      });
    }

    await logAction(
      {
        action: body.paused ? 'pause_room_automation' : 'resume_room_automation',
        category: 'promotion',
      },
      {
        venueId,
        staffId: staff && staff !== true ? staff.id || null : null,
        targetType: 'commander_venue_settings',
        targetId: String(venueId),
        targetName: 'Auto-Comps & Promo Automation',
        changes: saved.state,
        metadata: {
          paused: body.paused,
          reason: saved.state.reason,
        },
        req,
      }
    ).catch((e) => console.warn('[promotions/automation-pause] audit warning:', e?.message || e));

    try {
      const actor =
        staff && typeof staff === 'object'
          ? (staff.display_name || staff.name || staff.email || 'Manager')
          : 'Manager';
      const { error: actErr } = await supabase.from('commander_activity_log').insert({
        venue_id: venueId,
        event_type: body.paused ? 'automation_paused' : 'automation_resumed',
        message: body.paused
          ? 'Auto-Comps & Promo Automation Paused'
          : 'Auto-Comps & Promo Automation Resumed',
        detail: saved.state.reason || (body.paused ? 'Room Kill Switch Activated' : 'Room Kill Switch Cleared'),
        actor_id: staff && staff !== true ? staff.id || null : null,
        actor_name: actor,
        metadata: saved.state,
      });
      if (actErr) {
        console.warn('[promotions/automation-pause] activity log warning:', actErr.message || actErr);
      }
    } catch (actEx) {
      console.warn('[promotions/automation-pause] activity log warning:', actEx?.message || actEx);
    }

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        ...saved.state,
        updated_at: saved.updated_at,
      },
      message: body.paused
        ? 'Auto-Comps & Promo Automation Paused'
        : 'Auto-Comps & Promo Automation Resumed',
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_e) {
      console.warn('[App] Handled exception:', _e?.message || _e);
    }
    console.warn('[promotions/automation-pause] Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
