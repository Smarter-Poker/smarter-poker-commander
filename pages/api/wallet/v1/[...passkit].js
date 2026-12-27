/**
 * Official Apple PassKit Web Service Callback Endpoints (Phase 3 - Item #2)
 * Route: /api/wallet/v1/[...passkit] (Reached by iOS Wallet via /api/commander/wallet/v1/...)
 *
 * Implements Apple PassKit Web Service Reference v1:
 *  - POST   /v1/devices/:deviceLibraryId/registrations/:passTypeId/:serialNumber
 *  - DELETE /v1/devices/:deviceLibraryId/registrations/:passTypeId/:serialNumber
 *  - GET    /v1/devices/:deviceLibraryId/registrations/:passTypeId?passesUpdatedSince=<iso>
 *  - GET    /v1/passes/:passTypeId/:serialNumber
 *  - POST   /v1/log
 *
 * Security:
 *  - Device registration, unregistration, and latest-pass download authenticate strictly via
 *    constant-time SHA-256 `Authorization: ApplePass <token>` comparison against stored
 *    `commander_wallet_pass_registrations.auth_token_hash` or deterministic HMAC secret.
 *  - Banned, suspended, self-excluded, expired, or rotated (`card_version`) passes are refused.
 */
// Auth: PUBLIC_PASSKIT - verified via constant-time `Authorization: ApplePass <token>` SHA-256 hash.
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { getMemberCardQrPayload } from '../../../../src/lib/commander/memberCardQr';
import { isLawfullyErasedMember } from '../../../../src/lib/commander/erasedMember';
import {
  getAppleWalletConfig,
  buildApplePkpassBuffer,
  deriveWalletPassAuthToken,
} from '../../../../src/lib/commander/nativeWalletPass';
import {
  matchApplePassKitRoute,
  parseWalletPassSerialNumber,
  resolveWalletPassAuthSecret,
  sanitizePassKitLogEntries,
  verifyApplePassRequestAuth,
} from '../../../../src/lib/commander/walletLivePush';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('wallet/v1/passkit');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function readAuthHeader(req) {
  const raw = req.headers?.authorization || req.headers?.Authorization || '';
  return Array.isArray(raw) ? raw[0] : String(raw);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    const isWrite = req.method === 'POST' || req.method === 'DELETE';
    if (!applyRateLimit(req, res, isWrite ? LIMITS.write : LIMITS.read)) return;

    const rawSegments = req.query?.passkit;
    const matched = matchApplePassKitRoute(rawSegments);
    if (!matched) {
      return res.status(404).json({ success: false, error: 'PassKit Endpoint Not Found' });
    }

    // 1. POST /v1/log (diagnostic sink - no token required per PassKit spec, strictly sanitized)
    if (matched.kind === 'log') {
      if (req.method !== 'POST') {
        res.setHeader('Allow', ['POST']);
        return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }
      const logs = sanitizePassKitLogEntries(req.body?.logs);
      if (logs.length > 0) {
        console.warn('[PassKit Device Diagnostic]', logs.length, 'entries received');
      }
      return res.status(200).json({ success: true, received: logs.length });
    }

    const supabase = getSupabase();
    const authSecret = resolveWalletPassAuthSecret();

    // 2. POST / DELETE /v1/devices/:deviceLibraryId/registrations/:passTypeId/:serialNumber
    if (matched.kind === 'device_registration') {
      if (req.method !== 'POST' && req.method !== 'DELETE') {
        res.setHeader('Allow', ['POST', 'DELETE']);
        return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      const parsedSerial = parseWalletPassSerialNumber(matched.serialNumber);
      if (!parsedSerial) {
        return res.status(401).json({ success: false, error: 'Unauthorized Pass Serial' });
      }

      const { data: existingReg, error: regLookupErr } = await supabase
        .from('commander_wallet_pass_registrations')
        .select('id, auth_token_hash, push_token')
        .eq('platform', 'apple')
        .eq('device_library_identifier', matched.deviceLibraryIdentifier)
        .eq('pass_type_identifier', matched.passTypeIdentifier)
        .eq('serial_number', parsedSerial.serialNumber)
        .maybeSingle();

      if (regLookupErr) {
        return res.status(500).json({ success: false, error: 'Registration Lookup Failed' });
      }

      const authCheck = verifyApplePassRequestAuth({
        authorizationHeader: readAuthHeader(req),
        storedAuthTokenHash: existingReg?.auth_token_hash || null,
        memberId: parsedSerial.memberId,
        secret: authSecret,
      });

      if (!authCheck.ok) {
        return res.status(401).json({ success: false, error: 'Invalid ApplePass Authorization Token' });
      }

      if (req.method === 'DELETE') {
        if (existingReg?.id) {
          const { error: delErr } = await supabase
            .from('commander_wallet_pass_registrations')
            .delete()
            .eq('id', existingReg.id);
          if (delErr) {
            return res.status(500).json({ success: false, error: 'Could Not Unregister Device' });
          }
        }
        return res.status(200).json({ success: true, unregistered: true });
      }

      // POST register
      const pushToken = String(req.body?.pushToken || '').trim();
      if (!pushToken || pushToken.length < 8 || pushToken.length > 512) {
        return res.status(400).json({ success: false, error: 'Valid APNs pushToken Is Required' });
      }

      // Verify member exists at venue and is active on this card_version
      const { data: member, error: memErr } = await supabase
        .from('commander_members')
        .select('id, venue_id, membership_status, card_version, notes')
        .eq('venue_id', parsedSerial.venueId)
        .eq('id', parsedSerial.memberId)
        .maybeSingle();

      if (memErr || !member) {
        return res.status(401).json({ success: false, error: 'Pass Member Not Active' });
      }
      const activeVersion = Math.max(1, Number(member.card_version) || 1);
      if (
        activeVersion !== parsedSerial.cardVersion ||
        ['banned', 'self_excluded', 'suspended'].includes(String(member.membership_status || '').toLowerCase()) ||
        isLawfullyErasedMember(member)
      ) {
        return res.status(401).json({ success: false, error: 'Pass Revoked Or Inactive' });
      }

      const nowIso = new Date().toISOString();
      if (existingReg?.id) {
        const { error: updErr } = await supabase
          .from('commander_wallet_pass_registrations')
          .update({
            push_token: pushToken,
            auth_token_hash: authCheck.tokenHash,
            updated_at: nowIso,
          })
          .eq('id', existingReg.id);
        if (updErr) {
          return res.status(500).json({ success: false, error: 'Could Not Update Device Registration' });
        }
        return res.status(200).json({ success: true, registered: true, created: false });
      }

      const { error: insErr } = await supabase
        .from('commander_wallet_pass_registrations')
        .insert({
          venue_id: parsedSerial.venueId,
          member_id: parsedSerial.memberId,
          platform: 'apple',
          device_library_identifier: matched.deviceLibraryIdentifier.slice(0, 128),
          pass_type_identifier: matched.passTypeIdentifier.slice(0, 128),
          serial_number: parsedSerial.serialNumber,
          push_token: pushToken,
          auth_token_hash: authCheck.tokenHash,
          updated_at: nowIso,
        });

      if (insErr) {
        return res.status(500).json({ success: false, error: 'Could Not Register Pass Device' });
      }

      return res.status(201).json({ success: true, registered: true, created: true });
    }

    // 3. GET /v1/devices/:deviceLibraryId/registrations/:passTypeId?passesUpdatedSince=<tag>
    if (matched.kind === 'list_registrations') {
      if (req.method !== 'GET') {
        res.setHeader('Allow', ['GET']);
        return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      const { data: regs, error: listErr } = await supabase
        .from('commander_wallet_pass_registrations')
        .select('serial_number, updated_at, last_pushed_at')
        .eq('platform', 'apple')
        .eq('device_library_identifier', matched.deviceLibraryIdentifier)
        .eq('pass_type_identifier', matched.passTypeIdentifier)
        .limit(100);

      if (listErr) {
        return res.status(500).json({ success: false, error: 'Could Not List Device Registrations' });
      }

      const sinceRaw = Array.isArray(req.query?.passesUpdatedSince)
        ? req.query.passesUpdatedSince[0]
        : req.query?.passesUpdatedSince;
      const sinceMs = sinceRaw ? Date.parse(String(sinceRaw)) : NaN;

      let latestMs = 0;
      const serialNumbers = [];

      for (const r of regs || []) {
        const pushMs = r.last_pushed_at ? Date.parse(r.last_pushed_at) : NaN;
        const updMs = r.updated_at ? Date.parse(r.updated_at) : NaN;
        const rowMs = Math.max(Number.isFinite(pushMs) ? pushMs : 0, Number.isFinite(updMs) ? updMs : 0);
        if (Number.isFinite(sinceMs) && rowMs <= sinceMs) {
          continue;
        }
        serialNumbers.push(r.serial_number);
        if (rowMs > latestMs) latestMs = rowMs;
      }

      if (serialNumbers.length === 0) {
        return res.status(204).end();
      }

      return res.status(200).json({
        lastUpdated: new Date(latestMs || Date.now()).toISOString(),
        serialNumbers,
      });
    }

    // 4. GET /v1/passes/:passTypeId/:serialNumber
    if (matched.kind === 'get_pass') {
      if (req.method !== 'GET') {
        res.setHeader('Allow', ['GET']);
        return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      const parsedSerial = parseWalletPassSerialNumber(matched.serialNumber);
      if (!parsedSerial) {
        return res.status(401).json({ success: false, error: 'Unauthorized Pass Serial' });
      }

      const { data: regRow, error: regRowErr } = await supabase
        .from('commander_wallet_pass_registrations')
        .select('auth_token_hash, updated_at, last_pushed_at')
        .eq('platform', 'apple')
        .eq('pass_type_identifier', matched.passTypeIdentifier)
        .eq('serial_number', parsedSerial.serialNumber)
        .limit(1)
        .maybeSingle();
      if (regRowErr) {
        return res.status(500).json({ success: false, error: 'Could Not Verify Pass Device Registration' });
      }

      const authCheck = verifyApplePassRequestAuth({
        authorizationHeader: readAuthHeader(req),
        storedAuthTokenHash: regRow?.auth_token_hash || null,
        memberId: parsedSerial.memberId,
        secret: authSecret,
      });

      if (!authCheck.ok) {
        return res.status(401).json({ success: false, error: 'Invalid ApplePass Authorization Token' });
      }

      if (!getAppleWalletConfig()) {
        return res.status(503).json({
          success: false,
          code: 'WALLET_SIGNING_NOT_CONFIGURED',
          error: 'Apple Wallet Signing Is Not Configured',
        });
      }

      const [memRes, venueRes, exclRes] = await Promise.all([
        supabase
          .from('commander_members')
          .select('id, venue_id, first_name, last_name, member_number, qr_code, membership_tier, membership_status, comp_balance, time_balance_minutes, card_version, notes, updated_at')
          .eq('venue_id', parsedSerial.venueId)
          .eq('id', parsedSerial.memberId)
          .maybeSingle(),
        supabase
          .from('poker_venues')
          .select('id, name, latitude, longitude, lat, lng')
          .eq('id', parsedSerial.venueId)
          .maybeSingle(),
        supabase
          .from('commander_self_exclusions')
          .select('id')
          .eq('venue_id', parsedSerial.venueId)
          .eq('member_id', parsedSerial.memberId)
          .is('lifted_at', null)
          .limit(1),
      ]);

      const member = memRes.data;
      if (memRes.error || !member) {
        return res.status(404).json({ success: false, error: 'Pass Not Found' });
      }

      const currentCardVersion = Math.max(1, Number(member.card_version) || 1);
      const statusLower = String(member.membership_status || 'active').toLowerCase();
      const hasOpenExclusion = Array.isArray(exclRes.data) && exclRes.data.length > 0;

      if (
        currentCardVersion !== parsedSerial.cardVersion ||
        ['banned', 'self_excluded', 'suspended'].includes(statusLower) ||
        hasOpenExclusion ||
        isLawfullyErasedMember(member)
      ) {
        return res.status(401).json({ success: false, error: 'Pass Is Inactive Or Revoked' });
      }

      const staticQr = getMemberCardQrPayload(member);
      if (!staticQr) {
        return res.status(409).json({ success: false, error: 'Member Has No Static Card QR' });
      }

      const venue = venueRes.data;
      const venueName = venue?.name || 'Club Commander';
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
        : authCheck.token;

      const venueLocation = venue && (venue.latitude != null || venue.lat != null)
        ? {
            latitude: venue.latitude ?? venue.lat,
            longitude: venue.longitude ?? venue.lng,
            relevantText: `Welcome To ${venueName} - Tap Pass For Fast Check-In`,
          }
        : null;

      const cardFace = {
        id: member.id,
        venue_id: member.venue_id,
        first_name: member.first_name || '',
        last_name: member.last_name || '',
        member_number: member.member_number || '',
        membership_tier: member.membership_tier || 'standard',
        qr_code: staticQr,
        card_version: currentCardVersion,
        comp_balance: Number(member.comp_balance) || 0,
        time_balance_minutes: Number(member.time_balance_minutes) || 0,
      };

      const pkpass = buildApplePkpassBuffer({
        member: cardFace,
        venueName,
        qrPayload: staticQr,
        webServiceUrl,
        authenticationToken,
        venueLocation,
      });

      const lastModDate = new Date(
        regRow?.last_pushed_at || member.updated_at || regRow?.updated_at || Date.now()
      );
      res.setHeader('Content-Type', 'application/vnd.apple.pkpass');
      res.setHeader('Last-Modified', lastModDate.toUTCString());
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.status(200).send(pkpass);
    }

    return res.status(404).json({ success: false, error: 'PassKit Route Not Supported' });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'PassKit Service Error' });
    }
  }
}
