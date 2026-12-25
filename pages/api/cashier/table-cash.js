/**
 * Add-On Cash From The Tables (2026-12-24)
 * POST /api/commander/cashier/table-cash { venue_id, transaction_ids }
 *
 * The dealer takes the add-on, so its cash is on the ledger before it is in the
 * cage. A cashier says they have it: each row once, into their open drawer
 * (commander_receive_table_cash). What is still out is in live-today.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardCageSecondFactor } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAction } from '../../../src/lib/commander/audit';
import { refuseIfDayClosed } from '../../../src/lib/commander/closedDayGuard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('cashier/table-cash'));
  }
  return _supabase;
}
const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

// Auth: STAFF - a cage role in its own venue.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') { res.setHeader('Allow', ['POST']); return refuse(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed'); }
    if (!applyRateLimit(req, res, LIMITS.write)) return undefined;
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    const venueId = Number(req.body?.venue_id || staff.venue_id);
    if (!Number.isInteger(venueId)) return refuse(res, 400, 'VALIDATION_ERROR', 'Venue ID Required');
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Table Cash')) return undefined;
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Table Cash')) return undefined;
    if (!(await guardCageSecondFactor(req, res, staff))) return undefined;
    const ids = Array.isArray(req.body?.transaction_ids) ? [...new Set(req.body.transaction_ids.map(String))] : [];
    if (!ids.length || ids.length > 500 || ids.some((id) => !UUID.test(id))) return refuse(res, 400, 'VALIDATION_ERROR', 'Choose The Add-Ons You Received');
    if (!staff.id) return refuse(res, 403, 'FORBIDDEN', 'Sign In With A Staff PIN To Receive Cash');
    if (await refuseIfDayClosed(getSupabase(), res, venueId)) return undefined;
    const { data, error } = await getSupabase().rpc('commander_receive_table_cash', { p_venue: venueId, p_transactions: ids, p_actor: staff.id });
    if (error) throw error;
    if (Number(data?.received) > 0) {
      await logAction({ action: 'cashier_table_cash_received', category: 'cashier' }, {
        venueId, staffId: staff.id, metadata: { received: data.received, total: Number(data.total) || 0, transaction_ids: ids }, req,
      });
    }
    return res.status(200).json({ success: true, data: { received: Number(data?.received) || 0, total: Number(data?.total) || 0 } });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* the answer below still goes out */ }
    console.error('[cashier/table-cash]', err?.message || err);
    if (!res.headersSent) return refuse(res, 500, 'SERVER_ERROR', 'The Cash Was Not Marked Received. Try Again');
    return undefined;
  }
}
