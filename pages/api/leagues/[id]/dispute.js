/**
 * Player League Dispute (2026-12-13, leagues phase 3)
 * GET  /api/commander/leagues/[id]/dispute - the signed-in player's disputes
 * POST /api/commander/leagues/[id]/dispute - { message, tournament_id? }
 *
 * A player who thinks their points are wrong says so from the app. The
 * request lands in the league audit trail with their points breakdown, the
 * director answers it in the Season Console, and season payouts wait until
 * every dispute is resolved. One open dispute per player at a time.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { leagueHomeVenue } from '../../../../src/lib/commander/leagueOps';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { disputesFromAudit } from '../../../../src/lib/commander/leagueIntegrity';
import { parseLeagueConfig, resolvePlayerAlias } from '../../../../src/lib/commander/leagueConfig';
import { PUBLIC_LEAGUE_STATUSES } from '../active';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/[id]/dispute');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'GET Or POST Allowed' } });
    }
    if (!applyRateLimit(req, res, req.method === 'POST' ? LIMITS.write : LIMITS.read)) return;
    const user = await guardUser(req, res);
    if (!user) return;
    const id = String(req.query.id || '');
    if (!UUID_RE.test(id)) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });

    const sb = getSupabase();
    const { data: league, error: lErr } = await sb.from('commander_leagues').select('id, venue_id, venues, status, scoring_system, name').eq('id', id).maybeSingle();
    if (lErr) throw lErr;
    if (!league || !PUBLIC_LEAGUE_STATUSES.includes(String(league.status || '').toLowerCase())) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    }
    const cfg = parseLeagueConfig(league.scoring_system);
    if (cfg.practice) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    const myKey = resolvePlayerAlias(`p:${user.id}`, cfg.player_aliases);

    const { data: rows, error: aErr } = await sb.from('commander_league_audit_log')
      .select('id, action, actor_name, summary, payload, created_at')
      .eq('league_id', id)
      .in('action', ['dispute_opened', 'dispute_resolved'])
      .order('created_at', { ascending: false })
      .limit(1000);
    if (aErr) throw aErr;
    const mine = disputesFromAudit(rows || []).filter(d => d.player_key === myKey);

    if (req.method === 'GET') {
      return res.status(200).json({ success: true, data: { disputes: mine.map(({ player_key: _k, ...d }) => d) } });
    }

    const message = typeof req.body?.message === 'string' ? req.body.message.trim().replace(/\s+/g, ' ').slice(0, 600) : '';
    if (message.length < 10) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tell The Director What Looks Wrong (At Least 10 Characters)' } });
    if (mine.some(d => d.status === 'open')) {
      return res.status(409).json({ success: false, error: { code: 'DISPUTE_OPEN', message: 'You Already Have An Open Question With The Director' } });
    }
    const askedTid = typeof req.body?.tournament_id === 'string' && UUID_RE.test(req.body.tournament_id) ? req.body.tournament_id : null;
    const [{ data: st, error: sErr }, { data: mem, error: mErr }] = await Promise.all([
      sb.from('commander_league_standings').select('points, events_played, player_name').eq('league_id', id).eq('player_key', myKey).maybeSingle(),
      sb.from('commander_league_memberships').select('id, player_name, enrolled').eq('league_id', id).eq('player_key', myKey).maybeSingle(),
    ]);
    if (sErr) throw sErr;
    if (mErr) throw mErr;
    // Only someone in this race can question it. An open question holds every
    // season payout, so a stranger must never be able to freeze the cage.
    if (!st && !mem?.enrolled) {
      return res.status(403).json({ success: false, error: { code: 'NOT_IN_LEAGUE', message: 'Only Players In This League Can Question Its Points' } });
    }
    let tid = null;
    if (askedTid) {
      const { data: ev, error: eErr } = await sb.from('commander_league_event_results').select('id').eq('league_id', id).eq('tournament_id', askedTid).limit(1);
      if (eErr) throw eErr;
      tid = ev && ev.length ? askedTid : null;
    }
    const name = st?.player_name || mem?.player_name || user.user_metadata?.display_name || user.user_metadata?.full_name || 'Player';
    const { error: wErr } = await sb.from('commander_league_audit_log').insert({
      league_id: id,
      venue_id: leagueHomeVenue(league),
      action: 'dispute_opened',
      actor_id: null,
      actor_name: `${name} (player)`.slice(0, 120),
      summary: `Points question from ${name}: ${message}`.slice(0, 500),
      payload: { player_key: myKey, player_name: name, message, tournament_id: tid, points_at_request: st?.points ?? null, events_at_request: st?.events_played ?? null },
    });
    if (wErr) throw wErr;
    return res.status(201).json({ success: true, data: { status: 'open' } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Send Your Question' } });
  }
}
