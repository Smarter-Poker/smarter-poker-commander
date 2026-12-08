/**
 * Join League API
 * POST /api/commander/leagues/[id]/join
 * Per API_REFERENCE.md
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../src/lib/commander/auth';
import { isUniqueViolation } from '../../../../src/lib/commander/dbErrors';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('leagues/[id]/join');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: USER - players join leagues via Bearer JWT or cookie session (guardUser)
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' }
      });
    }

    const { id } = req.query;

    // Authenticate user (supports both Bearer token and cookie session)
    const user = await guardUser(req, res);
    if (!user) return;

    try {
      // Check if league exists
      const { data: league, error: leagueError } = await getSupabase()
        .from('commander_leagues')
        .select('id, status')
        .eq('id', id)
        .maybeSingle();

      if (leagueError || !league) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'League Not Found' }
        });
      }

      if (['completed', 'cancelled', 'closed'].includes(league.status)) {
        return res.status(400).json({
          success: false,
          error: { code: 'LEAGUE_CLOSED', message: 'This League Is Closed To New Entries' }
        });
      }

      // Check if already joined
      const { data: existing, error: existingErr } = await getSupabase()
        .from('commander_league_standings')
        .select('id')
        .eq('league_id', id)
        .eq('player_id', user.id)
        .maybeSingle();

      if (existingErr) throw existingErr;

      if (existing) {
        return res.status(400).json({
          success: false,
          error: { code: 'ALREADY_JOINED', message: 'Already A Member Of This League' }
        });
      }

      // Join the league
      const { data: standing, error: joinError } = await getSupabase()
        .from('commander_league_standings')
        .insert({
          league_id: id,
          player_id: user.id,
          points: 0,
          events_played: 0,
          cashes: 0,
          wins: 0,
          earnings: 0
        })
        .select()
        .maybeSingle();

      if (joinError) {
        if (isUniqueViolation(joinError)) {
          return res.status(409).json({
            success: false,
            error: { code: 'ALREADY_JOINED', message: 'Already A Member Of This League' }
          });
        }
        console.warn('Join error:', joinError);
        throw joinError;
      }

      return res.status(200).json({
        success: true,
        data: { standing }
      });

    } catch (error) {
      if (isUniqueViolation(error)) {
        return res.status(409).json({
          success: false,
          error: { code: 'ALREADY_JOINED', message: 'Already A Member Of This League' }
        });
      }
      console.warn('Join league error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Join League' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
