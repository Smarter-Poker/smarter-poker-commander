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
import { getMemberCardQrPayload } from '../../../src/lib/commander/memberCardQr';
import { lookupPublicMemberPass, readPassTokenParam } from '../../../src/lib/commander/publicMemberPassLookup';
import { getWalletCapabilities } from '../../../src/lib/commander/nativeWalletPass';
import { mintMobilePassToken } from '../../../src/lib/commander/mobilePassToken';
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

    const lookup = await lookupPublicMemberPass(getSupabase(), readPassTokenParam(req.query), { logTag: 'public/member-pass' });
    if (!lookup.ok) {
      return res.status(lookup.httpStatus).json(lookup.body);
    }
    const { member, venueName, fullName, liveVersion, isReplaced, isBlocked, resolvedStatus, themePref } = lookup;
    const effectiveTheme = resolveEffectiveCardTheme(member, themePref);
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
    const passIsValid = !isReplaced && !isBlocked && Boolean(qrPayload);
    // Native wallet buttons are offered only for a live pass AND only for a
    // provider whose signing credentials are configured (fail closed).
    const walletCaps = passIsValid && staticQrPayload ? getWalletCapabilities() : { appleConfigured: false, googleConfigured: false };

    // Phase 6: Enrich digital pass with earned tier, spendable points, expiry, and rewards URL.
    let earnedRewards = null;
    try {
      if (passIsValid && member?.id && member?.venue_id) {
        const sb = getSupabase();
        const { data: ev, error: evErr } = await sb.rpc('commander_member_play_rewards', { p_venue: Number(member.venue_id), p_member: member.id });
        if (evErr) console.warn('[public/member-pass] rewards warning:', evErr.message || evErr);
        const row = Array.isArray(ev) ? ev[0] : ev;
        if (!evErr && row && row.configured && row.enabled) {
          const { data: sp, error: spErr } = await sb.rpc('commander_reward_spendable', { p_venue: Number(member.venue_id), p_member: member.id });
          if (spErr) console.warn('[public/member-pass] spendable warning:', spErr.message || spErr);
          earnedRewards = {
            program_name: row.program_name || 'Earned Venue Rewards',
            tier: row.tier || 'Standard',
            tier_label: row.tier_label || row.tier || 'Standard',
            tier_color: row.tier_color || '#1054AE',
            tier_perk: row.tier_perk || '',
            points: Number(row.points || 0),
            spendable_points: Number(sp?.spendable ?? row.points ?? 0),
            next_tier_label: row.next_tier_label || null,
            points_to_next: Number(row.points_to_next || 0),
            days_left_in_season: row.days_left_in_season ?? null,
          };
        }
      }
    } catch { /* non-fatal on legacy mocks */ }

    return res.status(200).json({
      success: true,
      data: {
        status: resolvedStatus,
        valid: passIsValid,
        venue_id: Number(member.venue_id) || null,
        venue_name: venueName,
        member_name: fullName,
        member_number: member.member_number || '',
        membership_tier: member.membership_tier || 'standard',
        membership_expires: member.membership_expires || null,
        earned_rewards: earnedRewards,
        rewards_url: member.venue_id ? `https://commander.smarter.poker/commander/rewards/${member.venue_id}` : null,
        card_version: liveVersion,
        card_theme: effectiveTheme,
        qr_code: qrPayload,
        rotating: Boolean(mobilePassQr),
        refresh_after_seconds: mobilePassQr ? 45 : null,
        wallet: {
          apple: Boolean(walletCaps.appleConfigured),
          google: Boolean(walletCaps.googleConfigured),
        },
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
