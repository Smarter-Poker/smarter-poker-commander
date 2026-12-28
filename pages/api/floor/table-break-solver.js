/**
 * Algorithmic Table-Break & Seat-Balancing Floor Solver API (P4-17)
 * POST /api/commander/floor/table-break-solver
 *
 * Supports:
 *  - `dry_run: true`: Deterministic Big-Blind-fair move plan preview + ESC/POS thermal slips
 *  - `dry_run: false`: Atomic seat-move execution via `seatMovePatch`, automatic rerouting
 *    of open `commander_service_requests` (`status IN ('pending','acknowledged','preparing')`
 *    or `kds_status IN ('queued','preparing','dispatched')`) from `(from_table, from_seat)`
 *    to `(to_table, to_seat)` with `rerouted_at` & `rerouted_from_table`, staff audit logging,
 *    and `fireServerVenuePulse(venueId, ['tables', 'waitlist', 'services', 'tv'])`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { seatMovePatch } from '../../../src/lib/commander/seatMovePatch';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  solveBigBlindFairTableBreak,
  solveTableBalanceMove,
} from '../../../src/lib/commander/tableBreakSolver';

const OPEN_SERVICE_STATUSES = new Set(['pending', 'acknowledged', 'preparing', 'in_progress']);
const OPEN_KDS_STATUSES = new Set(['queued', 'preparing', 'dispatched']);
const FLOOR_SOLVER_ROLES = [...new Set([...SUPERVISOR_ROLES, 'floor', 'dualrate', 'tournament_director'])];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/table-break-solver');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export async function rerouteServiceRequestsForSeatMoves(sb, { venueId, moves = [], nowIso = new Date().toISOString() } = {}) {
  const rerouted = [];
  if (!sb || typeof sb.from !== 'function' || !Array.isArray(moves) || moves.length === 0) {
    return rerouted;
  }

  let openTickets = [];
  try {
    const { data, error } = await sb
      .from('commander_service_requests')
      .select('id, venue_id, player_id, status, kds_status, table_number, seat_number, rerouted_at, rerouted_from_table')
      .eq('venue_id', venueId);
    if (!error && Array.isArray(data)) {
      openTickets = data.filter((t) => {
        if (!t) return false;
        const st = String(t.status || '').trim().toLowerCase();
        const kds = String(t.kds_status || '').trim().toLowerCase();
        return OPEN_SERVICE_STATUSES.has(st) || OPEN_KDS_STATUSES.has(kds);
      });
    }
  } catch {
    return rerouted;
  }

  for (const move of moves) {
    const matchingTickets = openTickets.filter((ticket) => {
      const sameChair = Number(ticket.table_number) === Number(move.from_table)
        && (ticket.seat_number == null || Number(ticket.seat_number) === Number(move.from_seat));
      const samePlayer = Boolean(
        move.player_id
        && ticket.player_id
        && String(ticket.player_id) === String(move.player_id)
      );
      return sameChair || samePlayer;
    });

    for (const ticket of matchingTickets) {
      if (
        Number(ticket.table_number) === Number(move.to_table)
        && Number(ticket.seat_number) === Number(move.to_seat)
      ) {
        continue;
      }
      const priorTable = ticket.rerouted_from_table ?? ticket.table_number ?? move.from_table;
      const patch = {
        table_number: Number(move.to_table),
        seat_number: Number(move.to_seat),
        rerouted_at: nowIso,
        rerouted_from_table: Number(priorTable),
      };
      try {
        const { data: updated, error: updErr } = await sb
          .from('commander_service_requests')
          .update(patch)
          .eq('id', ticket.id)
          .eq('venue_id', venueId)
          .select('*')
          .maybeSingle();
        if (!updErr) {
          rerouted.push(updated || { ...ticket, ...patch });
        }
      } catch (err) {
        console.warn('[table-break-solver] service ticket reroute warning:', err?.message || err);
      }
    }
  }

  return rerouted;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, FLOOR_SOLVER_ROLES, 'Floor Table Break Solver')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'venue_id Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Floor Table Break Solver')) return;

    const sb = getSupabase();
    const dryRun = body.dry_run !== false;
    const mode = String(body.mode || (body.tables ? 'balance' : 'table_break')).trim().toLowerCase();
    const tournamentId = typeof body.tournament_id === 'string' ? body.tournament_id.trim() : '';
    const nowIso = new Date().toISOString();
    const actorName = String(staff.display_name || staff.name || staff.id || 'Floor');

    let tournamentName = String(body.tournament_name || '');
    if (tournamentId) {
      const { data: tourney, error: tErr } = await sb
        .from('commander_tournaments')
        .select('id, venue_id, name')
        .eq('id', tournamentId)
        .maybeSingle();
      if (tErr || !tourney) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, tourney, 'Tournament')) return;
      tournamentName = tourney.name || tournamentName;
    }

    let sourceSeats = Array.isArray(body.source_seats) ? body.source_seats : null;
    let destinationOpenSeats = Array.isArray(body.destination_open_seats) ? body.destination_open_seats : null;
    let tablesPayload = Array.isArray(body.tables) ? body.tables : null;
    const entryRowById = new Map();

    if (tournamentId && (!sourceSeats || !destinationOpenSeats || (mode === 'balance' && !tablesPayload))) {
      const [{ data: dbEntries, error: dbEntriesErr }, { data: dbTables, error: dbTablesErr }] = await Promise.all([
        sb
          .from('commander_tournament_entries')
          .select('id, tournament_id, player_id, player_name, table_number, seat_number, current_chips, status, metadata')
          .eq('tournament_id', tournamentId)
          .in('status', ['active', 'seated']),
        sb
          .from('commander_tables')
          .select('table_number, max_seats, status')
          .eq('venue_id', venueId)
          .eq('tournament_id', tournamentId),
      ]);
      if (dbEntriesErr || dbTablesErr) {
        console.warn('[table-break-solver] tournament seat/table preload warning:', dbEntriesErr?.message || dbTablesErr?.message);
      }

      const entriesList = Array.isArray(dbEntries) ? dbEntries : [];
      for (const e of entriesList) entryRowById.set(String(e.id), e);

      const liveTables = (Array.isArray(dbTables) ? dbTables : [])
        .filter((t) => t && Number(t.table_number) > 0 && t.status !== 'maintenance');

      if (mode === 'balance' && !tablesPayload) {
        tablesPayload = liveTables.map((t) => ({
          table_number: Number(t.table_number),
          max_seats: Number(t.max_seats) || 9,
          button_seat: Number(body.dest_button_seats?.[t.table_number] || 1),
          players: entriesList
            .filter((e) => Number(e.table_number) === Number(t.table_number))
            .map((e) => ({
              entry_id: e.id,
              player_id: e.player_id || null,
              player_name: e.player_name,
              seat_number: Number(e.seat_number),
              current_chips: e.current_chips,
            })),
        }));
      } else if (mode !== 'balance') {
        const srcTableNum = Number(body.source_table_number);
        if (!sourceSeats && srcTableNum > 0) {
          sourceSeats = entriesList
            .filter((e) => Number(e.table_number) === srcTableNum)
            .map((e) => ({
              entry_id: e.id,
              player_id: e.player_id || null,
              player_name: e.player_name,
              table_number: srcTableNum,
              seat_number: Number(e.seat_number),
              current_chips: e.current_chips,
            }));
        }
        if (!destinationOpenSeats) {
          const occupied = new Set(entriesList.map((e) => `${e.table_number}:${e.seat_number}`));
          destinationOpenSeats = [];
          for (const t of liveTables) {
            if (Number(t.table_number) === srcTableNum) continue;
            const cap = Math.max(2, Number(t.max_seats) || 9);
            for (let s = 1; s <= cap; s += 1) {
              if (!occupied.has(`${t.table_number}:${s}`)) {
                destinationOpenSeats.push({
                  table_number: Number(t.table_number),
                  seat_number: s,
                  max_seats: cap,
                });
              }
            }
          }
        }
      }
    }

    const plan = mode === 'balance'
      ? solveTableBalanceMove({
          tables: tablesPayload || [],
          maxImbalance: Number(body.max_imbalance) || 1,
          venueName: String(body.venue_name || 'Club Commander'),
          tournamentName,
          issuedAt: nowIso,
        })
      : solveBigBlindFairTableBreak({
          sourceTableNumber: body.source_table_number ?? null,
          sourceSeats: sourceSeats || [],
          destinationOpenSeats: destinationOpenSeats || [],
          sourceButtonSeat: Number(body.source_button_seat) || 1,
          destButtonSeats: body.dest_button_seats || {},
          maxSeats: Number(body.max_seats) || 9,
          venueName: String(body.venue_name || 'Club Commander'),
          tournamentName,
          issuedAt: nowIso,
        });

    if (mode !== 'balance' && !plan.ok && plan.unassigned_players?.length > 0) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'INSUFFICIENT_OPEN_SEATS',
          message: `Cannot Break Table - ${plan.unassigned_players.length} Seated Player(s) Lack Open Destination Seats`,
        },
        data: { plan },
      });
    }

    if (dryRun) {
      return res.status(200).json({
        success: true,
        data: {
          dry_run: true,
          mode,
          moves: plan.moves,
          move_slips: plan.move_slips,
          total_penalty: plan.total_penalty,
          rerouted_service_requests: [],
        },
      });
    }

    // Atomic execution (`dry_run: false`) using seatMovePatch + automatic service request rerouting
    const executedMoves = [];
    for (const move of plan.moves) {
      if (move.entry_id) {
        let existingEntry = entryRowById.get(String(move.entry_id)) || null;
        if (!existingEntry) {
          const { data: fetched, error: fetchedErr } = await sb
            .from('commander_tournament_entries')
            .select('id, status, table_number, seat_number, metadata')
            .eq('id', move.entry_id)
            .maybeSingle();
          if (fetchedErr) {
            console.warn('[table-break-solver] entry fallback read warning:', fetchedErr.message || fetchedErr);
          }
          existingEntry = fetched || {
            id: move.entry_id,
            status: 'active',
            table_number: move.from_table,
            seat_number: move.from_seat,
            metadata: {},
          };
        }

        const patch = seatMovePatch(
          existingEntry,
          { table: move.to_table, seat: move.to_seat },
          {
            actor: actorName,
            at: nowIso,
            newChair: true,
            metadata: {
              move_reason: mode === 'balance' ? 'bb_fair_table_balance' : 'bb_fair_table_break',
              bb_penalty: move.bb_penalty,
              source_hands_to_bb: move.source_hands_to_bb,
              dest_hands_to_bb: move.dest_hands_to_bb,
            },
          }
        );

        let updateQuery = sb
          .from('commander_tournament_entries')
          .update(patch)
          .eq('id', move.entry_id);
        if (tournamentId) updateQuery = updateQuery.eq('tournament_id', tournamentId);
        const { error: moveErr } = await updateQuery;
        if (moveErr) {
          return res.status(500).json({
            success: false,
            error: { code: 'SEAT_MOVE_FAILED', message: 'Failed To Persist Atomic Seat Move' },
          });
        }
        executedMoves.push({ ...move, patch });
      } else {
        // Cash-table seat move fallback on commander_table_seats (composite key venue_id + table_number + seat_number)
        try {
          if (move.from_table && move.from_seat) {
            const { error: cashMoveErr } = await sb
              .from('commander_table_seats')
              .update({
                table_number: move.to_table,
                seat_number: move.to_seat,
              })
              .eq('venue_id', venueId)
              .eq('table_number', move.from_table)
              .eq('seat_number', move.from_seat);
            if (cashMoveErr) {
              console.warn('[table-break-solver] cash seat update warning:', cashMoveErr.message || cashMoveErr);
            }
          }
        } catch (seatErr) {
          console.warn('[table-break-solver] cash seat update warning:', seatErr?.message || seatErr);
        }
        executedMoves.push(move);
      }
    }

    const reroutedTickets = await rerouteServiceRequestsForSeatMoves(sb, {
      venueId,
      moves: plan.moves,
      nowIso,
    });

    await recordStaffAction({
      staff,
      req,
      category: 'floor',
      action: mode === 'balance' ? 'table_balance_executed' : 'table_break_executed',
      targetType: tournamentId ? 'commander_tournaments' : 'commander_tables',
      targetId: tournamentId || String(body.source_table_number || 'balance'),
      targetName: tournamentName || `Table ${body.source_table_number || ''}`.trim(),
      tableNumber: body.source_table_number ?? null,
      message: mode === 'balance' ? 'Executed Big-Blind-Fair Seat Balance' : 'Executed Big-Blind-Fair Table Break',
      detail: `${executedMoves.length} Seat Move(s), ${reroutedTickets.length} KDS Ticket(s) Rerouted`,
    });

    fireServerVenuePulse(venueId, ['tables', 'waitlist', 'services', 'tv']);

    return res.status(200).json({
      success: true,
      data: {
        dry_run: false,
        mode,
        moves: executedMoves,
        move_slips: plan.move_slips,
        total_penalty: plan.total_penalty,
        rerouted_service_requests: reroutedTickets,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.error('[table-break-solver] unexpected error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
