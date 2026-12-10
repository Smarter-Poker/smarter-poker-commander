/**
 * Commander Member Card API
 * GET: Returns member data needed for card generation (client-side rendering)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { memberRowFor } from '../../../src/lib/commander/memberPrivacy';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/card');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const { memberId } = req.query;
    if (!memberId) {
      return res.status(400).json({ success: false, error: 'Member ID Is Required' });
    }

    const { data: member, error } = await getSupabase()
      .from('commander_members')
      .select('*, venue:poker_venues(id, name, city, state)')
      .eq('id', memberId)
      .maybeSingle();

    if (error || !member) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    // Venue ownership: staff may only print cards for their own venue.
    if (denyCrossVenue(res, _authResult, member, 'Member')) {
      return;
    }

    // Strictly encode qr_code or member_number — NEVER fall back to raw member.id UUID
    const qrValue = (typeof member.qr_code === 'string' && member.qr_code.trim())
      ? member.qr_code.trim()
      : ((typeof member.member_number === 'string' && member.member_number.trim())
        ? member.member_number.trim()
        : null);
    if (!qrValue) {
      return res.status(400).json({
        success: false,
        error: 'Member Has No QR Code Or Member Number Assigned',
      });
    }
    const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(qrValue)}&bgcolor=ffffff&color=000000`;

    return res.status(200).json({
      success: true,
      data: {
        // 2026-12-10 route audit (CMD-D): the whole row went to any staff
        // session, identity documents and home address included. The card
        // prints none of them; same rule as the member list and detail.
        member: memberRowFor(_authResult, member),
        qrCodeUrl,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
