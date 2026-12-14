/**
 * Dealer Scan API
 * POST /api/commander/dealer/scan
 * 
 * Scans a member QR code and returns:
 * - Member profile
 * - membership_active status
 * - time_balance_minutes remaining on their card
 * 
 * Used by dealer tablet when scanning player into a seat
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { loadTableVenuePolicy, tableMembershipFields, tablePolicyErrorResponse } from '../../../src/lib/commander/tableVenuePolicy';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  lookupVenueMemberByScan,
  checkMemberScanEligibility,
} from '../../../src/lib/commander/memberQrLookup';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
} from '../../../src/lib/commander/tableTabletAuth';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/scan');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF session OR table-locked paired device credential
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, { allowDevice: true });
    if (!caller.ok) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { qr_code, table_number } = body;

    if (table_number !== undefined && table_number !== null && table_number !== '') {
      const tNum = parseInt(table_number, 10);
      if (!Number.isInteger(tNum) || tNum < 1) {
        return res.status(400).json({ success: false, error: 'Table Number Must Be A Positive Integer' });
      }
      if (denyWrongDeviceTable(res, caller, tNum)) return;
    } else if (caller.access === 'device') {
      if (denyWrongDeviceTable(res, caller, caller.tableNumber)) return;
    }

    if (!qr_code || typeof qr_code !== 'string') {
      return res.status(400).json({ success: false, error: 'QR Code Is Required' });
    }

    try {
      // Authoritative case-insensitive, venue-scoped QR / member_number lookup + cross-club guard.
      // Paired devices require physical QR/card scan (no UUID/phone enumeration); staff keeps UUID & phone lookup.
      const lookup = await lookupVenueMemberByScan(supabase, {
        venueId: caller.venueId,
        rawInput: qr_code,
        allowUuid: caller.access === 'staff',
        allowPhone: caller.access === 'staff',
        detectOtherClubQr: true,
      });
      if (!lookup.ok) {
        return res.status(lookup.status).json({
          success: false,
          ...(lookup.code ? { code: lookup.code } : {}),
          error: lookup.status === 404 ? 'Member Not Found. QR Code Not Recognized.' : lookup.error,
        });
      }
      const member = lookup.member;
      const policy = await loadTableVenuePolicy(supabase, caller.venueId);

      // Fail-closed compliance gate: banned, suspended, note-tag & DB self-exclusion
      const elig = await checkMemberScanEligibility(supabase, {
        member,
        venueId: caller.venueId,
        membershipRequired: policy.membership_required,
      });
      if (!elig.ok) {
        return res.status(elig.status).json({
          success: false,
          code: elig.code,
          error: elig.error,
        });
      }

      const membership = tableMembershipFields(member, policy);

      // Check if already seated at another table (include paused & meal_break, venue-scoped)
      const { data: existingSessions, error: sessErr } = await supabase
        .from('commander_table_sessions')
        .select('table_number, seat_number, status')
        .eq('venue_id', caller.venueId)
        .eq('member_id', member.id)
        .in('status', ['active', 'paused', 'meal_break'])
        .limit(1);
      if (sessErr) throw sessErr;

      const alreadySeated = existingSessions?.[0] || null;

      // Time balance (minutes pre-paid on their card)
      const timeBalance = policy.cash_time_billing_required ? (member.time_balance_minutes || 0) : null;

      return res.status(200).json({
        success: true,
        data: {
          member: {
            id: member.id,
            first_name: member.first_name,
            last_name: member.last_name,
            member_number: member.member_number,
            membership_tier: member.membership_tier || 'standard',
            membership_status: member.membership_status,
            photo_url: member.photo_url,
            total_visits: member.total_visits || 0,
            qr_code: member.qr_code
          },
          ...membership,
          membership_active: !policy.membership_required || membership.membership_valid === true,
          venue_type: policy.venue_type,
          has_time_clock: policy.cash_time_billing_required,
          time_balance_minutes: timeBalance,
          already_seated: alreadySeated
        }
      });
    } catch (err) {
      const policyError = tablePolicyErrorResponse(err);
      if (policyError) return res.status(policyError.status).json(policyError.body);
      console.warn('Dealer scan error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed To Scan Member Card' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
