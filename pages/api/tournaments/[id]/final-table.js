/**
 * Final Table API
 * POST /api/commander/tournaments/[id]/final-table
 * Sets up the final table by moving all remaining players to a single table
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { rowConflict, countCollisions, isStaleWrite } from '../../../../src/lib/commander/dbErrors';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';
import { runInBatches } from '../../../../src/lib/commander/batchAsync';
import { maybeTriggerAutomatedTvTakeover } from '../../../../src/lib/commander/tvAutoTakeover';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/final-table');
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
      // Staff is already validated by guardWriteStaff at the handler level

      // Get tournament for clock_state
      const { data: tournament, error: tErr } = await getSupabase()
        .from('commander_tournaments')
        .select('*')
        .eq('id', tournamentId)
        .maybeSingle();
      if (tErr || !tournament) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      
      // Venue scope: a valid session for one room must never reach
      // another room's tournament. See src/lib/commander/venueScope.js.
      if (denyCrossVenue(res, _g, tournament)) return;

      if (['completed', 'cancelled'].includes(tournament.status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Cannot Set Final Table On A Completed Or Cancelled Tournament' }
        });
      }

      const { final_table_number } = req.body || {};
      const targetTable = Number(final_table_number) || 1;

      // Everyone still in the tournament. FIELD list, including 'registered'
      // (players seated prior to clock start) and 'bagged' (multi-day returners).
      let activeEntries;
      try {
        const { rows } = await readAllPages(
          () => getSupabase()
            .from('commander_tournament_entries')
            .select('*')
            .eq('tournament_id', tournamentId)
            .in('status', ['registered', 'active', 'seated', 'bagged']),
          { maxRows: 50000 }
        );
        activeEntries = sortRows(rows, [['current_chips', 'desc']]);
      } catch (eErr) {
        // A discarded read error used to look identical to an empty field and the
        // TD was told there were "No Active Players" at the final table.
        console.error('[tournaments/final-table] entries read failed', {
          tournamentId, code: eErr.code, message: eErr.message, details: eErr.details,
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Read Tournament Entries' } });
      }

      if (!activeEntries || activeEntries.length === 0) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'No Active Players' } });
      }

      // Check target table capacity against commander_tables when assigned
      const { data: assignedTables, error: tblReadErr } = await getSupabase()
        .from('commander_tables')
        .select('id, table_number, max_seats')
        .eq('venue_id', tournament.venue_id)
        .eq('tournament_id', tournamentId)
        .limit(200);

      if (tblReadErr) {
        console.error('[tournaments/final-table] commander_tables read failed', {
          tournamentId, code: tblReadErr.code, message: tblReadErr.message,
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Read Assigned Tables' } });
      }

      const targetTableRow = (assignedTables || []).find(t => Number(t.table_number) === targetTable);
      const maxFinalSeats = targetTableRow?.max_seats ? Math.min(10, Number(targetTableRow.max_seats)) : 10;
      if (activeEntries.length > maxFinalSeats) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `Too Many Players (${activeEntries.length}) For Table ${targetTable}. Max ${maxFinalSeats}.` }
        });
      }

      // Assign seats 1-N, sorted by chip count (chip leader gets seat 1)
      const moves = [];
      const moveErrors = [];
      const timestamp = new Date().toISOString();

      // Which entries actually change chair.
      const plan = activeEntries
        .map((entry, i) => ({ entry, newSeat: i + 1 }))
        .filter(({ entry, newSeat }) => !(entry.table_number === targetTable && entry.seat_number === newSeat));

      // RELEASE FIRST. Seats are written one row at a time, and the final table
      // re-orders players who are ALREADY on the target table (chip leader takes
      // seat 1, and seat 1 is usually occupied by somebody who is about to move
      // to another seat). uq_commander_entries_live_seat now rejects that
      // transient overlap with 23505, so every player being re-seated on the
      // target table gives up their chair before anyone takes a new one.
      // A NULL seat is outside the partial index, so parking here is safe.
      const toRelease = plan
        .filter(({ entry }) => entry.table_number === targetTable)
        .map(({ entry }) => entry.id);

      if (toRelease.length > 0) {
        const { error: releaseErr } = await getSupabase()
          .from('commander_tournament_entries')
          .update({ table_number: null, seat_number: null })
          .eq('tournament_id', tournamentId)
          .in('id', toRelease);

        // Every one of these players is re-seated immediately below, so a failed
        // release only means the assignment that follows may collide. Log it
        // rather than aborting a final table that is half formed.
        if (releaseErr) {
          console.error('[tournaments/final-table] pre-release of target table seats failed', {
            tournamentId, targetTable,
            code: releaseErr.code, message: releaseErr.message, details: releaseErr.details,
          });
        }
      }

      const planOutcomes = await runInBatches(plan, 10, async ({ entry, newSeat }) => {
        const { error: uErr } = await getSupabase()
          .from('commander_tournament_entries')
          .update({
            table_number: targetTable,
            seat_number: newSeat,
            // A bagged player who is given a final-table seat is sitting in
            // it. Leaving them 'bagged' would hide them from every occupancy
            // check while they physically hold the chair.
            ...(entry.status === 'bagged' ? { status: 'seated' } : {}),
            metadata: {
              ...(entry.metadata || {}),
              last_moved_at: timestamp,
              last_moved_from: { table: entry.table_number, seat: entry.seat_number },
              move_reason: 'final_table'
            }
          })
          .eq('id', entry.id)
          .eq('tournament_id', tournamentId);

        // A failed seat write used to be dropped on the floor: the player kept
        // their old table/seat, the response reported the final table as set,
        // and nobody was told.
        // A single collision must not abort the final table: the rest of the
        // players still take their chairs and the failures are listed so the
        // floor can place those players by hand.
        if (uErr) {
          return {
            ok: false,
            errorRow: rowConflict(uErr, {
              entryId: entry.id,
              playerName: entry.player_name,
              tableNumber: targetTable,
              seatNumber: newSeat,
              action: 'Final Table Seating'
            })
          };
        }
        return {
          ok: true,
          move: {
            entry_id: entry.id,
            player_name: entry.player_name,
            from_table: entry.table_number,
            from_seat: entry.seat_number,
            to_table: targetTable,
            to_seat: newSeat,
            chips: entry.current_chips
          }
        };
      });

      for (const outcome of planOutcomes) {
        if (outcome.ok) moves.push(outcome.move);
        else moveErrors.push(outcome.errorRow);
      }

      // Update tournament status + clock state atomically via the
      // commander_clock_write RPC (jsonb_set on settings.clock_state) so a
      // concurrent settings write from another tablet is never clobbered.
      // Preserve paused clock cleanly: if the clock is currently paused during
      // final-table redraw, keep status='paused' and set pre_break_status='final_table'
      // so pressing Resume activates 'final_table' with zero split-brain freeze.
      const clockState = (tournament.settings || {}).clock_state || {};
      const isPausedNow = tournament.status === 'paused' || (clockState.isRunning === false && Boolean(clockState.pausedAt));
      const isAlreadyFinalTable = tournament.status === 'final_table' || clockState.final_table === true;
      const isLivePlay = ['running', 'hand_for_hand'].includes(tournament.status) && !isPausedNow && !isAlreadyFinalTable;

      // Respect venue auto_pause_rules.on_final_table (or explicit req.body.auto_pause)
      let autoPauseFt = req.body?.auto_pause === true;
      if (!autoPauseFt && isLivePlay) {
        try {
          const { data: vRow, error: vErr } = await getSupabase()
            .from('commander_venue_settings')
            .select('desk_customization')
            .eq('venue_id', tournament.venue_id)
            .maybeSingle();
          if (vErr) {
            console.warn('[final-table.js] Auto-pause settings lookup warning:', vErr.message || vErr);
          } else {
            autoPauseFt = vRow?.desk_customization?.tc_config?.auto_pause_rules?.on_final_table === true;
          }
        } catch { /* fallback */ }
      }

      const shouldAutoPause = Boolean(autoPauseFt && isLivePlay);
      const prevHistory = Array.isArray(clockState.pause_history) ? clockState.pause_history : [];
      const updatedClockState = {
        ...clockState,
        hand_for_hand: false,
        final_table: true,
        final_table_started_at: clockState.final_table_started_at || timestamp,
        ...(isPausedNow
          ? { isRunning: false, pre_break_status: 'final_table' }
          : shouldAutoPause
            ? {
                isRunning: false,
                levelStartedAt: clockState.levelStartedAt || timestamp,
                pausedAt: timestamp,
                pause_started_at: timestamp,
                pausedDuration: Number(clockState.pausedDuration) || 0,
                pause_reason: 'Final Table Redraw',
                pre_break_status: 'final_table',
                pause_history: [
                  ...prevHistory.slice(-24),
                  {
                    pausedAt: timestamp,
                    resumedAt: null,
                    reason: 'Final Table Redraw',
                    durationSeconds: null,
                    actor: _g.display_name || _g.name || 'Auto-Pause',
                  },
                ],
              }
            : {
                isRunning: true,
                levelStartedAt: clockState.levelStartedAt || timestamp,
                pausedAt: null,
                pre_break_status: null,
              })
      };

      // DO NOT declare a final table that was not actually formed.
      if (moves.length === 0 && moveErrors.length > 0) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'FINAL_TABLE_NOT_FORMED',
            message: 'No Player Could Be Seated At The Final Table. Tournament Status Unchanged.',
            players_failed: moveErrors.length,
            seat_collisions: countCollisions(moveErrors),
            errors: moveErrors
          }
        });
      }

      const nextStatus = (isPausedNow || shouldAutoPause) ? 'paused' : 'final_table';
      let uErr = null;
      if (shouldAutoPause) {
        const rpcRes = await getSupabase().rpc('commander_record_clock_correction', {
          p_tournament_id: tournamentId,
          p_clock_state: updatedClockState,
          p_updates: { status: nextStatus },
          p_expected: {
            clock_state: tournament.settings?.clock_state ?? null,
            status: tournament.status,
            current_level: tournament.current_level ?? null,
          },
          p_actor_id: _g.id ?? null,
          p_actor_name: _g.display_name || _g.name || 'Auto-Pause',
          p_action: 'pause',
        });
        uErr = rpcRes.error;
      } else {
        const rpcRes = await getSupabase().rpc('commander_clock_write', {
          p_tournament_id: tournamentId,
          p_clock_state: updatedClockState,
          p_updates: { status: nextStatus }
        });
        uErr = rpcRes.error;
      }

      if (isStaleWrite(uErr)) {
        return res.status(409).json({
          success: false,
          error: { code: 'CLOCK_CONFLICT', message: 'Clock Changed On Another Device. Review The Current Clock Before Retrying.' }
        });
      }
      if (uErr) return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Set Final Table Status' } });

      // Release all other assigned tournament tables back to available once
      // every player has been moved onto the final table cleanly.
      const tablesReleased = [];
      if (moveErrors.length === 0 && Array.isArray(assignedTables)) {
        const otherTableNums = assignedTables
          .map(t => Number(t.table_number))
          .filter(tn => Number.isFinite(tn) && tn !== targetTable);
        if (otherTableNums.length > 0) {
          const { data: releasedRows, error: releaseTblErr } = await getSupabase()
            .from('commander_tables')
            .update({
              mode: 'inactive',
              table_purpose: null,
              tournament_id: null,
              game_type: null,
              stakes: null,
              status: 'available',
              assigned_at: null,
              assigned_by: null
            })
            .eq('venue_id', tournament.venue_id)
            .eq('tournament_id', tournamentId)
            .in('table_number', otherTableNums)
            .select('table_number');

          if (releaseTblErr) {
            console.warn('[tournaments/final-table] emptied table release failed:', releaseTblErr.message);
          } else {
            (releasedRows || []).forEach(r => tablesReleased.push(r.table_number));
          }
        }
      }

      if (moveErrors.length === 0) {
        await maybeTriggerAutomatedTvTakeover(getSupabase(), {
          venueId: tournament.venue_id,
          flagKey: 'auto_tournament_takeover',
          kind: 'break',
          headline: `${tournament.name || 'Tournament'} Final Table Set!`,
          subtext: `Table ${targetTable} With ${activeEntries.length} Remaining Players`,
          durationSeconds: 20,
          targetZoneOverride: '',
          actor: _g.display_name || _g.name || 'Tournament Director',
          updatedBy: _g.id || null,
        });
      }

      return res.status(200).json({
        success: moveErrors.length === 0,
        data: {
          final_table_number: targetTable,
          tournament_status: nextStatus,
          auto_paused: shouldAutoPause,
          tables_released: tablesReleased,
          players: activeEntries.length,
          players_seated: moves.length,
          players_failed: moveErrors.length,
          seat_collisions: countCollisions(moveErrors),
          // A player whose pre-release succeeded and whose re-seat failed is
          // now live with NO table and NO seat. That is a floor emergency, not
          // a line item, so it is named explicitly rather than left for
          // somebody to infer from the errors array.
          players_left_unseated: moveErrors.length > 0
            ? moveErrors.map(e => e.player_name || e.entry_id).filter(Boolean)
            : undefined,
          moves,
          errors: moveErrors.length > 0 ? moveErrors : undefined,
          message: moveErrors.length === 0
            ? `Final Table Set At Table ${targetTable} With ${activeEntries.length} Players`
            : `Final Table Set At Table ${targetTable}, ${moves.length} Seated, ${moveErrors.length} Seat Assignment(s) Failed. Seat Those Players By Hand.`
        }
      });
    } catch (err) {
      console.warn('Final table error:', err);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
