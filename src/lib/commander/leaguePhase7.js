/**
 * Poker Leagues Phase 7 Core Library (2026-12-15)
 *
 * Pure domain helpers + DB-backed snapshot helpers:
 *   - Pre-Finale Readiness Gate (5 checks + W-2G >= $5,000 threshold alerts)
 *   - Owner Season Health Metrics (competitiveness, dues collection %, repeat retention %)
 *   - Post-Event Biggest Movers & Bubble Watch
 *   - All-Time Venue Career Leaderboard (cross-season aggregation)
 *   - Segmented Broadcast Audience Selector (honoring quiet hours + RG fail-closed)
 *   - Timed Early-Bird Check-In Window validator
 *   - DB-backed League Board Snapshot read/write/invalidate (`commander_league_board_snapshots`)
 *   - CSV formatter for public standings export
 */
import crypto from 'crypto';
import { parseLeagueConfig } from './leagueConfig';
import { isReportable, reportingThreshold } from './w2gRules';
import { nameKey } from './playerIdentity';

export const SNAPSHOT_TTL_MS = 5 * 60 * 1000; // 5 minutes
// Shape of the stored `snapshot` document: { etag, board }.
const SNAPSHOT_VERSION = 1;

/**
 * Normalize the return value of getExcludedPlayerIdsForVenue() (which returns
 * an Array<string>, or occasionally a Set in mocks) into a Set<string>.
 * Prevents the `instanceof Set` RG bypass bug permanently.
 */
export function normalizeExcludedIdsSet(raw) {
  if (raw instanceof Set) return new Set([...raw].map(String));
  if (Array.isArray(raw)) return new Set(raw.map(String));
  return new Set();
}

/**
 * RFC 7232 weak ETag comparison supporting `W/` prefixes and comma-separated lists.
 */
export function etagMatches(ifNoneMatchHeader, etag) {
  if (!ifNoneMatchHeader || !etag) return false;
  const clean = (s) => String(s || '').trim().replace(/^W\//i, '');
  const target = clean(etag);
  return String(ifNoneMatchHeader)
    .split(',')
    .some((part) => part.trim() === '*' || clean(part) === target);
}

export function computeBoardEtag(payload) {
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(payload || {}))
    .digest('hex')
    .slice(0, 24);
  return `"lb-${hash}"`;
}

export async function readDbBoardSnapshot(supabase, leagueId) {
  if (!supabase || !leagueId) return null;
  try {
    const { data, error } = await supabase
      .from('commander_league_board_snapshots')
      .select('league_id, board_version, snapshot, computed_at')
      .eq('league_id', leagueId)
      .maybeSingle();
    if (error) {
      console.warn('[leaguePhase7] snapshot read skipped:', error.message);
      return null;
    }
    if (!data || data.board_version !== SNAPSHOT_VERSION || !data.snapshot?.board) return null;
    const age = Date.now() - new Date(data.computed_at).getTime();
    if (!(age < SNAPSHOT_TTL_MS)) return null;
    return {
      etag: data.snapshot.etag,
      board: data.snapshot.board,
      computed_at: data.computed_at,
    };
  } catch (err) {
    console.warn('[leaguePhase7] snapshot read skipped:', err?.message || err);
    return null;
  }
}

export async function writeDbBoardSnapshot(supabase, leagueId, venueId, boardJson) {
  if (!supabase || !leagueId || !boardJson) return null;
  // venue_id is NOT NULL: a league with no home venue has no stored snapshot.
  const snapshotVenue = Number(venueId);
  if (!Number.isInteger(snapshotVenue) || snapshotVenue <= 0) return null;
  const etag = computeBoardEtag({
    league_id: leagueId,
    summary: boardJson.summary,
    standings: (boardJson.standings || []).slice(0, 100).map((s) => [s.rank, s.player_key, s.points, s.events_played, s.qualified, s.clinched]),
  });
  const nowIso = new Date().toISOString();
  try {
    const { error } = await supabase
      .from('commander_league_board_snapshots')
      .upsert(
        {
          league_id: leagueId,
          venue_id: snapshotVenue,
          board_version: SNAPSHOT_VERSION,
          snapshot: { etag, board: boardJson },
          computed_at: nowIso,
          updated_at: nowIso,
        },
        { onConflict: 'league_id' }
      );
    if (error) {
      console.warn('[leaguePhase7] snapshot write skipped:', error.message);
      return null;
    }
    return etag;
  } catch (err) {
    console.warn('[leaguePhase7] snapshot write skipped:', err?.message || err);
    return null;
  }
}

export async function invalidateDbBoardSnapshot(supabase, leagueId) {
  if (!supabase || !leagueId) return;
  try {
    const { error } = await supabase
      .from('commander_league_board_snapshots')
      .delete()
      .eq('league_id', leagueId);
    if (error) {
      console.warn('[leaguePhase7] snapshot invalidate skipped:', error.message);
    }
  } catch {
    // Non-blocking cache invalidation
  }
}

/**
 * Pre-Finale Readiness Gate (5 operational checks + W-2G >= $5,000 alerts).
 * Pure function.
 */
export function buildPreFinaleReadinessGate({
  board,
  disputes = [],
  unscoredEvents = [],
  duesMembers = [],
  payoutLadder = [],
  cfgInput = null,
} = {}) {
  const cfg = parseLeagueConfig(cfgInput || board?.league?.scoring_system || board?.config);
  const standings = Array.isArray(board?.standings) ? board.standings : [];
  const openDisputes = (disputes || []).filter((d) => String(d.status || 'open') === 'open');
  const pendingEvents = (unscoredEvents || []).filter((e) => !e.excluded && !e.scored && e.status === 'completed');

  const qualifiedPlayers = standings.filter((s) => s.qualified);
  const memberByKey = new Map((duesMembers || []).map((m) => [m.player_key, m]));
  const unpaidQualifiers = Number(cfg.season_dues) > 0
    ? qualifiedPlayers.filter((s) => !memberByKey.get(s.player_key)?.dues_paid)
    : [];

  const cutN = Number(board?.summary?.cut_line_rank) || 0;
  let cutLineTieCount = 0;
  if (cutN > 0 && standings.length > cutN) {
    const cutPts = Number(standings[cutN - 1]?.points) || 0;
    const nextPts = Number(standings[cutN]?.points) || 0;
    if (cutPts > 0 && cutPts === nextPts) {
      cutLineTieCount = standings.filter((s) => (Number(s.points) || 0) === cutPts).length;
    }
  }

  const promoThreshold = reportingThreshold('promotion');
  const w2gAlerts = (payoutLadder || [])
    .filter((row) => isReportable('promotion', Number(row.amount) || 0))
    .map((row) => ({
      place: row.place,
      amount: Number(row.amount) || 0,
      threshold: promoThreshold.amount,
      player_key: row.player_key || null,
      player_name: row.player_name || 'TBD',
      requires_w2g: true,
    }));

  const checks = [
    {
      id: 'unscored_events',
      key: 'unscored_events',
      label: 'All Completed Events Scored',
      status: pendingEvents.length === 0 ? 'pass' : 'fail',
      passed: pendingEvents.length === 0,
      count: pendingEvents.length,
      detail: pendingEvents.length === 0
        ? 'Every Completed Season Event Is Scored'
        : `${pendingEvents.length} Completed Event(s) Still Need Scoring`,
    },
    {
      id: 'open_disputes',
      key: 'open_disputes',
      label: 'Zero Open Scoring Disputes',
      status: openDisputes.length === 0 ? 'pass' : 'fail',
      passed: openDisputes.length === 0,
      count: openDisputes.length,
      detail: openDisputes.length === 0
        ? 'No Open Scoring Disputes'
        : `${openDisputes.length} Open Dispute(s) Must Be Resolved`,
    },
    {
      id: 'cut_line_ties',
      key: 'cut_line_ties',
      label: 'No Unresolved Cut-Line Ties',
      status: cutLineTieCount === 0 ? 'pass' : 'warn',
      passed: cutLineTieCount === 0,
      count: cutLineTieCount,
      detail: cutLineTieCount === 0
        ? 'Clean Separation At The Championship Cut Line'
        : `${cutLineTieCount} Players Tied On Points At The Cut Line`,
    },
    {
      id: 'qualifier_dues',
      key: 'qualifier_dues',
      label: 'Qualifier Season Dues Collected',
      status: unpaidQualifiers.length === 0 ? 'pass' : 'warn',
      passed: unpaidQualifiers.length === 0,
      count: unpaidQualifiers.length,
      detail: unpaidQualifiers.length === 0
        ? 'All Qualified Players Have Cleared Season Dues'
        : `${unpaidQualifiers.length} Qualified Player(s) Have Unpaid Season Dues`,
    },
    {
      id: 'w2g_tax_readiness',
      key: 'w2g_tax_readiness',
      label: 'W-2G Tax Reporting Readiness',
      status: w2gAlerts.length === 0 ? 'pass' : 'warn',
      passed: w2gAlerts.length === 0,
      count: w2gAlerts.length,
      detail: w2gAlerts.length === 0
        ? `No Single Season Payout Reaches The $${promoThreshold.amount.toLocaleString('en-US')} W-2G Threshold`
        : `${w2gAlerts.length} Payout Place(s) Reach $${promoThreshold.amount.toLocaleString('en-US')}+ And Require W-2G Paperwork`,
    },
  ];

  const blockerCount = checks.filter((c) => c.status === 'fail').length;
  const warningCount = checks.filter((c) => c.status === 'warn').length;

  return {
    ready: blockerCount === 0,
    blocker_count: blockerCount,
    warning_count: warningCount,
    checks,
    w2g_alerts: w2gAlerts,
    unpaid_qualifiers: unpaidQualifiers.map((u) => ({
      player_key: u.player_key,
      player_name: u.player_name,
      rank: u.rank,
      points: Number(u.points) || 0,
    })),
    qualified_count: qualifiedPlayers.length,
  };
}

/**
 * Owner Season Health Metrics (competitiveness, dues collection %, repeat retention %).
 * Pure function.
 */
export function buildSeasonHealthMetrics({
  board,
  memberships = [],
  eventRows = [],
  cfgInput = null,
} = {}) {
  const cfg = parseLeagueConfig(cfgInput || board?.league?.scoring_system || board?.config);
  const standings = Array.isArray(board?.standings) ? board.standings : [];
  const totalPlayers = standings.length;

  // Repeat retention: % of unique players who played >= 2 events
  const repeatPlayers = standings.filter((s) => (Number(s.events_played) || 0) >= 2).length;
  const repeatRetentionPct = totalPlayers > 0 ? Math.round((repeatPlayers / totalPlayers) * 100) : 0;

  // Dues collection rate
  const enrolledCount = memberships.filter((m) => m.enrolled).length || totalPlayers;
  const duesPaidCount = memberships.filter((m) => m.dues_paid).length;
  const duesCollectionPct = Number(cfg.season_dues) > 0 && enrolledCount > 0
    ? Math.min(100, Math.round((duesPaidCount / enrolledCount) * 100))
    : 100;

  // Competitiveness index (0-100): measures how tight the top 10 race is
  let competitivenessScore = 50;
  if (standings.length >= 2) {
    const topPts = Number(standings[0]?.points) || 0;
    const compareIdx = Math.min(standings.length - 1, 9);
    const tailPts = Number(standings[compareIdx]?.points) || 0;
    if (topPts > 0) {
      const ratio = Math.max(0, Math.min(1, tailPts / topPts));
      competitivenessScore = Math.round(ratio * 100);
    }
  }

  // Distinct event count and average field size
  const eventCounts = new Map();
  for (const r of eventRows || []) {
    if (!r?.tournament_id) continue;
    eventCounts.set(r.tournament_id, (eventCounts.get(r.tournament_id) || 0) + 1);
  }
  const fields = [...eventCounts.values()];
  const avgField = fields.length > 0
    ? Math.round((fields.reduce((a, b) => a + b, 0) / fields.length) * 10) / 10
    : 0;

  // Composite Season Health Score (0-100)
  const overallScore = Math.round(
    (repeatRetentionPct * 0.4) + (duesCollectionPct * 0.3) + (competitivenessScore * 0.3)
  );
  const grade = overallScore >= 85 ? 'A' : (overallScore >= 70 ? 'B' : (overallScore >= 55 ? 'C' : 'D'));
  const leaderGap = standings.length >= 2
    ? Math.max(0, (Number(standings[0]?.points) || 0) - (Number(standings[1]?.points) || 0))
    : 0;
  const raceCompetitiveness = competitivenessScore >= 65
    ? 'Tight Race'
    : (competitivenessScore >= 40 ? 'Competitive' : 'Runaway Leader');
  const oneAndDoneCount = Math.max(0, totalPlayers - repeatPlayers);

  return {
    overall_score: overallScore,
    grade,
    race_competitiveness: raceCompetitiveness,
    leader_gap: leaderGap,
    total_players: totalPlayers,
    enrolled_count: enrolledCount,
    repeat_players: repeatPlayers,
    one_and_done_count: oneAndDoneCount,
    repeat_retention_pct: repeatRetentionPct,
    dues_paid_count: duesPaidCount,
    dues_target_count: enrolledCount,
    dues_collection_pct: duesCollectionPct,
    competitiveness_score: competitivenessScore,
    events_scored: fields.length,
    average_field_size: avgField,
    prize_pool: Number(board?.summary?.prize_pool) || 0,
  };
}

/**
 * Post-Event Biggest Movers & Bubble Watch.
 * Pure function.
 */
export function buildBiggestMoversAndBubbleWatch(standings = [], cutLineRank = null, { limit = 5, shortNameFn = null } = {}) {
  const rows = Array.isArray(standings) ? standings : [];
  const fmt = (row) => {
    const label = shortNameFn ? shortNameFn(row.player_name) : (row.player_name || 'Player');
    return {
      rank: row.rank,
      name: label,
      player_name: label,
      points: Number(row.points) || 0,
      rank_delta: Number.isFinite(Number(row.rank_delta)) ? Number(row.rank_delta) : 0,
      qualified: Boolean(row.qualified),
      clinched: Boolean(row.clinched),
      points_from_cut: row.points_from_cut ?? null,
    };
  };

  const climbers = rows
    .filter((r) => Number(r.rank_delta) > 0)
    .sort((a, b) => Number(b.rank_delta) - Number(a.rank_delta) || a.rank - b.rank)
    .slice(0, limit)
    .map(fmt);

  const sliders = rows
    .filter((r) => Number(r.rank_delta) < 0)
    .sort((a, b) => Number(a.rank_delta) - Number(b.rank_delta) || a.rank - b.rank)
    .slice(0, limit)
    .map(fmt);

  const cutN = Number(cutLineRank) || 0;
  let bubbleWatch = [];
  if (cutN > 0 && rows.length > 0) {
    const startRank = Math.max(1, cutN - 2);
    const endRank = Math.min(rows.length, cutN + 3);
    const cutPts = Number(rows[cutN - 1]?.points) || 0;
    bubbleWatch = rows
      .filter((r) => r.rank >= startRank && r.rank <= endRank)
      .map((r) => ({
        ...fmt(r),
        position_vs_cut: r.rank <= cutN ? 'inside' : 'outside',
        gap_to_cut: r.rank <= cutN
          ? Math.max(0, (Number(r.points) || 0) - (Number(rows[cutN]?.points) || 0))
          : Math.max(0, cutPts - (Number(r.points) || 0)),
      }));
  }

  const newlyClinched = rows.filter((r) => r.clinched).slice(0, limit).map(fmt);
  const leader = rows.length > 0 ? fmt(rows[0]) : null;

  return {
    cut_line_rank: cutN || null,
    leader,
    biggest_climbers: climbers,
    top_climbers: climbers,
    biggest_sliders: sliders,
    newly_clinched: newlyClinched,
    bubble_watch: bubbleWatch,
    bubble_players: bubbleWatch,
  };
}

/**
 * All-Time Venue Career Leaderboard (aggregates across all seasons + Hall of Fame titles).
 * Pure function.
 */
export function buildAllTimeVenueLeaderboard({
  standingRows = [],
  hallOfFame = [],
  limit = 100,
  shortNameFn = null,
} = {}) {
  const titleByKey = new Map();
  const prizeByKey = new Map();
  for (const h of hallOfFame || []) {
    if (!h?.champion_key) continue;
    titleByKey.set(h.champion_key, (titleByKey.get(h.champion_key) || 0) + 1);
    const prize = Number(h.prize_won) || 0;
    if (prize > 0) {
      prizeByKey.set(h.champion_key, (prizeByKey.get(h.champion_key) || 0) + prize);
    }
  }

  const byPlayer = new Map();
  for (const r of standingRows || []) {
    if (!r?.player_key) continue;
    const pts = Number(r.points) || 0;
    const evs = Number(r.events_played) || 0;
    if (pts === 0 && evs === 0) continue;

    const cur = byPlayer.get(r.player_key) || {
      player_key: r.player_key,
      player_name: r.player_name || 'Player',
      career_points: 0,
      best_season_points: 0,
      career_earnings: 0,
      seasons_played: new Set(),
      events_played: 0,
      wins: 0,
      cashes: 0,
      final_tables: 0,
      knockouts: 0,
      championship_titles: titleByKey.get(r.player_key) || 0,
    };
    cur.player_name = cur.player_name || r.player_name || 'Player';
    cur.career_points += pts;
    if (pts > cur.best_season_points) cur.best_season_points = pts;
    cur.career_earnings += Number(r.earnings) || 0;
    if (r.league_id) cur.seasons_played.add(String(r.league_id));
    cur.events_played += evs;
    cur.wins += Number(r.wins) || 0;
    cur.cashes += Number(r.cashes) || 0;
    cur.final_tables += Number(r.final_tables) || 0;
    cur.knockouts += Number(r.knockouts) || 0;
    byPlayer.set(r.player_key, cur);
  }

  for (const [key, cur] of byPlayer.entries()) {
    const hofPrize = prizeByKey.get(key) || 0;
    if (cur.career_earnings === 0 && hofPrize > 0) {
      cur.career_earnings = hofPrize;
    }
  }

  const ranked = [...byPlayer.values()]
    .map(({ seasons_played, ...rest }) => ({
      ...rest,
      seasons_played: seasons_played.size,
      display_name: shortNameFn ? shortNameFn(rest.player_name) : rest.player_name,
    }))
    .sort((a, b) =>
      b.championship_titles - a.championship_titles
      || b.career_points - a.career_points
      || b.wins - a.wins
      || a.player_name.localeCompare(b.player_name)
    );

  return ranked.slice(0, Math.max(1, Math.min(Number(limit) || 100, 500))).map((row, idx) => ({
    rank: idx + 1,
    ...row,
  }));
}

/**
 * Quiet-hours evaluator (HH:MM in 24-hour format). Pure.
 */
export function isInQuietHours(nowMinutes, startHhmm = '22:00', endHhmm = '08:00') {
  const parse = (hhmm) => {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ''));
    return m ? (Number(m[1]) * 60 + Number(m[2])) : null;
  };
  const start = parse(startHhmm);
  const end = parse(endHhmm);
  if (start === null || end === null || start === end) return false;
  if (start < end) return nowMinutes >= start && nowMinutes < end;
  return nowMinutes >= start || nowMinutes < end;
}

/**
 * Segmented League Broadcast Audience Selector.
 * Segments: 'all_active' | 'bubble' | 'unpaid_dues' | 'qualifiers'
 * Respects RG self-exclusion (`excludedUserIds`) and player notification prefs + quiet hours.
 */
export function selectBroadcastSegment({
  segment = 'all_active',
  standings = [],
  memberships = [],
  prefsByUserId = new Map(),
  excludedUserIds = new Set(),
  cutLineRank = null,
  nowMinutes = 12 * 60,
} = {}) {
  const memberByKey = new Map((memberships || []).map((m) => [m.player_key, m]));
  const cutN = Number(cutLineRank) || 0;

  let candidates = [];
  if (segment === 'qualifiers') {
    candidates = standings.filter((s) => s.qualified);
  } else if (segment === 'bubble') {
    if (cutN > 0) {
      candidates = standings.filter((s) => s.rank >= Math.max(1, cutN - 3) && s.rank <= cutN + 5);
    } else {
      candidates = standings.slice(0, 10);
    }
  } else if (segment === 'unpaid_dues') {
    candidates = standings.filter((s) => !memberByKey.get(s.player_key)?.dues_paid);
  } else {
    candidates = standings;
  }

  const eligible = [];
  let skippedExcluded = 0;
  let skippedOptOut = 0;
  let skippedQuietHours = 0;

  for (const row of candidates) {
    const uid = row.player_id || (String(row.player_key || '').startsWith('p:') ? String(row.player_key).slice(2) : null);
    if (!uid) continue;
    if (excludedUserIds.has(String(uid))) {
      skippedExcluded += 1;
      continue;
    }
    const pref = prefsByUserId instanceof Map ? prefsByUserId.get(String(uid)) : prefsByUserId?.[String(uid)];
    if (pref) {
      const enabled = segment === 'bubble' ? pref.cutline_alerts_enabled !== false : pref.reminders_enabled !== false;
      if (!enabled) {
        skippedOptOut += 1;
        continue;
      }
      if (isInQuietHours(nowMinutes, pref.quiet_hours_start, pref.quiet_hours_end)) {
        skippedQuietHours += 1;
        continue;
      }
    }
    eligible.push({
      user_id: String(uid),
      player_key: row.player_key,
      player_name: row.player_name || 'Player',
      rank: row.rank,
      points: Number(row.points) || 0,
    });
  }

  return {
    segment,
    eligible,
    skipped_excluded: skippedExcluded,
    skipped_opt_out: skippedOptOut,
    skipped_quiet_hours: skippedQuietHours,
  };
}

/**
 * Timed Early-Bird Check-In Window Validator.
 * Returns true if checkInTime is <= scheduledStart - cutoffMinutes (or <= scheduledStart if cutoffMinutes is 0).
 */
export function isWithinEarlyBirdWindow(checkInTime, scheduledStart, cutoffMinutes = 15) {
  const ci = new Date(checkInTime).getTime();
  const start = new Date(scheduledStart).getTime();
  if (!Number.isFinite(ci) || !Number.isFinite(start)) return false;
  const cutoffMs = Math.max(0, Number(cutoffMinutes) || 0) * 60 * 1000;
  return ci <= (start - cutoffMs);
}

/**
 * CSV formatter for public redacted league standings (no PII, CSV-injection hardened).
 */
export function formatPublicStandingsCsv(standings = []) {
  const esc = (v) => {
    const s = String(v ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const header = ['Rank', 'Player', 'Points', 'Events', 'Wins', 'Qualified', 'Clinched', 'Team'];
  const lines = [header.join(',')];
  for (const s of standings || []) {
    lines.push([
      s.rank,
      s.name || s.player_name || 'Player',
      Number(s.points) || 0,
      Number(s.events_played) || 0,
      Number(s.wins) || 0,
      s.qualified ? 'Yes' : 'No',
      s.clinched ? 'Yes' : 'No',
      s.team_name || '',
    ].map(esc).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Automatic Cash-Session Close Hybrid League Points Hook (Phase 7 Hardening).
 * Called non-blockingly when a verified cash session ends at a venue.
 * Awards idempotent cash-hour league points for any active hybrid league at
 * that venue that configures `scoring_system.cash_points_per_hour > 0`.
 */
export async function awardCashSessionToHybridLeagues(supabase, { session, venueId, durationMinutes } = {}) {
  if (!supabase || !session?.id || !venueId) return { awarded_leagues: 0 };
  const mins = Math.max(0, Number(durationMinutes) || 0);
  if (mins <= 0) return { awarded_leagues: 0 };
  const vid = Number(venueId);
  if (!Number.isFinite(vid) || vid <= 0) return { awarded_leagues: 0 };

  try {
    const venueFilter = `venue_id.eq.${vid},venues.cs.[${vid}]`;
    const { data: leagues, error: lErr } = await supabase
      .from('commander_leagues')
      .select('id, name, scoring_system')
      .or(venueFilter)
      .eq('status', 'active')
      .limit(50);
    if (lErr || !leagues?.length) return { awarded_leagues: 0 };

    const hours = Math.round((mins / 60) * 100) / 100;
    const playerKey = session.member_id ? `m:${session.member_id}` : nameKey(session.player_name || 'Player');
    let awardedLeagues = 0;

    for (const league of leagues) {
      const cfg = parseLeagueConfig(league.scoring_system);
      if (cfg.practice) continue;
      const ptsPerHour = Number(cfg.cash_points_per_hour) || 0;
      if (ptsPerHour <= 0) continue;
      const pointsAwarded = Math.round(hours * ptsPerHour);
      if (pointsAwarded <= 0) continue;

      const tag = `[${String(session.id).slice(0, 8)}]`;
      const { data: existing, error: exErr } = await supabase
        .from('commander_league_adjustments')
        .select('id')
        .eq('league_id', league.id)
        .ilike('reason', `%${tag}%`)
        .limit(1)
        .maybeSingle();
      if (exErr || existing) continue;

      const { error: insErr } = await supabase
        .from('commander_league_adjustments')
        .insert({
          league_id: league.id,
          venue_id: vid,
          player_key: playerKey,
          member_id: session.member_id || null,
          player_name: session.player_name || 'Player',
          adjustment_type: 'cash_session',
          points_delta: pointsAwarded,
          events_delta: 0,
          wins_delta: 0,
          cashes_delta: 0,
          earnings_delta: 0,
          knockouts_delta: 0,
          reason: `Auto Cash Session Hybrid Points ${tag} (${hours}h x ${ptsPerHour}/hr)`,
          staff_name: 'System (Cash Session)',
        });
      if (!insErr) {
        awardedLeagues += 1;
        await invalidateDbBoardSnapshot(supabase, league.id);
      }
    }
    return { awarded_leagues: awardedLeagues };
  } catch (err) {
    console.warn('[leaguePhase7] auto cash session hook warning:', err?.message || err);
    return { awarded_leagues: 0 };
  }
}
