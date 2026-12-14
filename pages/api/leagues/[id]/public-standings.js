/**
 * Player-facing league standings (2026-12-13, leagues phase 2)
 * GET /api/commander/leagues/[id]/public-standings
 *
 * The smarter.poker player league page reads this. It shows what a room posts
 * on its wall: rank, name, points, movement, events, wins, cashes, knockouts,
 * final tables, cut line and CLINCHED, awards, teams and the Hall of Fame.
 *
 * Privacy (same concern as the 2026-08-20 staff-route audit): no avatars, no
 * member ids, no profile ids and no earnings - except the signed-in player's
 * own row, which carries their player_id and earnings so the page can say
 * "you". A league whose owner turned public standings off answers only to a
 * signed-in player.
 */
// Auth: optional USER (getUser) - signed-in players see their own row in full; see header.
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { getUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { loadLeagueBoard } from '../../../../src/lib/commander/leagueBoard';
import { PUBLIC_LEAGUE_STATUSES } from '../active';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/[id]/public-standings');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function publicStandingRow(s, viewerId) {
  const mine = Boolean(viewerId && s.player_id && String(s.player_id) === String(viewerId));
  return {
    rank: s.rank,
    previous_rank: s.previous_rank ?? null,
    rank_delta: s.rank_delta ?? null,
    player_key: s.player_key ? `k${hashKey(s.player_key)}` : null,
    player_id: mine ? s.player_id : null,
    is_me: mine,
    player_name: s.player_name || 'Player',
    points: Number(s.points) || 0,
    events_played: Number(s.events_played) || 0,
    wins: Number(s.wins) || 0,
    cashes: Number(s.cashes) || 0,
    knockouts: Number(s.knockouts) || 0,
    final_tables: Number(s.final_tables) || 0,
    best_finish: s.best_finish ?? null,
    earnings: mine ? Number(s.earnings) || 0 : null,
    qualified: Boolean(s.qualified),
    clinched: Boolean(s.clinched),
    points_from_cut: s.points_from_cut ?? null,
    championship_chips: s.championship_chips ?? null,
    team_name: s.team_name || null,
    titles: Number(s.titles) || 0,
  };
}

// Stable, non-reversible handle so the page can key rows without the raw id.
function hashKey(key) {
  let h = 2166136261;
  const str = String(key);
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function publicAward(a) {
  if (!a) return null;
  const { player_key: _k, ...rest } = a;
  return rest;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' } });
    }
    const { id } = req.query;
    if (!id || !/^[0-9a-f-]{36}$/i.test(String(id))) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    }

    // No sync here: an anonymous read never writes. Finished events reach the
    // league through the tournament-completion hooks and every staff read.
    const board = await loadLeagueBoard(getSupabase(), String(id), { sync: false, limit: 1000, includeIntegrity: false });
    if (!board || board.config.practice || !PUBLIC_LEAGUE_STATUSES.includes(String(board.league.status || '').toLowerCase())) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    }

    const user = await getUser(req, res);
    if (!board.config.public_standings && !user) {
      return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Sign In To See This League' } });
    }
    const viewerId = user?.id || null;
    const awards = board.secondary_awards
      ? Object.fromEntries(Object.entries(board.secondary_awards).map(([k, v]) => [k, publicAward(v)]))
      : null;

    return res.status(200).json({
      success: true,
      data: {
        standings: board.standings.map(s => publicStandingRow(s, viewerId)),
        summary: {
          total_events: board.summary.total_events,
          planned_events: board.summary.planned_events,
          events_remaining: board.summary.events_remaining,
          total_players: board.summary.total_players,
          qualified_count: board.summary.qualified_count,
          clinched_count: board.summary.clinched_count,
          cut_line_rank: board.summary.cut_line_rank,
          cut_line_points: board.summary.cut_line_points,
          scoring_label: board.summary.scoring_label,
          accrued_prize_pool: board.summary.accrued_prize_pool,
          prize_pool: board.summary.prize_pool,
        },
        secondary_awards: awards,
        team_standings: board.team_standings,
        hall_of_fame: board.hall_of_fame.map(({ champion_key: _c, ...h }) => h),
        events: board.events.map(({ winner_name, ...e }) => ({ ...e, winner_name })),
        payout_ladder: board.payout_ladder.map(({ player_key: _p, ...r }) => r),
        sponsor: board.config.sponsor,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[leagues/public-standings]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Load Standings' } });
  }
}
