/**
 * Waitlist Priority Reorder API
 * POST /api/commander/waitlist/reorder
 * Moves a waiting entry up, down, or to the top within its same-game queue.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_DESK_KEYS } from '../../../src/lib/commander/roleGuard';
import { isFloorRequestId, floorRejection } from '../../../src/lib/commander/floorOperationServer';
import { PRIORITY_REASONS } from '../../../src/lib/commander/waitlistPriority';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/reorder');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_DIRECTIONS = new Set(['up', 'down', 'top']);

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }
    // 2026-12-10 route audit (CMD-F): only the waitlist desk reorders the list.
    if (denyUnlessAnyPermission(res, staff, WAITLIST_DESK_KEYS, 'Reordering The Waitlist')) return;

    const { entry_id, direction, expected_ids, request_id, reason, game_type, stakes } = req.body || {};

    if (!entry_id || !VALID_DIRECTIONS.has(direction)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Entry ID And Valid Direction Are Required',
        },
      });
    }

    // 1. Fetch target waitlist entry
    const { data: entry, error: entryError } = await getSupabase()
      .from('commander_waitlist')
      .select('id, venue_id')
      .eq('id', entry_id)
      .maybeSingle();

    if (entryError) {
      console.warn('Waitlist reorder lookup error:', entryError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Waitlist Entry' },
      });
    }

    if (!entry) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' },
      });
    }

    // 2. Fail-closed cross-venue check
    if (denyCrossVenue(res, staff, entry, 'Waitlist Entry')) return;

    if (!isFloorRequestId(request_id) || !PRIORITY_REASONS.includes(reason) ||
        !Array.isArray(expected_ids) || !expected_ids.includes(entry_id) ||
        !expected_ids.every(isFloorRequestId) || typeof game_type !== 'string' || typeof stakes !== 'string') {
      return res.status(400).json({ success: false, error: { code: 'INVALID_QUEUE_MOVE', message: 'Review The Queue And Select A Reason' } });
    }
    const { data, error } = await getSupabase().rpc('commander_waitlist_reorder', {
      p_venue: staff.venue_id, p_actor: staff.id, p_request: request_id, p_entry: entry_id,
      p_type: game_type, p_stakes: stakes, p_expected: expected_ids, p_direction: direction, p_reason: reason,
    });
    if (error?.details === 'QUEUE_CHANGED') {
      return res.status(409).json({ success: false, error: { code: 'QUEUE_CHANGED', message: 'The Queue Changed. Review The List And Try Again' } });
    }
    if (error) {
      const rejection = floorRejection(error);
      if (rejection) return res.status(rejection.status).json({ success: false, error: rejection.error });
      throw error;
    }
    if (!data?.reordered || data.entry_id !== entry_id) throw new Error('Unconfirmed Queue Adjustment');
    return res.status(200).json({ success: true, data });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
