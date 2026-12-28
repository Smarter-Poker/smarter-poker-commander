/**
 * Promote Alternate API
 * POST /api/commander/tournaments/[id]/entries/[entryId]/promote
 *
 * The Tournament Director seats a waiting alternate (owner ruling 2026-12-23).
 * This is the ONLY way an alternate gets a chair: no bust, cancellation, move
 * or tablet does it. Body: { table_number, seat_number, expected_table_id };
 * with no seat named, the first open seat on the emptiest table is used.
 *
 * The player arrives at the table unverified, so the dealer checks the receipt
 * or the ID when they sit down. An unpaid alternate is refused: the tablet
 * would not show them, and the chair would look empty with someone in it.
 */
import { enqueueSeatChangeReceipts } from '../../../../../../src/lib/commander/printQueue';
import { issueTournamentTicket } from '../../../../../../src/lib/commander/tournamentTicketToken';
import { roomPrinterOnline } from '../../../../../../src/lib/commander/roomPrinterStatus';
import { tellPlayerTheirSeat } from '../../../../../../src/lib/commander/playerSeatNotice';
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { logAction } from '../../../../../../src/lib/commander/audit';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { claimOpenSeat } from '../../../../../../src/lib/commander/tournamentSeating';
import { seatConflictResponse, isUniqueViolation, conflictError } from '../../../../../../src/lib/commander/dbErrors';
import { notifyNextAlternates } from '../../../../../../src/lib/commander/alternateNotifications';
import { denyCrossVenue } from '../../../../../../src/lib/commander/venueScope';
import { denyNonDirector } from '../../../../../../src/lib/commander/tournamentRoles';
import { isBeforeStart, readAlternates, readFloorSeats } from '../../../../../../src/lib/commander/alternateQueue';
import { isTableSeatPaid, unpaidSeatError } from '../../../../../../src/lib/commander/tournamentEntryPaid';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { broadcastTableSync } from '../../../../../../src/lib/commander/tableTabletAuth';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../../../src/lib/commander/serviceRequestReroute';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/entries/[entryId]/promote');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const refuse = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

/** The bust that opened this chair, so an undo can say who took it. */
async function bustThatOpened(tournamentId, table, seat) {
  const { data, error } = await getSupabase()
    .from('commander_tournament_entries')
    .select('id, metadata')
    .eq('tournament_id', tournamentId)
    .eq('status', 'eliminated')
    .order('eliminated_at', { ascending: false })
    .limit(100);
  if (error) {
    console.warn('[promote.js] bust lookup failed:', error.message || error);
    return null;
  }
  const match = (data || []).find(({ metadata }) =>
    Number(metadata?.seat_at_bust?.table) === table && Number(metadata?.seat_at_bust?.seat) === seat);
  return match?.id || null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff || denyNonDirector(res, staff)) return;

    const { id: tournamentId, entryId } = req.query;

    const [{ data: tournament, error: tournamentErr }, { data: entry, error: entryErr }] = await Promise.all([
      getSupabase()
        .from('commander_tournaments')
        .select('id, venue_id, name, status, starting_chips, max_entries, buyin_amount, buyin_fee, bounty_amount')
        .eq('id', tournamentId)
        .maybeSingle(),
      getSupabase()
        .from('commander_tournament_entries')
        .select('id, player_id, player_name, status, current_chips, payment_method, cashier_staff_id, metadata')
        .eq('id', entryId)
        .eq('tournament_id', tournamentId)
        .maybeSingle()
    ]);

    if (tournamentErr || entryErr) {
      const lookupErr = tournamentErr || entryErr;
      console.error('[promote.js] Initial lookup error:', lookupErr.message || lookupErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Database Error' }
      });
    }

    if (!tournament || !entry) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: !tournament ? 'Tournament Not Found' : 'Entry Not Found' }
      });
    }
    
    // Venue scope: a valid session for one room must never reach
    // another room's tournament. See src/lib/commander/venueScope.js.
    if (denyCrossVenue(res, staff, tournament)) return;
    if (entry.status !== 'alternate') {
      return res.status(400).json({
        success: false,
        error: { code: 'NOT_ALTERNATE', message: 'Entry Is Not An Alternate' }
      });
    }
    if (!['scheduled', 'registration', 'registering', 'running', 'paused'].includes(tournament.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STATUS', message: 'Alternates Cannot Be Seated For This Tournament Status' }
      });
    }

    if (!isTableSeatPaid(entry, tournament)) {
      return res.status(409).json({ success: false, error: unpaidSeatError(entry.player_name) });
    }

    const [queue, floor] = await Promise.all([
      readAlternates(getSupabase(), tournamentId),
      readFloorSeats(getSupabase(), tournament),
    ]);
    const queuePosition = queue.findIndex((e) => e.id === entryId) + 1 || null;
    const stamp = { seated_from_alternates_at: new Date().toISOString(), seated_from_alternates_by: staff.id };

    // Before the start with no tables assigned there is no chair to pick. The
    // player joins the field and gets a seat at the draw like everyone else.
    if (!floor.tables.length && isBeforeStart(tournament)) {
      if (tournament.max_entries && floor.live >= tournament.max_entries) {
        return refuse(res, 409, 'FIELD_FULL', 'The Field Is Still Full. A Player Has To Cancel First.');
      }
      const { data: joined, error: joinErr } = await getSupabase()
        .from('commander_tournament_entries')
        .update({ status: 'registered', metadata: { ...(entry.metadata || {}), ...stamp } })
        .eq('id', entryId)
        .eq('tournament_id', tournamentId)
        .eq('status', 'alternate')
        .select()
        .maybeSingle();
      if (joinErr) throw joinErr;
      if (!joined) return refuse(res, 409, 'ALREADY_PROMOTED', 'Alternate Was Already Seated By Another Client');
      await logAction({ action: 'promote_alternate', category: 'tournament' }, {
        venueId: tournament.venue_id, staffId: staff.id, targetId: entryId,
        targetType: 'commander_tournament_entries', targetName: entry.player_name || 'Player',
        metadata: { tournament_id: tournamentId, queue_position: queuePosition, joined_field: true }, req
      });
      notifyNextAlternates(getSupabase(), tournament);
      return res.status(200).json({
        success: true,
        data: { entry: joined, message: `${entry.player_name || 'Player'} Is In The Field. They Get A Seat At The Draw.` }
      });
    }

    // A chair owed to a player already in the field is not open.
    if (floor.tables.length && floor.open <= floor.unseated) {
      return floor.open > 0
        ? refuse(res, 409, 'SEATS_HELD', 'The Open Seats Belong To Registered Players Without A Seat. Seat Them First Or Add A Table.')
        : refuse(res, 409, 'NO_OPEN_SEATS', 'No Open Seats. A Player Has To Bust, Or Add A Table.');
    }

    let tableNumber = null;
    let seatNumber = null;
    let promoted = null;

    if (req.body?.table_number != null || req.body?.seat_number != null) {
      tableNumber = Number(req.body?.table_number);
      seatNumber = Number(req.body?.seat_number);
      if (!Number.isInteger(tableNumber) || tableNumber < 1 || !Number.isInteger(seatNumber) || seatNumber < 1) {
        return refuse(res, 400, 'VALIDATION_ERROR', 'Choose Both A Table And A Seat');
      }
      const table = floor.tables.find((t) => Number(t.table_number) === tableNumber);
      const expectedId = req.body?.expected_table_id;
      if (!table || seatNumber > (Number(table.max_seats) || 9) || (expectedId && expectedId !== table.id)) {
        return refuse(res, 409, 'TABLE_CHANGED', 'That Table Changed. Choose The Seat Again.');
      }
      // uq_commander_entries_live_seat decides who gets the chair; the status
      // filter stops a double tap.
      const { data: seated, error: seatError } = await getSupabase()
        .from('commander_tournament_entries')
        .update({
          status: 'seated',
          table_number: tableNumber,
          seat_number: seatNumber,
          ...(Number(entry.current_chips) > 0 ? {} : { current_chips: Number(tournament.starting_chips) || 0 })
        })
        .eq('id', entryId)
        .eq('tournament_id', tournamentId)
        .eq('status', 'alternate')
        .select()
        .maybeSingle();
      if (seatError) {
        if (seatConflictResponse(res, seatError, {
          tableNumber, seatNumber, playerName: entry.player_name, action: 'Alternate Seating'
        })) return;
        throw seatError;
      }
      if (!seated) return refuse(res, 409, 'ALREADY_PROMOTED', 'Alternate Was Already Seated By Another Client');
      promoted = seated;
    } else {
      // The seat is chosen and claimed in one locked statement, so two
      // Directors can never be handed the same chair.
      const seat = await claimOpenSeat(getSupabase(), tournamentId, entryId, 'alternate');
      if (!seat) {
        return refuse(res, 409, 'NO_OPEN_SEATS', 'No Open Seats Available, Or The Alternate Was Just Seated. Break A Seat Free Or Add A Table.');
      }
      tableNumber = seat.table_number;
      seatNumber = seat.seat_number;
    }

    // Who seated them and which bust opened the chair. Any check from before
    // they had a seat is dropped: the dealer verifies at the table.
    const {
      verified_at: _at, verified_by: _by, verified_by_staff_id: _staff, verified_method: _method,
      incoming_move: _move, ...keptMeta
    } = entry.metadata || {};
    const openedBy = await bustThatOpened(tournamentId, tableNumber, seatNumber);
    const { data: stamped, error: stampErr } = await getSupabase()
      .from('commander_tournament_entries')
      .update({ metadata: { ...keptMeta, ...stamp, ...(openedBy ? { promoted_for_entry: openedBy } : {}) } })
      .eq('id', entryId)
      .eq('tournament_id', tournamentId)
      .select()
      .maybeSingle();
    if (stampErr) console.warn('[promote.js] seat stamp failed:', stampErr.message || stampErr);
    promoted = stamped || promoted || { ...entry, status: 'seated', table_number: tableNumber, seat_number: seatNumber };

    if (entry.table_number != null) {
      await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
        venueId: tournament.venue_id,
        moves: [{
          fromTableNumber: entry.table_number,
          fromSeatNumber: entry.seat_number ?? null,
          toTableNumber: tableNumber,
          toSeatNumber: seatNumber,
          playerId: entry.player_id || null,
          playerName: entry.player_name || null,
        }],
        reason: 'tournament_promote_alternate',
      });
    }

    // The tablet first: the dealer sees them before they reach the table.
    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber,
      reason: 'promote_alternate',
    });

    // Their rebuy or registration receipt had no seat on it, so a slip with one prints
    // where the Table Break slips do (2026-12-24).
    const slip = await enqueueSeatChangeReceipts(getSupabase(), {
      venueId: tournament.venue_id,
      tournamentId,
      source: 'alternate_seated',
      createdBy: staff.id,
      receipts: [{
        tournament_name: tournament.name, player_name: entry.player_name || 'Player', to_table: tableNumber, to_seat: seatNumber,
        chips: Number(promoted.current_chips) || null, timestamp: new Date().toISOString(),
        seat_ticket: issueTournamentTicket({ venueId: tournament.venue_id, tournamentId, entryId }) || '',
      }],
    });
    const printerOnline = slip ? await roomPrinterOnline(getSupabase(), tournament.venue_id) : null;

    // The queue just moved up by one. Everyone behind this player is now in a
    // different position and nobody would otherwise be told. Fire and forget:
    // a push failure must never fail a seating that has already happened.
    notifyNextAlternates(getSupabase(), tournament);

    await logAction({ action: 'promote_alternate', category: 'tournament' }, {
      venueId: tournament.venue_id,
      staffId: staff.id,
      targetId: entryId,
      targetType: 'commander_tournament_entries',
      targetName: entry.player_name || 'Player',
      metadata: { tournament_id: tournamentId, table_number: tableNumber, seat_number: seatNumber, queue_position: queuePosition },
      req
    });


    await tellPlayerTheirSeat(getSupabase(), { tournament, entry: promoted, table: tableNumber, seat: seatNumber });

    return res.status(200).json({
      success: true,
      data: {
        entry: promoted,
        slip_queued: Boolean(slip),
        message: `${entry.player_name || 'Alternate'} Seated At Table ${tableNumber}, Seat ${seatNumber}. ${!slip ? 'The Seat Slip Could Not Be Printed.' : printerOnline === false ? 'The Seat Slip Is Waiting: The Room Printer Is Not On.' : 'The Seat Slip Is Printing.'} The Dealer Verifies Them When They Sit Down.`
      }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[promote.js] Error:', err);
    if (!res.headersSent) {
      // A unique violation thrown from anywhere in this handler is a seat
      // collision, not a server fault. Never report it as a 500.
      if (isUniqueViolation(err)) {
        return res.status(409).json({ success: false, error: conflictError(err, { action: 'Alternate Seating' }) });
      }
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Seat Alternate' }
      });
    }
  }
}
