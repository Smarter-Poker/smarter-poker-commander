/**
 * The signed-in player's own season (2026-12-13, leagues phase 4)
 * GET /api/commander/leagues/[id]/my-season
 *
 * Rank history, "what do I need next week", head-to-head rivals, season
 * projections, badges, championship titles and alerts. Only the caller's own
 * rows are returned in full; rivals carry names, ranks and points, the same
 * as the public standings.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { loadLeagueBoard, maxPointsPerEvent } from '../../../../src/lib/commander/leagueBoard';
import { resolvePlayerAlias } from '../../../../src/lib/commander/leagueConfig';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import {
  rankHistory, neededForCut, headToHead, projectSeason, earnedBadges, playerAlerts,
} from '../../../../src/lib/commander/leaguePlayer';
import { PUBLIC_LEAGUE_STATUSES } from '../active';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/[id]/my-season');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    const user = await guardUser(req, res);
    if (!user) return;
    const id = String(req.query.id || '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });

    const sb = getSupabase();
    const board = await loadLeagueBoard(sb, id, { sync: false, limit: 5000, includeIntegrity: false });
    if (!board || board.config.practice || !PUBLIC_LEAGUE_STATUSES.includes(String(board.league.status || '').toLowerCase())) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    }
    const cfg = board.config;
    const myKey = resolvePlayerAlias(`p:${user.id}`, cfg.player_aliases);
    const me = board.standings.find(s => s.player_key === myKey) || null;
    const membership = board.memberships.find(m => resolvePlayerAlias(m.player_key, cfg.player_aliases) === myKey) || null;

    const { rows: adjRows } = await readAllPages(() => sb.from('commander_league_adjustments')
      .select('id, player_key, points_delta, events_delta, wins_delta, cashes_delta, earnings_delta, knockouts_delta')
      .eq('league_id', id), { maxRows: 50000 });
    const { rows: fullRows } = await readAllPages(() => sb.from('commander_league_event_results')
      .select('id, tournament_id, player_key, player_name, finish_position, points, cashed, knockouts, event_date').neq('commander_unlisted', true)
      .eq('league_id', id), { maxRows: 100000 });
    const names = new Map(board.events.map(e => [e.tournament_id, e.name]));
    const myRows = fullRows.filter(r => r.player_key === myKey);
    const allDates = [...new Set(fullRows.map(r => r.event_date).filter(Boolean))].sort();
    const cutN = board.summary.cut_line_rank || null;
    const fields = board.events.map(e => e.players).filter(Boolean);
    const avgField = fields.length ? Math.round(fields.reduce((a, b) => a + b, 0) / fields.length) : 20;
    const avgBuyin = board.events.length ? board.events.reduce((a, e) => a + (Number(e.buyin) || 0), 0) / board.events.length : 0;
    const maxPer = maxPointsPerEvent(cfg, { fieldSize: Math.max(...fields, 2), buyin: avgBuyin });
    const rankedByKey = new Map(board.standings.map(s => [s.player_key, s]));
    const projection = me ? projectSeason(board.standings, fullRows, {
      cutN, eventsHeld: board.summary.total_events, eventsRemaining: board.summary.events_remaining, seed: board.summary.total_events + 1,
    }).get(myKey) || null : null;

    return res.status(200).json({
      success: true,
      data: {
        // An enrolled member who has not played yet still has a season: an
        // empty one, so the page can show it from the moment they join.
        me: me ? {
          rank: me.rank, points: me.points, player_name: me.player_name, events_played: me.events_played, wins: me.wins,
          qualified: me.qualified, clinched: me.clinched, points_from_cut: me.points_from_cut, rank_delta: me.rank_delta,
        } : (membership?.enrolled ? {
          rank: null, points: 0, player_name: membership.player_name || null, events_played: 0, wins: 0,
          qualified: false, clinched: false, points_from_cut: null, rank_delta: null,
        } : null),
        history: me ? rankHistory(fullRows, cfg, myKey, { adjustments: adjRows, names }) : [],
        needed: me ? neededForCut(board.standings, myKey, cfg, { cutN, fieldSize: avgField, buyin: avgBuyin, eventsRemaining: board.summary.events_remaining }) : null,
        rivals: me ? headToHead(fullRows, myKey, { rankedByKey }).map(({ player_key: _k, ...r }) => r) : [],
        projection,
        badges: earnedBadges(myRows, { allEventDates: allDates, titles: me?.titles || 0 }),
        alerts: playerAlerts(me, { cutN, maxPerEvent: maxPer, eventsRemaining: board.summary.events_remaining, seasonDues: cfg.season_dues, duesPaid: membership ? Boolean(membership.dues_paid) : null }),
        titles: me?.titles || 0,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Load Your Season' } });
  }
}
