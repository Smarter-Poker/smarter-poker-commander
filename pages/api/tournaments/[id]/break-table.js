/**
 * Break Table API
 * POST /api/commander/tournaments/[id]/break-table
 * Dissolves a tournament table and moves all players to other tables.
 * Used by TD Tablet Table Map when a floor manager manually breaks a table.
 * Returns receipt data (Potawatomi TOURNAMENT SEAT CHANGE CARD format).
 */
import { matchEntrySnapshot } from '../../../../src/lib/commander/tournamentTicket';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { enqueueSeatChangeReceipts } from '../../../../src/lib/commander/printQueue';
import { rowConflict, countCollisions } from '../../../../src/lib/commander/dbErrors';
import { issueTournamentTicket } from '../../../../src/lib/commander/tournamentTicketToken';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import { sendSMS, isTwilioConfigured } from '../../../../src/lib/commander/twilio';
import { sendPushNotification, isOneSignalConfigured } from '../../../../src/lib/commander/pushNotifications';
import { sendWebPushToPlayer } from '../../../../src/lib/commander/webPushSender';
import { createSeatSlipReference } from '../../../../src/lib/commander/seatSlipReference';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { seatMovePatch } from '../../../../src/lib/commander/seatMovePatch';
import { notifySeatTables, tablesOfMoves } from '../../../../src/lib/commander/seatTableSync';
import { runInBatches } from '../../../../src/lib/commander/batchAsync';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../src/lib/commander/serviceRequestReroute';

/**
 * Non-blocking Automated Seat-Move Slip Dispatch for table breaks.
 * Sends SMS (if Twilio is configured and player_phone exists), OneSignal push
 * (if configured and player_id exists), and records in-app slip notifications.
 * Never throws or blocks table break completion.
 */
export async function dispatchSeatMoveSlips(supabase, { tournament, tournamentId, venueName, movedPlayers }) {
  try {
    const moves = Array.isArray(movedPlayers) ? movedPlayers : [];
    if (moves.length === 0) return 0;

    const smsReady = isTwilioConfigured();
    const pushReady = isOneSignalConfigured();
    const nowIso = new Date().toISOString();
    const tournamentName = tournament?.name || 'Tournament';
    const roomName = venueName || 'Poker Room';

    const dispatchedEntryIds = new Set();
    const deliveryTasks = [];
    const inAppRows = [];

    for (const m of moves) {
      const title = `Seat Move — New Table ${m.to_table}, Seat ${m.to_seat}`;
      const message = `${roomName}: ${tournamentName} Seat Move — New Table ${m.to_table}, Seat ${m.to_seat}.`;

      if (smsReady && m.player_phone) {
        deliveryTasks.push(
          sendSMS(m.player_phone, message)
            .then((smsRes) => {
              if (smsRes?.success) dispatchedEntryIds.add(m.entry_id);
            })
            .catch((err) => {
              console.warn('[tournaments/break-table] seat-move SMS failed:', err?.message || err);
            })
        );
      }

      if (pushReady && m.player_id) {
        deliveryTasks.push(
          sendPushNotification({
            externalUserIds: [m.player_id],
            title,
            message,
            url: `/hub/commander/tournament/${tournamentId}/my-status`,
            data: {
              type: 'seat_move_slip',
              tournament_id: tournamentId,
              from_table: m.from_table,
              from_seat: m.from_seat,
              to_table: m.to_table,
              to_seat: m.to_seat
            }
          })
            .then((pushRes) => {
              if (pushRes?.success) dispatchedEntryIds.add(m.entry_id);
            })
            .catch((err) => {
              console.warn('[tournaments/break-table] seat-move push failed:', err?.message || err);
            })
        );
      }

      if (m.player_id) {
        deliveryTasks.push(
          sendWebPushToPlayer(supabase, {
            venueId: tournament?.venue_id ?? null,
            playerId: m.player_id,
            payload: {
              title,
              body: message,
              tag: `table-break-${tournamentId}-${m.entry_id}`,
              requireInteraction: true,
              data: {
                url: `/hub/commander/tournament/${tournamentId}/my-status`,
                type: 'seat_move_slip',
                tournament_id: tournamentId,
                to_table: m.to_table,
                to_seat: m.to_seat,
              },
            },
          })
            .then((wpRes) => {
              if ((wpRes?.sent || 0) > 0) dispatchedEntryIds.add(m.entry_id);
            })
            .catch((err) => {
              console.warn('[tournaments/break-table] seat-move webpush failed:', err?.message || err);
            })
        );
      }

      if (m.player_id) {
        inAppRows.push({
          entry_id: m.entry_id,
          row: {
            player_id: m.player_id,
            venue_id: tournament?.venue_id ?? null,
            notification_type: 'custom',
            title,
            message,
            channel: pushReady ? 'push' : (smsReady && m.player_phone ? 'sms' : 'in_app'),
            status: 'sent',
            sent_at: nowIso,
            metadata: {
              tournament_id: tournamentId,
              tournament_name: tournamentName,
              sub_type: 'seat_move_slip',
              from_table: m.from_table,
              from_seat: m.from_seat,
              to_table: m.to_table,
              to_seat: m.to_seat
            }
          }
        });
      }
    }

    if (deliveryTasks.length > 0) {
      await Promise.allSettled(deliveryTasks);
    }

    if (inAppRows.length > 0) {
      const { error: notifErr } = await supabase
        .from('commander_notifications')
        .insert(inAppRows.map((item) => item.row));

      if (notifErr) {
        console.error('[tournaments/break-table] commander_notifications insert failed', {
          tournamentId, rows: inAppRows.length, code: notifErr.code, message: notifErr.message
        });
      } else {
        for (const item of inAppRows) {
          dispatchedEntryIds.add(item.entry_id);
        }
      }
    }

    return dispatchedEntryIds.size;
  } catch (err) {
    console.warn('[tournaments/break-table] dispatchSeatMoveSlips failed:', err?.message || err);
    return 0;
  }
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/break-table');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Only tournament directors for this venue can authorize a table break.
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // guardStaff, not guardWriteStaff. This route only accepts POST (it 405s
    // everything else immediately below), so the GET pass-through in
    // guardWriteStaff buys nothing here - it just means _g is the BOOLEAN true
    // on a path that can still be reached if the method check is ever moved or
    // reordered. Two routes already read _g.id to attribute money
    // (rebuy/addon p_processed_by), which would silently become undefined.
    // guardStaff always returns the staff row or ends the request.
    const _g = await guardStaff(req, res); if (!_g) return;
    // 2026-12-10 (lane CMD-C): directing an event is for the Tournament Director roles the screens allow
    // (owner, manager, dual rate, floor). This route answered any staff session.
    if (denyNonDirector(res, _g)) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const { id: tournamentId } = req.query;
    if (!tournamentId) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
    }

    try {
      const { table_number, assignments } = req.body || {};
      if (!(Number.isSafeInteger(Number(table_number)) && Number(table_number) > 0) || !Array.isArray(assignments) || !assignments.length || assignments.length > 12) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'table_number And assignments Array Required' }
        });
      }

      // Fetch tournament for name, buyin_amount, and venue_id
      const { data: tournament, error: tErr } = await getSupabase()
        .from('commander_tournaments')
        .select('id, name, buyin_amount, venue_id, status')
        .eq('id', tournamentId)
        .maybeSingle();
      if (tErr || !tournament) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      }
      
      // Venue scope: a valid session for one room must never reach
      // another room's tournament. See src/lib/commander/venueScope.js.
      if (denyCrossVenue(res, _g, tournament)) return;

      // Fetch real venue data from both tables in parallel.
      // 2026-08-20 audit fix: this read `venues`, whose id is a UUID and which
      // holds zero rows. commander_tournaments.venue_id is an INTEGER FK to
      // poker_venues, so the comparison was a type error, the error was
      // discarded, and every printed seat-change card said "Smarter Poker"
      // with no city/state.
      const [venueRes, settingsRes] = await Promise.all([
        getSupabase().from('poker_venues').select('name, city, state, logo_url').eq('id', tournament.venue_id).maybeSingle(),
        getSupabase().from('commander_venue_settings').select('club_logo_url').eq('venue_id', tournament.venue_id).maybeSingle()
      ]);
      const venueName = venueRes.data?.name || 'Smarter Poker';
      const venueCity = venueRes.data?.city || null;
      const venueState = venueRes.data?.state || null;
      const venueLogoUrl = settingsRes.data?.club_logo_url || venueRes.data?.logo_url || null;

      if (['completed','cancelled'].includes(tournament.status)) {
        return res.status(409).json({ success: false, error: 'Tournament Has Ended' });
      }
      // Validate all assignments have required fields
      for (const a of assignments) {
        if (!a?.entry_id || !Number.isSafeInteger(a.to_table) || a.to_table <= 0 ||
            !Number.isSafeInteger(a.to_seat) || a.to_seat <= 0 || a.to_seat > 12 || a.to_table === Number(table_number)) {
          return res.status(400).json({
            success: false,
            error: { code: 'VALIDATION_ERROR', message: 'Each Assignment Needs entry_id, to_table, to_seat' }
          });
        }
      }

      // Check for seat conflicts in assignments
      const seatKeys = new Set();
      for (const a of assignments) {
        const key = `${a.to_table}-${a.to_seat}`;
        if (seatKeys.has(key)) {
          return res.status(400).json({
            success: false,
            error: { code: 'DUPLICATE_SEAT', message: `Duplicate Assignment: Table ${a.to_table} Seat ${a.to_seat}` }
          });
        }
        seatKeys.add(key);
      }

      // Check destination seats are not already occupied (batch query - avoids N+1).
      // Entries that are themselves being moved off the broken table are not
      // conflicts. Limit raised from 100: a truncated read silently skipped
      // seats in large fields and the guard missed real conflicts.
      const movingEntryIds = new Set(assignments.map(a => a.entry_id));
      const involved = [...new Set([Number(table_number), ...assignments.map(a => a.to_table)])];
      const { data: room, error: roomError } = await getSupabase().from('commander_tables')
        .select('table_number,max_seats,status').eq('venue_id', tournament.venue_id)
        .eq('tournament_id', tournamentId).eq('mode', 'tournament').in('table_number', involved);
      if (roomError) throw roomError;
      const capacities = new Map((room || []).map(t => [t.table_number, t.status === 'maintenance' ? 0 : t.max_seats]));
      if (movingEntryIds.size !== assignments.length || !capacities.has(Number(table_number)) ||
          assignments.some(a => !(capacities.get(a.to_table) >= a.to_seat))) {
        return res.status(409).json({ success: false, error: 'Table Assignments Changed. Review The Floor Again.' });
      }
      const { data: liveSeats, error: cErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, table_number, seat_number, player_name')
        .eq('tournament_id', tournamentId)
        .in('table_number', involved)
        // SEAT OCCUPANCY: LIVE_SEAT_STATUSES mirrors the uq_commander_entries_live_seat
        // index exactly. 'registered' holds a chair - omitting it made this probe
        // report a taken seat as free, and the index then raised a 23505 the floor
        // saw as a phantom "another device filled it first". 'bagged' holds none.
        .in('status', LIVE_SEAT_STATUSES);

      // A discarded error here made the guard pass on an empty result and the
      // break went on to overwrite live seats.
      if (cErr) {
        console.error('[tournaments/break-table] seat conflict read failed', {
          tournamentId, code: cErr.code, message: cErr.message, details: cErr.details,
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Verify Destination Seats' } });
      }

      const conflictingSeats = liveSeats || [];

      const sourceSeats = new Map(conflictingSeats.filter(e => e.table_number === Number(table_number))
        .map(e => [e.id, e.seat_number]));
      if (assignments.some(a => !sourceSeats.has(a.entry_id) ||
          (a.from_seat != null && sourceSeats.get(a.entry_id) !== a.from_seat))) {
        return res.status(409).json({ success: false, error: 'Source Seats Changed. Review The Break Again.' });
      }
      const occupant = conflictingSeats.find(e =>
        !movingEntryIds.has(e.id) &&
        assignments.some(a => a.to_table === e.table_number && a.to_seat === e.seat_number)
      );
      if (occupant) {
        return res.status(409).json({
          success: false,
          error: { code: 'SEAT_OCCUPIED', message: `Seat ${occupant.seat_number} At Table ${occupant.table_number} Already Occupied By ${occupant.player_name}` }
        });
      }

      // Every live player on the table being broken MUST have an assignment.
      // Without this the table was released back to the pool while a player was
      // still recorded as sitting at it, and that player vanished from the map.
      // table_number arrives as JSON and may be a string; the column is INTEGER.
      const breakTableNum = Number(table_number);
      const leftBehind = conflictingSeats.filter(e =>
        e.table_number === breakTableNum && !movingEntryIds.has(e.id)
      );
      if (leftBehind.length > 0) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'PLAYERS_LEFT_BEHIND',
            message: `Table ${table_number} Still Has ${leftBehind.length} Unassigned Player(s): ${leftBehind.map(e => e.player_name || 'Unknown').join(', ')}`
          }
        });
      }

      // Execute all moves in bounded concurrent batches
      const results = [];
      const movedContactRecords = [];
      const errors = [];

      const moveOutcomes = await runInBatches(assignments, 10, async (a) => {
        const { data: entry, error: readErr } = await getSupabase()
          .from('commander_tournament_entries')
          .select('status, table_number, seat_number, player_name, player_id, player_phone, current_chips, metadata')
          .eq('id', a.entry_id)
          .eq('tournament_id', tournamentId)
          .maybeSingle();

        if (readErr) {
          return { ok: false, error: { entry_id: a.entry_id, error: readErr.message } };
        }
        if (!entry) {
          return { ok: false, error: { entry_id: a.entry_id, error: 'Entry Not Found In This Tournament' } };
        }

        if (entry.table_number !== breakTableNum || sourceSeats.get(a.entry_id) !== entry.seat_number ||
            !LIVE_SEAT_STATUSES.includes(entry.status)) {
          return { ok: false, error: { entry_id: a.entry_id, error: 'Source Seat Changed' } };
        }
        const movedAt = new Date().toISOString();
        const write = getSupabase()
          .from('commander_tournament_entries')
          .update(seatMovePatch(entry, { table: a.to_table, seat: a.to_seat }, {
            actor: _g.display_name || _g.name || 'Staff',
            at: movedAt,
            metadata: { move_reason: 'table_break' },
          }))
          .eq('id', a.entry_id)
          // Scope to this tournament so a stray entry_id cannot be moved
          .eq('tournament_id', tournamentId);

        const { data: saved, error: uErr } = await matchEntrySnapshot(write, entry).select('id').maybeSingle();
        if (!uErr && !saved) return { ok: false, error: { entry_id: a.entry_id, error: 'Entry Changed' } };
        if (uErr) {
          // One player's collision must not abort the break: the remaining
          // players still need moving, and the table is deliberately NOT
          // released while any error stands (see below), so nobody is stranded.
          return {
            ok: false,
            error: rowConflict(uErr, {
              entryId: a.entry_id,
              playerName: entry.player_name,
              tableNumber: a.to_table,
              seatNumber: a.to_seat,
              action: 'Table Break'
            })
          };
        }

        return {
          ok: true,
          result: {
            entry_id: a.entry_id,
            player_name: entry?.player_name,
            from_table: entry?.table_number,
            from_seat: entry?.seat_number,
            to_table: a.to_table,
            to_seat: a.to_seat,
            chips: entry?.current_chips || null,
            moved_at: movedAt,
          },
          contact: {
            entry_id: a.entry_id,
            player_id: entry?.player_id || null,
            player_name: entry?.player_name || null,
            player_phone: entry?.player_phone || null,
            from_table: entry?.table_number,
            from_seat: entry?.seat_number,
            to_table: a.to_table,
            to_seat: a.to_seat
          }
        };
      });

      for (const outcome of moveOutcomes) {
        if (outcome.ok) {
          results.push(outcome.result);
          movedContactRecords.push(outcome.contact);
        } else {
          errors.push(outcome.error);
        }
      }

      // Release the broken table back to inactive (ONLY if all players successfully moved).
      // 2026-08-20 audit fix, matching tournamentAutoBreak.js: table_purpose was
      // left set to 'tournament', so player-unseat.js and player-scan-in.js
      // (which test `mode === 'tournament' || table_purpose === 'tournament'`)
      // kept treating a closed table as a live tournament table. game_type and
      // stakes were left stale for the same reason. The release is also scoped
      // to this tournament so a second event's identically numbered table is
      // not released along with it.
      if (errors.length === 0) {
        const { data: remaining, error: occupancyError } = await getSupabase().from('commander_tournament_entries')
          .select('id').eq('tournament_id', tournamentId).eq('table_number', breakTableNum)
          .in('status', LIVE_SEAT_STATUSES).limit(1);
        if (occupancyError || !remaining || remaining.length) {
          errors.push({ table_number, error: 'Cannot Confirm That The Table Is Empty' });
        }
      }
      if (errors.length === 0) {
        const { data: released, error: releaseError } = await getSupabase()
          .from('commander_tables')
          .update({
            mode: 'inactive',
            table_purpose: null,
            tournament_id: null,
            game_type: null,
            stakes: null,
            status: 'available',
            assigned_at: null,
            assigned_by: null,
          })
          .eq('venue_id', tournament.venue_id)
          .eq('tournament_id', tournamentId)
          .eq('table_number', breakTableNum)
          .select('id');

        // A zero-row update is not a PostgREST error. Without this the table
        // could stay flagged as an active tournament table silently.
        if (!releaseError && (!released || released.length === 0)) {
          errors.push({ table_number, error: 'Table Release Could Not Be Confirmed' });
          console.warn('[tournaments/break-table] release matched no rows', {
            venue_id: tournament.venue_id, tournament_id: tournamentId, table_number: breakTableNum
          });
        }

        if (releaseError) {
          console.error('[tournaments/break-table] commander_tables release failed', {
            venue_id: tournament.venue_id, tournament_id: tournamentId, table_number: breakTableNum,
            code: releaseError.code, message: releaseError.message, details: releaseError.details,
          });
          errors.push({ table_number, error: releaseError.message });
        }
      }

      if (movedContactRecords.length > 0) {
        await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
          venueId: tournament.venue_id,
          moves: movedContactRecords.map((r) => ({
            fromTableNumber: r.from_table,
            fromSeatNumber: r.from_seat,
            toTableNumber: r.to_table,
            toSeatNumber: r.to_seat,
            playerId: r.player_id || null,
            playerName: r.player_name || null,
          })),
          reason: 'tournament_break_table',
        });
      }

      notifySeatTables({
        venueId: tournament.venue_id,
        tournamentId,
        tables: [breakTableNum, ...tablesOfMoves(results)],
        reason: 'table_break',
      });

      // Build receipt data - full venue-level identity
      const receipts = results.map(r => ({
        venue_name: venueName,
        venue_city: venueCity,
        venue_state: venueState,
        venue_logo_url: venueLogoUrl,
        tournament_name: tournament.name,
        buyin_amount: tournament.buyin_amount || null,
        player_name: r.player_name,
        from_table: r.from_table,
        from_seat: r.from_seat,
        to_table: r.to_table,
        to_seat: r.to_seat,
        chips: r.chips,
        timestamp: r.moved_at,
        seat_ticket: issueTournamentTicket({ venueId: tournament.venue_id, tournamentId, entryId: r.entry_id }),
        seat_slip_reference: createSeatSlipReference({
          venueId: tournament.venue_id,
          tournamentId,
          entryId: r.entry_id,
          toTable: r.to_table,
          toSeat: r.to_seat,
          movedAt: r.moved_at,
        }),
      }));

      // Queue the cards server-side. This endpoint is called from the TD tablet
      // table map, which historically threw the receipts array away entirely:
      // players were relocated and no card was ever printed. The queue makes the
      // floor print station the reliable place for them to come out.
      let printJobId = null;
      if (receipts.length > 0) {
        const job = await enqueueSeatChangeReceipts(getSupabase(), {
          venueId: tournament.venue_id,
          tournamentId,
          receipts,
          brokenTable: breakTableNum,
          source: 'manual_break',
          createdBy: _g?.id || null
        });
        printJobId = job?.id || null;
      }

      // Non-blocking Automated Seat-Move Slip Dispatch (SMS + Push + In-App)
      let slipsDispatched = 0;
      if (movedContactRecords.length > 0 && req.body?.send_slips !== false) {
        slipsDispatched = await dispatchSeatMoveSlips(getSupabase(), {
          tournament,
          tournamentId,
          venueName,
          movedPlayers: movedContactRecords
        });
      }

      const collided = countCollisions(errors);

      return res.status(200).json({
        success: errors.length === 0,
        data: {
          table_broken: table_number,
          players_moved: results.length,
          players_failed: errors.length,
          seat_collisions: collided,
          moves: results,
          receipts,
          print_job_id: printJobId,
          slips_dispatched: slipsDispatched,
          errors: errors.length > 0 ? errors : undefined,
          message: errors.length === 0
            ? `Table ${table_number} Broken. ${results.length} Player${results.length === 1 ? '' : 's'} Moved.`
            : `Table ${table_number} Not Fully Broken. ${results.length} Moved, ${errors.length} Failed${collided > 0 ? `, ${collided} Because The Destination Seat Was Already Taken` : ''}. The Table Stays Open Until Every Player Has A Seat.`
        }
      });
    } catch (err) {
      console.warn('Break table error:', err);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
