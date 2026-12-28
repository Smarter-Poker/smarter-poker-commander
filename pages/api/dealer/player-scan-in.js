/**
 * Player Scan-In API - Combined QR scan + seat + tournament verification
 * POST /api/commander/dealer/player-scan-in
 *
 * Accepts BOTH a signed staff session (`x-staff-session`) AND a table-locked
 * paired table tablet credential (`x-device-credential`).
 *
 * Dual table mode:
 *   - Tournament table: NEVER writes commander_table_sessions and never registers
 *     or seats anyone. A paid, seated entry is verified (verified_at) by its receipt or
 *     the player's card. One with no seat is sent to the Tournament Director.
 *   - Cash table:
 *       * Texas clubs: checks membership, checks time_balance, atomically claims time
 *       * Charity/Home games: logs player session with 0 allocated minutes (no clock)
 *     Checks seat occupancy across commander_table_sessions, commander_table_seats,
 *     and commander_seats, mirrors seat state, and clears matching commander_waitlist.
 *
 * A tournament receipt / seat ticket QR (`TKT-V1...`) names one entry. It runs
 * the same tournament path as a player card, and never registers anyone.
 *
 * Body: { qr_code, table_number, seat_number?, venue_id? }
 */
import { recordMemberVisit } from '../../../src/lib/commander/recordMemberVisit';
import { loadTableVenuePolicy, tableMembershipFields, tablePolicyErrorResponse } from '../../../src/lib/commander/tableVenuePolicy';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardStaff } from '../../../src/lib/commander/auth';
import { resolveFloorCaller, DEVICE_CREDENTIAL_HEADER } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { occupyGameSeatForTableSeat, releaseGameSeatForTableSeat } from '../../../src/lib/commander/tableSeatMirror';
import { movedSeatTime } from '../../../src/lib/commander/feederOrderServer';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { ensureActivePlayerSession } from '../../../src/lib/commander/resolveMemberUserId';
import { LIVE_SEAT_STATUSES } from '../../../src/lib/commander/tournamentSeating';
import { isTableSeatPaid, notInTournamentError, unpaidSeatError } from '../../../src/lib/commander/tournamentEntryPaid';
import { isUniqueViolation } from '../../../src/lib/commander/dbErrors';
import { emitBlockedScanSecurityAlert } from '../../../src/lib/commander/blockedScanAlert';
import { parseSeatTransferToken } from '../../../src/lib/commander/hardwareWedge';
import { verifySeatTransferToken } from '../../../src/lib/commander/seatTransferToken';
import { loadTicketPlayer } from '../../../src/lib/commander/tournamentTicketPlayer';
import { isTournamentTicketToken, verifyTournamentTicket } from '../../../src/lib/commander/tournamentTicketToken';
import { denyTableStaff } from '../../../src/lib/commander/tournamentRoles';
import {
  lookupVenueMemberByScan,
  checkMemberScanEligibility,
  escapeIlikeExact,
} from '../../../src/lib/commander/memberQrLookup';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  isTournamentTableRow,
  extractEntryVerificationFields,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';
import { resolveAuditActor } from '../../../src/lib/commander/auditActor';
import { beginPromoIdempotency } from '../../../src/lib/commander/promotionCompliance';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';
import {
  enforceReentryRatholeLock,
  extractRequestedBuyinCents,
} from '../../../src/lib/commander/ratholeSessionBridge';
import { denyIfTrainingOnlyStaff, loadAndDenyIfTrainingOnly } from '../../../src/lib/commander/trainingCertificationGate';
import { computeShorthandedRates, extractVenueShorthandedConfig } from '../../../src/lib/commander/shorthandedRules';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealer/player-scan-in');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const NON_SEAT_HOLD_STATUSES = ['alternate', 'bagged'];
const ACTIVE_TABLE_CHANGE_STATUSES = new Set(['waiting', 'called', 'assigned']);
const TOURNAMENT_ENTRY_COLUMNS =
  'id, tournament_id, player_id, player_name, table_number, seat_number, current_chips, status, metadata, rebuy_count, addon_taken, payment_method, cashier_staff_id';

function normalizeNameKey(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * True when the venue's live table-change queue (`desk_customization.table_change_queue`
 * or `desk_customization.tc_config.table_changes`) has an active assignment authorizing
 * this player to move into `toTable` (from `fromTable` when specified).
 */
export function hasActiveTableChangeAssignment(
  deskCustomization,
  { member, playerName, fromTable, toTable } = {}
) {
  if (!deskCustomization || typeof deskCustomization !== 'object') return false;
  const targetTableNum = Number(toTable);
  const sourceTableNum = Number(fromTable);
  if (!Number.isInteger(targetTableNum) || targetTableNum < 1) return false;

  const primaryQueue = Array.isArray(deskCustomization.table_change_queue)
    ? deskCustomization.table_change_queue
    : [];
  const legacyQueue = Array.isArray(deskCustomization.tc_config?.table_changes)
    ? deskCustomization.tc_config.table_changes
    : [];
  const combined = [...primaryQueue, ...legacyQueue];
  if (combined.length === 0) return false;

  const memberIdStr = member?.id != null ? String(member.id).trim().toLowerCase() : '';
  const userIdStr = member?.user_id != null ? String(member.user_id).trim().toLowerCase() : '';
  const playerKey = normalizeNameKey(playerName);

  return combined.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const status = String(item.status || 'waiting').trim().toLowerCase();
    if (!ACTIVE_TABLE_CHANGE_STATUSES.has(status)) return false;

    const rawDest = item.to_table !== undefined && item.to_table !== null && item.to_table !== ''
      ? item.to_table
      : item.target_table;
    const destNum = Number(rawDest);
    if (!Number.isInteger(destNum) || destNum !== targetTableNum) return false;

    if (item.from_table !== undefined && item.from_table !== null && item.from_table !== '') {
      const itemFrom = Number(item.from_table);
      if (Number.isInteger(itemFrom) && itemFrom > 0 && Number.isInteger(sourceTableNum) && itemFrom !== sourceTableNum) {
        return false;
      }
    }

    if (item.member_id !== undefined && item.member_id !== null && String(item.member_id).trim()) {
      const itemMember = String(item.member_id).trim().toLowerCase();
      return (Boolean(memberIdStr) && itemMember === memberIdStr)
        || (Boolean(userIdStr) && itemMember === userIdStr);
    }
    if (item.player_id !== undefined && item.player_id !== null && String(item.player_id).trim()) {
      const itemPlayer = String(item.player_id).trim().toLowerCase();
      return (Boolean(userIdStr) && itemPlayer === userIdStr)
        || (Boolean(memberIdStr) && itemPlayer === memberIdStr);
    }
    return Boolean(playerKey) && normalizeNameKey(item.player_name) === playerKey;
  });
}

const placeLabel = (table, seat) =>
  `Table ${table}${seat != null && seat !== '' ? `, Seat ${seat}` : ''}`;

/** A ticket scanned at a table that is not running its tournament: say where to go. */
async function ticketWrongTable(supabase, { ticket, entry, venueId }) {
  const { data: event, error } = await supabase
    .from('commander_tournaments')
    .select('id, venue_id, name, status')
    .eq('id', ticket.tournamentId)
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) throw error;
  const name = event?.name || 'Another Tournament';
  if (['completed', 'cancelled'].includes(event?.status)) {
    return { code: 'TOURNAMENT_CLOSED', message: `This Ticket Is For ${name}, Which Is Already Completed Or Cancelled` };
  }
  const seated = LIVE_SEAT_STATUSES.includes(entry.status) && entry.table_number != null;
  return {
    code: 'TICKET_OTHER_TOURNAMENT',
    message: seated
      ? `This Ticket Is For ${name}. Go To ${placeLabel(entry.table_number, entry.seat_number)}.`
      : `This Ticket Is For ${name}. Ask The Tournament Desk For The Table.`,
  };
}

/**
 * Shared tournament table QR scan-in / seating / verification workflow.
 * Used by both POST /api/dealer/player-scan-in and POST /api/dealer/seat.
 */
export async function seatOrVerifyTournamentMember(
  supabase,
  res,
  { caller, tableRow, tableNum, requestedSeat = null, member, playerName, resolvedVenueId, method = 'qr_scan', ticketEntry = null }
) {
  if (!tableRow.tournament_id) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'TOURNAMENT_NOT_LINKED',
        message: 'Assign A Tournament To This Table Before Scanning Players In.',
      },
    });
  }

  const maxSeats = tableRow.max_seats || 9;
  if (requestedSeat != null && (!Number.isInteger(requestedSeat) || requestedSeat < 1 || requestedSeat > maxSeats)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: `Seat Must Be Between 1 And ${maxSeats}` },
    });
  }

  const { data: tournament, error: tErr } = await supabase
    .from('commander_tournaments')
    .select('id, venue_id, name, status, tournament_type, allows_rebuys, buyin_amount, buyin_fee, bounty_amount, starting_chips, max_entries, late_reg_open, late_registration_levels, blind_structure, current_level')
    .eq('id', tableRow.tournament_id)
    .maybeSingle();

  if (tErr) throw tErr;
  if (!tournament) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Linked Tournament Not Found' },
    });
  }

  if (String(tournament.venue_id) !== String(resolvedVenueId)) {
    return res.status(403).json({
      success: false,
      error: { code: 'VENUE_MISMATCH', message: 'Tournament Belongs To A Different Venue' },
    });
  }

  if (['completed', 'cancelled'].includes(tournament.status)) {
    return res.status(409).json({
      success: false,
      error: { code: 'TOURNAMENT_CLOSED', message: 'Tournament Is Already Completed Or Cancelled' },
    });
  }

  // Look up any live seated/registered entry for this member (by player_id OR metadata->>member_id).
  // Strictly LIVE_SEAT_STATUSES ('registered', 'seated', 'active') — NEVER auto-seat 'alternate' or 'bagged'.
  // A ticket already names its entry, so no lookup by player is made: a player
  // with two entries is seated on the one printed on the paper.
  const [byUserRes, byMemberRes] = ticketEntry ? [{ data: [] }, { data: [] }] : await Promise.all([
    member.user_id
      ? supabase
          .from('commander_tournament_entries')
          .select(TOURNAMENT_ENTRY_COLUMNS)
          .eq('tournament_id', tournament.id)
          .eq('player_id', member.user_id)
          .in('status', LIVE_SEAT_STATUSES)
          .limit(1)
      : Promise.resolve({ data: [], error: null }),
    member.id
      ? supabase
          .from('commander_tournament_entries')
          .select(TOURNAMENT_ENTRY_COLUMNS)
          .eq('tournament_id', tournament.id)
          .eq('metadata->>member_id', String(member.id))
          .in('status', LIVE_SEAT_STATUSES)
          .limit(1)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (byUserRes.error) throw byUserRes.error;
  if (byMemberRes.error) throw byMemberRes.error;

  const existing = ticketEntry
    ? (LIVE_SEAT_STATUSES.includes(ticketEntry.status) ? ticketEntry : null)
    : (byUserRes.data?.[0] || byMemberRes.data?.[0] || null);
  if (!existing) {
    const [holdByUserRes, holdByMemberRes] = ticketEntry ? [{ data: [ticketEntry] }, { data: [] }] : await Promise.all([
      member.user_id
        ? supabase
            .from('commander_tournament_entries')
            .select('id, status')
            .eq('tournament_id', tournament.id)
            .eq('player_id', member.user_id)
            .in('status', NON_SEAT_HOLD_STATUSES)
            .limit(1)
        : Promise.resolve({ data: [], error: null }),
      member.id
        ? supabase
            .from('commander_tournament_entries')
            .select('id, status')
            .eq('tournament_id', tournament.id)
            .eq('metadata->>member_id', String(member.id))
            .in('status', NON_SEAT_HOLD_STATUSES)
            .limit(1)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (holdByUserRes.error) throw holdByUserRes.error;
    if (holdByMemberRes.error) throw holdByMemberRes.error;
    const holdEntry = holdByUserRes.data?.[0] || holdByMemberRes.data?.[0] || null;
    if (holdEntry?.status === 'alternate') {
      return res.status(409).json({
        success: false,
        error: {
          code: 'ALTERNATE_REQUIRES_STAFF_PROMOTE',
          message: 'Alternates Are Seated By The Tournament Director. Send Them There.',
        },
      });
    }
    if (holdEntry?.status === 'bagged') {
      return res.status(409).json({
        success: false,
        error: {
          code: 'BAGGED_REQUIRES_DAY_RESUME',
          message: 'Bagged Players Must Resume Through Multi-Day Resume Before Taking A Seat',
        },
      });
    }
    // A ticket never registers anyone. An entry that is out stays out.
    if (ticketEntry) {
      return res.status(409).json({
        success: false,
        error: ticketEntry.status === 'eliminated'
          ? {
              code: 'ENTRY_ELIMINATED',
              message: `${playerName} Is Out Of This Tournament On This Ticket. A Re-Entry Prints A New Receipt.`,
            }
          : {
              code: 'ENTRY_NOT_LIVE',
              message: 'This Entry Is No Longer In The Tournament. Check It At The Tournament Desk.',
            },
      });
    }
  }
  if (existing && !isTableSeatPaid(existing, tournament)) {
    return res.status(409).json({ success: false, error: unpaidSeatError(playerName) });
  }
  const nowIso = new Date().toISOString();

  const writeTournamentAudit = async (action, entryId, seatNumber, extraMetadata = {}) => {
    try {
      const auditActor = await resolveAuditActor(
        supabase,
        caller.access === 'device' ? { isDevice: true } : caller.staff
      );
      const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
        venue_id: resolvedVenueId,
        staff_id: auditActor.staffId,
        user_id: auditActor.userId,
        actor_type: auditActor.actorType,
        actor_name: caller.label,
        action,
        action_category: 'tournament',
        target_type: 'commander_tournament_entries',
        target_id: String(entryId),
        target_name: playerName,
        metadata: {
          tournament_id: tournament.id,
          table_number: tableNum,
          seat_number: seatNumber,
          method,
          actor_access: caller.access,
          ...extraMetadata,
        },
      });
      if (auditErr) {
        console.warn('[dealer/player-scan-in] tournament audit warning:', auditErr.message || auditErr);
      }
    } catch (auditErr) {
      console.warn('[dealer/player-scan-in] tournament audit warning:', auditErr?.message || auditErr);
    }
  };

  // Case C: Already seated at a DIFFERENT table
  if (existing && existing.table_number != null && Number(existing.table_number) !== tableNum) {
    return res.status(409).json({
      success: false,
      mode: 'tournament',
      member_name: playerName,
      photo_url: member.photo_url || null,
      entry_id: existing.id,
      tournament_id: tournament.id,
      tournament_name: tournament.name || 'Tournament',
      current_table_number: existing.table_number,
      current_seat_number: existing.seat_number,
      error: {
        code: 'ALREADY_SEATED_OTHER_TABLE',
        message: ticketEntry
          ? `${playerName} Is Assigned To ${placeLabel(existing.table_number, existing.seat_number)}. Go To That Table To Be Seated.`
          : `${playerName} Is Already Seated At Table ${existing.table_number}, Seat ${existing.seat_number}. Use Move Player To Relocate Them.`,
      },
    });
  }

  // Case B: paid, but no chair yet. Seats are the Tournament Director's to give
  // (owner rule 2026-12-23): the player appears here once they have one.
  if (existing && (existing.table_number == null || existing.seat_number == null)) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'SEAT_NOT_ASSIGNED',
        message: `${playerName} Has No Seat Yet. Send Them To The Tournament Director.`,
      },
    });
  }

  // Case A: Already on THIS table -> Verify & activate
  if (existing && Number(existing.table_number) === tableNum) {
    // The same ticket scanned again after the player sat down changes nothing.
    const meta = existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {};
    const arrivalOpen = Boolean(
      meta.absent_marked_at || meta.blinded_off
      || (meta.incoming_move && typeof meta.incoming_move === 'object' && !meta.incoming_move.verified_at)
    );
    if (ticketEntry && existing.status === 'active' && meta.verified_at && existing.seat_number != null && !arrivalOpen) {
      return res.status(200).json({
        success: true,
        data: {
          mode: 'tournament',
          action: 'already_seated',
          already_seated: true,
          already_registered: true,
          tournament_id: tournament.id,
          entry: existing,
          ...extractEntryVerificationFields(existing),
          player_name: existing.player_name || playerName,
          table_number: tableNum,
          seat_number: Number(existing.seat_number),
          current_chips: existing.current_chips,
          message: `${existing.player_name || playerName} Is Already Seated At Table ${tableNum}, Seat ${existing.seat_number}`,
        },
      });
    }
    const targetSeat = Number(existing.seat_number);

    const prevMeta = existing.metadata && typeof existing.metadata === 'object' ? { ...existing.metadata } : {};
    delete prevMeta.absent_marked_at;
    delete prevMeta.absent_marked_by;
    delete prevMeta.blinded_off;
    if (prevMeta.incoming_move && typeof prevMeta.incoming_move === 'object' && !prevMeta.incoming_move.verified_at) {
      prevMeta.incoming_move = {
        ...prevMeta.incoming_move,
        verified_at: nowIso,
      };
    }
    const nextChips =
      Number(existing.current_chips) > 0
        ? Number(existing.current_chips)
        : Number(tournament.starting_chips || 0);

    const { data: updated, error: upErr } = await supabase
      .from('commander_tournament_entries')
      .update({
        status: 'active',
        table_number: tableNum,
        seat_number: targetSeat,
        current_chips: nextChips,
        metadata: {
          ...prevMeta,
          ...(member.id ? { member_id: prevMeta.member_id || member.id } : {}),
          verified_at: nowIso,
          verified_by: caller.label,
          verified_by_staff_id: caller.staffId || null,
          verified_method: method,
        },
      })
      .eq('id', existing.id)
      .eq('tournament_id', tournament.id)
      // Moved to another chair since the read: this scan says nothing about it.
      .eq('table_number', tableNum)
      .eq('seat_number', targetSeat)
      .in('status', LIVE_SEAT_STATUSES)
      .select(TOURNAMENT_ENTRY_COLUMNS)
      .maybeSingle();

    if (upErr) {
      if (isUniqueViolation(upErr)) {
        return res.status(409).json({
          success: false,
          error: { code: 'SEAT_OCCUPIED', message: `Seat ${targetSeat} At Table ${tableNum} Is Already Occupied` },
        });
      }
      throw upErr;
    }
    const seatMismatch = Boolean(
      requestedSeat != null &&
      Number(requestedSeat) !== targetSeat
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'ENTRY_STATE_CHANGED',
          message: 'Player Status Changed Before Verification Completed - Refresh And Try Again',
        },
      });
    }

    await writeTournamentAudit('tournament_player_verified', updated.id, targetSeat);
    broadcastTableSync({
      venueId: resolvedVenueId,
      tournamentId: tournament.id,
      tableNumber: tableNum,
      reason: 'tournament_qr_verify',
    });

    return res.status(200).json({
      success: true,
      data: {
        mode: 'tournament',
        action: 'verified_and_seated',
        already_registered: true,
        tournament_id: tournament.id,
        ...(seatMismatch ? { seat_mismatch: true, requested_seat: Number(requestedSeat), assigned_seat: targetSeat } : {}),
        entry: updated,
        ...extractEntryVerificationFields(updated),
        player_name: updated.player_name || playerName,
        table_number: tableNum,
        seat_number: targetSeat,
        current_chips: updated.current_chips,
        message: `${updated.player_name || playerName} Verified At Table ${tableNum}, Seat ${targetSeat}`,
      },
    });
  }

  // Not in this tournament. A dealer never adds a player: the cage sells the seat.
  return res.status(409).json({ success: false, error: notInTournamentError(playerName) });
}

/**
 * Clear any matching waiting/called cash waitlist row for a seated member (non-fatal).
 */
export async function clearMatchingWaitlist(supabase, { venueId, member, playerName, nowIso }) {
  try {
    let matchedRows = [];
    if (member?.user_id) {
      const { data, error } = await supabase
        .from('commander_waitlist')
        .select('id')
        .eq('venue_id', venueId)
        .eq('player_id', member.user_id)
        .in('status', ['waiting', 'called'])
        .limit(5);
      if (!error && Array.isArray(data) && data.length > 0) {
        matchedRows = data;
      }
    }
    if (matchedRows.length === 0 && playerName) {
      const { data, error } = await supabase
        .from('commander_waitlist')
        .select('id')
        .eq('venue_id', venueId)
        .ilike('player_name', escapeIlikeExact(playerName))
        .in('status', ['waiting', 'called'])
        .limit(5);
      if (!error && Array.isArray(data) && data.length > 0) {
        matchedRows = data;
      }
    }
    if (matchedRows.length === 0) return false;
    let clearedAny = false;
    for (const row of matchedRows) {
      const { error: upErr } = await supabase
        .from('commander_waitlist')
        .update({ status: 'seated', seated_at: nowIso })
        .eq('id', row.id);
      if (!upErr) clearedAny = true;
    }
    return clearedAny;
  } catch (err) {
    console.warn('[dealer/player-scan-in] Waitlist clear failed (non-fatal):', err?.message || err);
    return false;
  }
}

/**
 * Build a Map<seatNumber, occupantName> combining ALL THREE live cash seat stores:
 *   1. commander_table_sessions (active / paused / meal_break)
 *   2. commander_table_seats (status = occupied)
 *   3. commander_seats for any waiting / running / breaking game on this table
 */
export async function fetchOccupiedCashSeats(supabase, { venueId, tableId, tableNumber }) {
  const [sessionsRes, tableSeatsRes, gamesRes] = await Promise.all([
    supabase
      .from('commander_table_sessions')
      .select('seat_number, player_name')
      .eq('venue_id', venueId)
      .eq('table_number', tableNumber)
      .in('status', ['active', 'paused', 'meal_break']),
    supabase
      .from('commander_table_seats')
      .select('seat_number, player_name')
      .eq('venue_id', venueId)
      .eq('table_number', tableNumber)
      .eq('status', 'occupied'),
    tableId
      ? supabase
          .from('commander_games')
          .select('id')
          .eq('venue_id', venueId)
          .eq('table_id', tableId)
          .in('status', ['waiting', 'running', 'breaking'])
          .limit(5)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (sessionsRes.error) throw sessionsRes.error;
  if (tableSeatsRes.error) throw tableSeatsRes.error;
  if (gamesRes.error) throw gamesRes.error;

  const occupied = new Map();
  for (const s of sessionsRes.data || []) {
    if (s?.seat_number != null) occupied.set(Number(s.seat_number), s.player_name || 'Seated Player');
  }
  for (const s of tableSeatsRes.data || []) {
    if (s?.seat_number != null && !occupied.has(Number(s.seat_number))) {
      occupied.set(Number(s.seat_number), s.player_name || 'Seated Player');
    }
  }

  const gameIds = (gamesRes.data || []).map((g) => g.id).filter(Boolean);
  if (gameIds.length > 0) {
    const { data: gameSeats, error: gameSeatsErr } = await supabase
      .from('commander_seats')
      .select('seat_number, player_name')
      .in('game_id', gameIds)
      .in('status', ['occupied', 'reserved', 'away']);
    if (gameSeatsErr) throw gameSeatsErr;
    for (const s of gameSeats || []) {
      if (s?.seat_number != null && !occupied.has(Number(s.seat_number))) {
        occupied.set(Number(s.seat_number), s.player_name || 'Seated Player');
      }
    }
  }

  return occupied;
}

// Auth: STAFF session OR table-locked paired device credential (DEVICE_CREDENTIAL_HEADER -> 403 WRONG_TABLE on mismatch)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const hasDeviceCredHeader = Boolean(req.headers?.[DEVICE_CREDENTIAL_HEADER]);
    const caller = await resolveTableTabletCaller(req, res, supabase, {
      resolveFloorCallerImpl: resolveFloorCaller,
      guardStaffImpl: guardStaff,
    });
    if (!caller.ok) return;
    if (caller.access === 'staff' && denyTableStaff(res, caller.staff)) return;
    if (caller.access === 'staff' && denyIfTrainingOnlyStaff(res, caller.staff, 'Player Scan-In')) return;
    if (caller.access === 'staff' && await loadAndDenyIfTrainingOnly(supabase, res, caller.staff, 'Player Scan-In')) return;
    void hasDeviceCredHeader;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { qr_code, table_number, seat_number, venue_id } = body;
    const moveExisting = body.move_existing === true;

    if (!qr_code || typeof qr_code !== 'string' || !table_number) {
      return res.status(400).json({ success: false, error: 'QR Code And Table Number Are Required' });
    }

    // Fail-closed venue isolation before any DB read/write
    const resolvedVenueId =
      venue_id !== undefined && venue_id !== null && venue_id !== ''
        ? venue_id
        : caller.venueId;
    if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: resolvedVenueId }, 'Player Scan-In')) return;

    const tableNum = parseInt(table_number, 10);
    if (!Number.isInteger(tableNum) || tableNum < 1) {
      return res.status(400).json({ success: false, error: 'Table Number Must Be A Positive Integer' });
    }

    // Enforce table-lock for paired table tablets
    if (denyWrongDeviceTable(res, caller, tableNum)) return;

    // Request-level idempotency via commander_floor_operation_receipts so flaky Wi-Fi
    // retries with Idempotency-Key / X-Idempotency-Key replay the exact original 200 payload
    // without double-charging time or failing with ALREADY_SEATED.
    let idem = { active: false, handled: false, commit: async () => {}, fail: async () => {} };
    try {
      idem = await beginPromoIdempotency(supabase, req, res, {
        venueId: resolvedVenueId,
        operation: 'dealer_player_scan_in',
        intent: {
          table_number: tableNum,
          seat_number: seat_number ?? null,
          move_existing: moveExisting,
        },
      });
    } catch (idemErr) {
      console.warn('[dealer/player-scan-in] idempotency init warning:', idemErr?.message || idemErr);
    }
    if (idem.handled) return;

    let capturedStatus = null;
    let capturedBody = null;
    const outRes = idem.active
      ? {
          setHeader: (...a) => res.setHeader(...a),
          get headersSent() { return capturedStatus !== null || res.headersSent; },
          status(code) {
            capturedStatus = code;
            return this;
          },
          json(payload) {
            if (capturedStatus === null) capturedStatus = 200;
            capturedBody = payload;
            return this;
          },
        }
      : res;

    let idemFinalized = false;
    const finalizeIdem = async () => {
      if (!idem.active || idemFinalized) return;
      idemFinalized = true;
      if (capturedStatus !== null && capturedStatus >= 200 && capturedStatus < 300) {
        await idem.commit(capturedStatus, capturedBody);
      } else {
        await idem.fail();
      }
      if (capturedStatus !== null && !res.headersSent) {
        res.status(capturedStatus).json(capturedBody);
      }
    };

    try {
      // ── 0. Optional Must-Move / Table-Break Seat Transfer QR ticket ──
      // Paired table tablets (`caller.access === 'device'`) MUST present an HMAC-signed
      // `SEAT-MOVE-V2-...` token verified via `verifySeatTransferToken` (never unsigned
      // plaintext `SEAT-MOVE-...`, which would allow arbitrary UUID lookup & cross-table steals).
      const transferTicket = parseSeatTransferToken(qr_code);
      const looksLikeSignedTransfer = /^SEAT-MOVE-V2-/i.test(String(qr_code || '').trim());
      let verifiedTransferTicket = null;
      let activeTransferTicket = null;

      if (transferTicket || looksLikeSignedTransfer) {
        if (caller.access === 'device' || looksLikeSignedTransfer || transferTicket?.signed) {
          const verified = verifySeatTransferToken(qr_code, {
            expectedVenueId: resolvedVenueId,
            expectedToTable: tableNum,
          });
          if (!verified.ok) {
            outRes.status(verified.status).json({
              success: false,
              code: verified.code,
              error: verified.error,
              ...(verified.assigned_table_number !== undefined
                ? {
                    assigned_table_number: verified.assigned_table_number,
                    assigned_seat_number: verified.assigned_seat_number ?? null,
                  }
                : {}),
            });
            await finalizeIdem();
            return;
          }
          verifiedTransferTicket = verified.transfer;
          activeTransferTicket = verified.transfer;
        } else if (transferTicket) {
          // Staff path scanning a legacy unsigned transfer slip still enforces venue & target table.
          if (String(transferTicket.venueId) !== String(resolvedVenueId)) {
            outRes.status(403).json({
              success: false,
              code: 'CARD_OTHER_VENUE',
              error: 'Transfer Ticket Belongs To A Different Club',
            });
            await finalizeIdem();
            return;
          }
          if (transferTicket.toTable !== tableNum) {
            outRes.status(409).json({
              success: false,
              code: 'WRONG_TRANSFER_TABLE',
              error: `Player Transfer Ticket Is Assigned To Table ${transferTicket.toTable}${transferTicket.toSeat ? ` Seat ${transferTicket.toSeat}` : ''}`,
              assigned_table_number: transferTicket.toTable,
              assigned_seat_number: transferTicket.toSeat || null,
            });
            await finalizeIdem();
            return;
          }
          activeTransferTicket = transferTicket;
        }
      }
      const effectiveMoveExisting = moveExisting || Boolean(activeTransferTicket);

      // ── 1. Authoritative case-insensitive, venue-scoped QR / member_number lookup + cross-club guard ──
      // Paired devices require physical QR/card scan OR cryptographically verified SEAT-MOVE-V2 token.
      // A tournament ticket is read before any member lookup: it is never a
      // card code or a member number, even when it cannot be verified.
      let tournamentTicket = null;
      let ticketEntry = null;
      let ticketMember = null;
      if (isTournamentTicketToken(qr_code)) {
        const verifiedTicket = verifyTournamentTicket(qr_code, { expectedVenueId: resolvedVenueId });
        if (!verifiedTicket.ok) {
          outRes.status(verifiedTicket.status).json({ success: false, code: verifiedTicket.code, error: verifiedTicket.error });
          await finalizeIdem();
          return;
        }
        tournamentTicket = verifiedTicket.ticket;
        const holder = await loadTicketPlayer(supabase, { ticket: tournamentTicket, venueId: resolvedVenueId, columns: TOURNAMENT_ENTRY_COLUMNS });
        if (!holder) {
          outRes.status(404).json({ success: false, code: 'TICKET_ENTRY_NOT_FOUND', error: 'No Entry Matches This Ticket. Check It At The Tournament Desk.' });
          await finalizeIdem();
          return;
        }
        ticketEntry = holder.entry;
        ticketMember = holder.member;
      }

      const lookup = ticketMember ? { ok: true, member: ticketMember } : await lookupVenueMemberByScan(supabase, {
        venueId: resolvedVenueId,
        rawInput: activeTransferTicket ? activeTransferTicket.memberId : qr_code,
        allowUuid: caller.access === 'staff' || Boolean(verifiedTransferTicket),
        allowPhone: caller.access === 'staff',
        detectOtherClubQr: true,
      });
      if (!lookup.ok) {
        if (lookup.code === 'CARD_REVOKED' || lookup.code === 'CARD_REPLACED') {
          await emitBlockedScanSecurityAlert(supabase, {
            venueId: resolvedVenueId,
            code: lookup.code,
            tableNumber: tableNum,
            doorLabel: `Table ${tableNum} Tablet`,
          });
        }
        outRes.status(lookup.status).json({
          success: false,
          ...(lookup.code ? { code: lookup.code } : {}),
          error: lookup.status === 404 ? 'Member Not Found. QR Code Not Recognized.' : lookup.error,
        });
        await finalizeIdem();
        return;
      }
      const member = lookup.member;
      if (denyCrossVenue(outRes, { venue_id: caller.venueId }, member, 'Member')) {
        await finalizeIdem();
        return;
      }

      const playerName = ticketEntry?.player_name
        || `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';

      // Resolve the table before the membership policy; regulatory exclusions
      // still apply at every venue, while paid membership is club cash only.
      const { data: tableRow, error: tableErr } = await supabase
        .from('commander_tables')
        .select('id, venue_id, max_seats, mode, table_purpose, tournament_id')
        .eq('table_number', tableNum)
        .eq('venue_id', resolvedVenueId)
        .maybeSingle();
      if (tableErr) throw tableErr;
      if (!tableRow) {
        outRes.status(404).json({ success: false, error: 'Table Not Found At This Venue' });
        await finalizeIdem();
        return;
      }
      if (denyCrossVenue(outRes, { venue_id: caller.venueId }, tableRow, 'Table')) {
        await finalizeIdem();
        return;
      }
      if (tournamentTicket && String(tableRow.tournament_id || '').toLowerCase() !== tournamentTicket.tournamentId) {
        const refusal = await ticketWrongTable(supabase, { ticket: tournamentTicket, entry: ticketEntry, venueId: resolvedVenueId });
        outRes.status(409).json({
          success: false,
          code: refusal.code,
          error: refusal.message,
          assigned_table_number: ticketEntry.table_number ?? null,
          assigned_seat_number: ticketEntry.seat_number ?? null,
        });
        await finalizeIdem();
        return;
      }
      const policy = isTournamentTableRow(tableRow) ? null : await loadTableVenuePolicy(supabase, resolvedVenueId, {
        settingsColumns: 'venue_type, time_billing_rate, auto_comp_rate, shorthanded_max_seats, shorthanded_rate_discount_pct, shorthanded_comp_multiplier, desk_customization',
      });

      // ── 1b. Fail-closed compliance gate (UNCONDITIONAL on ALL venue types & table modes) ──
      const elig = await checkMemberScanEligibility(supabase, {
        member,
        venueId: resolvedVenueId,
        membershipRequired: policy?.membership_required !== false,
      });
      if (!elig.ok) {
        if (elig.code === 'MEMBER_BANNED' || elig.code === 'SELF_EXCLUDED') {
          await emitBlockedScanSecurityAlert(supabase, {
            venueId: resolvedVenueId,
            code: elig.code,
            memberName: playerName,
            memberId: member.id,
            tableNumber: tableNum,
            doorLabel: `Table ${tableNum} Tablet`,
          });
        }
        outRes.status(elig.status).json({
          success: false,
          code: elig.code,
          error: elig.error,
          member_name: playerName,
        });
        await finalizeIdem();
        return;
      }

      const requestedSeat =
        seat_number !== undefined && seat_number !== null && seat_number !== ''
          ? parseInt(seat_number, 10)
          : (activeTransferTicket?.toSeat || null);

      // ── 2b. TOURNAMENT TABLE PATH (NEVER writes commander_table_sessions!) ──
      if (isTournamentTableRow(tableRow)) {
        await seatOrVerifyTournamentMember(supabase, outRes, {
          caller,
          tableRow,
          tableNum,
          requestedSeat,
          member,
          playerName,
          resolvedVenueId,
          method: tournamentTicket ? 'ticket_scan' : 'qr_scan',
          ticketEntry,
        });
        await finalizeIdem();
        return;
      }

      // ── 3. CASH TABLE PATH ──
      const venueType = policy.venue_type;
      const settings = policy.settings;
      const isTimeBilled = policy.cash_time_billing_required;
      const membership = tableMembershipFields(member, policy);

      // Check membership status first (Texas cash mode only); time balance is checked
      // AFTER checking whether the member already has an active table session so an
      // already-seated player (whose card time was already claimed onto their session)
      // receives ALREADY_SEATED / 1-tap transfer instead of a false NO_TIME error.
      if (policy.membership_required && membership.membership_valid !== true) {
          outRes.status(400).json({
            success: false,
            error: 'Membership Is Not Active Or Has Expired.',
            member_name: playerName,
          });
          await finalizeIdem();
          return;
      }

      // ── 4. Check if already seated (venue-scoped, fail-closed on DB errors) ──
      const { data: existing, error: existingErr } = await supabase
        .from('commander_table_sessions')
        .select('id, table_number, seat_number, player_name, time_allocated_minutes, started_at')
        .eq('venue_id', resolvedVenueId)
        .eq('member_id', member.id)
        .in('status', ['active', 'paused', 'meal_break'])
        .limit(1);
      if (existingErr) {
        console.error('[dealer/player-scan-in] existing session check failed:', existingErr.message || existingErr);
        return res.status(500).json({ success: false, error: 'Failed To Check Existing Session' });
      }

      const existingSession = existing?.length > 0 ? existing[0] : null;
      if (existingSession && !effectiveMoveExisting) {
        return res.status(400).json({
          success: false,
          error: `Already Seated At Table ${existingSession.table_number} Seat ${existingSession.seat_number}`,
          error_code: 'ALREADY_SEATED',
          member_name: playerName,
          photo_url: member.photo_url || null,
          current_session_id: existingSession.id,
          current_table_number: existingSession.table_number,
          current_seat_number: existingSession.seat_number,
          same_table: Number(existingSession.table_number) === tableNum,
        });
      }

      // Table-tablet isolation: a paired device (`caller.access === 'device'`) may move
      // a player within its own table, but NEVER pull an active session off another table
      // unless authorized by a cryptographically signed SEAT-MOVE-V2 transfer ticket OR an
      // active floor/waitlist table-change assignment targeting this table.
      if (existingSession && effectiveMoveExisting && caller.access === 'device') {
        const isCrossTableMove = Number(existingSession.table_number) !== tableNum;
        if (isCrossTableMove) {
          if (verifiedTransferTicket) {
            if (
              verifiedTransferTicket.fromTable > 0
              && Number(verifiedTransferTicket.fromTable) !== Number(existingSession.table_number)
            ) {
              outRes.status(409).json({
                success: false,
                code: 'WRONG_TRANSFER_SOURCE_TABLE',
                error: `Player Is Currently Seated At Table ${existingSession.table_number}, Not Table ${verifiedTransferTicket.fromTable}`,
                current_table_number: existingSession.table_number,
                current_seat_number: existingSession.seat_number,
              });
              await finalizeIdem();
              return;
            }
          } else {
            const hasQueuedTransfer = hasActiveTableChangeAssignment(settings?.desk_customization, {
              member,
              playerName,
              fromTable: existingSession.table_number,
              toTable: tableNum,
            });
            if (!hasQueuedTransfer) {
              outRes.status(403).json({
                success: false,
                code: 'CROSS_TABLE_MOVE_REQUIRES_AUTHORIZATION',
                error: 'Cross-Table Moves From A Table Tablet Require A Signed Transfer Ticket Or Active Table-Change Assignment',
                current_table_number: existingSession.table_number,
                current_seat_number: existingSession.seat_number,
              });
              await finalizeIdem();
              return;
            }
          }
        }
      }

      // Check time balance for brand-new Texas cash sessions (skip when moving an active session)
      if (isTimeBilled && !(existingSession && effectiveMoveExisting)) {
        const timeBalance = member.time_balance_minutes || 0;
        if (timeBalance <= 0) {
          return res.status(400).json({
            success: false,
            error: 'No Time Remaining. Player Must Purchase Time First.',
            error_code: 'NO_TIME',
            member_name: playerName,
            member_id: member.id,
          });
        }
      }

      // ── 4b. Automated 2-Hour Rathole Minimum Re-Entry Buy-In Check (when buy-in amount is supplied) ──
      const requestedBuyinCents = extractRequestedBuyinCents(body);
      if (requestedBuyinCents !== null && !(existingSession && effectiveMoveExisting)) {
        let scanGameType = body.game_type ? String(body.game_type).trim() : '';
        let scanStakes = body.stakes ? String(body.stakes).trim() : '';
        if (!scanGameType || !scanStakes) {
          try {
            const { data: tableGameMeta, error: tableGameMetaErr } = await supabase
              .from('commander_tables')
              .select('game_type, stakes')
              .eq('id', tableRow.id)
              .eq('venue_id', resolvedVenueId)
              .maybeSingle();
            if (tableGameMetaErr) {
              console.warn('[dealer/player-scan-in] table game lookup warning:', tableGameMetaErr.message || tableGameMetaErr);
            } else if (tableGameMeta) {
              if (!scanGameType && tableGameMeta.game_type) scanGameType = String(tableGameMeta.game_type).trim();
              if (!scanStakes && tableGameMeta.stakes) scanStakes = String(tableGameMeta.stakes).trim();
            }
          } catch (metaErr) {
            console.warn('[dealer/player-scan-in] table game lookup exception:', metaErr?.message || metaErr);
          }
        }
        const ratholeCheck = await enforceReentryRatholeLock(supabase, {
          venueId: resolvedVenueId,
          playerId: member.user_id || null,
          memberId: member.id,
          gameType: scanGameType,
          stakes: scanStakes,
          requestedBuyinCents,
          overrideByStaffId:
            caller.access === 'staff' && (body.rathole_override_reason || body.override_reason)
              ? caller.staff?.id || null
              : null,
          overrideReason: body.rathole_override_reason || body.override_reason || null,
          overrideStaffRole: caller.access === 'staff' ? caller.staff?.role || null : null,
        });
        if (!ratholeCheck.allowed) {
          outRes.status(409).json({
            success: false,
            code: ratholeCheck.code || 'RATHOLE_MINIMUM_BUYIN_REQUIRED',
            error: ratholeCheck.message,
            required_min_buyin_cents: ratholeCheck.required_min_buyin_cents,
            departing_stack_cents: ratholeCheck.departing_stack_cents,
            shortfall_cents: ratholeCheck.shortfall_cents,
            lock_id: ratholeCheck.lock_id,
            expires_at: ratholeCheck.expires_at,
          });
          await finalizeIdem();
          return;
        }
      }

      // ── 5. Determine seat number checking ALL THREE seat stores (venue-scoped) ──
      const maxSeats = tableRow.max_seats || 9;
      let seatNum = requestedSeat;

      if (seatNum !== null && (!Number.isInteger(seatNum) || seatNum < 1 || seatNum > maxSeats)) {
        return res.status(400).json({ success: false, error: `Seat Must Be Between 1 And ${maxSeats}` });
      }

      const occupiedSeats = await fetchOccupiedCashSeats(supabase, {
        venueId: resolvedVenueId,
        tableId: tableRow.id,
        tableNumber: tableNum,
      });

      // When moving an existing session on the same table, exclude the player's own current
      // seat from occupiedSeats so they never self-block (and moving to the exact same seat
      // returns an idempotent 200 confirmation).
      if (existingSession && effectiveMoveExisting && Number(existingSession.table_number) === tableNum) {
        const ownSeat = Number(existingSession.seat_number);
        if (Number.isInteger(ownSeat)) {
          occupiedSeats.delete(ownSeat);
        }
        if (seatNum !== null && Number(seatNum) === ownSeat) {
          outRes.status(200).json({
            success: true,
            data: {
              mode: 'cash',
              action: 'moved_seat',
              session_id: existingSession.id,
              player_name: existingSession.player_name || playerName,
              member_id: member.id,
              table_number: tableNum,
              seat_number: ownSeat,
              from_table_number: tableNum,
              from_seat_number: ownSeat,
              time_allocated_minutes: existingSession.time_allocated_minutes || 0,
              time_minutes: existingSession.time_allocated_minutes || 0,
              venue_type: venueType,
              has_time_clock: isTimeBilled,
              ...membership,
              membership_tier: member.membership_tier || 'standard',
              photo_url: member.photo_url || null,
              started_at: existingSession.started_at || null,
            },
          });
          await finalizeIdem();
          return;
        }
      }

      if (!seatNum) {
        for (let s = 1; s <= maxSeats; s++) {
          if (!occupiedSeats.has(s)) {
            seatNum = s;
            break;
          }
        }
        if (!seatNum) {
          return res.status(409).json({
            success: false,
            code: 'TABLE_FULL',
            error: { code: 'TABLE_FULL', message: 'Table Is Full - No Seats Available.' },
          });
        }
      } else if (occupiedSeats.has(seatNum)) {
        return res.status(409).json({
          success: false,
          code: 'SEAT_OCCUPIED',
          error: {
            code: 'SEAT_OCCUPIED',
            message: `Seat ${seatNum} Is Occupied By ${occupiedSeats.get(seatNum)}`,
          },
        });
      }

      // ── 5b. 1-Tap Table-to-Table Move / Seat Change (preserves active time session) ──
      if (existingSession && effectiveMoveExisting) {
        const fromTable = existingSession.table_number;
        const fromSeat = existingSession.seat_number;
        const { data: movedSession, error: moveErr } = await supabase
          .from('commander_table_sessions')
          .update({
            table_number: tableNum,
            seat_number: seatNum,
          })
          .eq('id', existingSession.id)
          .eq('venue_id', resolvedVenueId)
          .in('status', ['active', 'paused', 'meal_break'])
          .select('id, player_name, member_id, table_number, seat_number, time_allocated_minutes, started_at')
          .maybeSingle();
        if (moveErr) {
          if (isUniqueViolation(moveErr)) {
            return res.status(409).json({
              success: false,
              code: 'SEAT_OCCUPIED',
              error: {
                code: 'SEAT_OCCUPIED',
                message: `Seat ${seatNum} At Table ${tableNum} Is Already Occupied`,
              },
            });
          }
          throw moveErr;
        }
        if (!movedSession) {
          return res.status(409).json({
            success: false,
            code: 'SESSION_STATE_CHANGED',
            error: {
              code: 'SESSION_STATE_CHANGED',
              message: 'Existing Session Could Not Be Moved Because It Is No Longer Active',
            },
          });
        }

        const movedPlayerName = movedSession.player_name || playerName;
        let moveIso = new Date().toISOString();
        try {
          const movedOut = await releaseGameSeatForTableSeat(supabase, {
            venueId: resolvedVenueId,
            tableNumber: fromTable,
            seatNumber: fromSeat,
            moving: true,
          });
          noteWrite(movedOut, 'dealer/player-scan-in:move:commander_seats.release', { venueId: resolvedVenueId });
          // The room's feeder order decides whether the player keeps the time they first sat in
          // this game (a seat change always does); this move used to restart it every time.
          moveIso = await movedSeatTime(supabase, {
            venueId: resolvedVenueId,
            fromTableNumber: fromTable,
            toTableNumber: tableNum,
            seatedAt: movedOut?.previous?.[0]?.seated_at,
            now: moveIso,
          });
          noteWrite(await supabase
            .from('commander_table_seats')
            .update({ status: 'empty', player_name: null, member_id: null, seated_at: null })
            .eq('venue_id', resolvedVenueId)
            .eq('table_number', fromTable)
            .eq('seat_number', fromSeat), 'dealer/player-scan-in:move:commander_table_seats.release');
          noteWrite(await supabase
            .from('commander_table_seats')
            .upsert(
              {
                venue_id: resolvedVenueId,
                table_number: tableNum,
                seat_number: seatNum,
                status: 'occupied',
                player_name: movedPlayerName,
                member_id: member.id,
                seated_at: moveIso,
              },
              { onConflict: 'venue_id,table_number,seat_number' }
            ), 'dealer/player-scan-in:move:commander_table_seats.occupy');
          noteWrite(await occupyGameSeatForTableSeat(supabase, {
            venueId: resolvedVenueId,
            tableNumber: tableNum,
            seatNumber: seatNum,
            player: {
              player_id: member.user_id || null,
              player_name: movedPlayerName,
            },
            seatedAt: moveIso,
          }), 'dealer/player-scan-in:move:commander_seats.occupy', { venueId: resolvedVenueId });
        } catch (seatSyncErr) {
          console.warn('[dealer/player-scan-in] move seat mirror sync error:', seatSyncErr?.message || seatSyncErr);
        }

        await rerouteOpenServiceRequestsOnSeatMove(supabase, {
          venueId: resolvedVenueId,
          moves: [{
            fromTableNumber: fromTable,
            fromSeatNumber: fromSeat,
            toTableNumber: tableNum,
            toSeatNumber: seatNum,
            playerId: member.user_id || null,
            memberId: member.id || null,
            playerName: movedPlayerName || null,
          }],
          reason: 'dealer_scan_in_move',
        });

        if (Number(fromTable) !== tableNum) {
          broadcastTableSync({
            venueId: resolvedVenueId,
            tableNumber: fromTable,
            reason: 'cash_player_moved_out',
          });
        }
        const moveShorthandedCfg = extractVenueShorthandedConfig(settings);
        const moveBaseTimeRate = Number(settings?.time_billing_rate) || 0;
        const moveShorthanded = computeShorthandedRates({
          occupiedSeats: occupiedSeats.size + 1,
          shorthandedMaxSeats: moveShorthandedCfg.shorthandedMaxSeats,
          rateDiscountPct: moveShorthandedCfg.enabled ? moveShorthandedCfg.rateDiscountPct : 0,
          compMultiplier: moveShorthandedCfg.enabled ? moveShorthandedCfg.compMultiplier : 1,
          baseTimeRate: moveBaseTimeRate,
          baseCompRate: Number(settings?.auto_comp_rate) || 0,
        });
        if (moveShorthandedCfg.enabled && moveBaseTimeRate > 0 && !moveShorthanded.isShorthanded) {
          try {
            const { error: revertMoveErr } = await supabase
              .from('commander_table_sessions')
              .update({ rate_per_hour: moveBaseTimeRate, applied_seat_discount_pct: 0 })
              .eq('venue_id', resolvedVenueId)
              .eq('table_number', tableNum)
              .in('status', ['active', 'paused', 'meal_break'])
              .gt('applied_seat_discount_pct', 0);
            if (revertMoveErr) {
              console.warn('[dealer/player-scan-in] short-handed move revert warning:', revertMoveErr.message || revertMoveErr);
            }
          } catch {
            // Non-fatal
          }
        }
        broadcastTableSync({
          venueId: resolvedVenueId,
          tableNumber: tableNum,
          reason: 'cash_player_moved_in',
        });

        outRes.status(200).json({
          success: true,
          data: {
            mode: 'cash',
            moved: true,
            from_table: fromTable,
            from_seat: fromSeat,
            session_id: movedSession.id,
            player_name: movedPlayerName,
            member_id: member.id,
            table_number: movedSession.table_number,
            seat_number: movedSession.seat_number,
            time_allocated_minutes: movedSession.time_allocated_minutes || 0,
            time_minutes: movedSession.time_allocated_minutes || 0,
            venue_type: venueType,
            has_time_clock: isTimeBilled,
            shorthanded: moveShorthanded,
            ...membership,
            membership_tier: member.membership_tier || null,
            photo_url: member.photo_url || null,
            started_at: movedSession.started_at || null,
          },
        });
        await finalizeIdem();
        return;
      }

      // ── 6. Claim time atomically (Texas cash) and create session ──
      let timeToAllocate = 0;
      if (isTimeBilled) {
        const { data: claimedMinutes, error: claimError } = await supabase
          .rpc('commander_claim_member_time_minutes', { p_member_id: member.id });

        if (claimError) {
          console.warn('Time claim error:', claimError);
          return res.status(500).json({ success: false, error: 'Failed To Reserve Time From Card' });
        }
        if (!claimedMinutes || claimedMinutes <= 0) {
          return res.status(400).json({
            success: false,
            error: 'No Time Remaining. Player Must Purchase Time First.',
            error_code: 'NO_TIME',
            member_name: playerName,
            member_id: member.id,
          });
        }
        timeToAllocate = claimedMinutes;
      }

      const shorthandedCfg = extractVenueShorthandedConfig(settings);
      const baseTimeRate = Number(settings?.time_billing_rate) || 0;
      const postScanOccupiedCount = occupiedSeats.size + 1;
      const shorthanded = computeShorthandedRates({
        occupiedSeats: postScanOccupiedCount,
        shorthandedMaxSeats: shorthandedCfg.shorthandedMaxSeats,
        rateDiscountPct: shorthandedCfg.enabled ? shorthandedCfg.rateDiscountPct : 0,
        compMultiplier: shorthandedCfg.enabled ? shorthandedCfg.compMultiplier : 1,
        baseTimeRate,
        baseCompRate: Number(settings?.auto_comp_rate) || 0,
      });

      const nowIso = new Date().toISOString();
      const sessionInsertPayload = {
        venue_id: resolvedVenueId,
        member_id: member.id,
        player_name: playerName,
        table_number: tableNum,
        seat_number: seatNum,
        time_allocated_minutes: timeToAllocate,
        time_added_minutes: 0,
        membership_tier: member.membership_tier || 'standard',
        member_number: member.member_number,
        status: 'active',
        started_at: nowIso,
        ...(shorthandedCfg.enabled && baseTimeRate > 0
          ? {
              rate_per_hour: shorthanded.effectiveTimeRate,
              applied_seat_discount_pct: shorthanded.discountPctApplied,
            }
          : {}),
      };

      const { data: session, error: sessionError } = await supabase
        .from('commander_table_sessions')
        .insert(sessionInsertPayload)
        .select()
        .maybeSingle();

      if (sessionError) {
        if (timeToAllocate > 0) {
          const { error: rollbackError } = await supabase
            .rpc('commander_adjust_member_balances', {
              p_member_id: member.id,
              p_comp_delta: 0,
              p_time_delta: timeToAllocate,
              p_earned_delta: 0,
              p_redeemed_delta: 0,
            });
          if (rollbackError) {
            console.error('[dealer/player-scan-in] CRITICAL: session insert failed AND the claimed minutes could not be returned:', {
              member_id: member.id,
              claimed_minutes: timeToAllocate,
              error: rollbackError.message || rollbackError,
            });
          }
        }
        if (isUniqueViolation(sessionError)) {
          return res.status(409).json({
            success: false,
            code: 'SEAT_OCCUPIED',
            error: {
              code: 'SEAT_OCCUPIED',
              message: `Seat ${seatNum} At Table ${tableNum} Is Already Occupied`,
            },
          });
        }
        throw sessionError;
      }
      if (!session) {
        throw new Error('Cash table session insert returned no row');
      }

      // ── 7. Visit tracking ──
      try {
        await recordMemberVisit(supabase, member, nowIso);
      } catch (error) {
        // The seat/session already committed. Surface the tracking failure
        // through the existing recorder without inviting a second seat write.
        noteWrite({ error }, 'dealer:record_member_visit', { venueId: member.venue_id });
      }

      // ── 8. Update table seat status & mirror game seat ──
      try {
        noteWrite(await supabase
          .from('commander_table_seats')
          .upsert(
            {
              venue_id: resolvedVenueId,
              table_number: tableNum,
              seat_number: seatNum,
              status: 'occupied',
              player_name: playerName,
              member_id: member.id,
              seated_at: nowIso,
            },
            { onConflict: 'venue_id,table_number,seat_number' }
          ), 'dealer/player-scan-in:commander_table_seats.upsert');
        noteWrite(await occupyGameSeatForTableSeat(supabase, {
          venueId: resolvedVenueId,
          tableNumber: tableNum,
          seatNumber: seatNum,
          player: {
            player_id: member.user_id || null,
            player_name: playerName,
          },
        }), 'dealer/player-scan-in:commander_seats.occupy', { venueId: resolvedVenueId });
        if (member.user_id) {
          await ensureActivePlayerSession(supabase, {
            venueId: resolvedVenueId,
            playerId: member.user_id,
            playerName,
            nowIso: session.started_at || nowIso,
            incrementGames: true,
          });
        }
      } catch (e) {
        console.warn('Seat upsert failed (non-fatal):', e.message);
      }

      // ── 8b. Clear matching waitlist entry (non-fatal) ──
      const waitlistCleared = await clearMatchingWaitlist(supabase, {
        venueId: resolvedVenueId,
        member,
        playerName,
        nowIso,
      });

      // ── 9. Log check-in ──
      try {
        noteWrite(await supabase
          .from('commander_checkins')
          .insert({
            member_id: member.id,
            venue_id: resolvedVenueId,
            checked_in_at: nowIso,
          }), 'dealer/player-scan-in:commander_checkins.insert');
      } catch (e) {
        console.warn('Check-in log failed (non-fatal):', e.message);
      }

      // When seat (shorthanded_max_seats + 1) scans in, automatically revert short-handed
      // table sessions back to the venue's standard full-ring hourly rate.
      if (shorthandedCfg.enabled && baseTimeRate > 0 && !shorthanded.isShorthanded) {
        try {
          const { error: revertErr } = await supabase
            .from('commander_table_sessions')
            .update({
              rate_per_hour: baseTimeRate,
              applied_seat_discount_pct: 0,
            })
            .eq('venue_id', resolvedVenueId)
            .eq('table_number', tableNum)
            .in('status', ['active', 'paused', 'meal_break'])
            .gt('applied_seat_discount_pct', 0);
          if (revertErr) {
            console.warn('[dealer/player-scan-in] short-handed rate revert warning:', revertErr.message || revertErr);
          }
        } catch {
          // Non-fatal
        }
      }

      broadcastTableSync({
        venueId: resolvedVenueId,
        tableNumber: tableNum,
        reason: 'cash_player_scan_in',
      });

      outRes.status(200).json({
        success: true,
        data: {
          mode: 'cash',
          session_id: session.id,
          player_name: playerName,
          member_id: member.id,
          table_number: tableNum,
          seat_number: seatNum,
          time_allocated_minutes: timeToAllocate,
          time_minutes: timeToAllocate,
          waitlist_cleared: waitlistCleared,
          venue_type: venueType,
          has_time_clock: isTimeBilled,
          shorthanded,
          ...membership,
          membership_tier: member.membership_tier || 'standard',
          photo_url: member.photo_url || null,
          started_at: session.started_at,
        },
      });
      await finalizeIdem();
      return;
    } catch (err) {
      const policyError = tablePolicyErrorResponse(err);
      if (policyError && !res.headersSent) {
        outRes.status(policyError.status).json(policyError.body);
        await finalizeIdem();
        return;
      }
      await finalizeIdem();
      console.warn('Player scan-in error:', err);
      if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
    } finally {
      await finalizeIdem();
    }
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
