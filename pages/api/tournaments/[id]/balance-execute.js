/**
 * Balance Execute API
 * POST /api/commander/tournaments/[id]/balance-execute
 * Batch-executes multiple player moves (from balance-suggest or manual)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { countCollisions } from '../../../../src/lib/commander/dbErrors';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { executeSeatMoves } from '../../../../src/lib/commander/executeSeatMoves';
import { notifySeatTables, tablesOfMoves } from '../../../../src/lib/commander/seatTableSync';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../src/lib/commander/serviceRequestReroute';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/balance-execute');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: any active staff session for THIS venue (guardStaff + denyCrossVenue).
// NOT role-gated. This header used to claim "requires manager or owner
// role"; neither guardStaff nor guardWriteStaff performs any role check,
// so every role in commander_staff - including dealer and brush - passes.
// Stated accurately rather than aspirationally: a comment that overstates
// the guard is worse than none, because the next reader trusts it.
// Whether the cash-taking routes SHOULD be manager-only is a product
// decision, not a bug fix - see .agent/audits/.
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
    if (!tournamentId) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });

    try {

      const { moves: requested } = req.body || {};
      if (!Array.isArray(requested) || requested.length === 0) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'moves Array Required' } });
      }
      // Both columns are whole numbers. A string would slip past the seat checks below.
      const wholeOrMissing = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 && v !== null ? Number(v) : undefined);
      const moves = requested.map((m) => ({ ...m, to_table: wholeOrMissing(m?.to_table), to_seat: wholeOrMissing(m?.to_seat) }));

      // This route never loaded the tournament at all - it wrote entries
      // scoped only by .eq('tournament_id', tournamentId), taken from the URL.
      // A valid staff session for any room could therefore reseat any other
      // room's live event. The row is loaded here purely to establish whose
      // tournament this is before a single seat is written.
      const { data: tournament, error: tournamentErr } = await getSupabase()
        .from('commander_tournaments')
        .select('id, venue_id')
        .eq('id', tournamentId)
        .maybeSingle();

      if (tournamentErr) {
        console.error('[balance-execute] Tournament lookup error:', tournamentErr.message || tournamentErr);
        return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
      }

      if (!tournament) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      }
      if (denyCrossVenue(res, _g, tournament)) return;

      const results = [];
      const errors = [];
      const timestamp = new Date().toISOString();

      // --- Reject duplicate destinations INSIDE the batch itself ---
      // Two moves naming the same (table, seat) both used to succeed, silently
      // double-seating a table. break-table.js already guarded this; this route
      // did not.
      const seatKeys = new Set();
      for (const m of moves) {
        if (m.to_table === undefined || m.to_seat === undefined) continue;
        const key = `${m.to_table}-${m.to_seat}`;
        if (seatKeys.has(key)) {
          return res.status(400).json({
            success: false,
            error: { code: 'DUPLICATE_SEAT', message: `Duplicate Assignment: Table ${m.to_table} Seat ${m.to_seat}` }
          });
        }
        seatKeys.add(key);
      }

      // --- RACE CONDITION GUARD: Verify all destination seats are still empty ---
      // Scoped to the destination tables only, so the read is bounded by table
      // count rather than field size (an unbounded/truncated read in a 1000+
      // entry tournament silently skipped seats and missed real conflicts).
      const destTables = [...new Set(moves.map(m => m.to_table).filter(t => t !== undefined && t !== null))];
      const { data: conflictingSeats, error: cErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, table_number, seat_number, player_name')
        .eq('tournament_id', tournamentId)
        // SEAT OCCUPANCY: LIVE_SEAT_STATUSES mirrors the uq_commander_entries_live_seat
        // index exactly. 'registered' holds a chair - omitting it made this probe
        // report a taken seat as free, and the index then raised a 23505 the floor
        // saw as a phantom "another device filled it first". 'bagged' holds none.
                .in('status', LIVE_SEAT_STATUSES)
        .in('table_number', destTables.length > 0 ? destTables : [-1]);

      // A discarded error here made the guard pass on an empty result and the
      // batch went on to overwrite live seats.
      if (cErr) {
        console.error('[tournaments/balance-execute] seat conflict read failed', {
          tournamentId, code: cErr.code, message: cErr.message, details: cErr.details,
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Verify Destination Seats' } });
      }

      const occupiedList = (conflictingSeats || []).filter(e =>
        !moves.some(m => m.entry_id === e.id) &&
        moves.some(m => m.to_table === e.table_number && m.to_seat === e.seat_number)
      );

      if (occupiedList.length > 0) {
        const e = occupiedList[0];
        return res.status(409).json({
          success: false,
          error: { code: 'SEAT_OCCUPIED', message: `Balance Aborted: Seat ${e.seat_number} At Table ${e.table_number} Is Now Occupied By ${e.player_name}` }
        });
      }

      // The rows as they are now. Every write below matches them.
      const validMoves = moves.filter(m => m.entry_id && m.to_table !== undefined && m.to_seat !== undefined);
      const movingIds = validMoves.map(m => m.entry_id);
      const { data: movingRows, error: movingReadErr } = movingIds.length > 0
        ? await getSupabase()
            .from('commander_tournament_entries')
            .select('id, table_number, seat_number, player_name, status, metadata')
            .eq('tournament_id', tournamentId)
            .in('id', movingIds)
        : { data: [], error: null };

      if (movingReadErr) {
        console.error('[tournaments/balance-execute] moving entries read failed', {
          tournamentId, code: movingReadErr.code, message: movingReadErr.message
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Read Moving Players' } });
      }

      const movingById = new Map((movingRows || []).map(r => [String(r.id), r]));
      const plan = [];
      for (const move of moves) {
        if (!move.entry_id || move.to_table === undefined || move.to_seat === undefined) {
          errors.push({ entry_id: move.entry_id, error: 'Missing to_table Or to_seat' });
          continue;
        }
        const entry = movingById.get(String(move.entry_id));
        if (!entry) {
          errors.push({ entry_id: move.entry_id, error: 'Entry Not Found' });
          continue;
        }
        // Only live players holding a seat can be balanced. Matches
        // balance-suggest.js (LIVE_SEAT_STATUSES: 'registered', 'seated', 'active')
        // so pre-start or newly-registered seated players are accepted cleanly.
        if (!LIVE_SEAT_STATUSES.includes(entry.status)) {
          errors.push({ entry_id: move.entry_id, player_name: entry.player_name, error: `Player Is Not Active (Status: ${entry.status})` });
          continue;
        }
        // When the plan says where the player was, it must still be true.
        if ((move.from_table != null && Number(move.from_table) !== entry.table_number)
          || (move.from_seat != null && Number(move.from_seat) !== entry.seat_number)) {
          errors.push({ entry_id: move.entry_id, player_name: entry.player_name, code: 'ENTRY_CHANGED', error: 'This Player Changed On Another Device' });
          continue;
        }
        plan.push({ entry, table: move.to_table, seat: move.to_seat, metadata: { move_reason: move.reason || 'balance' } });
      }

      const outcome = await executeSeatMoves(getSupabase(), {
        tournamentId,
        plan,
        actor: _g.display_name || _g.name || 'Staff',
        at: timestamp,
        action: 'Table Balance',
      });
      results.push(...outcome.moved);
      errors.push(...outcome.errors);

      const collided = countCollisions(errors);

      // ── RELEASE THE BROKEN TABLE ──────────────────────────────────────────
      // This route moves players and stops. It has no commander_tables write
      // at all, yet the TD screen sends a table-BREAK plan straight here
      // (tables.js posts suggestion.moves for type 'break'). So the table was
      // emptied of players while its row kept tournament_id, mode 'tournament'
      // and status 'in_use' - which means it stayed in the seat pool used by
      // commander_claim_open_seat, and the very next
      // alternate or late registration was seated back onto the table that had
      // just been broken. It also kept appearing under assigned_tables.
      //
      // Only released when the caller asked, every move landed, and nothing is
      // left sitting there - a half-applied break must not free the table.
      let tableReleased = null;
      const releaseTable = Number(req.body?.release_table);
      if (Number.isInteger(releaseTable) && errors.length === 0) {
        const { data: stillThere, error: stillErr } = await getSupabase()
          .from('commander_tournament_entries')
          .select('id')
          .eq('tournament_id', tournamentId)
          .eq('table_number', releaseTable)
          .in('status', LIVE_SEAT_STATUSES)
          .limit(1);

        if (stillErr) {
          console.error('[tournaments/balance-execute] post-break occupancy check failed', {
            tournamentId, releaseTable, code: stillErr.code, message: stillErr.message
          });
        } else if ((stillThere || []).length > 0) {
          console.warn('[tournaments/balance-execute] refusing to release a table that still has players', {
            tournamentId, releaseTable
          });
        } else {
          const { data: released, error: relErr } = await getSupabase()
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
            .eq('table_number', releaseTable)
            .select('id');

          if (relErr) {
            console.error('[tournaments/balance-execute] table release failed', {
              tournamentId, releaseTable, code: relErr.code, message: relErr.message
            });
          } else {
            // A zero-row update is not a PostgREST error, so say which it was.
            tableReleased = (released || []).length > 0 ? releaseTable : null;
            if (!tableReleased) {
              console.warn('[tournaments/balance-execute] release matched no rows', {
                tournamentId, releaseTable
              });
            }
          }
        }
      }

      if (results.length > 0 || outcome.unseated.length > 0) {
        await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
          venueId: tournament.venue_id,
          moves: [
            ...results.map((r) => {
              const srcEntry = movingById.get(String(r.entry_id));
              return {
                fromTableNumber: r.from_table ?? srcEntry?.table_number ?? null,
                fromSeatNumber: r.from_seat ?? srcEntry?.seat_number ?? null,
                toTableNumber: r.to_table,
                toSeatNumber: r.to_seat,
                playerId: srcEntry?.player_id || null,
                playerName: r.player_name || srcEntry?.player_name || null,
              };
            }),
            ...outcome.unseated.map((u) => {
              const srcEntry = movingById.get(String(u.entry_id));
              return {
                fromTableNumber: srcEntry?.table_number ?? null,
                fromSeatNumber: srcEntry?.seat_number ?? null,
                toTableNumber: null,
                toSeatNumber: null,
                playerId: srcEntry?.player_id || null,
                playerName: u.player_name || srcEntry?.player_name || null,
              };
            }),
          ],
          reason: 'tournament_table_balance',
        });
      }

      notifySeatTables({
        venueId: tournament.venue_id,
        tournamentId,
        tables: [...tablesOfMoves(results), tableReleased],
        reason: 'table_balance',
      });

      return res.status(200).json({
        success: errors.length === 0,
        data: {
          executed: results.length,
          failed: errors.length,
          seat_collisions: collided,
          table_released: tableReleased,
          moves: results,
          players_left_unseated: outcome.unseated.length > 0 ? outcome.unseated.map((p) => p.player_name || p.entry_id) : undefined,
          errors: errors.length > 0 ? errors : undefined,
          message: errors.length === 0
            ? `${results.length} Move${results.length === 1 ? '' : 's'} Applied.`
            : `${results.length} Move${results.length === 1 ? '' : 's'} Applied, ${errors.length} Failed${collided > 0 ? `, ${collided} Because The Destination Seat Was Already Taken` : ''}.${outcome.unseated.length > 0 ? ` Seat ${outcome.unseated.map((p) => p.player_name || 'Player').join(', ')} By Hand Now, They Have No Chair.` : ''} Re-Run Balance After Refreshing The Table Map.`
        }
      });
    } catch (err) {
      console.warn('Balance execute error:', err);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
