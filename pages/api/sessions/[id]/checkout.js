/**
 * Commander Session Checkout API
 * POST /api/commander/sessions/[id]/checkout - Check out a player session
 * Reference: Phase 2 - Session Tracking
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { captureException } from '../../../../src/lib/commander/errorMonitoring';
import { guardCageSecondFactor, guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { releaseTableSeatsForGameSeats } from '../../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { visitHasRunningClock, STOP_CLOCK_FIRST } from '../../../../src/lib/commander/visitCheckout';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('sessions/[id]/checkout');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Auth guard: require staff auth
    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    // Cage money asks for the second factor when the role's policy row is ON
    // (all Commander rows installed OFF; 2026-12-11, security lane X3).
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !(await guardCageSecondFactor(req, res, _staff))) return;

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
        error: { code: 'VALIDATION_ERROR', message: 'Session ID Is Required' }
      });
    }

    try {
      // Get the existing session
      const { data: session, error: fetchError } = await getSupabase()
        .from('commander_player_sessions')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (fetchError || !session) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Session Not Found' }
        });
      }

      // 2026-12-08 (security wave F3.2): staff of one room could end another
      // room's player session and free its seats. The session must be the
      // caller's room; a session with no room is refused, never waved through.
      if (denyCrossVenue(res, _staff, session, 'Session')) return;

      if (session.status !== 'active') {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Session Is Not Active' }
        });
      }

      // Checking out does not stop the seat clock, which is what charges the
      // player and pays their comps. It is stopped first, never skipped.
      if (await visitHasRunningClock(getSupabase(), session)) {
        return res.status(409).json({ success: false, error: STOP_CLOCK_FIRST });
      }

      // Calculate total time
      const checkInTime = new Date(session.check_in_at);
      const checkOutTime = new Date();
      const totalMinutes = Math.round((checkOutTime - checkInTime) / (1000 * 60));

      // Update session to completed
      const { data: updatedSession, error: updateError } = await getSupabase()
        .from('commander_player_sessions')
        .update({
          status: 'completed',
          check_out_at: checkOutTime.toISOString(),
          total_time_minutes: totalMinutes
        })
        .eq('id', id)
        .eq('status', 'active')
        .select()
        .maybeSingle();

      if (updateError) {
        console.warn('Commander session checkout error:', updateError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Checkout Session' }
        });
      }

      // Somebody else checked this visit out between the read and the write.
      if (!updatedSession) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Session Is Not Active' }
        });
      }

      // Free the seats the player occupies IN THIS ROOM.
      // 2026-12-08 (wave 2): this emptied every occupied commander_seats row
      // with the player's id, in any room. commander_seats has no venue
      // column, so the room is the game's: only seats of this room's games
      // are read and emptied. A room whose games cannot be read frees
      // nothing here (the checkout itself has already been recorded).
      if (session.player_id) {
        let roomGames = [];
        let roomGamesErr = null;
        try {
          ({ rows: roomGames } = await readAllPages(
            () => getSupabase()
              .from('commander_games')
              .select('id')
              .eq('venue_id', session.venue_id),
            { maxRows: 50000 }
          ));
        } catch (err) {
          roomGamesErr = err;
          console.warn('Commander session checkout game lookup warning:', err?.message || err);
        }
        const roomGameIds = (roomGames || []).map((g) => g.id).filter((gid) => gid !== null && gid !== undefined);
        if (!roomGamesErr && roomGameIds.length > 0) {
          // Read which seats before emptying them, so the table-side record of
          // the same seats can be emptied too (seating checks both).
          const heldSeats = [];
          for (let i = 0; i < roomGameIds.length; i += 200) {
            const chunk = roomGameIds.slice(i, i + 200);
            const { data: chunkSeats, error: heldSeatsErr } = await getSupabase()
              .from('commander_seats')
              .select('game_id, seat_number')
              .eq('player_id', session.player_id)
              .eq('status', 'occupied')
              .in('game_id', chunk)
              .limit(20);
            if (heldSeatsErr) console.warn('Commander session checkout seat lookup warning:', heldSeatsErr?.message || heldSeatsErr);
            if (Array.isArray(chunkSeats)) heldSeats.push(...chunkSeats);
            noteWrite(await getSupabase()
              .from('commander_seats')
              .update({
                status: 'empty',
                player_id: null,
                player_name: null,
                seated_at: null
              })
              .eq('player_id', session.player_id)
              .eq('status', 'occupied')
              .in('game_id', chunk), 'sessions/[id]/checkout:commander_seats.update');
          }
          noteWrite(await releaseTableSeatsForGameSeats(getSupabase(), heldSeats),
            'sessions/[id]/checkout:commander_table_seats.update', { venueId: session.venue_id });
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          session: updatedSession,
          total_time_minutes: totalMinutes
        }
      });
    } catch (error) {
      captureException(error, {
        action: 'session_checkout',
        endpoint: `/api/commander/sessions/${id}/checkout`,
        session_id: id
      });
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
