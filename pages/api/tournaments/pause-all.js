/**
 * Emergency Pause All / Resume All / Sync Break API
 * POST /api/commander/tournaments/pause-all
 *
 * Staff-authenticated bulk clock control scoped to the caller's venue.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError, withApiErrorHandler } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { closeOpenPauseHistory } from './[id]/clock';
import { sanitizePauseReason } from '../../../src/lib/commander/announcementVoices';
import { applyTournamentSettingsPatch } from '../../../src/lib/commander/tournamentSettingsPatch';
import { isStaleWrite } from '../../../src/lib/commander/dbErrors';
import { broadcastTableSync } from '../../../src/lib/commander/tableTabletAuth';
import { isClubJaqkProtectedDemoMutation } from '../../../src/lib/commander/clubJaqkDemo24x7';

const BULK_CLOCK_ROLES = ['owner', 'manager', 'floor', 'td', 'director'];
const VALID_ACTIONS = new Set(['pause_all', 'resume_all', 'sync_break']);
// 'final_table' and 'hand_for_hand' are live events exactly like 'running'
// (RUNNING_STATES in [id]/clock.js). Leaving them out let a final table play on
// through an emergency pause.
const LIVE_STATUSES = ['running', 'final_table', 'hand_for_hand'];
const ACTIVE_QUERY_STATUSES = [...LIVE_STATUSES, 'paused', 'break'];

/** What an event goes back to when play resumes. */
function statusBeforePause(status, clockState) {
  if (LIVE_STATUSES.includes(status)) return status;
  return LIVE_STATUSES.includes(clockState.pre_break_status) ? clockState.pre_break_status : 'running';
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/pause-all');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session with tournament control role
async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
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

    if (denyUnlessRole(res, staff, BULK_CLOCK_ROLES, 'Bulk Tournament Clock Control')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    if (!VALID_ACTIONS.has(action)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Action Must Be pause_all, resume_all, Or sync_break' },
      });
    }
    if (isClubJaqkProtectedDemoMutation(req, staff, staff.venue_id)) {
      return res.status(403).json({
        success: false,
        code: 'DEMO_PROTECTED',
        demo_protected: true,
        error: {
          code: 'DEMO_PROTECTED',
          message: 'Bulk Room-Wide Tournament Clock Override Is Disabled In Shared 24/7 Demo Mode.',
        },
      });
    }

    const reason = sanitizePauseReason(body.reason) || (
      action === 'pause_all'
        ? 'Emergency Room Pause'
        : action === 'sync_break'
          ? 'Synchronized Room Break'
          : null
    );

    let breakMinutes = 10;
    if (action === 'sync_break' && body.break_minutes !== undefined && body.break_minutes !== null && body.break_minutes !== '') {
      const parsedMins = Math.floor(Number(body.break_minutes));
      if (typeof body.break_minutes === 'boolean' || !Number.isFinite(parsedMins) || parsedMins < 1 || parsedMins > 120) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Break Minutes Must Be Between 1 And 120' },
        });
      }
      breakMinutes = parsedMins;
    }

    const supabase = getSupabase();
    const { data: tournaments, error: loadErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status, current_level, level_time_remaining, settings, updated_at')
      .eq('venue_id', staff.venue_id)
      .in('status', ACTIVE_QUERY_STATUSES);

    if (loadErr) {
      console.warn('[pause-all] load tournaments error:', loadErr.message || loadErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Active Tournaments' },
      });
    }

    const list = Array.isArray(tournaments) ? tournaments : [];
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const actorName = staff.display_name || staff.name || 'Floor Staff';
    const breakEndsAt = action === 'sync_break'
      ? new Date(nowMs + breakMinutes * 60 * 1000).toISOString()
      : null;
    const syncBreakGroupId = action === 'sync_break' ? `sync_${nowMs}` : null;

    const tournamentIds = [];

    for (const t of list) {
      const prevSettings = t.settings && typeof t.settings === 'object' && !Array.isArray(t.settings)
        ? t.settings
        : {};
      const prevClock = prevSettings.clock_state && typeof prevSettings.clock_state === 'object'
        ? prevSettings.clock_state
        : {};

      let nextStatus = t.status;
      let nextClock = { ...prevClock };

      if (action === 'pause_all') {
        if (t.status === 'paused' && prevClock.is_paused === true && prevClock.pause_reason === reason) {
          continue;
        }
        const prevHistory = Array.isArray(prevClock.pause_history) ? [...prevClock.pause_history] : [];
        const hasOpenPause = prevHistory.length > 0 && prevHistory[prevHistory.length - 1] && !prevHistory[prevHistory.length - 1].resumedAt;
        const nextPauseHistory = hasOpenPause
          ? prevHistory.slice(-25)
          : [
              ...prevHistory.slice(-24),
              {
                pausedAt: nowIso,
                resumedAt: null,
                reason,
                durationSeconds: null,
                actor: actorName,
              },
            ];
        nextStatus = 'paused';
        nextClock = {
          ...prevClock,
          isRunning: false,
          is_paused: true,
          levelStartedAt: prevClock.levelStartedAt || nowIso,
          pausedAt: prevClock.pausedAt || nowIso,
          pause_started_at: prevClock.pause_started_at || nowIso,
          pausedDuration: Number(prevClock.pausedDuration) || 0,
          pause_reason: reason,
          pause_history: nextPauseHistory,
          pre_break_status: statusBeforePause(t.status, prevClock),
        };
      } else if (action === 'resume_all') {
        if (LIVE_STATUSES.includes(t.status) && prevClock.isRunning === true && !prevClock.is_paused && !prevClock.on_break) {
          continue;
        }
        const pausedMs = prevClock.pausedAt
          ? Math.max(0, nowMs - new Date(prevClock.pausedAt).getTime())
          : 0;
        nextStatus = statusBeforePause(t.status, prevClock);
        const closedPause = closeOpenPauseHistory(prevClock, nowMs);
        nextClock = {
          ...prevClock,
          isRunning: true,
          is_paused: false,
          levelStartedAt: prevClock.levelStartedAt || nowIso,
          pausedAt: null,
          pause_started_at: null,
          pause_reason: null,
          pause_history: closedPause.pause_history,
          total_paused_ms: closedPause.total_paused_ms,
          estimated_resume_at: null,
          pausedDuration: (Number(prevClock.pausedDuration) || 0) + (Number.isFinite(pausedMs) ? pausedMs : 0),
          on_break: false,
          break_started_at: null,
          break_ends_at: null,
          break_minutes: null,
          sync_break_at: null,
          pre_break_status: null,
        };
      } else if (action === 'sync_break') {
        const prevHistory = Array.isArray(prevClock.pause_history) ? [...prevClock.pause_history] : [];
        const hasOpenPause = prevHistory.length > 0 && prevHistory[prevHistory.length - 1] && !prevHistory[prevHistory.length - 1].resumedAt;
        const nextPauseHistory = hasOpenPause
          ? prevHistory.slice(-25)
          : [
              ...prevHistory.slice(-24),
              {
                pausedAt: nowIso,
                resumedAt: null,
                reason,
                durationSeconds: null,
                actor: actorName,
              },
            ];
        nextStatus = 'paused';
        nextClock = {
          ...prevClock,
          isRunning: false,
          is_paused: true,
          levelStartedAt: prevClock.levelStartedAt || nowIso,
          pausedAt: prevClock.pausedAt || nowIso,
          pause_started_at: prevClock.pause_started_at || nowIso,
          pausedDuration: Number(prevClock.pausedDuration) || 0,
          pause_reason: reason,
          pause_history: nextPauseHistory,
          on_break: true,
          break_started_at: nowIso,
          break_minutes: breakMinutes,
          break_ends_at: breakEndsAt,
          sync_break_at: nowIso,
          pre_break_status: statusBeforePause(t.status, prevClock),
        };
      }

      const auditEntry = {
        id: crypto.randomUUID(),
        action,
        actor_name: actorName,
        at: nowIso,
        level: Number(t.current_level) || 0,
        remaining_seconds: Number.isFinite(Number(t.level_time_remaining)) ? Number(t.level_time_remaining) : null,
        reason,
        client_paused_at: null,
        skew_ms: null,
      };

      // M-09: Atomic clock state write via commander_record_clock_correction + CAS applyTournamentSettingsPatch (never clobber concurrent settings writes!)
      let wroteViaRpc = false;
      if (typeof supabase.rpc === 'function') {
        const { data: rpcData, error: rpcErr } = await supabase.rpc('commander_record_clock_correction', {
          p_tournament_id: t.id,
          p_clock_state: nextClock,
          p_updates: { status: nextStatus },
          p_expected: {
            clock_state: prevSettings.clock_state ?? null,
            status: t.status,
            current_level: t.current_level ?? null,
          },
          p_actor_id: staff.id ?? null,
          p_actor_name: actorName,
          p_action: action,
        });
        if (!rpcErr && rpcData) {
          wroteViaRpc = true;
        } else if (rpcErr && !/could not find the function|does not exist|unknown rpc|PGRST202|42883/i.test(String(rpcErr.message || rpcErr.code || ''))) {
          console.warn('[pause-all] commander_record_clock_correction conflict/error:', t.id, rpcErr.message || rpcErr);
          const staleConflict = isStaleWrite(rpcErr) || /changed|stale|conflict/i.test(String(rpcErr.message || ''));
          return res.status(staleConflict ? 409 : 500).json({
            success: false,
            error: { code: 'CLOCK_UPDATE_FAILED', message: 'Failed To Update One Or More Tournament Clocks' },
          });
        }
      }

      const patched = await applyTournamentSettingsPatch(supabase, {
        tournamentId: t.id,
        venueId: staff.venue_id,
        computePatch: (fresh) => {
          const prevAudit = Array.isArray(fresh.clock_audit_log) ? fresh.clock_audit_log : [];
          return {
            clock_audit_log: [...prevAudit, auditEntry].slice(-200),
            sync_break_group: action === 'sync_break'
              ? {
                  id: syncBreakGroupId,
                  started_at: nowIso,
                  ends_at: breakEndsAt,
                  break_minutes: breakMinutes,
                  reason,
                }
              : (action === 'resume_all' ? null : (fresh.sync_break_group ?? null)),
          };
        },
      });

      if (patched.error || patched.conflict) {
        console.warn('[pause-all] applyTournamentSettingsPatch error:', t.id, patched.error || 'conflict');
        return res.status(patched.conflict ? 409 : 500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Update One Or More Tournaments' },
        });
      }

      if (!wroteViaRpc) {
        const mergedSettings = {
          ...(patched.settings && typeof patched.settings === 'object' ? patched.settings : prevSettings),
          clock_state: nextClock,
        };
        const { error: statusErr } = await supabase
          .from('commander_tournaments')
          .update({ status: nextStatus, settings: mergedSettings, updated_at: nowIso })
          .eq('id', t.id)
          .eq('venue_id', staff.venue_id);
        if (statusErr) {
          return res.status(500).json({
            success: false,
            error: { code: 'DB_ERROR', message: 'Failed To Update Tournament Status' },
          });
        }
      }

      broadcastTableSync({
        venueId: staff.venue_id,
        tournamentId: t.id,
        tableNumber: null,
        reason: `clock_${action}`,
      });

      tournamentIds.push(t.id);
    }

    return res.status(200).json({
      success: true,
      data: {
        updatedCount: tournamentIds.length,
        tournamentIds,
        action,
        reason,
      },
    });
  } catch (err) {
    reportApiError(err, req);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
    return undefined;
  }
}

export default withApiErrorHandler(handler);
