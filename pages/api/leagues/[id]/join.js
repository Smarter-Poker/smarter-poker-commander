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
import { leagueHomeVenue } from '../../../../src/lib/commander/leagueOps';
import { parseLeagueConfig, resolvePlayerAlias } from '../../../../src/lib/commander/leagueConfig';
import { syncLeagueWithFinishedEvents } from '../../../../src/lib/commander/leagueStandings';
import { isPublicLeague } from '../active';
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
        .select('id, name, status, venue_id, venues, scoring_system, season_start, season_end, start_date, end_date')
        .eq('id', id)
        .maybeSingle();

      if (leagueError || !league || !isPublicLeague(league)) {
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

      const cfg = parseLeagueConfig(league.scoring_system);
      // The same identity the event engine scores under (merges included).
      const myKey = resolvePlayerAlias(`p:${user.id}`, cfg.player_aliases);
      const displayName = user.user_metadata?.display_name || user.user_metadata?.full_name || null;

      // "Joined" means on the roster. A player who already has points (they
      // played before joining) is NOT joined yet, and must still be able to
      // join, or an opt-in league never scores them.
      const [{ data: member, error: memberErr }, { data: existing, error: existingErr }] = await Promise.all([
        getSupabase().from('commander_league_memberships').select('id, enrolled').eq('league_id', id).eq('player_key', myKey).maybeSingle(),
        getSupabase().from('commander_league_standings').select('id').eq('league_id', id).eq('player_key', myKey).maybeSingle(),
      ]);
      if (memberErr) throw memberErr;
      if (existingErr) throw existingErr;
      if (member?.enrolled) {
        return res.status(409).json({
          success: false,
          error: { code: 'ALREADY_JOINED', message: 'Already A Member Of This League' }
        });
      }

      // Joining in the app enrolls the player on the league roster, which is
      // what an opt-in league scores (dues, if any, are taken at the cage).
      const { error: rosterErr } = await getSupabase()
        .from('commander_league_memberships')
        .upsert({
          league_id: id,
          venue_id: leagueHomeVenue(league),
          player_key: myKey,
          player_id: user.id,
          player_name: displayName,
          enrolled: true,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'league_id,player_key' });
      if (rosterErr) throw rosterErr;

      // A standings row so the league shows under My Leagues straight away.
      let standing = null;
      if (!existing) {
        const { data: inserted, error: joinError } = await getSupabase()
          .from('commander_league_standings')
          .insert({
            league_id: id,
            player_id: user.id,
            player_key: myKey,
            player_name: displayName,
            points: 0,
            events_played: 0,
            cashes: 0,
            wins: 0,
            earnings: 0
          })
          .select()
          .maybeSingle();
        if (joinError && !isUniqueViolation(joinError)) throw joinError;
        standing = inserted || null;
      }

      // Opt-in and paid leagues score members only: re-score the season so
      // this player's finishes from before they joined count now.
      if (cfg.enrollment_mode && cfg.enrollment_mode !== 'auto') {
        try {
          await syncLeagueWithFinishedEvents(getSupabase(), league, { forceRecompute: true });
        } catch (syncErr) {
          console.error('[leagues/join] re-score after join failed', syncErr?.message || syncErr);
        }
      }

      return res.status(200).json({
        success: true,
        data: { standing, joined: true }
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
