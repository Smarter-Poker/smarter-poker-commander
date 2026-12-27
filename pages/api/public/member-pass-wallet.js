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
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { getMemberCardQrPayload } from '../../../src/lib/commander/memberCardQr';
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
    // Signing is heavier than a read; use the tighter write budget.
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    res.setHeader('Cache-Control', 'no-store, max-age=0');

    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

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

    const lookup = await lookupPublicMemberPass(getSupabase(), readPassTokenParam(req.query), { logTag: 'public/member-pass-wallet' });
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

      let venueLocation = null;
      if (lookup.venue && (lookup.venue.latitude != null || lookup.venue.lat != null)) {
        venueLocation = {
          latitude: lookup.venue.latitude ?? lookup.venue.lat,
          longitude: lookup.venue.longitude ?? lookup.venue.lng,
          relevantText: `Welcome To ${venueName} - Show Pass At Desk Or Table`,
        };
      }

      const pkpass = buildApplePkpassBuffer({
        member: cardFace,
        venueName,
        qrPayload: staticQr,
        theme,
        webServiceUrl,
        authenticationToken,
        venueLocation,
      });
      res.setHeader('Content-Type', 'application/vnd.apple.pkpass');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileStem(venueName)}-member-pass.pkpass"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.status(200).send(pkpass);
    }

    const saveUrl = buildGoogleWalletSaveUrl({ member: cardFace, venueName, qrPayload: staticQr, theme });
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
