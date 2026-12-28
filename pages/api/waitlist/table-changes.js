/**
 * Table-Change Seat-Preference Board API
 * GET  /api/commander/waitlist/table-changes?venue_id=...(&table_number=...&seat_number=...&max_seats=...)
 * POST /api/commander/waitlist/table-changes
 *   - action: 'add'      -> Add seated player table-change & seat-preference request
 *   - action: 'complete' -> Mark table-change request completed
 *   - action: 'cancel'   -> Mark table-change request cancelled
 *
 * Persists requests inside `commander_venue_settings.desk_customization.tc_config.table_changes`
 * and writes an immutable audit trail into `commander_audit_logs`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import { appendTableChange, TABLE_CHANGE_BOARD_FULL, tableChangeStatus } from '../../../src/lib/commander/tableChangeQueue';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

export const SEAT_PREFERENCE_OPTIONS = {
  any: 'Any Seat',
  end_seats: 'End Seats',
  middle: 'Middle Seats',
};

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/table-changes');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeTargetTable(raw) {
  if (raw === null || raw === undefined || raw === '') return 'any';
  const str = String(raw).trim().toLowerCase();
  if (!str || str === 'any' || str === 'any_table') return 'any';
  const num = Number(str.replace(/^t(?:able)?[\s#_-]*/i, ''));
  if (Number.isInteger(num) && num >= 1 && num <= 500) return num;
  return null;
}

function normalizeSeatPreference(raw) {
  if (raw === null || raw === undefined || raw === '') return 'any';
  const str = String(raw).trim().toLowerCase();
  if (!str || str === 'any' || str === 'any_seat') return 'any';
  if (str === 'end_seats' || str === 'end' || str === 'end_seat') return 'end_seats';
  if (str === 'middle' || str === 'middle_seats' || str === 'mid') return 'middle';
  const num = Number(str.replace(/^seat[\s#_-]*/i, ''));
  if (Number.isInteger(num) && num >= 1 && num <= 12) return num;
  return null;
}

function parseOptionalInt(raw, min, max) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) return undefined;
  return num;
}

function createdAtMs(entry) {
  if (!entry || !entry.created_at) return 0;
  const ms = Date.parse(String(entry.created_at));
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Pure helper matching waiting table-change requests against a newly opened seat.
 * Matches by target_table ('any' or exact tableNumber) and seat_preference
 * ('any', 'end_seats' [1 or maxSeats], 'middle' [2..maxSeats-1], or specific seat number),
 * ordered FIFO by created_at ascending.
 */
export function findMatchingTableChangeRequests(
  requests,
  { tableNumber, seatNumber, maxSeats = 9 } = {}
) {
  if (!Array.isArray(requests) || requests.length === 0) return [];

  const targetNum = Number(tableNumber);
  const seatNum = Number(seatNumber);
  const maxSeatCount = Number.isInteger(Number(maxSeats)) && Number(maxSeats) >= 2
    ? Number(maxSeats)
    : 9;

  if (!Number.isInteger(targetNum) || targetNum < 1) return [];
  if (!Number.isInteger(seatNum) || seatNum < 1 || seatNum > maxSeatCount) return [];

  const matched = [];
  for (let idx = 0; idx < requests.length; idx++) {
    const req = requests[idx];
    if (!req || typeof req !== 'object') continue;

    const status = tableChangeStatus(req);
    if (status !== 'waiting') continue;

    const targetPref = normalizeTargetTable(req.target_table);
    if (targetPref === null) continue;
    if (targetPref !== 'any' && targetPref !== targetNum) continue;

    const seatPref = normalizeSeatPreference(req.seat_preference);
    if (seatPref === null) continue;

    let seatMatches = false;
    if (seatPref === 'any') {
      seatMatches = true;
    } else if (seatPref === 'end_seats') {
      seatMatches = seatNum === 1 || seatNum === maxSeatCount;
    } else if (seatPref === 'middle') {
      seatMatches = seatNum >= 2 && seatNum <= maxSeatCount - 1;
    } else if (typeof seatPref === 'number') {
      seatMatches = seatNum === seatPref;
    }

    if (seatMatches) {
      matched.push({ req, idx, ts: createdAtMs(req) });
    }
  }

  matched.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    return a.idx - b.idx;
  });

  return matched.map((m) => m.req);
}

function extractTableChanges(deskCustomization) {
  const desk = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
  return Array.isArray(tcConfig.table_changes) ? tcConfig.table_changes : [];
}

function sortFifo(list) {
  return list
    .map((item, idx) => ({ item, idx, ts: createdAtMs(item) }))
    .sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.idx - b.idx))
    .map((entry) => entry.item);
}

function boardData(requests) {
  const active = sortFifo(requests.filter(r => r && tableChangeStatus(r) === 'waiting'));
  return { requests: active, total_waiting: active.length };
}

function respondToAddReplay(res, rows, id, fields) {
  const existing = rows.find(row => row?.id === id);
  if (!existing) return false;
  if (Object.entries(fields).some(([key, value]) => existing[key] !== value)) {
    res.status(409).json({ success: false, code: 'REQUEST_ID_REUSED', error: 'Request ID Already Used With Different Details' });
  } else {
    res.status(200).json({ success: true, replayed: true, data: { request: existing, ...boardData(rows) } });
  }
  return true;
}

async function writeTableChangeAudit(supabase, { venueId, staff, action, requestId, metadata }) {
  try {
    let staffId = null;
    let userId = staff?.user_id || staff?.linked_user_id || null;
    if (staff?.id) {
      const { data: staffRow, error: staffErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffErr) {
        console.warn('[TableChanges] Staff lookup warning:', staffErr.message || staffErr);
      }
      if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: 'staff',
      action,
      action_category: 'waitlist',
      target_type: 'table_change_request',
      target_id: String(requestId),
      metadata: {
        ...metadata,
        staff_role: staff?.role || 'staff',
      },
    });
    if (auditErr) {
      console.warn('[TableChanges] Audit insert warning:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.warn('[TableChanges] Audit insert exception:', err?.message || err);
  }
}

// Auth: STAFF (GET via guardStaff, POST via guardWriteStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardWriteStaff(req, res);
    if (!staff) return;

    const rawVenueId = req.method === 'GET'
      ? req.query?.venue_id
      : (req.body?.venue_id ?? req.query?.venue_id);
    const venueId = rawVenueId || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Table Change Board')) return;
    // 2026-12-10 route audit (CMD-F): adding to the board and marking a move
    // done stopped at a staff session. Senders: the board on the waitlist desk
    // (Manage Waitlist) and the seat drawer (Manage Games). Reading the board
    // is unchanged.
    if (req.method === 'POST' && denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Changing The Table Change Board')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const { data: settingsRow, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (settingsErr) {
        console.warn('[TableChanges] Settings fetch error:', settingsErr.message || settingsErr);
        return res.status(500).json({ success: false, error: 'Failed To Load Table Change Board' });
      }

      const allRequests = extractTableChanges(settingsRow?.desk_customization);
      const board = boardData(allRequests);

      const hasMatchQuery = req.query?.table_number != null && req.query?.seat_number != null;
      const matches = hasMatchQuery
        ? findMatchingTableChangeRequests(board.requests, {
            tableNumber: Number(req.query.table_number),
            seatNumber: Number(req.query.seat_number),
            maxSeats: Number(req.query.max_seats) || 9,
          })
        : undefined;

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          ...board,
          ...(hasMatchQuery ? { matches } : {}),
        },
      });
    }

    // POST: add | complete | cancel
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'add').trim().toLowerCase();
    const nowIso = new Date().toISOString();

    if (!['add', 'complete', 'cancel'].includes(action)) {
      return res.status(400).json({ success: false, error: 'Unsupported Table Change Action' });
    }

    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.warn('[TableChanges] Settings read error:', settingsErr.message || settingsErr);
      return res.status(500).json({ success: false, error: 'Failed To Read Venue Settings' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const existingRequests = extractTableChanges(currentDesk);

    const persistRequests = async (nextRequests) => {
      // 2026-12-10 (lane CMD-RPC): one key, patched under the row lock onto the
      // version read (the new value was computed from it; 409 when another save
      // landed in between). The rest of desk_customization is not rewritten.
      const deskSave = await patchDeskKeyIfUnchanged(supabase, {
        venueId: venueId,
        readRow: settingsRow || null,
        path: ['tc_config', 'table_changes'],
        value: nextRequests,
        updatedBy: staff.id || null,
      });
      if (deskSave.conflict) return { conflict: true };
      return deskSave.error || null;
    };

    if (action === 'add') {
      const playerName = String(body.player_name || '').replace(/\s+/g, ' ').trim();
      if (playerName.length < 1 || playerName.length > 80) {
        return res.status(400).json({ success: false, error: 'Player Name Is Required' });
      }

      const fromTable = parseOptionalInt(body.from_table, 1, 500);
      if (fromTable === undefined) {
        return res.status(400).json({ success: false, error: 'Invalid Origin Table Number' });
      }

      const fromSeat = parseOptionalInt(body.from_seat, 1, 12);
      if (fromSeat === undefined) {
        return res.status(400).json({ success: false, error: 'Invalid Origin Seat Number' });
      }

      const targetTable = normalizeTargetTable(body.target_table);
      if (targetTable === null) {
        return res.status(400).json({ success: false, error: 'Invalid Target Table Selection' });
      }

      const seatPreference = normalizeSeatPreference(body.seat_preference);
      if (seatPreference === null) {
        return res.status(400).json({ success: false, error: 'Invalid Seat Preference Selection' });
      }

      const operationId = body.request_id == null ? null : String(body.request_id).toLowerCase();
      if (operationId !== null && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(operationId)) {
        return res.status(400).json({ success: false, error: 'Invalid Table Change Request ID' });
      }
      const fields = {
        player_name: playerName,
        from_table: fromTable,
        from_seat: fromSeat,
        target_table: targetTable,
        seat_preference: seatPreference,
        game_type: body.game_type ? String(body.game_type).trim().toUpperCase().slice(0, 32) : null,
        stakes: body.stakes ? String(body.stakes).trim().slice(0, 32) : null,
        notes: body.notes ? String(body.notes).trim().slice(0, 200) : null,
      };
      if (operationId && respondToAddReplay(res, existingRequests, operationId, fields)) return;
      const newRequest = {
        id: operationId || crypto.randomUUID(),
        ...fields,
        status: 'waiting',
        created_at: nowIso,
        updated_at: nowIso,
        created_by_staff_id: staff.id || null,
      };

      const nextRequests = appendTableChange(existingRequests, newRequest);
      if (!nextRequests) return res.status(409).json(TABLE_CHANGE_BOARD_FULL);
      const upsertErr = await persistRequests(nextRequests);
      if (upsertErr?.conflict) {
        if (operationId) {
          const { data: fresh, error } = await supabase.from('commander_venue_settings')
            .select(DESK_VERSION_COLUMNS).eq('venue_id', venueId).maybeSingle();
          if (error) throw error;
          if (respondToAddReplay(res, extractTableChanges(fresh?.desk_customization), operationId, fields)) return;
        }
        return res.status(409).json(DESK_CONFLICT_BODY);
      }
      if (upsertErr) {
        console.warn('[TableChanges] Persist add error:', upsertErr.message || upsertErr);
        return res.status(500).json({ success: false, error: 'Failed To Save Table Change Request' });
      }

      await writeTableChangeAudit(supabase, {
        venueId,
        staff,
        action: 'table_change_added',
        requestId: newRequest.id,
        metadata: {
          player_name: newRequest.player_name,
          from_table: newRequest.from_table,
          from_seat: newRequest.from_seat,
          target_table: newRequest.target_table,
          seat_preference: newRequest.seat_preference,
        },
      });

      return res.status(201).json({
        success: true,
        data: {
          request: newRequest,
          ...boardData(nextRequests),
        },
      });
    }

    // complete or cancel
    const requestId = String(body.id || body.request_id || '').trim();
    if (!requestId) {
      return res.status(400).json({ success: false, error: 'Table Change Request ID Is Required' });
    }

    const idx = existingRequests.findIndex((r) => String(r?.id) === requestId);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Table Change Request Not Found' });
    }

    const existing = existingRequests[idx];
    const isComplete = action === 'complete';
    const seatedTable = isComplete ? parseOptionalInt(body.seated_table, 1, 500) : null;
    const seatedSeat = isComplete ? parseOptionalInt(body.seated_seat, 1, 12) : null;

    if (seatedTable === undefined || seatedSeat === undefined) {
      return res.status(400).json({ success: false, error: 'Invalid Seated Table Or Seat Number' });
    }

    const nextStatus = isComplete ? 'completed' : 'cancelled';
    const currentStatus = tableChangeStatus(existing);
    if (currentStatus !== 'waiting') {
      const sameMove = currentStatus === nextStatus &&
        (seatedTable === null || seatedTable === Number(existing.seated_table)) &&
        (seatedSeat === null || seatedSeat === Number(existing.seated_seat));
      if (!sameMove) {
        return res.status(409).json({ success: false, code: 'TABLE_CHANGE_CLOSED', error: 'This Request Is No Longer Waiting' });
      }
      return res.status(200).json({ success: true, data: { request: existing, ...boardData(existingRequests) } });
    }

    const updatedRequest = {
      ...existing,
      status: nextStatus,
      updated_at: nowIso,
      ...(isComplete
        ? {
            completed_at: nowIso,
            completed_by_staff_id: staff.id || null,
            ...(seatedTable ? { seated_table: seatedTable } : {}),
            ...(seatedSeat ? { seated_seat: seatedSeat } : {}),
          }
        : {
            cancelled_at: nowIso,
            cancelled_by_staff_id: staff.id || null,
          }),
    };

    const nextRequests = existingRequests.slice();
    nextRequests[idx] = updatedRequest;

    const upsertErr = await persistRequests(nextRequests);
    if (upsertErr && upsertErr.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    if (upsertErr) {
      console.warn('[TableChanges] Persist status error:', upsertErr.message || upsertErr);
      return res.status(500).json({ success: false, error: 'Failed To Update Table Change Request' });
    }

    if (isComplete && updatedRequest.from_table && seatedTable) {
      await rerouteOpenServiceRequestsOnSeatMove(supabase, {
        venueId,
        moves: [{
          fromTableNumber: updatedRequest.from_table,
          fromSeatNumber: updatedRequest.from_seat ?? null,
          toTableNumber: seatedTable,
          toSeatNumber: seatedSeat ?? null,
          playerName: updatedRequest.player_name || null,
        }],
        reason: 'waitlist_table_change',
      });
    }

    await writeTableChangeAudit(supabase, {
      venueId,
      staff,
      action: isComplete ? 'table_change_completed' : 'table_change_cancelled',
      requestId: updatedRequest.id,
      metadata: {
        player_name: updatedRequest.player_name,
        from_table: updatedRequest.from_table,
        from_seat: updatedRequest.from_seat,
        target_table: updatedRequest.target_table,
        seat_preference: updatedRequest.seat_preference,
        ...(seatedTable ? { seated_table: seatedTable } : {}),
        ...(seatedSeat ? { seated_seat: seatedSeat } : {}),
      },
    });

    return res.status(200).json({
      success: true,
      data: {
        request: updatedRequest,
        ...boardData(nextRequests),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] Table Changes:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
