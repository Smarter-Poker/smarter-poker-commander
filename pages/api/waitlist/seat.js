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
import { releaseTableSeat, releaseGameSeatForTableSeat } from '../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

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
      const { waitlist_id, table_number, table_id, seat_number, buyin_amount } = req.body || {};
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
          error: { code: 'SEAT_TAKEN', message: `Seat ${seatNum} At Table ${resolvedTableNumber} Is Already Occupied` }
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
        const freed = await releaseTableSeat(getSupabase(), {
          venueId: entry.venue_id, tableNumber: alreadySeated.table_number, seatNumber: alreadySeated.seat_number,
        });
        const freedGame = await releaseGameSeatForTableSeat(getSupabase(), {
          venueId: entry.venue_id, tableNumber: alreadySeated.table_number, seatNumber: alreadySeated.seat_number,
        });
        if (freed?.error || freedGame?.error) {
          console.warn('Waitlist seat old-seat release error:', (freed?.error || freedGame?.error)?.message);
          return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Failed To Free The Old Seat' } });
        }
      }

      const now = new Date().toISOString();

      // 6. Write seat to commander_seats FIRST (so if DB write fails, waitlist entry is preserved)
      const { error: seatUpsertErr } = await getSupabase()
        .from('commander_seats')
        .upsert({
          game_id: gameId,
          seat_number: seatNum,
          status: 'occupied',
          player_name: entry.player_name || 'Player',
          player_id: entry.player_id || null,
          buyin_amount: buyin_amount || null,
          seated_at: now
        }, { onConflict: 'game_id,seat_number' });

      if (seatUpsertErr) {
        console.warn('Waitlist seat commander_seats upsert error:', seatUpsertErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SEAT_WRITE_FAILED', message: 'Failed To Assign Seat On Game Table' }
        });
      }

      // 7. Sync commander_table_seats (keeps GET /api/commander/tables & Seat Modal in sync)
      const tableSeatPayload = {
        venue_id: entry.venue_id,
        table_number: resolvedTableNumber,
        seat_number: seatNum,
        status: 'occupied',
        player_name: entry.player_name || 'Player',
        member_id: entry.member_id || null,
        seated_at: now
      };
      const { error: tableSeatErr } = await getSupabase()
        .from('commander_table_seats')
        .upsert(tableSeatPayload, { onConflict: 'venue_id,table_number,seat_number' });

      if (tableSeatErr) {
        // Retry without member_id in case FK constraint rejects null/non-member
        const { error: retryErr } = await getSupabase()
          .from('commander_table_seats')
          .upsert({
            venue_id: entry.venue_id,
            table_number: resolvedTableNumber,
            seat_number: seatNum,
            status: 'occupied',
            player_name: entry.player_name || 'Player',
            seated_at: now
          }, { onConflict: 'venue_id,table_number,seat_number' });
        if (retryErr) {
          console.warn('Waitlist seat commander_table_seats sync warning:', retryErr);
        }
      }

      // 8. Recompute exact player count & update commander_games (and flip waiting -> running)
      let currentPlayers = (targetGame.current_players || 0) + 1;
      try {
        const { count: occupiedCount, error: countErr } = await getSupabase()
          .from('commander_seats')
          .select('id', { count: 'exact', head: true })
          .eq('game_id', gameId)
          .eq('status', 'occupied');
        if (countErr) {
          console.warn('Waitlist seat count warning:', countErr?.message || countErr);
        } else if (typeof occupiedCount === 'number') {
          currentPlayers = occupiedCount;
        }
      } catch { /* fallback to incremented count */ }

      const gameUpdates = { current_players: currentPlayers };
      if (targetGame.status === 'waiting') {
        gameUpdates.status = 'running';
        gameUpdates.started_at = now;
      }
      const { error: gameUpdErr } = await getSupabase()
        .from('commander_games')
        .update(gameUpdates)
        .eq('id', gameId);
      if (gameUpdErr) {
        console.warn('Waitlist seat commander_games update warning:', gameUpdErr?.message || gameUpdErr);
      }

      // 9. Log to waitlist history (non-blocking)
      try {
        const { error: histErr } = await getSupabase().from('commander_waitlist_history').insert({
          venue_id: entry.venue_id,
          player_id: entry.player_id,
          game_type: entry.game_type,
          stakes: entry.stakes,
          wait_time_minutes: entry.created_at
            ? Math.max(0, Math.round((Date.now() - new Date(entry.created_at).getTime()) / (1000 * 60)))
            : 0,
          was_seated: true,
          signup_method: entry.signup_method
        });
        if (histErr) {
          console.warn('Waitlist seat history insert warning:', histErr?.message || histErr);
        }
      } catch { /* history is non-critical */ }

      // 10. Mark waitlist entry as seated (preserving audit & waitlist analytics history, matching /waitlist/[id]/seat)
      const { error: wlError } = await getSupabase()
        .from('commander_waitlist')
        .update({
          status: 'seated',
          seated_at: now
        })
        .eq('id', waitlist_id)
        .eq('venue_id', entry.venue_id);

      if (wlError) {
        console.warn('Waitlist seat status update error:', wlError);
        const { error: rbSeatErr } = await getSupabase()
          .from('commander_seats')
          .update({ status: 'empty', player_id: null, player_name: null, buyin_amount: null, seated_at: null })
          .eq('game_id', gameId)
          .eq('seat_number', seatNum);
        if (rbSeatErr) console.warn('Waitlist seat rollback warning:', rbSeatErr?.message || rbSeatErr);
        const { error: rbTsErr } = await getSupabase()
          .from('commander_table_seats')
          .update({ status: 'empty', player_name: null, member_id: null, seated_at: null })
          .eq('venue_id', entry.venue_id)
          .eq('table_number', resolvedTableNumber)
          .eq('seat_number', seatNum);
        if (rbTsErr) console.warn('Waitlist table seat rollback warning:', rbTsErr?.message || rbTsErr);
        return res.status(500).json({
          success: false,
          error: { code: 'WAITLIST_UPDATE_FAILED', message: 'Failed To Update Waitlist Entry' }
        });
      }

      // 11. Cross-game multi-list auto-clear: remove the seated player's other
      // active waitlist rows at this venue. Same identity rule as the one-seat
      // check above (QA wave 2 A13): a walk-in with no phone is matched by name.
      let clearedOtherCount = 0;
      if (req.body?.clear_other_lists !== false) {
        try {
          const { data: activeOthers, error: othersErr } = await getSupabase()
            .from('commander_waitlist')
            .select('id, player_id, player_name, player_phone, status')
            .eq('venue_id', entry.venue_id)
            .in('status', ['waiting', 'called'])
            .limit(500);

          if (othersErr) {
            console.warn('Waitlist seat multi-list lookup warning:', othersErr?.message || othersErr);
          } else {
            const matchingIds = (activeOthers || [])
              .filter((row) => row && String(row.id) !== String(waitlist_id) && isSamePlayer(row, entry))
              .map((row) => row.id);
            if (matchingIds.length > 0) {
              const { error: clearErr } = await getSupabase()
                .from('commander_waitlist')
                .update({ status: 'removed' })
                .eq('venue_id', entry.venue_id)
                .in('id', matchingIds);
              if (clearErr) {
                console.warn('Waitlist seat multi-list auto-clear warning:', clearErr?.message || clearErr);
              } else {
                clearedOtherCount = matchingIds.length;
              }
            }
          }
        } catch (clearCatchErr) {
          console.warn('Waitlist seat multi-list auto-clear exception:', clearCatchErr?.message || clearCatchErr);
        }
      }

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
          cleared_other_count: clearedOtherCount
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
