/**
 * Verify SMS "Seat Ready" Express QR Pass API
 * POST /api/commander/waitlist/verify-seat-ready
 *
 * Verifies a short-lived signed `SEATREADY1.<payload>.<sig>` token scanned by
 * staff at the front desk, brush stand, or table tablet. Enforces staff auth,
 * venue isolation, and constant-time HMAC + expiry verification (fail closed).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { verifySeatReadyPassToken } from '../../../src/lib/commander/receiptVerification';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/verify-seat-ready');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawToken = String(req.body?.token || '').trim();
    if (!rawToken) {
      return res.status(400).json({ success: false, error: 'Seat Ready Pass Token Is Required' });
    }

    const verified = verifySeatReadyPassToken(rawToken);
    if (!verified.valid) {
      return res.status(400).json({
        success: false,
        code: verified.reason,
        error: verified.reason === 'EXPIRED_TOKEN'
          ? 'Seat Ready Express Pass Has Expired'
          : 'Invalid Or Tampered Seat Ready Express Pass',
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: verified.payload.v }, 'Seat Ready Pass')) {
      return;
    }

    const { data: entry, error: readErr } = await getSupabase()
      .from('commander_waitlist')
      .select('id, venue_id, player_name, game_type, stakes, status, position')
      .eq('id', verified.payload.wid)
      .eq('venue_id', verified.payload.v)
      .maybeSingle();

    if (readErr) throw readErr;
    if (!entry) {
      return res.status(404).json({
        success: false,
        code: 'WAITLIST_ENTRY_NOT_FOUND',
        error: 'Waitlist Entry Not Found For This Seat Ready Pass',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        verified: true,
        kid: verified.kid,
        table_number: verified.payload.t || null,
        expires_at: new Date(verified.payload.exp * 1000).toISOString(),
        entry,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[waitlist/verify-seat-ready] error report failed:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
