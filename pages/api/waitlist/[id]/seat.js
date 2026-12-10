/**
 * Commander Seat Player API - POST /api/commander/waitlist/:id/seat [Staff]
 * Seat a player from the waitlist onto a specific game seat, keeping
 * commander_seats, commander_table_seats, and commander_games.current_players in sync.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../../src/lib/commander/roleGuard';
import { logAction, AuditActions } from '../../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/[id]/seat');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }
    // 2026-12-10 route audit (CMD-F): the same rule as /waitlist/seat.
    if (denyUnlessAnyPermission(res, _staff, WAITLIST_FLOOR_KEYS, 'Seating From The Waitlist')) return;

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Waitlist Entry ID Required' }
      });
    }

    try {
      const staff = _staff;
      const { game_id, seat_number, buyin_amount } = req.body || {};
      const seatNum = parseInt(seat_number, 10);

      if (!game_id || !Number.isInteger(seatNum) || seatNum < 1) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Game ID And Valid Seat Number Are Required'
          }
        });
      }

      // Verify entry exists and is waiting/called
      const { data: entry, error: fetchError } = await getSupabase()
        .from('commander_waitlist')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (fetchError || !entry) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' }
        });
      }

      if (!['waiting', 'called'].includes(entry.status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Entry Is Not Eligible To Be Seated' }
        });
      }

      // Fail-closed venue check for waitlist entry
      if (denyCrossVenue(res, staff, entry, 'Waitlist Entry')) return;

      // Verify game exists, belongs to same venue, and is running/waiting
      const { data: game, error: gameError } = await getSupabase()
        .from('commander_games')
        .select('id, status, venue_id, table_id, current_players, max_players')
        .eq('id', game_id)
        .maybeSingle();

      if (gameError || !game) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Game Not Found' }
        });
      }

      if (denyCrossVenue(res, staff, game, 'Game')) return;

      if (!['waiting', 'running'].includes(game.status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'GAME_CLOSED', message: 'Game Is Not Available For Seating' }
        });
      }

      // Resolve table_number and validate seat capacity BEFORE mutating anything
      let resolvedTableNumber = null;
      let maxSeats = game.max_players || 9;
      if (game.table_id) {
        const { data: tableRow, error: tableErr } = await getSupabase()
          .from('commander_tables')
          .select('table_number, max_seats')
          .eq('id', game.table_id)
          .maybeSingle();
        if (tableErr) {
          console.warn('Waitlist seat table lookup warning:', tableErr?.message || tableErr);
        }
        resolvedTableNumber = tableRow?.table_number ?? null;
        if (tableRow?.max_seats) maxSeats = tableRow.max_seats;
      }

      if (seatNum > maxSeats) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_SEAT', message: `Seat ${seatNum} Exceeds Table Capacity (${maxSeats})` }
        });
      }

      // Verify seat is available in commander_seats (and commander_table_seats if table exists)
      const { data: existingSeat, error: seatLookupErr } = await getSupabase()
        .from('commander_seats')
        .select('id, status')
        .eq('game_id', game_id)
        .eq('seat_number', seatNum)
        .maybeSingle();

      if (seatLookupErr) {
        console.warn('Waitlist seat occupancy lookup error:', seatLookupErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Seat Availability' }
        });
      }

      if (existingSeat && existingSeat.status === 'occupied') {
        return res.status(409).json({
          success: false,
          error: { code: 'SEAT_TAKEN', message: `Seat ${seatNum} Is Already Occupied` }
        });
      }

      if (resolvedTableNumber !== null) {
        const { data: existingTableSeat, error: tsLookupErr } = await getSupabase()
          .from('commander_table_seats')
          .select('seat_number, status')
          .eq('venue_id', entry.venue_id)
          .eq('table_number', resolvedTableNumber)
          .eq('seat_number', seatNum)
          .maybeSingle();
        if (tsLookupErr) {
          console.warn('Waitlist table seat lookup error:', tsLookupErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Table Seat Availability' }
          });
        }
        if (existingTableSeat && existingTableSeat.status === 'occupied') {
          return res.status(409).json({
            success: false,
            error: { code: 'SEAT_TAKEN', message: `Seat ${seatNum} Is Already Occupied` }
          });
        }
      }

      const now = new Date().toISOString();

      // Upsert commander_seats (works whether empty seat row was pre-created or not)
      const { error: seatUpdateError } = await getSupabase()
        .from('commander_seats')
        .upsert({
          game_id,
          seat_number: seatNum,
          player_id: entry.player_id || null,
          player_name: entry.player_name || 'Player',
          status: 'occupied',
          buyin_amount: buyin_amount || null,
          seated_at: now
        }, { onConflict: 'game_id,seat_number' });

      if (seatUpdateError) {
        console.warn('Commander seat update error:', seatUpdateError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Seat' }
        });
      }

      // Sync commander_table_seats so GET /api/commander/tables reflects occupied seat
      if (resolvedTableNumber !== null) {
        const { error: tsErr } = await getSupabase()
          .from('commander_table_seats')
          .upsert({
            venue_id: entry.venue_id,
            table_number: resolvedTableNumber,
            seat_number: seatNum,
            status: 'occupied',
            player_name: entry.player_name || 'Player',
            member_id: entry.member_id || null,
            seated_at: now
          }, { onConflict: 'venue_id,table_number,seat_number' });

        if (tsErr) {
          const { error: retryTsErr } = await getSupabase()
            .from('commander_table_seats')
            .upsert({
              venue_id: entry.venue_id,
              table_number: resolvedTableNumber,
              seat_number: seatNum,
              status: 'occupied',
              player_name: entry.player_name || 'Player',
              seated_at: now
            }, { onConflict: 'venue_id,table_number,seat_number' });
          if (retryTsErr) {
            console.warn('Waitlist seat commander_table_seats sync warning:', retryTsErr?.message || retryTsErr);
          }
        }
      }

      const rollbackSeatedSlot = async () => {
        const { error: rbSeatErr } = await getSupabase()
          .from('commander_seats')
          .update({ status: 'empty', player_id: null, player_name: null, buyin_amount: null, seated_at: null })
          .eq('game_id', game_id)
          .eq('seat_number', seatNum);
        if (rbSeatErr) console.warn('Waitlist seat rollback commander_seats warning:', rbSeatErr?.message || rbSeatErr);

        if (resolvedTableNumber !== null) {
          const { error: rbTsErr } = await getSupabase()
            .from('commander_table_seats')
            .update({ status: 'empty', player_name: null, member_id: null, seated_at: null })
            .eq('venue_id', entry.venue_id)
            .eq('table_number', resolvedTableNumber)
            .eq('seat_number', seatNum);
          if (rbTsErr) console.warn('Waitlist seat rollback commander_table_seats warning:', rbTsErr?.message || rbTsErr);
        }
      };

      // Update waitlist entry to seated
      const { data: updatedEntry, error: entryUpdateError } = await getSupabase()
        .from('commander_waitlist')
        .update({
          status: 'seated',
          seated_at: now
        })
        .eq('id', id)
        .select()
        .maybeSingle();

      if (entryUpdateError) {
        console.warn('Commander waitlist update error:', entryUpdateError);
        await rollbackSeatedSlot();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Waitlist Entry' }
        });
      }

      // Recompute exact game player count from commander_seats
      let currentPlayers = (game.current_players || 0) + 1;
      try {
        const { count: occupiedCount, error: countErr } = await getSupabase()
          .from('commander_seats')
          .select('id', { count: 'exact', head: true })
          .eq('game_id', game_id)
          .eq('status', 'occupied');
        if (countErr) {
          console.warn('Waitlist seat count warning:', countErr?.message || countErr);
        } else if (typeof occupiedCount === 'number') {
          currentPlayers = occupiedCount;
        }
      } catch { /* fallback */ }

      const gameUpdates = { current_players: currentPlayers };
      if (game.status === 'waiting') {
        gameUpdates.status = 'running';
        gameUpdates.started_at = now;
      }
      const { error: gameUpdateError } = await getSupabase()
        .from('commander_games')
        .update(gameUpdates)
        .eq('id', game_id);

      if (gameUpdateError) {
        console.warn('Commander game update error:', gameUpdateError);
        await rollbackSeatedSlot();
        const { error: rbWlErr } = await getSupabase()
          .from('commander_waitlist')
          .update({ status: entry.status, seated_at: null })
          .eq('id', id);
        if (rbWlErr) console.warn('Waitlist rollback warning:', rbWlErr?.message || rbWlErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Game' }
        });
      }

      // Log to history (non-blocking)
      const waitTimeMinutes = entry.created_at
        ? Math.max(0, Math.round((new Date(now) - new Date(entry.created_at)) / (1000 * 60)))
        : 0;

      try {
        const { error: histErr } = await getSupabase()
          .from('commander_waitlist_history')
          .insert({
            venue_id: entry.venue_id,
            player_id: entry.player_id || null,
            game_type: entry.game_type,
            stakes: entry.stakes,
            wait_time_minutes: waitTimeMinutes,
            was_seated: true,
            signup_method: entry.signup_method
          });
        if (histErr) console.warn('Waitlist seat history warning:', histErr?.message || histErr);
      } catch { /* non-critical */ }

      // Award XP to player (non-blocking)
      if (entry.player_id) {
        try {
          const XP_FOR_SEATED = 25;
          const DIAMOND_FOR_SEATED = 1;
          const { data: existingSession, error: sessErr } = await getSupabase()
            .from('commander_player_sessions')
            .select('id, metadata, games_played')
            .eq('venue_id', entry.venue_id)
            .eq('player_id', entry.player_id)
            .is('check_out_at', null)
            .maybeSingle();

          if (sessErr) {
            console.warn('Waitlist seat XP lookup warning:', sessErr?.message || sessErr);
          } else if (existingSession) {
            const currentMetadata = existingSession.metadata || {};
            const { error: updSessErr } = await getSupabase()
              .from('commander_player_sessions')
              .update({
                games_played: (existingSession.games_played || 0) + 1,
                metadata: {
                  ...currentMetadata,
                  xp_earned: (currentMetadata.xp_earned || 0) + XP_FOR_SEATED,
                  diamonds_earned: (currentMetadata.diamonds_earned || 0) + DIAMOND_FOR_SEATED
                }
              })
              .eq('id', existingSession.id);
            if (updSessErr) console.warn('Waitlist seat XP update warning:', updSessErr?.message || updSessErr);
          } else {
            const { error: insSessErr } = await getSupabase()
              .from('commander_player_sessions')
              .insert({
                venue_id: entry.venue_id,
                player_id: entry.player_id,
                check_in_at: now,
                games_played: 1,
                metadata: {
                  xp_earned: XP_FOR_SEATED,
                  diamonds_earned: DIAMOND_FOR_SEATED
                }
              });
            if (insSessErr) console.warn('Waitlist seat XP insert warning:', insSessErr?.message || insSessErr);
          }
        } catch { /* XP non-critical */ }
      }

      // Audit log
      try {
        await logAction(AuditActions.WAITLIST_SEAT, {
          venueId: staff.venue_id,
          staffId: staff.id,
          targetId: id,
          targetType: 'commander_waitlist',
          targetName: entry.player_name || 'Player',
          metadata: { game_id, table_number: resolvedTableNumber, seat_number: seatNum, buyin_amount },
          req
        });
      } catch { /* audit non-blocking */ }

      return res.status(200).json({
        success: true,
        data: {
          entry: updatedEntry,
          seat_number: seatNum,
          table_number: resolvedTableNumber,
          game_id,
          current_players: currentPlayers,
          wait_time_minutes: waitTimeMinutes
        }
      });
    } catch (error) {
      console.warn('Commander waitlist seat API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' } });
  }
}
