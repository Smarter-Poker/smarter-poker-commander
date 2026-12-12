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
import { recordFinancialRollbackFailure } from '../../../../../src/lib/commander/rollbackAudit';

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

      if (!['active', 'paused', 'meal_break'].includes(session.status)) {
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
          .eq('venue_id', staff.venue_id)
          .select()
          .maybeSingle();
        if (error) {
          console.warn('Pause session error:', error);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        return res.status(200).json({ success: true, data: updated || { ...session, status: 'paused', paused_at: session.paused_at || nowIso } });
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
          .eq('venue_id', staff.venue_id)
          .select()
          .maybeSingle();
        if (error) {
          console.warn('Meal break session error:', error);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        return res.status(200).json({ success: true, data: updated || { ...session, status: 'meal_break', paused_at: session.paused_at || nowIso } });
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
          .eq('venue_id', staff.venue_id)
          .select()
          .maybeSingle();
        if (error) {
          console.warn('Resume session error:', error);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }
        return res.status(200).json({
          success: true,
          data: updated || { ...session, status: 'active', paused_at: null, total_paused_minutes: newTotalPaused },
        });
      }

      if (action === 'add_time') {
        const requestedMinutes = parseInt(minutes, 10);
        if (!Number.isFinite(requestedMinutes) || requestedMinutes <= 0 || requestedMinutes > 1440) {
          return res.status(400).json({ success: false, error: 'Minutes Must Be Between 1 And 1440' });
        }

        // 2026-12-10 (lane CMD-C). Whether added minutes come off the
        // member's prepaid balance used to be the request's choice. The page
        // deducts whenever the session is a prepaid one (it was started with
        // allocated minutes) or the member holds prepaid minutes; that rule
        // is now worked out here from the stored rows, so a request cannot
        // add prepaid time to a prepaid session for nothing. A member with no
        // prepaid minutes on a pay-as-you-go session is not deducted, as
        // before (the added minutes only move the time-up alert).
        let mustDeduct = false;
        if (session.member_id) {
          if (Number(session.time_allocated_minutes) > 0) {
            mustDeduct = true;
          } else {
            const { data: memberRow, error: memberErr } = await getSupabase()
              .from('commander_members')
              .select('id, time_balance_minutes')
              .eq('id', session.member_id)
              .eq('venue_id', session.venue_id)
              .maybeSingle();
            if (memberErr) {
              console.warn('[time-billing] member balance lookup error:', memberErr.message || memberErr);
              return res.status(503).json({ success: false, error: 'Could Not Read The Member Balance, Try Again' });
            }
            mustDeduct = Number(memberRow?.time_balance_minutes) > 0;
          }
        }

        let deductedPrepaid = false;
        if ((deduct_prepaid || mustDeduct) && session.member_id) {
          const { error: deductErr } = await getSupabase().rpc('commander_adjust_member_balances', {
            p_member_id: session.member_id,
            p_comp_delta: 0,
            p_time_delta: -requestedMinutes,
            p_earned_delta: 0,
            p_redeemed_delta: 0,
          });
          if (deductErr) {
            if (deductErr.code === 'P0001') {
              return res.status(400).json({ success: false, error: 'Insufficient Prepaid Time Balance' });
            }
            console.warn('Prepaid time deduct error:', deductErr);
            return res.status(500).json({ success: false, error: 'Internal Server Error' });
          }
          deductedPrepaid = true;
        }

        const { data: newAddedMinutes, error: addErr } = await getSupabase().rpc('commander_adjust_session_added_minutes', {
          p_session_id: id,
          p_delta: requestedMinutes,
        });

        if (addErr) {
          // Roll back prepaid deduction if session update failed
          let rollbackFailed = false;
          if (deductedPrepaid && session.member_id) {
            try {
              const { error: rollbackError } = await getSupabase().rpc('commander_adjust_member_balances', {
                p_member_id: session.member_id,
                p_comp_delta: 0,
                p_time_delta: requestedMinutes,
                p_earned_delta: 0,
                p_redeemed_delta: 0,
              });
              if (rollbackError) {
                rollbackFailed = true;
                await recordFinancialRollbackFailure(getSupabase(), {
                  route: 'time-billing/sessions/[id]',
                  action: 'time_session_add_time_rollback_failed',
                  venueId: session.venue_id,
                  staffId: staff?.id || null,
                  actorName: staff?.display_name || null,
                  memberId: session.member_id,
                  sessionId: id,
                  minutes: requestedMinutes,
                  error: rollbackError,
                });
              }
            } catch (rbErr) {
              rollbackFailed = true;
              await recordFinancialRollbackFailure(getSupabase(), {
                route: 'time-billing/sessions/[id]',
                action: 'time_session_add_time_rollback_failed',
                venueId: session.venue_id,
                staffId: staff?.id || null,
                actorName: staff?.display_name || null,
                memberId: session.member_id,
                sessionId: id,
                minutes: requestedMinutes,
                error: rbErr,
              });
            }
          }
          console.warn('Add time session error:', addErr);
          if (rollbackFailed) {
            return res.status(500).json({
              success: false,
              rollback_failed: true,
              error: 'Failed To Add Session Time And Member Balance Rollback Could Not Be Confirmed. Supervisor Reconciliation Required.',
            });
          }
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }

        const { data: refreshed, error: refreshedErr } = await getSupabase()
          .from('commander_table_sessions')
          .select('*')
          .eq('id', id)
          .maybeSingle();
        if (refreshedErr) console.error('[time-billing/sessions/id] refreshed session lookup failed:', refreshedErr.message || refreshedErr);

        return res.status(200).json({
          success: true,
          data: refreshed || { ...session, time_added_minutes: newAddedMinutes },
          deducted_prepaid: deductedPrepaid,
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
