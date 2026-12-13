/**
 * Staff Lobby Pre-Fill Code Consumption API
 * POST /api/members/prefill
 *
 * Atomically consumes a single-use, unexpired 6-character lobby pre-fill code
 * (or scanned `PREFILL:<venue_id>:<code>` QR payload) strictly within the
 * authenticated staff member's venue and returns the player's self-entered
 * contact fields for instant desk enrollment.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const RAW_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const QR_PREFILL_RE = /^PREFILL:(\d{1,10}):([A-HJ-NP-Z2-9]{6})$/;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/prefill');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Pre-Fill Lookup')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const rawInput = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!rawInput || rawInput.length > 64) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_CODE',
        error: 'Enter A Valid 6-Character Pre-Fill Code',
      });
    }

    let normalizedCode = null;
    const qrMatch = QR_PREFILL_RE.exec(rawInput);
    if (qrMatch) {
      const embeddedVenueId = Number(qrMatch[1]);
      if (embeddedVenueId !== venueId) {
        return res.status(403).json({
          success: false,
          code: 'CROSS_VENUE_PREFILL',
          error: 'This Pre-Fill Code Belongs To A Different Club',
        });
      }
      normalizedCode = qrMatch[2];
    } else if (RAW_CODE_RE.test(rawInput)) {
      normalizedCode = rawInput;
    } else {
      return res.status(400).json({
        success: false,
        code: 'INVALID_CODE',
        error: 'Enter A Valid 6-Character Pre-Fill Code',
      });
    }

    const sb = getSupabase();
    const nowIso = new Date().toISOString();

    const { data: consumed, error: consumeErr } = await sb
      .from('commander_member_prefills')
      .update({ consumed_at: nowIso })
      .eq('venue_id', venueId)
      .eq('code', normalizedCode)
      .is('consumed_at', null)
      .gt('expires_at', nowIso)
      .select('id, venue_id, email, phone, first_name, last_name')
      .maybeSingle();

    if (consumeErr) {
      console.warn('[members/prefill] consume error:', consumeErr.message || consumeErr);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

    if (!consumed) {
      return res.status(404).json({
        success: false,
        code: 'PREFILL_NOT_FOUND',
        error: 'Pre-Fill Code Is Invalid, Expired, Or Already Used',
      });
    }

    // M1: Best-effort cleanup of expired/old consumed pre-fill rows for this venue
    // (and delete the just-consumed row once copied out so transient PII does not accumulate).
    try {
      const { error: delSelfErr } = await sb
        .from('commander_member_prefills')
        .delete()
        .eq('venue_id', venueId)
        .eq('id', consumed.id);
      if (delSelfErr) {
        console.warn('[members/prefill] consumed row delete warning:', delSelfErr.message || delSelfErr);
      }
      const { error: delExpErr } = await sb
        .from('commander_member_prefills')
        .delete()
        .eq('venue_id', venueId)
        .lt('expires_at', nowIso);
      if (delExpErr) {
        console.warn('[members/prefill] expired rows cleanup warning:', delExpErr.message || delExpErr);
      }
    } catch (cleanupErr) {
      console.warn('[members/prefill] consumed row cleanup warning:', cleanupErr?.message || cleanupErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        email: consumed.email || '',
        phone: consumed.phone || '',
        first_name: consumed.first_name || '',
        last_name: consumed.last_name || '',
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] members/prefill:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
