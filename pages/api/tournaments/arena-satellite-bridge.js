/**
 * Online-to-Live Club Arena Satellite Bridge API (#27)
 *
 * Bridges online Club Arena satellite winners into physical brick-and-mortar
 * `commander_satellite_tickets` (`SAT-ARENA-<10hex>`).
 *
 * POST /api/commander/tournaments/arena-satellite-bridge
 *   Authenticates EITHER:
 *     1. Venue `MANAGER_ROLES` staff session (`guardStaff` + `denyCrossVenue`), OR
 *     2. HMAC-signed internal Arena bridge header (`x-arena-bridge-signature`)
 *        over `{ club_arena_club_id, venue_id, player_id, target_tournament_id, seat_value_cents, external_event_id }`.
 *   Enforces:
 *     - `commander_venue_settings.linked_club_arena_club_id` MUST match `club_arena_club_id`
 *     - Responsible Gaming self-exclusion (`checkPlayerSelfExclusion`) & member status
 *     - Idempotent deduplication via deterministic `SAT-ARENA-<10hex>` `voucher_code`
 *       and `metadata->>'external_event_id'`
 *     - Inserts signed ticket into `commander_satellite_tickets` + notifies player!
 *
 * GET /api/commander/tournaments/arena-satellite-bridge?venue_id=<id>
 *   Lists bridged `SAT-ARENA-*` tickets for venue managers/cashiers (or a
 *   Bearer player's own bridged tickets).
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { deriveSessionSubkey, getUser, guardStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { signSatelliteVoucherToken } from '../../../src/lib/commander/receiptVerification';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

export const ARENA_BRIDGE_SIGNATURE_HEADER = 'x-arena-bridge-signature';
export const ARENA_BRIDGE_SUBKEY_LABEL = 'arena-satellite-bridge-v1';
export const ARENA_VOUCHER_SUBKEY_LABEL = 'arena-satellite-voucher-code-v1';
export const ARENA_VOUCHER_PREFIX = 'SAT-ARENA-';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTERNAL_EVENT_RE = /^[A-Za-z0-9_.:-]{2,128}$/;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/arena-satellite-bridge');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function getBridgeSigningKey() {
  const dedicated = String(process.env.COMMANDER_ARENA_BRIDGE_SECRET || '').trim();
  if (dedicated) return Buffer.from(dedicated, 'utf8');
  return deriveSessionSubkey(ARENA_BRIDGE_SUBKEY_LABEL);
}

function canonicalBridgeMessage(payload = {}) {
  const clubId = String(payload.club_arena_club_id ?? '').trim().toLowerCase();
  const venueId = String(payload.venue_id ?? '').trim();
  const playerId = String(payload.player_id ?? '').trim().toLowerCase();
  const targetId = payload.target_tournament_id ? String(payload.target_tournament_id).trim().toLowerCase() : '';
  const seatCents = Number(payload.seat_value_cents ?? 0);
  const extEvent = String(payload.external_event_id ?? '').trim();
  return `ARENA-SAT-BRIDGE-V1|${clubId}|${venueId}|${playerId}|${targetId}|${seatCents}|${extEvent}`;
}

export function signArenaSatelliteBridgePayload(payload) {
  const key = getBridgeSigningKey();
  return crypto
    .createHmac('sha256', key)
    .update(canonicalBridgeMessage(payload), 'utf8')
    .digest('hex');
}

export function verifyArenaSatelliteBridgeSignature(payload, rawSignature) {
  if (typeof rawSignature !== 'string' || !/^[0-9a-fA-F]{64}$/.test(rawSignature.trim())) {
    return { valid: false, reason: 'MALFORMED_SIGNATURE' };
  }
  let expected;
  try {
    expected = signArenaSatelliteBridgePayload(payload);
  } catch {
    return { valid: false, reason: 'KEY_UNAVAILABLE' };
  }
  const a = Buffer.from(rawSignature.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected.toLowerCase(), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }
  return { valid: true };
}

export function deriveArenaSatelliteVoucherCode({
  venueId,
  clubArenaClubId,
  externalEventId,
  playerId,
}) {
  const subkey = deriveSessionSubkey(ARENA_VOUCHER_SUBKEY_LABEL);
  const hex10 = crypto
    .createHmac('sha256', subkey)
    .update(
      `${String(venueId).trim()}|${String(clubArenaClubId).trim().toLowerCase()}|${String(externalEventId).trim()}|${String(playerId).trim().toLowerCase()}`,
      'utf8'
    )
    .digest('hex')
    .slice(0, 10)
    .toUpperCase();
  return `${ARENA_VOUCHER_PREFIX}${hex10}`;
}

function parsePositiveInt(val) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const str = String(val).trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      return await handleGet(req, res);
    }

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      return await handlePost(req, res);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* non-fatal */ }
    console.warn('[tournaments/arena-satellite-bridge] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

async function handleGet(req, res) {
  let staff = null;
  let user = null;

  if (req.headers?.['x-staff-session']) {
    try {
      const staffRes = await verifyStaffSession(req);
      if (!staffRes.error && staffRes.staff) staff = staffRes.staff;
    } catch { /* fall through */ }
  }

  if (!staff && req.headers?.authorization) {
    try {
      user = await getUser(req, res);
    } catch {
      user = null;
    }
  }

  if (!staff && !user?.id) {
    return res.status(401).json({
      success: false,
      error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' },
    });
  }

  const supabase = getSupabase();

  if (staff) {
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Club Arena Satellite Bridge')) return;
    const venueId = parsePositiveInt(req.query?.venue_id ?? staff.venue_id);
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Club Arena Satellite Bridge')) return;

    const { data, error } = await supabase
      .from('commander_satellite_tickets')
      .select('id, venue_id, target_tournament_id, member_id, player_id, voucher_code, holder_name, ticket_value_cents, status, issued_at, redeemed_at, metadata')
      .eq('venue_id', venueId)
      .ilike('voucher_code', `${ARENA_VOUCHER_PREFIX}%`)
      .order('issued_at', { ascending: false })
      .limit(200);

    if (error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Bridged Satellite Vouchers' },
      });
    }

    return res.status(200).json({
      success: true,
      data: { tickets: Array.isArray(data) ? data : [] },
    });
  }

  // Authenticated player reading their own bridged SAT-ARENA-* tickets
  let query = supabase
    .from('commander_satellite_tickets')
    .select('id, venue_id, target_tournament_id, member_id, player_id, voucher_code, holder_name, ticket_value_cents, status, issued_at, redeemed_at, metadata')
    .eq('player_id', user.id)
    .ilike('voucher_code', `${ARENA_VOUCHER_PREFIX}%`)
    .order('issued_at', { ascending: false })
    .limit(100);

  const filterVenue = parsePositiveInt(req.query?.venue_id);
  if (filterVenue) query = query.eq('venue_id', filterVenue);

  const { data, error } = await query;
  if (error) {
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load Your Satellite Vouchers' },
    });
  }

  return res.status(200).json({
    success: true,
    data: { tickets: Array.isArray(data) ? data : [] },
  });
}

async function handlePost(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  const rawSigHeader = req.headers?.[ARENA_BRIDGE_SIGNATURE_HEADER];
  const sigHeader = Array.isArray(rawSigHeader)
    ? (rawSigHeader[0] || '')
    : (typeof rawSigHeader === 'string' ? rawSigHeader.trim() : '');

  let authSource = null;
  let staff = null;

  if (sigHeader) {
    const sigVerdict = verifyArenaSatelliteBridgeSignature(body, sigHeader);
    if (!sigVerdict.valid) {
      const status = sigVerdict.reason === 'KEY_UNAVAILABLE' ? 503 : 403;
      return res.status(status).json({
        success: false,
        error: {
          code: 'INVALID_BRIDGE_SIGNATURE',
          message: 'Arena Satellite Bridge HMAC Signature Is Invalid Or Tampered',
        },
      });
    }
    authSource = 'arena_hmac_bridge';
  } else {
    staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Issuing Club Arena Satellite Tickets')) return;
    authSource = 'venue_manager';
  }

  const venueId = parsePositiveInt(body.venue_id ?? staff?.venue_id);
  const clubArenaClubId = String(body.club_arena_club_id || '').trim().toLowerCase();
  const playerId = String(body.player_id || '').trim().toLowerCase();
  const targetTournamentId = body.target_tournament_id
    ? String(body.target_tournament_id).trim().toLowerCase()
    : null;
  const seatValueCents = Number(body.seat_value_cents);
  const externalEventId = String(body.external_event_id || '').trim();

  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Is Required' },
    });
  }
  if (staff && denyCrossVenue(res, staff, { venue_id: venueId }, 'Club Arena Satellite Bridge')) return;

  if (!UUID_RE.test(clubArenaClubId)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_CLUB_ID', message: 'Valid club_arena_club_id UUID Is Required' },
    });
  }
  if (!UUID_RE.test(playerId)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_PLAYER_ID', message: 'Valid player_id UUID Is Required' },
    });
  }
  if (targetTournamentId !== null && !UUID_RE.test(targetTournamentId)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_TARGET_TOURNAMENT', message: 'target_tournament_id Must Be A Valid UUID' },
    });
  }
  if (!Number.isInteger(seatValueCents) || seatValueCents <= 0 || seatValueCents > 100_000_000) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_SEAT_VALUE', message: 'seat_value_cents Must Be A Positive Integer' },
    });
  }
  if (!EXTERNAL_EVENT_RE.test(externalEventId)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_EXTERNAL_EVENT_ID', message: 'Valid external_event_id (2-128 Safe Characters) Is Required' },
    });
  }

  const supabase = getSupabase();

  // 1. Verify commander_venue_settings.linked_club_arena_club_id matches club_arena_club_id
  const [
    { data: settingsRow, error: settingsErr },
    { data: venueRow, error: venueErr },
    { data: memberRow, error: memberErr },
    { data: profileRow, error: profileErr },
  ] = await Promise.all([
    supabase
      .from('commander_venue_settings')
      .select('venue_id, linked_club_arena_club_id')
      .eq('venue_id', venueId)
      .maybeSingle(),
    supabase
      .from('poker_venues')
      .select('id, name')
      .eq('id', venueId)
      .maybeSingle(),
    supabase
      .from('commander_members')
      .select('id, user_id, venue_id, first_name, last_name, phone, email, membership_status, payment_hold, notes')
      .eq('venue_id', venueId)
      .eq('user_id', playerId)
      .maybeSingle(),
    supabase
      .from('profiles')
      .select('id, display_name, full_name')
      .eq('id', playerId)
      .maybeSingle(),
  ]);
  if (venueErr) console.warn('[tournaments/arena-satellite-bridge] venue lookup warning:', venueErr.message);
  if (memberErr) console.warn('[tournaments/arena-satellite-bridge] member lookup warning:', memberErr.message);
  if (profileErr) console.warn('[tournaments/arena-satellite-bridge] profile lookup warning:', profileErr.message);

  if (settingsErr) {
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Venue Club Arena Link' },
    });
  }

  const linkedClubId = String(settingsRow?.linked_club_arena_club_id || '').trim().toLowerCase();
  if (!linkedClubId || linkedClubId !== clubArenaClubId) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'CLUB_ARENA_LINK_MISMATCH',
        message: 'This Venue Is Not Linked To The Specified Online Club Arena Club',
      },
    });
  }

  let targetTournament = null;
  if (targetTournamentId) {
    const { data: tRow, error: tErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, buyin_amount, buyin_fee, status')
      .eq('id', targetTournamentId)
      .maybeSingle();
    if (tErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Target Tournament' },
      });
    }
    if (!tRow || String(tRow.venue_id) !== String(venueId)) {
      return res.status(404).json({
        success: false,
        error: { code: 'TARGET_TOURNAMENT_NOT_FOUND', message: 'Target Tournament Not Found At This Venue' },
      });
    }
    targetTournament = tRow;
  }

  // 2. Responsible Gaming self-exclusion & member restriction check BEFORE issuing voucher
  const excl = await checkPlayerSelfExclusion(supabase, {
    venueId,
    playerId,
    memberId: memberRow?.id || null,
    playerPhone: memberRow?.phone || null,
    playerEmail: memberRow?.email || null,
  });
  if (!excl || excl.unavailable) {
    return res.status(503).json({
      success: false,
      error: {
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      },
    });
  }
  if (excl.excluded) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'SELF_EXCLUDED',
        message: excl.reason || 'Player Is Currently Self-Excluded',
      },
    });
  }

  // 3. Idempotent deduplication by deterministic SAT-ARENA-<10hex> voucher_code & metadata->>external_event_id
  const voucherCode = deriveArenaSatelliteVoucherCode({
    venueId,
    clubArenaClubId,
    externalEventId,
    playerId,
  });

  const [
    { data: existingByCode, error: existCodeErr },
    { data: existingByEvent, error: existEventErr },
  ] = await Promise.all([
    supabase
      .from('commander_satellite_tickets')
      .select('*')
      .eq('venue_id', venueId)
      .eq('voucher_code', voucherCode)
      .maybeSingle(),
    supabase
      .from('commander_satellite_tickets')
      .select('*')
      .eq('venue_id', venueId)
      .eq('player_id', playerId)
      .eq('metadata->>external_event_id', externalEventId)
      .maybeSingle(),
  ]);
  if (existCodeErr) console.warn('[tournaments/arena-satellite-bridge] code dedupe warning:', existCodeErr.message);
  if (existEventErr) console.warn('[tournaments/arena-satellite-bridge] event dedupe warning:', existEventErr.message);

  const existingTicket = existingByCode || existingByEvent || null;
  if (existingTicket) {
    res.setHeader('X-Idempotent-Replay', 'true');
    return res.status(200).json({
      success: true,
      data: {
        replayed: true,
        ticket: existingTicket,
        voucher_code: existingTicket.voucher_code || voucherCode,
        signed_token: existingTicket.metadata?.signed_token || null,
      },
    });
  }

  const memberName = memberRow
    ? [memberRow.first_name, memberRow.last_name].filter(Boolean).join(' ').trim()
    : '';
  const profileName = String(profileRow?.full_name || profileRow?.display_name || '').trim();
  const bodyName = typeof body.player_name === 'string' ? body.player_name.trim().slice(0, 80) : '';
  const holderName = memberName || profileName || bodyName || 'Satellite Winner';

  const ticketId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const seatValueUsd = Math.round(seatValueCents) / 100;

  let signedToken = '';
  try {
    signedToken = signSatelliteVoucherToken({
      ticketId,
      voucherCode,
      venueId,
      sourceTournamentId: externalEventId,
      targetTournamentId: targetTournamentId || null,
      buyinValue: seatValueUsd,
    });
  } catch {
    signedToken = '';
  }

  const insertPayload = {
    id: ticketId,
    venue_id: venueId,
    source_tournament_id: null,
    target_tournament_id: targetTournamentId || null,
    member_id: memberRow?.id || null,
    player_id: playerId,
    voucher_code: voucherCode,
    holder_name: holderName,
    ticket_value_cents: seatValueCents,
    status: 'issued',
    issued_at: nowIso,
    metadata: {
      bridge_source: 'club_arena_online',
      auth_source: authSource,
      club_arena_club_id: clubArenaClubId,
      external_event_id: externalEventId,
      external_event_name: typeof body.external_event_name === 'string'
        ? body.external_event_name.trim().slice(0, 160)
        : null,
      target_tournament_id: targetTournamentId || null,
      target_tournament_name: targetTournament?.name || 'Live Event',
      voucher_code: voucherCode,
      player_id: playerId,
      player_name: holderName,
      ...(signedToken ? { signed_token: signedToken } : {}),
    },
  };

  const { data: insertedTicket, error: insErr } = await supabase
    .from('commander_satellite_tickets')
    .insert(insertPayload)
    .select()
    .maybeSingle();

  if (String(insErr?.code || '') === '23505') {
    const { data: racedTicket, error: racedErr } = await supabase
      .from('commander_satellite_tickets')
      .select('*')
      .eq('venue_id', venueId)
      .eq('voucher_code', voucherCode)
      .maybeSingle();
    if (racedErr) console.warn('[tournaments/arena-satellite-bridge] race lookup warning:', racedErr.message);
    if (racedTicket) {
      res.setHeader('X-Idempotent-Replay', 'true');
      return res.status(200).json({
        success: true,
        data: {
          replayed: true,
          ticket: racedTicket,
          voucher_code: racedTicket.voucher_code || voucherCode,
          signed_token: racedTicket.metadata?.signed_token || null,
        },
      });
    }
  }

  if (insErr || !insertedTicket) {
    console.warn('[tournaments/arena-satellite-bridge] insert failed:', insErr?.message || insErr);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Issue Satellite Ticket' },
    });
  }

  // 4. Notify winning player of their physical live tournament voucher
  const venueLabel = venueRow?.name || `Venue #${venueId}`;
  const eventLabel = targetTournament?.name || 'Live Championship Event';
  try {
    const { error: notifyInsErr } = await supabase.from('commander_notifications').insert({
      venue_id: venueId,
      player_id: playerId,
      notification_type: 'promotion',
      channel: 'in_app',
      status: 'sent',
      title: 'Online-To-Live Satellite Seat Issued!',
      message: `Your $${seatValueUsd.toFixed(2)} Club Arena satellite seat (${voucherCode}) is ready for ${eventLabel} at ${venueLabel}. Present your voucher at the Cage or TD Desk.`,
      metadata: {
        ticket_id: insertedTicket.id,
        voucher_code: voucherCode,
        club_arena_club_id: clubArenaClubId,
        external_event_id: externalEventId,
        target_tournament_id: targetTournamentId || null,
        seat_value_cents: seatValueCents,
      },
    });
    if (notifyInsErr) console.warn('[tournaments/arena-satellite-bridge] notification warning:', notifyInsErr.message);
  } catch (notifyErr) {
    console.warn('[tournaments/arena-satellite-bridge] notification warning:', notifyErr?.message || notifyErr);
  }

  return res.status(201).json({
    success: true,
    data: {
      replayed: false,
      ticket: insertedTicket,
      voucher_code: voucherCode,
      signed_token: signedToken || null,
    },
  });
}
