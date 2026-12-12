/**
 * Balance Execute API
 * POST /api/commander/tournaments/[id]/balance-execute
 * Batch-executes multiple player moves (from balance-suggest or manual)
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { rowConflict, countCollisions } from '../../../../src/lib/commander/dbErrors';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { runInBatches } from '../../../../src/lib/commander/batchAsync';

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

      const { moves } = req.body || {};
      if (!Array.isArray(moves) || moves.length === 0) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'moves Array Required' } });
      }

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

      // Pre-load moving entries so in-batch seat swaps (e.g., A->B and B->A)
      // can safely release their current seats to NULL before writing destinations
      // without triggering 23505 on uq_commander_entries_live_seat.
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
      const destKeySet = new Set(validMoves.map(m => `${m.to_table}-${m.to_seat}`));
      const toPreRelease = (movingRows || [])
        .filter(r =>
          LIVE_SEAT_STATUSES.includes(r.status) &&
          r.table_number != null &&
          r.seat_number != null &&
          destKeySet.has(`${r.table_number}-${r.seat_number}`)
        )
        .map(r => r.id);

      if (toPreRelease.length > 0) {
        const { error: parkErr } = await getSupabase()
          .from('commander_tournament_entries')
          .update({ table_number: null, seat_number: null })
          .eq('tournament_id', tournamentId)
          .in('id', toPreRelease);
        if (parkErr) {
          console.error('[tournaments/balance-execute] pre-release failed', {
            tournamentId, code: parkErr.code, message: parkErr.message
          });
        }
      }

      const moveOutcomes = await runInBatches(moves, 10, async (move) => {
        if (!move.entry_id || move.to_table === undefined || move.to_seat === undefined) {
          return { ok: false, error: { entry_id: move.entry_id, error: 'Missing to_table Or to_seat' } };
        }

        const entry = movingById.get(String(move.entry_id));
        if (!entry) {
          return { ok: false, error: { entry_id: move.entry_id, error: 'Entry Not Found' } };
        }
        // Only live players holding a seat can be balanced. Matches
        // balance-suggest.js (LIVE_SEAT_STATUSES: 'registered', 'seated', 'active')
        // so pre-start or newly-registered seated players are accepted cleanly.
        if (!LIVE_SEAT_STATUSES.includes(entry.status)) {
          return { ok: false, error: { entry_id: move.entry_id, error: `Player Is Not Active (Status: ${entry.status})` } };
        }

        const { error: uErr } = await getSupabase()
          .from('commander_tournament_entries')
          .update({
            table_number: move.to_table,
            seat_number: move.to_seat,
            metadata: {
              ...(entry.metadata || {}),
              last_moved_at: timestamp,
              last_moved_from: { table: entry.table_number, seat: entry.seat_number },
              move_reason: move.reason || 'balance'
            }
          })
          .eq('id', move.entry_id)
          // Scope to this tournament so a stray entry_id cannot be moved.
          .eq('tournament_id', tournamentId);

        if (uErr) {
          // A single collision must not abort the batch: the other moves are
          // legitimate and the floor still wants them applied.
          // uq_commander_entries_live_seat rejects a destination chair that was
          // filled after the pre-flight conflict read above.
          return {
            ok: false,
            error: rowConflict(uErr, {
              entryId: move.entry_id,
              playerName: entry.player_name,
              tableNumber: move.to_table,
              seatNumber: move.to_seat,
              action: 'Table Balance'
            })
          };
        }

        return {
          ok: true,
          result: {
            entry_id: move.entry_id,
            player_name: entry.player_name,
            from_table: entry.table_number,
            from_seat: entry.seat_number,
            to_table: move.to_table,
            to_seat: move.to_seat
          }
        };
      });

      for (const outcome of moveOutcomes) {
        if (outcome.ok) results.push(outcome.result);
        else errors.push(outcome.error);
      }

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

      return res.status(200).json({
        success: errors.length === 0,
        data: {
          executed: results.length,
          failed: errors.length,
          seat_collisions: collided,
          table_released: tableReleased,
          moves: results,
          errors: errors.length > 0 ? errors : undefined,
          message: errors.length === 0
            ? `${results.length} Move${results.length === 1 ? '' : 's'} Applied.`
            : `${results.length} Move${results.length === 1 ? '' : 's'} Applied, ${errors.length} Failed${collided > 0 ? `, ${collided} Because The Destination Seat Was Already Taken` : ''}. Re-Run Balance After Refreshing The Table Map.`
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
