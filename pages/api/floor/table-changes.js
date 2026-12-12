/**
 * Room-Wide Table-Change Request Queue API
 * GET   /api/commander/floor/table-changes?venue_id=X - List active & recent table-change requests
 * POST  /api/commander/floor/table-changes - Create a table-change request with duplicate guard
 * PATCH /api/commander/floor/table-changes - Update status (`complete` | `cancel`) or FIFO priority (`move_up` | `move_down`)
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

function normalizePlayerKey(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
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

async function writeAudit(supabase, { venueId, staff, action, requestId, targetName, metadata }) {
  const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
    venue_id: venueId,
    staff_id: staff?.id || null,
    user_id: staff?.user_id || staff?.linked_user_id || null,
    actor_type: 'staff',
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

    // PATCH — complete | cancel | move_up | move_down
    const requestId = String(body.id || body.request_id || '').trim();
    const action = String(body.action || '').trim().toLowerCase();
    if (!requestId) {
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
    const activeIdx = active.findIndex((r) => String(r.id) === requestId);

    if (activeIdx === -1) {
      const inHistory = recent.find((r) => String(r.id) === requestId);
      if (inHistory) {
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
      updatedItem = nextActiveList.find((r) => String(r.id) === requestId) || updatedItem;
      responseMessage = action === 'move_up'
        ? `Moved ${updatedItem.player_name} Up In Queue`
        : `Moved ${updatedItem.player_name} Down In Queue`;
    } else {
      const isComplete = action === 'complete';
      const seatedTable = isComplete ? parseTableNumber(body.seated_table, false) : null;
      if (seatedTable === undefined) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Seated Table Number' },
        });
      }

      updatedItem = {
        ...nextActiveList[activeIdx],
        status: isComplete ? 'completed' : 'canceled',
        updated_at: nowIso,
        ...(isComplete
          ? {
              completed_at: nowIso,
              completed_by_staff_id: staff.id || null,
              ...(seatedTable ? { seated_table: seatedTable } : {}),
            }
          : {
              canceled_at: nowIso,
              canceled_by_staff_id: staff.id || null,
            }),
      };

      nextActiveList.splice(activeIdx, 1);
      nextRecentList.unshift(updatedItem);
      responseMessage = isComplete
        ? `Marked ${updatedItem.player_name} As Moved`
        : `Canceled Table-Change Request For ${updatedItem.player_name}`;
    }

    const { active: finalActive, recent: finalRecent, compacted } = splitQueue([
      ...nextActiveList,
      ...nextRecentList,
    ]);

    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: settingsRow || null,
      path: ['table_change_queue'],
      value: compacted,
      updatedBy: staff.id || null,
    });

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
        status: updatedItem.status,
        priority: updatedItem.priority ?? null,
      },
    });

    return res.status(200).json({
      success: true,
      data: {
        request: updatedItem,
        requests: finalActive,
        active_requests: finalActive,
        recent_history: finalRecent,
        total_active: finalActive.length,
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
