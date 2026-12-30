/**
 * Public league list - GET /api/commander/leagues/active[?venue_id=]
 *
 * The player-facing view of leagues, used by smarter.poker/hub/commander/leagues
 * (linked from the Commander menu and the sitemap). /api/commander/leagues is
 * staff-only since the 2026-08-20 audit, so that page answered 401 "Staff
 * Authentication Required" to every player, signed in or not.
 *
 * This route follows the pattern of /api/commander/promotions/active: no auth,
 * read-only, and only the columns a player is meant to see - name, season,
 * scoring, prize pool, status and how many players are in it. It does NOT
 * return organizer_id or anything from the staff listing beyond that.
 * Standings (player names and lifetime earnings) stay staff-only.
 */
import { createHash } from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseLeagueConfig, rulesOnly } from '../../../src/lib/commander/leagueConfig';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leagues/active');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export const PUBLIC_LEAGUE_STATUSES = ['active', 'upcoming', 'completed'];
export const PUBLIC_LEAGUE_COLUMNS =
  'id, name, description, venue_id, venues, season, season_start, season_end, start_date, end_date, scoring_system, prize_pool, status, created_at';

/**
 * What a public caller may see of a league. The rules JSON also carries
 * server-owned season state: merges (account and member ids), division moves
 * and so on. Those never leave the server. Practice leagues are not public.
 */
export function publicLeague(league) {
  if (!league) return null;
  const rules = rulesOnly(league.scoring_system);
  return { ...league, scoring_system: rules };
}

export function isPublicLeague(league) {
  if (!league || !PUBLIC_LEAGUE_STATUSES.includes(String(league.status || '').toLowerCase())) return false;
  return !parseLeagueConfig(league.scoring_system).practice;
}

export function leagueInVenue(league, venueId) {
  if (venueId === undefined || venueId === null || venueId === '') return true;
  const want = String(venueId);
  if (league.venue_id !== undefined && league.venue_id !== null && String(league.venue_id) === want) return true;
  return Array.isArray(league.venues) && league.venues.some((v) => String(v) === want);
}

// Auth: PUBLIC - read-only public poker league catalog (non-PII display columns only)
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' } });
    }

    const venueId = typeof req.query.venue_id === 'string' ? req.query.venue_id : null;
    if (venueId !== null && !/^\d{1,12}$/.test(venueId)) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_VENUE', message: 'Venue ID Must Be A Number' } });
    }

    // The room filter runs IN the query: filtering after taking the newest
    // 100 across every room let other rooms' leagues push this room's out.
    let q = getSupabase()
      .from('commander_leagues')
      .select(PUBLIC_LEAGUE_COLUMNS)
      .in('status', PUBLIC_LEAGUE_STATUSES);
    if (venueId !== null) q = q.or(`venue_id.eq.${Number(venueId)},venues.cs.[${Number(venueId)}]`);
    const { data, error } = await q
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      console.warn('[leagues/active] fetch failed:', error.message);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Leagues' } });
    }

    const leagues = (data || []).filter((l) => leagueInVenue(l, venueId) && isPublicLeague(l));

    // Fast single-query Postgres rollup RPC (`commander_league_summaries`) with
    // seamless paged-read fallback when mocked in unit tests.
    const countByLeague = new Map();
    const eventsFromRpc = new Map();
    const accruedByLeague = new Map();
    let maxUpdatedMs = 0;
    const leagueIds = leagues.map((l) => l.id).filter(Boolean);
    let rpcSucceeded = false;

    if (leagueIds.length > 0 && typeof getSupabase().rpc === 'function') {
      try {
        const { data: rollups, error: rpcErr } = await getSupabase()
          .rpc('commander_league_summaries', { p_league_ids: leagueIds });
        if (!rpcErr && Array.isArray(rollups)) {
          rpcSucceeded = true;
          for (const r of rollups) {
            if (!r?.league_id) continue;
            const k = String(r.league_id);
            countByLeague.set(k, Number(r.player_count) || 0);
            eventsFromRpc.set(k, Number(r.events_count) || 0);
            accruedByLeague.set(k, Number(r.accrued_prize_pool) || 0);
            const ms = r.last_updated_at ? Date.parse(r.last_updated_at) : 0;
            if (Number.isFinite(ms) && ms > maxUpdatedMs) maxUpdatedMs = ms;
          }
        }
      } catch {
        rpcSucceeded = false;
      }
    }

    if (leagueIds.length > 0 && !rpcSucceeded) {
      try {
        const { rows: standingRows } = await readAllPages(
          () => getSupabase()
            .from('commander_league_standings')
            .select('id, league_id').neq('commander_unlisted', true)
            .in('league_id', leagueIds),
          { maxRows: 50000 }
        );
        for (const row of standingRows) {
          if (!row?.league_id) continue;
          const key = String(row.league_id);
          countByLeague.set(key, (countByLeague.get(key) || 0) + 1);
        }
      } catch (countErr) {
        console.error('[leagues/active] player count error:', countErr?.message || countErr);
      }
    }
    const extras = await leagueCardExtras(getSupabase(), leagueIds, { skipEvents: rpcSucceeded });

    const counted = leagues.map((league) => {
      const k = String(league.id);
      return {
        ...publicLeague(league),
        player_count: countByLeague.get(k) || 0,
        events_count: rpcSucceeded ? (eventsFromRpc.get(k) || 0) : (extras.events.get(k) || 0),
        accrued_prize_pool: accruedByLeague.get(k) || 0,
        champion_name: extras.champions.get(k) || null,
      };
    });

    const etagHash = createHash('sha1')
      .update(JSON.stringify({ v: venueId || 'all', u: maxUpdatedMs, list: counted.map(l => [l.id, l.status, l.player_count, l.events_count, l.accrued_prize_pool, l.champion_name]) }))
      .digest('hex')
      .slice(0, 20);
    const etag = `W/"lg-act-${etagHash}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-store');
    const inm = req.headers?.['if-none-match'];
    if (inm && String(inm).trim() === etag) {
      return res.status(304).end();
    }
    return res.status(200).json({ success: true, data: { leagues: counted } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

/**
 * Scored-event counts and the latest archived champion per league, for the
 * league cards. Best effort: a failed read shows 0 / no champion, it never
 * fails the list.
 */
export async function leagueCardExtras(supabase, leagueIds, { skipEvents = false } = {}) {
  const events = new Map();
  const champions = new Map();
  if (!leagueIds || !leagueIds.length) return { events, champions };
  if (!skipEvents) {
    try {
      const { rows } = await readAllPages(() => supabase.from('commander_league_event_results')
        .select('id, league_id, tournament_id').neq('commander_unlisted', true).in('league_id', leagueIds), { maxRows: 100000 });
      const seen = new Map();
      for (const r of rows) {
        const k = String(r.league_id);
        if (!seen.has(k)) seen.set(k, new Set());
        seen.get(k).add(r.tournament_id);
      }
      for (const [k, set] of seen) events.set(k, set.size);
    } catch (err) {
      console.error('[leagues/active] event count error:', err?.message || err);
    }
  }
  try {
    const { data, error } = await supabase.from('commander_league_audit_log')
      .select('league_id, payload, created_at').eq('action', 'season_archived').neq('commander_unlisted', true).in('league_id', leagueIds)
      .order('created_at', { ascending: false }).limit(500);
    if (error) throw error;
    for (const r of data || []) {
      const k = String(r.league_id);
      if (!champions.has(k) && r.payload?.champion?.player_name) champions.set(k, String(r.payload.champion.player_name));
    }
  } catch (err) {
    console.error('[leagues/active] champion read error:', err?.message || err);
  }
  return { events, champions };
}

