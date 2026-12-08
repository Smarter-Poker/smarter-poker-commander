/**
 * Table Detail API (by table number)
 * GET /api/commander/tables/by-number?tableNumber=N - Get table with seats/players
 * Moved from [tableNumber].js to avoid slug conflict with [id].js
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardStaff } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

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
      // Support both PIN-only x-staff-session dealer tablets AND Bearer owner/staff sessions.
      const staff = await guardStaff(req, res);
      if (!staff) return;

      if (!staff.venue_id) {
        return res.status(403).json({ success: false, error: 'Staff Access Required' });
      }

      const { tableNumber } = req.query;
      const parsedTableNum = parseInt(tableNumber, 10);
      if (!Number.isInteger(parsedTableNum) || parsedTableNum < 1) {
        return res.status(400).json({ success: false, error: 'Valid Table Number Is Required' });
      }

      if (req.method === 'GET') {
        // Get table
        const { data: table, error: tableErr } = await getSupabase()
          .from('commander_tables')
          .select('*')
          .eq('venue_id', staff.venue_id)
          .eq('table_number', parsedTableNum)
          .maybeSingle();
        if (tableErr) throw tableErr;

        if (!table) return res.status(404).json({ success: false, error: 'Table Not Found' });

        // Get seats
        const { data: seats, error: seatsErr } = await getSupabase()
          .from('commander_table_seats')
          .select('*')
          .eq('venue_id', staff.venue_id)
          .eq('table_number', parsedTableNum)
          .order('seat_number');
        if (seatsErr) throw seatsErr;

        // If tournament mode, fetch tournament info
        let tournament = null;
        if (table.tournament_id) {
          const { data: t, error: tErr } = await getSupabase()
            .from('commander_tournaments')
            .select('id, name, status, tournament_type, variant, buyin_amount')
            .eq('id', table.tournament_id)
            .maybeSingle();
          if (tErr) console.warn('[tables/by-number] tournament lookup error:', tErr.message);
          tournament = t ? { ...t, game_type: t.variant || t.tournament_type || null } : null;
        }

        // If cash mode, fetch active game info (must-move status)
        let game = null;
        if (table.mode === 'cash') {
          const { data: g, error: gErr } = await getSupabase()
            .from('commander_games')
            .select('id, game_type, stakes, status, is_must_move, parent_game_id')
            .eq('table_id', table.id)
            .in('status', ['waiting', 'running'])
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (gErr) console.error('[tables/by-number] active game lookup failed:', gErr.message || gErr);
          game = g || null;
        }

        return res.status(200).json({
          success: true,
          data: {
            ...table,
            seats: seats || [],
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
