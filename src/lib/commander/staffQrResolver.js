/**
 * Unified Staff & Dealer QR Resolution Helper
 *
 * Root cause addressed (2026-12-14):
 *   Staff members and dealers are frequently ALSO registered players at the same
 *   club with a separate player club number (`commander_members.member_number`,
 *   `member_type = 'player'`, `CMD-<venueId>-...` or rotating `CMDV2.` pass).
 *   When an employee scans their player card at a table tablet or time clock,
 *   `commander_staff.member_id` is often NULL or linked to a separate
 *   auto-created employee member row with a different club number.
 *
 * This module resolves ANY scanned QR / club number strictly within `venueId`:
 *   1. Direct `commander_staff.qr_code` match (exact + case-insensitive).
 *   2. Authoritative `lookupVenueMemberByScan` (CMD-, rotating CMDV2., member_number,
 *      with cross-club CARD_OTHER_VENUE and CARD_REVOKED / CARD_REPLACED guards).
 *   3. Account-level staff validation in `commander_staff` (strictly scoped to
 *      `venue_id` and `is_active = true`):
 *        a. `commander_staff.member_id === member.id`
 *        b. `commander_staff.user_id === member.user_id`
 *        c. Sibling `commander_members` row at the same venue sharing `member.user_id`
 *           linked via `commander_staff.member_id`
 *        d. Verified email match (`commander_staff.email` ilike `member.email`)
 *        e. Unique normalized phone match (10+ digits) against active venue staff
 *   4. Never matches staff by display name alone for authorization.
 */
import {
  parseScanPayload,
  assertCardMatchesVenue,
  escapeIlikeExact,
  lookupVenueMemberByScan,
} from './memberQrLookup';

export const DEFAULT_STAFF_SELECT =
  'id, user_id, member_id, display_name, role, venue_id, is_active, email, phone, qr_code';

export const DEALER_ELIGIBLE_ROLES = ['dealer', 'dualrate', 'floor', 'manager', 'owner', 'admin'];

export function isDealerEligibleRole(role) {
  return DEALER_ELIGIBLE_ROLES.includes(String(role || '').trim().toLowerCase());
}

export function normalizePhoneDigits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits;
}

/**
 * Given a verified `commander_members` row at `venueId`, check whether that
 * account belongs to an active `commander_staff` member at the same venue.
 *
 * Strictly venue-scoped (`eq('venue_id', venueId).eq('is_active', true)`).
 * Propagates DB errors rather than silently returning null.
 */
export async function resolveActiveStaffForMember(
  supabase,
  { venueId, member, select = DEFAULT_STAFF_SELECT } = {}
) {
  if (!supabase || !member || venueId === null || venueId === undefined || venueId === '') {
    return { staff: null, matchSource: null };
  }

  // A. Direct member_id link
  if (member.id) {
    const { data, error } = await supabase
      .from('commander_staff')
      .select(select)
      .eq('member_id', member.id)
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .limit(1);
    if (error) throw error;
    if (data?.[0]) return { staff: data[0], matchSource: 'member_id' };
  }

  // B. Shared Smarter.Poker account user_id link
  if (member.user_id) {
    const { data, error } = await supabase
      .from('commander_staff')
      .select(select)
      .eq('user_id', member.user_id)
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .limit(1);
    if (error) throw error;
    if (data?.[0]) return { staff: data[0], matchSource: 'user_id' };

    // C. Sibling member row at this venue with the same user_id (e.g. player club
    // number vs auto-created employee club number linked via commander_staff.member_id)
    const { data: siblingMembers, error: sibErr } = await supabase
      .from('commander_members')
      .select('id')
      .eq('venue_id', venueId)
      .eq('user_id', member.user_id)
      .limit(10);
    if (sibErr) throw sibErr;
    const siblingIds = (siblingMembers || [])
      .map((r) => r?.id)
      .filter((id) => id && String(id) !== String(member.id));
    if (siblingIds.length > 0) {
      const { data: sibStaff, error: sibStaffErr } = await supabase
        .from('commander_staff')
        .select(select)
        .in('member_id', siblingIds)
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .limit(1);
      if (sibStaffErr) throw sibStaffErr;
      if (sibStaff?.[0]) return { staff: sibStaff[0], matchSource: 'sibling_member_user_id' };
    }
  }

  // D. Normalized email match at this venue
  const cleanEmail = typeof member.email === 'string' ? member.email.trim() : '';
  if (cleanEmail && cleanEmail.includes('@') && cleanEmail.length <= 254) {
    const { data, error } = await supabase
      .from('commander_staff')
      .select(select)
      .ilike('email', escapeIlikeExact(cleanEmail))
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .limit(2);
    if (error) throw error;
    if (data?.length === 1 && data[0]) {
      return { staff: data[0], matchSource: 'email' };
    }
  }

  // E. Unique normalized phone match (10+ digits) among active venue staff
  const targetPhone = normalizePhoneDigits(member.phone);
  if (targetPhone.length >= 10) {
    const { data, error } = await supabase
      .from('commander_staff')
      .select(select)
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .not('phone', 'is', null)
      .limit(200);
    if (error) throw error;
    const phoneMatches = (data || []).filter(
      (s) => s && normalizePhoneDigits(s.phone) === targetPhone
    );
    if (phoneMatches.length === 1) {
      return { staff: phoneMatches[0], matchSource: 'phone' };
    }
  }

  return { staff: null, matchSource: null };
}

/**
 * Resolve a scanned QR code or club number to an active `commander_staff`
 * record at `venueId`, supporting:
 *   - Official `STAFF-<venueId>-...` badges
 *   - Employee's player member card (`CMD-<venueId>-...`, rotating `CMDV2.`,
 *     or player `member_number`) when their account belongs to an active
 *     `commander_staff` member at this venue
 *   - Optional legacy `member_type = 'employee' | 'admin'` fallback
 */
export async function resolveStaffByQrScan(
  supabase,
  {
    venueId,
    rawInput,
    select = DEFAULT_STAFF_SELECT,
    allowLegacyEmployeeMember = false,
  } = {}
) {
  const lookupCode = parseScanPayload(rawInput);
  if (!lookupCode) {
    return { ok: false, status: 400, code: 'QR_REQUIRED', error: 'QR Code Is Required', lookupCode: '' };
  }
  if (lookupCode.length > 128) {
    return { ok: false, status: 400, code: 'INVALID_QR_FORMAT', error: 'Invalid QR Code Format', lookupCode };
  }

  const otherClub = assertCardMatchesVenue(lookupCode, venueId);
  if (otherClub) {
    return { ok: false, status: otherClub.status, code: otherClub.code, error: otherClub.error, lookupCode };
  }

  // 1. Direct commander_staff.qr_code lookup (exact index hit first, then case-insensitive)
  if (!lookupCode.includes('*')) {
    const { data: exactList, error: exactErr } = await supabase
      .from('commander_staff')
      .select(select)
      .eq('qr_code', lookupCode)
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .limit(1);
    if (exactErr) throw exactErr;
    if (exactList?.[0]) {
      return { ok: true, staff: exactList[0], member: null, matchSource: 'staff_qr_exact', lookupCode };
    }

    const { data: ciList, error: ciErr } = await supabase
      .from('commander_staff')
      .select(select)
      .ilike('qr_code', escapeIlikeExact(lookupCode))
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .limit(1);
    if (ciErr) throw ciErr;
    if (ciList?.[0]) {
      return { ok: true, staff: ciList[0], member: null, matchSource: 'staff_qr_ilike', lookupCode };
    }
  }

  // 2. Fallback: authoritative member QR / CMDV2 / member_number lookup
  const memberLookup = await lookupVenueMemberByScan(supabase, {
    venueId,
    rawInput,
    detectOtherClubQr: true,
  });

  if (!memberLookup.ok) {
    return {
      ok: false,
      status: memberLookup.status,
      code: memberLookup.code || 'STAFF_NOT_FOUND',
      error: memberLookup.error,
      lookupCode,
    };
  }

  const member = memberLookup.member;
  const mStatus = String(member.membership_status || '').toLowerCase();
  if (mStatus === 'banned' || mStatus === 'suspended') {
    return {
      ok: false,
      status: 403,
      code: mStatus === 'banned' ? 'MEMBER_BANNED' : 'MEMBER_SUSPENDED',
      error: 'Employee Account Is Suspended Or Banned',
      member,
      lookupCode,
    };
  }

  // 3. Validate whether this member/player account belongs to an active staff member at this venue
  const linked = await resolveActiveStaffForMember(supabase, { venueId, member, select });
  if (linked.staff) {
    return {
      ok: true,
      staff: linked.staff,
      member,
      matchSource: linked.matchSource,
      lookupCode,
    };
  }

  // 4. Optional legacy employee-only member row (member_type = 'employee' | 'admin')
  if (allowLegacyEmployeeMember && (member.member_type === 'employee' || member.member_type === 'admin')) {
    return {
      ok: true,
      staff: null,
      member,
      matchSource: 'legacy_employee_member',
      lookupCode,
    };
  }

  return {
    ok: false,
    status: 403,
    code: 'NOT_STAFF_MEMBER',
    error: 'This Card Belongs To A Player, Not An Employee. Only Employees Can Scan In As Dealer.',
    member,
    lookupCode,
  };
}

/**
 * Match a resolved staff/member identity against active `commander_dealers` rows.
 * Checks id, user_id, employee_id, exact normalized name, and first+last parts.
 */
export function matchActiveDealerRow(dealerList, { staff = null, member = null } = {}) {
  const list = Array.isArray(dealerList) ? dealerList : [];
  if (list.length === 0) return null;

  if (staff?.id) {
    const byId = list.find((d) => String(d.id) === String(staff.id));
    if (byId) return byId;
  }

  const userIds = [staff?.user_id, member?.user_id].filter(Boolean).map(String);
  if (userIds.length > 0) {
    const byUser = list.find((d) => d.user_id && userIds.includes(String(d.user_id)));
    if (byUser) return byUser;
  }

  const empCodes = [staff?.id, staff?.qr_code, member?.member_number, member?.qr_code]
    .filter(Boolean)
    .map((v) => String(v).trim().toLowerCase());
  if (empCodes.length > 0) {
    const byEmp = list.find(
      (d) => d.employee_id && empCodes.includes(String(d.employee_id).trim().toLowerCase())
    );
    if (byEmp) return byEmp;
  }

  const candidateNames = [];
  if (staff?.display_name) candidateNames.push(String(staff.display_name).trim().toLowerCase());
  if (member) {
    const full = `${member.first_name || ''} ${member.last_name || ''}`.trim().toLowerCase();
    if (full && !candidateNames.includes(full)) candidateNames.push(full);
  }

  for (const target of candidateNames) {
    if (!target) continue;
    const exact = list.find((d) => String(d.name || '').trim().toLowerCase() === target);
    if (exact) return exact;
  }

  for (const target of candidateNames) {
    const parts = target.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const first = parts[0];
      const last = parts[parts.length - 1];
      const partial = list.find((d) => {
        const dName = String(d.name || '').trim().toLowerCase();
        return dName.includes(first) && dName.includes(last);
      });
      if (partial) return partial;
    }
  }

  return null;
}
