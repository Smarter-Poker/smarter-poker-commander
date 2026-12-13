/**
 * League Standings API
 * GET /api/commander/leagues/[id]/standings
 * Per API_REFERENCE.md
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { syncLeagueWithFinishedEvents, sortStandingsByTiebreakers } from '../../../../src/lib/commander/leagueStandings';
import {
  parseLeagueConfig,
  getScoringLabel,
  computeChampionshipStack,
  isPlayerQualifiedForChampionship,
} from '../../../../src/lib/commander/leagueConfig';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('leagues/[id]/standings');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF on EVERY method, reads included.
// 2026-08-20 audit fix: this route is GET-only and used guardWriteStaff, which
// returns `true` for GET without verifying anything - league standings (player
// names, avatars and lifetime earnings) were public for any league id.
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const { id, recalculate } = req.query;
    const { limit = 100 } = req.query;
    const canRecalculate = Boolean(
      recalculate === '1'
      && _authResult
      && typeof _authResult === 'object'
      && SUPERVISOR_ROLES.includes(String(_authResult.role || '').toLowerCase())
    );

    try {
      // 2026-08-20 audit fix: any league id resolved for any staff member.
      // Leagues are cross-venue by design, so scope is membership-based: the
      // caller's venue must be the league's home venue or appear in its
      // `venues` array.
      const staffVenueId = (_authResult && _authResult.venue_id !== undefined && _authResult.venue_id !== null)
        ? _authResult.venue_id
        : null;

      if (staffVenueId !== null) {
        const { data: league, error: leagueErr } = await getSupabase()
          .from('commander_leagues')
          .select('id, venue_id, venues')
          .eq('id', id)
          .maybeSingle();

        if (leagueErr) {
          console.error('[leagues/standings] league lookup error:', leagueErr.message || leagueErr);
          return res.status(500).json({
            success: false,
            error: { code: 'SERVER_ERROR', message: 'Failed To Verify League Scope' }
          });
        }

        if (!league) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'League Not Found' }
          });
        }

        const want = String(staffVenueId);
        const inScope = (league.venue_id !== null && league.venue_id !== undefined
            && String(league.venue_id) === want)
          || (Array.isArray(league.venues) && league.venues.some(v => String(v) === want));

        if (!inScope) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'You Are Not Staff At This Venue' }
          });
        }
      }

      // B-28 (2026-12-07): bring the league up to date with every finished
      // event of its rooms in its season before reading. Idempotent; a sync
      // failure still shows what is stored.
      let fullLeague = null;
      try {
        const { data: lgRow, error: fullErr } = await getSupabase()
          .from('commander_leagues')
          .select('id, venue_id, venues, status, scoring_system, season_start, season_end, start_date, end_date')
          .eq('id', id)
          .maybeSingle();
        if (fullErr) throw fullErr;
        fullLeague = lgRow;
        if (fullLeague) {
          await syncLeagueWithFinishedEvents(getSupabase(), fullLeague, { forceRecompute: canRecalculate });
        }
      } catch (syncErr) {
        console.error('[leagues/standings] sync with finished events failed', syncErr?.message || syncErr);
      }

      const leagueCfg = parseLeagueConfig(fullLeague?.scoring_system);

      // Read per-player best finish & total distinct events count for tiebreakers and summary
      const bestFinishByKey = new Map();
      const distinctTournaments = new Set();
      try {
        const { rows: evRows } = await readAllPages(
          () => getSupabase()
            .from('commander_league_event_results')
            .select('id, tournament_id, player_key, finish_position')
            .eq('league_id', id),
          { maxRows: 100000 }
        );
        for (const r of evRows) {
          if (r?.tournament_id) distinctTournaments.add(String(r.tournament_id));
          const fp = Number(r?.finish_position);
          if (r?.player_key && Number.isFinite(fp) && fp > 0) {
            const cur = bestFinishByKey.get(r.player_key);
            if (cur === undefined || fp < cur) bestFinishByKey.set(r.player_key, fp);
          }
        }
      } catch (evErr) {
        console.warn('[leagues/standings] event summary read error:', evErr?.message || evErr);
      }

      // Get standings with player info
      const { data: standings, error } = await getSupabase()
        .from('commander_league_standings')
        .select(`
          id,
          player_id,
          player_key,
          player_name,
          member_id,
          points,
          events_played,
          cashes,
          wins,
          earnings,
          updated_at,
          profiles (
            display_name,
            avatar_url
          )
        `)
        .eq('league_id', id)
        .order('points', { ascending: false })
        .order('wins', { ascending: false })
        .limit(Math.min(parseInt(limit) || 100, 500));

      if (error) {
        console.warn('Standings fetch error:', error);
        throw error;
      }

      const rawMapped = (standings || []).map((entry) => {
        const key = entry.player_key || (entry.player_id ? `p:${entry.player_id}` : null);
        return {
          player_id: entry.player_id,
          player_key: entry.player_key || null,
          member_id: entry.member_id || null,
          player_name: entry.profiles?.display_name || entry.player_name || 'Player',
          avatar_url: entry.profiles?.avatar_url,
          points: entry.points || 0,
          events_played: entry.events_played || 0,
          cashes: entry.cashes || 0,
          wins: entry.wins || 0,
          earnings: Number(entry.earnings) || 0,
          best_finish: key ? (bestFinishByKey.get(key) ?? null) : null,
        };
      });

      const sorted = sortStandingsByTiebreakers(rawMapped, leagueCfg.tiebreakers);
      const totalPlayers = sorted.length;
      const formattedStandings = sorted.map((entry, idx) => {
        const rank = idx + 1;
        const qualified = isPlayerQualifiedForChampionship(entry, rank, totalPlayers, leagueCfg);
        const championshipChips = leagueCfg.championship_enabled
          ? computeChampionshipStack(entry.points, leagueCfg)
          : null;
        return {
          rank,
          ...entry,
          qualified,
          championship_chips: championshipChips,
        };
      });

      return res.status(200).json({
        success: true,
        data: {
          standings: formattedStandings,
          summary: {
            total_events: distinctTournaments.size,
            total_players: totalPlayers,
            qualified_count: formattedStandings.filter(s => s.qualified).length,
            scoring_label: getScoringLabel(fullLeague?.scoring_system),
          },
        }
      });

    } catch (error) {
      console.warn('Standings error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Standings' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
