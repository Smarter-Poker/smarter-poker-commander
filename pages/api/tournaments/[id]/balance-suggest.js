/**
 * Balance Suggest API
 * GET /api/commander/tournaments/[id]/balance-suggest
 * Returns suggested player moves to balance tournament tables
 * Algorithm: break table with fewest players if possible, otherwise move from fullest to emptiest
 */
import { fetchTournamentToolSwitches, isToolOn } from '../../../../src/lib/commander/tournamentToolSwitches';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { securePick } from '../../../../src/lib/commander/secureShuffle';
// 2026-08-20 security fix: this route is GET-only and returns player names,
// table numbers and seat positions. guardWriteStaff passes GET through
// WITHOUT checking anything (its own docstring says so), so the whole seating
// map of any live tournament was readable by anyone holding the id. guardStaff
// requires a verified staff session on every method.
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { computeTableBreakingOrder, buildKeepApartAvoidancePlan } from '../../../../src/lib/commander/tournamentAnalytics';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/balance-suggest');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

function findAvailableSeat(maxSeats, occupiedSeats) {
  for (let s = 1; s <= maxSeats; s++) {
    if (!occupiedSeats.includes(s)) return s;
  }
  return null;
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
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const _g = await guardStaff(req, res); if (!_g) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const { id: tournamentId } = req.query;
    if (!tournamentId) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
    }

    try {
      // Staff is already validated by guardWriteStaff at the handler level

      // Get tournament for venue_id and break_order settings
      const { data: tournament, error: tErr } = await getSupabase()
        .from('commander_tournaments')
        .select('id, venue_id, settings')
        .eq('id', tournamentId)
        .maybeSingle();
      if (tErr || !tournament) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      
      // Venue scope: a valid session for one room must never reach
      // another room's tournament. See src/lib/commander/venueScope.js.
      if (denyCrossVenue(res, _g, tournament)) return;

      // Get all active entries with table/seat info
      let entries;
      try {
        ({ rows: entries } = await readAllPages(
          () => getSupabase()
            .from('commander_tournament_entries')
            .select('id, player_id, player_name, table_number, seat_number, status, current_chips, metadata')
            .eq('tournament_id', tournamentId)
            // SEAT OCCUPANCY: LIVE_SEAT_STATUSES mirrors the uq_commander_entries_live_seat
            // index exactly. 'registered' holds a chair - omitting it made this probe
            // report a taken seat as free, and the index then raised a 23505 the floor
            // saw as a phantom "another device filled it first". 'bagged' holds none.
            .in('status', LIVE_SEAT_STATUSES),
          { maxRows: 50000 }
        ));
      } catch (eErr) {
        // A discarded read error here used to look identical to "no players" and
        // the TD was told the tables were balanced when nothing had been read.
        console.error('[tournaments/balance-suggest] entries read failed', {
          tournamentId, code: eErr.code, message: eErr.message, details: eErr.details,
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Read Tournament Entries' } });
      }

      if (!entries || entries.length === 0) {
        return res.status(200).json({ success: true, data: { type: 'none', moves: [], breaking_order: [], message: 'No Active Players' } });
      }

      // Get unique table numbers from entries
      // 2026-07-25 audit fix: .limit() is a query-builder method, not an Array
      // method - calling it on this array threw a TypeError.
      const tableNumbers = [...new Set(entries.map(e => e.table_number).filter(Boolean))];
      const tableCounts = {};
      tableNumbers.forEach(tn => { tableCounts[tn] = 0; });
      entries.forEach(e => {
        if (e.table_number) tableCounts[e.table_number] = (tableCounts[e.table_number] || 0) + 1;
      });
      const protectedTableNumbers = Array.isArray(tournament.settings?.protected_tables)
        ? tournament.settings.protected_tables
        : (Array.isArray(tournament.settings?.protectedTableNumbers)
          ? tournament.settings.protectedTableNumbers
          : []);
      const breakingOrder = computeTableBreakingOrder(
        tableNumbers.map((tn) => ({ table_number: Number(tn), player_count: tableCounts[tn] || 0 })),
        { protectedTableNumbers }
      );

      if (tableNumbers.length < 2) {
        return res.status(200).json({ success: true, data: { type: 'none', moves: [], breaking_order: breakingOrder, message: 'Only One Table Active' } });
      }

      // Get table configs
      const { data: tables, error: tblErr } = await getSupabase()
        .from('commander_tables')
        .select('id, table_number, max_seats, status')
        .eq('venue_id', tournament.venue_id)
        .in('table_number', tableNumbers)
        .limit(200);

      if (tblErr) {
        console.error('[tournaments/balance-suggest] commander_tables read failed', {
          venue_id: tournament.venue_id, code: tblErr.code, message: tblErr.message, details: tblErr.details,
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Read Table Configuration' } });
      }

      // Seat capacity is PER TABLE, capped by the tournament template's table_max
      // (e.g., 8-max High Roller, 7-max H.O.R.S.E., 6-max Short Deck) so balancing
      // never over-seats a non-9-max event.
      const templateTableMax = Number(tournament.settings?.table_max);
      const effectiveCap = Number.isFinite(templateTableMax) && templateTableMax >= 2 && templateTableMax <= 10
        ? templateTableMax
        : null;
      const seatsByTable = {};
      for (const t of (tables || [])) {
        if (t && t.table_number != null) {
          const physMax = t.max_seats || 9;
          seatsByTable[t.table_number] = effectiveCap ? Math.min(physMax, effectiveCap) : physMax;
        }
      }
      const maxSeatsFor = (tn) => seatsByTable[tn] || effectiveCap || 9;
      // Conservative denominator for "can the field fit on fewer tables" - the
      // SMALLEST table capacity, so a break is never suggested that will not fit.
      const capacities = Object.values(seatsByTable).map(Number).filter(Number.isFinite);
      const minTableCapacity = capacities.length > 0 ? Math.min(...capacities) : (effectiveCap || 9);

      const redrawLevels = Array.isArray(tournament.settings?.redraw_levels)
        ? tournament.settings.redraw_levels.map(Number).filter(Number.isFinite)
        : [];
      const redrawAlert = redrawLevels.includes(entries.length)
        ? { players_remaining: entries.length, message: `Redraw Trigger Reached (${entries.length} Players Remaining)` }
        : null;

      const totalPlayers = entries.length;
      const minTablesNeeded = Math.ceil(totalPlayers / minTableCapacity);
      const moves = [];

      const breakOrder = Array.isArray(tournament.settings?.break_order)
        ? tournament.settings.break_order.map(Number).filter(Number.isFinite)
        : [];
      // Keep-apart is a per-room switch (Tournament Settings > Tournament Tools).
      const keepApartOn = isToolOn(await fetchTournamentToolSwitches(getSupabase(), tournament.venue_id), 'keep_apart');
      const keepApartGroups = keepApartOn && Array.isArray(tournament.settings?.keep_apart_groups)
        ? tournament.settings.keep_apart_groups
        : [];
      const playersByTable = new Map();
      for (const tn of tableNumbers) playersByTable.set(Number(tn), []);
      for (const e of entries) {
        if (e.table_number != null) {
          const tn = Number(e.table_number);
          if (!playersByTable.has(tn)) playersByTable.set(tn, []);
          playersByTable.get(tn).push({ player_id: e.player_id || null, player_name: e.player_name || '' });
        }
      }
      const breakRank = (tn) => {
        const idx = breakOrder.indexOf(Number(tn));
        return idx >= 0 ? idx : Number.MAX_SAFE_INTEGER;
      };

      // --- CAN WE BREAK A TABLE? ---
      if (tableNumbers.length > minTablesNeeded) {
        const sorted = Object.entries(tableCounts || {}).sort((a, b) => a[1] - b[1]);
        // Honor TD break_order first; fall back to table with fewest players
        const orderedBreakTable = breakOrder.find(tn => (tableCounts[tn] || 0) > 0);
        const tableToBreak = orderedBreakTable !== undefined ? orderedBreakTable : parseInt(sorted[0][0], 10);
        const playersToMove = entries
          .filter(e => e.table_number === tableToBreak)
          .sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0));

        const otherCounts = Object.entries(tableCounts || {})
          .filter(([tn]) => parseInt(tn, 10) !== tableToBreak)
          .map(([tn, count]) => ({ tn: parseInt(tn, 10), count }))
          .sort((a, b) => a.count - b.count || breakRank(b.tn) - breakRank(a.tn));

        const assignedSeats = {}; // track seats we're assigning in this batch
        // A player the plan could not place. Previously these were skipped by
        // the bare `if (seat)` below and never mentioned again, while the
        // message still reported the FULL headcount - so a break of an
        // 8-handed table into 3 free seats announced "Move 8 Players" beside a
        // moves array holding 3, and the TD approved a plan that strands 5
        // people at a table it believes is being broken.
        const unplaced = [];

        for (const player of playersToMove) {
          const openDests = otherCounts.filter((d) => d.count < maxSeatsFor(d.tn));

          // Every destination is full: the field genuinely does not fit.
          if (openDests.length === 0) {
            unplaced.push({ entry_id: player.id, player_name: player.player_name });
            continue;
          }

          const minDestCount = Math.min(...openDests.map((d) => d.count));
          const balancedDests = keepApartGroups.length > 0
            ? openDests.filter((d) => d.count <= minDestCount + 1)
            : openDests.filter((d) => d.count === minDestCount);
          const plan = buildKeepApartAvoidancePlan(
            player.player_id || player.player_name,
            balancedDests.map((d) => ({
              table_number: d.tn,
              player_count: d.count,
              players: playersByTable.get(d.tn) || [],
            })),
            keepApartGroups
          );
          const targetTable = plan.preferredTable ?? balancedDests[0].tn;
          const targetBucket = otherCounts.find((d) => d.tn === targetTable) || balancedDests[0];
          const occupied = entries
            .filter(e => e.table_number === targetTable)
            .map(e => e.seat_number)
            .concat(assignedSeats[targetTable] || []);

          const seat = findAvailableSeat(maxSeatsFor(targetTable), occupied);
          if (seat) {
            moves.push({
              entry_id: player.id,
              player_name: player.player_name,
              from_table: player.table_number,
              from_seat: player.seat_number,
              to_table: targetTable,
              to_seat: seat,
              reason: 'table_break',
              tda_reason: plan.tdaReason,
              ...(plan.avoidedConflicts ? { keep_apart_applied: true } : {}),
            });
            if (!assignedSeats[targetTable]) assignedSeats[targetTable] = [];
            assignedSeats[targetTable].push(seat);
            targetBucket.count++;
            if (!playersByTable.has(targetTable)) playersByTable.set(targetTable, []);
            playersByTable.get(targetTable).push({ player_id: player.player_id || null, player_name: player.player_name || '' });
          } else {
            unplaced.push({ entry_id: player.id, player_name: player.player_name });
          }
        }

        // A break that cannot move everybody is NOT a break. Reporting it as
        // one invites the floor to empty a table it has nowhere to empty into.
        const breakIsComplete = unplaced.length === 0;

        return res.status(200).json({
          success: true,
          data: {
            type: breakIsComplete ? 'break' : 'break_incomplete',
            table_to_break: breakIsComplete ? tableToBreak : null,
            moves,
            unplaced,
            table_counts: tableCounts,
            breaking_order: breakingOrder,
            // Reports what the plan ACHIEVES, not what it set out to do.
            message: breakIsComplete
              ? `Break Table ${tableToBreak}, Move ${moves.length.toLocaleString()} Player${moves.length === 1 ? '' : 's'}`
              : `Cannot Break Table ${tableToBreak}: Only ${moves.length.toLocaleString()} Of ${playersToMove.length.toLocaleString()} Players Fit. Add A Table Or Balance Instead.`
          }
        });
      }

      // --- BALANCE (move from fullest to emptiest) ---
      const sorted = Object.entries(tableCounts || {}).sort((a, b) => b[1] - a[1]);
      const maxCount = sorted[0][1];
      const minCount = sorted[sorted.length - 1][1];

      if (maxCount - minCount >= 2) {
        const fromTable = parseInt(sorted[0][0]);
        const toTable = parseInt(sorted[sorted.length - 1][0]);

        // Pick unlocked player from fullest table
        const candidates = entries.filter(e =>
          e.table_number === fromTable && !e.metadata?.locked_seat
        );
        const playerToMove = candidates.length > 0
          ? securePick(candidates)
          : entries.find(e => e.table_number === fromTable);

        let resolvedToTable = toTable;
        if (playerToMove) {
          const balancedDests = Object.entries(tableCounts || {})
            .map(([tn, count]) => ({ tn: parseInt(tn, 10), count }))
            .filter((d) => d.tn !== fromTable && d.count < maxSeatsFor(d.tn) && d.count <= minCount + (keepApartGroups.length > 0 ? 1 : 0))
            .map((d) => ({
              table_number: d.tn,
              player_count: d.count,
              players: playersByTable.get(d.tn) || [],
            }));
          const plan = buildKeepApartAvoidancePlan(
            playerToMove.player_id || playerToMove.player_name,
            balancedDests.length > 0 ? balancedDests : [{ table_number: toTable, player_count: minCount, players: playersByTable.get(toTable) || [] }],
            keepApartGroups
          );
          resolvedToTable = plan.preferredTable ?? toTable;

          const occupied = entries
            .filter(e => e.table_number === resolvedToTable)
            .map(e => e.seat_number);
          const seat = findAvailableSeat(maxSeatsFor(resolvedToTable), occupied);

          if (seat) {
            moves.push({
              entry_id: playerToMove.id,
              player_name: playerToMove.player_name,
              from_table: fromTable,
              from_seat: playerToMove.seat_number,
              to_table: resolvedToTable,
              to_seat: seat,
              reason: 'balance',
              tda_reason: plan.tdaReason,
              ...(plan.avoidedConflicts ? { keep_apart_applied: true } : {}),
            });
          }
        }

        return res.status(200).json({
          success: true,
          data: {
            type: 'balance',
            moves,
            table_counts: tableCounts,
            breaking_order: breakingOrder,
            table_max: effectiveCap || minTableCapacity,
            redraw_alert: redrawAlert,
            message: moves.length > 0
              ? `Move ${moves[0].player_name} From Table ${fromTable} To Table ${resolvedToTable}`
              : 'No Valid Moves Found'
          }
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          type: 'none',
          moves: [],
          table_counts: tableCounts,
          breaking_order: breakingOrder,
          table_max: effectiveCap || minTableCapacity,
          redraw_alert: redrawAlert,
          message: 'Tables Are Balanced'
        }
      });

    } catch (err) {
      console.warn('Balance suggest error:', err);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
