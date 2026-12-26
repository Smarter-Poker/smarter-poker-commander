/**
 * League board (2026-12-13, leagues phase 2): everything a standings screen,
 * the player page, the TV, the embed widget, the recap card and the owner
 * insights show, computed in one place from stored facts.
 *
 * Pure functions first (tested directly), then loadLeagueBoard() which reads
 * the rows and returns the finished board.
 */
import { readAllPages } from './pagedRead';
import {
  parseLeagueConfig,
  calculateEventPoints,
  computeChampionshipStack,
  isPlayerQualifiedForChampionship,
  getScoringLabel,
  resolvePlayerAlias,
  computeLockedRulesDigest,
} from './leagueConfig';
import { sortStandingsByTiebreakers, syncLeagueWithFinishedEvents } from './leagueStandings';
import { removedFromBoard, cutLineTie, finalizationState, disputesFromAudit } from './leagueIntegrity';
import { getExcludedPlayerIdsForVenue } from './selfExclusionGuard';
import { sameOperatorVenueIds } from './crossVenueVouchers';
import {
  computeStreaksByPlayer,
  decorateRowWithDivisionAndBadges,
  getCachedLeagueBoard,
  setCachedLeagueBoard,
} from './leaguePhase6';
import {
  readDbBoardSnapshot,
  writeDbBoardSnapshot,
} from './leaguePhase7';

export const LEAGUE_BOARD_SELECT = 'id, name, description, season, status, venue_id, venues, prize_pool, scoring_system, season_start, season_end, start_date, end_date, created_at';

/** Most points one player can take from one more event under these rules. */
export function maxPointsPerEvent(cfgInput, { fieldSize = 0, buyin = 0 } = {}) {
  const cfg = parseLeagueConfig(cfgInput);
  const field = Math.max(2, Number(fieldSize) || 0);
  const kos = Math.max(0, field - 1);
  const best = calculateEventPoints(
    { finish_position: 1, knockouts: cfg.per_knockout > 0 ? kos : 0, cashed: true, early_bird: true, entries: 1 },
    { ...cfg, version: cfg.version },
    { fieldSize: field, buyin, multiplier: 1 }
  );
  return best;
}

/** How many players are inside the championship cut (null: no fixed cut). */
export function cutLineCount(cfg, totalPlayers) {
  if (!cfg.championship_enabled) return null;
  if (cfg.championship_qualify_mode === 'top_pct') {
    return Math.max(1, Math.ceil((totalPlayers || 1) * ((cfg.championship_qualify_pct || 20) / 100)));
  }
  if (cfg.championship_qualify_mode === 'top_n_points' || cfg.championship_qualify_mode === 'weekly_winners_plus_top_n') {
    return cfg.championship_qualify_count || 18;
  }
  return null;
}

/**
 * Rank, movement, qualification, cut-line distance and CLINCHED. Pure.
 * A player is clinched when fewer players than the slots left below them
 * could still pass them if every remaining event went the chaser's way.
 */
export function rankBoard(standings, cfgInput, { eventsHeld = 0, maxPerEvent = 0, memberships = [] } = {}) {
  const cfg = parseLeagueConfig(cfgInput);
  const sorted = sortStandingsByTiebreakers(standings || [], cfg.tiebreakers);
  const total = sorted.length;
  const cutN = cutLineCount(cfg, total);
  const cancelled = Array.isArray(cfg.cancelled_weeks) ? cfg.cancelled_weeks.length : 0;
  const remaining = Math.max(0, (Number(cfg.planned_events) || 0) - cancelled - (Number(eventsHeld) || 0));
  const reach = remaining * Math.max(0, Number(maxPerEvent) || 0);
  const memberByKey = new Map((memberships || []).map(m => [resolvePlayerAlias(m.player_key, cfg.player_aliases), m]));
  const cutPoints = cutN && cutN <= total ? Number(sorted[cutN - 1]?.points) || 0 : null;

  return sorted.map((entry, idx) => {
    const rank = idx + 1;
    const member = memberByKey.get(entry.player_key) || null;
    const duesPaid = Boolean(member?.dues_paid);
    let qualified = isPlayerQualifiedForChampionship(entry, rank, total, cfg);
    if (qualified && cfg.dues_required_for_championship && Number(cfg.season_dues) > 0 && !duesPaid) qualified = false;
    const points = Number(entry.points) || 0;
    let clinched = false;
    if (cutN && rank <= cutN && qualified) {
      if (remaining === 0) {
        clinched = true;
      } else {
        let couldPass = 0;
        for (let j = idx + 1; j < sorted.length; j += 1) {
          if ((Number(sorted[j].points) || 0) + reach >= points) couldPass += 1;
        }
        clinched = couldPass <= cutN - rank;
      }
    }
    const prev = Number(entry.previous_rank);
    const rankDelta = Number.isFinite(prev) && prev > 0 ? prev - rank : null;
    const meetsMinEvents = (Number(entry.events_played) || 0) >= (Number(cfg.min_events_to_qualify) || 0);
    const meetsDues = !cfg.dues_required_for_championship || Number(cfg.season_dues) <= 0 || duesPaid;
    const semiFinalQualified = Boolean(
      cfg.semi_final_enabled
      && meetsMinEvents
      && meetsDues
      && rank <= (Number(cfg.semi_final_qualify_count) || 36)
    );
    return {
      rank,
      ...entry,
      rank_delta: rankDelta,
      qualified,
      semi_final_qualified: semiFinalQualified,
      clinched,
      points_from_cut: cutPoints !== null && rank > cutN ? Math.max(0, cutPoints - points) : null,
      championship_chips: cfg.championship_enabled ? computeChampionshipStack(points, cfg) : null,
      team_name: entry.team_name || member?.team_name || null,
      enrolled: member ? Boolean(member.enrolled) : null,
      dues_paid: member ? duesPaid : null,
    };
  });
}

function leaderBy(list, metric, extra = () => ({})) {
  let best = null;
  for (const s of list) {
    const v = Number(metric(s)) || 0;
    if (v <= 0) continue;
    if (!best || v > best.value) best = { s, value: v };
  }
  return best ? { player_key: best.s.player_key, player_name: best.s.player_name || 'Player', value: best.value, ...extra(best.s) } : null;
}

/**
 * Secondary awards from the same event rows: monthly mini-race, bounty
 * hunter, iron man (with longest attendance streak), final-table machine and
 * the week's biggest climber. Pure.
 */
export function secondaryAwards(eventRows, ranked, { now = new Date(), aliases = null } = {}) {
  const rows = (eventRows || []).map(r => ({ ...r, player_key: aliases ? resolvePlayerAlias(r.player_key, aliases) : r.player_key }));
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const names = new Map((ranked || []).map(s => [s.player_key, s.player_name]));
  const monthly = new Map();
  const dates = [...new Set(rows.map(r => r.event_date).filter(Boolean))].sort();
  const attended = new Map();
  for (const r of rows) {
    if (r.event_date && String(r.event_date).slice(0, 7) === month) {
      monthly.set(r.player_key, (monthly.get(r.player_key) || 0) + (Number(r.points) || 0));
    }
    if (r.event_date) {
      if (!attended.has(r.player_key)) attended.set(r.player_key, new Set());
      attended.get(r.player_key).add(r.event_date);
      if (!names.has(r.player_key)) names.set(r.player_key, r.player_name);
    }
  }
  const streak = (key) => {
    const set = attended.get(key) || new Set();
    let bestRun = 0; let run = 0;
    for (const d of dates) { run = set.has(d) ? run + 1 : 0; bestRun = Math.max(bestRun, run); }
    return bestRun;
  };
  const monthList = [...monthly.entries()].map(([player_key, points]) => ({ player_key, player_name: names.get(player_key), points }));
  const monthlyLeader = leaderBy(monthList, s => s.points, () => ({ month }));
  return {
    monthly_leader: monthlyLeader ? { ...monthlyLeader, points: monthlyLeader.value } : null,
    bounty_hunter: (() => { const w = leaderBy(ranked, s => s.knockouts); return w ? { ...w, knockouts: w.value } : null; })(),
    iron_man: (() => {
      const w = leaderBy(ranked, s => s.events_played, s => ({ streak: streak(s.player_key), perfect: dates.length > 0 && streak(s.player_key) === dates.length }));
      return w ? { ...w, events_played: w.value } : null;
    })(),
    final_table_machine: (() => { const w = leaderBy(ranked, s => s.final_tables); return w ? { ...w, final_tables: w.value } : null; })(),
    biggest_climber: (() => { const w = leaderBy(ranked, s => s.rank_delta); return w ? { ...w, rank_delta: w.value } : null; })(),
  };
}

/** Team leaderboard: each team's points are its members' points (or its best N). Pure. */
export function teamStandings(ranked, cfgInput) {
  const cfg = parseLeagueConfig(cfgInput);
  const teams = new Map();
  for (const s of ranked || []) {
    if (!s.team_name) continue;
    const t = teams.get(s.team_name) || { team_name: s.team_name, members: 0, scores: [], wins: 0, cashes: 0, knockouts: 0 };
    t.members += 1;
    t.scores.push(Number(s.points) || 0);
    t.wins += Number(s.wins) || 0;
    t.cashes += Number(s.cashes) || 0;
    t.knockouts += Number(s.knockouts) || 0;
    teams.set(s.team_name, t);
  }
  const n = Number(cfg.team_counting_scores) || 0;
  return [...teams.values()]
    .map(t => {
      const counted = n > 0 ? [...t.scores].sort((a, b) => b - a).slice(0, n) : t.scores;
      const { scores: _s, ...rest } = t;
      return { ...rest, points: counted.reduce((a, b) => a + b, 0) };
    })
    .sort((a, b) => b.points - a.points || b.wins - a.wins || a.team_name.localeCompare(b.team_name))
    .map((t, i) => ({ rank: i + 1, ...t }));
}

/**
 * Turnout and churn for the owner: per-event attendance, average field and
 * "at-risk regulars" (played at least 3 of the first events, missed the last
 * two). Pure. Explicitly excludes self-excluded, banned, or moved-out players
 * (`excludedKeys`) so rooms never market or send "We Miss You" prompts to RG-excluded patrons.
 */
export function attendanceInsights(eventRows, { aliases = null, excludedKeys = null } = {}) {
  const blocked = excludedKeys instanceof Set
    ? excludedKeys
    : (Array.isArray(excludedKeys) ? new Set(excludedKeys) : new Set());
  const byEvent = new Map();
  for (const r of eventRows || []) {
    if (!r.tournament_id) continue;
    const key = aliases ? resolvePlayerAlias(r.player_key, aliases) : r.player_key;
    const e = byEvent.get(r.tournament_id) || { tournament_id: r.tournament_id, event_date: r.event_date || null, players: new Set(), field_size: 0 };
    e.players.add(key);
    e.event_date = e.event_date || r.event_date || null;
    byEvent.set(r.tournament_id, e);
  }
  const events = [...byEvent.values()]
    .map(e => ({ tournament_id: e.tournament_id, event_date: e.event_date, players: e.players.size, _set: e.players }))
    .sort((a, b) => String(a.event_date || '').localeCompare(String(b.event_date || '')));
  const avg = events.length ? events.reduce((s, e) => s + e.players, 0) / events.length : 0;
  const trend = events.map((e, i) => ({ ...e, change: i ? e.players - events[i - 1].players : 0 }));
  const atRisk = [];
  if (events.length >= 5) {
    const lastTwo = events.slice(-2);
    const earlier = events.slice(0, -2);
    const counts = new Map();
    for (const e of earlier) for (const k of e._set) counts.set(k, (counts.get(k) || 0) + 1);
    const names = new Map((eventRows || []).map(r => [aliases ? resolvePlayerAlias(r.player_key, aliases) : r.player_key, r.player_name]));
    for (const [k, c] of counts) {
      if (blocked.has(k)) continue;
      if (c >= 3 && !lastTwo.some(e => e._set.has(k))) atRisk.push({ player_key: k, player_name: names.get(k) || 'Player', events_played: c });
    }
    atRisk.sort((a, b) => b.events_played - a.events_played);
  }
  const uniquePlayers = new Set();
  for (const e of events) for (const k of e._set) uniquePlayers.add(k);
  return {
    events: trend.map(({ _set, ...e }) => e),
    average_field: Math.round(avg * 10) / 10,
    unique_players: uniquePlayers.size,
    returning_rate: events.length >= 2 && uniquePlayers.size
      ? Math.round((([...uniquePlayers].filter(k => events.filter(e => e._set.has(k)).length >= 2).length) / uniquePlayers.size) * 100)
      : 0,
    at_risk_regulars: atRisk.slice(0, 50),
  };
}

/** Season prize ladder applied to the funded pool. Pure. */
export function seasonPayoutLadder(ranked, pool, cfgInput) {
  const cfg = parseLeagueConfig(cfgInput);
  const ladder = Array.isArray(cfg.payout_structure) ? cfg.payout_structure : [];
  const total = Math.max(0, Number(pool) || 0);
  const pctOf = (row) => Math.max(0, Number(row.pct ?? row.percent ?? row.percentage) || 0);
  // A ladder that adds up to more than 100% is scaled down so the season can
  // never pay out more than was funded (60/40/30 pays 46.15/30.77/23.08).
  const sumPct = ladder.reduce((s, row) => s + pctOf(row), 0);
  const scale = sumPct > 100 ? 100 / sumPct : 1;
  return ladder
    .map((row, i) => {
      const place = Number(row.place) || i + 1;
      const pct = Math.round(pctOf(row) * scale * 100) / 100;
      const player = ranked[place - 1] || null;
      return {
        place,
        pct,
        amount: Math.floor((total * pctOf(row) * scale) / 100),
        player_key: player?.player_key || null,
        player_name: player?.player_name || null,
      };
    })
    .filter(r => r.pct > 0);
}

/** Hall of Fame rows (season archives) for a venue, newest first. */
export async function readHallOfFame(supabase, venueIds) {
  const ids = [...new Set((venueIds || []).map(Number).filter(Number.isFinite))];
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from('commander_league_audit_log')
    .select('id, league_id, venue_id, payload, created_at')
    .eq('action', 'season_archived')
    .in('venue_id', ids)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data || []).filter(r => !r.payload?.practice).map(r => {
    const p = r.payload && typeof r.payload === 'object' ? r.payload : {};
    return {
      id: r.id,
      league_id: r.league_id,
      league_name: p.league_name || 'League',
      season_label: p.season || '',
      champion_key: p.champion?.player_key || null,
      champion_name: p.champion?.player_name || null,
      points: Number(p.champion?.points) || 0,
      prize_won: Number(p.champion?.prize) || 0,
      podium: Array.isArray(p.podium) ? p.podium : [],
      archived_at: r.created_at,
    };
  });
}

/** Championship titles per player key across a venue's archives. Pure. */
export function titleCounts(hallOfFame) {
  const counts = new Map();
  for (const h of hallOfFame || []) if (h.champion_key) counts.set(h.champion_key, (counts.get(h.champion_key) || 0) + 1);
  return counts;
}

/**
 * Read and assemble the full board for one league.
 * Options: sync (bring finished events in first), forceRecompute.
 */
export async function loadLeagueBoard(supabase, leagueOrId, { sync = true, forceRecompute = false, limit = 500, now = new Date(), includeIntegrity = true, useCache = false } = {}) {
  const cacheKey = typeof leagueOrId === 'object' ? leagueOrId?.id : leagueOrId;
  if (useCache && !sync && !forceRecompute && !includeIntegrity && cacheKey) {
    const cached = getCachedLeagueBoard(cacheKey);
    if (cached) {
      return {
        ...cached,
        standings: (cached.standings || []).slice(0, Math.max(1, Math.min(Number(limit) || 500, 5000))),
      };
    }
    const dbSnap = await readDbBoardSnapshot(supabase, cacheKey);
    if (dbSnap?.board) {
      setCachedLeagueBoard(cacheKey, dbSnap.board);
      return {
        ...dbSnap.board,
        standings: (dbSnap.board.standings || []).slice(0, Math.max(1, Math.min(Number(limit) || 500, 5000))),
      };
    }
  }
  let league = leagueOrId;
  if (!league || typeof league !== 'object') {
    const { data, error } = await supabase.from('commander_leagues').select(LEAGUE_BOARD_SELECT).eq('id', leagueOrId).maybeSingle();
    if (error) throw error;
    league = data;
  }
  if (!league) return null;
  const cfg = parseLeagueConfig(league.scoring_system);

  let syncError = null;
  if (sync) {
    try {
      await syncLeagueWithFinishedEvents(supabase, league, { forceRecompute });
    } catch (err) {
      syncError = err?.message || String(err);
      console.error('[leagueBoard] sync with finished events failed', syncError);
    }
  }

  const [{ rows: standings }, { rows: eventRows }, { rows: memberships }] = await Promise.all([
    readAllPages(
      () => supabase
        .from('commander_league_standings')
        .select('id, player_id, player_key, player_name, member_id, points, events_played, cashes, wins, earnings, knockouts, final_tables, previous_rank, best_finish, team_name, updated_at')
        .eq('league_id', league.id),
      { maxRows: 50000 }
    ),
    readAllPages(
      () => supabase
        .from('commander_league_event_results')
        .select('id, tournament_id, player_key, player_name, finish_position, points, knockouts, event_date, multiplier, withheld_amount')
        .eq('league_id', league.id),
      { maxRows: 100000 }
    ),
    readAllPages(
      () => supabase
        .from('commander_league_memberships')
        .select('id, player_key, player_id, player_name, team_name, enrolled, dues_paid, dues_amount, dues_paid_at')
        .eq('league_id', league.id),
      { maxRows: 50000 }
    ),
  ]);

  const tournamentIds = [...new Set(eventRows.map(r => r.tournament_id).filter(Boolean))];
  const fieldByEvent = new Map();
  for (const r of eventRows) fieldByEvent.set(r.tournament_id, (fieldByEvent.get(r.tournament_id) || 0) + 1);
  const maxField = Math.max(0, ...fieldByEvent.values());

  let tournaments = [];
  for (let i = 0; i < tournamentIds.length; i += 100) {
    const { data, error } = await supabase
      .from('commander_tournaments')
      .select('id, name, scheduled_start, ended_at, buyin_amount, venue_id')
      .in('id', tournamentIds.slice(i, i + 100));
    if (error) throw error;
    tournaments = tournaments.concat(data || []);
  }
  const maxBuyin = Math.max(0, ...tournaments.map(t => Number(t.buyin_amount) || 0));

  // Self-excluded or banned players and players moved to another division
  // come off the board: they take no rank, no qualifying spot, no seat and no
  // prize. A failed exclusion lookup fails closed for seating and payouts.
  const venueList = [league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])].filter(v => v !== null && v !== undefined);
  let excludedIds = [];
  let exclusionCheckFailed = false;
  try {
    const lists = await Promise.all([...new Set(venueList.map(String))].map(v => getExcludedPlayerIdsForVenue(supabase, v)));
    excludedIds = lists.flat();
  } catch (err) {
    exclusionCheckFailed = true;
    console.error('[leagueBoard] self-exclusion lookup failed', err?.message || err);
  }
  const removed = removedFromBoard(standings, { excludedIds, movedOut: cfg.moved_out });

  // Dues included with an active room membership: those players count as paid.
  if (cfg.dues_included_with_membership) {
    const memberIds = [...new Set(standings.map(s => s.member_id || (String(s.player_key).startsWith('m:') ? String(s.player_key).slice(2) : null)).filter(Boolean))];
    const userIds = [...new Set(standings.map(s => s.player_id).filter(Boolean))];
    const active = new Set();
    for (const [col, ids] of [['id', memberIds], ['user_id', userIds]]) {
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await supabase.from('commander_members')
          .select('id, user_id, membership_active')
          .in(col, ids.slice(i, i + 200))
          .eq('membership_active', true);
        if (error) throw error;
        for (const m of data || []) { active.add(`m:${m.id}`); if (m.user_id) active.add(`p:${m.user_id}`); }
      }
    }
    const have = new Set(memberships.map(m => m.player_key));
    for (const s of standings) {
      const covered = active.has(s.player_key) || (s.member_id && active.has(`m:${s.member_id}`)) || (s.player_id && active.has(`p:${s.player_id}`));
      if (!covered) continue;
      if (have.has(s.player_key)) {
        const m = memberships.find(x => x.player_key === s.player_key);
        if (!m.dues_paid) Object.assign(m, { dues_paid: true, dues_via: 'membership' });
      } else {
        memberships.push({ player_key: s.player_key, player_id: s.player_id, player_name: s.player_name, enrolled: true, dues_paid: true, dues_amount: 0, dues_via: 'membership' });
      }
    }
  }
  const live = standings.filter(s => !removed.has(s.player_key) && ((Number(s.events_played) || 0) > 0 || (Number(s.points) || 0) !== 0));
  // Rank the WHOLE board first: the cut line, player counts and the prize
  // ladder are season facts and must not shrink when a caller asks for fewer
  // rows (the public widget asks for 100 of a 300-player league).
  const allRanked = rankBoard(live, cfg, {
    eventsHeld: tournamentIds.length,
    maxPerEvent: maxPointsPerEvent(cfg, { fieldSize: maxField, buyin: maxBuyin }),
    memberships,
  });
  const cutN = cutLineCount(cfg, allRanked.length);
  const streakMap = computeStreaksByPlayer(eventRows, cfg.player_aliases);
  for (const row of allRanked) {
    Object.assign(row, decorateRowWithDivisionAndBadges(row, row.rank, cutN, cfg, streakMap));
  }
  const ranked = allRanked.slice(0, Math.max(1, Math.min(Number(limit) || 500, 5000)));

  const venueIds = [league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])];
  let hallOfFame = [];
  try {
    hallOfFame = await readHallOfFame(supabase, venueIds);
  } catch (err) {
    console.error('[leagueBoard] hall of fame read failed', err?.message || err);
  }
  const titles = titleCounts(hallOfFame);
  for (const s of allRanked) s.titles = titles.get(s.player_key) || 0;

  const withheld = eventRows.reduce((sum, r) => sum + (Number(r.withheld_amount) || 0), 0);
  const duesCollected = memberships.reduce((sum, m) => sum + (m.dues_paid ? Number(m.dues_amount) || 0 : 0), 0);
  const basePool = Number(league.prize_pool) || 0;
  const accrued = Math.round((withheld + (cfg.funding_source === 'dues' ? duesCollected : 0)) * 100) / 100;
  const pool = cfg.funding_source === 'withholding' || cfg.funding_source === 'dues' ? Math.max(basePool, accrued) : basePool;

  let auditRows = [];
  if (includeIntegrity) {
    const { data: aRows, error: aErr } = await supabase
      .from('commander_league_audit_log')
      .select('id, action, actor_name, summary, payload, created_at')
      .eq('league_id', league.id)
      .in('action', ['standings_finalized', 'standings_reopened', 'dispute_opened', 'dispute_resolved'])
      .order('created_at', { ascending: false })
      .limit(500);
    if (aErr) throw aErr;
    auditRows = aRows || [];
  }
  const finalization = finalizationState(auditRows, { now });
  const disputes = disputesFromAudit(auditRows);
  const tById = new Map(tournaments.map(t => [t.id, t]));
  const events = tournamentIds
    .map(id => {
      const t = tById.get(id) || {};
      const evRows = eventRows.filter(r => r.tournament_id === id);
      const winner = evRows.find(r => Number(r.finish_position) === 1);
      return {
        tournament_id: id,
        status: 'completed',
        name: t.name || 'Tournament',
        date: evRows[0]?.event_date || (t.scheduled_start ? String(t.scheduled_start).slice(0, 10) : null),
        players: evRows.length,
        buyin: Number(t.buyin_amount) || 0,
        multiplier: Number(evRows[0]?.multiplier) || 1,
        winner_name: winner?.player_name || null,
        points_awarded: evRows.reduce((s, r) => s + (Number(r.points) || 0), 0),
      };
    })
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const boardResult = {
    league,
    config: cfg,
    standings: ranked,
    summary: {
      total_events: tournamentIds.length,
      planned_events: cfg.planned_events,
      events_remaining: Math.max(0, cfg.planned_events - (cfg.cancelled_weeks?.length || 0) - tournamentIds.length),
      cancelled_weeks: cfg.cancelled_weeks || [],
      cut_line_tie: cutLineTie(allRanked, cutN, cfg.tiebreakers),
      exclusion_check_failed: exclusionCheckFailed,
      removed_count: removed.size,
      finalized: finalization.finalized,
      review_until: finalization.review_until,
      payable: finalization.payable,
      open_disputes: disputes.filter(d => d.status === 'open').length,
      total_players: allRanked.length,
      qualified_count: allRanked.filter(s => s.qualified).length,
      clinched_count: allRanked.filter(s => s.clinched).length,
      cut_line_rank: cutN,
      cut_line_points: cutN && cutN <= allRanked.length ? Number(allRanked[cutN - 1].points) || 0 : null,
      scoring_label: getScoringLabel(league.scoring_system),
      accrued_prize_pool: accrued,
      prize_pool: pool,
      dues_collected: duesCollected,
      dues_paid_count: memberships.filter(m => m.dues_paid).length,
      rules_locked: Boolean(cfg.rules_locked),
      rules_digest: cfg.rules_locked ? computeLockedRulesDigest(league) : null,
      semi_final_enabled: Boolean(cfg.semi_final_enabled),
      semi_final_qualify_count: cfg.semi_final_enabled ? cfg.semi_final_qualify_count : null,
      divisions_enabled: Boolean(cfg.divisions_enabled),
      silver_qualify_count: cfg.divisions_enabled ? cfg.silver_qualify_count : 0,
      wildcard_seats: Number(cfg.wildcard_seats) || 0,
      guest_policy: cfg.guest_policy || 'allow_all',
      automation: cfg.automation || null,
      parent_league_id: cfg.parent_league_id || null,
      sync_error: syncError ? 'Some Finished Events Could Not Be Brought In. Showing Stored Standings' : null,
    },
    secondary_awards: cfg.awards_enabled ? secondaryAwards(eventRows, allRanked, { now, aliases: cfg.player_aliases }) : null,
    team_standings: cfg.teams_enabled ? teamStandings(allRanked, cfg) : [],
    hall_of_fame: hallOfFame,
    events,
    payout_ladder: seasonPayoutLadder(allRanked, pool, cfg),
    memberships,
    event_rows: eventRows,
    removed: [...removed.entries()].map(([key, v]) => ({ player_key: key, player_name: standings.find(x => x.player_key === key)?.player_name || 'Player', ...v })),
    finalization,
    disputes,
  };
  // A board built without the exclusion check is never stored.
  if (useCache && !includeIntegrity && league?.id && !exclusionCheckFailed) {
    const fullSnap = { ...boardResult, standings: allRanked };
    setCachedLeagueBoard(league.id, fullSnap);
    writeDbBoardSnapshot(supabase, league.id, league.venue_id ?? null, fullSnap).catch(() => {});
  }
  return boardResult;
}

/**
 * Multi-Venue / Regional Circuit Rollup: aggregates player points, wins, cashes,
 * and events across a parent circuit league plus every feeder league linked via
 * `scoring_system.parent_league_id`.
 */
export async function loadRegionalCircuitStandings(supabase, parentLeagueId, { limit = 100 } = {}) {
  const { data: parent, error: pErr } = await supabase
    .from('commander_leagues')
    .select(LEAGUE_BOARD_SELECT)
    .eq('id', parentLeagueId)
    .maybeSingle();
  if (pErr) throw pErr;
  if (!parent) return null;

  const { data: feeders, error: fErr } = await supabase
    .from('commander_leagues')
    .select('id, name, venue_id, venues, status, scoring_system')
    .eq('scoring_system->>parent_league_id', String(parentLeagueId))
    .neq('status', 'cancelled')
    .limit(100);
  if (fErr) throw fErr;

  const parentVenueId = parent.venue_id
    ?? (Array.isArray(parent.venues) ? parent.venues.map(Number).find((n) => Number.isFinite(n) && n > 0) : null)
    ?? null;
  const nonPracticeFeeders = (feeders || []).filter((l) => !parseLeagueConfig(l.scoring_system).practice);

  const candidateFeederVenues = [
    ...new Set(
      nonPracticeFeeders
        .flatMap((l) => [l.venue_id, ...(Array.isArray(l.venues) ? l.venues : [])])
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0)
    ),
  ];

  const parentVenuesExplicit = [parentVenueId, ...(Array.isArray(parent.venues) ? parent.venues : [])]
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n > 0);
  let authorizedVenueSet = new Set(parentVenuesExplicit);
  if (parentVenueId && candidateFeederVenues.some((vid) => !authorizedVenueSet.has(vid))) {
    const operatorCheck = await sameOperatorVenueIds(supabase, parentVenueId, candidateFeederVenues);
    const allowedVenues = Array.isArray(operatorCheck) ? operatorCheck : (operatorCheck?.authorized || []);
    authorizedVenueSet = new Set([...authorizedVenueSet, ...allowedVenues]);
  }

  const feederList = nonPracticeFeeders.filter((l) => {
    if (parentVenuesExplicit.length === 0) return true;
    const lv = [l.venue_id, ...(Array.isArray(l.venues) ? l.venues : [])]
      .map((v) => Number(v))
      .filter((n) => Number.isInteger(n) && n > 0);
    return lv.length > 0 && lv.every((vid) => authorizedVenueSet.has(vid));
  });
  const allLeagueIds = [parent.id, ...feederList.map((l) => l.id)];

  const participatingVenues = [
    ...new Set(
      [
        parentVenueId,
        ...(Array.isArray(parent.venues) ? parent.venues : []),
        ...feederList.flatMap((l) => [l.venue_id, ...(Array.isArray(l.venues) ? l.venues : [])]),
      ]
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0)
    ),
  ];

  const excludedIds = new Set();
  let exclusionCheckFailed = false;
  const canQuerySelfExclusions =
    participatingVenues.length > 0
    && typeof supabase?.from?.('commander_self_exclusions')?.select?.('player_id')?.eq === 'function';
  if (canQuerySelfExclusions) {
    try {
      const lists = await Promise.all(
        participatingVenues.map((vid) => getExcludedPlayerIdsForVenue(supabase, vid))
      );
      for (const list of lists) {
        for (const exId of list || []) {
          if (exId !== undefined && exId !== null) excludedIds.add(String(exId));
        }
      }
    } catch (exErr) {
      exclusionCheckFailed = true;
      console.error('[leagueBoard] regional circuit self-exclusion lookup failed:', exErr?.message || exErr);
    }
  }

  if (exclusionCheckFailed) {
    return {
      parent_league: { id: parent.id, name: parent.name, season: parent.season || '' },
      feeder_leagues: feederList.map((l) => ({ id: l.id, name: l.name, venue_id: l.venue_id, status: l.status })),
      standings: [],
      total_players: 0,
      exclusion_check_failed: true,
    };
  }

  const { rows: standingRows } = await readAllPages(
    () => supabase
      .from('commander_league_standings')
      .select('id, league_id, player_key, player_id, member_id, player_name, points, events_played, cashes, wins, earnings, knockouts, final_tables, best_finish')
      .in('league_id', allLeagueIds),
    { maxRows: 50000 }
  );

  const cfg = parseLeagueConfig(parent.scoring_system);
  const removedKeys = removedFromBoard(standingRows || [], {
    excludedIds: [...excludedIds],
    movedOut: cfg.moved_out || {},
  });
  const isRowExcluded = (r, resolvedKey) => {
    if (removedKeys.has(r.player_key) || removedKeys.has(resolvedKey)) return true;
    const pid = r.player_id || (String(r.player_key || '').startsWith('p:') ? String(r.player_key).slice(2) : null);
    const mid = r.member_id || (String(r.player_key || '').startsWith('m:') ? String(r.player_key).slice(2) : null);
    if (pid && excludedIds.has(String(pid))) return true;
    if (mid && excludedIds.has(String(mid))) return true;
    if (String(resolvedKey || '').startsWith('p:') && excludedIds.has(String(resolvedKey).slice(2))) return true;
    if (String(resolvedKey || '').startsWith('m:') && excludedIds.has(String(resolvedKey).slice(2))) return true;
    return false;
  };

  const byPlayer = new Map();
  for (const r of standingRows || []) {
    if (!r?.player_key || ((Number(r.events_played) || 0) === 0 && (Number(r.points) || 0) === 0)) continue;
    const key = resolvePlayerAlias(r.player_key, cfg.player_aliases);
    if (isRowExcluded(r, key)) continue;
    const cur = byPlayer.get(key) || {
      player_key: key,
      player_id: null,
      member_id: null,
      player_name: null,
      points: 0,
      events_played: 0,
      cashes: 0,
      wins: 0,
      earnings: 0,
      knockouts: 0,
      final_tables: 0,
      best_finish: null,
      venues_played: new Set(),
    };
    cur.player_id = cur.player_id || r.player_id || null;
    cur.member_id = cur.member_id || r.member_id || null;
    cur.player_name = cur.player_name || r.player_name || 'Player';
    cur.points += Number(r.points) || 0;
    cur.events_played += Number(r.events_played) || 0;
    cur.cashes += Number(r.cashes) || 0;
    cur.wins += Number(r.wins) || 0;
    cur.earnings += Number(r.earnings) || 0;
    cur.knockouts += Number(r.knockouts) || 0;
    cur.final_tables += Number(r.final_tables) || 0;
    const bf = Number(r.best_finish);
    if (Number.isFinite(bf) && bf > 0) cur.best_finish = cur.best_finish === null ? bf : Math.min(cur.best_finish, bf);
    cur.venues_played.add(String(r.league_id));
    byPlayer.set(key, cur);
  }

  const sorted = sortStandingsByTiebreakers(
    [...byPlayer.values()].map(({ venues_played, ...rest }) => ({ ...rest, feeder_count: venues_played.size })),
    cfg.tiebreakers
  );

  return {
    parent_league: { id: parent.id, name: parent.name, season: parent.season || '' },
    feeder_leagues: feederList.map(l => ({ id: l.id, name: l.name, venue_id: l.venue_id, status: l.status })),
    standings: sorted.slice(0, Math.max(1, Math.min(Number(limit) || 100, 500))).map((row, idx) => ({
      rank: idx + 1,
      ...row,
    })),
    total_players: sorted.length,
  };
}
