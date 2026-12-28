/**
 * Automated TDA Minimum-Move Table-Break & Positional Seat-Balance Execution API (#21)
 * POST /api/commander/tournaments/[id]/auto-balance-execute
 *
 * Supports:
 *  - `mode: 'preview'` -> Returns TDA Rule 11 positional balance / minimum-move break plan without DB writes
 *  - `mode: 'execute'` -> Atomically updates `commander_tournament_entries` (`table_number`, `seat_number`),
 *    releases broken table when emptied, queues Star TSP100III thermal seat-move print jobs into
 *    `commander_print_jobs` when `auto_print !== false`, and calls `broadcastTableSync` & `notifySeatTables`!
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { LIVE_SEAT_STATUSES } from '../../../../src/lib/commander/tournamentSeating';
import { executeSeatMoves } from '../../../../src/lib/commander/executeSeatMoves';
import { enqueueSeatChangeReceipts } from '../../../../src/lib/commander/printQueue';
import { issueTournamentTicket } from '../../../../src/lib/commander/tournamentTicketToken';
import { createSeatSlipReference } from '../../../../src/lib/commander/seatSlipReference';
import { broadcastTableSync } from '../../../../src/lib/commander/tableTabletAuth';
import { notifySeatTables, tablesOfMoves } from '../../../../src/lib/commander/seatTableSync';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { computeTdaTableBalancePlan } from '../../../../src/lib/commander/tdaTableBalanceEngine';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../src/lib/commander/serviceRequestReroute';

export const TDA_BALANCE_DIRECTOR_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'td'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/auto-balance-execute');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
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
    if (denyUnlessRole(res, staff, TDA_BALANCE_DIRECTOR_ROLES, 'TDA Automated Table Balance')) return;

    const tournamentId = String(req.query?.id || '').trim();
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const mode = String(body.mode || 'preview').trim().toLowerCase();
    if (mode !== 'preview' && mode !== 'execute') {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_MODE', message: "mode Must Be 'preview' Or 'execute'" },
      });
    }

    const sb = getSupabase();
    const { data: tournament, error: tErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, buyin_amount, status, settings')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const [{ rows: entries }, tablesRes] = await Promise.all([
      readAllPages(
        () => sb
          .from('commander_tournament_entries')
          .select('id, player_id, player_name, table_number, seat_number, status, current_chips, metadata')
          .eq('tournament_id', tournamentId)
          .in('status', LIVE_SEAT_STATUSES),
        { maxRows: 50000 },
      ),
      sb
        .from('commander_tables')
        .select('id, table_number, max_seats, status, mode, tournament_id')
        .eq('venue_id', tournament.venue_id)
        .limit(200),
    ]);

    if (tablesRes.error) throw tablesRes.error;

    const settings = tournament.settings && typeof tournament.settings === 'object' ? tournament.settings : {};
    const activeTableNums = new Set((entries || []).map((e) => Number(e.table_number)).filter((n) => n > 0));
    const relevantTables = (tablesRes.data || []).filter(
      (t) => t && (String(t.tournament_id) === String(tournamentId) || activeTableNums.has(Number(t.table_number))),
    );

    const plan = computeTdaTableBalancePlan({
      tables: relevantTables,
      entries: entries || [],
      maxSeatsDefault: 9,
      tableMax: settings.table_max ?? body.table_max ?? null,
      breakOrder: Array.isArray(settings.break_order) ? settings.break_order : [],
      protectedTables: Array.isArray(settings.protected_tables) ? settings.protected_tables : [],
      buttonByTable: body.button_by_table || settings.button_by_table || {},
      upcomingBbByTable: body.upcoming_bb_by_table || settings.upcoming_bb_by_table || {},
      forceBreakTable: body.force_break_table ?? null,
      seed: body.seed || `${tournamentId}:${entries?.length || 0}`,
    });

    if (mode === 'preview' || plan.moves.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          mode,
          executed: 0,
          plan,
          moves: plan.moves,
          print_job_id: null,
        },
      });
    }

    // EXECUTE MODE
    const entryById = new Map((entries || []).map((e) => [String(e.id), e]));
    const timestamp = new Date().toISOString();
    const actorName = staff.display_name || staff.name || 'Tournament Director';

    const movePlan = plan.moves
      .map((m) => {
        const entry = entryById.get(String(m.entry_id));
        if (!entry) return null;
        return {
          entry,
          table: Number(m.to_table),
          seat: Number(m.to_seat),
          metadata: {
            move_reason: m.reason,
            tda_rule: m.tda_rule,
            dest_upcoming_bb_seat: m.dest_upcoming_bb_seat,
          },
        };
      })
      .filter(Boolean);

    const outcome = await executeSeatMoves(sb, {
      tournamentId,
      plan: movePlan,
      actor: actorName,
      at: timestamp,
      action: plan.type === 'table_break' ? 'TDA Table Break' : 'TDA Positional Balance',
    });

    const moved = outcome.moved || [];
    const errors = outcome.errors || [];

    // Release broken table if complete table_break succeeded with 0 errors
    let tableReleased = null;
    if (plan.type === 'table_break' && plan.break_table != null && errors.length === 0) {
      const { data: remaining, error: remErr } = await sb
        .from('commander_tournament_entries')
        .select('id')
        .eq('tournament_id', tournamentId)
        .eq('table_number', plan.break_table)
        .in('status', LIVE_SEAT_STATUSES)
        .limit(1);
      if (remErr) console.warn('[tournaments/auto-balance-execute] remaining seats check warning:', remErr.message);

      if (!remErr && (!remaining || remaining.length === 0)) {
        const { data: releasedRows, error: relErr } = await sb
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
          .eq('table_number', plan.break_table)
          .select('id');
        if (relErr) console.warn('[tournaments/auto-balance-execute] release table warning:', relErr.message);
        if (Array.isArray(releasedRows) && releasedRows.length > 0) {
          tableReleased = plan.break_table;
        }
      }
    }

    // Queue Star TSP100III thermal seat-move print jobs into commander_print_jobs when auto_print !== false
    let printJobId = null;
    let receipts = [];
    if (moved.length > 0 && body.auto_print !== false) {
      const [venueRes, settingsRes] = await Promise.all([
        sb.from('poker_venues').select('name, city, state, logo_url').eq('id', tournament.venue_id).maybeSingle(),
        sb.from('commander_venue_settings').select('club_logo_url').eq('venue_id', tournament.venue_id).maybeSingle(),
      ]);
      const venueName = venueRes?.data?.name || 'Smarter Poker';
      const venueCity = venueRes?.data?.city || null;
      const venueState = venueRes?.data?.state || null;
      const venueLogoUrl = settingsRes?.data?.club_logo_url || venueRes?.data?.logo_url || null;

      receipts = moved.map((m) => {
        const srcEntry = entryById.get(String(m.entry_id));
        const toTable = m.to_table ?? m.table_number;
        const toSeat = m.to_seat ?? m.seat_number;
        return {
          tournament_name: tournament.name,
          venue_name: venueName,
          venue_city: venueCity,
          venue_state: venueState,
          venue_logo_url: venueLogoUrl,
          buyin_amount: tournament.buyin_amount,
          player_name: m.player_name || srcEntry?.player_name || 'Player',
          from_table: m.from_table ?? srcEntry?.table_number ?? null,
          from_seat: m.from_seat ?? srcEntry?.seat_number ?? null,
          to_table: toTable,
          to_seat: toSeat,
          chips: srcEntry?.current_chips ?? null,
          timestamp,
          printer_model: 'Star TSP100III',
          seat_ticket: issueTournamentTicket({
            venueId: tournament.venue_id,
            tournamentId,
            entryId: m.entry_id,
          }),
          seat_slip_reference: createSeatSlipReference({
            venueId: tournament.venue_id,
            tournamentId,
            entryId: m.entry_id,
            toTable,
            toSeat,
            movedAt: timestamp,
          }),
        };
      });

      const job = await enqueueSeatChangeReceipts(sb, {
        venueId: tournament.venue_id,
        tournamentId,
        receipts,
        brokenTable: tableReleased,
        source: 'tda_auto_balance',
        createdBy: staff.id || null,
      });
      printJobId = job?.id || null;
    }

    if (moved.length > 0 || (outcome.unseated && outcome.unseated.length > 0)) {
      await rerouteOpenServiceRequestsOnSeatMove(sb, {
        venueId: tournament.venue_id,
        moves: [
          ...moved.map((m) => {
            const srcEntry = entryById.get(String(m.entry_id));
            return {
              fromTableNumber: m.from_table ?? srcEntry?.table_number ?? null,
              fromSeatNumber: m.from_seat ?? srcEntry?.seat_number ?? null,
              toTableNumber: m.to_table ?? m.table_number ?? null,
              toSeatNumber: m.to_seat ?? m.seat_number ?? null,
              playerId: srcEntry?.player_id || null,
              playerName: m.player_name || srcEntry?.player_name || null,
            };
          }),
          ...(outcome.unseated || []).map((u) => {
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
        reason: plan.type === 'table_break' ? 'tda_table_break' : 'tda_positional_balance',
      });
    }

    // Broadcast real-time table sync to every affected table tablet & tournament display
    const affectedTables = [
      ...new Set(
        [...tablesOfMoves(moved), tableReleased, ...plan.moves.flatMap((m) => [m.from_table, m.to_table])]
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ];

    for (const tableNumber of affectedTables) {
      broadcastTableSync({
        venueId: tournament.venue_id,
        tableNumber,
        reason: plan.type === 'table_break' ? 'tda_table_break' : 'tda_positional_balance',
        event_type: 'tournament_seat_move',
      });
    }
    notifySeatTables({
      venueId: tournament.venue_id,
      tournamentId,
      tables: affectedTables,
      reason: plan.type === 'table_break' ? 'tda_table_break' : 'tda_positional_balance',
    });

    return res.status(200).json({
      success: errors.length === 0,
      data: {
        mode: 'execute',
        plan_type: plan.type,
        executed: moved.length,
        failed: errors.length,
        table_released: tableReleased,
        moves: moved,
        receipts,
        print_job_id: printJobId,
        ...(errors.length > 0 ? { errors } : {}),
        plan,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[tournaments/auto-balance-execute] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
