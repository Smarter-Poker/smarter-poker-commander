/**
 * Commander Games at Venue API - GET /api/commander/games/venue/:venueId [Public]
 * Get all games at a specific venue
 * Reference: API_REFERENCE.md - Games section
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('games/venue/[venueId]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF on EVERY method, reads included.
// 2026-08-20 audit fix: the file header claimed "[Public]" but this returns the
// venue's full live game and table state. It used guardWriteStaff, which returns
// `true` for GET without verifying anything, so any venue's floor was readable
// by venue id.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    const { venueId } = req.query;

    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' }
      });
    }

    if (denyCrossVenue(res, _authResult, { venue_id: venueId }, 'Venue Games')) return;

    try {
      // Get games - try with joins first, fallback to simple query
      let games = [];
      try {
        const result = await getSupabase()
          .from('commander_games')
          .select(`
            *,
            commander_tables!commander_games_table_id_fkey (
              id,
              table_number,
              table_name,
              max_seats
            )
          `)
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'running', 'breaking'])
          .order('created_at', { ascending: false });

        if (result.error) throw result.error;
        games = result.data || [];
      } catch {
        // Fallback: simple query without FK joins
        const { data: fallbackData, error: fallbackErr } = await getSupabase()
          .from('commander_games')
          .select('*')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'running', 'breaking'])
          .order('created_at', { ascending: false });
        if (fallbackErr) {
          console.warn('Commander venue games fallback query error:', fallbackErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Games' }
          });
        }
        games = fallbackData || [];
      }

      // Get all tables at venue
      const { data: tables, error: tablesError } = await getSupabase()
        .from('commander_tables')
        .select('*')
        .eq('venue_id', venueId)
        .order('table_number', { ascending: true })

      if (tablesError) {
        console.warn('Commander venue tables query error:', tablesError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Tables' }
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          games: games || [],
          tables: tables || []
        }
      });
    } catch (error) {
      console.warn('Commander venue games API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
