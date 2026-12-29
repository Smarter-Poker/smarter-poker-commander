/**
 * Seat Waitlist Player
 * POST /api/commander/waitlist/seat
 * Moves player from waitlist to a specific table seat, atomically keeping
 * commander_seats, commander_table_seats, and commander_games.current_players in sync.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isSamePlayer, findSeatedElsewhere } from '../../../src/lib/commander/playerIdentity';
import { seatTakenError, seatWaitlistAtomic } from '../../../src/lib/commander/seatWaitlistAtomic';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveMemberUserId, ensureActivePlayerSession } from '../../../src/lib/commander/resolveMemberUserId';
import {
  enforceReentryRatholeLock,
  extractRequestedBuyinCents,
} from '../../../src/lib/commander/ratholeSessionBridge';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/seat');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF_WRITE - requires staff write access
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = await guardWriteStaff(req, res); if (!_g) return;

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    // 2026-12-10 route audit (CMD-F): seating from the list stopped at a staff
    // session. Senders: the waitlist desk and the seat drawer (Tables, a
    // table's screen).
    if (denyUnlessAnyPermission(res, _g, WAITLIST_FLOOR_KEYS, 'Seating From The Waitlist')) return;

    try {
      const staff = _g;
      const { waitlist_id, table_number, table_id, seat_number, buyin_amount, member_id } = req.body || {};
      const removeIds = req.body?.remove_other_ids;
      if (removeIds !== undefined && (!Array.isArray(removeIds) ||
        removeIds.some(id => typeof id !== 'string' || !id.trim()))) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Other Waitlist Selection' } });
      }
      const seatNum = parseInt(seat_number, 10);
      const parsedTableNum = table_number !== undefined && table_number !== null && table_number !== ''
        ? parseInt(table_number, 10)
        : null;

      if (!waitlist_id || (!table_id && !Number.isInteger(parsedTableNum)) || !Number.isInteger(seatNum) || seatNum < 1) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Waitlist ID, Table, And Valid Seat Number Are Required' }
        });
      }

      // 1. Fetch waitlist entry
      const { data: entry, error: entryError } = await getSupabase()
        .from('commander_waitlist')
        .select('*')
        .eq('id', waitlist_id)
        .maybeSingle();

      if (entryError || !entry) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' }
        });
      }

      // 2. Fail-closed venue ownership check
      if (denyCrossVenue(res, staff, entry, 'Waitlist Entry')) return;

      // Reject non-active waitlist entries (already seated, no_show, or cancelled)
      const entryStatus = entry.status ?? 'waiting';
      if (!['waiting', 'called'].includes(entryStatus)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Entry Is Not Eligible To Be Seated' }
        });
      }

      // 3. Resolve the EXACT selected physical table first (honor table_id / table_number!)
      let targetTableQuery = getSupabase()
        .from('commander_tables')
        .select('id, table_number, max_seats, current_game_id, status')
        .eq('venue_id', entry.venue_id);

      if (table_id) {
        targetTableQuery = targetTableQuery.eq('id', table_id);
      } else {
        targetTableQuery = targetTableQuery.eq('table_number', parsedTableNum);
      }

      const { data: targetTable, error: targetTableErr } = await targetTableQuery.maybeSingle();

      if (targetTableErr) {
        console.warn('Waitlist seat table lookup error:', targetTableErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Resolve Selected Table' }
        });
      }

      if (!targetTable) {
        return res.status(404).json({
          success: false,
          error: { code: 'TABLE_NOT_FOUND', message: 'Selected Table Not Found' }
        });
      }

      const resolvedTableNumber = targetTable.table_number ?? parsedTableNum;

      // Validate seat number against table capacity
      const maxSeats = targetTable.max_seats || 9;
      if (seatNum > maxSeats) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_SEAT', message: `Seat ${seatNum} Exceeds Table ${resolvedTableNumber} Capacity (${maxSeats})` }
        });
      }

      // 4. Resolve active commander_games row on THIS exact table
      let targetGame = null;
      const { data: tableGames, error: tableGamesErr } = await getSupabase()
        .from('commander_games')
        .select('id, status, current_players, max_players, table_id, game_type, stakes')
        .eq('venue_id', entry.venue_id)
        .eq('table_id', targetTable.id)
        .in('status', ['waiting', 'running'])
        .order('created_at', { ascending: false })
        .limit(1);

      if (tableGamesErr) {
        console.warn('Waitlist seat game lookup error:', tableGamesErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Resolve Active Game On Table' }
        });
      }

      if (tableGames && tableGames.length > 0) {
        targetGame = tableGames[0];
      } else if (targetTable.current_game_id) {
        const { data: currentGame, error: currentGameErr } = await getSupabase()
          .from('commander_games')
          .select('id, status, current_players, max_players, table_id, game_type, stakes')
          .eq('id', targetTable.current_game_id)
          .eq('venue_id', entry.venue_id)
          .in('status', ['waiting', 'running'])
          .maybeSingle();
        if (currentGameErr) {
          console.warn('Waitlist seat current_game_id lookup warning:', currentGameErr?.message || currentGameErr);
        } else if (currentGame) {
          targetGame = currentGame;
        }
      }

      // Fallback only if entry explicitly references a game bound to this exact table
      if (!targetGame && entry.game_id) {
        const { data: entryGame, error: entryGameErr } = await getSupabase()
          .from('commander_games')
          .select('id, status, current_players, max_players, table_id, game_type, stakes')
          .eq('id', entry.game_id)
          .eq('venue_id', entry.venue_id)
          .in('status', ['waiting', 'running'])
          .maybeSingle();
        if (entryGameErr) {
          console.warn('Waitlist seat entry game lookup warning:', entryGameErr?.message || entryGameErr);
        } else if (entryGame && entryGame.table_id && String(entryGame.table_id) === String(targetTable.id)) {
          targetGame = entryGame;
        }
      }

      if (!targetGame) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'NO_MATCHING_GAME',
            message: `No Active Game Found On Table ${resolvedTableNumber}. Open A Game On Table ${resolvedTableNumber} First.`
          }
        });
      }

      const gameId = targetGame.id;

      // 5. Dual seat-occupancy check BEFORE mutating anything (commander_seats + commander_table_seats)
      const [{ data: existingGameSeat, error: gameSeatErr }, { data: existingTableSeat, error: tblSeatErr }] = await Promise.all([
        getSupabase()
          .from('commander_seats')
          .select('id, status, player_name')
          .eq('game_id', gameId)
          .eq('seat_number', seatNum)
          .maybeSingle(),
        getSupabase()
          .from('commander_table_seats')
          .select('seat_number, status, player_name')
          .eq('venue_id', entry.venue_id)
          .eq('table_number', resolvedTableNumber)
          .eq('seat_number', seatNum)
          .maybeSingle()
      ]);

      if (gameSeatErr || tblSeatErr) {
        console.warn('Waitlist seat occupancy lookup error:', gameSeatErr || tblSeatErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Seat Availability' }
        });
      }

      if (
        (existingGameSeat && existingGameSeat.status === 'occupied') ||
        (existingTableSeat && existingTableSeat.status === 'occupied')
      ) {
        return res.status(409).json({
          success: false,
          error: seatTakenError(resolvedTableNumber, seatNum)
        });
      }

      // 5b. One player, one seat (QA wave 2 A13): the same walk-in name could
      // be seated at two tables at once. Refuse with where they sit; the desk
      // offers to move them here (move_existing), which frees the old seat.
      const { seat: alreadySeated, error: dupErr } = await findSeatedElsewhere(getSupabase(), {
        venueId: entry.venue_id,
        entry,
      });
      if (dupErr) {
        console.warn('Waitlist seat duplicate lookup error:', dupErr?.message || dupErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Check Where The Player Is Seated' }
        });
      }
      if (alreadySeated) {
        if (req.body?.move_existing !== true) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'PLAYER_ALREADY_SEATED',
              message: `${entry.player_name || 'Player'} Is Already Seated At Table ${alreadySeated.table_number} Seat ${alreadySeated.seat_number}`,
              table_number: alreadySeated.table_number,
              seat_number: alreadySeated.seat_number,
            }
          });
        }
        // A timed (billing) seat is closed out on the tablet, where unused
        // time is returned; the desk only moves untimed seats.
        const { data: timed, error: timedErr } = await getSupabase()
          .from('commander_table_sessions')
          .select('id')
          .eq('venue_id', entry.venue_id)
          .eq('table_number', alreadySeated.table_number)
          .eq('seat_number', alreadySeated.seat_number)
          .in('status', ['active', 'paused', 'meal_break'])
          .limit(1);
        if (timedErr) {
          return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Failed To Check The Old Seat' } });
        }
        if (timed && timed.length > 0) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'PLAYER_ALREADY_SEATED',
              message: `${entry.player_name || 'Player'} Has A Timed Seat At Table ${alreadySeated.table_number} Seat ${alreadySeated.seat_number} - Unseat Them There First`,
            }
          });
        }
      }

      // Resolve linked commander_members.user_id if waitlist entry has no player_id yet
      if (!entry.player_id) {
        const resolvedMember = await resolveMemberUserId(getSupabase(), {
          venueId: entry.venue_id,
          memberId: member_id || null,
          playerName: entry.player_name || null,
          playerPhone: entry.player_phone || null,
        });
        if (resolvedMember.playerId) {
          const { error: linkBackfillErr } = await getSupabase()
            .from('commander_waitlist')
            .update({ player_id: resolvedMember.playerId })
            .eq('id', entry.id)
            .eq('venue_id', entry.venue_id);
          if (linkBackfillErr) {
            console.warn('[waitlist/seat] player_id backfill warning:', linkBackfillErr.message || linkBackfillErr);
          } else {
            entry.player_id = resolvedMember.playerId;
          }
        }
      }

      // 5c. Automated 2-Hour Rathole Minimum Re-Entry Buy-In Check (when buy-in amount is supplied)
      const requestedBuyinCents = extractRequestedBuyinCents(req.body || {});
      if (requestedBuyinCents !== null) {
        const ratholeCheck = await enforceReentryRatholeLock(getSupabase(), {
          venueId: entry.venue_id,
          playerId: entry.player_id || null,
          memberId: member_id || entry.member_id || null,
          gameType: targetGame.game_type || entry.game_type || '',
          stakes: targetGame.stakes || entry.stakes || '',
          requestedBuyinCents,
          overrideByStaffId: req.body?.rathole_override_reason || req.body?.override_reason ? staff.id : null,
          overrideReason: req.body?.rathole_override_reason || req.body?.override_reason || null,
          overrideStaffRole: staff.role || null,
        });
        if (!ratholeCheck.allowed) {
          return res.status(409).json({
            success: false,
            error: {
              code: ratholeCheck.code || 'RATHOLE_MINIMUM_BUYIN_REQUIRED',
              message: ratholeCheck.message,
              required_min_buyin_cents: ratholeCheck.required_min_buyin_cents,
              departing_stack_cents: ratholeCheck.departing_stack_cents,
              shortfall_cents: ratholeCheck.shortfall_cents,
              lock_id: ratholeCheck.lock_id,
              expires_at: ratholeCheck.expires_at,
            },
          });
        }
      }

      const receipt = await seatWaitlistAtomic(getSupabase(), res, {
        entry, gameId, tableId: targetTable.id, tableNumber: resolvedTableNumber, seatNumber: seatNum, buyin: buyin_amount, moving: alreadySeated,
      });
      if (!receipt) return;
      const { current_players: currentPlayers, seated_at: now } = receipt;

      if (alreadySeated) {
        await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
          venueId: entry.venue_id,
          moves: [{
            fromTableNumber: alreadySeated.table_number,
            fromSeatNumber: alreadySeated.seat_number,
            toTableNumber: resolvedTableNumber,
            toSeatNumber: seatNum,
            playerId: entry.player_id || null,
            memberId: member_id || entry.member_id || null,
            playerName: entry.player_name || null,
          }],
          reason: 'waitlist_move_existing',
        });
      }

      // Ensure linked player has an active commander_player_sessions row for seated alerts & XP
      if (entry.player_id) {
        await ensureActivePlayerSession(getSupabase(), {
          venueId: entry.venue_id,
          playerId: entry.player_id,
          playerName: entry.player_name || null,
          nowIso: now,
          incrementGames: true,
          xpDelta: 25,
          diamondsDelta: 1,
        });
      }

      // 11. Cross-game multi-list auto-clear: remove the seated player's other
      // active waitlist rows at this venue. Same identity rule as the one-seat
      // check above (QA wave 2 A13): a walk-in with no phone is matched by name.
      const otherLists = { removed: [], remaining: [], confirmed: false };
      const gameSummary = ({ id, game_type, stakes }) => ({ id, game_type, stakes });
      async function otherEntries() {
        let lastId;
        const matches = [];
        for (;;) {
          let query = getSupabase().from('commander_waitlist')
            .select('id, player_id, player_name, player_phone, game_type, stakes')
            .eq('venue_id', entry.venue_id).in('status', ['waiting', 'called'])
            .neq('id', waitlist_id).order('id').limit(250);
          if (lastId) query = query.gt('id', lastId);
          const { data, error } = await query;
          if (error) throw error;
          matches.push(...(data || []).filter(row => isSamePlayer(row, entry)));
          if (!data || data.length < 250) return matches;
          lastId = data[data.length - 1].id;
        }
      }
      try {
        const matches = await otherEntries();
        // Explicit selections from the desk never clear a new or unseen queue entry.
        // Legacy callers can still request their established all-or-none behavior.
        const selected = removeIds !== undefined
          ? matches.filter(row => removeIds.includes(row.id))
          : (req.body?.clear_other_lists === false ? [] : matches);
        if (selected.length) {
          const { data, error } = await getSupabase().from('commander_waitlist')
            .update({ status: 'removed' }).eq('venue_id', entry.venue_id)
            .in('status', ['waiting', 'called']).in('id', selected.map(row => row.id))
            .select('id,game_type,stakes');
          if (error) throw error;
          otherLists.removed = (data || []).map(gameSummary);
          otherLists.remaining = (await otherEntries()).map(gameSummary);
        } else {
          otherLists.remaining = matches.map(gameSummary);
        }
        otherLists.confirmed = true;
      } catch (error) {
        console.warn('Waitlist seat multi-list status unconfirmed:', error.code);
      }
      const clearedOtherCount = otherLists.removed.length;

      // Audit log
      try {
        await logAction(AuditActions.WAITLIST_SEAT, {
          venueId: staff.venue_id,
          staffId: staff.id,
          targetId: waitlist_id,
          targetType: 'commander_waitlist',
          targetName: entry.player_name || 'Player',
          metadata: {
            table_id: targetTable.id,
            table_number: resolvedTableNumber,
            seat_number: seatNum,
            game_id: gameId,
            cleared_other_count: clearedOtherCount
          },
          req
        });
      } catch { /* audit log non-blocking */ }

      return res.status(200).json({
        success: true,
        data: {
          waitlist_id,
          game_id: gameId,
          table_id: targetTable.id,
          player_name: entry.player_name,
          table_number: resolvedTableNumber,
          seat_number: seatNum,
          current_players: currentPlayers,
          seated_at: now,
          cleared_other_count: clearedOtherCount,
          other_lists: otherLists
        }
      });
    } catch (err) {
      console.warn('Waitlist seat error:', err);
      return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
  }
}
