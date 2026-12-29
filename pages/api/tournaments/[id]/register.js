/**
 * Tournament Registration API
 * POST /api/commander/tournaments/:id/register
 * DELETE /api/commander/tournaments/:id/register
 * 
 * Push Notifications: Fires registration confirmation to player
 * Auto-Stories: Creates "Just registered" story
 */
import { createHash, randomUUID } from 'crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, verifyPin } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, hasRole, CASHIER_VIEW_ROLES, MANAGER_ROLES } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import {
  sendPushNotification,
  isOneSignalConfigured
} from '../../../../src/lib/commander/pushNotifications';
import { logAction } from '../../../../src/lib/commander/audit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { claimOpenSeat, LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import { joinAlternatesIfFloorFull, readAlternates } from '../../../../src/lib/commander/alternateQueue';
import { isUniqueViolation, conflictError } from '../../../../src/lib/commander/dbErrors';
import { isLiveEntryIdentityConflict } from '../../../../src/lib/commander/liveEntryIdentity';
import {
  BUY_IN_PAYMENT_METHODS,
  BUY_IN_PAYMENT_TEXT
} from '../../../../src/lib/commander/paymentMethods';
import { denyCrossVenue, isSameVenue } from '../../../../src/lib/commander/venueScope';
import { businessDayStartISO } from '../../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { displayPlayLevelNumber } from '../../../../src/lib/parseBlindStructure';
import { dayIsBagged, isInProgress, registrationRefusal } from '../../../../src/lib/commander/registrationWindow';
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../../src/lib/commander/selfExclusionGuard';
import { checkActiveFinancialHold, FINANCIAL_HOLD_MESSAGE } from '../../../../src/lib/commander/financialHolds';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { LIVE_ENTRY_STATUSES } from '../../../../src/lib/commander/tournamentEntryStatus';
import { isUnpaidSelfRegistration } from '../../../../src/lib/commander/checkinCode';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { resolveMemberCashTag, placeMemberTag } from '../../../../src/lib/commander/cashMemberTag';
import { memberTagOf } from '../../../../src/lib/commander/cashMemberTag';
import {
  checkExpiredIdStop, readIdExpiredOverrideReason, recordExpiredIdOverride, withIdExpiredOverrideMarker, OVERRIDE_NOT_RECORDED,
} from '../../../../src/lib/commander/expiredIdStop';
import { resolveApprovingStaff } from '../../../../src/lib/commander/dualCustody';
import { awardTournamentEntryComp } from '../../../../src/lib/commander/compRateEarning';
import { lookupVenueMemberByScan, checkMemberScanEligibility } from '../../../../src/lib/commander/memberQrLookup';
import { emitBlockedScanSecurityAlert } from '../../../../src/lib/commander/blockedScanAlert';
import { broadcastTableSync } from '../../../../src/lib/commander/tableTabletAuth';
import { issueTournamentTicket } from '../../../../src/lib/commander/tournamentTicketToken';
import { resolveAuditActor } from '../../../../src/lib/commander/auditActor';
import {
  evaluateFreerollQualification,
  reconcileSplitTenderSettlement,
} from '../../../../src/lib/commander/tournamentAnalytics';
import {
  buildPreRegistrationFastTrackToken,
  verifyPreRegistrationFastTrackToken,
  evaluateTagTeamRosterState,
  findPlayerSeatAssignment,
} from '../../../../src/lib/commander/tournamentOperationsWave5';
import {
  computeLiveSeatAvailabilityMeter,
  detectTournamentIntegrityAnomalies,
} from '../../../../src/lib/commander/tournamentOperationsWave6';
import {
  evaluateEarlyBirdAndBubbleProtection,
  evaluateAlternatesQueue,
} from '../../../../src/lib/commander/tournamentOperationsWave8';
import { unregisterPlayer } from './entries';
import {
  DEALER_BONUS_NOTE,
  isPlainSettlement,
  settleBuyIn,
  settlementOfEntry,
} from '../../../../src/lib/commander/tournamentBuyInSettlement';
import { claimVoucher, readIssuedVoucher, releaseVoucher } from '../../../../src/lib/commander/crossVenueVouchers';
import { applyTournamentSettingsPatch } from '../../../../src/lib/commander/tournamentSettingsPatch';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { UUID_RE, isValidRouteUuid } from '../../../../src/lib/commander/uuidGuard';

export { UUID_RE };

function pagedQuery(buildQuery) {
  return readAllPages(buildQuery).then(
    (r) => ({ data: r.rows, error: null }),
    (error) => ({ data: null, error }),
  );
}



const REGISTER_POST_ROLES = [...CASHIER_VIEW_ROLES, 'td'];
const FREEROLL_OVERRIDE_ROLES = [...MANAGER_ROLES, 'gm'];

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/register');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    // Auth guard: require staff auth
    const _staff = await guardStaff(req, res);
    if (!_staff) return;
    res.setHeader('Cache-Control', 'private, no-store');

    const { id } = req.query;
    if (!isValidRouteUuid(id, { allowLegacyTestStub: true })) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Tournament UUID Is Required' },
      });
    }

    if (req.method === 'GET') {
      return handleFindMySeat(req, res, id, _staff);
    } else if (req.method === 'POST') {
      if (denyUnlessRole(res, _staff, REGISTER_POST_ROLES, 'Registering Tournament Players')) return;
      return handleRegister(req, res, id, _staff);
    } else if (req.method === 'DELETE') {
      return handleUnregister(req, res, id, _staff);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

// 2026-08-22: commander_tournament_entries.payment_method and
// commander_cash_transactions.payment_method are guarded by CHECK constraints
// that are now IDENTICAL - both accept the same eight values, verified live.
//
// The two hand-maintained lists that used to sit here were both stale. The
// cash-drawer one carried four values and the comment beside it claimed that
// column's CHECK was "narrower"; it is not, and has not been since the
// migration that widened it. The effect was silent: a buy-in genuinely taken
// on chips, credit or by transfer fell through the includes() below and was
// FILED AS CASH, so the reconciliation's by-payment-method breakdown did not
// match what the cage actually did. Nothing errored.
//
// Both now come from the single shared vocabulary.
// 2026-12-24 (owner): a player pays an entry in cash or chips, nothing else.
const ENTRY_PAYMENT_METHODS = BUY_IN_PAYMENT_METHODS;

// registerPlayerForTournament returns a { status, body } pair instead of
// writing to `res`, so the same code path serves the HTTP route AND the
// waitlist conversion route (which registers several players in one request).
const _result = (status, body) => ({ status, body });

// ── REGISTRATION OPERATION IDENTITY (2026-12-17) ─────────────────────────
// `idempotency_key` (same body field rebuy and add-on accept) names ONE
// registration attempt. The key is turned into the entry's primary key, so
// the database itself refuses a second row for the same attempt - no schema
// change, and it holds for a walk-up with no account and no member card.
// The key and a fingerprint of who it was for are kept in entry.metadata, and
// the buy-in row carries `tournament_register:<entry id>` in the existing
// uniquely indexed commander_cash_transactions.idempotency_key, so the charge
// can exist only once per entry. A repeat answers with the ORIGINAL entry
// (200, replayed: true).
const MAX_IDEMPOTENCY_KEY_LENGTH = 200;

/** Deterministic v4-shaped UUID for (tournament, key). */
export function registrationEntryIdForKey(tournamentId, idempotencyKey) {
  const hex = createHash('sha256')
    .update(`tournament_register:${tournamentId}:${idempotencyKey}`)
    .digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Who the keyed attempt was for, so a key reused for someone else is refused. */
function registrationFingerprint(body) {
  const text = (v) => (typeof v === 'string' ? v.trim() : (v == null ? '' : String(v)));
  return createHash('sha256').update(JSON.stringify([
    text(body?.player_id),
    text(body?.member_id),
    text(body?.player_name).toLowerCase(),
    text(body?.qr_code),
    text(body?.reentry_of),
  ])).digest('hex').slice(0, 32);
}

const buyInChargeKey = (entryId) => `tournament_register:${entryId}`;

/**
 * The buy-in row's note. `memberTag` is the tag the database confirmed for
 * this venue (resolveMemberCashTag in cashMemberTag.js, 2026-12-18), never a
 * request field: the ledger's own [MEMBER:<id>] tag, so the buy-in is in the
 * member's by-id Title 31 total and history (2026-12-17; it used to carry a
 * name only). placeMemberTag puts it FIRST because two readers anchor on the
 * note's END: directorDesk.originalBuyIn and entries/[entryId]/receipt.js
 * ("... (ID: <entry>)").
 */
export function buyInChargeNotes({ tournament, entry, memberTag = '', leg = null }) {
  const name = tournament.name || 'Tournament';
  const text = leg?.kind === 'dealer_bonus'
    ? `${DEALER_BONUS_NOTE}: ${name} (ID: ${entry.id})`
    : `Tournament: ${name} (Buy-In: $${leg ? leg.buyin : (tournament.buyin_amount || 0)}, Fee: $${leg ? leg.fee : (tournament.buyin_fee || 0)}) (ID: ${entry.id})`;
  return placeMemberTag(text, memberTag);
}

/**
 * Write what was collected for an entry: one row for each leg of its
 * settlement (tournamentBuyInSettlement.js), all in one insert, so the money is
 * recorded whole or not at all. The member tag is resolved first by the
 * database's one rule (this venue's member, else the single member on the
 * player's account); a failed lookup is returned as the error and nothing is
 * written. With a charge key the row is claimed on the unique idempotency_key
 * index: a second writer for the same entry is refused by the database and
 * answers from the row that is already there.
 */
async function recordBuyInCharge({ tournament, tournamentId, entry, playerName, settlement, staff, chargeKey = null, memberId = null, playerId = null, idExpiredOverride = false }) {
  let memberTag = '';
  try {
    memberTag = await resolveMemberCashTag(getSupabase(), tournament.venue_id, { memberId, playerId });
  } catch (tagError) {
    return { error: tagError, alreadyRecorded: false };
  }
  if (settlement.legs.length === 0) return { error: null, alreadyRecorded: false };
  const { error } = await getSupabase().from('commander_cash_transactions').insert(settlement.legs.map((leg, i) => {
    const notes = buyInChargeNotes({ tournament, entry, memberTag, leg });
    return {
      venue_id: tournament.venue_id,
      tournament_id: tournamentId,
      player_name: playerName,
      // The type column has no dealer bonus; its note names it.
      type: leg.kind === 'dealer_bonus' ? 'add_on' : 'buy_in',
      amount: leg.amount,
      payment_method: leg.payment_method,
      // 2026-07-25 audit fix: _staff is out of scope here; use the staff param
      processed_by: staff.id || null,
      notes: idExpiredOverride ? withIdExpiredOverrideMarker(notes, 500) : notes,
      // The first row keeps the key every reader knows; the others add a number.
      ...(chargeKey ? { idempotency_key: i === 0 ? chargeKey : `${chargeKey}:${i + 1}` } : {}),
    };
  }));
  if (error && chargeKey && isUniqueViolation(error)) {
    const { data: recorded, error: lookupError } = await getSupabase()
      .from('commander_cash_transactions')
      .select('id')
      .eq('idempotency_key', chargeKey)
      .maybeSingle();
    if (!lookupError && recorded?.id) return { error: null, alreadyRecorded: true };
  }
  return { error: error || null, alreadyRecorded: false };
}

/**
 * Answer a repeated keyed registration from the entry it already created.
 * Returns null when this key has not created an entry in this tournament.
 * Never creates an entry. It completes the buy-in row only when the first
 * attempt committed the entry and then failed before the charge was written.
 */
async function replayKeyedRegistration({ tournament, tournamentId, operation, staff, playerName }) {
  if (!operation) return null;
  const { data: saved, error: lookupError } = await getSupabase()
    .from('commander_tournament_entries')
    .select()
    .eq('tournament_id', tournamentId)
    .eq('id', operation.entryId)
    .maybeSingle();
  if (lookupError) {
    console.error('[tournaments/register] idempotency lookup failed', {
      tournamentId, entry_id: operation.entryId, code: lookupError.code, message: lookupError.message,
    });
    return _result(503, {
      success: false,
      error: { code: 'GATE_CHECK_FAILED', message: 'Registration Checks Could Not Be Completed. Please Try Again.' },
    });
  }
  if (!saved) return null;
  const savedMeta = (saved.metadata && typeof saved.metadata === 'object') ? saved.metadata : {};
  // A row with this id that this key did not create (a ticket submitted
  // without a key) keeps the existing ticket handling.
  if (savedMeta.idempotency_key !== operation.key) return null;
  if (savedMeta.idempotency_fingerprint && savedMeta.idempotency_fingerprint !== operation.fingerprint) {
    return _result(409, {
      success: false,
      error: {
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This Registration Was Already Submitted For A Different Player. Start A New Registration.',
      },
    });
  }
  if (saved.status === 'cancelled') {
    return _result(409, {
      success: false,
      error: {
        code: 'REGISTRATION_CANCELLED',
        message: 'This Registration Was Cancelled After It Was Submitted. Start A New Registration.',
      },
    });
  }

  // What the first attempt settled, not today's price at full.
  const settlement = settlementOfEntry(saved, tournament);
  // A converted online entry committed its receipt inside the conversion RPC.
  if (settlement.due > 0 && !savedMeta.converted_from_entry_id) {
    const charge = await recordBuyInCharge({
      tournament, tournamentId, entry: saved,
      playerName: playerName || saved.player_name || 'Unknown Player',
      settlement,
      staff, chargeKey: buyInChargeKey(saved.id),
      // The member the first attempt verified and stored on the entry,
      // re-confirmed for this venue by the database's one rule.
      memberId: savedMeta.member_id || null,
      playerId: saved.player_id || null,
    });
    if (charge.error) {
      console.error('[tournaments/register] replay could not confirm the buy-in row', {
        tournamentId, entry_id: saved.id, code: charge.error.code, message: charge.error.message,
      });
      return _result(500, { success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Register' } });
    }
    if (!charge.alreadyRecorded) {
      console.warn('[tournaments/register] replay completed a buy-in row the first attempt did not write', {
        tournamentId, entry_id: saved.id,
      });
    }
  }

  const isReentry = savedMeta.is_reentry === true;
  const isAlternate = saved.status === 'alternate';
  const seatAssignment = (saved.table_number != null && saved.seat_number != null)
    ? { table_number: saved.table_number, seat_number: saved.seat_number }
    : null;
  const registeredWord = isReentry ? 'Re-Entered' : 'Registered';
  return _result(200, {
    success: true,
    data: {
      entry: saved,
      replayed: true,
      seat_ticket: issueTournamentTicket({ venueId: tournament.venue_id, tournamentId, entryId: saved.id }) || undefined,
      is_alternate: isAlternate || undefined,
      seat_assignment: seatAssignment || undefined,
      is_reentry: isReentry ? true : undefined,
      reentry_of: isReentry ? (savedMeta.reentry_of || undefined) : undefined,
      message: isAlternate
        ? 'Field Is Full. Player Added To The Alternates List.'
        : seatAssignment
          ? `${registeredWord} And Seated At Table ${seatAssignment.table_number}, Seat ${seatAssignment.seat_number}.`
          : `${registeredWord}.`
    }
  });
}

/**
 * Resolve the verified staff session to a real commander_staff.id.
 * verifyStaffSession can return a SYNTHETIC owner object whose `id` is an auth
 * user id, not a commander_staff row - writing that into cashier_staff_id would
 * violate the FK and reject the entire registration insert. Returns null when
 * the session does not map to a real staff row (attribution left NULL rather
 * than faked).
 */
async function resolveCashierStaffId(staff) {
  if (!staff?.id) return null;
  const { data, error } = await getSupabase()
    .from('commander_staff')
    .select('id')
    .eq('id', staff.id)
    .maybeSingle();
  if (error) {
    console.error('[tournaments/register] commander_staff lookup failed', {
      staff_id: staff.id, code: error.code, message: error.message, details: error.details,
    });
    return null;
  }
  if (!data) {
    console.warn('[tournaments/register] staff session did not resolve to a commander_staff row; leaving cashier_staff_id NULL', { staff_id: staff.id });
    return null;
  }
  return data.id;
}

async function handleFindMySeat(req, res, tournamentId, staff) {
  if (!tournamentId) {
    return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
  }
  const { data: tournament, error: tErr } = await getSupabase()
    .from('commander_tournaments')
    .select('id, venue_id, name, max_entries, tables_remaining, players_remaining, settings')
    .eq('id', tournamentId)
    .maybeSingle();
  if (tErr) {
    return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Tournament' } });
  }
  if (!tournament) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
  }
  if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

  const { data: seatedRows, error: sErr } = await pagedQuery(() =>
    getSupabase()
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, table_number, seat_number, current_chips, status')
      .eq('tournament_id', tournamentId)
      .in('status', [...LIVE_SEAT_STATUSES, 'alternate']),
  );
  if (sErr) {
    return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Seat Assignments' } });
  }

  const tSettings = (tournament.settings && typeof tournament.settings === 'object') ? tournament.settings : {};
  const zones = Array.isArray(tSettings.wave5_zones) ? tSettings.wave5_zones : [];
  const zoneNameById = new Map(zones.map((z) => [String(z.id), z.name || String(z.id)]));
  const tableZones = (tSettings.table_zones && typeof tSettings.table_zones === 'object') ? tSettings.table_zones : {};

  const liveSeatedRows = (seatedRows || []).filter((e) => LIVE_SEAT_STATUSES.includes(e.status));
  const alternatesWaiting = (seatedRows || []).filter((e) => e.status === 'alternate').length;
  const seats = liveSeatedRows
    .filter((e) => Number(e.table_number) > 0)
    .map((e) => {
      const zId = tableZones[String(e.table_number)] || 'main';
      return {
        player_id: e.player_id || e.id,
        seat_code: e.id,
        player_name: e.player_name || 'Player',
        table_number: Number(e.table_number),
        seat_number: Number(e.seat_number) || 0,
        zone_name: zoneNameById.get(String(zId)) || 'Main Room',
        chip_count: Number(e.current_chips) || 0,
      };
    });

  const tableMax = Math.max(2, Number(tSettings.table_max) || 9);
  const totalSeatsConfigured = Number(tSettings.wave6_total_seats_configured)
    || Number(tournament.max_entries)
    || (Math.max(1, Number(tournament.tables_remaining) || Math.ceil(Math.max(1, seats.length) / tableMax)) * tableMax);
  const wave6SeatAvailability = computeLiveSeatAvailabilityMeter({
    totalSeatsConfigured,
    seatedPlayers: seats.length,
    alternatesWaiting,
    avgBustsPerHour: Number(tSettings.wave6_avg_busts_per_hour) || 12,
  });
  const wave8StateGet = (tSettings.wave8_state && typeof tSettings.wave8_state === 'object' && !Array.isArray(tSettings.wave8_state))
    ? tSettings.wave8_state
    : {};
  const wave8AlternatesGet = (seatedRows || [])
    .filter((e) => e.status === 'alternate')
    .map((e) => ({ id: e.id, player_name: e.player_name || 'Alternate', status: 'waiting' }));
  const wave8AlternatesQueueGet = evaluateAlternatesQueue(wave8AlternatesGet, {
    now_ms: Date.now(),
    callout_window_seconds: Number(wave8StateGet.callout_window_seconds) || 300,
    open_seats: Math.max(0, totalSeatsConfigured - seats.length),
  });

  const query = String(req.query.find_my_seat ?? req.query.q ?? req.query.query ?? '').trim();
  const matches = findPlayerSeatAssignment(seats, query);
  return res.status(200).json({
    success: true,
    data: {
      tournament_id: tournament.id,
      query,
      matches,
      count: matches.length,
      wave6_seat_availability: wave6SeatAvailability,
      wave8_alternates_queue: wave8AlternatesQueueGet,
    },
  });
}

async function handleRegister(req, res, tournamentId, staff) {
  if (req.body?.action === 'issue_pre_reg_token') {
    if (!tournamentId) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
    }
    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, name, buyin_amount, buyin_fee, flight_label, settings')
      .eq('id', tournamentId)
      .maybeSingle();
    if (tErr) {
      return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Load Tournament' } });
    }
    if (!tournament) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const token = buildPreRegistrationFastTrackToken({
      venueId: tournament.venue_id,
      tournamentId: tournament.id,
      playerName: req.body.player_name || '',
      flightLabel: req.body.flight_label || tournament.flight_label || 'Flight A',
      waiverAccepted: Boolean(req.body.waiver_accepted),
      waiverVersion: req.body.waiver_version || 'TDA-2026-V1',
      buyinAmount: req.body.buyin_amount ?? ((Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0)),
    });

    const patched = await applyTournamentSettingsPatch(getSupabase(), {
      tournamentId: tournament.id,
      venueId: tournament.venue_id,
      computePatch: (fresh) => {
        const existingTokens = Array.isArray(fresh.wave5_pre_reg_tokens) ? fresh.wave5_pre_reg_tokens : [];
        const nextTokens = [
          ...existingTokens.filter((t) => t?.token_code !== token.token_code),
          { ...token, issued_at: new Date().toISOString(), issued_by: staff.id || null },
        ].slice(-500);
        return { wave5_pre_reg_tokens: nextTokens };
      },
    });
    if (patched.notFound) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
    }
    if (patched.conflict) {
      return res.status(409).json({ success: false, error: { code: 'TOURNAMENT_CHANGED', message: 'Tournament Settings Changed Concurrently. Please Retry.' } });
    }
    if (patched.error) {
      console.error('[tournaments/register] pre-reg token persist failed:', patched.error.message || patched.error);
      return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Persist Pre-Registration Token' } });
    }

    return res.status(201).json({
      success: true,
      data: { pre_reg_token: token },
    });
  }

  const result = await registerPlayerForTournament({
    tournamentId,
    body: req.body || {},
    staff,
    req
  });
  return res.status(result.status).json(result.body);
}

/**
 * Register one player into one tournament.
 *
 * Extracted from the POST handler (2026-08-20) so the waitlist conversion
 * route can reuse it instead of re-implementing capacity checks, the
 * self-exclusion gate, spending limits, the cash-drawer write, the late-reg
 * cutoff and the auto-seat. Every one of those is a rule the cage depends on;
 * a second copy would drift.
 *
 * Returns { status, body } instead of writing to `res` so it can be called
 * from another route in a loop.
 *
 * @param {object}   args
 * @param {string}   args.tournamentId
 * @param {object}   args.body   - the register payload (player_id, payment_method, reentry_of, as_alternate, player_name)
 * @param {object}   args.staff  - the verified staff session
 * @param {object}   args.req    - the original request, for audit attribution
 * @param {Function} [args.atomicWrite] - Add Member bundle checkout only
 *   (members/enroll.js). Called with { tournament } in place of the entry
 *   insert AND the buy-in cash row, after every gate has passed. It writes both
 *   in one database transaction (commander_enroll_member_bundle) and resolves
 *   to { data: entry, error }. An error carrying `bundleResult` is returned as
 *   is, before any seat, comp or push. Only a plain first buy-in at the listed
 *   price is taken this way; anything else is refused before any write.
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function registerPlayerForTournament({ tournamentId, body = {}, staff, req, atomicWrite = null }) {
  if (staff && staff !== true && !hasRole(staff, REGISTER_POST_ROLES)) {
    return _result(403, {
      success: false,
      error: { code: 'FORBIDDEN', message: 'Registering Tournament Players Is Not Available For Your Role' },
    });
  }
  // The registration screen reuses one UUID for repeated submissions of the
  // same ticket. The entry primary key rejects the second insert before any
  // cash or seat side effects, including for a walk-in with no player_id.
  const ticketId = body.registration_id;
  if (ticketId !== undefined && (typeof ticketId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ticketId))) {
    return _result(400, { success: false, error: { code: 'INVALID_TICKET', message: 'Invalid Registration ID' } });
  }
  // Optional operation identity for this registration attempt (see the
  // REGISTRATION OPERATION IDENTITY note above). Read from the BODY only: the
  // waitlist conversion registers several players in one request, so a
  // request header could never name one registration.
  const rawIdempotencyKey = body?.idempotency_key;
  let operation = null;
  if (rawIdempotencyKey !== undefined && rawIdempotencyKey !== null) {
    const key = typeof rawIdempotencyKey === 'string' ? rawIdempotencyKey.trim() : '';
    if (!key || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      return _result(400, {
        success: false,
        error: { code: 'INVALID_IDEMPOTENCY_KEY', message: `idempotency_key Must Be A String Of 1 To ${MAX_IDEMPOTENCY_KEY_LENGTH} Characters` },
      });
    }
    operation = {
      key,
      entryId: ticketId || registrationEntryIdForKey(tournamentId, key),
      fingerprint: registrationFingerprint(body),
    };
  }
  const rawPlayerId = body?.player_id;
  let player_id = (typeof rawPlayerId === 'string' && rawPlayerId.trim()) ? rawPlayerId.trim() : null;
  let trimmedName = typeof body?.player_name === 'string' ? body.player_name.trim() : '';
  let trimmedPhone = typeof body?.player_phone === 'string' ? body.player_phone.trim() : '';
  const rawQrCode = typeof body?.qr_code === 'string' ? body.qr_code.trim() : '';

  // payment_method is optional. Reject an unknown value outright rather than
  // silently coercing it - a wrong payment method on a money row is worse than
  // a missing one.
  const rawPaymentMethod = body?.payment_method;
  let paymentMethod = null;
  if (rawPaymentMethod !== undefined && rawPaymentMethod !== null && rawPaymentMethod !== '') {
    if (!ENTRY_PAYMENT_METHODS.includes(rawPaymentMethod)) {
      return _result(400, {
        success: false,
        error: {
          code: 'INVALID_PAYMENT_METHOD',
          message: BUY_IN_PAYMENT_TEXT,
        },
      });
    }
    paymentMethod = rawPaymentMethod;
  }

  if (!player_id && !trimmedName && !rawQrCode) {
    return _result(400, {
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Player ID, Player Name, Or QR Code Required' }
    });
  }

  // RE-ENTRY vs REBUY (2026-08-20)
  //
  // A REBUY tops up the SAME entry: same row, rebuy_count + 1, one entry in the
  // field. It lives at entries/[entryId]/rebuy.
  //
  // A RE-ENTRY is a brand new entry after a bust: a NEW row with its own
  // starting stack, counting as an ADDITIONAL entry toward the prize pool. The
  // busted row is left exactly as it is, so it keeps its finish_position and any
  // payout already recorded against it.
  //
  // The floor screens already routed Re-Entry here, but they sent nothing to say
  // so: the new row was indistinguishable from a first-time registration and the
  // two entries were never linked. reentry_of carries the busted entry's id, is
  // validated below, and is stamped on the new row.
  const reentryOf = (typeof body?.reentry_of === 'string' && body.reentry_of.trim())
    ? body.reentry_of.trim()
    : null;

  try {
    // Get tournament details
    const { data: tournament, error: tError } = await getSupabase()
      .from('commander_tournaments')
      .select('*')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tError || !tournament) {
      return _result(404, {
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    // Venue scope. This function returns a { status, body } pair rather than
    // writing to `res` (it also serves the waitlist-conversion route), so the
    // shared denyCrossVenue guard cannot be used here - the predicate is.
    // A staff session for one room must never register a player into another
    // room's event, or put that room's cash in this drawer.
    if (!isSameVenue(staff, tournament)) {
      return _result(403, {
        success: false,
        error: { code: 'WRONG_VENUE', message: 'Tournament Belongs To A Different Venue' }
      });
    }

    // A repeated keyed attempt is answered from the entry it already created,
    // before any gate: the first attempt passed them, and "Already Registered"
    // or "Registration Is Closed" for a registration that DID go through reads
    // as a failure and invites a second collection at the window.
    const replayContext = { tournament, tournamentId, operation, staff, playerName: trimmedName };
    const earlyReplay = await replayKeyedRegistration(replayContext);
    if (earlyReplay) return earlyReplay;

    const refusal = registrationRefusal(tournament);
    if (refusal) return _result(400, { success: false, error: refusal });

    // Optional direct member QR scan resolution (strictly scoped to tournament.venue_id)
    let qrMatchedMember = null;
    if (rawQrCode) {
      const qrLookup = await lookupVenueMemberByScan(getSupabase(), {
        venueId: tournament.venue_id,
        rawInput: rawQrCode,
        detectOtherClubQr: true,
      });
      if (!qrLookup.ok) {
        if (qrLookup.code === 'CARD_REVOKED' || qrLookup.code === 'CARD_REPLACED') {
          await emitBlockedScanSecurityAlert(getSupabase(), {
            venueId: tournament.venue_id,
            code: qrLookup.code,
            tableNumber: 0,
            doorLabel: 'Tournament Registration',
          });
        }
        return _result(qrLookup.status, {
          success: false,
          error: {
            code: qrLookup.code || 'QR_LOOKUP_FAILED',
            message: qrLookup.error,
          },
        });
      }
      qrMatchedMember = qrLookup.member;
      const qrStatus = String(qrMatchedMember.membership_status || '').toLowerCase();
      if (qrStatus === 'banned') {
        await emitBlockedScanSecurityAlert(getSupabase(), {
          venueId: tournament.venue_id,
          code: 'MEMBER_BANNED',
          memberName: `${qrMatchedMember.first_name || ''} ${qrMatchedMember.last_name || ''}`.trim(),
          memberId: qrMatchedMember.id,
          tableNumber: 0,
          doorLabel: 'Tournament Registration',
        });
        return _result(403, {
          success: false,
          error: { code: 'MEMBER_BANNED', message: 'Member Is Banned From This Venue' },
        });
      }
      if (qrStatus === 'suspended') {
        return _result(403, {
          success: false,
          error: { code: 'MEMBER_SUSPENDED', message: 'Member Account Is Suspended' },
        });
      }
      if (!player_id && qrMatchedMember.user_id) player_id = String(qrMatchedMember.user_id);
      if (!trimmedName) {
        trimmedName = `${qrMatchedMember.first_name || ''} ${qrMatchedMember.last_name || ''}`.trim() || 'Member';
      }
      if (!trimmedPhone && qrMatchedMember.phone) trimmedPhone = String(qrMatchedMember.phone).trim();
    }

    // Validate the re-entry link before anything is written. A bad link is
    // rejected outright rather than quietly dropped: an unlinked re-entry looks
    // exactly like a first-time registration in every report.
    let priorEntry = null;
    if (reentryOf) {
      const { data: prior, error: priorErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, player_id, player_name, status, table_number, finish_position, payout_amount, metadata')
        .eq('id', reentryOf)
        .eq('tournament_id', tournamentId)
        .maybeSingle();

      if (priorErr) {
        console.error('[tournaments/register] reentry_of lookup failed', {
          tournamentId, reentry_of: reentryOf,
          code: priorErr.code, message: priorErr.message, details: priorErr.details,
        });
        return _result(500, {
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Read The Original Entry' }
        });
      }
      if (!prior) {
        return _result(404, {
          success: false,
          error: { code: 'ORIGINAL_ENTRY_NOT_FOUND', message: 'The Original Entry Was Not Found In This Tournament' }
        });
      }
      if ((prior.player_id && (!player_id || String(prior.player_id) !== String(player_id))) ||
          (prior.metadata?.member_id && body?.member_id && String(prior.metadata.member_id) !== String(body.member_id))) {
        return _result(400, {
          success: false,
          error: {
            code: 'REENTRY_PLAYER_MISMATCH',
            message: 'The Original Entry Belongs To A Different Player. Re-Entry Must Be For The Same Player.'
          }
        });
      }
      // Only a busted entry can be re-entered. A player who is still in the
      // event wants a REBUY (same entry, more chips), not a second entry.
      if (prior.status !== 'eliminated') {
        return _result(400, {
          success: false,
          error: {
            code: 'REENTRY_NOT_ELIGIBLE',
            message: `That Player Is Still In The Tournament (Status ${prior.status}). Use Rebuy Instead Of Re-Entry.`
          }
        });
      }
      priorEntry = prior;
    }

    // Resolve selectedMemberId BEFORE the parallel validation gates so that
    // linked player_id & phone are hydrated before duplicate, self-exclusion,
    // and daily spending-limit checks run.
    let venueMemberId = qrMatchedMember?.id || null;
    let resolvedMemberRow = qrMatchedMember || null;
    const selectedMemberId = body?.member_id || priorEntry?.metadata?.member_id;
    if (selectedMemberId && String(selectedMemberId) !== String(venueMemberId || '')) {
      const { data: memberRow, error: memberErr } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, user_id, phone, membership_status, notes')
        .eq('id', String(selectedMemberId))
        .maybeSingle();
      if (memberErr) return _result(503, { success: false, error: { code: 'MEMBER_LOOKUP_FAILED', message: 'Could Not Verify The Selected Member Card' } });
      if (!memberRow || String(memberRow.venue_id) !== String(tournament.venue_id)) {
        return _result(400, { success: false, error: { code: 'MEMBER_NOT_IN_VENUE', message: 'The Selected Member Card Is Not In This Club' } });
      }
      const memberStatus = String(memberRow.membership_status || '').toLowerCase();
      if (memberStatus === 'banned') {
        return _result(403, { success: false, error: { code: 'MEMBER_BANNED', message: 'Member Is Banned From This Venue' } });
      }
      if (memberStatus === 'suspended') {
        return _result(403, { success: false, error: { code: 'MEMBER_SUSPENDED', message: 'Member Account Is Suspended' } });
      }
      venueMemberId = memberRow.id;
      resolvedMemberRow = memberRow;
      if (!player_id && memberRow.user_id) player_id = String(memberRow.user_id);
      if (!trimmedPhone && memberRow.phone) trimmedPhone = String(memberRow.phone).trim();
    }

    // Parallel validation: existing registration, capacity, exclusions, and spending limits.
    // Walk-in players without a linked player_id still undergo the capacity check
    // while skipping account-scoped lookups (existing/exclusions/spending limits).
    const [existingResult, capacityResult, exclusionVerdict, limitsResult] = await Promise.all([
      player_id
        ? getSupabase()
            .from('commander_tournament_entries')
            .select('id, status, player_id, payment_method, cashier_staff_id, metadata, notes, registered_at')
            .eq('tournament_id', tournamentId)
            .eq('player_id', player_id)
            .not('status', 'in', '("eliminated","cancelled")')
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      getSupabase()
        .from('commander_tournament_entries')
        .select('id', { count: 'exact', head: true })
        .eq('tournament_id', tournamentId)
        // Field size against max_entries. A 'bagged' player still occupies an
        // entry in the event, so they count: without this a multi-day field
        // would appear to have room and the room could oversell Day 2.
        .in('status', LIVE_ENTRY_STATUSES)
        .limit(100),
      player_id
        ? checkPlayerSelfExclusion(getSupabase(), {
            venueId: tournament.venue_id,
            playerId: player_id,
          })
        : Promise.resolve({ excluded: false, unavailable: false, exclusion_type: null, expires_at: null }),
      player_id
        ? getSupabase()
            .from('commander_spending_limits')
            .select('daily_limit')
            .eq('player_id', player_id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null })
    ]);

    // ── EVERY ONE OF THESE FOUR GATES USED TO FAIL OPEN ───────────────────
    // supabase-js RESOLVES on a PostgREST error rather than rejecting, so
    // Promise.all above never throws. Each destructure below took `data` and
    // dropped `error`, which meant an errored query was indistinguishable from
    // a clean "nothing found":
    //
    //   capacity  -> count undefined; `undefined >= max_entries` is false, so
    //                the field cap was bypassed and the room oversold.
    //   exclusion -> undefined, so A SELF-EXCLUDED PLAYER WAS REGISTERED AND
    //                CHARGED. checkPlayerSelfExclusion avoids broken PostgREST
    //                `.gt.now()` syntax and signals `unavailable: true` on any
    //                lookup failure so this gate stays fail-closed.
    //   limits    -> undefined, so the daily spend limit was skipped entirely.
    //   existing  -> undefined, so a duplicate registration and a duplicate
    //                cash-drawer row both went through.
    //
    // A gate that cannot be evaluated is not a gate that passed. Refuse.
    const gateFailure = [
      ['existing registration', existingResult?.error],
      ['field capacity', capacityResult?.error],
      ['self-exclusion', exclusionVerdict?.unavailable ? { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } : null],
      ['spending limits', limitsResult?.error]
    ].find(([, err]) => !!err);

    if (gateFailure) {
      const [gateName, gateErr] = gateFailure;
      console.error('[tournaments/register] registration gate could not be evaluated', {
        tournamentId, player_id, gate: gateName,
        code: gateErr.code, message: gateErr.message, details: gateErr.details
      });
      return _result(503, {
        success: false,
        error: {
          code: 'GATE_CHECK_FAILED',
          message: 'Registration Checks Could Not Be Completed. Please Try Again.'
        }
      });
    }

    const { data: existing } = existingResult;
    // 2026-12-14 (Phase 6): a player who pre-registered online (an app entry
    // the cage has not taken money for) is not a duplicate. The cage taking
    // the buy-in converts that entry inside one database transaction with the
    // cash receipt. Anything else already live is a duplicate, as before.
    const convertingSelfRegistration = existing && isUnpaidSelfRegistration(existing) ? existing : null;
    // Taking that entry's money is a conversion, which the bundle does not do.
    if (atomicWrite && convertingSelfRegistration) {
      return _result(409, {
        success: false,
        error: { code: 'ONLINE_REGISTRATION_ON_FILE', message: 'This Player Already Registered Online. Sell The Membership Alone, Then Take The Buy-In At The Cashier.' }
      });
    }
    if (existing && !convertingSelfRegistration) {
      // The same keyed attempt, committed between the early lookup and here.
      const racedReplay = await replayKeyedRegistration(replayContext);
      if (racedReplay) return racedReplay;
      return _result(400, {
        success: false,
        error: { code: 'ALREADY_REGISTERED', message: 'Already Registered' }
      });
    }

    // Full field: instead of a hard reject, offer the alternates list
    // (TableCaptain waitlist behavior). The alternate pays now and is seated
    // automatically as seats free up during registration. Pass
    // as_alternate: false to keep the old hard-reject behavior.
    // The entry being converted is already counted in the field; it is the
    // same player taking the same place, not an extra one.
    const count = Math.max(0, (Number(capacityResult.count) || 0)
      - (convertingSelfRegistration && LIVE_ENTRY_STATUSES.includes(convertingSelfRegistration.status) ? 1 : 0));
    let registerAsAlternate = false;
    if (tournament.max_entries && count >= tournament.max_entries) {
      if (body?.as_alternate === false) {
        return _result(400, {
          success: false,
          error: { code: 'TOURNAMENT_FULL', message: 'Tournament Is Full' }
        });
      }
      registerAsAlternate = true;
    }
    // Anyone already waiting is ahead of a new buy-in, even if a chair just
    // opened. A player paying for the place they already hold keeps it.
    const holdsPlace = Boolean(convertingSelfRegistration) && LIVE_ENTRY_STATUSES.includes(convertingSelfRegistration.status);
    if (!registerAsAlternate && !holdsPlace) {
      const ahead = (await readAlternates(getSupabase(), tournamentId))
        .filter((e) => e.id !== convertingSelfRegistration?.id);
      if (ahead.length > 0 || convertingSelfRegistration?.status === 'alternate') {
        if (body?.as_alternate === false) {
          return _result(400, {
            success: false,
            error: { code: 'TOURNAMENT_FULL', message: 'Alternates Are Waiting For Seats' }
          });
        }
        registerAsAlternate = true;
      }
    }

    if (exclusionVerdict?.excluded) {
      return _result(403, {
        success: false,
        error: {
          code: 'SELF_EXCLUDED',
          message: 'You Have An Active Self-Exclusion And Cannot Register At This Time.',
          exclusion_type: exclusionVerdict.exclusion_type,
          expires_at: exclusionVerdict.expires_at
        }
      });
    }

    // Cross-channel member duplicate guard: always check existing live entries by
    // metadata.member_id whenever a club member card is linked (catches walk-in
    // vs QR/app double-registrations even when player_id is now hydrated).
    if (venueMemberId) {
      const { data: existingByMember, error: existingByMemberErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, status')
        .eq('tournament_id', tournamentId)
        .eq('metadata->>member_id', String(venueMemberId))
        .in('status', [...LIVE_ENTRY_STATUSES, 'alternate'])
        .limit(1);
      if (existingByMemberErr) {
        console.error('[tournaments/register] walk-in member_id duplicate check failed', {
          tournamentId, venueMemberId, code: existingByMemberErr.code, message: existingByMemberErr.message,
        });
        return _result(503, {
          success: false,
          error: {
            code: 'GATE_CHECK_FAILED',
            message: 'Registration Checks Could Not Be Completed. Please Try Again.',
          },
        });
      }
      if (existingByMember?.some((row) => row.id !== convertingSelfRegistration?.id)) {
        const racedReplay = await replayKeyedRegistration(replayContext);
        if (racedReplay) return racedReplay;
        return _result(400, {
          success: false,
          error: { code: 'ALREADY_REGISTERED', message: 'Already Registered' },
        });
      }
    }

    // Full fail-closed member eligibility check (member_id + player_id IN [user_id, id]
    // self-exclusions, banned/suspended status, and [SELF_EXCLUSION:...] note tags).
    const resolvedMemberRows = [
      qrMatchedMember,
      resolvedMemberRow && resolvedMemberRow !== qrMatchedMember ? resolvedMemberRow : null,
    ].filter(Boolean);
    for (const mRow of resolvedMemberRows) {
      const elig = await checkMemberScanEligibility(getSupabase(), {
        member: mRow,
        venueId: tournament.venue_id,
      });
      if (!elig.ok) {
        return _result(elig.status, {
          success: false,
          error: {
            code: elig.code,
            message: elig.error,
            ...(elig.exclusion?.exclusion_type ? { exclusion_type: elig.exclusion.exclusion_type } : {}),
            ...(elig.exclusion?.expires_at ? { expires_at: elig.exclusion.expires_at } : {}),
          },
        });
      }
    }

    // Secondary member/phone-level self-exclusion guardrail (catches walk-ins & member-status exclusions)
    if (trimmedPhone || venueMemberId) {
      const memberExclusion = await checkPlayerSelfExclusion(getSupabase(), {
        venueId: tournament.venue_id,
        memberId: venueMemberId,
        playerPhone: trimmedPhone || null,
      });
      if (memberExclusion.excluded) {
        return _result(403, {
          success: false,
          error: {
            code: 'SELF_EXCLUDED',
            message: 'You Have An Active Self-Exclusion And Cannot Register At This Time.',
            exclusion_type: memberExclusion.exclusion_type,
            expires_at: memberExclusion.expires_at,
          },
        });
      }
      // An exclusion record that cannot be read is a refusal, never a pass.
      if (memberExclusion.unavailable) {
        return _result(503, {
          success: false,
          error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
        });
      }
    }

    // P2-10: Delinquent Marker, NSF / Returned-ACH & Chargeback Cage Hold Gate
    if (venueMemberId || player_id) {
      const holdCheck = await checkActiveFinancialHold(getSupabase(), {
        venueId: tournament.venue_id,
        memberId: venueMemberId || null,
        playerId: player_id || null,
      });
      if (holdCheck.blocked) {
        if (holdCheck.unavailable) {
          return _result(503, {
            success: false,
            error: {
              code: 'FINANCIAL_HOLD_CHECK_UNAVAILABLE',
              message: 'Could Not Verify Cashier Hold Status. Please Try Again.',
            },
          });
        }
        return _result(403, {
          success: false,
          code: 'FINANCIAL_HOLD_ACTIVE',
          error: {
            code: 'FINANCIAL_HOLD_ACTIVE',
            message: FINANCIAL_HOLD_MESSAGE,
            holds: holdCheck.holds || [],
          },
        });
      }
    }

    const { data: limits } = limitsResult;

    if (limits?.daily_limit) {
      // Get today's tournament registrations total
      // Responsible gaming: "today" is the venue's business day from its local
      // midnight. The UTC date dropped everything spent before 6 PM Central
      // from the total after 6 PM, so the daily limit could be exceeded.
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), tournament.venue_id);
      const today = businessDayStartISO(new Date(), timeZone, rolloverHour);
      const { data: todayEntries, error: todayEntriesErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, total_invested')
        .eq('player_id', player_id)
        .gte('registered_at', today)
        .neq('status', 'cancelled');

      if (todayEntriesErr) {
        console.error('[register.js] Daily spend lookup error:', todayEntriesErr.message || todayEntriesErr);
        return _result(500, {
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Database Error' }
        });
      }

      const todaySpend = (todayEntries || []).filter((e) => e.id !== convertingSelfRegistration?.id)
        .reduce((sum, e) => sum + (Number(e.total_invested) || 0), 0);

      // The new charge is buy-in PLUS fee (total_invested on prior entries
      // includes the fee, so the comparison must too).
      const newCharge = (tournament.buyin_amount || 0) + (tournament.buyin_fee || 0);
      if (todaySpend + newCharge > limits.daily_limit) {
        return _result(403, {
          success: false,
          error: {
            code: 'LIMIT_EXCEEDED',
            message: `Registration Would Exceed Your Daily Limit Of $${limits.daily_limit}`,
            current_spend: todaySpend,
            limit: limits.daily_limit
          }
        });
      }
    }

    // Cross-Event Conflict Guard: detect if player is currently seated/active
    // in another running tournament at the same venue.
    let crossEventWarning = null;
    if (player_id) {
      try {
        const { data: otherEntries, error: ceErr } = await getSupabase()
          .from('commander_tournament_entries')
          .select('id, tournament_id, table_number, seat_number, status')
          .eq('player_id', player_id)
          .neq('tournament_id', tournamentId)
          .in('status', ['seated', 'active'])
          .limit(10);
        if (!ceErr && Array.isArray(otherEntries) && otherEntries.length > 0) {
          const otherIds = [...new Set(otherEntries.map((e) => e.tournament_id).filter(Boolean))];
          const { data: otherTourneys, error: otErr } = await getSupabase()
            .from('commander_tournaments')
            .select('id, name, venue_id, status')
            .in('id', otherIds)
            .eq('venue_id', tournament.venue_id)
            .in('status', ['running', 'paused', 'final_table']);
          if (!otErr && Array.isArray(otherTourneys) && otherTourneys.length > 0) {
            const conflictTourney = otherTourneys[0];
            const conflictEntry = otherEntries.find((e) => String(e.tournament_id) === String(conflictTourney.id));
            if (conflictEntry) {
              const seatPart = conflictEntry.table_number
                ? ` (Table ${conflictEntry.table_number}${conflictEntry.seat_number ? `, Seat ${conflictEntry.seat_number}` : ''})`
                : '';
              crossEventWarning = {
                tournament_id: conflictTourney.id,
                tournament_name: conflictTourney.name || 'Another Tournament',
                table_number: conflictEntry.table_number ?? null,
                seat_number: conflictEntry.seat_number ?? null,
                message: `Player Is Already Active In ${conflictTourney.name || 'Another Tournament'}${seatPart}.`,
              };
            }
          }
        }
      } catch (ceCatchErr) {
        console.warn('[register.js] Cross-event conflict check skipped:', ceCatchErr?.message || ceCatchErr);
      }
      if (crossEventWarning && body?.block_cross_event_conflict === true) {
        return _result(409, {
          success: false,
          error: {
            code: 'CROSS_EVENT_CONFLICT',
            message: crossEventWarning.message,
            conflict: crossEventWarning,
          },
        });
      }
    }

    // Dealer Bonus & Early Bird Chip Bonuses
    const dealerBonusCfg = tournament.settings?.dealer_bonus;
    const applyDealerBonus = Boolean(body?.dealer_bonus_paid === true && dealerBonusCfg?.enabled);
    const dealerBonusChips = applyDealerBonus ? Math.max(0, Number(dealerBonusCfg?.chips) || 0) : 0;
    const dealerBonusCost = applyDealerBonus
      ? Math.max(0, Number(dealerBonusCfg?.cost ?? dealerBonusCfg?.price ?? dealerBonusCfg?.amount) || 0)
      : 0;

    const earlyBirdCfg = tournament.settings?.early_bird_bonus;
    const currentPlayLevelForBonus = isInProgress(tournament)
      ? displayPlayLevelNumber(tournament.blind_structure, tournament.current_level || 0)
      : 1;
    const earlyBirdCutoff = Number(earlyBirdCfg?.cutoff_level ?? 1);
    const applyEarlyBird = Boolean(
      body?.early_bird_applied === true
      && earlyBirdCfg?.enabled
      && Number.isFinite(earlyBirdCutoff)
      && currentPlayLevelForBonus <= earlyBirdCutoff
    );
    const earlyBirdChips = applyEarlyBird ? Math.max(0, Number(earlyBirdCfg?.chips) || 0) : 0;

    const bonusChipsTotal = dealerBonusChips + earlyBirdChips;
    const baseStartingChips = Math.max(0, Number(tournament.starting_chips) || 0);
    const openingChips = baseStartingChips > 0 ? baseStartingChips + bonusChipsTotal : bonusChipsTotal;

    // Wave 4.7: Cash-Hours & League-Points Auto-Qualification Gate for Freerolls / Invitationals
    const freerollRules = tournament.settings?.freeroll_qualification;
    let freerollQualification = null;
    if (Number(freerollRules?.min_cash_hours) > 0 || Number(freerollRules?.min_league_points) > 0) {
      let memberIdForSessions = venueMemberId || null;
      if (!memberIdForSessions && player_id) {
        const { data: linkedMember, error: linkedMemberErr } = await getSupabase()
          .from('commander_members')
          .select('id')
          .eq('venue_id', tournament.venue_id)
          .eq('user_id', player_id)
          .maybeSingle();
        if (linkedMemberErr) {
          console.warn('[register.js] Freeroll member link lookup warning:', linkedMemberErr.message || linkedMemberErr);
        } else if (linkedMember?.id) {
          memberIdForSessions = linkedMember.id;
        }
      }

      let cashMinutesPlayed = 0;
      if (memberIdForSessions || player_id) {
        const lookbackDays = Number(freerollRules?.lookback_days);
        const sinceIso = Number.isFinite(lookbackDays) && lookbackDays > 0
          ? new Date(Date.now() - lookbackDays * 24 * 3600 * 1000).toISOString()
          : null;

        const { data: sessionRows, error: sessErr } = await pagedQuery(() => {
          let sessQuery = getSupabase()
            .from('commander_table_sessions')
            .select('id, member_id, duration_minutes, started_at, ended_at')
            .eq('venue_id', tournament.venue_id)
            .eq('member_id', memberIdForSessions || player_id);
          if (sinceIso) {
            sessQuery = sessQuery.gte('started_at', sinceIso);
          }
          return sessQuery;
        });
        if (sessErr) {
          console.warn('[register.js] Freeroll cash sessions lookup warning:', sessErr.message || sessErr);
        }

        const nowSessionMs = Date.now();
        for (const s of sessionRows || []) {
          const explicitMins = Number(s?.duration_minutes ?? s?.minutes_played ?? s?.minutes);
          if (Number.isFinite(explicitMins) && explicitMins > 0) {
            cashMinutesPlayed += explicitMins;
          } else if (s?.started_at) {
            const sMs = new Date(s.started_at).getTime();
            const eMs = s?.ended_at ? new Date(s.ended_at).getTime() : nowSessionMs;
            if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) {
              cashMinutesPlayed += Math.round((eMs - sMs) / 60000);
            }
          }
        }
      }

      const effectiveFreerollRules = {
        ...freerollRules,
        strict_qualification_only: freerollRules.strict_qualification_only !== undefined
          ? Boolean(freerollRules.strict_qualification_only)
          : ((Number(tournament.buyin_amount) || 0) <= 0),
      };
      const qual = evaluateFreerollQualification({
        cashMinutesPlayed,
        leaguePoints: Number(body?.league_points ?? 0) || 0,
        baseBuyin: Number(tournament.buyin_amount) || 0,
        rules: effectiveFreerollRules,
      });

      if (!qual.qualified && !body?.override_qualification) {
        return _result(403, {
          success: false,
          error: {
            code: 'FREEROLL_HOURS_SHORTFALL',
            message: `Player Has ${qual.hoursPlayed} Cash Hours (${qual.hoursShortfall} Hours Short Of Minimum Qualification).`,
            qualification: qual,
          },
        });
      }

      let overrideApprover = null;
      if (!qual.qualified && body?.override_qualification) {
        if (hasRole(staff, FREEROLL_OVERRIDE_ROLES)) {
          overrideApprover = staff;
        } else {
          if (req) {
            const approving = await resolveApprovingStaff(req, staff);
            if (!approving.error && approving.overrideUsed && hasRole(approving.staff, FREEROLL_OVERRIDE_ROLES)) {
              overrideApprover = approving.staff;
            }
          }
          if (!overrideApprover && body?.manager_pin !== undefined && body?.manager_pin !== null) {
            const cleanPin = String(body.manager_pin).trim();
            if (/^\d{4,12}$/.test(cleanPin)) {
              const pinStaff = await verifyPin(tournament.venue_id, cleanPin);
              if (pinStaff && pinStaff.is_active !== false && hasRole(pinStaff, FREEROLL_OVERRIDE_ROLES)) {
                overrideApprover = pinStaff;
              }
            }
          }
        }

        if (!overrideApprover) {
          return _result(403, {
            success: false,
            error: {
              code: 'MANAGER_APPROVAL_REQUIRED',
              message: 'Manager PIN Or Manager Role Is Required To Override Freeroll Qualification',
            },
          });
        }
      }

      freerollQualification = {
        ...qual,
        ...(body?.override_qualification && !qual.qualified
          ? {
              override_applied: true,
              override_approved_by: overrideApprover?.id || null,
            }
          : {}),
      };
    }

    // Wave 5: Fast-Track Pre-Registration Token Verification & Tag-Team Roster Evaluation
    let preRegVerification = null;
    if (body?.pre_reg_token && typeof body.pre_reg_token === 'object') {
      preRegVerification = verifyPreRegistrationFastTrackToken({
        venue_id: tournament.venue_id,
        tournament_id: tournament.id,
        ...body.pre_reg_token,
      });
      if (!preRegVerification.valid) {
        return _result(400, {
          success: false,
          error: {
            code: 'INVALID_PRE_REG_TOKEN',
            message: preRegVerification.reason || 'Invalid Pre-Registration Token',
          },
        });
      }
    }

    let tagTeamRosterState = null;
    if (body?.tag_team_roster && typeof body.tag_team_roster === 'object') {
      const rosterPayload = body.tag_team_roster;
      tagTeamRosterState = evaluateTagTeamRosterState({
        teamId: rosterPayload.team_id ?? rosterPayload.teamId ?? '',
        members: rosterPayload.members,
        activeMemberId: rosterPayload.active_member_id ?? rosterPayload.activeMemberId ?? null,
        swapHistory: rosterPayload.swap_history ?? rosterPayload.swapHistory ?? [],
        mandatoryMinSwaps: rosterPayload.mandatory_min_swaps ?? rosterPayload.mandatoryMinSwaps ?? 1,
      });
      if (!tagTeamRosterState.valid_roster_size) {
        return _result(400, {
          success: false,
          error: {
            code: 'INVALID_TAG_TEAM_ROSTER',
            message: 'Tag-Team Roster Must Have Between 2 And 4 Members',
          },
          data: { tag_team_roster: tagTeamRosterState },
        });
      }
    }

    // Cross-venue seat voucher: read from the issuing club's own record. The
    // code or its value in the request proves nothing (crossVenueVouchers.js).
    const presentedVoucher = body?.cross_venue_voucher || body?.voucher_code || null;
    let seatVoucher = null;
    if (presentedVoucher) {
      const read = await readIssuedVoucher(getSupabase(), { presented: presentedVoucher, venueId: tournament.venue_id });
      if (read.error) return _result(read.error.status, { success: false, error: { code: read.error.code, message: read.error.message } });
      seatVoucher = read.voucher;
    }

    // 2026-07-28: cashier attribution comes ONLY from the verified staff session
    // (guardStaff -> verifyStaffSession). It is never read from the request body,
    // which would make the control forgeable.
    const cashierStaffId = await resolveCashierStaffId(staff);

    // One settlement for this registration: what is due after a freeroll
    // discount and a seat voucher, plus the dealer bonus, and what each payment
    // covered. The ledger, the conversion, the replay and the money report all
    // read this one.
    const settled = settleBuyIn({
      tournament,
      paymentMethod,
      discount: freerollQualification?.discountApplied,
      voucherValue: seatVoucher?.seat_value,
      reentry: Boolean(priorEntry),
      dealerBonus: dealerBonusCost,
      tenders: Array.isArray(body?.split_tenders) && body.split_tenders.length > 0 ? body.split_tenders : null,
    });
    if (settled.error) return _result(400, { success: false, error: settled.error });
    const { settlement } = settled;
    // The bundle writes one row at the listed price. A discount, voucher, bonus,
    // split payment or re-entry must be settled at the Cashier.
    if (atomicWrite && (priorEntry || operation || ticketId || bonusChipsTotal > 0 || freerollQualification
        || seatVoucher || !isPlainSettlement(settlement) || !(settlement.due > 0))) {
      return _result(409, {
        success: false,
        error: { code: 'BUNDLE_UNSUPPORTED', message: 'This Buy-In Cannot Be Combined With A Membership Sale. Take It At The Cashier.' }
      });
    }
    const totalAmount = settlement.due;
    const splitTenderSettlement = Array.isArray(body?.split_tenders) && body.split_tenders.length > 0
      ? reconcileSplitTenderSettlement({ totalDue: settlement.due + settlement.voucher_credit, tenders: body.split_tenders })
      : null;

    // Expired-ID stop for Title 31 cash (2026-12-22, expiredIdStop.js), before
    // any write. The member judged is the one the buy-in row will be tied to
    // (the same resolveMemberCashTag call recordBuyInCharge makes).
    let idExpiredOverride = null;
    const idStopAmount = settlement.due;
    if (idStopAmount > 0 && (venueMemberId || player_id)) {
      let idStopMemberTag = '';
      try {
        idStopMemberTag = await resolveMemberCashTag(getSupabase(), tournament.venue_id, { memberId: venueMemberId, playerId: player_id });
      } catch (tagError) {
        console.error('[tournaments/register] expired-ID member lookup failed', tagError?.message || tagError);
        return _result(503, { success: false, error: { code: 'ID_EXPIRY_CHECK_UNAVAILABLE', message: 'Could Not Check The Member\'s ID Expiry, Try Again' } });
      }
      const overrideReason = readIdExpiredOverrideReason(body);
      const approving = overrideReason.supplied && req ? await resolveApprovingStaff(req, staff) : { staff };
      if (approving.error) {
        return _result(approving.error.status, { success: false, error: { code: 'MANAGER_APPROVAL_REQUIRED', message: approving.error.message } });
      }
      const idStop = await checkExpiredIdStop(getSupabase(), {
        venueId: tournament.venue_id, memberId: memberTagOf(idStopMemberTag), type: 'buy_in',
        paymentMethods: settlement.legs.map((leg) => leg.payment_method), body, approvingStaff: approving.staff,
        recordedKey: operation?.key || null,
      });
      if (!idStop.ok) return _result(idStop.status, { success: false, error: { code: idStop.code, message: idStop.message } });
      if (idStop.override) {
        if (!(await recordExpiredIdOverride(idStop.override, {
          venueId: tournament.venue_id, amount: idStopAmount, type: 'buy_in',
          operationKey: operation?.key || ticketId || null, route: 'tournament_register', req,
        }))) {
          return _result(OVERRIDE_NOT_RECORDED.status, { success: false, error: { code: OVERRIDE_NOT_RECORDED.code, message: OVERRIDE_NOT_RECORDED.message } });
        }
        idExpiredOverride = idStop.override;
      }
    }

    // Resolve the receipt name before the atomic conversion. All existing
    // account, exclusion, member and spending checks above still apply.
    let pName = trimmedName || null;
    if (settlement.price > 0 || totalAmount > 0) {
      let profile = null;
      if (player_id) {
        const { data: profileData, error: profileErr } = await getSupabase().from('profiles').select('display_name, first_name, last_name').eq('id', player_id).maybeSingle();
        if (profileErr) {
          console.error('[register.js] Profile lookup error:', profileErr.message || profileErr);
        }
        profile = profileData;
      }
      pName = trimmedName || profile?.display_name || `${profile?.first_name || ''} ${profile?.last_name || ''}`.trim() || 'Unknown Player';

    }

    // Named before it exists, so the voucher can be claimed for this entry.
    const newEntryId = operation?.entryId || ticketId || (seatVoucher ? randomUUID() : null);
    const crossVenueSettlement = seatVoucher ? {
      ...seatVoucher,
      entry_id: newEntryId,
      player_id: player_id || null,
      player_name: trimmedName || null,
      redeemed_at: new Date().toISOString(),
      redeemed_by: staff?.id || null,
    } : null;

    // Create entry (total_invested is auto-calculated by DB trigger)
    const entryPayload = {
        ...(newEntryId ? { id: newEntryId } : {}),
        tournament_id: tournamentId,
        player_id: player_id || null,
        ...(trimmedName ? { player_name: trimmedName } : {}),
        ...(trimmedPhone ? { player_phone: trimmedPhone } : {}),
        registration_method: 'app',
        status: registerAsAlternate ? 'alternate' : 'registered',
        cashier_staff_id: cashierStaffId,
        payment_method: splitTenderSettlement ? (settlement.legs[0]?.payment_method || 'other') : paymentMethod,
        ...(bonusChipsTotal > 0 ? { current_chips: openingChips } : {}),
        // Re-entry marker. Stored on the row itself so the link travels with the
        // entry and is visible without joining the audit log. The ORIGINAL entry
        // is deliberately not touched: it keeps its finish_position and its
        // recorded payout, which is what the finishing order and the money
        // reports read.
        // 2026-12-07 QA sweep: the venue member card the cage picked is kept
        // on the entry (only when it is this venue's member), so a member with
        // no platform account is still one identifiable person across entries.
        // Stamp cage_registered_at (never verified_at) so dealers must still tap
        // Verify or scan the player's QR at the table to mark them 'active'.
        metadata: {
          cage_registered_at: new Date().toISOString(),
          ...(operation ? {
            idempotency_key: operation.key,
            idempotency_fingerprint: operation.fingerprint,
          } : {}),
          ...(convertingSelfRegistration ? { converted_from_entry_id: convertingSelfRegistration.id } : {}),
          ...(convertingSelfRegistration?.metadata?.alerts_off === true ? { alerts_off: true } : {}),
          ...(venueMemberId ? { member_id: venueMemberId } : {}),
          ...(applyDealerBonus ? {
            dealer_bonus_paid: true,
            dealer_bonus_cost: dealerBonusCost,
            dealer_bonus_chips: dealerBonusChips,
          } : {}),
          ...(applyEarlyBird ? {
            early_bird_applied: true,
            early_bird_chips: earlyBirdChips,
          } : {}),
          ...(priorEntry ? {
            is_reentry: true,
            reentry_of: priorEntry.id,
            reentry_at: new Date().toISOString(),
            reentry_from_finish_position: priorEntry.finish_position ?? null
          } : {}),
          // Absent means one row at the full price (settlementOfEntry).
          ...(isPlainSettlement(settlement) ? {} : { buyin_settlement: settlement }),
          ...(freerollQualification ? { freeroll_qualification: freerollQualification } : {}),
          ...(splitTenderSettlement ? {
            split_tenders: splitTenderSettlement.tenders,
            split_tender_summary: splitTenderSettlement,
          } : {}),
          ...(crossVenueSettlement ? { cross_venue_settlement: crossVenueSettlement } : {}),
        }
      };

    if (crossVenueSettlement) {
      const claim = await claimVoucher(getSupabase(), { tournament, redemption: crossVenueSettlement });
      if (claim.error) return _result(claim.error.status, { success: false, error: { code: claim.error.code, message: claim.error.message } });
    }
    // The entry was refused: the player keeps their voucher. If the row is there
    // after all (a repeated ticket, a lost answer), the voucher was spent on it.
    const keepOrReleaseVoucher = async () => {
      if (!crossVenueSettlement) return;
      const { data: made, error: madeErr } = await getSupabase().from('commander_tournament_entries')
        .select('id').eq('id', newEntryId).maybeSingle();
      if (!madeErr && !made) {
        await releaseVoucher(getSupabase(), { tournament, voucherCode: crossVenueSettlement.voucher_code, entryId: newEntryId });
      }
    };

    let entryResult;
    if (atomicWrite) {
      entryResult = await atomicWrite({ tournament });
    } else if (convertingSelfRegistration) {
      const { data, error: conversionError } = await getSupabase().rpc('commander_convert_tournament_preregistration', {
        p_tournament_id: tournamentId,
        p_online_entry_id: convertingSelfRegistration.id,
        p_player_id: player_id,
        p_venue_id: tournament.venue_id,
        p_entry: entryPayload,
        p_cash: {
          venue_id: tournament.venue_id, tournament_id: tournamentId, amount: totalAmount, player_name: pName, processed_by: staff.id || null,
          // The database writes these rows itself, in the conversion's transaction.
          ...(isPlainSettlement(settlement) ? {} : { price: settlement.price, legs: settlement.legs }),
        },
      });
      if (conversionError) await keepOrReleaseVoucher();
      if (conversionError && operation && (isUniqueViolation(conversionError)
          || (conversionError.code === 'P0001' && conversionError.message === 'PREREGISTRATION_CHANGED'))) {
        const racedReplay = await replayKeyedRegistration(replayContext);
        if (racedReplay) return racedReplay;
      }
      if ((conversionError?.code === 'P0001' && conversionError.message === 'PREREGISTRATION_CHANGED')
          || isLiveEntryIdentityConflict(conversionError)) {
        return _result(400, { success: false, error: { code: 'ALREADY_REGISTERED', message: 'Already Registered' } });
      }
      if (conversionError?.code === 'P0001' && ['TOURNAMENT_CHANGED', 'REGISTRATION_CLOSED'].includes(conversionError.message)) {
        return _result(409, { success: false, error: { code: conversionError.message, message: 'Tournament Registration Changed. Refresh Before Taking Payment.' } });
      }
      entryResult = { data: data?.entry || null, error: conversionError };
    } else {
      entryResult = await getSupabase().from('commander_tournament_entries').insert(entryPayload).select().maybeSingle();
      if (entryResult.error) await keepOrReleaseVoucher();
    }
    const { data: entry, error } = entryResult;
    if (atomicWrite && error?.bundleResult) return error.bundleResult;
    // The member card the bundle just created; the comp below is theirs.
    if (atomicWrite && entry) venueMemberId = entry.metadata?.member_id || null;
    if (!error && !entry) throw new Error('Registration Did Not Return An Entry');

    if (error) {
      // The primary key refused a second row for this keyed attempt: the
      // other request owns the entry, and this one answers from it.
      if (operation && isUniqueViolation(error)) {
        const racedReplay = await replayKeyedRegistration(replayContext);
        if (racedReplay) return racedReplay;
      }
      // The database refused a second live entry for this person
      // (uq_commander_entries_live_player / _live_member): another request
      // registered them between this request's check and its insert. Nothing
      // was written for this request and no buy-in row follows, so it is the
      // same answer the check gives when it sees the entry first.
      if (isLiveEntryIdentityConflict(error)) {
        return _result(400, {
          success: false,
          error: { code: 'ALREADY_REGISTERED', message: 'Already Registered' }
        });
      }
      if (ticketId && isUniqueViolation(error)) {
        const { data: saved, error: lookupError } = await getSupabase().from('commander_tournament_entries')
          .select('id').eq('tournament_id', tournamentId).eq('id', ticketId).maybeSingle();
        if (lookupError) throw lookupError;
        if (saved) {
          return _result(409, { success: false, error: {
            code: 'TICKET_ALREADY_SUBMITTED',
            message: `Ticket ${ticketId.slice(0, 8).toUpperCase()} Was Already Submitted. Review The Player Roster And Cage Payment Before Recording Another Registration.`
          } });
        }
      }
      console.error('[tournaments/register] commander_tournament_entries insert failed', {
        tournamentId, player_id, cashier_staff_id: cashierStaffId,
        payment_method: paymentMethod, reentry_of: priorEntry?.id || null,
        code: error.code, message: error.message, details: error.details,
      });
      throw error;
    }

    // 2026-12-07 QA sweep (money): a re-entry used to leave the busted entry
    // holding its finishing place. commander_claim_finish_position walks DOWN
    // from the live field count to the first free place, so with that place
    // still taken every later bust was recorded one place too high: in a
    // 15-entry, 5-paid event the 6th-place finisher was paid 5th-place money
    // and the runner-up was recorded 1st (venue 3707 test, QA-B Main Event).
    // A player's finish is the finish of their LAST entry. The place the
    // busted entry held is released here and kept in its metadata (and on the
    // new entry as reentry_from_finish_position) so the history is not lost.
    // An entry that was paid is never touched.
    if (priorEntry && priorEntry.finish_position != null && !(Number(priorEntry.payout_amount) > 0)) {
      const { error: releaseErr } = await getSupabase()
        .from('commander_tournament_entries')
        .update({
          finish_position: null,
          metadata: {
            ...(priorEntry.metadata || {}),
            released_finish_position: priorEntry.finish_position,
            released_for_reentry: entry?.id || null
          }
        })
        .eq('id', priorEntry.id)
        .eq('tournament_id', tournamentId)
        .eq('status', 'eliminated');
      if (releaseErr) {
        console.error('[tournaments/register] releasing the re-entered place failed', {
          tournamentId, prior: priorEntry.id, code: releaseErr.code, message: releaseErr.message
        });
      }
    }

    // Paying at the cage does not cost an online alternate their place in line.
    if (convertingSelfRegistration?.status === 'alternate' && convertingSelfRegistration.registered_at) {
      const { error: placeErr } = await getSupabase()
        .from('commander_tournament_entries')
        .update({ registered_at: convertingSelfRegistration.registered_at })
        .eq('id', entry.id)
        .eq('tournament_id', tournamentId);
      if (placeErr) console.error('[register.js] keeping the place in line failed:', placeErr.message || placeErr);
    }

    // A converted online entry, or a bundle, already committed its receipt in the RPC.
    if (totalAmount > 0 && !convertingSelfRegistration && !atomicWrite) {
      // 2026-07-28 audit fix: link the cash-drawer row to the tournament
      // (commander_cash_transactions.tournament_id), and surface the insert
      // error - this write previously discarded it, so a rejected buy_in row
      // left the registration recorded with no matching cash liability.
      // A keyed attempt claims its charge on the unique idempotency_key index,
      // so the entry can never carry two buy-in rows (a concurrent replay of
      // the same key may already have written it).
      const { error: cashTxError } = await recordBuyInCharge({
        tournament, tournamentId, entry, playerName: pName, settlement, staff,
        chargeKey: operation || ticketId ? buyInChargeKey(entry.id) : null,
        // Verified above against this venue's member records; never body.member_id.
        memberId: venueMemberId,
        playerId: player_id,
        idExpiredOverride: Boolean(idExpiredOverride),
      });

      if (cashTxError) {
        console.error('[tournaments/register] commander_cash_transactions buy_in insert failed', {
          tournamentId, player_id, amount: totalAmount,
          code: cashTxError.code, message: cashTxError.message, details: cashTxError.details,
        });
        throw cashTxError;
      }
    }

    // Note: current_entries is auto-updated by the update_tournament_stats trigger

    // --- Auto-Seat At Cage Whenever Tournament Has Assigned Tables (Or Is Running) ---
    // While running OR whenever non-maintenance tables are already assigned to the
    // tournament (unless caller passes auto_seat: false), claim a balanced open seat
    // immediately with status='seated' and starting_chips (leaving verified_at unset
    // so the dealer verifies the seated player at the table).
    let seatAssignment = null;
    if (
      !registerAsAlternate &&
      !dayIsBagged(tournament) &&
      body?.auto_seat !== false &&
      entry
    ) {
      let shouldAutoSeat = isInProgress(tournament);
      if (!shouldAutoSeat) {
        try {
          const { data: assignedTables, error: assignedTablesErr } = await getSupabase()
            .from('commander_tables')
            .select('id, status')
            .eq('venue_id', tournament.venue_id)
            .eq('tournament_id', tournamentId)
            .limit(50);
          if (
            !assignedTablesErr &&
            Array.isArray(assignedTables) &&
            assignedTables.some((t) => t && t.status !== 'maintenance')
          ) {
            shouldAutoSeat = true;
          }
        } catch (tblErr) {
          console.warn('[register.js] Assigned table check skipped:', tblErr?.message || tblErr);
        }
      }

      if (shouldAutoSeat) {
        try {
          // Atomic claim: picking and taking the seat in one locked statement
          // stops a registration and an alternate promotion landing in the
          // same chair.
          // A player buying back in sits at another table whenever one has room. A bust
          // clears the chair, so the table they left is the one kept in seat_at_bust.
          const bustedTable = Number(priorEntry?.metadata?.seat_at_bust?.table ?? priorEntry?.table_number) || null;
          const seat = await claimOpenSeat(getSupabase(), tournamentId, entry.id, 'registered', bustedTable);
          if (seat) {
            seatAssignment = seat;

            const { data: seatedEntry, error: seatedEntryErr } = await getSupabase()
              .from('commander_tournament_entries')
              .select()
              .eq('id', entry.id)
              .maybeSingle();
            if (seatedEntryErr) {
              console.error('[register.js] Seated entry lookup error:', seatedEntryErr.message || seatedEntryErr);
            } else if (seatedEntry) {
              // Ensure current_chips is populated with openingChips (starting_chips + dealer/early-bird bonuses) on auto-seat
              const targetChips = openingChips > 0 ? openingChips : Number(tournament.starting_chips) || 0;
              if (targetChips > 0 && (!(Number(seatedEntry.current_chips) > 0) || (bonusChipsTotal > 0 && Number(seatedEntry.current_chips) < targetChips))) {
                const { data: chippedEntry, error: chipErr } = await getSupabase()
                  .from('commander_tournament_entries')
                  .update({ current_chips: targetChips })
                  .eq('id', entry.id)
                  .eq('tournament_id', tournamentId)
                  .select()
                  .maybeSingle();
                if (chipErr) {
                  console.error('[register.js] Starting chips backfill failed:', chipErr.message || chipErr);
                } else if (chippedEntry) {
                  Object.assign(seatedEntry, chippedEntry);
                }
              }
              entry.status = seatedEntry.status;
              entry.table_number = seatedEntry.table_number;
              entry.seat_number = seatedEntry.seat_number;
              entry.current_chips = seatedEntry.current_chips;
            }
          } else if (isInProgress(tournament) && await joinAlternatesIfFloorFull(getSupabase(), tournament, entry)) {
            registerAsAlternate = true;
            entry.status = 'alternate';
          }
        } catch (seatErr) {
          console.warn('[register.js] Auto-seat failed (entry stays registered):', seatErr.message);
        }
      }
    }

    // --- Tournament Comp Rate Award (Idempotent Per Entry) ---
    let compAwarded = 0;
    if (entry?.id) {
      try {
        const compRes = await awardTournamentEntryComp(getSupabase(), {
          tournament,
          entry,
          memberId: venueMemberId,
          playerId: player_id,
          processedBy: staff?.id || null,
          authorizedBy: staff?.display_name || 'Auto-Comp',
        });
        if (compRes && compRes.awarded > 0) compAwarded = compRes.awarded;
      } catch (compErr) {
        console.warn('[register.js] Tournament comp award skipped:', compErr?.message || compErr);
      }
    }

    // --- Push Notification: Registration Confirmation ---
    if (player_id && isOneSignalConfigured()) {
      const startTime = tournament.scheduled_start
        ? new Date(tournament.scheduled_start).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : 'TBD';
      const pushMessage = registerAsAlternate
        ? `The Field Is Full. You Are On The Alternates List For ${tournament.name}. We Will Seat You As Soon As A Seat Opens.`
        : seatAssignment
          ? `You Are Registered For ${tournament.name}! Table ${seatAssignment.table_number}, Seat ${seatAssignment.seat_number}.`
          : `You're Registered For ${tournament.name}! Starts At ${startTime}.`;
      await sendPushNotification({
        externalUserIds: [player_id],
        title: registerAsAlternate ? 'Added To Alternates List' : 'Registration Confirmed',
        message: pushMessage,
        url: `/hub/commander/tournament/${tournamentId}/my-status`,
        data: { type: 'tournament_registered', tournament_id: tournamentId }
      }).catch(err => console.warn('[register.js] Push failed:', err.message));
    }

    // --- Auto-Story: Registration ---
    if (player_id) {
      try {
        noteWrite(await getSupabase()
          .from('social_stories')
          .insert({
            author_id: player_id,
            content: `Just Registered For ${tournament.name}! Let's Go!`,
            media_type: 'text',
            background_color: 'var(--sd-cobalt, #1054AE)'
          }), 'tournaments/[id]/register:social_stories.insert');
      } catch (err) {
        console.warn('[register.js] Auto-story failed:', err.message);
      }
    }

    // Audit log. A re-entry is recorded as its own action so the cage can tell
    // second entries from first entries without diffing the entries table.
    const auditActor = await resolveAuditActor(getSupabase(), staff);
    await logAction(
      priorEntry
        ? { action: 'reenter_player', category: 'tournament' }
        : { action: 'register_player', category: 'tournament' },
      {
        venueId: tournament.venue_id,
        staffId: auditActor.staffId,
        userId: auditActor.userId,
        actorType: auditActor.actorType,
        targetId: player_id || entry?.id || null,
        targetType: 'commander_tournament_entries',
        targetName: pName || 'Player',
        metadata: {
          tournament_id: tournamentId,
          amount: totalAmount,
          entry_id: entry?.id || null,
          // logAudit accepts targetName but does not forward it to
          // log_audit_event, so the name is carried here where it persists.
          player_name: pName || null,
          ...(priorEntry ? {
            is_reentry: true,
            reentry_of: priorEntry.id,
            original_finish_position: priorEntry.finish_position ?? null
          } : {})
        },
        req
      }
    );

    // Wave 6: Integrity check for active duplicate seat on the same player (non-blocking warning)
    let integrityWarning = null;
    if (entry && (player_id || pName)) {
      try {
        let dupQuery = getSupabase()
          .from('commander_tournament_entries')
          .select('id, player_id, player_name, status, table_number, seat_number')
          .eq('tournament_id', tournamentId)
          .in('status', ['active', 'seated'])
          .limit(50);
        if (player_id) {
          dupQuery = dupQuery.eq('player_id', player_id);
        } else {
          dupQuery = dupQuery.eq('player_name', pName);
        }
        const { data: activePlayerSeats, error: dupErr } = await dupQuery;
        if (!dupErr && Array.isArray(activePlayerSeats) && activePlayerSeats.length > 0) {
          const candidateEntries = activePlayerSeats.some((r) => r && r.id === entry.id)
            ? activePlayerSeats
            : [...activePlayerSeats, entry];
          const anomalyCheck = detectTournamentIntegrityAnomalies({ entries: candidateEntries });
          const dupAlert = (anomalyCheck.alerts || []).find((a) => a.code === 'DOUBLE_SEATED_ACTIVE_PLAYER');
          if (dupAlert) {
            integrityWarning = {
              ...dupAlert,
              anomaly_count: anomalyCheck.anomaly_count,
            };
          }
        }
      } catch (intErr) {
        console.warn('[register.js] Wave 6 integrity check skipped:', intErr?.message || intErr);
      }
    }

    const registeredWord = priorEntry ? 'Re-Entered' : 'Registered';

    // Wave 8: Early-Bird & Bubble Protection + Alternates Queue evaluation
    const regSettings = (tournament.settings && typeof tournament.settings === 'object') ? tournament.settings : {};
    const regWave8State = (regSettings.wave8_state && typeof regSettings.wave8_state === 'object' && !Array.isArray(regSettings.wave8_state))
      ? regSettings.wave8_state
      : {};
    const regPlayLevel = displayPlayLevelNumber(tournament.blind_structure, tournament.current_level) || 1;
    const regEffectiveLevel = Math.max(1, Number(body?.registered_level ?? regPlayLevel) || 1);
    const regEarlyBirdCfg = (regSettings.early_bird_bonus && typeof regSettings.early_bird_bonus === 'object')
      ? regSettings.early_bird_bonus
      : ((regSettings.early_bird && typeof regSettings.early_bird === 'object') ? regSettings.early_bird : null);
    const hasLegacyEarlyBird = regSettings.early_bird_cutoff_level != null || regSettings.early_bird_bonus_chips != null;
    const isEarlyBirdEnabled = regEarlyBirdCfg
      ? Boolean(regEarlyBirdCfg.enabled)
      : hasLegacyEarlyBird;
    const wave8EarlyBird = evaluateEarlyBirdAndBubbleProtection(
      {
        id: entry?.id || '',
        player_name: pName || entry?.player_name || 'Player',
        registered_level: regEffectiveLevel,
        finish_position: entry?.finish_position ?? 0,
      },
      {
        id: tournament.id,
        buyin_amount: tournament.buyin_amount,
        buyin_fee: tournament.buyin_fee,
        paid_places: tournament.paying_places,
        early_bird_cutoff_level: isEarlyBirdEnabled
          ? (regEarlyBirdCfg?.cutoff_level ?? regSettings.early_bird_cutoff_level ?? 1)
          : -1,
        early_bird_bonus_chips: isEarlyBirdEnabled
          ? (regEarlyBirdCfg?.chips ?? regEarlyBirdCfg?.bonus_chips ?? regSettings.early_bird_bonus_chips ?? 2000)
          : 0,
      },
      {
        registered_level: regEffectiveLevel,
        bubble_protection_enabled: regSettings.bubble_protection_enabled !== false,
      }
    );
    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: seatAssignment?.table_number ?? null,
      reason: 'cage_register',
    });

    return _result(201, {
      success: true,
      data: {
        entry,
        // Signed QR for the receipt: scanned at the table it seats this entry.
        seat_ticket: issueTournamentTicket({ venueId: tournament.venue_id, tournamentId, entryId: entry.id }) || undefined,
        is_alternate: registerAsAlternate || undefined,
        seat_assignment: seatAssignment || undefined,
        comp_awarded: compAwarded > 0 ? compAwarded : undefined,
        // Present only on a true re-entry. The original entry is untouched and
        // its finish position is echoed back so the floor can see the link.
        is_reentry: priorEntry ? true : undefined,
        reentry_of: priorEntry ? priorEntry.id : undefined,
        original_finish_position: priorEntry ? (priorEntry.finish_position ?? null) : undefined,
        ...(crossEventWarning ? { cross_event_warning: crossEventWarning } : {}),
        ...(integrityWarning ? { integrity_warning: integrityWarning } : {}),
        ...(freerollQualification ? { freeroll_qualification: freerollQualification } : {}),
        ...(isPlainSettlement(settlement) ? {} : { buyin_settlement: settlement }),
        ...(splitTenderSettlement ? { split_tender_settlement: splitTenderSettlement } : {}),
        ...(crossVenueSettlement ? { cross_venue_settlement: crossVenueSettlement } : {}),
        ...(preRegVerification ? { pre_reg_verification: preRegVerification } : {}),
        ...(tagTeamRosterState ? { tag_team_roster: tagTeamRosterState } : {}),
        wave8_early_bird: wave8EarlyBird,
        message: registerAsAlternate
          ? 'Field Is Full. Player Added To The Alternates List.'
          : seatAssignment
            ? `${registeredWord} And Seated At Table ${seatAssignment.table_number}, Seat ${seatAssignment.seat_number}.`
            : `${registeredWord}.`
      }
    });
  } catch (error) {
    console.warn('Register error:', error);
    // uq_commander_entries_live_seat can reject the auto-seat that follows a
    // late registration. That is a seat collision the cashier can act on, not a
    // server fault, so it must never surface as a 500.
    if (isUniqueViolation(error)) {
      return _result(409, { success: false, error: conflictError(error, { action: 'Registration' }) });
    }
    return _result(500, {
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Register' }
    });
  }
}

async function handleUnregister(req, res, tournamentId, staff) {
  const { player_id } = req.body || {};

  if (!player_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'player_id Required' }
    });
  }

  try {
    // Check tournament status (venue_id is needed for the audit log below;
    // previously only status was selected, so the log recorded undefined,
    // and a missing tournament crashed the log call).
    const { data: tournament, error: tournamentErr } = await getSupabase()
      .from('commander_tournaments')
      .select('status, venue_id')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tournamentErr) {
      console.error('[register.js] Unregister tournament lookup error:', tournamentErr.message || tournamentErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Database Error' }
      });
    }

    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    // Venue scope: unregistering is a write on another room's field.
    if (denyCrossVenue(res, staff, tournament)) return;

    if (isInProgress(tournament) || ['final_table', 'completed'].includes(tournament.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'TOURNAMENT_STARTED', message: 'Cannot Unregister After Tournament Starts' }
      });
    }

    // One unregister (2026-12-18). This route used to cancel the entry with its
    // own copy: no role check, and the buy-in stayed live in the drawer. It now
    // only finds the player's live entry and hands it to the entries route's
    // unregister, which refunds, checks custody, promotes and records.
    const { data: entry, error } = await getSupabase()
      .from('commander_tournament_entries')
      .select('id')
      .eq('tournament_id', tournamentId)
      .eq('player_id', player_id)
      .in('status', ['registered', 'seated', 'alternate'])
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!entry) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'This Player Has No Registration To Cancel' }
      });
    }
    req.body = { ...(req.body || {}), entry_id: entry.id };
    return await unregisterPlayer(req, res, tournamentId, { staff });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Unregister error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Unregister' }
    });
  }
}
