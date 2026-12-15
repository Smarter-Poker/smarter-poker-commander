/**
 * Signed Cashier Digital Receipt QR API
 * POST /api/commander/receipts/sign-cashier
 *
 * Mints a tamper-evident HMAC-SHA256 verification URL & inline SVG QR data URL
 * for an existing `commander_cash_transactions` row belonging to the staff's venue,
 * allowing the customer-facing cage display (`/commander/displays/cashier-customer`)
 * to show a 15-second paperless digital receipt QR.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_ROLES } from '../../../src/lib/commander/roleGuard';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { createSignedReceiptVerification } from '../../../src/lib/commander/receiptVerification';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('receipts/sign-cashier');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (staff !== true && denyUnlessRole(res, staff, CASHIER_ROLES, 'Signing Cashier Receipt')) {
      return;
    }

    const txId = typeof req.body?.transaction_id === 'string' ? req.body.transaction_id.trim() : '';
    const effectiveVenueId = req.body?.venue_id ?? staff.venue_id;
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!txId || !UUID_RE.test(txId) || !effectiveVenueId) {
      return res.status(400).json({
        success: false,
        error: 'Valid Transaction ID And Venue ID Are Required',
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: effectiveVenueId }, 'Cashier Receipt')) return;

    const { data: row, error: readErr } = await getSupabase()
      .from('commander_cash_transactions')
      .select('id, venue_id, amount, type, voided_at, created_at')
      .eq('id', txId)
      .eq('venue_id', effectiveVenueId)
      .maybeSingle();

    if (readErr) {
      console.error('[receipts/sign-cashier] transaction lookup failed:', readErr.message || readErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Transaction' });
    }
    if (!row) {
      return res.status(404).json({ success: false, error: 'Transaction Not Found' });
    }
    if (row.voided_at || String(row.type || '').trim().toLowerCase() === 'void') {
      return res.status(409).json({
        success: false,
        error: 'Cannot Sign Receipt For Voided Transaction',
      });
    }

    const signed = createSignedReceiptVerification({
      kind: 'cashier',
      id: row.id,
      venueId: row.venue_id,
      amount: Math.abs(Number(row.amount || 0)),
    });
    if (!signed) {
      return res.status(503).json({
        success: false,
        error: 'Receipt Signing Service Unavailable',
      });
    }

    return res.status(200).json({
      success: true,
      data: signed,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/receipts/sign-cashier.js]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
