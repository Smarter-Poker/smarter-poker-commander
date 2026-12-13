/**
 * Public Tamper-Evident Digital Member Pass Lookup API
 * GET /api/public/member-pass?t=<signed_token>
 * (Also reachable via /api/commander/public/member-pass?t=<signed_token>)
 *
 * Verifies the HMAC-SHA256 pass token, checks live membership status and
 * `card_version` so lost/rotated cards or banned/suspended accounts are
 * immediately revoked on the player's phone, and returns ONLY non-PII card-face
 * fields (member display name, member number, tier, club name, resolved sticker
 * theme, and active club-scoped QR code). Never returns phone, email, DOB,
 * home address, or ID documents.
 */
// Auth: PUBLIC - tamper-evident HMAC-signed digital member pass (card-face fields only, zero contact/ID PII).
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { verifyMemberPassToken } from '../../../src/lib/commander/memberPassToken';
import { getMemberCardQrPayload } from '../../../src/lib/commander/memberCardQr';
import { UUID_RE, checkMemberScanEligibility } from '../../../src/lib/commander/memberQrLookup';
import { mintMobilePassToken } from '../../../src/lib/commander/mobilePassToken';
import { resolveEffectiveCardTheme } from '@smarter-poker/commander-shared/components/commander/members/MemberCard';

function isLawfullyErasedMember(member) {
  if (!member || typeof member !== 'object') return false;
  return (
    String(member.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
    (String(member.first_name || '') === 'REDACTED' && String(member.last_name || '') === 'ERASURE')
  );
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/member-pass');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    res.setHeader('Cache-Control', 'no-store, max-age=0');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const rawToken = Array.isArray(req.query.t) ? req.query.t[0] : (req.query.t || req.query.token || '');
    const verified = verifyMemberPassToken(String(rawToken || ''));
    if (!verified.valid) {
      if (verified.reason === 'signing_unavailable') {
        return res.status(503).json({
          success: false,
          code: 'PASS_VERIFICATION_UNAVAILABLE',
          error: 'Pass Verification Temporarily Unavailable. Please Retry.',
        });
      }
      return res.status(400).json({ success: false, code: 'INVALID_PASS_TOKEN', error: verified.error || 'Invalid Pass Token' });
    }
    if (!UUID_RE.test(String(verified.memberId || ''))) {
      return res.status(400).json({ success: false, code: 'INVALID_PASS_TOKEN', error: 'Invalid Pass Token' });
    }

    const sb = getSupabase();
    let { data: member, error } = await sb
      .from('commander_members')
      .select('id, venue_id, user_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, qr_code, card_version, notes, venue:poker_venues(id, name)')
      .eq('id', verified.memberId)
      .eq('venue_id', verified.venueId)
      .maybeSingle();

    if (error && String(error.code || '') === '42703') {
      const retry = await sb
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, qr_code, notes, venue:poker_venues(id, name)')
        .eq('id', verified.memberId)
        .eq('venue_id', verified.venueId)
        .maybeSingle();
      member = retry.data;
      error = retry.error;
    }

    if (error) {
      return res.status(503).json({ success: false, code: 'PASS_LOOKUP_UNAVAILABLE', error: 'Unable To Verify Member Pass Right Now' });
    }
    if (!member || isLawfullyErasedMember(member)) {
      return res.status(404).json({ success: false, code: 'PASS_NOT_FOUND', error: 'Member Pass Not Found' });
    }

    const liveVersion = Math.max(1, Number(member.card_version) || 1);
    const liveStatus = String(member.membership_status || 'active').trim().toLowerCase();
    const isReplaced = liveVersion !== verified.cardVersion;

    // Fail-closed compliance check (bans, suspensions, self-exclusions in notes or DB, unpaid kiosk)
    const elig = await checkMemberScanEligibility(sb, { member, venueId: member.venue_id });
    if (!elig.ok && elig.status === 503) {
      return res.status(503).json({
        success: false,
        code: elig.code || 'EXCLUSION_CHECK_UNAVAILABLE',
        error: elig.error || 'Pass Verification Temporarily Unavailable. Please Retry.',
      });
    }
    const isStatusInactive = liveStatus === 'banned' || liveStatus === 'suspended' || liveStatus === 'self_excluded' || liveStatus === 'expired' || liveStatus === 'inactive';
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
      console.warn('[public/member-pass] settings lookup warning:', settingsErr.message || settingsErr);
    }

    const themePref =
      settingsRow?.desk_customization?.tc_config?.member_card_theme ||
      settingsRow?.desk_customization?.member_card_theme ||
      'light';
    const effectiveTheme = resolveEffectiveCardTheme(member, themePref);
    const venueName = member.venue?.name || 'Club Commander';
    const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
    const staticQrPayload = (!isReplaced && !isBlocked) ? getMemberCardQrPayload(member) : '';
    let mobilePassQr = '';
    if (staticQrPayload && member.qr_code) {
      try {
        const minted = mintMobilePassToken({
          venueId: member.venue_id,
          memberId: member.id,
          cardQrCode: member.qr_code,
        });
        if (minted?.token) mobilePassQr = minted.token;
      } catch { /* fall back to staticQrPayload cleanly */ }
    }
    const qrPayload = mobilePassQr || staticQrPayload;

    return res.status(200).json({
      success: true,
      data: {
        status: resolvedStatus,
        valid: !isReplaced && !isBlocked && Boolean(qrPayload),
        venue_name: venueName,
        member_name: fullName,
        member_number: member.member_number || '',
        membership_tier: member.membership_tier || 'standard',
        card_version: liveVersion,
        card_theme: effectiveTheme,
        qr_code: qrPayload,
        rotating: Boolean(mobilePassQr),
        refresh_after_seconds: mobilePassQr ? 45 : null,
        message: isReplaced
          ? 'This Digital Pass Was Replaced. Please Request Your New Pass At The Club Desk.'
          : resolvedStatus === 'payment_required'
            ? 'Please Complete Membership Payment At The Club Desk To Activate This Pass.'
            : isBlocked
              ? 'This Membership Pass Is Currently Inactive. Please See Management.'
              : null,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/public/member-pass.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
