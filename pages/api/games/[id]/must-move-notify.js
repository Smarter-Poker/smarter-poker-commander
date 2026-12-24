/**
 * Must-Move Player Notification & Grace Countdown API
 * POST /api/commander/games/:id/must-move-notify
 *
 * Records a persisted `must_move_notice` inside `commander_games.settings`
 * (preserving all existing settings keys), optionally sends a concise Title Case
 * SMS via Twilio + smsSendGuard + smsSafety suppression check (gracefully
 * degrading if Twilio is unconfigured or the player has no verified phone),
 * and logs an entry to `commander_activity_log`.
 *
 * `source: 'feeder_alert'` is the Text Player key of the feeder move alert
 * (a main seat opened for this feeder player). It is refused unless the room
 * switched on Settings > Waitlist & Floor > Text Feeder Players When A Main
 * Seat Opens (OFF by default), always asks for the text, names the seat when
 * `destination_seat` is sent, and answers `already_notified` instead of
 * texting the same player twice for the same seat inside the grace window.
 * No text is sent by any source while the room has Text Messages off.
 * This route never moves a player.
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue` + waitlist/floor permission)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { enforceVenueFloorPermission } from '../../../../src/lib/commander/floorPermissions';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { sendSMS, isTwilioConfigured } from '../../../../src/lib/commander/twilio';
import { checkSmsDestination, globalSendAllowed } from '../../../../src/lib/commander/smsSendGuard';
import { isSmsNumberSuppressed, smsStatusCallbackUrl } from '../../../../src/lib/commander/smsSafety';
import { loadVenueSettings } from '../../../../src/lib/commander/venueSettings';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_GRACE_MINUTES = 5;
const MIN_GRACE_MINUTES = 1;
const MAX_GRACE_MINUTES = 15;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/[id]/must-move-notify');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function toE164Phone(rawPhone) {
  if (!rawPhone || typeof rawPhone !== 'string') return null;
  const trimmed = rawPhone.trim();
  if (/^\+[1-9]\d{6,14}$/.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length > 10 && digits.length <= 15) return `+${digits}`;
  return null;
}

async function resolveVerifiedPlayerPhone(supabase, { venueId, memberId, playerName }) {
  if (memberId && UUID_RE.test(String(memberId))) {
    const { data: memberRow, error: memberErr } = await supabase
      .from('commander_members')
      .select('id, phone')
      .eq('venue_id', venueId)
      .eq('id', memberId)
      .maybeSingle();
    if (memberErr) {
      console.warn('[must-move-notify] Member phone lookup warning:', memberErr.message || memberErr);
    } else if (memberRow?.phone) {
      const formatted = toE164Phone(memberRow.phone);
      if (formatted) return formatted;
    }
  }

  if (playerName) {
    const escapedName = String(playerName).replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const { data: wlRows, error: wlErr } = await supabase
      .from('commander_waitlist')
      .select('id, player_phone, player_name, status')
      .eq('venue_id', venueId)
      .ilike('player_name', escapedName)
      .order('created_at', { ascending: false })
      .limit(5);
    if (wlErr) {
      console.warn('[must-move-notify] Waitlist phone lookup warning:', wlErr.message || wlErr);
    } else if (Array.isArray(wlRows)) {
      const match = wlRows.find((w) => w?.player_phone);
      if (match?.player_phone) {
        const formatted = toE164Phone(match.player_phone);
        if (formatted) return formatted;
      }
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

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Notifying A Must-Move Player')) return;

    const supabase = getSupabase();
    if (!(await enforceVenueFloorPermission(supabase, res, staff, 'manage_must_move', 'Notifying A Must-Move Player'))) return;

    const gameId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    if (!UUID_RE.test(gameId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Game ID Is Required' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawGrace = body.grace_minutes;
    let graceMinutes = DEFAULT_GRACE_MINUTES;
    if (rawGrace !== undefined && rawGrace !== null && rawGrace !== '') {
      const parsedGrace = Number(rawGrace);
      if (!Number.isInteger(parsedGrace) || parsedGrace < MIN_GRACE_MINUTES || parsedGrace > MAX_GRACE_MINUTES) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Grace Minutes Must Be Between ${MIN_GRACE_MINUTES} And ${MAX_GRACE_MINUTES}`,
          },
        });
      }
      graceMinutes = parsedGrace;
    }

    const fromFeederAlert = body.source === 'feeder_alert';
    const sendSmsRequested = body.send_sms === true || fromFeederAlert;
    const rawDestSeat = body.destination_seat;
    let destinationSeat = null;
    if (rawDestSeat !== undefined && rawDestSeat !== null && rawDestSeat !== '') {
      destinationSeat = Number(rawDestSeat);
      if (!Number.isInteger(destinationSeat) || destinationSeat < 1 || destinationSeat > 12) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Destination Seat Number Is Required' },
        });
      }
    }

    // 1. Load feeder game and verify venue ownership
    const { data: game, error: gameErr } = await supabase
      .from('commander_games')
      .select('id, venue_id, table_id, game_type, stakes, status, is_must_move, parent_game_id, settings')
      .eq('id', gameId)
      .maybeSingle();

    if (gameErr) {
      console.error('[must-move-notify] Game lookup failed:', gameErr.message || gameErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Must-Move Game' },
      });
    }

    if (!game) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Game Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, game, 'Must-Move Game')) return;

    if (!['waiting', 'running'].includes(game.status)) {
      return res.status(409).json({
        success: false,
        error: { code: 'GAME_CLOSED', message: 'Cannot Notify Players For A Closed Game' },
      });
    }

    if (game.is_must_move !== true) {
      return res.status(409).json({
        success: false,
        error: { code: 'NOT_MUST_MOVE_GAME', message: 'Only Active Must-Move Feeder Games Can Send Move Notices' },
      });
    }

    // 2. Resolve seated player authoritatively from occupied commander_seats rows for this game.
    // Never trust caller-supplied player_name or unverified member_id for outbound SMS text or targeting.
    const requestedSeatNumber = body.seat_number != null && body.seat_number !== ''
      ? Number(body.seat_number)
      : null;
    if (requestedSeatNumber !== null && (!Number.isInteger(requestedSeatNumber) || requestedSeatNumber < 1 || requestedSeatNumber > 12)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Seat Number Is Required' },
      });
    }
    const requestedSeatId = typeof body.seat_id === 'string' && body.seat_id.trim()
      ? body.seat_id.trim()
      : null;
    if (requestedSeatId && !UUID_RE.test(requestedSeatId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Seat ID Is Required' },
      });
    }
    const requestedMemberId = typeof (body.member_id || body.player_id) === 'string' && String(body.member_id || body.player_id).trim()
      ? String(body.member_id || body.player_id).trim()
      : null;

    const { data: seats, error: seatsErr } = await supabase
      .from('commander_seats')
      .select('id, seat_number, player_id, player_name, status, seated_at')
      .eq('game_id', game.id)
      .eq('status', 'occupied')
      .order('seated_at', { ascending: true })
      .limit(20);

    if (seatsErr) {
      console.error('[must-move-notify] Seat lookup failed:', seatsErr.message || seatsErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Seated Must-Move Player' },
      });
    }

    const occupiedSeats = Array.isArray(seats) ? seats : [];
    if (occupiedSeats.length === 0) {
      return res.status(409).json({
        success: false,
        error: { code: 'NO_OCCUPIED_SEATS', message: 'No Seated Players Found On This Must-Move Game' },
      });
    }

    let matchedSeat = null;
    if (requestedSeatId) {
      matchedSeat = occupiedSeats.find((s) => String(s.id) === requestedSeatId) || null;
    } else if (requestedSeatNumber !== null) {
      matchedSeat = occupiedSeats.find((s) => Number(s.seat_number) === requestedSeatNumber) || null;
    } else {
      matchedSeat = occupiedSeats[0];
    }

    if (!matchedSeat) {
      return res.status(409).json({
        success: false,
        error: { code: 'SEAT_NOT_OCCUPIED', message: 'Selected Seat Is Not Occupied On This Must-Move Game' },
      });
    }

    const seatMemberId = matchedSeat.player_id && UUID_RE.test(String(matchedSeat.player_id))
      ? String(matchedSeat.player_id)
      : null;
    if (requestedMemberId && (!seatMemberId || requestedMemberId !== seatMemberId)) {
      return res.status(409).json({
        success: false,
        error: { code: 'SEAT_MEMBER_MISMATCH', message: 'Player Does Not Match The Occupied Seat On This Table' },
      });
    }

    const resolvedPlayerName = String(matchedSeat.player_name || 'Player').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Player';
    const resolvedSeatNumber = Number(matchedSeat.seat_number);
    const resolvedSeatId = matchedSeat.id || null;
    const resolvedMemberId = seatMemberId;

    if (!Number.isInteger(resolvedSeatNumber) || resolvedSeatNumber < 1 || resolvedSeatNumber > 12) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Seat Number Is Required' },
      });
    }

    let resolvedDestTable = body.destination_table != null && body.destination_table !== ''
      ? Number(body.destination_table)
      : null;
    let sourceTableNumber = null;

    const tableIdsToLookup = [game.table_id].filter(Boolean);
    if (!Number.isInteger(resolvedDestTable) && game.parent_game_id) {
      const { data: parentGame, error: parentErr } = await supabase
        .from('commander_games')
        .select('id, table_id')
        .eq('id', game.parent_game_id)
        .eq('venue_id', game.venue_id)
        .maybeSingle();
      if (parentErr) {
        console.warn('[must-move-notify] Parent game lookup warning:', parentErr.message || parentErr);
      } else if (parentGame?.table_id) {
        tableIdsToLookup.push(parentGame.table_id);
      }
    }

    if (tableIdsToLookup.length > 0) {
      const { data: tableRows, error: tblErr } = await supabase
        .from('commander_tables')
        .select('id, table_number')
        .eq('venue_id', game.venue_id)
        .in('id', tableIdsToLookup)
        .limit(10);
      if (tblErr) {
        console.warn('[must-move-notify] Table lookup warning:', tblErr.message || tblErr);
      } else if (Array.isArray(tableRows)) {
        const srcTbl = tableRows.find((t) => String(t.id) === String(game.table_id));
        if (srcTbl?.table_number != null) sourceTableNumber = Number(srcTbl.table_number);
        if (!Number.isInteger(resolvedDestTable) && tableIdsToLookup.length > 1) {
          const dstTbl = tableRows.find((t) => String(t.id) === String(tableIdsToLookup[1]));
          if (dstTbl?.table_number != null) resolvedDestTable = Number(dstTbl.table_number);
        }
      }
    }

    if (!Number.isInteger(resolvedDestTable) || resolvedDestTable < 1 || resolvedDestTable > 500) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Destination Table Number Is Required' },
      });
    }

    // 2b. The room's own switches. The feeder alert text is OFF unless the room turned it on, and no
    // source sends a text while the room has Text Messages off (this route used to ignore that switch).
    const roomSettings = await loadVenueSettings(game.venue_id, supabase);
    if (fromFeederAlert && roomSettings.feeder_move_text_enabled !== true) {
      return res.status(409).json({
        success: false,
        error: { code: 'FEEDER_TEXT_OFF', message: 'Feeder Move Texts Are Off For This Room' },
      });
    }
    const priorNotice = game.settings && typeof game.settings === 'object' ? game.settings.must_move_notice : null;
    if (fromFeederAlert && priorNotice && priorNotice.sms_sent === true
      && String(priorNotice.seat_id || '') === String(resolvedSeatId || '')
      && Number(priorNotice.destination_table) === resolvedDestTable
      && (priorNotice.destination_seat ?? null) === destinationSeat
      && Date.parse(priorNotice.expires_at) > Date.now()) {
      return res.status(200).json({
        success: true,
        data: {
          notified: true, already_notified: true, game_id: game.id, must_move_notice: priorNotice, sms_sent: false,
          reason: 'Already Texted For This Seat',
          message: `${resolvedPlayerName} Was Already Texted For This Seat`,
        },
      });
    }

    // 3. Optional SMS delivery via Twilio + smsSendGuard + smsSafety (zero leaked PII)
    let smsSent = false;
    let smsReason = sendSmsRequested ? null : 'SMS Not Requested';

    if (sendSmsRequested) {
      if (roomSettings.sms_notifications_enabled === false) {
        smsReason = 'Text Messages Are Off In Settings';
      } else if (!isTwilioConfigured()) {
        smsReason = 'Twilio SMS Is Not Configured';
      } else {
        const phone = await resolveVerifiedPlayerPhone(supabase, {
          venueId: game.venue_id,
          memberId: resolvedMemberId,
          playerName: resolvedPlayerName,
        });
        if (!phone) {
          smsReason = 'No Verified Phone Number On File';
        } else {
          const destCheck = checkSmsDestination(phone);
          if (!destCheck.ok) {
            smsReason = 'Player Phone Is Not Eligible For SMS';
          } else if (await isSmsNumberSuppressed(supabase, phone)) {
            smsReason = 'Player Phone Is Carrier-Suppressed';
          } else {
            const globalGate = await globalSendAllowed(supabase);
            if (globalGate !== 'ok') {
              smsReason = globalGate === 'limited'
                ? 'SMS Rate Limit Reached'
                : 'SMS Guard Temporarily Unavailable';
            } else {
              const smsText = `Club Commander: ${resolvedPlayerName}, Your Must-Move Seat Is Open At Table ${resolvedDestTable}${destinationSeat ? ` Seat ${destinationSeat}` : ''}. Please Move Within ${graceMinutes} ${graceMinutes === 1 ? 'Minute' : 'Minutes'}.`;
              const smsRes = await sendSMS(phone, smsText, {
                sb: supabase,
                statusCallback: smsStatusCallbackUrl(),
              });
              if (smsRes?.success) {
                smsSent = true;
                smsReason = null;
              } else {
                smsReason = smsRes?.suppressed
                  ? 'Player Phone Is Carrier-Suppressed'
                  : 'SMS Delivery Unavailable';
              }
            }
          }
        }
      }
    }

    // 4. Persist must_move_notice inside commander_games.settings (preserving existing keys)
    const nowMs = Date.now();
    const notifiedAtIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + graceMinutes * 60 * 1000).toISOString();

    const existingSettings =
      game.settings && typeof game.settings === 'object' && !Array.isArray(game.settings)
        ? { ...game.settings }
        : {};

    const notice = {
      player_name: resolvedPlayerName,
      seat_number: resolvedSeatNumber,
      seat_id: resolvedSeatId,
      destination_table: resolvedDestTable,
      ...(destinationSeat ? { destination_seat: destinationSeat } : {}),
      notified_at: notifiedAtIso,
      grace_minutes: graceMinutes,
      expires_at: expiresAtIso,
      sms_sent: smsSent,
    };

    const nextSettings = {
      ...existingSettings,
      must_move_notice: notice,
    };

    const { data: updatedGame, error: updateErr } = await supabase
      .from('commander_games')
      .update({ settings: nextSettings })
      .eq('id', game.id)
      .eq('venue_id', game.venue_id)
      .select('id, settings')
      .maybeSingle();

    if (updateErr || !updatedGame) {
      console.error('[must-move-notify] Failed updating game settings:', updateErr?.message || updateErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Save Must-Move Notification' },
      });
    }

    // 5. Log to commander_activity_log (never include raw phone number)
    const { error: actErr } = await supabase.from('commander_activity_log').insert({
      venue_id: game.venue_id,
      actor_id: staff.id && UUID_RE.test(String(staff.id)) ? staff.id : null,
      actor_name: staff.display_name || staff.name || 'Floor Staff',
      event_type: 'must_move_notified',
      table_number: sourceTableNumber,
      member_id: resolvedMemberId,
      message: `Notified ${resolvedPlayerName} (Seat ${resolvedSeatNumber}) To Move To Table ${resolvedDestTable}`,
      detail: `${graceMinutes} Min Grace Window${smsSent ? ' · SMS Sent' : ''}`,
      metadata: {
        game_id: game.id,
        player_name: resolvedPlayerName,
        seat_number: resolvedSeatNumber,
        destination_table: resolvedDestTable,
        grace_minutes: graceMinutes,
        notified_at: notifiedAtIso,
        expires_at: expiresAtIso,
        sms_requested: sendSmsRequested,
        ...(fromFeederAlert ? { source: 'feeder_alert', destination_seat: destinationSeat } : {}),
        sms_sent: smsSent,
        sms_reason: smsReason,
      },
    });
    if (actErr) {
      console.warn('[must-move-notify] Activity log insert warning:', actErr.message || actErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        notified: true,
        game_id: game.id,
        must_move_notice: notice,
        sms_sent: smsSent,
        ...(smsReason ? { reason: smsReason } : {}),
        message: smsSent
          ? `Notified ${resolvedPlayerName} Via SMS (${graceMinutes} Min Grace)`
          : `Notified ${resolvedPlayerName} (${graceMinutes} Min Grace)`,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[must-move-notify] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[must-move-notify] Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
