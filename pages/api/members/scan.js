/**
 * Commander Member QR Scan API
 * POST: Look up a member by QR code, /check-in/<code> URL payload, or member_number.
 * Enforces staff auth, venue_id ownership, and refuses banned/suspended/self-excluded members cleanly.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { memberRowFor } from '../../../src/lib/commander/memberPrivacy';
import {
  parseScanPayload,
  lookupVenueMemberByScan,
  checkMemberScanEligibility,
} from '../../../src/lib/commander/memberQrLookup';

export { parseScanPayload };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/scan');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const { qr_code, code, venue_id, record_visit = true } = req.body || {};
    const rawScan = qr_code || code || '';
    const token = parseScanPayload(rawScan);

    if (!token) {
      return res.status(400).json({ success: false, error: 'QR Code Is Required' });
    }

    // Strict fail-closed venue ownership: staff cannot scan members of another venue
    const effectiveVenueId = venue_id ?? _authResult.venue_id;
    if (!effectiveVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, _authResult, { venue_id: effectiveVenueId }, 'Member')) return;

    // 1-3. Authoritative case-insensitive, venue-scoped lookup (qr_code -> member_number -> UUID)
    //      plus cross-club card refusal (403 CARD_OTHER_VENUE, zero PII leaked)
    const lookup = await lookupVenueMemberByScan(getSupabase(), {
      venueId: effectiveVenueId,
      rawInput: rawScan,
      allowUuid: true,
      detectOtherClubQr: true,
    });
    if (!lookup.ok) {
      return res.status(lookup.status).json({
        success: false,
        ...(lookup.code ? { code: lookup.code } : {}),
        error: lookup.error,
      });
    }
    const member = lookup.member;

    // 4-5. Fail-closed compliance gate: banned, suspended, note-tag & DB self-exclusion
    const elig = await checkMemberScanEligibility(getSupabase(), {
      member,
      venueId: effectiveVenueId,
    });
    if (!elig.ok) {
      return res.status(elig.status).json({
        success: false,
        code: elig.code,
        error: elig.error,
        ...(elig.status === 403 ? {
          data: {
            member: memberRowFor(_authResult, member),
            ...(elig.exclusion ? { exclusion: elig.exclusion } : {}),
          },
        } : {}),
      });
    }

    const nowIso = new Date().toISOString();
    const nextVisits = (member.total_visits || 0) + 1;

    if (record_visit !== false) {
      noteWrite(await getSupabase()
        .from('commander_members')
        .update({
          last_visit: nowIso,
          total_visits: nextVisits,
          updated_at: nowIso,
        })
        .eq('id', member.id), 'members/scan:commander_members.update');
    }

    return res.status(200).json({
      success: true,
      data: {
        member: memberRowFor(_authResult, record_visit !== false
          ? { ...member, last_visit: nowIso, total_visits: nextVisits }
          : member),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/commander/members/scan.js]', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
