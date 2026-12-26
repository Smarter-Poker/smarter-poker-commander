/**
 * Walk-Up Player Kiosk Comp Balance Preview API (C-08 / C-09)
 * POST /api/commander/kiosk/comp-lookup
 *
 * Accepts a paired kiosk `x-device-credential` (`kind: 'kiosk'`) or a venue
 * `x-staff-session`, resolves ONLY a real scanned QR card (`CMD-...` or signed
 * rotating `CMDV2...`, strictly `allowMemberNumber: false`), enforces venue
 * isolation and self-exclusion/ban compliance, and returns ONLY:
 *   { member_id, first_name, last_initial, comp_balance }
 *
 * NEVER returns `qr_code`, `digital_pass_url`, `phone`, `email`,
 * `date_of_birth`, `address`, `notes`, `member_number`, or `title31_rolling_24h`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardKioskOrStaff } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  parseScanPayload,
  lookupVenueMemberByScan,
  checkMemberScanEligibility,
} from '../../../src/lib/commander/memberQrLookup';
import { emitBlockedScanSecurityAlert } from '../../../src/lib/commander/blockedScanAlert';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('kiosk/comp-lookup');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isLawfullyErasedMember(member) {
  if (!member || typeof member !== 'object') return false;
  return (
    String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:')
    || (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE')
  );
}

export function isRealMemberQrToken(rawInput) {
  const token = parseScanPayload(rawInput);
  if (!token || token.length > 300) return false;
  return /^CMD-\d+-[A-Za-z0-9_-]{4,}$/i.test(token) || /^CMDV2\./i.test(token);
}

export function projectKioskCompLookupMember(member) {
  const firstName = String(member?.first_name || '').trim() || 'Member';
  const lastRaw = String(member?.last_name || '').trim();
  const lastInitial = lastRaw ? `${lastRaw.charAt(0).toUpperCase()}.` : '';
  const compBalance = Math.round((Number(member?.comp_balance) || 0) * 100) / 100;
  return {
    member_id: member.id,
    first_name: firstName,
    last_initial: lastInitial,
    comp_balance: compBalance,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const caller = req.headers?.['x-device-credential']
      ? await guardKioskOrStaff(req, res, getSupabase)
      : await guardStaff(req, res);
    if (!caller) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const requestedVenueId = body.venue_id ?? caller.venue_id;
    const venueId = Number(requestedVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }
    if (denyCrossVenue(res, caller, { venue_id: venueId }, 'Kiosk Comp Lookup')) return;

    if (!isRealMemberQrToken(body.qr_code)) {
      return res.status(400).json({
        success: false,
        code: 'QR_SCAN_REQUIRED',
        error: 'Scan Your Physical Player QR Card Or Mobile Pass (Sequential Member Numbers Are Not Accepted)',
      });
    }

    const supabase = getSupabase();
    const lookup = await lookupVenueMemberByScan(supabase, {
      venueId,
      rawInput: body.qr_code,
      allowMemberNumber: false,
      allowUuid: false,
      allowPhone: false,
      detectOtherClubQr: false,
    });

    if (!lookup.ok) {
      if (lookup.code === 'CARD_REVOKED' || lookup.code === 'CARD_REPLACED') {
        await emitBlockedScanSecurityAlert(supabase, {
          venueId,
          code: lookup.code,
          tableNumber: 0,
          doorLabel: 'Player Kiosk Comp Lookup',
        });
      }
      if (
        (lookup.status === 403 && lookup.code !== 'CARD_OTHER_VENUE')
        || (lookup.status === 409 && lookup.code === 'CARD_REPLACED')
        || lookup.status === 503
        || lookup.status === 400
      ) {
        return res.status(lookup.status).json({
          success: false,
          ...(lookup.code ? { code: lookup.code } : {}),
          error: lookup.error,
        });
      }
      return res.status(404).json({
        success: false,
        code: 'NOT_FOUND',
        error: 'QR Card Not Recognized At This Venue. Please Scan Your Card Or See The Desk.',
      });
    }

    const member = lookup.member;
    if (isLawfullyErasedMember(member)) {
      return res.status(403).json({
        success: false,
        code: 'ALREADY_ERASED',
        error: 'This Member Account Is Closed. Please See The Desk.',
      });
    }

    const elig = await checkMemberScanEligibility(supabase, { member, venueId });
    if (!elig.ok && elig.code !== 'MEMBERSHIP_PAYMENT_REQUIRED') {
      if (elig.code === 'MEMBER_BANNED' || elig.code === 'SELF_EXCLUDED') {
        const displayName = [member.first_name, member.last_name].filter(Boolean).join(' ').trim();
        await emitBlockedScanSecurityAlert(supabase, {
          venueId,
          code: elig.code,
          memberName: displayName,
          memberId: member.id,
          tableNumber: 0,
          doorLabel: 'Player Kiosk Comp Lookup',
        });
      }
      return res.status(elig.status).json({
        success: false,
        code: elig.code,
        error: elig.error,
      });
    }

    return res.status(200).json({
      success: true,
      data: projectKioskCompLookupMember(member),
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[kiosk/comp-lookup]', err?.message || err);
    if (!res.headersSent) {
      return res.status(503).json({
        success: false,
        error: 'Comp Balance Lookup Is Temporarily Unavailable. Please See The Desk.',
      });
    }
  }
}
