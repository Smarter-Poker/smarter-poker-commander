/**
 * Hand-for-Hand API
 * GET  /api/commander/tournaments/[id]/hand-for-hand - Read synchronized multi-table H4H progress
 * POST /api/commander/tournaments/[id]/hand-for-hand - Start/stop H4H, mark table complete/in-progress, or deal next hand
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/hand-for-hand');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_ACTIONS = new Set([
  'start',
  'enable',
  'stop',
  'disable',
  'table_complete',
  'table_in_progress',
  'next_hand',
  'reset_round'
]);

/**
 * Pure helper computing synchronized Hand-For-Hand progress across active tables.
 * Deduplicates and sorts table numbers ascending, filters completed tables against
 * active tables when active tables are known, and reports completion readiness.
 */
export function computeHandForHandProgress(activeTables, completedTables) {
  const active = [...new Set(
    (Array.isArray(activeTables) ? activeTables : [])
      .map((t) => Number(t))
      .filter((n) => Number.isInteger(n) && n > 0)
  )].sort((a, b) => a - b);

  const activeSet = new Set(active);
  const normalizedCompleted = [...new Set(
    (Array.isArray(completedTables) ? completedTables : [])
      .map((t) => Number(t))
      .filter((n) => Number.isInteger(n) && n > 0)
  )].sort((a, b) => a - b);

  const completed = active.length > 0
    ? normalizedCompleted.filter((t) => activeSet.has(t))
    : normalizedCompleted;
  const completedSet = new Set(completed);
  const pending = active.filter((t) => !completedSet.has(t));
  const allTablesComplete = active.length > 0 && active.every((t) => completedSet.has(t));

  return {
    active_tables: active,
    completed_tables: completed,
    pending_tables: pending,
    completed_count: completed.length,
    total_tables: active.length,
    all_tables_complete: allTablesComplete
  };
}

async function fetchActiveTables(supabase, tournamentId) {
  let rows;
  try {
    ({ rows } = await readAllPages(
      () => supabase
        .from('commander_tournament_entries')
        .select('id, table_number')
        .eq('tournament_id', tournamentId)
        .in('status', ['active', 'seated'])
        .not('table_number', 'is', null),
      { maxRows: 50000 }
    ));
  } catch (error) {
    console.error('[tournaments/hand-for-hand] active tables query failed', {
      tournamentId, code: error.code, message: error.message, details: error.details
    });
    return { activeTables: [], error };
  }

  const activeTables = [...new Set(
    (rows || [])
      .map((r) => Number(r.table_number))
      .filter((n) => Number.isInteger(n) && n > 0)
  )].sort((a, b) => a - b);

  return { activeTables, error: null };
}

async function logHandForHandAudit(supabase, { tournament, staff, action, h4hState, progress }) {
  try {
    const { error: auditErr } = await supabase
      .from('commander_audit_logs')
      .insert({
        venue_id: tournament.venue_id,
        staff_id: staff?.id || null,
        actor_type: 'staff',
        actor_name: staff?.display_name || staff?.name || null,
        action: `hand_for_hand_${action}`,
        action_category: 'tournament',
        target_type: 'tournament',
        target_id: String(tournament.id),
        target_name: tournament.name || null,
        status: 'success',
        metadata: {
          tournament_id: tournament.id,
          active: h4hState.active,
          round_number: h4hState.round_number,
          active_tables: progress.active_tables,
          completed_tables: progress.completed_tables,
          completed_count: progress.completed_count,
          total_tables: progress.total_tables
        }
      });

    if (auditErr) {
      console.error('[tournaments/hand-for-hand] commander_audit_logs insert failed', {
        tournamentId: tournament.id, action, code: auditErr.code, message: auditErr.message
      });
    }
  } catch (err) {
    console.error('[tournaments/hand-for-hand] audit log threw:', err?.message || err);
  }
}

function buildResponseData(h4hState, activeTables) {
  const isActive = Boolean(h4hState?.active);
  const progress = computeHandForHandProgress(
    activeTables,
    isActive ? (h4hState?.completed_tables || []) : []
  );

  return {
    active: isActive,
    hand_for_hand: isActive,
    round_number: isActive ? Math.max(1, Number(h4hState?.round_number) || 1) : 0,
    active_tables: progress.active_tables,
    completed_tables: progress.completed_tables,
    pending_tables: progress.pending_tables,
    completed_count: progress.completed_count,
    total_tables: progress.total_tables,
    all_tables_complete: progress.all_tables_complete,
    started_at: h4hState?.started_at || null,
    updated_at: h4hState?.updated_at || null
  };
}

// Auth: any active staff session for THIS venue (guardStaff + denyCrossVenue).
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const _g = await guardStaff(req, res); if (!_g) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    if (req.method === 'POST' && denyNonDirector(res, _g)) return;

    const { id: tournamentId } = req.query;
    if (!tournamentId) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
    }

    try {
      const supabase = getSupabase();

      const { data: tournament, error: tErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, settings')
        .eq('id', tournamentId)
        .maybeSingle();

      if (tErr) {
        console.error('[tournaments/hand-for-hand] tournament read failed', {
          tournamentId, code: tErr.code, message: tErr.message, details: tErr.details
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Tournament' } });
      }

      if (!tournament) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      }

      // Venue scope: a valid session for one room must never reach another room's tournament.
      if (denyCrossVenue(res, _g, tournament)) return;

      const settings = (tournament.settings && typeof tournament.settings === 'object') ? tournament.settings : {};
      const clockState = (settings.clock_state && typeof settings.clock_state === 'object') ? settings.clock_state : {};
      const existingH4H = (settings.hand_for_hand_state && typeof settings.hand_for_hand_state === 'object')
        ? settings.hand_for_hand_state
        : {};

      const currentActive = existingH4H.active !== undefined
        ? Boolean(existingH4H.active)
        : Boolean(clockState.hand_for_hand);

      const { activeTables, error: activeTablesErr } = await fetchActiveTables(supabase, tournamentId);
      if (activeTablesErr) {
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Active Tables' } });
      }

      if (req.method === 'GET') {
        const currentState = {
          active: currentActive,
          round_number: currentActive ? Math.max(1, Number(existingH4H.round_number) || 1) : 0,
          completed_tables: currentActive && Array.isArray(existingH4H.completed_tables) ? existingH4H.completed_tables : [],
          started_at: existingH4H.started_at || clockState.hand_for_hand_started_at || null,
          updated_at: existingH4H.updated_at || clockState.hand_for_hand_started_at || null
        };
        return res.status(200).json({
          success: true,
          data: buildResponseData(currentState, activeTables)
        });
      }

      // POST: support explicit actions + backward-compatible { active: boolean } toggle
      const body = (req.body && typeof req.body === 'object') ? req.body : {};
      let action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
      if (!action) {
        action = body.active === false ? 'stop' : 'start';
      }

      if (!VALID_ACTIONS.has(action)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Hand-For-Hand Action' }
        });
      }

      const nowIso = new Date().toISOString();
      let nextH4HState;
      let updatedClockState = { ...clockState };
      let shouldAudit = false;

      if (action === 'start' || action === 'enable') {
        nextH4HState = {
          active: true,
          round_number: 1,
          completed_tables: [],
          active_tables: activeTables,
          started_at: nowIso,
          updated_at: nowIso
        };
        updatedClockState = {
          ...clockState,
          hand_for_hand: true,
          hand_for_hand_started_at: nowIso
        };
        shouldAudit = true;
      } else if (action === 'stop' || action === 'disable') {
        nextH4HState = {
          active: false,
          round_number: 0,
          completed_tables: [],
          active_tables: activeTables,
          started_at: null,
          updated_at: nowIso
        };
        updatedClockState = {
          ...clockState,
          hand_for_hand: false,
          hand_for_hand_started_at: null
        };
        shouldAudit = true;
      } else if (action === 'table_complete' || action === 'table_in_progress') {
        const tableNum = Number(body.table_number);
        if (!Number.isInteger(tableNum) || tableNum <= 0) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Valid Positive Table Number Required' }
          });
        }

        const prevCompleted = Array.isArray(existingH4H.completed_tables)
          ? existingH4H.completed_tables.map((t) => Number(t)).filter((n) => Number.isInteger(n) && n > 0)
          : [];

        const nextCompletedRaw = action === 'table_complete'
          ? [...new Set([...prevCompleted, tableNum])].sort((a, b) => a - b)
          : prevCompleted.filter((t) => t !== tableNum);

        const effectiveActiveTables = activeTables.length > 0 && !activeTables.includes(tableNum) && action === 'table_complete'
          ? [...activeTables, tableNum].sort((a, b) => a - b)
          : activeTables;
        const progressPreview = computeHandForHandProgress(effectiveActiveTables, nextCompletedRaw);

        nextH4HState = {
          active: true,
          round_number: Math.max(1, Number(existingH4H.round_number) || 1),
          completed_tables: progressPreview.completed_tables,
          active_tables: progressPreview.active_tables,
          started_at: existingH4H.started_at || clockState.hand_for_hand_started_at || nowIso,
          updated_at: nowIso
        };
        if (!clockState.hand_for_hand) {
          updatedClockState = {
            ...clockState,
            hand_for_hand: true,
            hand_for_hand_started_at: nextH4HState.started_at
          };
        }
      } else if (action === 'next_hand' || action === 'reset_round') {
        const currentRound = Math.max(1, Number(existingH4H.round_number) || 1);
        nextH4HState = {
          active: true,
          round_number: currentRound + 1,
          completed_tables: [],
          active_tables: activeTables,
          started_at: existingH4H.started_at || clockState.hand_for_hand_started_at || nowIso,
          updated_at: nowIso
        };
        updatedClockState = {
          ...clockState,
          hand_for_hand: true,
          hand_for_hand_started_at: nextH4HState.started_at
        };
        shouldAudit = true;
      }

      const nextSettings = {
        ...settings,
        clock_state: updatedClockState,
        hand_for_hand_state: nextH4HState
      };

      const { error: uErr } = await supabase
        .from('commander_tournaments')
        .update({ settings: nextSettings })
        .eq('id', tournamentId);

      if (uErr) {
        console.error('[tournaments/hand-for-hand] settings update failed', {
          tournamentId, action, code: uErr.code, message: uErr.message, details: uErr.details
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Update Hand-For-Hand State' } });
      }

      const finalActiveTables = nextH4HState.active_tables?.length > 0 ? nextH4HState.active_tables : activeTables;
      const responseData = buildResponseData(nextH4HState, finalActiveTables);

      if (shouldAudit) {
        await logHandForHandAudit(supabase, {
          tournament,
          staff: _g,
          action,
          h4hState: nextH4HState,
          progress: responseData
        });
      }

      return res.status(200).json({
        success: true,
        data: responseData
      });
    } catch (err) {
      console.warn('Hand-for-hand error:', err);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
