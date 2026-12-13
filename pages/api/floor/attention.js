/**
 * Needs Attention API (2026-12-11)
 * GET /api/commander/floor/attention[?handoff=1]
 *
 * Every Needs Attention feed for the caller's room in one answer:
 *   { success: true, feeds: { calls, dealers, moves, tablets, clocks }, maintenance_alerts?, overdue_hold_alerts?, overdue_fill_alerts?, unverified_tournament_alerts?, alert_thresholds?, unverified_alert_minutes?, anomaly_alerts?, system_alerts?, generated_at }
 * where each feed present is { rows } or { unavailable: true }. The `tablets` feed
 * includes stale heartbeat, low-battery (`tablet_low_battery`), and offline sync
 * (`tablet_sync_degraded`) alerts on open tables. A feed is present only when the
 * caller's role and the room's plan may open its pages (the filter the launcher
 * applied client-side) and the room has not switched it off in Settings. Manager /
 * GM / owner / admin sessions also receive real-time high-severity anomaly alerts
 * and missed-heartbeat critical alerts. handoff=1 is the Shift Handoff view
 * (every open call, not only unclaimed urgent ones).
 *
 * Auth: STAFF (guardStaff + venue scoping). Read-only.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { buildFloorAttention } from '../../../src/lib/commander/floorAttentionServer';
import { readPushStringForStaff } from '../dealers/push-string';
import { readMustMoveStatusForStaff } from '../games/must-move-status';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/attention');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = req.query?.venue_id || staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Floor Attention')) return;

    const handoff = req.query?.handoff === '1' || req.query?.handoff === 'true';
    const result = await buildFloorAttention({
      sb: getSupabase(),
      staff,
      handoff,
      now: Date.now(),
      reads: { pushString: readPushStringForStaff, mustMove: readMustMoveStatusForStaff },
    });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[Floor Attention API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Load Floor Attention' } });
    }
  }
}
