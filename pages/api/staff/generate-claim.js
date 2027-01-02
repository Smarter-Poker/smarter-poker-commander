/**
 * Generate Claim Code API - POST /api/commander/staff/generate-claim
 * Owner/manager generates a claim code for a staff member (supports both
 * Owner JWT and signed PIN-terminal manager sessions via verifyManagerSession).
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyManagerSession } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isClubJaqkDemoStaff } from '../../../src/lib/commander/clubJaqkDemo24x7';

/**
 * Claim codes (2026-12-08, F2.9). A code links whoever redeems it to a staff
 * row, so it is a credential. It was 6 hex characters (24 bits) valid 7 days.
 * It is now 8 characters from a 30-letter alphabet (about 39 bits, the most
 * `staff_claim_tokens.token varchar(8)` holds; the redeem route upper-cases
 * what is typed, so the alphabet is upper-case with no look-alike characters)
 * and valid 24 hours. Issuing a new code still expires every earlier unused
 * code for that staff member, and a non-owner cannot issue one for an owner
 * row. Redemption (single use, attempt limits) is the World Hub's
 * /api/employee/claim.
 */
export const CLAIM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export const CLAIM_CODE_LENGTH = 8;
export const CLAIM_CODE_TTL_MS = 24 * 60 * 60 * 1000;

export function newClaimCode() {
  let out = '';
  for (let i = 0; i < CLAIM_CODE_LENGTH; i++) {
    out += CLAIM_CODE_ALPHABET[crypto.randomInt(CLAIM_CODE_ALPHABET.length)];
  }
  return out;
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('staff/generate-claim');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    try {
      const { venue_id, staff_id } = req.body || {};

      if (!venue_id || !staff_id) {
        return res.status(400).json({ success: false, error: 'Venue ID And Staff ID Are Required' });
      }

      // Authenticate owner or manager (works for both Supabase JWT and PIN-terminal sessions)
      const authResult = await verifyManagerSession(req, venue_id);
      if (authResult.error) {
        return res.status(authResult.error.status).json({
          success: false,
          error: authResult.error.message,
        });
      }
      if (authResult.staff?.override === true) {
        return res.status(403).json({
          success: false,
          code: 'OVERRIDE_NOT_PERMITTED',
          error: 'Temporary Override Sessions Cannot Issue Staff Claim Codes',
        });
      }
      if (isClubJaqkDemoStaff(authResult.staff)) {
        return res.status(403).json({
          success: false,
          demo_protected: true,
          code: 'DEMO_PROTECTED',
          error: 'Staff Account Claim Codes Are Disabled In Club JAQK Sample Mode',
        });
      }

      const { data: staff, error: staffErr } = await getSupabase()
        .from('commander_staff')
        .select('id, display_name, role, linked_user_id, email')
        .eq('id', staff_id)
        .eq('venue_id', venue_id)
        .eq('is_active', true)
        .maybeSingle();

      if (staffErr || !staff) {
        return res.status(404).json({ success: false, error: 'Staff Member Not Found' });
      }

      // A claim on an owner row makes its redeemer an owner. Only an owner
      // may hand that out.
      if (staff.role === 'owner' && authResult.staff.role !== 'owner') {
        return res.status(403).json({ success: false, error: 'Only An Owner Can Issue A Claim Code For An Owner' });
      }

      if (staff.linked_user_id) {
        return res.status(400).json({
          success: false,
          error: 'This Staff Member Is Already Linked To A Smarter.Poker Account',
        });
      }

      noteWrite(await getSupabase()
        .from('staff_claim_tokens')
        .update({ expires_at: new Date().toISOString() })
        .eq('staff_id', staff_id)
        .is('claimed_by', null), 'staff/generate-claim:staff_claim_tokens.update');

      const token = newClaimCode();

      const { data: claim, error: insertErr } = await getSupabase()
        .from('staff_claim_tokens')
        .insert({
          venue_id,
          staff_id,
          token,
          expires_at: new Date(Date.now() + CLAIM_CODE_TTL_MS).toISOString(),
        })
        .select()
        .maybeSingle();

      if (insertErr || !claim) {
        console.warn('Generate claim error:', insertErr);
        return res.status(500).json({ success: false, error: 'Failed To Generate Claim Code' });
      }

      const { data: venue, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('name')
        .eq('id', venue_id)
        .maybeSingle();
      if (venueErr) console.error('[staff/generate-claim] venue lookup failed:', venueErr.message || venueErr);

      // The claim code itself is a credential: record that one was issued, never its value.
      await recordStaffAction({
        staff: authResult.staff, req, category: 'staff', action: 'claim_link',
        targetType: 'commander_staff', targetId: staff.id, targetName: staff.display_name,
        changes: { expires_at: claim.expires_at },
        message: `Claim Link Issued For ${staff.display_name}`,
      });

      return res.status(201).json({
        success: true,
        data: {
          token: claim.token,
          expires_at: claim.expires_at,
          claim_url: `https://smarter.poker/claim/${claim.token}`,
          staff_name: staff.display_name,
          venue_name: venue?.name || 'Unknown Venue',
        },
      });
    } catch (err) {
      console.warn('Generate claim code error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
