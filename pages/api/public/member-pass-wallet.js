/**
 * Public Native Wallet Member Pass API
 * GET /api/public/member-pass-wallet?token=<signed_pass_token>&provider=apple|google
 * (Reached by players via /api/commander/public/member-pass-wallet)
 *
 * provider=apple  -> a signed Apple Wallet `.pkpass` download
 *                    (application/vnd.apple.pkpass).
 * provider=google -> 302 redirect to the Google Wallet "Save" link carrying an
 *                    RS256-signed `savetowallet` JWT.
 *
 * Fails closed:
 *  - 503 WALLET_SIGNING_NOT_CONFIGURED when that provider's signing credentials
 *    are not set (checked before any database read, so the endpoint is not a
 *    token oracle while wallet signing is off).
 *  - The pass token is verified by the same shared lookup as the web pass
 *    (`lookupPublicMemberPass`): bad signature, rotated card_version, erased,
 *    banned, suspended, self-excluded or unpaid members never get a pass.
 *  - The wallet pass carries only the static card QR, display name, club name,
 *    tier and member number. Never email, phone, DOB, address or ID numbers.
 */
// Auth: PUBLIC - tamper-evident HMAC-signed digital member pass token (card-face fields only, zero contact/ID PII).
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { getMemberCardQrPayload } from '../../../src/lib/commander/memberCardQr';
import { createMemberPassToken } from '../../../src/lib/commander/memberPassToken';
import { lookupPublicMemberPass, readPassTokenParam } from '../../../src/lib/commander/publicMemberPassLookup';
import {
  getAppleWalletConfig,
  getGoogleWalletConfig,
  buildApplePkpassBuffer,
  buildGoogleWalletSaveUrl,
  deriveWalletPassAuthToken,
} from '../../../src/lib/commander/nativeWalletPass';
import { resolveWalletPassAuthSecret } from '../../../src/lib/commander/walletLivePush';
import { resolveEffectiveCardTheme } from '@smarter-poker/commander-shared/components/commander/members/MemberCard';

const PROVIDERS = new Set(['apple', 'google']);
const DEFAULT_GEOFENCE_RADIUS_METERS = 250;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/member-pass-wallet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function safeFileStem(text) {
  const stem = String(text || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return stem || 'member-pass';
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'no-store, max-age=0');

    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const rawProbe = Array.isArray(req.query?.probe) ? req.query.probe[0] : req.query?.probe;
    const isProbe = String(rawProbe || '').trim() === '1' || String(rawProbe || '').trim().toLowerCase() === 'true';

    if (isProbe) {
      if (!applyRateLimit(req, res, LIMITS.read)) return;

      const appleConfigured = Boolean(getAppleWalletConfig());
      const googleConfigured = Boolean(getGoogleWalletConfig());
      const liveUpdatesSupported = Boolean(appleConfigured && resolveWalletPassAuthSecret());

      let geofenceEnabled = false;
      const probeVenueId = Number(Array.isArray(req.query?.venue_id) ? req.query.venue_id[0] : req.query?.venue_id);
      if (Number.isInteger(probeVenueId) && probeVenueId > 0) {
        const sb = getSupabase();
        const { data: venueGeo, error: geoErr } = await sb
          .from('poker_venues')
          .select('id, latitude, longitude')
          .eq('id', probeVenueId)
          .maybeSingle();
        if (geoErr) {
          console.warn('[public/member-pass-wallet] probe venue geo lookup warning:', geoErr.message || geoErr);
        }
        if (
          venueGeo
          && venueGeo.latitude != null
          && venueGeo.longitude != null
          && Number.isFinite(Number(venueGeo.latitude))
          && Number.isFinite(Number(venueGeo.longitude))
          && (Number(venueGeo.latitude) !== 0 || Number(venueGeo.longitude) !== 0)
        ) {
          geofenceEnabled = true;
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          apple_configured: appleConfigured,
          google_configured: googleConfigured,
          live_updates_supported: liveUpdatesSupported,
          geofence_enabled: geofenceEnabled,
          geofence_radius_meters: DEFAULT_GEOFENCE_RADIUS_METERS,
        },
      });
    }

    // Signing is heavier than a read; use the tighter write budget.
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const rawProvider = Array.isArray(req.query?.provider) ? req.query.provider[0] : req.query?.provider;
    const provider = String(rawProvider || '').trim().toLowerCase();
    if (!PROVIDERS.has(provider)) {
      return res.status(400).json({ success: false, code: 'INVALID_WALLET_PROVIDER', error: 'Choose Apple Or Google Wallet' });
    }

    const configured = provider === 'apple' ? Boolean(getAppleWalletConfig()) : Boolean(getGoogleWalletConfig());
    if (!configured) {
      return res.status(503).json({
        success: false,
        code: 'WALLET_SIGNING_NOT_CONFIGURED',
        provider,
        error: provider === 'apple'
          ? 'Apple Wallet Passes Are Not Available Yet. Use The Digital Member Pass Page.'
          : 'Google Wallet Passes Are Not Available Yet. Use The Digital Member Pass Page.',
      });
    }

    const sb = getSupabase();
    let passToken = readPassTokenParam(req.query);
    const hasBearerHeader = /^bearer\s+\S+/i.test(String(req.headers?.authorization || '').trim());

    if (!passToken && hasBearerHeader) {
      const user = await guardUser(req, res);
      if (!user?.id) return;

      const rawVenueId = Array.isArray(req.query?.venue_id) ? req.query.venue_id[0] : req.query?.venue_id;
      const venueId = Number(rawVenueId);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          code: 'VENUE_ID_REQUIRED',
          error: 'Valid Venue ID Is Required For Authenticated Wallet Pass',
        });
      }

      const { data: bearerMember, error: bearerErr } = await sb
        .from('commander_members')
        .select('id, venue_id, card_version, membership_status')
        .eq('venue_id', venueId)
        .eq('user_id', user.id)
        .maybeSingle();

      if (bearerErr) {
        return res.status(503).json({
          success: false,
          code: 'PASS_LOOKUP_UNAVAILABLE',
          error: 'Unable To Verify Member Pass Right Now',
        });
      }
      if (!bearerMember) {
        return res.status(404).json({
          success: false,
          code: 'PASS_NOT_FOUND',
          error: 'No Club Membership Found For Your Account At This Venue',
        });
      }

      passToken = createMemberPassToken({
        memberId: bearerMember.id,
        venueId: bearerMember.venue_id,
        cardVersion: Math.max(1, Number(bearerMember.card_version) || 1),
      }) || '';
    }

    const lookup = await lookupPublicMemberPass(sb, passToken, { logTag: 'public/member-pass-wallet' });
    if (!lookup.ok) {
      return res.status(lookup.httpStatus).json(lookup.body);
    }
    const { member, venueName, isReplaced, isBlocked, resolvedStatus, themePref } = lookup;

    if (isReplaced || isBlocked) {
      return res.status(409).json({
        success: false,
        code: isReplaced ? 'PASS_REPLACED' : 'PASS_INACTIVE',
        status: resolvedStatus,
        error: isReplaced
          ? 'This Digital Pass Was Replaced. Please Request Your New Pass At The Club Desk.'
          : 'This Membership Pass Is Currently Inactive. Please See Management.',
      });
    }

    const staticQr = getMemberCardQrPayload(member);
    if (!staticQr) {
      return res.status(409).json({ success: false, code: 'PASS_HAS_NO_CARD_QR', error: 'This Member Card Has No QR Code Yet. Please See The Club Desk.' });
    }

    // Load venue geofence coordinates and live comp/time balances (card-face fields only; zero PII)
    const [{ data: venueGeoRow, error: venueGeoErr }, { data: memberBalRow, error: memberBalErr }] = await Promise.all([
      sb
        .from('poker_venues')
        .select('id, latitude, longitude')
        .eq('id', member.venue_id)
        .maybeSingle(),
      sb
        .from('commander_members')
        .select('comp_balance, time_balance_minutes')
        .eq('venue_id', member.venue_id)
        .eq('id', member.id)
        .maybeSingle(),
    ]);
    if (venueGeoErr) {
      console.warn('[public/member-pass-wallet] venue geo warning:', venueGeoErr.message || venueGeoErr);
    }
    if (memberBalErr) {
      console.warn('[public/member-pass-wallet] member balance warning:', memberBalErr.message || memberBalErr);
    }

    const resolvedVenueName = venueName || 'Club Commander';

    // Only card-face fields reach the builder: no email, phone, DOB, address or ID.
    const cardFace = {
      id: member.id,
      venue_id: member.venue_id,
      first_name: member.first_name || '',
      last_name: member.last_name || '',
      member_number: member.member_number || '',
      membership_tier: member.membership_tier || 'standard',
      qr_code: staticQr,
      card_version: member.card_version,
      ...(memberBalRow?.comp_balance !== undefined ? { comp_balance: memberBalRow.comp_balance } : {}),
      ...(memberBalRow?.time_balance_minutes !== undefined ? { time_balance_minutes: memberBalRow.time_balance_minutes } : {}),
    };
    const theme = resolveEffectiveCardTheme(member, themePref) === 'dark' ? 'dark' : 'light';

    if (provider === 'apple') {
      const authSecret = resolveWalletPassAuthSecret();
      const rawWebServiceOrigin = (
        process.env.APPLE_WALLET_WEB_SERVICE_URL ||
        process.env.COMMANDER_PUBLIC_ORIGIN ||
        'https://commander.smarter.poker/api/commander/wallet'
      ).trim();
      const webServiceUrl = rawWebServiceOrigin.endsWith('/wallet')
        ? rawWebServiceOrigin
        : `${rawWebServiceOrigin.replace(/\/+$/, '')}/api/commander/wallet`;
      const authenticationToken = authSecret
        ? deriveWalletPassAuthToken(member.id, authSecret)
        : null;

      const geoSrc = venueGeoRow || lookup.venue || null;
      let venueLocation = null;
      if (geoSrc && (geoSrc.latitude != null || geoSrc.lat != null)) {
        venueLocation = {
          latitude: geoSrc.latitude ?? geoSrc.lat,
          longitude: geoSrc.longitude ?? geoSrc.lng,
          relevantText: `Welcome To ${resolvedVenueName} - Show Pass At Desk Or Table`,
          maxDistance: DEFAULT_GEOFENCE_RADIUS_METERS,
        };
      }

      const pkpass = buildApplePkpassBuffer({
        member: cardFace,
        venueName: resolvedVenueName,
        qrPayload: staticQr,
        theme,
        webServiceUrl,
        authenticationToken,
        venueLocation,
      });
      res.setHeader('Content-Type', 'application/vnd.apple.pkpass');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileStem(resolvedVenueName)}-member-pass.pkpass"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.status(200).send(pkpass);
    }

    const saveUrl = buildGoogleWalletSaveUrl({
      member: cardFace,
      venueName: resolvedVenueName,
      qrPayload: staticQr,
      theme,
    });

    const rawFormat = Array.isArray(req.query?.format) ? req.query.format[0] : req.query?.format;
    if (String(rawFormat || '').trim().toLowerCase() === 'json' || Boolean(req.headers?.authorization)) {
      return res.status(200).json({
        success: true,
        data: {
          provider: 'google',
          save_url: saveUrl,
        },
      });
    }

    res.setHeader('Location', saveUrl);
    res.status(302);
    return res.end();
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/public/member-pass-wallet.js]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, code: 'WALLET_PASS_FAILED', error: 'Could Not Build The Wallet Pass. Please Retry.' });
    }
  }
}
