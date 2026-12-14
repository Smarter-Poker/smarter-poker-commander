/**
 * Practice League For Staff Training (2026-12-13, leagues phase 5)
 * POST /api/commander/leagues/practice
 *
 * Creates a league marked practice with sample players and starting points,
 * so new floor staff can learn the Season Console (adjustments, merges,
 * events, the cut line, finalizing) without touching a real race. A practice
 * league never shows to players, takes no dues, pays no prizes, sends no
 * alerts and stays out of the Hall of Fame.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { sanitizeScoringSystemInput, buildLeagueTemplates, formatIsoDate, addDaysIso } from '../../../src/lib/commander/leagueConfig';
import { rebuildLeagueStandings } from '../../../src/lib/commander/leagueStandings';
import { nameKey } from '../../../src/lib/commander/playerIdentity';
import { requireRole, sendError, writeLeagueAudit, staffName, staffUuid, LEAGUE_SUPERVISOR_ROLES } from '../../../src/lib/commander/leagueOps';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/practice');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export const PRACTICE_PLAYERS = Object.freeze([
  ['Practice Player Alpha', 420, 6, 2, 4], ['Practice Player Bravo', 395, 6, 1, 4], ['Practice Player Charlie', 360, 6, 1, 3],
  ['Practice Player Delta', 330, 5, 1, 3], ['Practice Player Echo', 300, 6, 0, 3], ['Practice Player Foxtrot', 290, 5, 1, 2],
  ['Practice Player Golf', 260, 6, 0, 2], ['Practice Player Hotel', 255, 4, 0, 2], ['Practice Player India', 220, 5, 0, 1],
  ['Practice Player Juliet', 210, 6, 0, 1], ['Practice Player Kilo', 180, 3, 0, 1], ['Practice Player Lima', 150, 4, 0, 0],
]);

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST Allowed');
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (!requireRole(res, staff, LEAGUE_SUPERVISOR_ROLES, 'Creating A Practice League')) return;
    const venueId = Number(staff.venue_id);
    if (!Number.isFinite(venueId)) return sendError(res, 400, 'VENUE_REQUIRED', 'Select A Venue');

    const sb = getSupabase();
    const now = new Date();
    const tpl = buildLeagueTemplates(now).find(t => t.template_id === 'bar_pub_social') || buildLeagueTemplates(now)[0];
    const scoring = sanitizeScoringSystemInput({
      ...tpl.config,
      practice: true,
      public_standings: false,
      championship_enabled: true,
      championship_qualify_mode: 'top_n_points',
      championship_qualify_count: 6,
      planned_events: 10,
    });
    const { data: league, error } = await sb.from('commander_leagues').insert({
      name: 'Practice League (Staff Training)',
      description: 'Training league with sample players. Never shown to players and never pays out.',
      season: 'Training',
      organizer_id: staff.user_id || null,
      venue_id: venueId,
      venues: [venueId],
      scoring_system: scoring,
      season_start: formatIsoDate(now),
      season_end: addDaysIso(formatIsoDate(now), 70),
      prize_pool: 0,
      status: 'active',
    }).select('id, name, venue_id, venues, status, scoring_system, season_start, season_end').maybeSingle();
    if (error) throw error;

    const rows = PRACTICE_PLAYERS.map(([name, pts, ev, wins, cashes]) => ({
      league_id: league.id, venue_id: venueId, player_key: nameKey(name), player_name: name,
      adjustment_type: 'import', points_delta: pts, events_delta: ev, wins_delta: wins, cashes_delta: cashes,
      reason: 'Practice league sample standings', staff_id: staffUuid(staff), staff_name: staffName(staff),
    }));
    const { error: aErr } = await sb.from('commander_league_adjustments').insert(rows);
    if (aErr) throw aErr;
    await rebuildLeagueStandings(sb, league);
    await writeLeagueAudit(sb, league, staff, 'practice_created', `Practice league created with ${rows.length} sample players`, { players: rows.length });
    return res.status(201).json({ success: true, data: { league } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Could Not Create The Practice League');
  }
}
