/**
 * Room-Wide Table-Change Request Queue & Atomic Seat Transfer API
 * GET   /api/commander/floor/table-changes?venue_id=X - List active & recent table-change requests
 * GET   /api/commander/floor/table-changes?venue_id=X&preview_transfer_id=ID[&target_table_number=N]
 *       - Also resolve live source seat + destination open seats (`transfer_preview`)
 * POST  /api/commander/floor/table-changes - Create a table-change request with duplicate guard
 * PATCH /api/commander/floor/table-changes - Update status (`complete` | `cancel`) or FIFO priority (`move_up` | `move_down`)
 *       - On `complete`, executes atomic `commander_floor_table_change_seat` FIRST when the player
 *         is seated in an active game and a destination active game exists, failing closed (409)
 *         without completing the queue row if the seat was taken or the player moved.
 *
 * Persists inside `commander_venue_settings.desk_customization.table_change_queue`
 * using optimistic CAS (`patchDeskKeyIfUnchanged`), strictly bounded to active items
 * plus the last 25 completed/canceled items so JSONB stays compact, and logs every
 * state change to `commander_audit_logs`.
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue` + waitlist/floor permission on writes)
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DESK_VERSION_COLUMNS,
  DESK_CONFLICT_BODY,
  patchDeskKeyIfUnchanged,
} from '../../../src/lib/commander/deskCustomizationWrite';
import {
  floorRejection,
  isFloorRequestId,
  invalidRequestId,
} from '../../../src/lib/commander/floorOperationServer';
import { resolveAuditActor } from '../../../src/lib/commander/auditActor';
import { broadcastTableSync } from '../../../src/lib/commander/tableTabletAuth';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

export const MAX_RECENT_CLOSED_REQUESTS = 25;
const MAX_ACTIVE_REQUESTS = 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/table-changes');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseTableNumber(raw, required = false) {
  if (raw === null || raw === undefined || raw === '') {
    return required ? undefined : null;
  }
  const str = String(raw).trim().toLowerCase();
  if (!required && (str === 'any' || str === 'any_table')) return null;
  const num = Number(str.replace(/^t(?:able)?[\s#_-]*/i, ''));
  if (!Number.isInteger(num) || num < 1 || num > 500) return undefined;
  return num;
}

function parseSeatNumber(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 10) return undefined;
  return num;
}

function normalizePlayerKey(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function sortActiveQueue(items) {
  return items
    .slice()
    .sort((a, b) => {
      const pa = Number.isFinite(Number(a?.priority)) ? Number(a.priority) : Number.MAX_SAFE_INTEGER;
      const pb = Number.isFinite(Number(b?.priority)) ? Number(b.priority) : Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      const ta = Date.parse(a?.created_at || '') || 0;
      const tb = Date.parse(b?.created_at || '') || 0;
      return ta - tb;
    });
}

function sortHistoryDesc(items) {
  return items
    .slice()
    .sort((a, b) => {
      const ta = Date.parse(a?.completed_at || a?.canceled_at || a?.updated_at || a?.created_at || '') || 0;
      const tb = Date.parse(b?.completed_at || b?.canceled_at || b?.updated_at || b?.created_at || '') || 0;
      return tb - ta;
    });
}

/**
 * Pure helper: bounds `table_change_queue` to active waiting items (re-indexed 1..N)
 * plus the most recent 25 completed/canceled items so JSONB stays tiny.
 */
export function compactTableChangeQueue(queue = []) {
  const list = Array.isArray(queue) ? queue.filter((x) => x && typeof x === 'object') : [];
  const active = sortActiveQueue(
    list.filter((r) => String(r.status || 'waiting').toLowerCase() === 'waiting')
  )
    .slice(0, MAX_ACTIVE_REQUESTS)
    .map((item, idx) => ({ ...item, status: 'waiting', priority: idx + 1 }));

  const closed = sortHistoryDesc(
    list.filter((r) => String(r.status || 'waiting').toLowerCase() !== 'waiting')
  ).slice(0, MAX_RECENT_CLOSED_REQUESTS);

  return [...active, ...closed];
}

function extractQueue(deskCustomization) {
  const desk = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  return Array.isArray(desk.table_change_queue) ? desk.table_change_queue : [];
}

function splitQueue(queue) {
  const compacted = compactTableChangeQueue(queue);
  const active = compacted.filter((r) => r.status === 'waiting');
  const recent = compacted.filter((r) => r.status !== 'waiting');
  return { active, recent, compacted };
}

/**
 * Resolves the player's current active seat on `from_table` and the destination table's
 * active game + live open seats (excluding `commander_seats`, `commander_table_seats`,
 * and active `commander_table_sessions`).
 */
export async function resolveTableChangeTransferPreview(
  supabase,
  venueId,
  queueItem,
  requestedTargetTableNumber = null,
  { forPreview = true } = {}
) {
  const [tablesRes, gamesRes] = await Promise.all([
    supabase
      .from('commander_tables')
      .select('id, table_number, table_name, max_seats, game_type, stakes, status')
      .eq('venue_id', venueId)
      .limit(200),
    supabase
      .from('commander_games')
      .select('id, table_id, game_type, stakes, status, current_players, max_players')
      .eq('venue_id', venueId)
      .in('status', ['waiting', 'running'])
      .limit(200),
  ]);

  if (tablesRes.error || gamesRes.error) {
    return { error: tablesRes.error || gamesRes.error };
  }

  const tables = Array.isArray(tablesRes.data) ? tablesRes.data : [];
  const games = Array.isArray(gamesRes.data) ? gamesRes.data : [];

  const tableById = new Map(tables.map((t) => [String(t.id), t]));
  const tableByNum = new Map(tables.map((t) => [Number(t.table_number), t]));

  const activeGameByTableNum = new Map();
  for (const g of games) {
    const t = g.table_id ? tableById.get(String(g.table_id)) : null;
    if (t && t.table_number != null && !activeGameByTableNum.has(Number(t.table_number))) {
      activeGameByTableNum.set(Number(t.table_number), { game: g, table: t });
    }
  }

  const fromTableNum = Number(queueItem.from_table);
  const sourceEntry = activeGameByTableNum.get(fromTableNum) || null;
  const sourceGame = sourceEntry?.game || null;
  const sourceTable = sourceEntry?.table || tableByNum.get(fromTableNum) || null;

  const effectiveTargetTableNumber = requestedTargetTableNumber != null
    ? Number(requestedTargetTableNumber)
    : (queueItem.to_table != null ? Number(queueItem.to_table) : null);

  const relevantEntries = [];
  const seenGameIds = new Set();
  const addEntry = (entry) => {
    if (!entry?.game?.id) return;
    const gid = String(entry.game.id);
    if (seenGameIds.has(gid)) return;
    seenGameIds.add(gid);
    relevantEntries.push(entry);
  };

  if (sourceEntry) addEntry(sourceEntry);
  if (effectiveTargetTableNumber != null) {
    const explicitTarget = activeGameByTableNum.get(effectiveTargetTableNumber);
    if (explicitTarget) addEntry(explicitTarget);
  }
  if (forPreview) {
    for (const entry of activeGameByTableNum.values()) {
      addEntry(entry);
    }
  }

  const relevantGameIds = relevantEntries.map((e) => e.game.id);
  const relevantTableNumbers = [...new Set(relevantEntries.map((e) => Number(e.table.table_number)).filter(Number.isFinite))];

  let gameSeats = [];
  let tableSeats = [];
  let tableSessions = [];

  if (relevantGameIds.length > 0 && relevantTableNumbers.length > 0) {
    const [seatsRes, physRes, sessRes] = await Promise.all([
      supabase
        .from('commander_seats')
        .select('id, game_id, seat_number, player_id, player_name, status, seated_at')
        .in('game_id', relevantGameIds)
        .neq('status', 'empty')
        .limit(500),
      supabase
        .from('commander_table_seats')
        .select('table_number, seat_number, member_id, player_name, status')
        .eq('venue_id', venueId)
        .in('table_number', relevantTableNumbers)
        .neq('status', 'empty')
        .limit(500),
      supabase
        .from('commander_table_sessions')
        .select('id, table_number, seat_number, member_id, player_name, status')
        .eq('venue_id', venueId)
        .in('table_number', relevantTableNumbers)
        .in('status', ['active', 'paused', 'meal_break'])
        .limit(500),
    ]);

    if (seatsRes.error || physRes.error || sessRes.error) {
      return { error: seatsRes.error || physRes.error || sessRes.error };
    }

    gameSeats = Array.isArray(seatsRes.data) ? seatsRes.data : [];
    tableSeats = Array.isArray(physRes.data) ? physRes.data : [];
    tableSessions = Array.isArray(sessRes.data) ? sessRes.data : [];
  }

  const seatsByGameId = new Map();
  for (const s of gameSeats) {
    const gid = String(s.game_id);
    if (!seatsByGameId.has(gid)) seatsByGameId.set(gid, []);
    seatsByGameId.get(gid).push(s);
  }

  const physByTableNum = new Map();
  for (const ts of tableSeats) {
    const tn = Number(ts.table_number);
    if (!physByTableNum.has(tn)) physByTableNum.set(tn, []);
    physByTableNum.get(tn).push(ts);
  }

  const sessByTableNum = new Map();
  for (const ses of tableSessions) {
    if (ses.seat_number == null) continue;
    const tn = Number(ses.table_number);
    if (!sessByTableNum.has(tn)) sessByTableNum.set(tn, []);
    sessByTableNum.get(tn).push(ses);
  }

  const computeOpenSeats = (entry) => {
    if (!entry?.game || !entry?.table) return [];
    const tn = Number(entry.table.table_number);
    const maxSeats = Math.min(Number(entry.table.max_seats) || 10, Number(entry.game.max_players) || 9, 10);
    const occupied = new Set();
    for (const s of seatsByGameId.get(String(entry.game.id)) || []) {
      occupied.add(Number(s.seat_number));
    }
    for (const ts of physByTableNum.get(tn) || []) {
      occupied.add(Number(ts.seat_number));
    }
    for (const ses of sessByTableNum.get(tn) || []) {
      occupied.add(Number(ses.seat_number));
    }
    const open = [];
    for (let n = 1; n <= maxSeats; n += 1) {
      if (!occupied.has(n)) open.push(n);
    }
    return open;
  };

  // Match the player's current seat on sourceGame
  let sourceSeat = null;
  if (sourceGame) {
    const srcSeats = (seatsByGameId.get(String(sourceGame.id)) || []).filter((s) =>
      ['occupied', 'away'].includes(String(s.status || '').toLowerCase())
    );
    const targetPlayerKey = normalizePlayerKey(queueItem.player_name);
    const memberIdLower = queueItem.member_id ? String(queueItem.member_id).toLowerCase() : null;
    sourceSeat = (memberIdLower
      ? srcSeats.find((s) => s.player_id && String(s.player_id).toLowerCase() === memberIdLower)
      : null)
      || srcSeats.find((s) => normalizePlayerKey(s.player_name) === targetPlayerKey)
      || null;
  }

  // Build candidate destination tables for 'Any Table' or destination switching in modal
  const reqGameNorm = String(queueItem.game_type || '').trim().toLowerCase();
  const reqStakesNorm = normalizeStakes(queueItem.stakes);
  const candidateTargets = [];
  for (const entry of activeGameByTableNum.values()) {
    if (sourceGame && String(entry.game.id) === String(sourceGame.id)) continue;
    if (Number(entry.table.table_number) === fromTableNum) continue;
    const openSeats = computeOpenSeats(entry);
    const maxSeats = Math.min(Number(entry.table.max_seats) || 10, Number(entry.game.max_players) || 9, 10);
    const sameGame =
      (!reqGameNorm || String(entry.game.game_type || '').trim().toLowerCase() === reqGameNorm)
      && (!reqStakesNorm || normalizeStakes(entry.game.stakes) === reqStakesNorm);
    candidateTargets.push({
      game_id: entry.game.id,
      table_id: entry.table.id,
      table_number: Number(entry.table.table_number),
      game_type: String(entry.game.game_type || entry.table.game_type || '').toUpperCase(),
      stakes: entry.game.stakes || entry.table.stakes || '',
      max_seats: maxSeats,
      player_count: Math.max(0, maxSeats - openSeats.length),
      open_seats: openSeats,
      same_game: sameGame,
    });
  }
  candidateTargets.sort((a, b) => (
    (b.same_game ? 1 : 0) - (a.same_game ? 1 : 0)
    || (b.open_seats.length > 0 ? 1 : 0) - (a.open_seats.length > 0 ? 1 : 0)
    || a.table_number - b.table_number
  ));

  let resolvedTargetEntry = effectiveTargetTableNumber != null
    ? (activeGameByTableNum.get(effectiveTargetTableNumber) || null)
    : null;

  if (!resolvedTargetEntry && forPreview && effectiveTargetTableNumber == null && candidateTargets.length > 0) {
    const firstCandidate = candidateTargets.find((c) => c.open_seats.length > 0) || candidateTargets[0];
    resolvedTargetEntry = activeGameByTableNum.get(firstCandidate.table_number) || null;
  }

  const targetGame = resolvedTargetEntry?.game || null;
  const targetTable = resolvedTargetEntry?.table || null;
  const targetTableNumber = targetTable?.table_number != null
    ? Number(targetTable.table_number)
    : (effectiveTargetTableNumber != null ? Number(effectiveTargetTableNumber) : null);
  const openSeats = resolvedTargetEntry ? computeOpenSeats(resolvedTargetEntry) : [];

  let canExecuteSeatMove = true;
  let reason = null;

  if (!sourceGame) {
    canExecuteSeatMove = false;
    reason = `No Active Game Found On Table ${fromTableNum}`;
  } else if (!sourceSeat) {
    canExecuteSeatMove = false;
    reason = `${queueItem.player_name} Was Not Found Seated At Table ${fromTableNum}`;
  } else if (!targetGame) {
    canExecuteSeatMove = false;
    reason = targetTableNumber != null
      ? `No Active Game Found On Table ${targetTableNumber}`
      : 'Select A Destination Table To Preview Open Seats';
  } else if (String(sourceGame.id) === String(targetGame.id)) {
    canExecuteSeatMove = false;
    reason = 'Destination Table Must Differ From Origin Table';
  } else if (openSeats.length === 0) {
    canExecuteSeatMove = false;
    reason = `Table ${targetTableNumber} Has No Open Seats Available`;
  }

  return {
    preview: {
      request_id: queueItem.id,
      player_name: queueItem.player_name,
      from_table_number: fromTableNum,
      source_table_id: sourceTable?.id || null,
      source_game_id: sourceGame?.id || null,
      source_seat_number: sourceSeat?.seat_number != null ? Number(sourceSeat.seat_number) : null,
      seat_id: sourceSeat?.id || null,
      // The seat's own account only. A request's member_id is a club member id,
      // and the move refused every player whose seat has no linked account.
      source_player_id: sourceSeat?.player_id || null,
      source_player_name: sourceSeat?.player_name || queueItem.player_name,
      source_seated_at: sourceSeat?.seated_at || null,
      target_game_id: targetGame?.id || null,
      target_table_number: targetTableNumber,
      open_seats: openSeats,
      can_execute_seat_move: canExecuteSeatMove,
      reason,
      candidate_targets: candidateTargets,
    },
  };
}

async function writeAudit(supabase, { venueId, staff, action, requestId, targetName, metadata }) {
  const { staffId, userId, actorType } = await resolveAuditActor(supabase, staff);
  const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
    venue_id: venueId,
    staff_id: staffId,
    user_id: userId,
    actor_type: actorType,
    actor_name: staff?.display_name || staff?.name || 'Floor Staff',
    action,
    action_category: 'table',
    target_type: 'table_change_queue',
    target_id: String(requestId),
    target_name: targetName || 'Table-Change Request',
    status: 'success',
    metadata: {
      ...metadata,
      staff_role: staff?.role || 'staff',
    },
  });
  if (auditErr) {
    console.warn('[floor/table-changes] Audit insert warning:', auditErr.message || auditErr);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (body.venue_id ?? req.query?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Table-Change Queue')) return;

    if (
      req.method !== 'GET'
      && denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Managing Table-Change Requests')
    ) {
      return;
    }

    const supabase = getSupabase();

    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.error('[floor/table-changes] Settings fetch error:', settingsErr.message || settingsErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Table-Change Queue' },
      });
    }

    const existingQueue = extractQueue(settingsRow?.desk_customization);

    if (
      req.method !== 'GET'
      && !(await enforceVenueFloorPermission(
        supabase,
        res,
        staff,
        'manage_table_changes',
        'Managing Table-Change Requests',
        settingsRow?.desk_customization || null
      ))
    ) {
      return;
    }

    if (req.method === 'GET') {
      const { active, recent } = splitQueue(existingQueue);
      const previewTransferId = typeof req.query?.preview_transfer_id === 'string'
        ? req.query.preview_transfer_id.trim()
        : '';

      if (previewTransferId) {
        const targetItem = active.find((r) => String(r.id) === previewTransferId) || null;
        if (!targetItem) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Table-Change Request Not Found' },
          });
        }
        const targetTableOverride = parseTableNumber(req.query?.target_table_number, false);
        if (targetTableOverride === undefined) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Invalid Destination Table Number' },
          });
        }
        const { preview, error: previewErr } = await resolveTableChangeTransferPreview(
          supabase,
          venueId,
          targetItem,
          targetTableOverride,
          { forPreview: true }
        );
        if (previewErr) {
          console.error('[floor/table-changes] Transfer preview query error:', previewErr.message || previewErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Load Seat Transfer Preview' },
          });
        }
        return res.status(200).json({
          success: true,
          data: {
            venue_id: venueId,
            requests: active,
            active_requests: active,
            recent_history: recent,
            total_active: active.length,
            transfer_preview: preview,
          },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          requests: active,
          active_requests: active,
          recent_history: recent,
          total_active: active.length,
        },
      });
    }

    const nowIso = new Date().toISOString();

    if (req.method === 'POST') {
      const playerName = String(body.player_name || '').replace(/\s+/g, ' ').trim();
      if (playerName.length < 1 || playerName.length > 80) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Player Name Is Required' },
        });
      }

      const rawMemberId = body.member_id ? String(body.member_id).trim() : null;
      if (rawMemberId && !UUID_RE.test(rawMemberId)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Member ID' },
        });
      }

      const fromTable = parseTableNumber(body.from_table, true);
      if (fromTable === undefined) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Origin Table Number Is Required' },
        });
      }

      const toTable = parseTableNumber(body.to_table, false);
      if (toTable === undefined) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Destination Table Number' },
        });
      }

      if (toTable !== null && toTable === fromTable) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Destination Table Must Differ From Origin Table' },
        });
      }

      const gameType = String(body.game_type || '').trim().toUpperCase().slice(0, 32);
      const stakes = String(body.stakes || '').trim().slice(0, 32);
      if (!gameType || !stakes) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Game Type And Stakes Are Required' },
        });
      }

      const notes = body.notes ? String(body.notes).trim().slice(0, 200) : null;

      const { active } = splitQueue(existingQueue);
      if (active.length >= MAX_ACTIVE_REQUESTS) {
        return res.status(409).json({
          success: false,
          error: { code: 'QUEUE_FULL', message: 'Table-Change Queue Has Reached Maximum Capacity' },
        });
      }

      // Duplicate guard: reject if player already has an active request from this table or to the same target
      const playerKey = normalizePlayerKey(playerName);
      const duplicate = active.find((r) => {
        const samePlayer = (rawMemberId && r.member_id && String(r.member_id).toLowerCase() === rawMemberId.toLowerCase())
          || normalizePlayerKey(r.player_name) === playerKey;
        if (!samePlayer) return false;
        return Number(r.from_table) === fromTable || (toTable !== null && Number(r.to_table) === toTable);
      });

      if (duplicate) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'DUPLICATE_TABLE_CHANGE_REQUEST',
            message: `${playerName} Already Has An Active Table-Change Request`,
          },
          data: { existing_request: duplicate },
        });
      }

      const newRequest = {
        id: crypto.randomUUID(),
        player_name: playerName,
        member_id: rawMemberId,
        from_table: fromTable,
        to_table: toTable,
        game_type: gameType,
        stakes,
        notes,
        status: 'waiting',
        priority: active.length + 1,
        created_at: nowIso,
        updated_at: nowIso,
        created_by_staff_id: staff.id || null,
      };

      const { active: nextActive, recent: nextRecent, compacted } = splitQueue([...existingQueue, newRequest]);
      const saved = await patchDeskKeyIfUnchanged(supabase, {
        venueId,
        readRow: settingsRow || null,
        path: ['table_change_queue'],
        value: compacted,
        updatedBy: staff.id || null,
      });

      if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      if (saved.error) {
        console.error('[floor/table-changes] Save add error:', saved.error.message || saved.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Save Table-Change Request' },
        });
      }

      await writeAudit(supabase, {
        venueId,
        staff,
        action: 'table_change_queue_added',
        requestId: newRequest.id,
        targetName: `${playerName} (T${fromTable} → ${toTable ? `T${toTable}` : 'Any'})`,
        metadata: {
          player_name: newRequest.player_name,
          member_id: newRequest.member_id,
          from_table: newRequest.from_table,
          to_table: newRequest.to_table,
          game_type: newRequest.game_type,
          stakes: newRequest.stakes,
        },
      });

      broadcastTableSync({
        venueId,
        tableNumber: fromTable,
        toTable,
        reason: 'table_change_added',
        event_type: 'table_change',
      });

      return res.status(201).json({
        success: true,
        data: {
          request: nextActive.find((r) => r.id === newRequest.id) || newRequest,
          requests: nextActive,
          active_requests: nextActive,
          recent_history: nextRecent,
          total_active: nextActive.length,
          message: `Table-Change Request Added For ${playerName}`,
        },
      });
    }

    // PATCH - complete | cancel | move_up | move_down
    // Note: when both `id` and `request_id` are present, `id` is the queue row ID and
    // `request_id` (or `operation_key`) is the idempotency UUID for atomic seat transfer.
    const hasExplicitId = typeof body.id === 'string' && body.id.trim().length > 0;
    const queueItemId = hasExplicitId
      ? body.id.trim()
      : (typeof body.request_id === 'string' ? body.request_id.trim() : '');
    const rawOpKey = typeof body.operation_key === 'string' && body.operation_key.trim()
      ? body.operation_key.trim()
      : (hasExplicitId && typeof body.request_id === 'string' && body.request_id.trim()
        ? body.request_id.trim()
        : null);

    if (rawOpKey && !isFloorRequestId(rawOpKey)) {
      return invalidRequestId(res);
    }

    const action = String(body.action || '').trim().toLowerCase();
    if (!queueItemId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Request ID Is Required' },
      });
    }
    if (!['complete', 'cancel', 'move_up', 'move_down'].includes(action)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Complete, Cancel, Move Up, Or Move Down' },
      });
    }

    const { active, recent } = splitQueue(existingQueue);
    const activeIdx = active.findIndex((r) => String(r.id) === queueItemId);

    if (activeIdx === -1) {
      const inHistory = recent.find((r) => String(r.id) === queueItemId);
      if (inHistory) {
        if (
          action === 'complete'
          && rawOpKey
          && inHistory.status === 'completed'
          && inHistory.transfer_receipt?.operation_key === rawOpKey
        ) {
          res.setHeader('X-Idempotent-Replay', 'true');
          return res.status(200).json({
            success: true,
            data: {
              request: inHistory,
              requests: active,
              active_requests: active,
              recent_history: recent,
              total_active: active.length,
              transfer_receipt: inHistory.transfer_receipt,
              message: `Moved ${inHistory.player_name} To Table ${inHistory.transfer_receipt.to_table} Seat ${inHistory.transfer_receipt.to_seat}`,
            },
          });
        }
        return res.status(409).json({
          success: false,
          error: { code: 'REQUEST_ALREADY_CLOSED', message: 'Table-Change Request Is Already Closed' },
        });
      }
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Table-Change Request Not Found' },
      });
    }

    const nextActiveList = active.slice();
    const nextRecentList = recent.slice();
    let updatedItem = nextActiveList[activeIdx];
    let responseMessage = 'Table-Change Queue Updated';
    let transferReceipt = null;
    let seatMoveSkipped = false;

    if (action === 'move_up' || action === 'move_down') {
      const swapIdx = action === 'move_up' ? activeIdx - 1 : activeIdx + 1;
      if (swapIdx >= 0 && swapIdx < nextActiveList.length) {
        const tmp = nextActiveList[swapIdx];
        nextActiveList[swapIdx] = { ...nextActiveList[activeIdx], updated_at: nowIso };
        nextActiveList[activeIdx] = { ...tmp, updated_at: nowIso };
        updatedItem = nextActiveList[swapIdx];
      }
      for (let i = 0; i < nextActiveList.length; i += 1) {
        nextActiveList[i] = { ...nextActiveList[i], priority: i + 1 };
      }
      updatedItem = nextActiveList.find((r) => String(r.id) === queueItemId) || updatedItem;
      responseMessage = action === 'move_up'
        ? `Moved ${updatedItem.player_name} Up In Queue`
        : `Moved ${updatedItem.player_name} Down In Queue`;
    } else {
      const isComplete = action === 'complete';
      const targetItem = nextActiveList[activeIdx];
      let seatedTable = null;

      if (isComplete) {
        const requestedTargetTable = parseTableNumber(
          body.target_table_number ?? body.seated_table,
          false
        );
        if (requestedTargetTable === undefined) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Invalid Seated Table Number' },
          });
        }

        const destinationSeatNumber = parseSeatNumber(body.destination_seat_number);
        if (destinationSeatNumber === undefined) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Invalid Destination Seat Number' },
          });
        }

        seatedTable = requestedTargetTable;
        const isMarkOnly = body.mark_only === true || body.execute_seat_move === false;
        const explicitSeatMove = body.execute_seat_move === true || destinationSeatNumber !== null;

        if (isMarkOnly) {
          seatMoveSkipped = true;
        } else {
          const { preview, error: previewErr } = await resolveTableChangeTransferPreview(
            supabase,
            venueId,
            targetItem,
            requestedTargetTable,
            { forPreview: false }
          );
          if (previewErr) {
            console.error('[floor/table-changes] Complete transfer lookup error:', previewErr.message || previewErr);
            return res.status(500).json({
              success: false,
              error: { code: 'DATABASE_ERROR', message: 'Failed To Resolve Seat Transfer State' },
            });
          }

          const hasSeatAndGames = Boolean(
            preview.source_game_id
            && preview.target_game_id
            && String(preview.source_game_id) !== String(preview.target_game_id)
            && (preview.source_seat_number != null || preview.seat_id)
          );

          if (hasSeatAndGames) {
            const targetSeatNum = destinationSeatNumber ?? preview.open_seats[0] ?? null;
            if (targetSeatNum === null) {
              return res.status(409).json({
                success: false,
                error: {
                  code: 'NO_OPEN_SEATS',
                  message: preview.reason || `Table ${preview.target_table_number} Has No Open Seats Available`,
                },
                data: { transfer_preview: preview },
              });
            }

            const actorId = staff.id && UUID_RE.test(String(staff.id)) ? String(staff.id) : null;
            const requestKey = rawOpKey || crypto.randomUUID();
            const pChange = {
              source_game_id: preview.source_game_id,
              target_game_id: preview.target_game_id,
              ...(preview.source_seat_number != null ? { source_seat_number: preview.source_seat_number } : {}),
              target_seat_number: targetSeatNum,
              ...(preview.seat_id ? { seat_id: preview.seat_id } : {}),
              expected: {
                ...(preview.source_player_id ? { player_id: preview.source_player_id } : {}),
                player_name: preview.source_player_name || targetItem.player_name,
                ...(preview.source_seated_at ? { seated_at: preview.source_seated_at } : {}),
              },
              ...(actorId ? { actor: actorId } : {}),
            };

            const { data: rpcData, error: rpcErr } = await supabase.rpc('commander_floor_table_change_seat', {
              p_venue: venueId,
              p_key: requestKey,
              p_change: pChange,
            });

            if (rpcErr) {
              const rejected = floorRejection(rpcErr, 'TABLE_CHANGE_SEAT_CONFLICT');
              if (rejected) {
                return res.status(rejected.status).json({
                  success: false,
                  error: rejected.error,
                  data: { transfer_preview: preview },
                });
              }
              console.error('[floor/table-changes] Atomic seat transfer RPC failed:', rpcErr.message || rpcErr);
              return res.status(500).json({
                success: false,
                error: { code: 'DATABASE_ERROR', message: 'Failed To Execute Atomic Seat Transfer' },
              });
            }

            const toTableRes = rpcData?.to_table ?? preview.target_table_number;
            const toSeatRes = rpcData?.to_seat ?? targetSeatNum;
            const fromTableRes = rpcData?.from_table ?? targetItem.from_table;
            const fromSeatRes = rpcData?.from_seat ?? preview.source_seat_number;

            transferReceipt = {
              from_table: fromTableRes,
              from_seat: fromSeatRes,
              to_table: toTableRes,
              to_seat: toSeatRes,
              player_name: rpcData?.player_name ?? targetItem.player_name,
              player_id: rpcData?.player_id ?? preview.source_player_id ?? null,
              source_players: rpcData?.source_players ?? null,
              target_players: rpcData?.target_players ?? null,
              session_moved: Boolean(rpcData?.session_moved),
              operation_key: requestKey,
              transferred_at: nowIso,
            };
            seatedTable = toTableRes;
            responseMessage = rpcData?.message
              || `Moved ${transferReceipt.player_name} From Table ${fromTableRes} Seat ${fromSeatRes} To Table ${toTableRes} Seat ${toSeatRes}`;
          } else if (explicitSeatMove) {
            return res.status(409).json({
              success: false,
              error: {
                code: 'SEAT_TRANSFER_UNAVAILABLE',
                message: preview.reason || 'Player Seat Or Destination Game Is Unavailable For Transfer',
              },
              data: { transfer_preview: preview },
            });
          } else {
            seatMoveSkipped = true;
          }
        }
      }

      updatedItem = {
        ...targetItem,
        status: isComplete ? 'completed' : 'canceled',
        updated_at: nowIso,
        ...(isComplete
          ? {
              completed_at: nowIso,
              completed_by_staff_id: staff.id || null,
              ...(seatedTable ? { seated_table: seatedTable } : {}),
              ...(transferReceipt ? { transfer_receipt: transferReceipt } : {}),
              ...(seatMoveSkipped ? { seat_move_skipped: true } : {}),
            }
          : {
              canceled_at: nowIso,
              canceled_by_staff_id: staff.id || null,
            }),
      };

      nextActiveList.splice(activeIdx, 1);
      nextRecentList.unshift(updatedItem);
      if (!transferReceipt) {
        responseMessage = isComplete
          ? `Marked ${updatedItem.player_name} As Moved`
          : `Canceled Table-Change Request For ${updatedItem.player_name}`;
      }
    }

    let finalSplit = splitQueue([...nextActiveList, ...nextRecentList]);
    let saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: settingsRow || null,
      path: ['table_change_queue'],
      value: finalSplit.compacted,
      updatedBy: staff.id || null,
    });

    // If the atomic seat move ALREADY committed in PostgreSQL and a concurrent
    // desk_customization edit raced our queue CAS write, re-read once and retry
    // so the moved player is never left dangling in the waiting queue.
    if (saved.conflict && transferReceipt) {
      const { data: freshRow, error: freshErr } = await supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (!freshErr && freshRow) {
        const freshSplit = splitQueue(extractQueue(freshRow.desk_customization));
        const freshActive = freshSplit.active.filter((r) => String(r.id) !== queueItemId);
        const freshRecent = [updatedItem, ...freshSplit.recent.filter((r) => String(r.id) !== queueItemId)];
        finalSplit = splitQueue([...freshActive, ...freshRecent]);
        saved = await patchDeskKeyIfUnchanged(supabase, {
          venueId,
          readRow: freshRow,
          path: ['table_change_queue'],
          value: finalSplit.compacted,
          updatedBy: staff.id || null,
        });
      }
    }

    if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    if (saved.error) {
      console.error('[floor/table-changes] Save patch error:', saved.error.message || saved.error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Table-Change Request' },
      });
    }

    await writeAudit(supabase, {
      venueId,
      staff,
      action: `table_change_queue_${action}`,
      requestId: updatedItem.id,
      targetName: `${updatedItem.player_name} (T${updatedItem.from_table} → ${updatedItem.to_table ? `T${updatedItem.to_table}` : 'Any'})`,
      metadata: {
        action,
        player_name: updatedItem.player_name,
        from_table: updatedItem.from_table,
        to_table: updatedItem.to_table,
        seated_table: updatedItem.seated_table ?? null,
        status: updatedItem.status,
        priority: updatedItem.priority ?? null,
        ...(transferReceipt ? { transfer_receipt: transferReceipt } : {}),
        ...(seatMoveSkipped ? { seat_move_skipped: true } : {}),
      },
    });

    if (transferReceipt) {
      await rerouteOpenServiceRequestsOnSeatMove(supabase, {
        venueId,
        moves: [{
          fromTableNumber: transferReceipt.from_table,
          fromSeatNumber: transferReceipt.from_seat,
          toTableNumber: transferReceipt.to_table,
          toSeatNumber: transferReceipt.to_seat,
          playerId: transferReceipt.player_id || null,
          playerName: transferReceipt.player_name || null,
        }],
        reason: 'cash_table_change',
      });
      broadcastTableSync({
        venueId,
        tableNumber: transferReceipt.from_table ?? updatedItem.from_table ?? null,
        toTable: transferReceipt.to_table ?? null,
        reason: 'table_change_completed',
        event_type: 'table_change',
      });
      if (
        transferReceipt.to_table != null
        && Number(transferReceipt.to_table) !== Number(transferReceipt.from_table)
      ) {
        broadcastTableSync({
          venueId,
          tableNumber: transferReceipt.to_table,
          reason: 'table_change_completed',
          event_type: 'table_change',
        });
      }
    } else {
      broadcastTableSync({
        venueId,
        tableNumber: updatedItem.from_table ?? null,
        toTable: updatedItem.seated_table ?? updatedItem.to_table ?? null,
        reason: `table_change_${action}`,
        event_type: 'table_change',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        request: updatedItem,
        requests: finalSplit.active,
        active_requests: finalSplit.active,
        recent_history: finalSplit.recent,
        total_active: finalSplit.active.length,
        ...(transferReceipt ? { transfer_receipt: transferReceipt } : {}),
        ...(seatMoveSkipped ? { seat_move_skipped: true } : {}),
        message: responseMessage,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[floor/table-changes] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[floor/table-changes] Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
