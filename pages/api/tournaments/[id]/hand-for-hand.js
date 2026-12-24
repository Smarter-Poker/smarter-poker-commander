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
import { isStaleWrite } from '../../../../src/lib/commander/dbErrors';
import { applyTournamentSettingsPatch } from '../../../../src/lib/commander/tournamentSettingsPatch';
import { LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../../src/lib/commander/tableTabletAuth';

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
  'table_reset',
  'next_hand',
  'advance',
  'reset_round',
  'record_h4h_bust',
  'clear_h4h_busts'
]);

const TABLE_SCOPED_ACTIONS = new Set(['table_complete', 'table_in_progress', 'table_reset', 'record_h4h_bust']);
const TABLE_H4H_ROLES = new Set(['owner', 'manager', 'admin', 'dualrate', 'floor', 'dealer']);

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

const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/**
 * The hand-for-hand record after one action, from the record that is stored now.
 * Pure. Throws H4H_NOT_ACTIVE when a table reports to a round that was stopped.
 */
export function nextHandForHandState(action, {
  fresh, clockState, readRound = 1, activeTables = [], tableNum = null, bustRecord = null, nowIso
}) {
  const now = asObject(fresh);
  const clock = asObject(clockState);
  const active = now.active !== undefined ? Boolean(now.active) : Boolean(clock.hand_for_hand);
  const round = Math.max(1, Number(now.round_number) || 1);
  const completed = Array.isArray(now.completed_tables) ? now.completed_tables : [];
  const busts = Array.isArray(now.simultaneous_busts) ? now.simultaneous_busts : [];
  const startedAt = now.started_at || clock.hand_for_hand_started_at || null;

  if (action === 'start' || action === 'enable') {
    return { active: true, round_number: 1, completed_tables: [], active_tables: activeTables, simultaneous_busts: [], started_at: nowIso, updated_at: nowIso };
  }
  if (action === 'stop' || action === 'disable') {
    return { active: false, round_number: 0, completed_tables: [], active_tables: activeTables, simultaneous_busts: [], started_at: null, updated_at: nowIso };
  }
  if (action === 'clear_h4h_busts') {
    return { active, round_number: active ? round : 0, completed_tables: active ? completed : [], active_tables: activeTables, simultaneous_busts: [], started_at: startedAt, updated_at: nowIso };
  }
  if (action === 'next_hand' || action === 'advance' || action === 'reset_round') {
    // Two directors pressing together call one new hand, not two.
    const advanced = round > readRound;
    return {
      active: true,
      round_number: advanced ? round : round + 1,
      completed_tables: advanced ? completed : [],
      active_tables: activeTables,
      simultaneous_busts: advanced ? busts : [],
      started_at: startedAt || nowIso,
      updated_at: nowIso
    };
  }
  if (!active) {
    const err = new Error('Hand-For-Hand Is Not Active');
    err.code = 'H4H_NOT_ACTIVE';
    throw err;
  }
  const base = { active: true, round_number: round, started_at: startedAt || nowIso, updated_at: nowIso };
  if (action === 'record_h4h_bust') {
    const others = bustRecord.entry_id ? busts.filter((b) => String(b?.entry_id || '') !== bustRecord.entry_id) : busts;
    return { ...base, completed_tables: completed, active_tables: activeTables, simultaneous_busts: [...others, bustRecord].slice(-50) };
  }
  const progress = computeHandForHandProgress(
    activeTables,
    action === 'table_complete' ? [...completed, tableNum] : completed.filter((t) => Number(t) !== tableNum)
  );
  return { ...base, completed_tables: progress.completed_tables, active_tables: progress.active_tables, simultaneous_busts: busts };
}

/** Change hand-for-hand fields on the live clock, re-reading if it moved. */
async function writeHandForHandClock(supabase, { tournament, caller, action, apply }) {
  let row = tournament;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const clock = row.settings?.clock_state ?? null;
    const { error } = await supabase.rpc('commander_record_clock_correction', {
      p_tournament_id: tournament.id,
      p_clock_state: apply(asObject(clock)),
      p_updates: {},
      p_expected: { clock_state: clock, status: row.status, current_level: row.current_level ?? null },
      p_actor_id: caller.staffId || caller.staff?.id || null,
      p_actor_name: caller.label || null,
      p_action: `hand_for_hand_${action}`,
    });
    if (!error) return { ok: true };
    if (!isStaleWrite(error)) return { error };
    const { data: again, error: readErr } = await supabase
      .from('commander_tournaments')
      .select('id, status, current_level, settings')
      .eq('id', tournament.id)
      .maybeSingle();
    if (readErr || !again) return { error: readErr || new Error('Tournament Not Found') };
    row = again;
  }
  return { conflict: true };
}

async function fetchActiveTables(supabase, tournamentId) {
  let rows;
  try {
    ({ rows } = await readAllPages(
      () => supabase
        .from('commander_tournament_entries')
        .select('id, table_number')
        .eq('tournament_id', tournamentId)
        .in('status', LIVE_SEAT_STATUSES)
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

async function logHandForHandAudit(supabase, { tournament, staff, caller, action, h4hState, progress }) {
  try {
    // The audit log accepts user, staff, system and api. A tablet is 'system',
    // and metadata says it was the tablet.
    const fromDevice = caller?.access === 'device';
    const actorName = caller?.label || staff?.display_name || staff?.name || null;
    const { error: auditErr } = await supabase
      .from('commander_audit_logs')
      .insert({
        venue_id: tournament.venue_id,
        staff_id: caller?.staffId || staff?.id || null,
        actor_type: fromDevice ? 'system' : 'staff',
        actor_name: actorName,
        action: `hand_for_hand_${action}`,
        action_category: 'tournament',
        target_type: 'tournament',
        target_id: String(tournament.id),
        target_name: tournament.name || null,
        status: 'success',
        metadata: {
          tournament_id: tournament.id,
          ...(fromDevice ? { access: 'device' } : {}),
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
    simultaneous_busts: isActive && Array.isArray(h4hState?.simultaneous_busts) ? h4hState.simultaneous_busts : [],
    started_at: h4hState?.started_at || null,
    updated_at: h4hState?.updated_at || null
  };
}

// Auth: staff session (guardStaff) OR paired table tablet credential (resolveTableTabletCaller + denyCrossVenue).
// Room-wide actions (start/stop/next_hand/advance/reset_round) require director roles via denyNonDirector;
// table-scoped actions (table_complete/table_in_progress/table_reset) allow dealers and table-locked tablets.
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase);
    if (!caller.ok) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const body = req.method === 'POST' && req.body && typeof req.body === 'object' ? req.body : {};
    let requestedAction = '';
    if (req.method === 'POST') {
      requestedAction = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
      if (!requestedAction) {
        requestedAction = body.active === false ? 'stop' : 'start';
      }
      if (TABLE_SCOPED_ACTIONS.has(requestedAction)) {
        if (caller.access === 'staff') {
          const staffRole = String(caller.role || '').toLowerCase();
          if (!TABLE_H4H_ROLES.has(staffRole)) {
            return res.status(403).json({
              success: false,
              error: { code: 'FORBIDDEN', message: 'Dealer Or Tournament Director Role Required' },
            });
          }
        }
      } else {
        if (caller.access === 'device') {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'Tournament Director Role Required' },
          });
        }
        if (denyNonDirector(res, caller.staff)) return;
      }
    }

    const { id: tournamentId } = req.query;
    if (!tournamentId) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
    }

    try {
      const { data: tournament, error: tErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, status, current_level, settings')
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

      // Venue scope: a valid session or device for one room must never reach another room's tournament.
      if (denyCrossVenue(res, { venue_id: caller.venueId }, tournament)) return;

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
          simultaneous_busts: currentActive && Array.isArray(existingH4H.simultaneous_busts) ? existingH4H.simultaneous_busts : [],
          started_at: existingH4H.started_at || clockState.hand_for_hand_started_at || null,
          updated_at: existingH4H.updated_at || clockState.hand_for_hand_started_at || null
        };
        return res.status(200).json({
          success: true,
          data: buildResponseData(currentState, activeTables)
        });
      }

      // POST: support explicit actions + backward-compatible { active: boolean } toggle
      const action = requestedAction;

      if (!VALID_ACTIONS.has(action)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Hand-For-Hand Action' }
        });
      }

      const nowIso = new Date().toISOString();
      const starting = action === 'start' || action === 'enable';
      const stopping = action === 'stop' || action === 'disable';
      const nextHand = action === 'next_hand' || action === 'advance' || action === 'reset_round';
      let actionTableNum = null;
      let bustRecord = null;

      if (TABLE_SCOPED_ACTIONS.has(action)) {
        if (!currentActive) {
          return res.status(409).json({
            success: false,
            error: { code: 'H4H_NOT_ACTIVE', message: 'Hand-For-Hand Is Not Active' },
          });
        }
        const rawTable = body.table_number !== undefined && body.table_number !== null && body.table_number !== ''
          ? body.table_number
          : (caller.access === 'device' ? caller.tableNumber : null);
        const tableNum = rawTable !== null ? Number(rawTable) : null;
        const validTable = Number.isInteger(tableNum) && tableNum > 0;

        if (action === 'record_h4h_bust') {
          const bustEntryId = body.entry_id ? String(body.entry_id).trim() : null;
          const bustPlayerName = typeof body.player_name === 'string' ? body.player_name.trim().slice(0, 120) : '';
          if (!bustEntryId && !bustPlayerName) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'entry_id Or player_name Is Required To Record An H4H Bust' },
            });
          }
          if (caller.access === 'device') {
            if (!validTable) {
              return res.status(400).json({
                success: false,
                error: { code: 'VALIDATION_ERROR', message: 'Valid Positive Table Number Required' },
              });
            }
            if (denyWrongDeviceTable(res, caller, tableNum)) return;
          }
          actionTableNum = validTable ? tableNum : null;
          bustRecord = {
            entry_id: bustEntryId,
            player_name: bustPlayerName || 'Player',
            table_number: actionTableNum,
            seat_number: Number.isInteger(Number(body.seat_number)) && Number(body.seat_number) > 0
              ? Number(body.seat_number)
              : null,
            pre_hand_chips: Math.max(0, Math.round(Number(body.pre_hand_chips ?? body.starting_chips ?? 0) || 0)),
            recorded_at: nowIso,
          };
        } else {
          if (!validTable) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Valid Positive Table Number Required' }
            });
          }
          if (denyWrongDeviceTable(res, caller, tableNum)) return;

          let tableAssignedToTournament = activeTables.includes(tableNum);
          if (!tableAssignedToTournament) {
            const { data: assignedTbl, error: assignedTblErr } = await supabase
              .from('commander_tables')
              .select('id')
              .eq('venue_id', tournament.venue_id)
              .eq('tournament_id', tournamentId)
              .eq('table_number', tableNum)
              .maybeSingle();
            if (assignedTblErr) {
              console.error('[tournaments/hand-for-hand] table assignment lookup failed', {
                tournamentId, tableNum, code: assignedTblErr.code, message: assignedTblErr.message,
              });
              return res.status(500).json({
                success: false,
                error: { code: 'DB_ERROR', message: 'Failed To Verify Tournament Table Assignment' },
              });
            }
            tableAssignedToTournament = Boolean(assignedTbl);
          }
          if (!tableAssignedToTournament) {
            return res.status(403).json({
              success: false,
              error: { code: 'TABLE_NOT_IN_TOURNAMENT', message: 'Table Is Not Assigned To This Tournament' },
            });
          }
          actionTableNum = tableNum;
        }
      }

      let nextCurrentMessage = null;
      if (action === 'next_hand' && body.broadcast_message !== false) {
        const msgText = (typeof body.message === 'string' && body.message.trim())
          ? body.message.trim().slice(0, 300)
          : 'All Tables Complete. Dealers, Deal The Next Hand!';
        nextCurrentMessage = {
          id: `h4h_next_${Date.now()}`,
          type: 'announcement',
          text: msgText,
          message: msgText,
          updated_at: nowIso,
          created_at: nowIso,
          expires_at: new Date(Date.now() + 60 * 1000).toISOString(),
        };
      }

      // The clock is written first and only its own fields change: a Pause or a
      // level change made since this request read the event is kept, not undone.
      if (starting || stopping || nextHand) {
        const clockWrite = await writeHandForHandClock(supabase, {
          tournament,
          caller,
          action,
          apply: (clock) => ({
            ...clock,
            hand_for_hand: !stopping,
            hand_for_hand_started_at: stopping
              ? null
              : (starting ? nowIso : (existingH4H.started_at || clock.hand_for_hand_started_at || nowIso)),
            ...(nextCurrentMessage ? { current_message: nextCurrentMessage } : {}),
          }),
        });
        if (clockWrite.conflict) {
          return res.status(409).json({ success: false, error: { code: 'CLOCK_CONFLICT', message: 'Clock Changed On Another Device. Review The Current Clock Before Retrying.' } });
        }
        if (clockWrite.error) {
          console.error('[tournaments/hand-for-hand] clock write failed', { tournamentId, action, code: clockWrite.error.code, message: clockWrite.error.message });
          return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Update Hand-For-Hand State' } });
        }
      }

      // Then the hand-for-hand record, worked out from the row it is written to,
      // so two tables finishing at the same moment are both counted.
      let nextH4HState = null;
      const patched = await applyTournamentSettingsPatch(supabase, {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          nextH4HState = nextHandForHandState(action, {
            fresh: fresh.hand_for_hand_state,
            clockState: fresh.clock_state,
            readRound: Math.max(1, Number(existingH4H.round_number) || 1),
            activeTables, tableNum: actionTableNum, bustRecord, nowIso,
          });
          return {
            hand_for_hand_state: nextH4HState,
            ...(nextCurrentMessage ? { current_message: nextCurrentMessage } : {}),
          };
        },
      });
      if (patched.error?.code === 'H4H_NOT_ACTIVE') {
        return res.status(409).json({ success: false, error: { code: 'H4H_NOT_ACTIVE', message: 'Hand-For-Hand Is Not Active' } });
      }
      if (patched.conflict) {
        return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
      }
      if (!patched.ok) {
        console.error('[tournaments/hand-for-hand] settings update failed', {
          tournamentId, action, code: patched.error?.code, message: patched.error?.message
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Update Hand-For-Hand State' } });
      }

      const finalActiveTables = nextH4HState.active_tables?.length > 0 ? nextH4HState.active_tables : activeTables;
      const responseData = buildResponseData(nextH4HState, finalActiveTables);

      await logHandForHandAudit(supabase, {
        tournament,
        staff: caller.staff,
        caller,
        action,
        h4hState: nextH4HState,
        progress: responseData
      });

      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: actionTableNum,
        reason: `hand_for_hand_${action}`,
      });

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
