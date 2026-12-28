/**
 * Cage Express Pay QR Redemption API (P4-26 Commander Side)
 * POST /api/commander/tournaments/[id]/express-redeem
 *
 * Verifies signed `EXPR1.<base64urlPayload>.<hmacSha256Hex>` QR token, confirms
 * the `commander_tournament_express_reservations` row is `status === 'reserved'`
 * and `expires_at > now`, atomically marks reservation `status = 'redeemed'`,
 * inserts the `commander_tournament_entries` row, records staff audit, and fires
 * `fireServerVenuePulse(venueId, ['tournaments', 'cashier'])`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { CASHIER_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { resolveApprovingStaff } from '../../../../src/lib/commander/dualCustody';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../../src/lib/commander/staffAudit';
import { fireServerVenuePulse } from '../../../../src/lib/commander/venueRealtimePulse';
import { verifyExpressPayToken } from '../../../../src/lib/commander/expressPayQr';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_EXPRESS_PAYMENT_METHODS = new Set(['cash', 'chips']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/express-redeem');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function resolveStaffUuid(staff) {
  for (const candidate of [staff?.id, staff?.user_id, staff?.linked_user_id]) {
    if (candidate && UUID_RE.test(String(candidate).trim())) {
      return String(candidate).trim();
    }
  }
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const terminalStaff = await guardStaff(req, res);
    if (!terminalStaff) return;

    const resolved = await resolveApprovingStaff(req, terminalStaff);
    if (resolved.error) {
      return res.status(resolved.error.status).json({
        success: false,
        error: { code: 'STAFF_OVERRIDE_REFUSED', message: resolved.error.message },
      });
    }
    const actorStaff = resolved.staff;

    if (denyUnlessRole(res, actorStaff, CASHIER_ROLES, 'Cage Express Pay Redemption')) return;

    const tournamentId = String(req.query?.id || '').trim();
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_TOURNAMENT_ID', message: 'Tournament ID Is Required' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawToken = String(body.express_qr_token || '').trim();
    if (!rawToken) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_QR_TOKEN', message: 'express_qr_token Is Required' },
      });
    }

    const rawVenueId = body.venue_id ?? terminalStaff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, terminalStaff, { venue_id: venueId }, 'Cage Express Pay Redemption')) return;

    const rawMethod = String(body.payment_method || 'cash').trim().toLowerCase();
    if (!ALLOWED_EXPRESS_PAYMENT_METHODS.has(rawMethod)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_PAYMENT_METHOD', message: 'payment_method Must Be cash Or chips' },
      });
    }

    const nowMs = Date.now();
    const verified = verifyExpressPayToken(rawToken, {
      nowMs,
      expectedVenueId: venueId,
      expectedTournamentId: tournamentId,
    });

    if (!verified.valid) {
      const status = verified.code === 'SIGNING_KEY_UNAVAILABLE'
        ? 503
        : verified.code === 'TOKEN_EXPIRED'
          ? 410
          : verified.code === 'VENUE_MISMATCH' || verified.code === 'TOURNAMENT_MISMATCH'
            ? 403
            : 400;
      return res.status(status).json({
        success: false,
        error: { code: verified.code, message: verified.error },
      });
    }

    const { payload, hmacHex } = verified;
    const sb = getSupabase();

    const { data: reservation, error: resErr } = await sb
      .from('commander_tournament_express_reservations')
      .select('*')
      .eq('id', payload.reservationId)
      .eq('venue_id', venueId)
      .eq('tournament_id', tournamentId)
      .maybeSingle();

    if (resErr) throw resErr;
    if (!reservation) {
      return res.status(404).json({
        success: false,
        error: { code: 'RESERVATION_NOT_FOUND', message: 'Express Reservation Not Found' },
      });
    }

    if (reservation.express_qr_hmac && /^[0-9a-fA-F]{64}$/.test(String(reservation.express_qr_hmac))) {
      const storedHex = String(reservation.express_qr_hmac).toLowerCase();
      const a = Buffer.from(storedHex, 'utf8');
      const b = Buffer.from(hmacHex, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).json({
          success: false,
          error: { code: 'RESERVATION_HMAC_MISMATCH', message: 'Express Reservation Signature Does Not Match Record' },
        });
      }
    }

    const currentStatus = String(reservation.status || '').trim().toLowerCase();
    if (currentStatus === 'redeemed') {
      return res.status(409).json({
        success: false,
        error: { code: 'RESERVATION_ALREADY_REDEEMED', message: 'Express Reservation Has Already Been Redeemed' },
      });
    }
    if (currentStatus !== 'reserved') {
      return res.status(409).json({
        success: false,
        error: { code: 'RESERVATION_NOT_ACTIVE', message: 'Express Reservation Is No Longer Active' },
      });
    }

    const dbExpiresMs = Date.parse(String(reservation.expires_at || ''));
    if (!Number.isFinite(dbExpiresMs) || dbExpiresMs <= nowMs) {
      const { error: expErr } = await sb
        .from('commander_tournament_express_reservations')
        .update({ status: 'expired' })
        .eq('id', reservation.id)
        .eq('venue_id', venueId)
        .eq('status', 'reserved');
      if (expErr) {
        console.warn('[tournaments/express-redeem] expiry transition warning:', expErr.message || expErr);
      }
      return res.status(410).json({
        success: false,
        error: { code: 'RESERVATION_EXPIRED', message: 'Express Reservation Has Expired' },
      });
    }

    if (
      Number(reservation.buyin_cents) !== payload.buyinCents
      || Number(reservation.fee_cents) !== payload.feeCents
    ) {
      return res.status(409).json({
        success: false,
        error: { code: 'RESERVATION_AMOUNT_MISMATCH', message: 'Express Reservation Buy-In Amount Does Not Match Token' },
      });
    }

    const { data: tournament, error: tournErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, starting_chips, status')
      .eq('id', tournamentId)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (tournErr) throw tournErr;
    if (tournament && ['cancelled', 'completed'].includes(String(tournament.status || '').toLowerCase())) {
      return res.status(409).json({
        success: false,
        error: { code: 'TOURNAMENT_CLOSED', message: 'Tournament Registration Is Closed' },
      });
    }

    const nowIso = new Date(nowMs).toISOString();
    const staffUuid = resolveStaffUuid(actorStaff);

    // Atomic optimistic status transition `reserved` -> `redeemed` so concurrent scans cannot double-redeem!
    const { data: claimed, error: claimErr } = await sb
      .from('commander_tournament_express_reservations')
      .update({
        status: 'redeemed',
        redeemed_at: nowIso,
        redeemed_by_staff_id: staffUuid,
      })
      .eq('id', reservation.id)
      .eq('venue_id', venueId)
      .eq('status', 'reserved')
      .select()
      .maybeSingle();

    if (claimErr) throw claimErr;
    if (!claimed) {
      return res.status(409).json({
        success: false,
        error: { code: 'RESERVATION_ALREADY_REDEEMED', message: 'Express Reservation Was Just Redeemed By Another Window' },
      });
    }

    const totalInvestedUsd = Math.round(payload.buyinCents + payload.feeCents) / 100;
    const startingChips = Math.max(0, Number(tournament?.starting_chips) || 20000);
    const registeredPlayerName = String(reservation.player_name || 'Tournament Player').trim();
    const playerUuid = reservation.user_id && UUID_RE.test(String(reservation.user_id))
      ? String(reservation.user_id)
      : null;

    const entryInsert = {
      tournament_id: tournamentId,
      player_id: playerUuid,
      player_name: registeredPlayerName,
      status: 'registered',
      registration_method: 'app',
      payment_method: rawMethod,
      total_invested: totalInvestedUsd,
      current_chips: startingChips,
      is_reentry: String(reservation.entry_type || 'initial').toLowerCase() === 'reentry',
      cashier_staff_id: staffUuid,
      paid_at: nowIso,
      paid_by: rawMethod,
      registered_at: nowIso,
      metadata: {
        express_reservation_id: reservation.id,
        ...(reservation.member_id ? { member_id: reservation.member_id } : {}),
        buyin_cents: payload.buyinCents,
        fee_cents: payload.feeCents,
      },
      notes: `Express Pay QR Redeemed (${reservation.id})`,
    };

    const { data: createdEntry, error: entryErr } = await sb
      .from('commander_tournament_entries')
      .insert(entryInsert)
      .select()
      .maybeSingle();

    if (entryErr || !createdEntry) {
      // Roll back reservation claim if entry insertion failed
      const { error: rollbackErr } = await sb
        .from('commander_tournament_express_reservations')
        .update({
          status: 'reserved',
          redeemed_at: null,
          redeemed_by_staff_id: null,
        })
        .eq('id', reservation.id)
        .eq('venue_id', venueId);
      if (rollbackErr) {
        console.warn('[tournaments/express-redeem] claim rollback warning:', rollbackErr.message || rollbackErr);
      }
      if (entryErr) throw entryErr;
      return res.status(500).json({
        success: false,
        error: { code: 'ENTRY_CREATE_FAILED', message: 'Unable To Create Tournament Entry' },
      });
    }

    let finalReservation = { ...claimed, tournament_entry_id: createdEntry.id };
    if (createdEntry.id) {
      const { data: linkedRes, error: linkErr } = await sb
        .from('commander_tournament_express_reservations')
        .update({ tournament_entry_id: createdEntry.id })
        .eq('id', reservation.id)
        .eq('venue_id', venueId)
        .select()
        .maybeSingle();
      if (linkErr) {
        console.warn('[tournaments/express-redeem] entry link warning:', linkErr.message || linkErr);
      }
      if (linkedRes) finalReservation = linkedRes;
    }

    await recordStaffAction({
      staff: { ...actorStaff, venue_id: venueId },
      req,
      category: 'tournament',
      action: 'redeem_express_pay_qr',
      targetType: 'commander_tournament_entries',
      targetId: createdEntry.id,
      targetName: registeredPlayerName,
      changes: {
        tournament_id: tournamentId,
        reservation_id: reservation.id,
        buyin_cents: payload.buyinCents,
        fee_cents: payload.feeCents,
        payment_method: rawMethod,
      },
      message: `Cage Express Pay QR Redeemed For ${registeredPlayerName} ($${totalInvestedUsd.toFixed(2)})`,
    });

    await fireServerVenuePulse(venueId, ['tournaments', 'cashier']);

    return res.status(201).json({
      success: true,
      data: {
        reservation: finalReservation,
        entry: createdEntry,
        total_paid_cents: payload.buyinCents + payload.feeCents,
        total_paid_usd: totalInvestedUsd,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[tournaments/[id]/express-redeem] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
