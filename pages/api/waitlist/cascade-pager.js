/**
 * Automated Waitlist No-Show Cascade Pager API (P4-21)
 * POST /api/commander/waitlist/cascade-pager
 *
 * Expires overdue `called` rows past `hold_minutes` for `venue_id` / `game_type`,
 * promotes the next eligible `waiting` rows to `called`, dispatches SMS seat calls
 * when configured, records staff audit, and emits `fireServerVenuePulse(venueId, ['waitlist', 'tv'])`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import { executeWaitlistCascade } from '../../../src/lib/commander/waitlistCascadeEngine';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/cascade-pager');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Waitlist Cascade Pager')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'venue_id Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Waitlist Cascade Pager')) return;

    const holdMinutes = Math.max(1, Math.min(120, Number(body.hold_minutes) || 10));
    const gameType = body.game_type ? String(body.game_type).trim().toUpperCase() : null;
    const stakes = body.stakes ? String(body.stakes).trim() : null;

    const sb = getSupabase();
    let venueName = String(body.venue_name || '').trim();
    if (!venueName) {
      try {
        const { data: venueRow, error: venueRowErr } = await sb
          .from('poker_venues')
          .select('name')
          .eq('id', venueId)
          .maybeSingle();
        if (venueRowErr) {
          console.warn('[waitlist/cascade-pager] venue name lookup warning:', venueRowErr.message || venueRowErr);
        }
        venueName = venueRow?.name || 'Poker Room';
      } catch {
        venueName = 'Poker Room';
      }
    }

    const result = await executeWaitlistCascade(sb, {
      venueId,
      gameType,
      stakes,
      holdMinutes,
      venueName,
    });

    await recordStaffAction({
      staff,
      req,
      category: 'waitlist',
      action: 'waitlist_cascade_paged',
      targetType: 'commander_waitlist',
      targetId: String(venueId),
      targetName: gameType ? `${gameType} ${stakes || ''}`.trim() : 'Venue Waitlist',
      message: 'Executed Waitlist No-Show Cascade Pager',
      detail: `${result.expired_count} Expired, ${result.promoted_count} Promoted To Called`,
    });

    fireServerVenuePulse(venueId, ['waitlist', 'tv']);

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.error('[waitlist/cascade-pager] unexpected error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
