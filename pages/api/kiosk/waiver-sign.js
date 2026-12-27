/**
 * Kiosk Patron Bylaws & Waiver Re-Sign API (Phase 2 — Item #3)
 * POST /api/commander/kiosk/waiver-sign
 *
 * Verifies the patron's member QR / mobile pass / ID + kiosk/staff session (or
 * the patron's own authenticated card QR), enforces active `payment_hold`
 * blocks with HTTP 403 `PAYMENT_HOLD_ACTIVE`, and stamps `signed_waiver_version`
 * and `signed_waiver_at` on `commander_members`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveFloorCaller } from '../../../src/lib/commander/deviceCredential';
import { getUser } from '../../../src/lib/commander/auth';
import {
  UUID_RE,
  parseScanPayload,
  lookupVenueMemberByScan,
  checkMemberScanEligibility,
} from '../../../src/lib/commander/memberQrLookup';
import { sanitizeRequiredWaiverVersion } from '../../../src/lib/commander/waiverVersionGate';
import { normalizePlayerLocale } from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('kiosk/waiver-sign');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const CARD_QR_RE = /^CMD-(\d{1,10})-([A-Za-z0-9]{6,64})$/i;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const sb = getSupabase();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body.accepted !== true) {
      return res.status(400).json({
        success: false,
        code: 'WAIVER_ACCEPTANCE_REQUIRED',
        error: 'You Must Review And Accept The Club Bylaws & Waiver Before Continuing',
      });
    }

    const caller = await resolveFloorCaller(req, sb);
    if (caller.kind === 'error') {
      return res.status(caller.error.status || 401).json({ success: false, error: caller.error });
    }

    const floorVenueId = caller.kind === 'staff' || caller.kind === 'device' ? Number(caller.venue_id) : null;
    const isFloorCaller = Number.isInteger(floorVenueId) && floorVenueId > 0;
    const rawQr = body.qr_code || body.code || '';
    const cleanToken = typeof rawQr === 'string' ? parseScanPayload(rawQr) : '';
    const rawMemberId = typeof body.member_id === 'string' && UUID_RE.test(body.member_id.trim())
      ? body.member_id.trim()
      : null;

    let member = null;
    if (isFloorCaller) {
      if (body.venue_id != null && Number(body.venue_id) !== floorVenueId) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: 'Cannot Sign Waiver For Another Venue',
        });
      }
      if (cleanToken) {
        const lookup = await lookupVenueMemberByScan(sb, {
          venueId: floorVenueId,
          rawInput: cleanToken,
          allowMemberNumber: true,
          allowUuid: true,
          allowPhone: false,
          detectOtherClubQr: false,
        });
        if (!lookup.ok) {
          return res.status(lookup.status || 404).json({
            success: false,
            code: lookup.code || 'MEMBER_NOT_FOUND',
            error: lookup.error || 'Member Not Found',
          });
        }
        member = lookup.member;
      } else if (rawMemberId) {
        const { data: byId, error: byIdErr } = await sb
          .from('commander_members')
          .select('*')
          .eq('venue_id', floorVenueId)
          .eq('id', rawMemberId)
          .maybeSingle();
        if (byIdErr) throw byIdErr;
        member = byId || null;
      } else {
        return res.status(400).json({
          success: false,
          code: 'MEMBER_CREDENTIAL_REQUIRED',
          error: 'Scan Your Member Card Or Provide Member ID At The Kiosk',
        });
      }
    } else {
      // Patron self-service phone path: requires authentic card QR secret or signed mobile pass
      const cardMatch = CARD_QR_RE.exec(cleanToken);
      const user = req.headers?.authorization ? await getUser(req, res) : null;
      const requestedVenueId = Number(body.venue_id || (cardMatch ? cardMatch[1] : 0));

      if (cleanToken && Number.isInteger(requestedVenueId) && requestedVenueId > 0) {
        const lookup = await lookupVenueMemberByScan(sb, {
          venueId: requestedVenueId,
          rawInput: cleanToken,
          allowMemberNumber: false,
          allowUuid: false,
          allowPhone: false,
          detectOtherClubQr: false,
        });
        if (!lookup.ok) {
          return res.status(lookup.status || 404).json({
            success: false,
            code: lookup.code || 'MEMBER_NOT_FOUND',
            error: lookup.error || 'Member Card Not Recognized',
          });
        }
        member = lookup.member;
      } else if (user?.id && rawMemberId && Number.isInteger(requestedVenueId) && requestedVenueId > 0) {
        const { data: ownRow, error: ownErr } = await sb
          .from('commander_members')
          .select('*')
          .eq('venue_id', requestedVenueId)
          .eq('id', rawMemberId)
          .eq('user_id', user.id)
          .maybeSingle();
        if (ownErr) throw ownErr;
        member = ownRow || null;
      } else {
        return res.status(401).json({
          success: false,
          code: 'CREDENTIAL_REQUIRED',
          error: 'Scan Your Member Card QR Code Or Sign At The Kiosk',
        });
      }
    }

    if (!member) {
      return res.status(404).json({
        success: false,
        code: 'NOT_FOUND',
        error: 'Member Not Found',
      });
    }

    // Immediate payment hold enforcement BEFORE stamping waiver
    if (member.payment_hold === true) {
      return res.status(403).json({
        success: false,
        code: 'PAYMENT_HOLD_ACTIVE',
        error: 'Membership Has An Active Payment Hold. Please See The Front Desk.',
      });
    }

    const elig = await checkMemberScanEligibility(sb, {
      member,
      venueId: member.venue_id,
      membershipRequired: false,
    });
    if (!elig.ok) {
      return res.status(elig.status || 403).json({
        success: false,
        code: elig.code || 'MEMBER_INELIGIBLE',
        error: elig.error || 'Member Is Not Eligible To Sign Waiver At Kiosk',
      });
    }

    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select('required_waiver_version')
      .eq('venue_id', member.venue_id)
      .maybeSingle();
    if (settingsErr) throw settingsErr;

    const requestedVersion = body.waiver_version !== undefined
      ? sanitizeRequiredWaiverVersion(String(body.waiver_version))
      : { ok: true, value: null };
    if (!requestedVersion.ok) {
      return res.status(400).json({ success: false, error: requestedVersion.error });
    }

    const targetVersion =
      String(settingsRow?.required_waiver_version || '').trim()
      || requestedVersion.value
      || 'v1';
    const signedAt = new Date().toISOString();

    const hasExplicitLocale =
      body.preferred_locale !== undefined
      && body.preferred_locale !== null
      && String(body.preferred_locale).trim() !== '';
    const resolvedPreferredLocale = hasExplicitLocale
      ? normalizePlayerLocale(String(body.preferred_locale))
      : null;

    const updatePayload = {
      signed_waiver_version: targetVersion,
      signed_waiver_at: signedAt,
      updated_at: signedAt,
      ...(resolvedPreferredLocale ? { preferred_locale: resolvedPreferredLocale } : {}),
    };

    const { data: updated, error: updateErr } = await sb
      .from('commander_members')
      .update(updatePayload)
      .eq('id', member.id)
      .eq('venue_id', member.venue_id)
      .select(
        resolvedPreferredLocale
          ? 'id, venue_id, signed_waiver_version, signed_waiver_at, preferred_locale'
          : 'id, venue_id, signed_waiver_version, signed_waiver_at',
      )
      .maybeSingle();

    if (updateErr) throw updateErr;

    return res.status(200).json({
      success: true,
      data: {
        member_id: updated?.id || member.id,
        venue_id: updated?.venue_id || member.venue_id,
        signed_waiver_version: updated?.signed_waiver_version || targetVersion,
        signed_waiver_at: updated?.signed_waiver_at || signedAt,
        ...(resolvedPreferredLocale
          ? { preferred_locale: updated?.preferred_locale || resolvedPreferredLocale }
          : {}),
        waiver_required: false,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/kiosk/waiver-sign] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
