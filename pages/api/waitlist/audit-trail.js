/**
 * Waitlist Transparency & Anti-Bump Audit Trail API
 * GET /api/commander/waitlist/audit-trail
 *
 * Queries `commander_audit_logs` + `commander_waitlist` to compute transparent
 * queue fairness telemetry:
 *  - `avg_call_to_seat_minutes`
 *  - `manual_skip_count`
 *  - `checked_in_priority_rate`
 *  - Recent timestamped audit entries with PII-redacted player names
 *  - `game_events`: lists merged, a merge undone, a main game named or cleared and a
 *    seated player moved by hand, each with its signer (Waitlist History on the desk)
 *
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { redactPlayerNameForSocial } from '../../../src/lib/commander/socialAutoPost';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

import { PRIORITY_REASONS } from '../../../src/lib/commander/waitlistPriority';
import { DESK_GAME_ACTIONS, deskGameEvents } from '../../../src/lib/commander/waitlistDeskHistory';
import { hasRole, WAITLIST_ROLES } from '../../../src/lib/commander/roleGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/audit-trail');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const SKIP_ACTION_RE = /skip|bump|reorder|pass|override/i;

/**
 * Pure waitlist fairness telemetry & PII-redacted audit trail builder.
 */
export function computeWaitlistFairnessTelemetry({ waitlistRows = [], auditLogs = [] } = {}) {
  const rows = Array.isArray(waitlistRows) ? waitlistRows : [];
  const logs = Array.isArray(auditLogs) ? auditLogs : [];

  let callToSeatSumMin = 0;
  let callToSeatSamples = 0;
  let seatedTotal = 0;
  let seatedCheckedInPriority = 0;
  let passTotal = 0;

  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const passCount = Math.max(0, Number(r.pass_count) || 0);
    if (passCount > 0) passTotal += passCount;

    if (String(r.status || '').toLowerCase() === 'seated') {
      seatedTotal += 1;
      const method = String(r.signup_method || '').toLowerCase();
      if (r.checked_in_at || method === 'checked_in' || method === 'walk_in' || method === 'kiosk') {
        seatedCheckedInPriority += 1;
      }

      if (r.last_called_at && r.seated_at) {
        const callMs = new Date(r.last_called_at).getTime();
        const seatMs = new Date(r.seated_at).getTime();
        if (Number.isFinite(callMs) && Number.isFinite(seatMs) && seatMs >= callMs) {
          const mins = (seatMs - callMs) / 60000;
          if (mins <= 180) {
            callToSeatSumMin += mins;
            callToSeatSamples += 1;
          }
        }
      }
    }
  }

  let auditSkipCount = 0;
  const auditEntries = [];

  for (const log of logs) {
    if (!log || typeof log !== 'object') continue;
    const actionStr = String(log.action || '');
    const isSkip = SKIP_ACTION_RE.test(actionStr);
    if (isSkip) auditSkipCount += 1;

    const rawTargetName =
      log.target_name ||
      (log.metadata && typeof log.metadata === 'object' ? log.metadata.player_name : '') ||
      'Player';

    auditEntries.push({
      id: log.id || null,
      action: actionStr || 'waitlist_update',
      target_type: log.target_type || 'commander_waitlist',
      target_id: log.target_id || null,
      player_display: redactPlayerNameForSocial(rawTargetName),
      actor_name: log.actor_name || (log.actor_type === 'staff' ? 'Floor Staff' : 'System'),
      is_manual_skip: isSkip,
      ...(actionStr === 'reorder' && PRIORITY_REASONS.includes(log.metadata?.reason) &&
        Number.isSafeInteger(log.metadata.from_rank) && Number.isSafeInteger(log.metadata.to_rank)
        ? { reason: log.metadata.reason, from_rank: log.metadata.from_rank, to_rank: log.metadata.to_rank } : {}),
      created_at: log.created_at || null,
    });
  }

  const avgCallToSeatMinutes =
    callToSeatSamples > 0 ? Number((callToSeatSumMin / callToSeatSamples).toFixed(1)) : 0;
  const checkedInPriorityRate =
    seatedTotal > 0 ? Math.round((seatedCheckedInPriority / seatedTotal) * 100) : 100;
  const manualSkipCount = passTotal + auditSkipCount;

  return {
    avg_call_to_seat_minutes: avgCallToSeatMinutes,
    manual_skip_count: manualSkipCount,
    checked_in_priority_rate: checkedInPriorityRate,
    seated_sample_size: seatedTotal,
    audit_entries: auditEntries.slice(0, 50),
  };
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();
    const since7dIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

    const [waitlistRes, auditRes, gameRes] = await Promise.all([
      supabase
        .from('commander_waitlist')
        .select(
          'id, player_name, game_type, stakes, status, signup_method, position, call_count, pass_count, checked_in_at, last_called_at, seated_at, created_at'
        )
        .eq('venue_id', venueId)
        .gte('created_at', since7dIso)
        .order('created_at', { ascending: false })
        .limit(200),
      supabase
        .from('commander_audit_logs')
        .select(
          'id, action, action_category, target_type, target_id, target_name, actor_name, actor_type, staff_id, metadata, created_at'
        )
        .eq('venue_id', venueId)
        .gte('created_at', since7dIso)
        .or('action_category.eq.waitlist,target_type.eq.commander_waitlist,target_type.eq.waitlist')
        .order('created_at', { ascending: false })
        .limit(100),
      // Read on their own so a busy list cannot push a merge out of the hundred rows above.
      supabase
        .from('commander_audit_logs')
        .select('id, action, target_id, target_name, actor_name, metadata, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', since7dIso)
        .in('action', DESK_GAME_ACTIONS)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

    if (waitlistRes.error || auditRes.error || gameRes.error) {
      console.error('[waitlist/audit-trail] Query error:', (waitlistRes.error || auditRes.error || gameRes.error).message);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Waitlist Fairness Telemetry' },
      });
    }

    const telemetry = computeWaitlistFairnessTelemetry({
      waitlistRows: waitlistRes.data || [],
      auditLogs: auditRes.data || [],
    });

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        window_days: 7,
        ...telemetry,
        // A moved player's name is for the roles that work the desk.
        game_events: deskGameEvents(gameRes.data || [], { showPlayer: hasRole(staff, WAITLIST_ROLES) }),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[waitlist/audit-trail] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
