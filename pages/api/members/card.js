// @ts-check
/**
 * Commander Member Card API
 * GET: Returns member data needed for card generation (client-side rendering)
 */
import { getMemberCardQrPayload } from '../../../src/lib/commander/memberCardQr';
import { qrImageUrl } from '../../../src/lib/commander/qrSymbol';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { memberRowFor } from '../../../src/lib/commander/memberPrivacy';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveEffectiveMemberPhoto } from '../../../src/lib/commander/clubAccountLink';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/card');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const rawMemberId = typeof req.query?.memberId === 'string'
      ? req.query.memberId.trim()
      : String(req.query?.memberId || '').trim();
    if (!rawMemberId || !UUID_RE.test(rawMemberId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Member ID Is Required' },
      });
    }

    const sb = getSupabase();
    const { data: member, error } = await sb
      .from('commander_members')
      .select('*, venue:poker_venues(id, name, city, state)')
      .eq('id', rawMemberId)
      .maybeSingle();

    if (error) {
      console.warn('[members/card] member lookup error:', error.message || error);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }
    if (!member) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    // Venue ownership: staff may only print cards for their own venue.
    if (denyCrossVenue(res, _authResult, member, 'Member')) {
      return;
    }

    // Strictly encode qr_code or member_number -- NEVER fall back to raw member.id UUID
    const qrValue = getMemberCardQrPayload(member);
    if (!qrValue) {
      return res.status(400).json({
        success: false,
        error: 'Member Has No QR Code Or Member Number Assigned',
      });
    }
    const qrCodeUrl = qrImageUrl(qrValue);

    let linkedAvatarUrl = null;
    if (member.user_id) {
      const { data: profile, error: profileErr } = await sb
        .from('profiles')
        .select('avatar_url')
        .eq('id', member.user_id)
        .maybeSingle();
      if (profileErr) {
        console.warn('[members/card] profile avatar lookup warning:', profileErr.message || profileErr);
      } else {
        linkedAvatarUrl = profile?.avatar_url || null;
      }
    }

    const sanitizedMember = memberRowFor(_authResult, member);
    const effectivePhotoUrl = resolveEffectiveMemberPhoto(linkedAvatarUrl, sanitizedMember?.photo_url);

    let memberCardTheme = 'light';
    let memberCardDensity = 'crisp';
    let memberCardDefaultCopies = 1;
    let memberCardAutoPrintOnEnroll = true;
    try {
      const { data: venueSettings, error: venueSettingsErr } = await sb
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', member.venue_id)
        .maybeSingle();
      if (venueSettingsErr) {
        console.warn('[members/card] venue theme lookup warning:', venueSettingsErr.message || 'unknown');
      } else {
        const tc = venueSettings?.desk_customization?.tc_config || {};
        const rawTheme = String(tc.member_card_theme ?? venueSettings?.desk_customization?.member_card_theme ?? '').trim().toLowerCase();
        if (rawTheme === 'dark' || rawTheme === 'by_tier') {
          memberCardTheme = rawTheme;
        }
        const rawDensity = String(tc.member_card_density ?? '').trim().toLowerCase();
        if (rawDensity === 'normal' || rawDensity === 'bold') {
          memberCardDensity = rawDensity;
        }
        if (Number(tc.member_card_default_copies) === 2) {
          memberCardDefaultCopies = 2;
        }
        if (tc.member_card_auto_print_on_enroll === false) {
          memberCardAutoPrintOnEnroll = false;
        }
      }
    } catch (/** @type {any} */ _settingsErr) {
      console.warn('[members/card] venue theme lookup warning:', _settingsErr?.message || 'unknown');
    }

    return res.status(200).json({
      success: true,
      data: {
        // 2026-12-10 route audit (CMD-D): the whole row went to any staff
        // session, identity documents and home address included. The card
        // prints none of them; same rule as the member list and detail.
        member: {
          ...sanitizedMember,
          ...(member.qr_code !== undefined ? { qr_code: member.qr_code } : {}),
          effective_photo_url: effectivePhotoUrl,
        },
        qrCodeUrl,
        member_card_theme: memberCardTheme,
        member_card_density: memberCardDensity,
        member_card_default_copies: memberCardDefaultCopies,
        member_card_auto_print_on_enroll: memberCardAutoPrintOnEnroll,
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
