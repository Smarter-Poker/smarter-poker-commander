/**
 * Final Table API
 * POST /api/commander/tournaments/[id]/final-table
 * Sets up the final table by moving all remaining players to a single table
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { countCollisions, isStaleWrite } from '../../../../src/lib/commander/dbErrors';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';
import { executeSeatMoves } from '../../../../src/lib/commander/executeSeatMoves';
import { notifySeatTables, tablesOfMoves } from '../../../../src/lib/commander/seatTableSync';
import { maybeTriggerAutomatedTvTakeover } from '../../../../src/lib/commander/tvAutoTakeover';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../src/lib/commander/serviceRequestReroute';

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
      const timestamp = new Date().toISOString();
      const plan = activeEntries
        .map((entry, i) => ({ entry, table: targetTable, seat: i + 1, metadata: { move_reason: 'final_table' } }))
        .filter(({ entry, seat }) => !(entry.table_number === targetTable && entry.seat_number === seat && entry.status !== 'bagged'));

      // Chairs are taken in the order they open up, so the redraw of players
      // already on this table never empties a chair it cannot fill. One failure
      // does not stop the others: it is named so the floor can place that player.
      const { moved, errors: moveErrors, unseated } = await executeSeatMoves(getSupabase(), {
        tournamentId,
        plan,
        actor: _g.display_name || _g.name || 'Staff',
        at: timestamp,
        action: 'Final Table Seating',
      });
      const chipsById = new Map(activeEntries.map((e) => [e.id, e.current_chips]));
      const moves = moved.map((m) => ({ ...m, chips: chipsById.get(m.entry_id) }));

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

      const entryById = new Map(activeEntries.map((e) => [String(e.id), e]));
      if (moves.length > 0 || unseated.length > 0) {
        await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
          venueId: tournament.venue_id,
          moves: [
            ...moves.map((m) => {
              const srcEntry = entryById.get(String(m.entry_id));
              return {
                fromTableNumber: m.from_table ?? srcEntry?.table_number ?? null,
                fromSeatNumber: m.from_seat ?? srcEntry?.seat_number ?? null,
                toTableNumber: m.to_table,
                toSeatNumber: m.to_seat,
                playerId: srcEntry?.player_id || null,
                playerName: m.player_name || srcEntry?.player_name || null,
              };
            }),
            ...unseated.map((u) => {
              const srcEntry = entryById.get(String(u.entry_id));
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
          reason: 'tournament_final_table',
        });
      }

      notifySeatTables({
        venueId: tournament.venue_id,
        tournamentId,
        tables: [targetTable, ...tablesOfMoves(moves)],
        reason: 'final_table',
      });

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

      // The tables given back to the room clear their tablets too.
      notifySeatTables({ venueId: tournament.venue_id, tournamentId, tables: tablesReleased, reason: 'table_released' });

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
          // Live players with no chair at all. A floor emergency, so it is named.
          players_left_unseated: unseated.length > 0 ? unseated.map((p) => p.player_name || p.entry_id) : undefined,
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
