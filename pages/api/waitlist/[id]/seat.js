/**
 * Commander Seat Player API - POST /api/commander/waitlist/:id/seat [Staff]
 * Seat a player from the waitlist onto a specific game seat, keeping
 * commander_seats, commander_table_seats, and commander_games.current_players in sync.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { logAction, AuditActions } from '../../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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
      if (
        staff.venue_id === undefined || staff.venue_id === null ||
        entry.venue_id === undefined || entry.venue_id === null ||
        String(staff.venue_id) !== String(entry.venue_id)
      ) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Staff Is Not Authorized For This Venue' }
        });
      }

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

      if (String(game.venue_id) !== String(entry.venue_id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Game Belongs To A Different Venue' }
        });
      }

      if (!['waiting', 'running'].includes(game.status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'GAME_CLOSED', message: 'Game Is Not Available For Seating' }
        });
      }

      // Resolve table_number for commander_table_seats sync
      let resolvedTableNumber = null;
      if (game.table_id) {
        const { data: tableRow } = await getSupabase()
          .from('commander_tables')
          .select('table_number, max_seats')
          .eq('id', game.table_id)
          .maybeSingle();
        resolvedTableNumber = tableRow?.table_number ?? null;
      }

      // Verify seat is available in commander_seats (and commander_table_seats if table exists)
      const { data: existingSeat } = await getSupabase()
        .from('commander_seats')
        .select('id, status')
        .eq('game_id', game_id)
        .eq('seat_number', seatNum)
        .maybeSingle();

      if (existingSeat && existingSeat.status === 'occupied') {
        return res.status(409).json({
          success: false,
          error: { code: 'SEAT_TAKEN', message: `Seat ${seatNum} Is Already Occupied` }
        });
      }

      if (resolvedTableNumber !== null) {
        const { data: existingTableSeat } = await getSupabase()
          .from('commander_table_seats')
          .select('id, status')
          .eq('venue_id', entry.venue_id)
          .eq('table_number', resolvedTableNumber)
          .eq('seat_number', seatNum)
          .maybeSingle();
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
          await getSupabase()
            .from('commander_table_seats')
            .upsert({
              venue_id: entry.venue_id,
              table_number: resolvedTableNumber,
              seat_number: seatNum,
              status: 'occupied',
              player_name: entry.player_name || 'Player',
              seated_at: now
            }, { onConflict: 'venue_id,table_number,seat_number' });
        }
      }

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
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Waitlist Entry' }
        });
      }

      // Recompute exact game player count from commander_seats
      let currentPlayers = (game.current_players || 0) + 1;
      try {
        const { count: occupiedCount } = await getSupabase()
          .from('commander_seats')
          .select('id', { count: 'exact', head: true })
          .eq('game_id', game_id)
          .eq('status', 'occupied');
        if (typeof occupiedCount === 'number') currentPlayers = occupiedCount;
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
        await getSupabase()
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
      } catch { /* non-critical */ }

      // Award XP to player (non-blocking)
      if (entry.player_id) {
        try {
          const XP_FOR_SEATED = 25;
          const DIAMOND_FOR_SEATED = 1;
          const { data: existingSession } = await getSupabase()
            .from('commander_player_sessions')
            .select('id, metadata, games_played')
            .eq('venue_id', entry.venue_id)
            .eq('player_id', entry.player_id)
            .is('check_out_at', null)
            .maybeSingle();

          if (existingSession) {
            const currentMetadata = existingSession.metadata || {};
            await getSupabase()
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
          } else {
            await getSupabase()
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
