/**
 * Shared Public Digital Member Pass Lookup (Server-Only)
 *
 * One verification path for every public endpoint that acts on a signed
 * Digital Member Pass token (`/api/public/member-pass` and
 * `/api/public/member-pass-wallet`), so a lost/rotated card (card_version),
 * an erased member, a ban, suspension, self-exclusion or unpaid membership is
 * judged exactly the same way everywhere.
 *
 * Returns either { ok: false, httpStatus, body } (ready to send) or
 * { ok: true, member, venueName, fullName, liveVersion, isReplaced, isBlocked,
 *   resolvedStatus, themePref }.
 */
import { verifyMemberPassToken } from './memberPassToken';
import { UUID_RE, checkMemberScanEligibility } from './memberQrLookup';

export function isLawfullyErasedMember(member) {
  if (!member || typeof member !== 'object') return false;
  return (
    String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
    (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE')
  );
}

const MEMBER_COLUMNS = 'id, venue_id, user_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, qr_code, card_version, notes, venue:poker_venues(id, name)';
const MEMBER_COLUMNS_LEGACY = 'id, venue_id, user_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, qr_code, notes, venue:poker_venues(id, name)';

const INACTIVE_STATUSES = new Set(['banned', 'suspended', 'self_excluded', 'expired', 'inactive']);

export function readPassTokenParam(query) {
  const q = query || {};
  const raw = Array.isArray(q.t) ? q.t[0] : (q.t || (Array.isArray(q.token) ? q.token[0] : q.token) || '');
  return String(raw || '');
}

export async function lookupPublicMemberPass(sb, rawToken, { logTag = 'public/member-pass' } = {}) {
  const verified = verifyMemberPassToken(String(rawToken || ''));
  if (!verified.valid) {
    if (verified.reason === 'signing_unavailable') {
      return {
        ok: false,
        httpStatus: 503,
        body: {
          success: false,
          code: 'PASS_VERIFICATION_UNAVAILABLE',
          error: 'Pass Verification Temporarily Unavailable. Please Retry.',
        },
      };
    }
    return {
      ok: false,
      httpStatus: 400,
      body: { success: false, code: 'INVALID_PASS_TOKEN', error: verified.error || 'Invalid Pass Token' },
    };
  }
  if (!UUID_RE.test(String(verified.memberId || ''))) {
    return { ok: false, httpStatus: 400, body: { success: false, code: 'INVALID_PASS_TOKEN', error: 'Invalid Pass Token' } };
  }

  let { data: member, error } = await sb
    .from('commander_members')
    .select(MEMBER_COLUMNS)
    .eq('id', verified.memberId)
    .eq('venue_id', verified.venueId)
    .maybeSingle();

  if (error && String(error.code || '') === '42703') {
    const retry = await sb
      .from('commander_members')
      .select(MEMBER_COLUMNS_LEGACY)
      .eq('id', verified.memberId)
      .eq('venue_id', verified.venueId)
      .maybeSingle();
    member = retry.data;
    error = retry.error;
  }

  if (error) {
    return {
      ok: false,
      httpStatus: 503,
      body: { success: false, code: 'PASS_LOOKUP_UNAVAILABLE', error: 'Unable To Verify Member Pass Right Now' },
    };
  }
  if (!member || isLawfullyErasedMember(member)) {
    return { ok: false, httpStatus: 404, body: { success: false, code: 'PASS_NOT_FOUND', error: 'Member Pass Not Found' } };
  }

  const liveVersion = Math.max(1, Number(member.card_version) || 1);
  const liveStatus = String(member.membership_status || 'active').trim().toLowerCase();
  const isReplaced = liveVersion !== verified.cardVersion;

  // Fail-closed compliance check (bans, suspensions, self-exclusions in notes or DB, unpaid kiosk)
  const elig = await checkMemberScanEligibility(sb, { member, venueId: member.venue_id });
  if (!elig.ok && elig.status === 503) {
    return {
      ok: false,
      httpStatus: 503,
      body: {
        success: false,
        code: elig.code || 'EXCLUSION_CHECK_UNAVAILABLE',
        error: elig.error || 'Pass Verification Temporarily Unavailable. Please Retry.',
      },
    };
  }
  const isStatusInactive = INACTIVE_STATUSES.has(liveStatus);
  const isBlocked = isStatusInactive || !elig.ok;
  const resolvedStatus = isReplaced
    ? 'replaced'
    : (!elig.ok && elig.code === 'SELF_EXCLUDED')
      ? 'self_excluded'
      : (!elig.ok && elig.code === 'MEMBER_BANNED')
        ? 'banned'
        : (!elig.ok && elig.code === 'MEMBER_SUSPENDED')
          ? 'suspended'
          : (!elig.ok && elig.code === 'MEMBERSHIP_PAYMENT_REQUIRED')
            ? 'payment_required'
            : isStatusInactive
              ? liveStatus
              : 'active';

  const { data: settingsRow, error: settingsErr } = await sb
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', member.venue_id)
    .maybeSingle();
  if (settingsErr) {
    console.warn(`[${logTag}] settings lookup warning:`, settingsErr.message || settingsErr);
  }

  const themePref =
    settingsRow?.desk_customization?.tc_config?.member_card_theme ||
    settingsRow?.desk_customization?.member_card_theme ||
    'light';

  return {
    ok: true,
    member,
    venueName: member.venue?.name || 'Club Commander',
    fullName: `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member',
    liveVersion,
    isReplaced,
    isBlocked,
    resolvedStatus,
    themePref,
  };
}
