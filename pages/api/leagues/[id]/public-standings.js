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
import { createHash } from 'crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../../../src/lib/commander/auth';
import { leagueBelongsToVenue } from '../../../../src/lib/commander/leagueOps';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { loadLeagueBoard } from '../../../../src/lib/commander/leagueBoard';
import { PUBLIC_LEAGUE_STATUSES } from '../active';
import { shortName } from '../../public/league-standings';
import { payoutPlan } from '../../../../src/lib/commander/leagueIntegrity';
import { buildBiggestMoversAndBubbleWatch, etagMatches } from '../../../../src/lib/commander/leaguePhase7';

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
    division: s.division || 'open',
    wildcard_seat: Boolean(s.wildcard_seat),
    streak_weeks: Number(s.streak_weeks) || 0,
    defending_champion: Boolean(s.defending_champion),
    badges: Array.isArray(s.badges) ? s.badges : [],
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

const PERSON_NAME_KEYS = new Set(['player_name', 'champion_name', 'winner_name']);
const KEY_FIELDS = new Set(['player_key', 'champion_key', 'player_id', 'member_id']);

/**
 * The one exit filter for this route. Raw player keys and ids never leave
 * (they are account and member ids), wherever they sit in the payload, and a
 * signed-out visitor sees names as first name and last initial. Pure.
 */
export function publicPayload(value, { anonymous }) {
  if (Array.isArray(value)) return value.map(v => publicPayload(v, { anonymous }));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (KEY_FIELDS.has(k)) continue;
    if (anonymous && PERSON_NAME_KEYS.has(k) && typeof v === 'string') { out[k] = shortName(v); continue; }
    out[k] = publicPayload(v, { anonymous });
  }
  return out;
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
    const board = await loadLeagueBoard(getSupabase(), String(id), { sync: false, limit: 1000, includeIntegrity: true });
    if (!board || board.config.practice || !PUBLIC_LEAGUE_STATUSES.includes(String(board.league.status || '').toLowerCase())) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'League Not Found' } });
    }
    if (board.summary?.exclusion_check_failed) {
      return res.status(503).json({ success: false, error: { code: 'RG_CHECK_UNAVAILABLE', message: 'Standings Temporarily Unavailable' } });
    }

    const user = await getUser(req, res);
    const staffResult = req.headers?.['x-staff-session'] ? await verifyStaffSession(req) : null;
    let isVenueStaff = Boolean(
      staffResult && !staffResult.error && staffResult.staff && leagueBelongsToVenue(board.league, staffResult.staff.venue_id)
    );
    const leagueVenues = [
      ...new Set(
        [board.league.venue_id, ...(Array.isArray(board.league.venues) ? board.league.venues : [])]
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0)
      ),
    ];
    if (!isVenueStaff && user?.id && leagueVenues.length > 0) {
      try {
        const { data: staffRows, error: staffLookupErr } = await getSupabase()
          .from('commander_staff')
          .select('id, venue_id, is_active')
          .in('venue_id', leagueVenues)
          .eq('is_active', true)
          .or(`user_id.eq.${user.id},linked_user_id.eq.${user.id}`)
          .limit(5);
        if (staffLookupErr) {
          console.warn('[leagues/public-standings] staff lookup warning:', staffLookupErr.message || staffLookupErr);
        } else if (Array.isArray(staffRows) && staffRows.length > 0) {
          isVenueStaff = true;
        }
      } catch (staffLookupEx) {
        console.warn('[leagues/public-standings] staff lookup skipped:', staffLookupEx?.message || staffLookupEx);
      }
    }

    const isLeaguePublic = Boolean(board.config.public_standings) && board.league.is_public !== false;
    if (!isLeaguePublic) {
      if (!user && !isVenueStaff) {
        return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Sign In To See This League' } });
      }
      if (!isVenueStaff) {
        const inBoardMemberships = (board.memberships || []).some(
          (m) => m && m.enrolled !== false && m.player_id && String(m.player_id) === String(user.id)
        );
        const inBoardStandings = (board.standings || []).some(
          (s) => s && s.player_id && String(s.player_id) === String(user.id)
        );
        let isEnrolledMember = inBoardMemberships || inBoardStandings;
        if (!isEnrolledMember) {
          const [{ data: memRow, error: memErr }, { data: stRow, error: stErr }] = await Promise.all([
            getSupabase()
              .from('commander_league_memberships')
              .select('id, enrolled')
              .eq('league_id', board.league.id)
              .eq('player_id', user.id)
              .eq('enrolled', true)
              .limit(1)
              .maybeSingle(),
            getSupabase()
              .from('commander_league_standings')
              .select('id')
              .eq('league_id', board.league.id)
              .eq('player_id', user.id)
              .limit(1)
              .maybeSingle(),
          ]);
          if (memErr) console.warn('[leagues/public-standings] membership lookup warning:', memErr.message || memErr);
          if (stErr) console.warn('[leagues/public-standings] standings lookup warning:', stErr.message || stErr);
          isEnrolledMember = Boolean(memRow || stRow);
        }
        if (!isEnrolledMember) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'FORBIDDEN',
              message: 'Only Enrolled League Members Or Venue Staff May View Private League Standings',
            },
          });
        }
      }
    }

    const viewerId = user?.id || null;
    const awards = board.secondary_awards
      ? Object.fromEntries(Object.entries(board.secondary_awards).map(([k, v]) => [k, publicAward(v)]))
      : null;

    const maskPublicNames = !isVenueStaff;
    // Public feeds always mask other players' full last names with shortName;
    // a signed-in player's own row keeps their own name and id so the page can say "you".
    const allPublicStandings = board.standings.map(s => {
      const row = publicStandingRow(s, viewerId);
      return (maskPublicNames && !row.is_me) ? { ...row, player_name: shortName(row.player_name) } : row;
    });
    const searchQ = String(req.query.q || '').trim().toLowerCase();
    const filteredStandings = searchQ
      ? allPublicStandings.filter(r =>
          String(r.player_name || '').toLowerCase().includes(searchQ)
          || String(r.team_name || '').toLowerCase().includes(searchQ)
        )
      : allPublicStandings;
    const reqPage = Number(req.query.page);
    const reqLimit = Number(req.query.limit);
    const hasPagination = (Number.isFinite(reqPage) && reqPage >= 1) || (Number.isFinite(reqLimit) && reqLimit >= 1);
    const pageNum = hasPagination ? Math.max(1, Math.floor(reqPage || 1)) : 1;
    const pageLimit = hasPagination ? Math.max(1, Math.min(200, Math.floor(reqLimit || 50))) : filteredStandings.length || 50;
    const standings = hasPagination
      ? filteredStandings.slice((pageNum - 1) * pageLimit, pageNum * pageLimit)
      : filteredStandings;
    const pagination = {
      page: pageNum,
      limit: pageLimit,
      total: filteredStandings.length,
      total_pages: Math.max(1, Math.ceil(filteredStandings.length / Math.max(1, pageLimit))),
    };
    const resolvedVenueId = board.league.venue_id
      ?? (Array.isArray(board.league.venues) ? board.league.venues.map(Number).find((n) => Number.isFinite(n) && n > 0) : null)
      ?? null;
    let venueName = null;
    if (resolvedVenueId) {
      const { data: vRow, error: vErr } = await getSupabase()
        .from('poker_venues')
        .select('name')
        .eq('id', resolvedVenueId)
        .maybeSingle();
      if (vErr) console.warn('[leagues/public-standings] venue name lookup warning:', vErr.message || vErr);
      if (vRow?.name) venueName = vRow.name;
    }
    const bubbleWatch = buildBiggestMoversAndBubbleWatch(
      board.standings,
      board.summary.cut_line_rank,
      { limit: 5, shortNameFn: maskPublicNames ? shortName : null }
    );
    const rest = publicPayload({
      league: {
        id: board.league.id,
        venue_id: resolvedVenueId,
        venues: Array.isArray(board.league.venues) ? board.league.venues : (resolvedVenueId ? [resolvedVenueId] : []),
        venue_name: venueName,
        status: board.league.status || 'active',
        name: board.league.name,
        season: board.league.season || '',
        sponsor: board.config.sponsor,
      },
      bubble_watch: bubbleWatch,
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
        finalized: Boolean(board.finalization.finalized),
        review_until: board.finalization.finalized ? board.finalization.review_until : null,
        divisions_enabled: Boolean(board.summary.divisions_enabled),
        silver_qualify_count: Number(board.summary.silver_qualify_count) || 0,
        wildcard_seats: Number(board.summary.wildcard_seats) || 0,
        guest_policy: board.summary.guest_policy || 'allow_all',
      },
      pagination,
      secondary_awards: awards,
      team_standings: board.team_standings,
      hall_of_fame: board.hall_of_fame,
      events: board.events,
      // What each place will be paid: after finalization exactly what the
      // cage pays (names and amounts players reviewed).
      payout_ladder: payoutPlan(board).map(({ withheld: _w, ...r }) => r),
      sponsor: board.config.sponsor,
    }, { anonymous: maskPublicNames });

    const payloadData = { standings, ...rest };
    const viewerScope = viewerId ? `u:${hashKey(viewerId)}` : 'anon';
    const etagDigest = createHash('sha1')
      .update(`${viewerScope}|${JSON.stringify(payloadData)}`)
      .digest('hex')
      .slice(0, 20);
    const etag = `W/"lg-pub-${etagDigest}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Vary', 'Authorization, Cookie');
    if (etagMatches(req.headers?.['if-none-match'], etag)) {
      return res.status(304).end();
    }

    return res.status(200).json({ success: true, data: payloadData });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[leagues/public-standings]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Load Standings' } });
  }
}
