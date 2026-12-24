/**
 * Dealer Table-Tablet Seat-Change & Table-Change Request API
 * POST /api/commander/dealer/seat-change
 *
 * Lets a dealer at a Table Tablet put a seated player onto the venue's live
 * Seat-Change Button or Table-Change Board in ONE tap, writing into the exact
 * `commander_venue_settings.desk_customization.tc_config.table_changes` queue
 * consumed by `/api/commander/waitlist/table-changes` and the Waitlist Desk.
 *
 * Body: {
 *   venue_id,
 *   from_table: number,
 *   from_seat?: number,
 *   player_name: string,
 *   player_id?: string,
 *   request_kind: 'seat_change' | 'table_change',
 *   target_table?: 'any' | number,
 *   seat_preference?: 'any' | 'end_seats' | 'middle' | number,
 *   notes?: string
 * }
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue`)
 */
import crypto from 'crypto';
import { appendTableChange, TABLE_CHANGE_BOARD_FULL } from '../../../src/lib/commander/tableChangeQueue';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealer/seat-change');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_SEAT_PREFS = new Set(['any', 'end_seats', 'middle']);
const MAX_ACTIVE_REQUESTS_PER_TABLE = 12;

/**
 * Pure builder for a Table-Change / Seat-Change request entry compatible with
 * `pages/api/waitlist/table-changes.js`.
 */
export function buildDealerSeatChangeEntry({
  from_table,
  from_seat = null,
  player_name,
  player_id = null,
  request_kind = 'seat_change',
  target_table,
  seat_preference = 'any',
  notes = '',
  staffName = 'Table Dealer',
} = {}) {
  const fromTableNum = Number(from_table);
  const kind = String(request_kind || 'seat_change').toLowerCase() === 'table_change'
    ? 'table_change'
    : 'seat_change';

  // For same-table Seat Change Button, target_table defaults to the player's current table
  let resolvedTarget = 'any';
  if (kind === 'seat_change') {
    resolvedTarget = Number.isInteger(fromTableNum) && fromTableNum > 0 ? fromTableNum : 'any';
  } else if (target_table !== undefined && target_table !== null && String(target_table).toLowerCase() !== 'any' && target_table !== '') {
    const tNum = Number(target_table);
    if (Number.isInteger(tNum) && tNum > 0) resolvedTarget = tNum;
  }

  let resolvedSeatPref = 'any';
  const spStr = String(seat_preference ?? 'any').trim().toLowerCase();
  if (VALID_SEAT_PREFS.has(spStr)) {
    resolvedSeatPref = spStr;
  } else {
    const spNum = Number(seat_preference);
    if (Number.isInteger(spNum) && spNum >= 1 && spNum <= 10) {
      resolvedSeatPref = spNum;
    }
  }

  const nowIso = new Date().toISOString();
  return {
    id: `tc_${crypto.randomBytes(6).toString('hex')}`,
    request_kind: kind,
    player_id: player_id || null,
    player_name: String(player_name || '').trim().slice(0, 80),
    from_table: Number.isInteger(fromTableNum) && fromTableNum > 0 ? fromTableNum : null,
    from_seat: Number.isInteger(Number(from_seat)) && Number(from_seat) > 0 ? Number(from_seat) : null,
    target_table: resolvedTarget,
    seat_preference: resolvedSeatPref,
    notes: String(notes || '').trim().slice(0, 200),
    source: 'table_tablet',
    requested_by: staffName,
    status: 'waiting',
    created_at: nowIso,
  };
}

// Auth: STAFF (guardStaff) OR table-locked paired tablet (resolveTableTabletCaller + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase);
    if (!caller.ok) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = body.venue_id || caller.venueId;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: venueId }, 'Dealer Seat Change')) return;

    const fromTable = Number(body.from_table ?? (caller.access === 'device' ? caller.tableNumber : null));
    const playerName = typeof body.player_name === 'string' ? body.player_name.trim() : '';
    if (!Number.isInteger(fromTable) || fromTable <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Table Number Is Required' });
    }
    if (denyWrongDeviceTable(res, caller, fromTable)) return;
    if (!playerName) {
      return res.status(400).json({ success: false, error: 'Player Name Is Required' });
    }

    const entry = buildDealerSeatChangeEntry({
      ...body,
      from_table: fromTable,
      player_name: playerName,
      staffName: caller.label || 'Table Dealer',
    });

    // Paired table devices can ONLY queue seat/table changes for players actually
    // seated at their own table (prevents fabricated-player flooding of the venue queue).
    if (caller.access === 'device') {
      let sessQuery = supabase
        .from('commander_table_sessions')
        .select('id, seat_number, player_name')
        .eq('venue_id', venueId)
        .eq('table_number', fromTable)
        .in('status', ['active', 'paused', 'meal_break']);
      let seatQuery = supabase
        .from('commander_table_seats')
        .select('seat_number, player_name')
        .eq('venue_id', venueId)
        .eq('table_number', fromTable)
        .eq('status', 'occupied');
      if (entry.from_seat != null) {
        sessQuery = sessQuery.eq('seat_number', entry.from_seat);
        seatQuery = seatQuery.eq('seat_number', entry.from_seat);
      }
      const [{ data: activeSessions, error: sessErr }, { data: occupiedSeats, error: seatErr }] = await Promise.all([
        sessQuery,
        seatQuery,
      ]);
      if (sessErr || seatErr) {
        console.error('[dealer/seat-change] seated player lookup failed:', (sessErr || seatErr).message || (sessErr || seatErr));
        return res.status(503).json({
          success: false,
          error: 'Could Not Verify Seated Player At This Table',
        });
      }
      const targetLower = playerName.toLowerCase();
      const seatedCandidates = [...(activeSessions || []), ...(occupiedSeats || [])];
      const matchedOccupant = seatedCandidates.find(
        (row) => row && typeof row.player_name === 'string' && row.player_name.trim().toLowerCase() === targetLower
      );
      if (!matchedOccupant) {
        return res.status(409).json({
          success: false,
          code: 'PLAYER_NOT_SEATED',
          error: 'Player Is Not Currently Seated At This Table',
        });
      }
    }

    const { data: settingsRow, error: fetchErr } = await supabase
      .from('commander_venue_settings')
      .select('venue_id, desk_customization, updated_at')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (fetchErr) throw fetchErr;

    const desk = settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
      ? settingsRow.desk_customization
      : {};
    const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
    const existingList = Array.isArray(tcConfig.table_changes) ? tcConfig.table_changes : [];

    // Guard against duplicate active request for the same player OR same (from_table, from_seat, request_kind)
    const dup = existingList.find((r) => {
      if (!r || String(r.status || 'waiting').toLowerCase() !== 'waiting') return false;
      if (Number(r.from_table) !== entry.from_table) return false;
      if (String(r.request_kind || 'table_change') !== entry.request_kind) return false;
      if (String(r.player_name || '').toLowerCase() === entry.player_name.toLowerCase()) return true;
      if (entry.from_seat != null && r.from_seat != null && Number(r.from_seat) === Number(entry.from_seat)) {
        return true;
      }
      return false;
    });
    if (dup) {
      return res.status(200).json({
        success: true,
        duplicate: true,
        data: { request: dup },
      });
    }

    // Cap active pending requests per table so one table cannot evict other tables from the 200-item venue list.
    const activeForTable = existingList.filter(
      (r) =>
        r &&
        String(r.status || 'waiting').toLowerCase() === 'waiting' &&
        Number(r.from_table) === entry.from_table
    );
    if (activeForTable.length >= MAX_ACTIVE_REQUESTS_PER_TABLE) {
      return res.status(429).json({
        success: false,
        code: 'TABLE_QUEUE_FULL',
        error: `Table ${entry.from_table} Already Has Maximum Pending Change Requests (${MAX_ACTIVE_REQUESTS_PER_TABLE})`,
      });
    }

    const nextList = appendTableChange(existingList, entry);
    if (!nextList) return res.status(409).json(TABLE_CHANGE_BOARD_FULL);
    // 2026-12-10 (lane CMD-RPC): the queue was appended to on the copy read,
    // so it is patched onto that version only (409 when another save landed in
    // between, the floor's table-change route writes the same queue), and
    // nothing else in desk_customization is rewritten.
    const deskSave = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: settingsRow || null,
      path: ['tc_config', 'table_changes'],
      value: nextList,
      updatedBy: null,
    });
    if (deskSave.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    if (deskSave.error) throw deskSave.error;

    try {
      noteWrite(await supabase.from('commander_audit_logs').insert({
        venue_id: venueId,
        actor_type: caller.access === 'device' ? 'system' : 'staff',
        actor_name: entry.requested_by,
        action: entry.request_kind === 'seat_change' ? 'dealer_seat_change_requested' : 'dealer_table_change_requested',
        action_category: 'waitlist',
        target_type: 'table_change_request',
        target_id: entry.id,
        target_name: entry.player_name,
        metadata: {
          access: caller.access === 'device' ? 'device' : 'staff',
          from_table: entry.from_table,
          from_seat: entry.from_seat,
          target_table: entry.target_table,
          seat_preference: entry.seat_preference,
        },
      }), 'dealer/seat-change:commander_audit_logs.insert');
    } catch { /* audit log non-fatal */ }

    broadcastTableSync({
      venueId,
      tableNumber: fromTable,
      reason: 'seat_change_requested',
    });

    return res.status(201).json({
      success: true,
      data: {
        request: entry,
        queue_position: nextList.filter((r) => String(r.status || 'waiting').toLowerCase() === 'waiting').length,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /dealer/seat-change]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Failed To Submit Seat Change Request' });
    }
  }
}
