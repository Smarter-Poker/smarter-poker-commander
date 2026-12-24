/**
 * Poker Leagues Phase 6 Core Helpers
 * - Divisions (Championship / Silver / Wildcard) & Streak/Milestone Badges
 * - Automated Integrity Audit (Fuzzy Duplicate Player Detection, Unnoted Adjustments, Same-Day Dupes)
 * - Live "As-It-Stands" Projected Standings During Active Tournaments
 * - Mid-Season CSV Bulk Importer (Dry-Run Preview + Commit)
 * - Subscribable RFC 5545 .ics League Calendar Generator
 * - Sponsor ROI Summary & Privacy-Safe Metric Increments
 * - Quiet-Hours Compliance & In-Memory Snapshot Cache + Realtime Broadcast
 */

import { parseLeagueConfig, calculateEventPoints, resolvePlayerAlias } from './leagueConfig';

// ---------------------------------------------------------------------------
// 1. Divisions, Wildcards & Live Streak / Milestone Badges
// ---------------------------------------------------------------------------
export function computeStreaksByPlayer(eventRows, aliases = null) {
  const rows = (eventRows || []).map((r) => ({
    ...r,
    player_key: aliases ? resolvePlayerAlias(r.player_key, aliases) : r.player_key,
  }));
  const dates = [...new Set(rows.map((r) => r.event_date).filter(Boolean))].sort();
  const attended = new Map();
  for (const r of rows) {
    if (!r.event_date || !r.player_key) continue;
    if (!attended.has(r.player_key)) attended.set(r.player_key, new Set());
    attended.get(r.player_key).add(r.event_date);
  }
  const streaks = new Map();
  for (const [key, set] of attended.entries()) {
    let best = 0;
    let cur = 0;
    for (const d of dates) {
      if (set.has(d)) {
        cur += 1;
        if (cur > best) best = cur;
      } else {
        cur = 0;
      }
    }
    streaks.set(key, { best, current: cur });
  }
  return streaks;
}

export function decorateRowWithDivisionAndBadges(entry, rank, cutN, cfgInput, streakMap) {
  const cfg = parseLeagueConfig(cfgInput);
  const st = streakMap?.get(entry.player_key) || { best: 0, current: 0 };
  const wildcardCount = Number(cfg.wildcard_seats) || 0;
  const silverCount = cfg.divisions_enabled ? (Number(cfg.silver_qualify_count) || 20) : 0;

  let division = 'open';
  let wildcardSeat = false;
  if (entry.qualified) {
    division = 'championship';
  } else if (cutN && wildcardCount > 0 && rank > cutN && rank <= cutN + wildcardCount) {
    division = 'wildcard';
    wildcardSeat = true;
  } else if (cfg.divisions_enabled && cutN && rank > cutN + wildcardCount && rank <= cutN + wildcardCount + silverCount) {
    division = 'silver';
  }

  const badges = [];
  if (cfg.defending_champion_key && entry.player_key === cfg.defending_champion_key) {
    badges.push('Defending Champ');
  }
  if (st.best >= 4) badges.push('Ironman');
  if ((Number(entry.final_tables) || 0) >= 3) badges.push('Final Table Machine');
  if ((Number(entry.knockouts) || 0) >= 5) badges.push('Bounty Hunter');

  return {
    ...entry,
    division,
    wildcard_seat: wildcardSeat,
    streak_weeks: st.current,
    best_streak_weeks: st.best,
    defending_champion: Boolean(cfg.defending_champion_key && entry.player_key === cfg.defending_champion_key),
    badges,
  };
}

// ---------------------------------------------------------------------------
// 2. Automated Integrity & Duplicate-Identity Audit
// ---------------------------------------------------------------------------
function normalizeLooseName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildLeagueIntegrityAudit({ standings = [], eventRows = [], adjustments = [], aliases = {} } = {}) {
  const issues = [];
  const seenPairs = new Set();

  // 2a. Fuzzy duplicate player detection (same normalized name or first+last-initial match)
  const active = (standings || []).filter((s) => s?.player_key && s?.player_name);
  for (let i = 0; i < active.length; i += 1) {
    const a = active[i];
    const keyA = resolvePlayerAlias(a.player_key, aliases);
    const normA = normalizeLooseName(a.player_name);
    if (!normA) continue;
    const partsA = normA.split(' ');
    for (let j = i + 1; j < active.length; j += 1) {
      const b = active[j];
      const keyB = resolvePlayerAlias(b.player_key, aliases);
      if (keyA === keyB) continue;
      const normB = normalizeLooseName(b.player_name);
      if (!normB) continue;
      const partsB = normB.split(' ');

      const exactLoose = normA === normB;
      const initialMatch =
        partsA.length >= 2 &&
        partsB.length >= 2 &&
        partsA[0] === partsB[0] &&
        partsA[partsA.length - 1][0] === partsB[partsB.length - 1][0] &&
        (partsA[partsA.length - 1].length === 1 || partsB[partsB.length - 1].length === 1);

      if (exactLoose || initialMatch) {
        const pairId = [keyA, keyB].sort().join('|');
        if (seenPairs.has(pairId)) continue;
        seenPairs.add(pairId);
        // Prefer merging lower-activity key into higher-activity key
        const [target, source] = (Number(a.events_played) || 0) >= (Number(b.events_played) || 0) ? [a, b] : [b, a];
        issues.push({
          id: `dup:${pairId}`,
          type: 'duplicate_player',
          severity: 'warn',
          summary: `Possible Duplicate Player: "${source.player_name}" (${source.player_key}) And "${target.player_name}" (${target.player_key})`,
          source_key: source.player_key,
          target_key: target.player_key,
        });
      }
    }
  }

  // 2b. Large manual adjustments (>= 100 pts) with missing/trivial reason
  for (const adj of adjustments || []) {
    const delta = Math.abs(Number(adj.points_delta) || 0);
    const reason = String(adj.reason || '').trim();
    if (delta >= 100 && reason.length < 4) {
      issues.push({
        id: `adj:${adj.id || adj.player_key}`,
        type: 'unnoted_large_adjustment',
        severity: 'warn',
        summary: `Large Manual Adjustment (${adj.points_delta > 0 ? '+' : ''}${adj.points_delta} Pts For ${adj.player_name || adj.player_key}) Has No Explanation Note`,
      });
    }
  }

  // 2c. Same-day duplicate event scores (same player, same date, identical points across 2 tournament_ids)
  const byPlayerDate = new Map();
  for (const row of eventRows || []) {
    if (!row?.player_key || !row?.event_date || !row?.tournament_id) continue;
    const k = `${resolvePlayerAlias(row.player_key, aliases)}|${row.event_date}|${Number(row.points) || 0}`;
    const prev = byPlayerDate.get(k);
    if (prev && prev !== String(row.tournament_id)) {
      const id = `sameday:${k}`;
      if (!issues.some((x) => x.id === id)) {
        issues.push({
          id,
          type: 'duplicate_same_day_event',
          severity: 'info',
          summary: `${row.player_name || row.player_key} Has Identical ${row.points} Pt Scores On ${row.event_date} Across Multiple Events`,
        });
      }
    } else {
      byPlayerDate.set(k, String(row.tournament_id));
    }
  }

  return {
    issues: issues.slice(0, 50),
    checked_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 3. Live "As-It-Stands" Projected Standings During Active Tournament
// ---------------------------------------------------------------------------
export function computeLiveProjectedStandings({ board, activeTournament, liveEntries = [] } = {}) {
  if (!board || !activeTournament || !Array.isArray(liveEntries) || liveEntries.length === 0) {
    return { active: false, active_tournament_id: null, tournament_name: null, projected_standings: [] };
  }
  const cfg = parseLeagueConfig(board.config || board.league?.scoring_system);
  const fieldSize = liveEntries.length;
  const buyin = Number(activeTournament.buyin_amount) || 0;

  // Still-in players ordered by current_chips DESC take top places; eliminated keep their finish_position
  const remaining = liveEntries
    .filter((e) => e.status !== 'eliminated')
    .sort((a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0));

  const projectedDeltaByKey = new Map();
  const baseByKey = new Map((board.standings || []).map((s) => [s.player_key, s]));

  remaining.forEach((entry, idx) => {
    const projectedFinish = idx + 1;
    const memberId = entry.member_id || entry.metadata?.member_id || null;
    const key = entry.player_id
      ? `p:${entry.player_id}`
      : memberId
        ? `m:${memberId}`
        : `n:${normalizeLooseName(entry.player_name)}`;
    const resolvedKey = resolvePlayerAlias(key, cfg.player_aliases);
    const pts = calculateEventPoints(
      {
        finish_position: projectedFinish,
        knockouts: Number(entry.bounties_collected ?? entry.knockouts) || 0,
        cashed: projectedFinish <= Math.max(1, Math.ceil(fieldSize * 0.15)),
        early_bird: false,
      },
      cfg,
      { fieldSize, buyin, multiplier: 1 }
    );
    projectedDeltaByKey.set(resolvedKey, {
      projected_finish: projectedFinish,
      projected_event_points: pts,
      player_name: entry.player_name || baseByKey.get(resolvedKey)?.player_name || 'Player',
      current_chips: Number(entry.current_chips) || 0,
    });
  });

  const merged = (board.standings || []).map((s) => {
    const live = projectedDeltaByKey.get(s.player_key);
    const projectedPoints = (Number(s.points) || 0) + (live?.projected_event_points || 0);
    return {
      player_key: s.player_key,
      player_name: s.player_name,
      current_rank: s.rank,
      current_points: Number(s.points) || 0,
      projected_event_points: live?.projected_event_points || 0,
      projected_finish: live?.projected_finish || null,
      projected_points: projectedPoints,
      in_live_event: Boolean(live),
    };
  });

  for (const [k, live] of projectedDeltaByKey.entries()) {
    if (!baseByKey.has(k)) {
      merged.push({
        player_key: k,
        player_name: live.player_name,
        current_rank: null,
        current_points: 0,
        projected_event_points: live.projected_event_points,
        projected_finish: live.projected_finish,
        projected_points: live.projected_event_points,
        in_live_event: true,
      });
    }
  }

  merged.sort((a, b) => b.projected_points - a.projected_points || a.player_name.localeCompare(b.player_name));
  const projectedStandings = merged.slice(0, 50).map((row, idx) => ({
    ...row,
    projected_rank: idx + 1,
    projected_rank_delta: row.current_rank ? row.current_rank - (idx + 1) : null,
  }));

  return {
    active: true,
    active_tournament_id: activeTournament.id,
    tournament_name: activeTournament.name || 'Active League Tournament',
    players_remaining: remaining.length,
    field_size: fieldSize,
    projected_standings: projectedStandings,
  };
}

// ---------------------------------------------------------------------------
// 4. Mid-Season CSV Bulk Importer (Dry-Run Preview + Commit)
// ---------------------------------------------------------------------------
export function parseLeagueCsvImport(csvText, existingStandings = []) {
  const lines = String(csvText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const existingByName = new Map(
    (existingStandings || []).map((s) => [normalizeLooseName(s.player_name), s])
  );
  const preview_rows = [];
  const errors = [];
  let matched_count = 0;
  let new_count = 0;

  for (let i = 0; i < lines.length && preview_rows.length < 500; i += 1) {
    const raw = lines[i];
    const cols = raw.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    if (i === 0 && /player|name/i.test(cols[0]) && /point|pts/i.test(cols[1] || '')) {
      continue; // header row
    }
    const player_name = cols[0] || '';
    const points = Number(cols[1]);
    const events_played = cols[2] !== undefined && cols[2] !== '' ? Number(cols[2]) : 1;
    const wins = cols[3] !== undefined && cols[3] !== '' ? Number(cols[3]) : 0;
    const cashes = cols[4] !== undefined && cols[4] !== '' ? Number(cols[4]) : 0;

    if (!player_name || !Number.isFinite(points)) {
      errors.push(`Line ${i + 1}: Expected "player_name,points[,events,wins,cashes]"`);
      continue;
    }
    const norm = normalizeLooseName(player_name);
    const match = existingByName.get(norm) || null;
    if (match) matched_count += 1;
    else new_count += 1;

    preview_rows.push({
      player_name: player_name.slice(0, 80),
      player_key: match ? match.player_key : `n:${norm}`,
      matched: Boolean(match),
      points: Math.round(points),
      events_played: Math.max(0, Math.round(Number.isFinite(events_played) ? events_played : 1)),
      wins: Math.max(0, Math.round(Number.isFinite(wins) ? wins : 0)),
      cashes: Math.max(0, Math.round(Number.isFinite(cashes) ? cashes : 0)),
    });
  }

  return { preview_rows, matched_count, new_count, errors: errors.slice(0, 20) };
}

// ---------------------------------------------------------------------------
// 5. Subscribable RFC 5545 .ics League Calendar Feed
// ---------------------------------------------------------------------------
function escapeIcsText(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function formatIcsUtc(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

export function buildLeagueCalendarIcs(league, tournaments = [], venueName = 'Smarter.Poker Venue') {
  const nowStamp = formatIcsUtc(new Date().toISOString());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Smarter.Poker//Club Commander Leagues//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(league?.name || 'Poker League')}`,
  ];

  for (const t of tournaments || []) {
    const start = formatIcsUtc(t.scheduled_start);
    if (!start) continue;
    const endDate = new Date(new Date(t.scheduled_start).getTime() + 4 * 3600 * 1000);
    const end = formatIcsUtc(endDate.toISOString());
    lines.push(
      'BEGIN:VEVENT',
      `UID:league-${league.id}-event-${t.id}@commander.smarter.poker`,
      `DTSTAMP:${nowStamp}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:${escapeIcsText(t.name || league.name)}`,
      `LOCATION:${escapeIcsText(venueName)}`,
      `DESCRIPTION:${escapeIcsText(`${league.name}${league.season ? ` (${league.season})` : ''} - Live Standings: https://smarter.poker/hub/commander/leagues/${league.id}`)}`,
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

// ---------------------------------------------------------------------------
// 6. Sponsor ROI Aggregator & Quiet-Hours Compliance
// ---------------------------------------------------------------------------
export function summarizeSponsorRoi(cfgInput) {
  const cfg = parseLeagueConfig(cfgInput);
  const rawSurfaces = cfg.sponsor_metrics?.surfaces && typeof cfg.sponsor_metrics.surfaces === 'object'
    ? cfg.sponsor_metrics.surfaces
    : {};
  let totalImpressions = 0;
  let totalClicks = 0;
  const surfaces = Object.entries(rawSurfaces).map(([surface, counts]) => {
    const impressions = Math.max(0, Number(counts?.impressions) || 0);
    const clicks = Math.max(0, Number(counts?.clicks) || 0);
    totalImpressions += impressions;
    totalClicks += clicks;
    return {
      surface,
      impressions,
      clicks,
      ctr_pct: impressions > 0 ? Math.round((clicks / impressions) * 10000) / 100 : 0,
    };
  }).sort((a, b) => b.impressions - a.impressions);

  return {
    sponsor_name: cfg.sponsor?.name || null,
    totals: {
      impressions: totalImpressions,
      clicks: totalClicks,
      ctr_pct: totalImpressions > 0 ? Math.round((totalClicks / totalImpressions) * 10000) / 100 : 0,
    },
    surfaces,
    updated_at: cfg.sponsor_metrics?.updated_at || null,
  };
}

export function isInsideQuietHours(now = new Date(), startHHMM = '22:00', endHHMM = '08:00') {
  const parseMin = (str, fallback) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
    if (!m) return fallback;
    return Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2]));
  };
  const start = parseMin(startHHMM, 22 * 60);
  const end = parseMin(endHHMM, 8 * 60);
  if (start === end) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  if (start < end) return cur >= start && cur < end;
  return cur >= start || cur < end;
}

// ---------------------------------------------------------------------------
// 7. In-Memory Board Snapshot Cache + Non-Blocking Realtime Broadcast
// ---------------------------------------------------------------------------
const BOARD_CACHE = new Map();
const BOARD_CACHE_TTL_MS = 30_000;
const BOARD_CACHE_MAX = 150;

export function getCachedLeagueBoard(leagueId) {
  const hit = BOARD_CACHE.get(String(leagueId));
  if (!hit) return null;
  if (Date.now() - hit.at > BOARD_CACHE_TTL_MS) {
    BOARD_CACHE.delete(String(leagueId));
    return null;
  }
  return hit.board;
}

export function setCachedLeagueBoard(leagueId, board) {
  if (!leagueId || !board) return;
  if (BOARD_CACHE.size >= BOARD_CACHE_MAX) {
    const oldestKey = BOARD_CACHE.keys().next().value;
    if (oldestKey) BOARD_CACHE.delete(oldestKey);
  }
  BOARD_CACHE.set(String(leagueId), { at: Date.now(), board });
}

export function invalidateLeagueBoardCache(leagueId) {
  if (leagueId) BOARD_CACHE.delete(String(leagueId));
}

export async function broadcastLeagueUpdate(supabase, leagueId, reason = 'standings_updated') {
  if (!supabase || typeof supabase.channel !== 'function' || !leagueId) return false;
  try {
    const ch = supabase.channel(`league:${leagueId}:updated`);
    await ch.send({
      type: 'broadcast',
      event: 'league_updated',
      payload: { league_id: String(leagueId), reason, at: new Date().toISOString() },
    });
    if (typeof supabase.removeChannel === 'function') {
      await supabase.removeChannel(ch);
    }
    return true;
  } catch {
    return false;
  }
}
