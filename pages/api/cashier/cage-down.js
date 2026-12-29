// @ts-check
/**
 * Cage Down Slip Entry API (2026-12-22)
 * GET  /api/commander/cashier/cage-down?venue_id=X&serial=CD-...
 *        The rows already entered from one paper slip, with totals by type and
 *        tender, so the manager can reconcile the screen against the paper.
 * POST /api/commander/cashier/cage-down
 *        { venue_id, type, amount, payment_method, player_name, member_id?,
 *          notes?, table_number?, cage_down: { serial, row, occurred_at, initials? } }
 *        One slip row. Written by the cashier POST itself
 *        (pages/api/cashier.js handlePost, operation 'cage_down'): the same
 *        validation, member tag, responsible gaming, dual custody, drawer
 *        trigger and idempotency as at the window. This file never writes the
 *        ledger (tests/unit/cageDownSlips.test.js pins it).
 *
 * Manager only (owner, manager, admin), the PIN override counting as the actor
 * exactly as at the cage.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readSnapshotRows } from '../../../src/lib/commander/cageReport';
import {
  cageDownStoredKeyPrefix, normalizeCageDownSerial, summarizeCageDownSlip,
} from '../../../src/lib/commander/cashier/cageDownSlip';
import * as commanderAudit from '../../../src/lib/commander/audit';
import { handlePost, resolveVerifiedActor } from '../cashier';

/** @param {Record<string, any>} payload */
async function logAudit(payload) {
  try {
    if (typeof commanderAudit.logAudit === 'function') {
      return await commanderAudit.logAudit(/** @type {any} */ (payload));
    }
  } catch { /* legacy unit test mock without logAudit */ }
  try {
    if (typeof commanderAudit.logAction === 'function') {
      return await commanderAudit.logAction(
        { action: payload.action, category: payload.actionCategory },
        payload,
      );
    }
  } catch { /* non-blocking */ }
  return null;
}

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('cashier/cage-down'));
  }
  return _supabase;
}

/** LIKE pattern for a stored-key prefix: the key alphabet has no % but may have _. */
function likePrefix(prefix) {
  return `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

async function handleGet(req, res, staff) {
  const venueId = req.query?.venue_id || staff.venue_id;
  if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Cage Down Slips')) return undefined;
  const actor = await resolveVerifiedActor(req, staff);
  if (actor.error) return res.status(actor.error.status).json({ success: false, error: actor.error.message });
  if (denyUnlessRole(res, actor.staff, MANAGER_ROLES, 'Cage Down Slips')) return undefined;
  const serial = normalizeCageDownSerial(req.query?.serial);
  if (!serial) return res.status(400).json({ success: false, code: 'CAGE_DOWN_BAD_SERIAL', error: 'Enter The Slip Serial Exactly As Printed' });
  const prefix = cageDownStoredKeyPrefix(venueId, serial);
  const rows = await readSnapshotRows(() => getSupabase()
    .from('commander_cash_transactions')
    .select('id, type, amount, payment_method, player_name, created_at, voided_at, notes, idempotency_key')
    .eq('venue_id', venueId)
    .like('idempotency_key', likePrefix(prefix))
    .order('created_at', { ascending: true }));
  const own = (rows || []).filter((row) => String(row?.idempotency_key || '').startsWith(prefix));
  return res.status(200).json({ success: true, data: { serial, ...summarizeCageDownSlip(own) } });
}

export default async function cageDown(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  try {
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return undefined;
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    if (req.method === 'GET') return await handleGet(req, res, staff);
    const postResult = await handlePost(req, res, staff, 'cage_down');
    if (res.statusCode >= 200 && res.statusCode < 300) {
      await logAudit({
        venueId: Number(req.body?.venue_id ?? staff.venue_id) || null,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'cage_down_slip_entry',
        actionCategory: 'admin',
        targetType: 'commander_cash_transactions',
        targetId: String(req.body?.cage_down?.serial || ''),
        changes: {
          row: req.body?.cage_down?.row ?? null,
          type: req.body?.type || null,
          amount: req.body?.amount ?? null,
        },
        req,
      });
    }
    return postResult;
  } catch (/** @type {any} */ error) {
    try { reportApiError(error, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[cashier/cage-down] report failed:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
    return undefined;
  }
}
