/**
 * Single Time Billing Session Actions API
 * GET   /api/commander/time-billing/sessions/[id] - Fetch single session
 * PATCH /api/commander/time-billing/sessions/[id] - Pause, Resume, Meal Break, or Add Time
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { refuseIfDayClosed } from '../../../../../src/lib/commander/closedDayGuard';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, CASHIER_ROLES } from '../../../../../src/lib/commander/roleGuard';
import { readOperationId } from '../../../../../src/lib/commander/operationId';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('time-billing/sessions/[id]/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_ACTIONS = ['pause', 'resume', 'meal_break', 'add_time'];

// Auth: STAFF - accepts both PIN terminal sessions and owner JWT sessions
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Session ID Required' });
    }

    const { data: session, error: fetchErr } = await getSupabase()
      .from('commander_table_sessions')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr) {
      // A malformed id is the caller's mistake, not a server fault.
      if (fetchErr.code === '22P02') {
        return res.status(400).json({ success: false, error: 'Invalid Session ID' });
      }
      console.warn('Time session fetch error:', fetchErr);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
    if (!session) {
      return res.status(404).json({ success: false, error: 'Session Not Found' });
    }

    if (staff.venue_id !== undefined && staff.venue_id !== null
        && String(staff.venue_id) !== String(session.venue_id)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    if (req.method === 'GET') {
      return res.status(200).json({ success: true, data: session });
    }

    if (req.method === 'PATCH') {
      // 2026-12-10 (lane CMD-C): pausing, resuming and adding time are cage
      // work on the Time Billing page; this answered any staff session.
      if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Time Billing')) return;
      // No time billing writes into a business day Close Day has filed (O-6).
      if (await refuseIfDayClosed(getSupabase(), res, session.venue_id)) return;
      const { action, minutes, deduct_prepaid } = req.body || {};
      if (!action || !VALID_ACTIONS.includes(action)) {
        return res.status(400).json({ success: false, error: 'Valid Session Action Required' });
      }

      // For added time the database checks this, after it looks for an earlier answer.
      if (action !== 'add_time' && !['active', 'paused', 'meal_break'].includes(session.status)) {
        return res.status(400).json({ success: false, error: 'Session Is Not Active' });
      }

      const nowIso = new Date().toISOString();

      if (action === 'pause') {
        if (session.status === 'paused') {
          const pausedBody = { success: true, data: session };
          return res.status(200).json(pausedBody);
        }
        if (session.status === 'meal_break') {
          return res.status(400).json({ success: false, error: 'Player Is On Meal Break - Resume First' });
        }
        const { data: updated, error } = await getSupabase()
          .from('commander_table_sessions')
          .update({
            status: 'paused',
            paused_at: session.paused_at || nowIso,
            updated_at: nowIso,
          })
          .eq('id', id)
          .eq('venue_id', session.venue_id)
          .eq('status', session.status)
          .select()
          .maybeSingle();
        if (error) {
          console.warn('Pause session error:', error);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        if (!updated) {
          return res.status(409).json({
            success: false,
            code: 'SESSION_STATE_CHANGED',
            error: 'Session Status Changed Concurrently. Refresh And Try Again.',
          });
        }
        return res.status(200).json({ success: true, data: updated });
      }

      if (action === 'meal_break') {
        if (session.status === 'meal_break') {
          return res.status(200).json({ success: true, data: session });
        }
        const { data: updated, error } = await getSupabase()
          .from('commander_table_sessions')
          .update({
            status: 'meal_break',
            paused_at: session.paused_at || nowIso,
            updated_at: nowIso,
          })
          .eq('id', id)
          .eq('venue_id', session.venue_id)
          .eq('status', session.status)
          .select()
          .maybeSingle();
        if (error) {
          console.warn('Meal break session error:', error);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        if (!updated) {
          return res.status(409).json({
            success: false,
            code: 'SESSION_STATE_CHANGED',
            error: 'Session Status Changed Concurrently. Refresh And Try Again.',
          });
        }
        return res.status(200).json({ success: true, data: updated });
      }

      if (action === 'resume') {
        if (session.status === 'active') {
          return res.status(200).json({ success: true, data: session });
        }
        const pausedSpanMinutes = session.paused_at
          ? Math.max(0, Math.round((Date.now() - new Date(session.paused_at).getTime()) / 60000))
          : 0;
        const newTotalPaused = (session.total_paused_minutes || 0) + pausedSpanMinutes;
        const { data: updated, error } = await getSupabase()
          .from('commander_table_sessions')
          .update({
            status: 'active',
            paused_at: null,
            total_paused_minutes: newTotalPaused,
            updated_at: nowIso,
          })
          .eq('id', id)
          .eq('venue_id', session.venue_id)
          .eq('status', session.status)
          .select()
          .maybeSingle();
        if (error) {
          console.warn('Resume session error:', error);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        if (!updated) {
          return res.status(409).json({
            success: false,
            code: 'SESSION_STATE_CHANGED',
            error: 'Session Status Changed Concurrently. Refresh And Try Again.',
          });
        }
        return res.status(200).json({
          success: true,
          data: updated,
        });
      }

      if (action === 'add_time') {
        const requestedMinutes = parseInt(minutes, 10);
        if (!Number.isFinite(requestedMinutes) || requestedMinutes <= 0 || requestedMinutes > 1440) {
          return res.status(400).json({ success: false, error: 'Minutes Must Be Between 1 And 1440' });
        }

        // 2026-12-23: the minutes left the card and joined the session in two
        // calls with no name for the press, so pressing again after a lost
        // answer did both twice. commander_add_session_time does both in one
        // transaction under the press's own operation id; a repeat gets the
        // first answer back. The database also decides whether the minutes
        // come off the card (a prepaid session, or a member who holds prepaid
        // time), so a request cannot add prepaid time for nothing.
        const operationId = readOperationId(req);
        if (!operationId) {
          return res.status(400).json({ success: false, code: 'OPERATION_REQUIRED', error: 'Refresh Time Billing Before Adding Time' });
        }
        const { data: added, error: addErr } = await getSupabase().rpc('commander_add_session_time', {
          p_venue: session.venue_id,
          p_session: id,
          p_minutes: requestedMinutes,
          p_operation: operationId,
          p_deduct: Boolean(deduct_prepaid),
          p_actor: staff?.id || null,
          p_actor_name: staff?.display_name || 'Staff',
        });
        if (addErr) {
          if (addErr.code === 'P0001') return res.status(400).json({ success: false, error: 'Insufficient Prepaid Time Balance' });
          if (addErr.code === '22023') return res.status(400).json({ success: false, error: addErr.message });
          if (addErr.code === 'P0002') return res.status(404).json({ success: false, error: 'Session Not Found' });
          if (addErr.code === '23505') return res.status(409).json({ success: false, error: 'This Request Was Already Used For Another Change' });
          console.warn('Add time session error:', addErr);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }

        return res.status(200).json({
          success: true,
          data: added.session,
          deducted_prepaid: added.deducted === true,
          replayed: added.replayed === true,
        });
      }
    }

    res.setHeader('Allow', ['GET', 'PATCH']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
