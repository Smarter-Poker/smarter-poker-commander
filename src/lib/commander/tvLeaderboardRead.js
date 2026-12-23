/**
 * What a paired room TV may read for its Leaderboard (2026-12-22).
 *
 * League standings, hours played and the member roster are staff reads. A room TV has no staff
 * session, so in a room with no custom board its Leaderboard showed only "Leaderboard Setup". These
 * are the parts the board prints and nothing else: every field is named here, so a column added to
 * a staff response never reaches a wall. Names are a first name and an initial. Pure.
 */
import { parseLeagueConfig } from './leagueConfig';
import { shortDisplayName } from './deviceCredential';

const TV_ROWS = 12;
const TIER_ORDER = { platinum: 0, gold: 1, vip: 2, silver: 3, annual: 4, monthly: 5, weekly: 6 };

const only = (row, keys) => Object.fromEntries(keys.filter((k) => row?.[k] !== undefined).map((k) => [k, row[k]]));
const initial = (name) => String(name || '').trim().charAt(0).toUpperCase();
const text = (list) => (Array.isArray(list) ? list.map((b) => (typeof b === 'string' ? b : b?.label)).filter(Boolean) : undefined);

export function tvLeague(league) {
  const cfg = parseLeagueConfig(league?.scoring_system);
  return {
    ...only(league, ['id', 'name', 'season', 'status', 'prize_pool', 'player_count', 'events_count', 'accrued_prize_pool']),
    scoring_system: { practice: Boolean(cfg.practice), ...(cfg.sponsor ? { sponsor: cfg.sponsor } : {}) },
  };
}

export function tvLeagueBoard(board) {
  const awards = {};
  for (const [key, row] of Object.entries(board?.secondary_awards || {})) {
    if (row && typeof row === 'object' && row.player_name) {
      awards[key] = { ...only(row, ['knockouts', 'points', 'events_played', 'final_tables', 'rank_delta']), player_name: shortDisplayName(row.player_name) };
    }
  }
  return {
    league: tvLeague(board?.league),
    // One row past the board, so it still knows the cut line has players under it.
    standings: (Array.isArray(board?.standings) ? board.standings : []).slice(0, TV_ROWS + 1).map((row) => ({
      ...only(row, ['rank', 'avatar_url', 'points', 'events_played', 'wins', 'cashes', 'earnings', 'clinched', 'rank_delta', 'division',
        'silver_qualified', 'wildcard_qualified', 'ironman', 'is_ironman', 'ft_machine', 'is_ft_machine', 'bounty_hunter', 'is_bounty_hunter',
        'defending_champion', 'is_defending_champion']),
      player_name: shortDisplayName(row?.player_name),
      ...(text(row?.streak_badges || row?.badges) ? { badges: text(row.streak_badges || row.badges) } : {}),
    })),
    summary: only(board?.summary, ['total_events', 'total_players', 'cut_line_rank', 'cut_line_points', 'scoring_label', 'prize_pool']),
    secondary_awards: Object.keys(awards).length ? awards : null,
    payout_ladder: (Array.isArray(board?.payout_ladder) ? board.payout_ladder : []).map((row) => only(row, ['place', 'amount'])),
  };
}

export function tvHoursRow(row) {
  return {
    ...only(row, ['rank', 'photo_url', 'membership_tier', 'visit_count', 'total_hours', 'session_count']),
    first_name: row?.first_name || '', last_name: initial(row?.last_name),
  };
}

/** The members on the TV's three visit boards: most visits, today, and the tier board. */
export function tvRosterPicks(members, nowMs = Date.now()) {
  const active = (Array.isArray(members) ? members : []).filter((m) => m && m.membership_status === 'active');
  const visits = (m) => Number(m.total_visits) || 0;
  const tier = (m) => TIER_ORDER[String(m.membership_tier || '').toLowerCase()] ?? 99;
  const seen = (m) => Date.parse(m.last_visit || '') || 0;
  return [...new Set([
    ...active.filter((m) => visits(m) > 0).sort((a, b) => visits(b) - visits(a)).slice(0, TV_ROWS),
    ...active.filter((m) => nowMs - seen(m) < 86400000).sort((a, b) => seen(b) - seen(a)).slice(0, TV_ROWS),
    ...active.filter((m) => m.membership_tier && m.membership_tier !== 'daily').sort((a, b) => tier(a) - tier(b) || visits(b) - visits(a)).slice(0, TV_ROWS),
  ])];
}

/** `picks` are the same members with their pictures resolved; without it the club photo is used. */
export function tvRoster(members, nowMs = Date.now(), picks = null) {
  const active = (Array.isArray(members) ? members : []).filter((m) => m && m.membership_status === 'active');
  return {
    roster_total: active.length,
    roster: (picks || tvRosterPicks(members, nowMs)).map((m) => ({
      ...only(m, ['photo_url', 'total_visits', 'last_visit', 'membership_tier', 'membership_status', 'created_at']),
      first_name: m.first_name || '', last_name: initial(m.last_name),
    })),
  };
}
