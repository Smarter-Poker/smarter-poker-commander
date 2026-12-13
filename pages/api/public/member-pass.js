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
import { resolveEffectiveCardTheme } from '@smarter-poker/commander-shared/components/commander/members/MemberCard';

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
      return res.status(400).json({ success: false, code: 'INVALID_PASS_TOKEN', error: verified.error || 'Invalid Pass Token' });
    }

    const sb = getSupabase();
    let { data: member, error } = await sb
      .from('commander_members')
      .select('id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, qr_code, card_version, venue:poker_venues(id, name)')
      .eq('id', verified.memberId)
      .eq('venue_id', verified.venueId)
      .maybeSingle();

    if (error && String(error.code || '') === '42703') {
      const retry = await sb
        .from('commander_members')
        .select('id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, qr_code, venue:poker_venues(id, name)')
        .eq('id', verified.memberId)
        .eq('venue_id', verified.venueId)
        .maybeSingle();
      member = retry.data;
      error = retry.error;
    }

    if (error || !member) {
      return res.status(404).json({ success: false, code: 'PASS_NOT_FOUND', error: 'Member Pass Not Found' });
    }

    const liveVersion = Math.max(1, Number(member.card_version) || 1);
    const liveStatus = String(member.membership_status || 'active').trim().toLowerCase();
    const isReplaced = liveVersion !== verified.cardVersion;
    const isBlocked = liveStatus === 'banned' || liveStatus === 'suspended' || liveStatus === 'self_excluded';

    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', member.venue_id)
      .maybeSingle();
    if (settingsErr) {
      console.warn('[public/member-pass] settings lookup warning:', settingsErr.message || settingsErr);
    }

    const themePref = settingsRow?.desk_customization?.tc_config?.member_card_theme || 'light';
    const effectiveTheme = resolveEffectiveCardTheme(member, themePref);
    const venueName = member.venue?.name || 'Club Commander';
    const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
    const qrPayload = (!isReplaced && !isBlocked) ? getMemberCardQrPayload(member) : '';

    return res.status(200).json({
      success: true,
      data: {
        status: isReplaced ? 'replaced' : (isBlocked ? liveStatus : 'active'),
        valid: !isReplaced && !isBlocked && Boolean(qrPayload),
        venue_name: venueName,
        member_name: fullName,
        member_number: member.member_number || '',
        membership_tier: member.membership_tier || 'standard',
        card_version: liveVersion,
        card_theme: effectiveTheme,
        qr_code: qrPayload,
        message: isReplaced
          ? 'This Digital Pass Was Replaced. Please Request Your New Pass At The Club Desk.'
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
