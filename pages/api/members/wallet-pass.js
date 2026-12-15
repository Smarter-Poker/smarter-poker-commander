/**
 * Digital Member Pass Generator API (Apple / Google Wallet Ready)
 * GET / POST /api/commander/members/wallet-pass?memberId=<id>
 *
 * Returns a tamper-evident signed Digital Member Pass URL (`/commander/pass/<token>`)
 * plus structured Apple PassKit / Google Wallet pass JSON encoding the exact
 * club-scoped QR payload (`qr_code` or `member_number`) and club sticker theme.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { getMemberCardQrPayload } from '../../../src/lib/commander/memberCardQr';
import {
  createMemberPassToken,
  buildMemberPassUrl,
  buildMemberDigitalPassUrl,
} from '../../../src/lib/commander/memberPassToken';
import { checkMemberScanEligibility } from '../../../src/lib/commander/memberQrLookup';
import { checkRgSuppression } from '../../../src/lib/commander/rgSuppression';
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
    const key = requireServiceRoleKey('members/wallet-pass');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    const rateBucket = req.method === 'POST' ? LIMITS.write : LIMITS.read;
    if (!applyRateLimit(req, res, rateBucket)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Digital Member Pass')) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET' && req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const memberId = String(
      (req.method === 'POST' ? req.body?.member_id || req.body?.memberId : null) ||
      req.query?.memberId ||
      req.query?.member_id ||
      ''
    ).trim();

    if (!memberId || memberId.length > 128) {
      return res.status(400).json({ success: false, error: 'Valid Member ID Is Required' });
    }

    const sb = getSupabase();
    let { data: member, error } = await sb
      .from('commander_members')
      .select('id, user_id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, membership_expires, qr_code, card_version, notes, venue:poker_venues(id, name)')
      .eq('id', memberId)
      .maybeSingle();

    if (error && String(error.code || '') === '42703') {
      const retry = await sb
        .from('commander_members')
        .select('id, user_id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, membership_expires, qr_code, notes, venue:poker_venues(id, name)')
        .eq('id', memberId)
        .maybeSingle();
      member = retry.data;
      error = retry.error;
    }

    if (error) {
      if (String(error.code || '') === '22P02') {
        return res.status(400).json({ success: false, error: 'Valid Member ID Is Required' });
      }
      console.warn('[members/wallet-pass] member lookup failed:', error.message || error);
      return res.status(500).json({ success: false, error: 'Failed To Load Member Record' });
    }
    if (!member) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    if (denyCrossVenue(res, staff, member, 'Member')) return;

    if (isLawfullyErasedMember(member)) {
      return res.status(409).json({
        success: false,
        code: 'ALREADY_ERASED',
        error: 'Cannot Generate Digital Pass For A Lawfully Erased Member Record',
      });
    }

    const elig = await checkMemberScanEligibility(sb, { member, venueId: member.venue_id });
    if (!elig.ok && elig.code !== 'MEMBERSHIP_PAYMENT_REQUIRED') {
      return res.status(elig.status).json({
        success: false,
        code: elig.code,
        error: elig.error,
      });
    }

    const qrPayload = getMemberCardQrPayload(member);
    if (!qrPayload) {
      return res.status(400).json({ success: false, error: 'Member Has No Scannable QR Code Or Member Number' });
    }

    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', member.venue_id)
      .maybeSingle();
    if (settingsErr) {
      console.warn('[members/wallet-pass] settings lookup warning:', settingsErr.message || settingsErr);
    }

    const tc = settingsRow?.desk_customization?.tc_config || {};
    const themePref = tc.member_card_theme || settingsRow?.desk_customization?.member_card_theme || 'light';
    const effectiveTheme = resolveEffectiveCardTheme(member, themePref);
    const cardVersion = Math.max(1, Number(member.card_version) || 1);

    const token = createMemberPassToken({
      memberId: member.id,
      venueId: member.venue_id,
      cardVersion,
    });
    if (!token) {
      return res.status(503).json({ success: false, error: 'Digital Pass Signing Is Unavailable' });
    }

    const origin =
      process.env.COMMANDER_PUBLIC_ORIGIN ||
      process.env.NEXT_PUBLIC_COMMANDER_ORIGIN ||
      process.env.NEXT_PUBLIC_COMMANDER_URL ||
      'https://commander.smarter.poker';
    const passPath = buildMemberPassUrl(token);
    const passUrl = buildMemberDigitalPassUrl({ id: member.id, venue_id: member.venue_id, card_version: cardVersion }, origin)
      || buildMemberPassUrl(token, origin);
    const venueName = member.venue?.name || 'Club Commander';
    const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
    const tierLabel = String(member.membership_tier || 'Member').replace(/_/g, ' ').toUpperCase();
    const rewardsUrl = `${origin}/commander/rewards/${member.venue_id}`;

    // Phase 6: Enrich Apple/Google Wallet pass with earned tier, spendable points,
    // membership expiry, and RG-guarded venue geolocation (never push geo-fenced
    // lock-screen nudges to self-excluded or limit-hit members).
    let earned = null;
    let spendable = null;
    let rgSuppressed = true;
    let venueCoords = null;
    try {
      const [evRes, spRes, rgRes, coordRes] = await Promise.all([
        typeof sb.rpc === 'function'
          ? sb.rpc('commander_member_play_rewards', { p_venue: Number(member.venue_id), p_member: member.id })
          : Promise.resolve({ data: null }),
        typeof sb.rpc === 'function'
          ? sb.rpc('commander_reward_spendable', { p_venue: Number(member.venue_id), p_member: member.id })
          : Promise.resolve({ data: null }),
        checkRgSuppression(sb, { venueId: Number(member.venue_id), memberId: member.id, member }).catch(() => ({ suppressed: true })),
        sb.from('poker_venues').select('latitude, longitude').eq('id', member.venue_id).maybeSingle(),
      ]);
      const evRow = Array.isArray(evRes?.data) ? evRes.data[0] : evRes?.data;
      if (evRow && evRow.configured && evRow.enabled) {
        earned = evRow;
        spendable = Number(spRes?.data?.spendable ?? evRow.points ?? 0);
      }
      rgSuppressed = Boolean(rgRes?.suppressed);
      const lat = Number(coordRes?.data?.latitude);
      const lng = Number(coordRes?.data?.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
        venueCoords = { latitude: lat, longitude: lng };
      }
    } catch { /* non-fatal on legacy mocks */ }

    const secondaryFields = [
      { key: 'tier', label: 'PLAN', value: tierLabel },
      { key: 'number', label: 'MEMBER ID', value: member.member_number || qrPayload },
    ];
    if (earned) {
      secondaryFields.push({ key: 'earned_tier', label: 'EARNED TIER', value: String(earned.tier_label || earned.tier || 'Standard').toUpperCase() });
    }
    const auxiliaryFields = [];
    if (earned) {
      auxiliaryFields.push({ key: 'points', label: 'POINTS', value: String(Number(earned.points || 0)) });
      auxiliaryFields.push({ key: 'spendable', label: 'SPENDABLE', value: String(spendable ?? 0) });
    }
    if (member.membership_expires) {
      auxiliaryFields.push({ key: 'expires', label: 'EXPIRES', value: String(member.membership_expires).slice(0, 10) });
    }
    const backFields = [
      { key: 'rewards_link', label: 'CHECK MY REWARDS', value: rewardsUrl },
    ];
    if (earned?.tier_perk) {
      backFields.push({ key: 'tier_perk', label: 'TIER PERKS', value: String(earned.tier_perk) });
    }

    const walletPayload = {
      formatVersion: 1,
      organizationName: venueName,
      description: `${venueName} Digital Member Pass`,
      serialNumber: `${member.venue_id}-${member.id}-v${cardVersion}`,
      backgroundColor: effectiveTheme === 'dark' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)',
      foregroundColor: effectiveTheme === 'dark' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)',
      labelColor: effectiveTheme === 'dark' ? 'rgb(209, 213, 219)' : 'rgb(55, 65, 81)',
      ...(earned?.tier_color ? { accentColor: earned.tier_color } : {}),
      ...(!rgSuppressed && venueCoords
        ? { locations: [{ latitude: venueCoords.latitude, longitude: venueCoords.longitude, relevantText: `Welcome To ${venueName}` }] }
        : {}),
      barcode: {
        format: 'PKBarcodeFormatQR',
        message: qrPayload,
        messageEncoding: 'iso-8859-1',
        altText: member.member_number || qrPayload,
      },
      generic: {
        primaryFields: [{ key: 'member', label: 'MEMBER', value: fullName }],
        secondaryFields,
        ...(auxiliaryFields.length > 0 ? { auxiliaryFields } : {}),
        backFields,
      },
    };

    return res.status(200).json({
      success: true,
      data: {
        pass_token: token,
        pass_path: passPath,
        pass_url: passUrl,
        card_theme: effectiveTheme,
        card_theme_pref: themePref,
        card_version: cardVersion,
        wallet_payload: walletPayload,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/members/wallet-pass.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
