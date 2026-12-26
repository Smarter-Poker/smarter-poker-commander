/**
 * Unified Staff & Dealer QR Resolution Helper
 *
 * Hardened (2026-12-15):
 *   1. Direct `commander_staff.qr_code` match (exact + case-insensitive) with
 *      linked member ban/suspension check when `staff.member_id` is present.
 *   2. Authoritative `lookupVenueMemberByScan` (CMD-, rotating CMDV2.,
 *      member_number, with cross-club CARD_OTHER_VENUE and CARD_REVOKED /
 *      CARD_REPLACED guards).
 *   3. Account-level active staff validation in `commander_staff` (strictly
 *      scoped to `venue_id` and `is_active = true`):
 *        a. `commander_staff.member_id === member.id`
 *        b. `commander_staff.user_id === member.user_id`
 *        c. `commander_staff.linked_user_id === member.user_id`
 *        d. Sibling `commander_members` row at the same venue sharing `member.user_id`
 *           linked via `commander_staff.member_id`
 *        e. Unique normalized email match (`commander_staff.email` ilike `member.email`)
 *        f. Unique normalized phone match (10+ digits) among active venue staff
 *   4. Fail-closed deactivated-staff guard: even when `allowLegacyEmployeeMember`
 *      is enabled, if an INACTIVE `commander_staff` row exists at `venueId` for
 *      that QR, member_id, user_id, linked_user_id, sibling member, email,
 *      phone, or normalized full name, refuse with 403 `STAFF_INACTIVE` so
 *      fired/deactivated employees can never scan in via a stale member row.
 *   5. Revoked/reissued `STAFF-` badge guard: if a scanned `STAFF-<venue>-<token>`
 *      badge fails exact `qr_code` lookup but matches an active staff row whose
 *      current `qr_code` was reissued (e.g. `-V2`), refuse with 403 `BADGE_REVOKED`.
 */
import {
  parseScanPayload,
  assertCardMatchesVenue,
  escapeIlikeExact,
  lookupVenueMemberByScan,
} from './memberQrLookup';
import { invalidateCommanderStaffCache } from './auth';

export const DEFAULT_STAFF_SELECT =
  'id, user_id, linked_user_id, member_id, display_name, role, venue_id, is_active, email, phone, qr_code, photo_url';

// Owner ruling 2026-12-22: ANY staff member can scan in and deal. Every staff
// role is listed, so staff accounts are created, edited and scanned under one
// rule. A person who is not an active employee at the venue is still refused
// by resolveStaffByQrScan before this list is consulted.
export const DEALER_ELIGIBLE_ROLES = ['dealer', 'dualrate', 'floor', 'manager', 'owner', 'admin', 'brush', 'cashier', 'security'];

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

  // B. Shared Smarter.Poker account user_id or linked_user_id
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

    const { data: linkedUserRows, error: linkedUserErr } = await supabase
      .from('commander_staff')
      .select(select)
      .eq('linked_user_id', member.user_id)
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .limit(1);
    if (linkedUserErr) throw linkedUserErr;
    if (linkedUserRows?.[0]) return { staff: linkedUserRows[0], matchSource: 'linked_user_id' };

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

  // D. Unique normalized email match at this venue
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
    let q = supabase
      .from('commander_staff')
      .select(select)
      .eq('venue_id', venueId)
      .eq('is_active', true)
      .not('phone', 'is', null);
    if (typeof q.order === 'function') q = q.order('id', { ascending: true });
    const { data, error } = await q.limit(500);
    if (error) throw error;
    const phoneMatches = (data || []).filter(
      (s) => s && normalizePhoneDigits(s.phone) === targetPhone
    );
    if (phoneMatches.length === 1) {
      return { staff: phoneMatches[0], matchSource: 'phone' };
    }
  }

  // F. Unique exact normalized full-name match (first + last, >= 2 words) among
  // active venue staff. Handles staff whose club card (commander_members) was
  // created separately from commander_staff without linking member_id/email/phone.
  const memberFullName = `${member.first_name || ''} ${member.last_name || ''}`
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (memberFullName.length >= 4 && memberFullName.includes(' ')) {
    let q = supabase
      .from('commander_staff')
      .select(select)
      .eq('venue_id', venueId)
      .eq('is_active', true);
    if (typeof q.order === 'function') q = q.order('id', { ascending: true });
    const { data, error } = await q.limit(500);
    if (error) throw error;
    const nameMatches = (data || []).filter((s) => {
      const sName = String(s?.display_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
      return sName && sName === memberFullName;
    });
    if (nameMatches.length === 1) {
      return { staff: nameMatches[0], matchSource: 'display_name' };
    }
  }

  return { staff: null, matchSource: null };
}

/**
 * Check if an INACTIVE commander_staff record exists at `venueId` for this
 * scanned QR code or member account. Prevents terminated/deactivated staff
 * from bypassing `is_active = false` via a stale `member_type = 'employee'` row.
 */
async function hasInactiveStaffRecord(supabase, { venueId, lookupCode, member }) {
  if (!supabase || venueId === null || venueId === undefined || venueId === '') return false;

  if (lookupCode && !lookupCode.includes('*')) {
    const { data, error } = await supabase
      .from('commander_staff')
      .select('id, is_active')
      .ilike('qr_code', escapeIlikeExact(lookupCode))
      .eq('venue_id', venueId)
      .eq('is_active', false)
      .limit(1);
    if (error) throw error;
    if (data?.[0]) return true;
  }

  if (member?.id) {
    const { data, error } = await supabase
      .from('commander_staff')
      .select('id, is_active')
      .eq('member_id', member.id)
      .eq('venue_id', venueId)
      .eq('is_active', false)
      .limit(1);
    if (error) throw error;
    if (data?.[0]) return true;
  }

  if (member?.user_id) {
    const { data: byUser, error: byUserErr } = await supabase
      .from('commander_staff')
      .select('id, is_active')
      .eq('user_id', member.user_id)
      .eq('venue_id', venueId)
      .eq('is_active', false)
      .limit(1);
    if (byUserErr) throw byUserErr;
    if (byUser?.[0]) return true;

    const { data: byLinked, error: byLinkedErr } = await supabase
      .from('commander_staff')
      .select('id, is_active')
      .eq('linked_user_id', member.user_id)
      .eq('venue_id', venueId)
      .eq('is_active', false)
      .limit(1);
    if (byLinkedErr) throw byLinkedErr;
    if (byLinked?.[0]) return true;

    const { data: siblingMembers, error: sibErr } = await supabase
      .from('commander_members')
      .select('id')
      .eq('venue_id', venueId)
      .eq('user_id', member.user_id)
      .limit(10);
    if (sibErr) throw sibErr;
    const siblingIds = (siblingMembers || []).map((r) => r.id).filter(Boolean);
    if (siblingIds.length > 0) {
      const { data: bySibling, error: bySibErr } = await supabase
        .from('commander_staff')
        .select('id, is_active')
        .in('member_id', siblingIds)
        .eq('venue_id', venueId)
        .eq('is_active', false)
        .limit(1);
      if (bySibErr) throw bySibErr;
      if (bySibling?.[0]) return true;
    }
  }

  const cleanEmail = typeof member?.email === 'string' ? member.email.trim() : '';
  if (cleanEmail && cleanEmail.includes('@') && cleanEmail.length <= 254) {
    const { data, error } = await supabase
      .from('commander_staff')
      .select('id, is_active')
      .ilike('email', escapeIlikeExact(cleanEmail))
      .eq('venue_id', venueId)
      .eq('is_active', false)
      .limit(1);
    if (error) throw error;
    if (data?.[0]) return true;
  }

  // Phone & normalized full-name checks matching resolveActiveStaffForMember Steps E & F
  const memberDigits = normalizePhoneDigits(member?.phone);
  const fullName = `${member?.first_name || ''} ${member?.last_name || ''}`.trim().toLowerCase().replace(/\s+/g, ' ');
  if (memberDigits.length >= 10 || (fullName && fullName.includes(' ') && fullName.length >= 4)) {
    const { data: inactiveRows, error: inactiveErr } = await supabase
      .from('commander_staff')
      .select('id, phone, display_name, is_active')
      .eq('venue_id', venueId)
      .eq('is_active', false)
      .limit(200);
    if (inactiveErr) throw inactiveErr;
    for (const row of inactiveRows || []) {
      if (memberDigits.length >= 10 && normalizePhoneDigits(row.phone) === memberDigits) {
        return true;
      }
      if (fullName && fullName.includes(' ') && fullName.length >= 4) {
        const staffName = String(row.display_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (staffName && staffName === fullName) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Detect a revoked/reissued `STAFF-<venue>-<token>` badge:
 * When an exact `commander_staff.qr_code` lookup fails for a `STAFF-` code,
 * check if the 3rd segment (staff UUID prefix or shared badge stem) belongs
 * to an active venue staff member whose current `qr_code` is different.
 */
async function hasReissuedStaffBadge(supabase, { venueId, lookupCode }) {
  const norm = String(lookupCode || '').trim().toUpperCase();
  if (!norm.startsWith('STAFF-') || norm.includes('*')) return false;
  const parts = norm.split('-').filter(Boolean);
  if (parts.length < 3) return false;
  const idToken = parts[2];
  if (!idToken || idToken.length < 6) return false;
  const stemPrefix = `${parts[0]}-${parts[1]}-${parts[2]}`;

  const { data: activeStaff, error } = await supabase
    .from('commander_staff')
    .select('id, qr_code, is_active')
    .eq('venue_id', venueId)
    .eq('is_active', true)
    .limit(250);
  if (error) throw error;

  for (const row of activeStaff || []) {
    const currentQr = String(row.qr_code || '').trim().toUpperCase();
    if (!currentQr || currentQr === norm) continue;
    const rowIdUpper = String(row.id || '').replace(/-/g, '').toUpperCase();
    if (rowIdUpper.startsWith(idToken) || currentQr.startsWith(stemPrefix)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve a scanned QR code or club number to an active `commander_staff`
 * record at `venueId`, supporting:
 *   - Official `STAFF-<venueId>-...` badges
 *   - Employee's player member card (`CMD-<venueId>-...`, rotating `CMDV2.`,
 *     or player `member_number`) when their account belongs to an active
 *     `commander_staff` member at this venue
 *   - Optional legacy `member_type = 'employee' | 'admin'` fallback (strictly
 *     refused if an inactive `commander_staff` record exists for that account)
 */
export async function resolveStaffByQrScan(
  supabase,
  {
    venueId,
    rawInput,
    select = DEFAULT_STAFF_SELECT,
    allowLegacyEmployeeMember = false,
    allowMemberNumber = false,
    notStaffError = 'This Card Belongs To A Player, Not An Employee. Only Employees Can Scan In As Dealer.',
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

    let directStaff = exactList?.[0] || null;
    let directSource = directStaff ? 'staff_qr_exact' : null;

    if (!directStaff) {
      const { data: ciList, error: ciErr } = await supabase
        .from('commander_staff')
        .select(select)
        .ilike('qr_code', escapeIlikeExact(lookupCode))
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .limit(1);
      if (ciErr) throw ciErr;
      directStaff = ciList?.[0] || null;
      if (directStaff) directSource = 'staff_qr_ilike';
    }

    if (directStaff) {
      // Fail-closed: if the staff record links to a banned/suspended member row, refuse.
      if (directStaff.member_id) {
        const { data: linkedMemberRow, error: linkedMemberErr } = await supabase
          .from('commander_members')
          .select('id, membership_status')
          .eq('id', directStaff.member_id)
          .eq('venue_id', venueId)
          .maybeSingle();
        if (linkedMemberErr) throw linkedMemberErr;
        const lmStatus = String(linkedMemberRow?.membership_status || '').toLowerCase();
        if (lmStatus === 'banned' || lmStatus === 'suspended') {
          return {
            ok: false,
            status: 403,
            code: lmStatus === 'banned' ? 'MEMBER_BANNED' : 'MEMBER_SUSPENDED',
            error: 'Employee Account Is Suspended Or Banned',
            lookupCode,
          };
        }
      }
      return { ok: true, staff: directStaff, member: null, matchSource: directSource, lookupCode };
    }
  }

  // 2. Fallback: authoritative member QR / CMDV2 lookup (member_number disabled by default for staff auth)
  const memberLookup = await lookupVenueMemberByScan(supabase, {
    venueId,
    rawInput,
    allowMemberNumber: Boolean(allowMemberNumber),
    detectOtherClubQr: true,
  });

  if (!memberLookup.ok) {
    // If a deactivated STAFF- badge was scanned, surface STAFF_INACTIVE instead of generic 404
    if (memberLookup.status === 404 && (await hasInactiveStaffRecord(supabase, { venueId, lookupCode, member: null }))) {
      return {
        ok: false,
        status: 403,
        code: 'STAFF_INACTIVE',
        error: 'This Employee Account Has Been Deactivated.',
        lookupCode,
      };
    }
    // If a revoked/reissued STAFF- badge was scanned (current qr_code changed), surface 403 BADGE_REVOKED
    if (memberLookup.status === 404 && (await hasReissuedStaffBadge(supabase, { venueId, lookupCode }))) {
      return {
        ok: false,
        status: 403,
        code: 'BADGE_REVOKED',
        error: 'This Dealer Badge Was Revoked Or Reissued. Use The Current Printed Badge.',
        lookupCode,
      };
    }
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

  // 4. Optional legacy/staff club-card fallback (staff always have player status,
  // players never have staff status). Strictly refused if an INACTIVE
  // commander_staff row exists for this account.
  const STAFF_MEMBER_TYPES = new Set(['staff', 'employee', 'admin', 'dealer', 'floor', 'manager', 'owner', 'dual']);
  const normalizedMemberType = String(member.member_type || '').trim().toLowerCase();
  if (allowLegacyEmployeeMember && STAFF_MEMBER_TYPES.has(normalizedMemberType)) {
    if (await hasInactiveStaffRecord(supabase, { venueId, lookupCode, member })) {
      return {
        ok: false,
        status: 403,
        code: 'STAFF_INACTIVE',
        error: 'This Employee Account Has Been Deactivated.',
        member,
        lookupCode,
      };
    }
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
    error: notStaffError,
    member,
    lookupCode,
  };
}

const WEAK_MEMBER_MATCHES = new Set(['display_name', 'email', 'phone']);

/**
 * Remember which club card belongs to this employee, once a scan has matched
 * them by name, email or phone only. From then on the card resolves by id, so
 * a rename or a second person with the same name cannot break it.
 *
 * Writes only when the staff account has no card yet, the match points at one
 * card and one employee, and the card belongs to nobody else. Never overwrites
 * and never throws. Returns true when the link was written.
 */
export async function linkStaffMemberFromScan(supabase, { venueId, staff, member, matchSource } = {}) {
  if (!supabase || !WEAK_MEMBER_MATCHES.has(matchSource)) return false;
  if (!staff?.id || staff.member_id || !member?.id || member._is_staff_badge) return false;
  try {
    // The resolver proved one employee matches. Prove one card matches too.
    let sameIdentity = supabase.from('commander_members').select('id').eq('venue_id', venueId);
    if (matchSource === 'email') {
      sameIdentity = sameIdentity.ilike('email', escapeIlikeExact(String(member.email || '').trim()));
    } else if (matchSource === 'phone') {
      sameIdentity = sameIdentity.eq('phone', member.phone);
    } else {
      sameIdentity = sameIdentity
        .ilike('first_name', escapeIlikeExact(member.first_name || ''))
        .ilike('last_name', escapeIlikeExact(member.last_name || ''));
    }
    const [cards, owners] = await Promise.all([
      sameIdentity.limit(2),
      supabase.from('commander_staff').select('id').eq('venue_id', venueId).eq('member_id', member.id).limit(1),
    ]);
    if (cards.error) throw cards.error;
    if (owners.error) throw owners.error;
    if (cards.data?.length !== 1 || String(cards.data[0].id) !== String(member.id)) return false;
    if (owners.data?.length) return false;

    const { data, error } = await supabase
      .from('commander_staff')
      .update({ member_id: member.id })
      .eq('id', staff.id)
      .eq('venue_id', venueId)
      .is('member_id', null)
      .select('id');
    if (error) throw error;
    const linked = Array.isArray(data) && data.length > 0;
    if (linked) {
      invalidateCommanderStaffCache({
        staffId: staff.id,
        userId: staff.user_id || staff.linked_user_id || undefined,
        venueId,
      });
    }
    return linked;
  } catch (err) {
    console.warn('[staffQrResolver] club card link skipped:', err?.message || err);
    return false;
  }
}

/**
 * Match a resolved staff/member identity against active `commander_dealers` rows.
 * Checks id, user_id, linked_user_id, employee_id, exact normalized name, and first+last parts.
 */
export function matchActiveDealerRow(dealerList, { staff = null, member = null } = {}) {
  const list = Array.isArray(dealerList) ? dealerList : [];
  if (list.length === 0) return null;

  if (staff?.id) {
    const byId = list.find((d) => String(d.id) === String(staff.id));
    if (byId) return byId;
  }

  const userIds = [staff?.user_id, staff?.linked_user_id, member?.user_id].filter(Boolean).map(String);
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
