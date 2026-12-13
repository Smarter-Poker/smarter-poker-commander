/**
 * Table Detail API (by table number)
 * GET /api/commander/tables/by-number?tableNumber=N - Get table with seats/players
 * Moved from [tableNumber].js to avoid slug conflict with [id].js
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { LIVE_SEAT_STATUSES } from '../../../src/lib/commander/tournamentSeating';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  isTournamentTableRow,
  extractEntryVerificationFields,
  hydrateTableHouseRules,
} from '../../../src/lib/commander/tableTabletAuth';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tables/by-number');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    try {
      // Support PIN-only x-staff-session, owner sessions, AND table-locked paired tablet credentials.
      const supabase = getSupabase();
      const caller = await resolveTableTabletCaller(req, res, supabase);
      if (!caller.ok) return;

      if (!caller.venueId) {
        return res.status(403).json({ success: false, error: 'Staff Access Required' });
      }

      const { tableNumber } = req.query;
      const parsedTableNum = parseInt(tableNumber, 10);
      if (!Number.isInteger(parsedTableNum) || parsedTableNum < 1) {
        return res.status(400).json({ success: false, error: 'Valid Table Number Is Required' });
      }
      if (denyWrongDeviceTable(res, caller, parsedTableNum)) return;

      if (req.method === 'GET') {
        // Get table
        const { data: table, error: tableErr } = await supabase
          .from('commander_tables')
          .select('*')
          .eq('venue_id', caller.venueId)
          .eq('table_number', parsedTableNum)
          .maybeSingle();
        if (tableErr) throw tableErr;

        if (!table) return res.status(404).json({ success: false, error: 'Table Not Found' });

        const isTournamentTable = isTournamentTableRow(table);
        let seats = [];

        if (isTournamentTable && table.tournament_id) {
          // Tournament table: return live tournament entries with verification fields
          // instead of empty commander_table_seats rows.
          const { data: entries, error: entriesErr } = await supabase
            .from('commander_tournament_entries')
            .select('id, player_name, player_id, table_number, seat_number, current_chips, status, metadata, rebuy_count, addon_taken')
            .eq('tournament_id', table.tournament_id)
            .eq('table_number', parsedTableNum)
            .in('status', LIVE_SEAT_STATUSES)
            .order('seat_number', { ascending: true });
          if (entriesErr) throw entriesErr;

          seats = (entries || []).map((e) => ({
            id: e.id,
            table_number: e.table_number,
            seat_number: e.seat_number,
            player_name: e.player_name,
            current_chips: e.current_chips,
            rebuy_count: e.rebuy_count || 0,
            addon_taken: Boolean(e.addon_taken),
            tournament_id: table.tournament_id,
            is_tournament_player: true,
            ...extractEntryVerificationFields(e),
          }));
        } else if (!isTournamentTable) {
          // Cash table: get physical table seats (explicit safe column list)
          const { data: cashSeats, error: seatsErr } = await supabase
            .from('commander_table_seats')
            .select('venue_id, table_number, seat_number, status, player_name, member_id, seated_at, away_status, away_since, missed_blinds')
            .eq('venue_id', caller.venueId)
            .eq('table_number', parsedTableNum)
            .order('seat_number');
          if (seatsErr) throw seatsErr;
          seats = cashSeats || [];
        }

        if (caller.access === 'device') {
          seats = seats.map((seat) => {
            const {
              member_id: _mid,
              member_number: _mnum,
              time_balance_minutes: _tbal,
              verified_by: _vb,
              ...safeSeat
            } = seat || {};
            return safeSeat;
          });
        }

        // Hydrate saved per-table house rules from commander_venue_settings
        const hydratedHouseRules = await hydrateTableHouseRules(
          supabase,
          caller.venueId,
          parsedTableNum,
          table.house_rules
        );

        // If tournament mode, fetch tournament info
        let tournament = null;
        if (table.tournament_id) {
          const { data: t, error: tErr } = await supabase
            .from('commander_tournaments')
            .select('id, name, status, tournament_type, variant, buyin_amount')
            .eq('id', table.tournament_id)
            .maybeSingle();
          if (tErr) console.warn('[tables/by-number] tournament lookup error:', tErr.message);
          tournament = t ? { ...t, game_type: t.variant || t.tournament_type || null } : null;
        }

        // If cash mode, fetch active game info (must-move status)
        let game = null;
        if (!isTournamentTable && table.mode === 'cash') {
          const { data: g, error: gErr } = await supabase
            .from('commander_games')
            .select('id, game_type, stakes, status, is_must_move, parent_game_id')
            .eq('table_id', table.id)
            .eq('venue_id', table.venue_id)
            .in('status', ['waiting', 'running', 'breaking'])
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (gErr) return res.status(503).json({ success: false, error: 'Could Not Verify The Active Cash Game. Refresh The Table.' });
          game = g || null;
        }

        return res.status(200).json({
          success: true,
          data: {
            ...table,
            house_rules: hydratedHouseRules,
            seats,
            tournament: tournament || null,
            game: game || null
          }
        });
      }

      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    } catch (err) {
      console.warn('Table detail error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
