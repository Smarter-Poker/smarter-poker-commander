// @ts-check
/**
 * Table Balance & Must-Move Advisor API
 * GET /api/commander/tables/balance-advisor?mode=cash|tournament&tournament_id=<uuid>
 *
 * Returns algorithmic cash must-move & tournament table-balance recommendations
 * naming the exact donor table/seat and destination table/seat.
 *
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { computeTableBalancePlan } from '../../../src/lib/commander/tableBalanceAdvisor';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/balance-advisor');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const requestedVenueId = req.query?.venue_id ?? staff.venue_id;
    const venueId = Number(requestedVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const mode = String(req.query?.mode || (req.query?.tournament_id ? 'tournament' : 'cash')).trim().toLowerCase();
    const tournamentId = typeof req.query?.tournament_id === 'string' ? req.query.tournament_id.trim() : '';
    if (tournamentId && !UUID_RE.test(tournamentId)) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_TOURNAMENT_ID', message: 'Valid Tournament UUID Is Required' },
      });
    }
    const supabase = getSupabase();

    if (mode === 'tournament') {
      if (!tournamentId) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Is Required For Tournament Balance Mode' },
        });
      }
      if (!UUID_RE.test(tournamentId)) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_TOURNAMENT_ID', message: 'Valid Tournament UUID Is Required' },
        });
      }

      const { data: tournament, error: tErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, status')
        .eq('id', tournamentId)
        .maybeSingle();

      if (tErr) {
        console.error('[tables/balance-advisor] Tournament lookup error:', tErr.message || tErr);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Tournament' },
        });
      }
      if (!tournament) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

      const [tablesRes, entriesRes] = await Promise.all([
        supabase
          .from('commander_tables')
          .select('id, table_number, table_name, max_seats, status')
          .eq('venue_id', venueId)
          .eq('tournament_id', tournamentId)
          .limit(200),
        readAllPages(
          () => supabase
            .from('commander_tournament_entries')
            .select('id, player_id, player_name, table_number, seat_number, status')
            .eq('tournament_id', tournamentId)
            .in('status', ['seated', 'active', 'registered']),
          { maxRows: 50000 }
        ).then((r) => ({ data: r.rows, error: null }), (error) => ({ data: null, error })),
      ]);

      if (tablesRes.error || entriesRes.error) {
        console.error('[tables/balance-advisor] Tournament queries failed:', tablesRes.error?.message, entriesRes.error?.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Tournament Seating' },
        });
      }

      const plan = computeTableBalancePlan({
        mode: 'tournament',
        tables: tablesRes.data || [],
        entries: entriesRes.data || [],
      });

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournamentId,
          tournament_name: tournament.name,
          ...plan,
        },
      });
    }

    // Cash game balance / must-move mode
    const [tablesRes, gamesRes, seatsRes] = await Promise.all([
      supabase
        .from('commander_tables')
        .select('id, table_number, table_name, max_seats, status, game_type, stakes')
        .eq('venue_id', venueId)
        .limit(200),
      supabase
        .from('commander_games')
        .select('id, table_id, game_type, stakes, status, current_players, max_players, is_must_move, must_move_to, parent_game_id')
        .eq('venue_id', venueId)
        .in('status', ['running', 'waiting'])
        .limit(200),
      supabase
        .from('commander_table_seats')
        .select('table_number, seat_number, player_name, status, seated_at')
        .eq('venue_id', venueId)
        .in('status', ['occupied', 'seated', 'active'])
        .limit(1000),
    ]);

    if (tablesRes.error || gamesRes.error || seatsRes.error) {
      console.error(
        '[tables/balance-advisor] Cash queries failed:',
        tablesRes.error?.message,
        gamesRes.error?.message,
        seatsRes.error?.message
      );
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Live Cash Floor State' },
      });
    }

    const plan = computeTableBalancePlan({
      mode: 'cash',
      tables: tablesRes.data || [],
      games: gamesRes.data || [],
      seats: seatsRes.data || [],
    });

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        ...plan,
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[tables/balance-advisor] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
