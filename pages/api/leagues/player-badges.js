/**
 * League Badges For A Player (2026-12-13, leagues phase 4)
 * GET /api/commander/leagues/player-badges?member_id=&user_id=&name=
 *
 * What the desk sees when a player checks in or their profile opens: their
 * place in this room's active leagues (rank, points, qualified / clinched)
 * and their championship titles from the Hall of Fame ("3x Champion").
 * Staff only, scoped to the staff member's venue.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { memberKey, profileKey, nameKey } from '../../../src/lib/commander/playerIdentity';
import { parseLeagueConfig, resolvePlayerAlias } from '../../../src/lib/commander/leagueConfig';
import { readHallOfFame, titleCounts, loadLeagueBoard } from '../../../src/lib/commander/leagueBoard';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/player-badges');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const venueId = staff.venue_id;
    if (venueId === null || venueId === undefined) return res.status(400).json({ success: false, error: { code: 'VENUE_REQUIRED', message: 'Select A Venue' } });

    const keys = new Set();
    const mid = String(req.query.member_id || '');
    const uid = String(req.query.user_id || '');
    if (UUID_RE.test(mid)) keys.add(memberKey(mid));
    if (UUID_RE.test(uid)) keys.add(profileKey(uid));
    const sb = getSupabase();
    // Walk-in league standings are keyed by name. For a member, that name is
    // read from the member record at this venue (2026-12-17), so callers send
    // the id only and no name travels in the address. A typed name is still
    // accepted for a player with no member record.
    let nameSource = '';
    if (UUID_RE.test(mid)) {
      const { data: memberRow, error: memberErr } = await sb.from('commander_members')
        .select('id, venue_id, first_name, last_name')
        .eq('id', mid)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (memberErr) throw memberErr;
      if (memberRow) nameSource = `${memberRow.first_name || ''} ${memberRow.last_name || ''}`.trim();
    }
    if (!nameSource && typeof req.query.name === 'string') nameSource = req.query.name.slice(0, 120);
    const nk = nameKey(nameSource);
    if (nk) keys.add(nk);
    if (!keys.size) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Player Required' } });

    const { data: leagues, error } = await sb.from('commander_leagues')
      .select('id, name, season, status, venue_id, venues, scoring_system')
      .or(`venue_id.eq.${Number(venueId)},venues.cs.[${Number(venueId)}]`)
      .eq('status', 'active')
      .limit(50);
    if (error) throw error;

    const out = [];
    for (const lg of leagues || []) {
      const cfg = parseLeagueConfig(lg.scoring_system);
      const mine = new Set([...keys].map(k => resolvePlayerAlias(k, cfg.player_aliases)));
      const { rows } = await readAllPages(() => sb.from('commander_league_standings')
        .select('id, player_key, player_id, member_id, player_name, points, events_played, wins, cashes, earnings, knockouts, final_tables, previous_rank, best_finish').neq('commander_unlisted', true)
        .eq('league_id', lg.id), { maxRows: 20000 });
      if (cfg.practice) continue;
      const live = rows.filter(r => (Number(r.events_played) || 0) > 0 || (Number(r.points) || 0) !== 0);
      if (!live.some(r => mine.has(r.player_key))) continue;
      // The SAME board the console, TV and player page show (events left,
      // points per event, roster and dues, exclusions and moves). A second,
      // simplified ranking here is what called everyone "Clinched".
      const board = await loadLeagueBoard(sb, lg.id, { sync: false, limit: 5000, includeIntegrity: false });
      const me = board?.standings.find(r => mine.has(r.player_key));
      if (!me) continue;
      out.push({ league_id: lg.id, league_name: lg.name, season: lg.season || '', rank: me.rank, of: board.summary.total_players, points: me.points, qualified: me.qualified, clinched: me.clinched });
    }
    const titles = titleCounts(await readHallOfFame(sb, [venueId]));
    let count = 0;
    for (const k of keys) count = Math.max(count, titles.get(k) || 0);
    return res.status(200).json({ success: true, data: { leagues: out, titles: count } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Load League Badges' } });
  }
}
