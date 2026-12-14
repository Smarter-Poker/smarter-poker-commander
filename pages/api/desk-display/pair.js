/**
 * Counter Screen pairing - staff side (2026-12-13).
 *
 * GET  /api/commander/desk-display/pair?desk_id=X
 *   This desk's counter screen: paired or not, the realtime channel key when
 *   paired, and the unused pair code when one is waiting.
 * POST /api/commander/desk-display/pair
 *   { action: 'create_code', desk_id, desk_label }  -> { code, expires_at }
 *   { action: 'unpair', desk_id }                   -> revokes the iPad
 *
 * The room is ALWAYS the staff session's room, never the request's. Only
 * roles that may enroll members (CASHIER_VIEW_ROLES, as /api/members POST)
 * can pair a counter screen. See src/lib/commander/deskDisplayPairing.js.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAction } from '../../../src/lib/commander/audit';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import {
  DESK_DISPLAY_STATE_KEY,
  cleanDeskId,
  createPendingCode,
  deskStatus,
  unpairDesk,
} from '../../../src/lib/commander/deskDisplayPairing';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('desk-display/pair'));
  }
  return _supabase;
}

async function readRoomRow(supabase, venueId) {
  const { data, error } = await supabase
    .from('commander_venue_settings')
    .select(DESK_VERSION_COLUMNS)
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) return { error };
  return { row: data || null };
}

function stateOf(row) {
  return row && row.desk_customization && typeof row.desk_customization === 'object'
    ? row.desk_customization[DESK_DISPLAY_STATE_KEY]
    : null;
}

function fail(res, status, code, message) {
  return res.status(status).json({ success: false, error: { code, message } });
}

/** Read, change, and write the pairing state, retrying once on a concurrent write. */
async function mutateState(supabase, venueId, staffId, change) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const read = await readRoomRow(supabase, venueId);
    if (read.error) return { error: read.error };
    const outcome = change(stateOf(read.row));
    if (outcome.error) return { refused: outcome.error };
    const write = await patchDeskKeyIfUnchanged(supabase, {
      venueId,
      readRow: read.row,
      path: [DESK_DISPLAY_STATE_KEY],
      value: outcome.state,
      updatedBy: staffId,
    });
    if (write.ok) return { outcome };
    if (write.error) return { error: write.error };
  }
  return { conflict: true };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Pairing A Counter Screen')) return;
    const venueId = staff.venue_id;
    if (!venueId) return fail(res, 400, 'MISSING_VENUE', 'Choose A Club First');
    const supabase = getSupabase();

    if (req.method === 'GET') {
      const deskId = cleanDeskId(String(req.query?.desk_id || ''));
      if (!deskId) return fail(res, 400, 'INVALID_DESK', 'Desk ID Is Required');
      const read = await readRoomRow(supabase, venueId);
      if (read.error) return fail(res, 503, 'STATE_UNAVAILABLE', 'Could Not Check The Counter Screen. Try Again.');
      return res.status(200).json({ success: true, data: deskStatus(stateOf(read.row), deskId, venueId) });
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '');
    const deskId = cleanDeskId(String(body.desk_id || ''));
    if (!deskId) return fail(res, 400, 'INVALID_DESK', 'Desk ID Is Required');

    if (action === 'create_code') {
      let issued = null;
      const result = await mutateState(supabase, venueId, staff.id, (raw) => {
        issued = createPendingCode(raw, { deskId, deskLabel: body.desk_label });
        return issued;
      });
      if (result.error) throw result.error;
      if (result.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      if (result.refused) return fail(res, 400, result.refused, 'Could Not Create A Pair Code. Try Again.');
      await logAction(
        { action: 'desk_display_code_created', category: 'settings' },
        { venueId, staffId: staff.id, targetType: 'commander_device', targetId: deskId, metadata: { code_last2: issued.code.slice(-2) } },
      ).catch(() => {});
      return res.status(200).json({ success: true, data: { code: issued.code, expires_at: new Date(issued.expires_at).toISOString() } });
    }

    if (action === 'unpair') {
      let removed = 0;
      const result = await mutateState(supabase, venueId, staff.id, (raw) => {
        const out = unpairDesk(raw, deskId);
        removed = out.removed || 0;
        return out;
      });
      if (result.error) throw result.error;
      if (result.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      if (result.refused) return fail(res, 400, result.refused, 'Could Not Unpair The Counter Screen.');
      await logAction(
        { action: 'desk_display_unpaired', category: 'settings' },
        { venueId, staffId: staff.id, targetType: 'commander_device', targetId: deskId, metadata: { removed } },
      ).catch(() => {});
      return res.status(200).json({ success: true, data: { paired: false, removed } });
    }

    return fail(res, 400, 'UNKNOWN_ACTION', 'Unsupported Counter Screen Action');
  } catch (err) {
    try { reportApiError(err, req); } catch { /* logging must not throw */ }
    console.warn('[API Error /desk-display/pair]', err?.message || err);
    if (!res.headersSent) return fail(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
