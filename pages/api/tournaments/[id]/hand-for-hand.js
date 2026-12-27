/**
 * Hard Multi-Table Hand-for-Hand Barrier API (Wave 4 + Phase-3 P3-16)
 * GET  /api/commander/tournaments/[id]/hand-for-hand - Read synchronized multi-table H4H progress
 * POST /api/commander/tournaments/[id]/hand-for-hand - Start/activate, stop/deactivate, table_complete,
 *      table_hand_complete (auto-unlock + 120s TDA clock burn), table_in_progress, table_reset,
 *      next_hand/advance/reset_round, record_h4h_bust, clear_h4h_busts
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
import { emitServerVenuePulse } from '../../../../src/lib/commander/venueRealtimePulse';
import {
  TDA_HAND_FOR_HAND_BURN_SECONDS,
  burnHandForHandClockState,
  applyTableHandCompletion,
} from '../../../../src/lib/commander/handForHandBarrier';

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
  'activate',
  'stop',
  'disable',
  'deactivate',
  'table_complete',
  'table_hand_complete',
  'table_in_progress',
  'table_reset',
  'next_hand',
  'advance',
  'reset_round',
  'record_h4h_bust',
  'clear_h4h_busts',
]);

const TABLE_SCOPED_ACTIONS = new Set([
  'table_complete',
  'table_hand_complete',
  'table_in_progress',
  'table_reset',
  'record_h4h_bust',
]);
const TABLE_H4H_ROLES = new Set(['owner', 'manager', 'admin', 'dualrate', 'floor', 'dealer']);

function isMissingH4hColumnError(err) {
  if (!err) return false;
  const text = `${err.code || ''} ${err.message || ''}`;
  return /42703|PGRST204|column .* does not exist|could not find the .* column|unknown column/i.test(text);
}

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
    all_tables_complete: allTablesComplete,
  };
}

const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/**
 * The hand-for-hand record after one action, from the record that is stored now.
 * Pure. Throws H4H_NOT_ACTIVE when a table reports to a round that was stopped.
 */
export function nextHandForHandState(action, {
  fresh, clockState, readRound = 1, activeTables = [], tableNum = null, bustRecord = null, nowIso,
  colActive = undefined, colRound = undefined, colCompleted = undefined,
}) {
  const now = asObject(fresh);
  const clock = asObject(clockState);
  const active = now.active !== undefined
    ? Boolean(now.active)
    : (colActive !== undefined ? Boolean(colActive) : Boolean(clock.hand_for_hand));
  const round = Math.max(1, Number(now.round_number ?? colRound) || 1);
  const completed = Array.isArray(now.completed_tables)
    ? now.completed_tables
    : (Array.isArray(colCompleted) ? colCompleted : []);
  const busts = Array.isArray(now.simultaneous_busts) ? now.simultaneous_busts : [];
  const startedAt = now.started_at || clock.hand_for_hand_started_at || null;

  if (action === 'start' || action === 'enable' || action === 'activate') {
    return { active: true, round_number: 1, completed_tables: [], active_tables: activeTables, simultaneous_busts: [], started_at: nowIso, updated_at: nowIso };
  }
  if (action === 'stop' || action === 'disable' || action === 'deactivate') {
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
      updated_at: nowIso,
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
  if (action === 'table_hand_complete') {
    const barrierOutcome = applyTableHandCompletion({
      handForHandActive: true,
      handForHandRound: round,
      completedTables: completed,
      activeTables,
      reportingTableNumber: tableNum,
    });
    if (barrierOutcome.ok && barrierOutcome.roundAdvanced) {
      return {
        active: true,
        round_number: barrierOutcome.nextRound,
        completed_tables: [],
        active_tables: activeTables,
        simultaneous_busts: [],
        started_at: startedAt || nowIso,
        updated_at: nowIso,
        round_advanced: true,
      };
    }
    return {
      ...base,
      completed_tables: barrierOutcome.ok ? barrierOutcome.nextCompletedTables : completed,
      active_tables: activeTables,
      simultaneous_busts: busts,
      round_advanced: false,
    };
  }
  const progress = computeHandForHandProgress(
    activeTables,
    action === 'table_complete' ? [...completed, tableNum] : completed.filter((t) => Number(t) !== tableNum)
  );
  return { ...base, completed_tables: progress.completed_tables, active_tables: progress.active_tables, simultaneous_busts: busts };
}

/** Change hand-for-hand fields on the live clock, re-reading if it moved. */
async function writeHandForHandClock(supabase, { tournament, caller, action, apply, extraUpdates = {} }) {
  let row = tournament;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const clock = row.settings?.clock_state ?? null;
    const { error } = await supabase.rpc('commander_record_clock_correction', {
      p_tournament_id: tournament.id,
      p_clock_state: apply(asObject(clock), row),
      p_updates: extraUpdates,
      p_expected: { clock_state: clock, status: row.status, current_level: row.current_level ?? null },
      p_actor_id: caller.staffId || caller.staff?.id || null,
      p_actor_name: caller.label || null,
      p_action: `hand_for_hand_${action}`,
    });
    if (!error) return { ok: true };
    if (!isStaleWrite(error)) return { error };
    const { data: again, error: readErr } = await supabase
      .from('commander_tournaments')
      .select('id, status, current_level, level_time_remaining, settings')
      .eq('id', tournament.id)
      .maybeSingle();
    if (readErr || !again) return { error: readErr || new Error('Tournament Not Found') };
    row = again;
  }
  return { conflict: true };
}

async function syncHandForHandColumnsBestEffort(supabase, tournamentId, {
  active,
  roundNumber,
  completedTables,
  nextLevelSeconds = undefined,
}) {
  const payload = {
    hand_for_hand_active: Boolean(active),
    hand_for_hand_round: Boolean(active) ? Math.max(1, Number(roundNumber) || 1) : 0,
    hand_for_hand_completed_tables: Boolean(active) && Array.isArray(completedTables) ? completedTables : [],
    ...(nextLevelSeconds !== undefined && nextLevelSeconds !== null
      ? { level_time_remaining: nextLevelSeconds }
      : {}),
  };
  const { error } = await supabase
    .from('commander_tournaments')
    .update(payload)
    .eq('id', tournamentId);
  if (error && !isMissingH4hColumnError(error)) {
    console.warn('[tournaments/hand-for-hand] H4H column sync warning:', error.message || error);
  }
}

async function fetchActiveTables(supabase, tournamentId, venueId = null) {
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
      tournamentId, code: error.code, message: error.message, details: error.details,
    });
    return { activeTables: [], error };
  }

  let activeTables = [...new Set(
    (rows || [])
      .map((r) => Number(r.table_number))
      .filter((n) => Number.isInteger(n) && n > 0)
  )].sort((a, b) => a - b);

  if (activeTables.length === 0 && venueId != null) {
    const { data: assigned, error: assignedErr } = await supabase
      .from('commander_tables')
      .select('table_number')
      .eq('venue_id', venueId)
      .eq('tournament_id', tournamentId)
      .eq('status', 'in_use')
      .limit(200);
    if (assignedErr) {
      console.warn('[tournaments/hand-for-hand] assigned tables lookup warning:', assignedErr.message || assignedErr);
    }
    if (Array.isArray(assigned) && assigned.length > 0) {
      activeTables = [...new Set(
        assigned.map((t) => Number(t.table_number)).filter((n) => Number.isInteger(n) && n > 0)
      )].sort((a, b) => a - b);
    }
  }

  return { activeTables, error: null };
}

async function logHandForHandAudit(supabase, { tournament, staff, caller, action, h4hState, progress }) {
  try {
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
          total_tables: progress.total_tables,
        },
      });

    if (auditErr) {
      console.error('[tournaments/hand-for-hand] commander_audit_logs insert failed', {
        tournamentId: tournament.id, action, code: auditErr.code, message: auditErr.message,
      });
    }
  } catch (err) {
    console.error('[tournaments/hand-for-hand] audit log threw:', err?.message || err);
  }
}

function buildResponseData(h4hState, activeTables) {
  const isActive = Boolean(h4hState?.active);
  const roundNum = isActive ? Math.max(1, Number(h4hState?.round_number) || 1) : 0;
  const progress = computeHandForHandProgress(
    activeTables,
    isActive ? (h4hState?.completed_tables || []) : []
  );

  return {
    active: isActive,
    hand_for_hand: isActive,
    hand_for_hand_active: isActive,
    round_number: roundNum,
    hand_for_hand_round: roundNum,
    active_tables: progress.active_tables,
    completed_tables: progress.completed_tables,
    pending_tables: progress.pending_tables,
    waiting_on_tables: progress.pending_tables,
    barrier_locked: isActive && progress.pending_tables.length > 0 && progress.completed_tables.length > 0,
    completed_count: progress.completed_count,
    total_tables: progress.total_tables,
    all_tables_complete: progress.all_tables_complete,
    simultaneous_busts: isActive && Array.isArray(h4hState?.simultaneous_busts) ? h4hState.simultaneous_busts : [],
    started_at: h4hState?.started_at || null,
    updated_at: h4hState?.updated_at || null,
  };
}

function fireTournamentPulse(venueId) {
  if (venueId == null) return;
  Promise.resolve(
    emitServerVenuePulse({ venueId: Number(venueId), entity: 'tournaments' })
  ).catch(() => {});
}

// Auth: staff session (guardStaff) OR paired table tablet credential (resolveTableTabletCaller + denyCrossVenue).
// Room-wide actions (start/activate/stop/deactivate/next_hand/advance/reset_round) require director roles via denyNonDirector;
// table-scoped actions (table_complete/table_hand_complete/table_in_progress/table_reset) allow dealers and table-locked tablets.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, {
      allowDevice: true,
      guardStaffImpl: guardStaff,
    });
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
      let tournament = null;
      let tErr = null;
      ({ data: tournament, error: tErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, status, current_level, level_time_remaining, settings, hand_for_hand_active, hand_for_hand_round, hand_for_hand_completed_tables')
        .eq('id', tournamentId)
        .maybeSingle());

      if (tErr && isMissingH4hColumnError(tErr)) {
        ({ data: tournament, error: tErr } = await supabase
          .from('commander_tournaments')
          .select('id, venue_id, name, status, current_level, settings')
          .eq('id', tournamentId)
          .maybeSingle());
      }

      if (tErr) {
        console.error('[tournaments/hand-for-hand] tournament read failed', {
          tournamentId, code: tErr.code, message: tErr.message, details: tErr.details,
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Tournament' } });
      }

      if (!tournament) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      }

      if (denyCrossVenue(res, { venue_id: caller.venueId }, tournament)) return;

      const settings = (tournament.settings && typeof tournament.settings === 'object') ? tournament.settings : {};
      const clockState = (settings.clock_state && typeof settings.clock_state === 'object') ? settings.clock_state : {};
      const existingH4H = (settings.hand_for_hand_state && typeof settings.hand_for_hand_state === 'object')
        ? settings.hand_for_hand_state
        : {};

      const currentActive = existingH4H.active !== undefined
        ? Boolean(existingH4H.active)
        : (tournament.hand_for_hand_active !== undefined
          ? Boolean(tournament.hand_for_hand_active)
          : Boolean(clockState.hand_for_hand));
      const currentRound = Math.max(
        1,
        Number(existingH4H.round_number ?? tournament.hand_for_hand_round) || 1
      );
      const currentCompleted = Array.isArray(existingH4H.completed_tables)
        ? existingH4H.completed_tables
        : (Array.isArray(tournament.hand_for_hand_completed_tables)
          ? tournament.hand_for_hand_completed_tables
          : []);

      const { activeTables, error: activeTablesErr } = await fetchActiveTables(
        supabase,
        tournamentId,
        tournament.venue_id
      );
      if (activeTablesErr) {
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Active Tables' } });
      }

      if (req.method === 'GET') {
        const currentState = {
          active: currentActive,
          round_number: currentActive ? currentRound : 0,
          completed_tables: currentActive ? currentCompleted : [],
          simultaneous_busts: currentActive && Array.isArray(existingH4H.simultaneous_busts) ? existingH4H.simultaneous_busts : [],
          started_at: existingH4H.started_at || clockState.hand_for_hand_started_at || null,
          updated_at: existingH4H.updated_at || clockState.hand_for_hand_started_at || null,
        };
        return res.status(200).json({
          success: true,
          data: buildResponseData(currentState, activeTables),
        });
      }

      const action = requestedAction;

      if (!VALID_ACTIONS.has(action)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Hand-For-Hand Action' },
        });
      }

      const nowIso = new Date().toISOString();
      const starting = action === 'start' || action === 'enable' || action === 'activate';
      const stopping = action === 'stop' || action === 'disable' || action === 'deactivate';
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
              error: { code: 'VALIDATION_ERROR', message: 'Valid Positive Table Number Required' },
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

      // Apply atomic settings patch so two tables finishing at the exact same moment both count
      let nextH4HState = null;
      let burnedClockSeconds = 0;
      let nextClockSecondsRemaining = tournament.level_time_remaining ?? settings.clock_seconds_remaining ?? null;

      const patched = await applyTournamentSettingsPatch(supabase, {
        tournamentId,
        venueId: tournament.venue_id,
        computePatch: (fresh) => {
          nextH4HState = nextHandForHandState(action, {
            fresh: fresh.hand_for_hand_state,
            clockState: fresh.clock_state,
            readRound: currentRound,
            activeTables,
            tableNum: actionTableNum,
            bustRecord,
            nowIso,
            colActive: tournament.hand_for_hand_active,
            colRound: tournament.hand_for_hand_round,
            colCompleted: tournament.hand_for_hand_completed_tables,
          });

          const patchOut = {
            hand_for_hand_state: nextH4HState,
            ...(nextCurrentMessage ? { current_message: nextCurrentMessage } : {}),
          };

          // P3-16: When table_hand_complete completes the final remaining table in the round,
          // burn 120 seconds (2 minutes per TDA Hand-for-Hand rule) from the tournament clock.
          if (action === 'table_hand_complete' && nextH4HState.round_advanced) {
            const burned = burnHandForHandClockState({
              clockState: fresh.clock_state,
              levelTimeRemaining: tournament.level_time_remaining,
              settingsClockSeconds: fresh.clock_seconds_remaining ?? null,
              burnSeconds: TDA_HAND_FOR_HAND_BURN_SECONDS,
            });
            burnedClockSeconds = burned.burnedSeconds;
            nextClockSecondsRemaining = burned.nextSecondsRemaining;
            if (burned.nextSecondsRemaining !== null) {
              patchOut.clock_seconds_remaining = burned.nextSecondsRemaining;
            }
          } else {
            burnedClockSeconds = 0;
          }

          return patchOut;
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
          tournamentId, action, code: patched.error?.code, message: patched.error?.message,
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Update Hand-For-Hand State' } });
      }

      // Apply 120s TDA clock burn through the dedicated clock writer when table_hand_complete unlocked the round
      if (action === 'table_hand_complete' && nextH4HState.round_advanced) {
        await writeHandForHandClock(supabase, {
          tournament: {
            ...tournament,
            settings: patched.settings || tournament.settings,
          },
          caller,
          action: 'round_clock_burn',
          apply: (clock, rowSnap) =>
            burnHandForHandClockState({
              clockState: clock,
              levelTimeRemaining: rowSnap?.level_time_remaining ?? tournament.level_time_remaining,
              settingsClockSeconds: rowSnap?.settings?.clock_seconds_remaining ?? null,
              burnSeconds: TDA_HAND_FOR_HAND_BURN_SECONDS,
            }).nextClockState,
        });
      }

      // Sync dedicated Phase-3 columns (hand_for_hand_active, hand_for_hand_round, hand_for_hand_completed_tables, level_time_remaining)
      await syncHandForHandColumnsBestEffort(supabase, tournamentId, {
        active: nextH4HState.active,
        roundNumber: nextH4HState.round_number,
        completedTables: nextH4HState.completed_tables,
        nextLevelSeconds:
          action === 'table_hand_complete' && nextH4HState.round_advanced
            ? nextClockSecondsRemaining
            : undefined,
      });

      const finalActiveTables = nextH4HState.active_tables?.length > 0 ? nextH4HState.active_tables : activeTables;
      const responseData = {
        ...buildResponseData(nextH4HState, finalActiveTables),
        ...(action === 'table_hand_complete'
          ? {
              action,
              table_number: actionTableNum,
              round_advanced: Boolean(nextH4HState.round_advanced),
              burned_seconds: burnedClockSeconds,
              clock_seconds_remaining: nextClockSecondsRemaining,
            }
          : {}),
      };

      await logHandForHandAudit(supabase, {
        tournament,
        staff: caller.staff,
        caller,
        action,
        h4hState: nextH4HState,
        progress: responseData,
      });

      fireTournamentPulse(tournament.venue_id);
      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: actionTableNum,
        reason: `hand_for_hand_${action}`,
      });

      return res.status(200).json({
        success: true,
        data: responseData,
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
