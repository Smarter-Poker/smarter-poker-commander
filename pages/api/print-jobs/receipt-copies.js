/**
 * How Many Receipt Copies This Room Prints (2026-12-24)
 * GET  /api/commander/print-jobs/receipt-copies   { copies: 2 | 3 | null }
 * POST /api/commander/print-jobs/receipt-copies { copies: 2 | 3 }
 *
 * One choice for every computer in the room. Kept with the room's other print
 * settings; live-today carries it to the Cashier and the other desks read it here.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_ROLES, PRINT_STATION_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { FINANCIAL_RECEIPT_COPIES, MIN_RECEIPT_COPIES } from '../../../src/lib/commander/receiptCopyPolicy';
import { logAction } from '../../../src/lib/commander/audit';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('print-jobs/receipt-copies'));
  }
  return _supabase;
}
const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

// Auth: STAFF - any staff session reads its own room's choice; the roles that print receipts change it.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!['GET', 'POST'].includes(req.method)) { res.setHeader('Allow', ['GET', 'POST']); return refuse(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed'); }
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return undefined;
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    const venueId = Number(staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) return refuse(res, 400, 'VALIDATION_ERROR', 'Venue Could Not Be Resolved For This Session');
    if (req.method === 'GET') {
      const { data, error } = await getSupabase().from('commander_venue_settings').select('receipt_copies:desk_customization->receipt_copies').eq('venue_id', venueId).maybeSingle();
      if (error) throw error;
      return res.status(200).json({ success: true, data: { copies: data?.receipt_copies ?? null } });
    }
    if (denyUnlessRole(res, staff, [...new Set([...CASHIER_ROLES, ...PRINT_STATION_ROLES])], 'Receipt Copies')) return undefined;
    const copies = req.body?.copies;
    if (!Number.isInteger(copies) || copies < MIN_RECEIPT_COPIES || copies > FINANCIAL_RECEIPT_COPIES.length) {
      return refuse(res, 400, 'VALIDATION_ERROR', 'Choose Two Or Three Copies');
    }
    const saved = await setDeskKey(getSupabase(), { venueId, path: 'receipt_copies', value: copies, updatedBy: staff.id || null });
    if (!saved.ok) throw saved.error || new Error('not saved');
    await logAction({ action: 'receipt_copies_set', category: 'settings' }, { venueId, staffId: staff.id, metadata: { copies }, req });
    return res.status(200).json({ success: true, data: { copies } });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* the answer below still goes out */ }
    console.error('[print-jobs/receipt-copies]', err?.message || err);
    if (!res.headersSent) return refuse(res, 500, 'SERVER_ERROR', 'The Setting Could Not Be Read Or Saved. Try Again');
    return undefined;
  }
}
