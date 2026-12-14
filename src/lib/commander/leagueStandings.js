/**
 * League standings from finished tournaments (B-28, 2026-12-07; expanded 2026-12-13).
 *
 * Every finished event of a room counts toward each ACTIVE league of that room
 * whose season covers the event's business date and matches its event filter.
 *
 * Idempotent by construction: what one event gave one player in one league is
 * a row in commander_league_event_results, unique on
 * (league_id, tournament_id, player_key). Applying the same event again
 * replaces those rows with the same values, and the standings are REBUILT as
 * the aggregation of the rows (honoring Best-N or Drop-Lowest-Weeks rules),
 * never incremented. Walk-ins and venue members count (player_key).
 *
 * Supports legacy strings ('points', 'bounty', 'chips', 'custom'), legacy
 * scoring objects ({ participation, points_by_place, per_knockout }), AND
 * v2 structured league configurations (placement_table, field_linear,
 * logarithmic_gpi, bounty_ko, itm_percentage, bonuses, best_n_events,
 * drop_lowest_n, tiebreakers, and event filters).
 */
import { entryIdentity } from './playerIdentity';
import { businessDateKey, addDaysToKey, zonedTimeToDate, isDateKey } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { readAllPages } from './pagedRead';
import { parseLeagueConfig, calculateEventPoints, DEFAULT_TIEBREAKERS, resolvePlayerAlias } from './leagueConfig';

export const LEAGUE_PARTICIPATION_POINTS = 10;
export const LEAGUE_FINISH_POINTS = Object.freeze({ 1: 100, 2: 70, 3: 50, 4: 40, 5: 30, 6: 25, 7: 20, 8: 15, 9: 10 });
export const LEAGUE_POINTS_PER_KNOCKOUT = 25;

export function leagueScoring(league) {
  const sys = league?.scoring_system;
  const parsed = parseLeagueConfig(sys);

  // Preserve exact legacy shape and defaults for existing callers and tests
  if (sys && typeof sys === 'object' && !Array.isArray(sys)) {
    const byPlace = sys.points_by_place && typeof sys.points_by_place === 'object'
      ? sys.points_by_place
      : (parsed.points_by_place || LEAGUE_FINISH_POINTS);
    const isV2 = Boolean(sys.formula_type || sys.version === 2);
    return {
      mode: sys.mode === 'bounty' || sys.formula_type === 'bounty_ko' ? 'bounty' : 'points',
      participation: Number.isFinite(Number(sys.participation)) ? Number(sys.participation) : LEAGUE_PARTICIPATION_POINTS,
      byPlace,
      perKnockout: Number.isFinite(Number(sys.per_knockout)) ? Number(sys.per_knockout) : LEAGUE_POINTS_PER_KNOCKOUT,
      isV2,
      config: parsed,
    };
  }
  return {
    mode: sys === 'bounty' ? 'bounty' : 'points',
    participation: LEAGUE_PARTICIPATION_POINTS,
    byPlace: LEAGUE_FINISH_POINTS,
    perKnockout: LEAGUE_POINTS_PER_KNOCKOUT,
    isV2: false,
    config: parsed,
  };
}

/**
 * Collapse a finished event's entries to one row per person. Pure.
 * `reentryRule` 'first_entry_only' scores the player's first entry (by
 * registration time); otherwise the best finish of any entry counts.
 * `eventStart` (ISO) marks entries registered before it as early-bird.
 */
export function eventResultsByPlayer(entries, { reentryRule = 'best_finish_only', eventStart = null, aliases = null, leaderKeys = null } = {}) {
  const byKey = new Map();
  const startMs = eventStart ? Date.parse(eventStart) : NaN;
  const ordered = [...(entries || [])].sort((a, b) => {
    const ta = Date.parse(a?.registered_at || a?.created_at || '') || 0;
    const tb = Date.parse(b?.registered_at || b?.created_at || '') || 0;
    return ta - tb;
  });
  for (const e of ordered) {
    if (!e || e.status === 'cancelled' || e.status === 'alternate') continue;
    const raw = entryIdentity(e);
    if (!raw) continue;
    const key = aliases ? resolvePlayerAlias(raw.player_key, aliases) : raw.player_key;
    const id = { ...raw, player_key: key };
    const prev = byKey.get(key);
    const pos = Number(e.finish_position) > 0 ? Number(e.finish_position) : null;
    const paid = Number(e.payout_amount) > 0 ? Number(e.payout_amount) : 0;
    const kos = Number(e.bounties_collected) > 0 ? Number(e.bounties_collected) : 0;
    const regMs = Date.parse(e.registered_at || e.created_at || '');
    const early = Number.isFinite(startMs) && Number.isFinite(regMs) && regMs <= startMs;
    if (!prev) {
      byKey.set(key, {
        ...id, finish_position: pos, earnings: paid, knockouts: kos, leader_knockouts: 0, entries: 1,
        early_bird: early, entry_ids: [e.id],
      });
    } else {
      if (reentryRule !== 'first_entry_only') {
        prev.finish_position = prev.finish_position == null ? pos : (pos == null ? prev.finish_position : Math.min(prev.finish_position, pos));
      }
      prev.earnings += paid;
      prev.knockouts += kos;
      prev.entries += 1;
      prev.early_bird = prev.early_bird || early;
      prev.entry_ids.push(e.id);
      prev.player_id = prev.player_id || id.player_id;
      prev.member_id = prev.member_id || id.member_id;
      prev.player_name = prev.player_name || id.player_name;
    }
  }

  // "Target On Their Back" Leader Bounties: credit eliminator when a Top-3 league leader busts.
  if (leaderKeys && leaderKeys.size > 0) {
    const byEntryId = new Map();
    const byPlayerId = new Map();
    const byLowerName = new Map();
    for (const p of byKey.values()) {
      for (const eid of p.entry_ids || []) if (eid) byEntryId.set(String(eid), p);
      if (p.player_id) byPlayerId.set(String(p.player_id), p);
      if (p.player_name) byLowerName.set(String(p.player_name).trim().toLowerCase(), p);
    }
    const creditedPairs = new Set();
    for (const e of ordered) {
      if (!e || !e.eliminated_by || e.status === 'cancelled' || e.status === 'alternate') continue;
      const victimRaw = entryIdentity(e);
      if (!victimRaw) continue;
      const victimKey = aliases ? resolvePlayerAlias(victimRaw.player_key, aliases) : victimRaw.player_key;
      if (!leaderKeys.has(victimKey)) continue;
      const elimRef = String(e.eliminated_by).trim();
      const killer = byEntryId.get(elimRef)
        || byPlayerId.get(elimRef)
        || byKey.get(aliases ? resolvePlayerAlias(elimRef, aliases) : elimRef)
        || byLowerName.get(elimRef.toLowerCase());
      if (killer && killer.player_key !== victimKey) {
        const pairKey = `${killer.player_key}->${victimKey}:${e.id || ''}`;
        if (!creditedPairs.has(pairKey)) {
          creditedPairs.add(pairKey);
          killer.leader_knockouts = (killer.leader_knockouts || 0) + 1;
        }
      }
    }
  }

  return [...byKey.values()];
}

/** Count of real (not cancelled / alternate) entries, re-entries included. */
export function countEventEntries(entries) {
  return (entries || []).filter(e => e && e.status !== 'cancelled' && e.status !== 'alternate').length;
}

/**
 * League members (opt-in / paid leagues) and the guest rule. Pure.
 * Returns the results that score: members only, with finishing positions
 * compressed past guests when the league says so.
 */
export function applyEnrollment(results, config, memberKeys) {
  const mode = config?.enrollment_mode || 'auto';
  if (mode === 'auto' || !memberKeys) return results;
  const kept = results.filter(r => memberKeys.has(r.player_key));
  if (config.guest_rule !== 'compress_up') return kept;
  const placed = kept.filter(r => r.finish_position != null).sort((a, b) => a.finish_position - b.finish_position);
  const newPos = new Map(placed.map((r, i) => [r.player_key, i + 1]));
  return kept.map(r => (r.finish_position == null ? r : { ...r, finish_position: newPos.get(r.player_key) }));
}

/**
 * Deal / chop points policy. Pure. `deal` is commander_tournaments.settings
 * .approved_deal ({ players: [{ entry_id, chips }] }). Returns a map of
 * player_key -> { positions, share } where share is the placement points the
 * player is credited with in place of their own finish's placement points.
 */
export function chopPlacementShares(results, deal, rule, placementPointsFor) {
  if (!deal || !Array.isArray(deal.players) || deal.players.length < 2) return null;
  if (!rule || rule === 'official_order') return null;
  const byEntry = new Map();
  for (const r of results) for (const eid of r.entry_ids || []) byEntry.set(String(eid), r);
  const dealers = [];
  for (const p of deal.players) {
    const r = byEntry.get(String(p.entry_id ?? p.id ?? ''));
    if (r && !dealers.some(d => d.r.player_key === r.player_key)) dealers.push({ r, chips: Number(p.chips) || 0 });
  }
  if (dealers.length < 2) return null;
  const positions = dealers.map(d => d.r.finish_position).filter(p => p != null).sort((a, b) => a - b);
  const k = dealers.length;
  const slots = positions.length === k ? positions : Array.from({ length: k }, (_, i) => i + 1);
  const pts = slots.map(p => placementPointsFor(p));
  const out = new Map();
  if (rule === 'chip_leader_order') {
    const leader = [...dealers].sort((a, b) => b.chips - a.chips)[0];
    const rest = pts.slice(1);
    const restAvg = rest.length ? rest.reduce((s, v) => s + v, 0) / rest.length : 0;
    for (const d of dealers) out.set(d.r.player_key, d === leader ? pts[0] : restAvg);
  } else {
    const avg = pts.reduce((s, v) => s + v, 0) / pts.length;
    for (const d of dealers) out.set(d.r.player_key, avg);
  }
  return out;
}

export function pointsFor(result, scoring, eventContext = {}) {
  if (scoring?.isV2 && scoring?.config) {
    return calculateEventPoints(result, scoring.config, eventContext);
  }
  let pts = scoring.participation;
  if (scoring.mode === 'bounty') pts += (result.knockouts || 0) * scoring.perKnockout;
  else pts += Number(scoring.byPlace?.[result.finish_position] ?? scoring.byPlace?.[String(result.finish_position)] ?? 0) || 0;
  return Math.max(0, Math.round(pts));
}

/**
 * Sum event rows into standings rows, applying Best-N or Drop-Lowest-Weeks
 * season scoring rules when configured, then adding audited adjustments
 * (manual corrections, imported starting standings, cash-game / high-hand
 * points), which are never dropped by Best-N. Pure.
 */
export function standingsFromResults(rows, configInput = null, { adjustments = [] } = {}) {
  const cfg = configInput ? parseLeagueConfig(configInput) : null;
  const bestN = cfg ? Number(cfg.best_n_events || 0) : 0;
  const dropLowestN = cfg ? Number(cfg.drop_lowest_n || 0) : 0;

  const blank = (key) => ({
    player_key: key, player_id: null, member_id: null, player_name: null,
    points: 0, events_played: 0, cashes: 0, wins: 0, earnings: 0, knockouts: 0, final_tables: 0,
    _event_scores: [], _dated_scores: new Map(), _undated_scores: [],
    _best_finish: null, _adj: { points: 0, events: 0, wins: 0, cashes: 0, earnings: 0, knockouts: 0 },
  });
  const bestFlightPerDay = Boolean(cfg?.best_flight_per_day);
  const byKey = new Map();
  for (const r of rows || []) {
    const s = byKey.get(r.player_key) || blank(r.player_key);
    s.player_id = s.player_id || r.player_id || null;
    s.member_id = s.member_id || r.member_id || null;
    s.player_name = r.player_name || s.player_name;
    const pts = Number(r.points) || 0;
    if (bestFlightPerDay && r.event_date) {
      const dk = String(r.event_date).slice(0, 10);
      const prevBest = s._dated_scores.get(dk);
      if (prevBest === undefined || pts > prevBest) s._dated_scores.set(dk, pts);
    } else if (bestFlightPerDay) {
      s._undated_scores.push(pts);
    } else {
      s._event_scores.push(pts);
    }
    s.events_played += 1;
    if (r.cashed) s.cashes += 1;
    if (r.won) s.wins += 1;
    s.earnings += Number(r.earnings) || 0;
    s.knockouts += Number(r.knockouts) || 0;
    const fp = Number(r.finish_position);
    if (Number.isFinite(fp) && fp > 0) {
      s._best_finish = s._best_finish === null ? fp : Math.min(s._best_finish, fp);
      if (fp <= 9) s.final_tables += 1;
    }
    byKey.set(r.player_key, s);
  }
  for (const a of adjustments || []) {
    if (!a || !a.player_key) continue;
    const s = byKey.get(a.player_key) || blank(a.player_key);
    s.player_id = s.player_id || a.player_id || null;
    s.member_id = s.member_id || a.member_id || null;
    s.player_name = s.player_name || a.player_name || null;
    s._adj.points += Number(a.points_delta) || 0;
    s._adj.events += Number(a.events_delta) || 0;
    s._adj.wins += Number(a.wins_delta) || 0;
    s._adj.cashes += Number(a.cashes_delta) || 0;
    s._adj.earnings += Number(a.earnings_delta) || 0;
    s._adj.knockouts += Number(a.knockouts_delta) || 0;
    byKey.set(a.player_key, s);
  }

  return [...byKey.values()].map(s => {
    const scores = bestFlightPerDay
      ? [...s._dated_scores.values(), ...s._undated_scores]
      : s._event_scores;
    let counted = scores;
    if (bestN > 0 && scores.length > bestN) {
      counted = [...scores].sort((a, b) => b - a).slice(0, bestN);
    } else if (dropLowestN > 0 && scores.length > dropLowestN) {
      counted = [...scores].sort((a, b) => b - a).slice(0, scores.length - dropLowestN);
    }
    const totalPoints = counted.reduce((sum, v) => sum + v, 0) + s._adj.points;
    return {
      player_key: s.player_key,
      player_id: s.player_id,
      member_id: s.member_id,
      player_name: s.player_name,
      points: Math.round(totalPoints),
      events_played: Math.max(0, s.events_played + s._adj.events),
      cashes: Math.max(0, s.cashes + s._adj.cashes),
      wins: Math.max(0, s.wins + s._adj.wins),
      earnings: s.earnings + s._adj.earnings,
      knockouts: Math.max(0, s.knockouts + s._adj.knockouts),
      final_tables: s.final_tables,
      best_finish: s._best_finish,
    };
  });
}

/**
 * Rank each player had before the most recent scored event date (for the
 * movement arrows). Pure. Returns Map player_key -> previous rank.
 */
export function previousRanks(rows, configInput, { adjustments = [], tiebreakers } = {}) {
  const dates = [...new Set((rows || []).map(r => r.event_date).filter(Boolean))].sort();
  if (dates.length < 2) return new Map();
  const latest = dates[dates.length - 1];
  const before = (rows || []).filter(r => r.event_date && r.event_date < latest);
  const prior = sortStandingsByTiebreakers(standingsFromResults(before, configInput, { adjustments }), tiebreakers);
  return new Map(prior.map((s, i) => [s.player_key, i + 1]));
}

/**
 * Sort standing rows by Points DESC, then configured tiebreakers in priority order.
 */
export function sortStandingsByTiebreakers(standings, tiebreakers = DEFAULT_TIEBREAKERS) {
  const order = Array.isArray(tiebreakers) && tiebreakers.length > 0 ? tiebreakers : DEFAULT_TIEBREAKERS;
  return [...(standings || [])].sort((a, b) => {
    const ptsDiff = (Number(b.points) || 0) - (Number(a.points) || 0);
    if (ptsDiff !== 0) return ptsDiff;
    for (const tb of order) {
      let diff = 0;
      if (tb === 'wins') diff = (Number(b.wins) || 0) - (Number(a.wins) || 0);
      else if (tb === 'cashes') diff = (Number(b.cashes) || 0) - (Number(a.cashes) || 0);
      else if (tb === 'earnings') diff = (Number(b.earnings) || 0) - (Number(a.earnings) || 0);
      else if (tb === 'events_played') diff = (Number(b.events_played) || 0) - (Number(a.events_played) || 0);
      else if (tb === 'best_finish') {
        const af = Number(a.best_finish) > 0 ? Number(a.best_finish) : 999999;
        const bf = Number(b.best_finish) > 0 ? Number(b.best_finish) : 999999;
        diff = af - bf; // lower finish position is better
      }
      if (diff !== 0) return diff;
    }
    return String(a.player_name || '').localeCompare(String(b.player_name || ''));
  });
}

/**
 * The instants bounding a season in the venue's own time zone, with a day of
 * slack each side (the business-date check decides what actually counts).
 */
export function seasonWindowIso(league, timeZone) {
  const start = String(league?.season_start || league?.start_date || '').slice(0, 10);
  const end = String(league?.season_end || league?.end_date || '').slice(0, 10);
  const at = (key) => {
    const d = zonedTimeToDate(key, timeZone || 'America/Chicago', 0, 0);
    return d ? d.toISOString() : null;
  };
  return {
    since: isDateKey(start) ? at(addDaysToKey(start, -1)) : null,
    until: isDateKey(end) ? at(addDaysToKey(end, 2)) : null,
  };
}

const LEAGUE_SELECT = 'id, venue_id, venues, status, scoring_system, season_start, season_end, start_date, end_date';

function leagueVenueIds(league) {
  return [...new Set([league?.venue_id, ...(Array.isArray(league?.venues) ? league.venues : [])]
    .filter(v => v !== null && v !== undefined).map(Number).filter(Number.isFinite))];
}

/** Active league members (opt-in / paid leagues). Null means "everyone counts". */
export async function readMemberKeys(supabase, league, cfg) {
  if (!cfg || cfg.enrollment_mode === 'auto') return null;
  const { rows } = await readAllPages(
    () => supabase
      .from('commander_league_memberships')
      .select('id, player_key, enrolled, dues_paid')
      .eq('league_id', league.id),
    { maxRows: 50000 }
  );
  const keys = new Set();
  for (const m of rows) {
    if (!m.enrolled) continue;
    if (cfg.enrollment_mode === 'paid_only' && !m.dues_paid) continue;
    keys.add(resolvePlayerAlias(m.player_key, cfg.player_aliases));
  }
  return keys;
}

async function readEventOverride(supabase, leagueId, tournamentId) {
  const { data, error } = await supabase
    .from('commander_league_event_overrides')
    .select('excluded, points_multiplier')
    .eq('league_id', leagueId)
    .eq('tournament_id', tournamentId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * Cash-game hours and verified high hands as league points (hybrid leagues).
 * Returns adjustment-shaped rows so the standings sum treats them like any
 * other credited points. Only runs when the league turns either rate on.
 */
export async function hybridPointRows(supabase, league, cfg) {
  const perHour = Number(cfg?.cash_points_per_hour) || 0;
  const perHigh = Number(cfg?.high_hand_points) || 0;
  const maxDailyHours = Math.max(0, Number(cfg?.max_cash_hours_per_day) || 0);
  if (perHour <= 0 && perHigh <= 0) return [];
  const venues = leagueVenueIds(league);
  if (!venues.length) return [];
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, league.venue_id ?? venues[0]);
  const { since: startIso, until: endIso } = seasonWindowIso(league, timeZone);
  const byKey = new Map();
  const dailyHoursByKey = new Map();
  const resolveRowIdentity = (row) => {
    const meta = row?.metadata && typeof row.metadata === 'object'
      ? row.metadata
      : (row?.member_id ? { member_id: row.member_id } : null);
    const id = entryIdentity({ player_id: row.player_id, player_name: row.player_name, metadata: meta });
    if (!id) return null;
    return { ...id, player_key: resolvePlayerAlias(id.player_key, cfg.player_aliases) };
  };
  const credit = (id, pts) => {
    if (!id || pts <= 0) return;
    const cur = byKey.get(id.player_key) || {
      player_key: id.player_key,
      player_id: id.player_id,
      member_id: id.member_id || null,
      player_name: id.player_name,
      points_delta: 0,
    };
    cur.player_id = cur.player_id || id.player_id;
    cur.member_id = cur.member_id || id.member_id || null;
    cur.player_name = cur.player_name || id.player_name;
    cur.points_delta += pts;
    byKey.set(id.player_key, cur);
  };
  for (const venue of venues) {
    if (perHour > 0) {
      const { rows } = await readAllPages(() => {
        let q = supabase.from('commander_player_sessions')
          .select('id, player_id, player_name, metadata, total_time_minutes, check_in_at')
          .eq('venue_id', venue);
        if (startIso) q = q.gte('check_in_at', startIso);
        if (endIso) q = q.lt('check_in_at', endIso);
        return q;
      }, { maxRows: 100000 });
      for (const r of rows) {
        const id = resolveRowIdentity(r);
        if (!id) continue;
        let hrs = Math.max(0, (Number(r.total_time_minutes) || 0) / 60);
        if (hrs <= 0) continue;
        if (maxDailyHours > 0 && r.check_in_at) {
          const dayKey = businessDateKey(new Date(r.check_in_at), timeZone, rolloverHour);
          const bucketKey = `${id.player_key}|${dayKey}`;
          const used = dailyHoursByKey.get(bucketKey) || 0;
          const allowed = Math.max(0, maxDailyHours - used);
          hrs = Math.min(hrs, allowed);
          dailyHoursByKey.set(bucketKey, used + hrs);
        }
        if (hrs > 0) credit(id, hrs * perHour);
      }
    }
    if (perHigh > 0) {
      const { rows } = await readAllPages(() => {
        let q = supabase.from('commander_high_hands')
          .select('id, player_id, player_name, verified, created_at')
          .eq('venue_id', venue)
          .eq('verified', true);
        if (startIso) q = q.gte('created_at', startIso);
        if (endIso) q = q.lt('created_at', endIso);
        return q;
      }, { maxRows: 50000 });
      for (const r of rows) credit(resolveRowIdentity(r), perHigh);
    }
  }
  return [...byKey.values()].map(r => ({ ...r, points_delta: Math.round(r.points_delta) }));
}

/** Read everything the standings are built from. */
export async function readLeagueScoringInputs(supabase, league) {
  const cfg = parseLeagueConfig(league?.scoring_system);
  const [{ rows }, { rows: adjRows }, { rows: memberRows }] = await Promise.all([
    readAllPages(
      () => supabase
        .from('commander_league_event_results')
        .select('id, tournament_id, player_key, player_id, member_id, player_name, finish_position, points, cashed, won, earnings, knockouts, event_date, multiplier, withheld_amount, early_bird')
        .eq('league_id', league.id),
      { maxRows: 100000 }
    ),
    readAllPages(
      () => supabase
        .from('commander_league_adjustments')
        .select('id, player_key, player_id, member_id, player_name, adjustment_type, points_delta, events_delta, wins_delta, cashes_delta, earnings_delta, knockouts_delta, reason, staff_name, created_at')
        .eq('league_id', league.id),
      { maxRows: 50000 }
    ),
    readAllPages(
      () => supabase
        .from('commander_league_memberships')
        .select('id, player_key, player_id, member_id, player_name, team_name, enrolled, dues_paid, dues_amount, dues_paid_at')
        .eq('league_id', league.id),
      { maxRows: 50000 }
    ),
  ]);
  const hybrid = await hybridPointRows(supabase, league, cfg);
  return { cfg, rows, adjustments: [...adjRows, ...hybrid], memberships: memberRows };
}

async function rebuildLeagueStandings(supabase, leagueOrId) {
  let league = leagueOrId;
  if (!league || typeof league !== 'object') {
    const { data: lg, error: lgErr } = await supabase
      .from('commander_leagues')
      .select(LEAGUE_SELECT)
      .eq('id', leagueOrId)
      .maybeSingle();
    if (lgErr) throw lgErr;
    if (!lg) return 0;
    league = lg;
  }
  const leagueId = league.id;
  const { cfg, rows, adjustments, memberships } = await readLeagueScoringInputs(supabase, league);
  const standings = standingsFromResults(rows, cfg, { adjustments });
  const prev = previousRanks(rows, cfg, { adjustments, tiebreakers: cfg.tiebreakers });
  const teamByKey = new Map(memberships.filter(m => m.team_name).map(m => [resolvePlayerAlias(m.player_key, cfg.player_aliases), m.team_name]));
  const now = new Date().toISOString();
  if (standings.length) {
    const payload = standings.map(s => ({
      league_id: leagueId,
      ...s,
      previous_rank: prev.get(s.player_key) ?? null,
      team_name: teamByKey.get(s.player_key) ?? null,
      updated_at: now,
    }));
    for (let i = 0; i < payload.length; i += 500) {
      const { error: upErr } = await supabase
        .from('commander_league_standings')
        .upsert(payload.slice(i, i + 500), { onConflict: 'league_id,player_key' });
      if (upErr) throw upErr;
    }
  }
  // A player whose only event rows are gone (an event re-applied without them,
  // an excluded event, a merged duplicate) goes back to zero rather than keeping
  // points nothing supports. Rows from the app join that never played
  // (events_played 0) are left as they are.
  const keep = new Set(standings.map(s => s.player_key));
  const { rows: existing } = await readAllPages(
    () => supabase
      .from('commander_league_standings')
      .select('id, player_key, events_played, points')
      .eq('league_id', leagueId),
    { maxRows: 100000 }
  );
  const stale = existing
    .filter(r => !keep.has(r.player_key) && ((Number(r.events_played) || 0) > 0 || (Number(r.points) || 0) !== 0))
    .map(r => r.id);
  for (let i = 0; i < stale.length; i += 200) {
    const chunk = stale.slice(i, i + 200);
    const { error: zErr } = await supabase
      .from('commander_league_standings')
      .update({ points: 0, events_played: 0, cashes: 0, wins: 0, earnings: 0, knockouts: 0, final_tables: 0, best_finish: null, previous_rank: null, updated_at: now })
      .in('id', chunk);
    if (zErr) throw zErr;
  }
  return standings.length;
}

export { rebuildLeagueStandings };

function inSeason(league, dateKey) {
  const start = league.season_start || league.start_date;
  const end = league.season_end || league.end_date;
  if (start && dateKey < String(start).slice(0, 10)) return false;
  if (end && dateKey > String(end).slice(0, 10)) return false;
  return true;
}

export function matchesEventFilter(cfg, tournament, fieldSize, leagueId = null) {
  if (cfg.is_legacy) return true;
  if (cfg.event_filter === 'linked_events') {
    const linked = tournament?.settings?.league_ids;
    if (!Array.isArray(linked) || !linked.map(String).includes(String(leagueId))) return false;
  }
  if (cfg.min_players_for_points > 0 && fieldSize < cfg.min_players_for_points) return false;
  const buyin = Number(tournament?.buyin_amount) || 0;
  if (cfg.event_filter === 'min_buyin' && cfg.min_buyin_amount > 0 && buyin < cfg.min_buyin_amount) return false;
  // Buy-in division ceiling (e.g. "Daily Grind" under $200).
  if (cfg.max_buyin_amount > 0 && buyin >= cfg.max_buyin_amount) return false;
  if (cfg.event_filter === 'matching_game_type' && cfg.game_variant && cfg.game_variant !== 'Any') {
    const gt = String(tournament?.variant || tournament?.tournament_type || tournament?.name || '').toUpperCase();
    if (gt) {
      if (cfg.game_variant === 'NLH' && !gt.includes('NLH') && !gt.includes('HOLD') && !gt.includes('NO_LIMIT')) return false;
      if (cfg.game_variant === 'PLO' && !gt.includes('PLO') && !gt.includes('OMAHA')) return false;
      if (cfg.game_variant === 'Mixed' && !gt.includes('MIX') && !gt.includes('HORSE')) return false;
    }
  }
  return true;
}

/**
 * The league a tournament that is still being played counts toward: an ACTIVE
 * league of its room whose season covers the event's business date and whose
 * event filter it passes, by the same rules a finished event is applied with.
 * A league the event is linked to by hand comes first. Returns the league row
 * with its parsed `config`, or null when the room has none. Read only.
 */
export async function leagueForLiveTournament(supabase, t) {
  const venue = Number(t?.venue_id);
  if (!t || !Number.isFinite(venue)) return null;
  const { data, error } = await supabase
    .from('commander_leagues')
    .select('id, name, venue_id, venues, status, scoring_system, season_start, season_end, start_date, end_date, created_at')
    .or(`venue_id.eq.${venue},venues.cs.[${venue}]`)
    .eq('status', 'active')
    .order('created_at', { ascending: true })
    .limit(100);
  if (error) throw error;
  if (!data?.length) return null;
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, t.venue_id);
  const dateKey = businessDateKey(new Date(t.scheduled_start || t.actual_start || Date.now()), timeZone, rolloverHour);
  const linked = Array.isArray(t.settings?.league_ids) ? t.settings.league_ids.map(String) : [];
  const fits = data.map(league => ({ ...league, config: parseLeagueConfig(league.scoring_system) }))
    .filter(league => inSeason(league, dateKey) && matchesEventFilter(league.config, t, Number(t.current_entries) || 0, league.id));
  return fits.find(league => linked.includes(String(league.id))) || fits[0] || null;
}

async function removeEventRows(supabase, leagueId, tournamentId) {
  const { error } = await supabase.from('commander_league_event_results').delete()
    .eq('league_id', leagueId).eq('tournament_id', tournamentId);
  if (error) throw error;
}

/**
 * Score one finished event for one league. Pure apart from the inputs given.
 * Exported for the rule-change impact preview.
 */
export function scoreEventForLeague({ league, cfg, tournament, entries, memberKeys = null, override = null, dateKey = null, leaderKeys = null }) {
  const scoring = (cfg && !cfg.is_legacy) ? { isV2: true, config: cfg } : leagueScoring(league);
  const fullResults = eventResultsByPlayer(entries, {
    reentryRule: cfg.reentry_rule,
    eventStart: tournament.actual_start || tournament.scheduled_start || null,
    aliases: cfg.player_aliases,
    leaderKeys,
  });
  const fieldSize = cfg.field_size_basis === 'total_entries' ? countEventEntries(entries) : fullResults.length;
  if (!matchesEventFilter(cfg, tournament, fullResults.length, league.id)) return null;
  if (override?.excluded) return null;
  const multiplier = Number(override?.points_multiplier) > 0 ? Number(override.points_multiplier) : 1;
  const results = applyEnrollment(fullResults, cfg, memberKeys);
  const buyin = Number(tournament.buyin_amount) || 0;
  const eventContext = { fieldSize, buyin, multiplier };
  const ctxNoMult = { fieldSize, buyin, multiplier: 1 };
  const placementOnly = (pos) => {
    const base = { finish_position: null, knockouts: 0, cashed: false, entries: 2, early_bird: false };
    return pointsFor({ ...base, finish_position: pos }, scoring, ctxNoMult) - pointsFor(base, scoring, ctxNoMult);
  };
  const shares = chopPlacementShares(results, tournament?.settings?.approved_deal, cfg.deal_chop_rule, placementOnly);
  const withheldPer = cfg.funding_source === 'withholding'
    ? (buyin * (Number(cfg.withholding_pct) || 0)) / 100 + (Number(cfg.withholding_flat) || 0)
    : 0;
  return results.map(r => {
    const scored = { ...r, cashed: r.earnings > 0 };
    let pts = pointsFor(scored, scoring, eventContext);
    if (shares && shares.has(r.player_key)) {
      const own = placementOnly(r.finish_position);
      pts = Math.max(0, Math.round(pts + (shares.get(r.player_key) - own) * multiplier));
    }
    if (cfg.max_reentries > 0 && r.entries > 1 + cfg.max_reentries) pts = 0;
    return {
      league_id: league.id,
      tournament_id: tournament.id,
      venue_id: Number(tournament.venue_id),
      player_key: r.player_key,
      player_id: r.player_id,
      member_id: r.member_id,
      player_name: r.player_name,
      finish_position: r.finish_position,
      points: pts,
      cashed: r.earnings > 0,
      won: r.finish_position === 1,
      earnings: r.earnings,
      knockouts: r.knockouts,
      early_bird: Boolean(r.early_bird),
      event_date: dateKey,
      multiplier,
      withheld_amount: Math.round(withheldPer * r.entries * 100) / 100,
    };
  });
}

/**
 * Apply one finished tournament to every league it belongs to. Safe to call
 * any number of times. Returns { leagues: [ids], players }.
 * `onlyLeague` limits it to one league (used by the standings read).
 */
export async function applyTournamentToLeagues(supabase, tournamentId, { onlyLeague = null, timeZone = null, rolloverHour = null, rebuild = true } = {}) {
  const { data: t, error: tErr } = await supabase
    .from('commander_tournaments')
    .select('id, venue_id, status, scheduled_start, actual_start, ended_at, buyin_amount, tournament_type, variant, name, settings')
    .eq('id', tournamentId)
    .maybeSingle();
  if (tErr) throw tErr;
  if (!t || t.status !== 'completed') return { leagues: [], players: 0 };

  let leagues;
  if (onlyLeague) {
    leagues = [onlyLeague];
  } else {
    const venue = Number(t.venue_id);
    const { data, error } = await supabase
      .from('commander_leagues')
      .select(LEAGUE_SELECT)
      .or(`venue_id.eq.${venue},venues.cs.[${venue}]`)
      .eq('status', 'active')
      .limit(100);
    if (error) throw error;
    leagues = data || [];
  }
  if (!leagues.length) return { leagues: [], players: 0 };

  let tz = timeZone;
  let rh = rolloverHour;
  if (!tz || rh === null || rh === undefined) {
    const ctx = await fetchVenueBusinessContext(supabase, t.venue_id);
    tz = tz || ctx.timeZone;
    rh = rh ?? ctx.rolloverHour;
  }
  const dateKey = businessDateKey(new Date(t.scheduled_start || t.actual_start || t.ended_at || Date.now()), tz, rh);

  const { rows: entries } = await readAllPages(
    () => supabase
      .from('commander_tournament_entries')
      .select('id, player_id, player_name, metadata, status, finish_position, payout_amount, bounties_collected, eliminated_by, registered_at, created_at, is_reentry')
      .eq('tournament_id', t.id),
    { maxRows: 50000 }
  );
  const uniquePlayers = eventResultsByPlayer(entries).length;

  const applied = [];
  for (const league of leagues) {
    if (!inSeason(league, dateKey)) continue;
    const cfg = parseLeagueConfig(league.scoring_system);
    let leaderKeys = null;
    if (cfg.leader_bounty_bonus > 0) {
      const { data: topRows, error: topErr } = await supabase
        .from('commander_league_standings')
        .select('player_key, points')
        .eq('league_id', league.id)
        .gt('points', 0)
        .order('points', { ascending: false })
        .limit(3);
      if (topErr) {
        console.warn('[leagueStandings] leader bounty lookup error:', topErr.message || topErr);
      } else if (Array.isArray(topRows) && topRows.length > 0) {
        leaderKeys = new Set(topRows.map(r => resolvePlayerAlias(r.player_key, cfg.player_aliases)).filter(Boolean));
      }
    }
    const override = await readEventOverride(supabase, league.id, t.id);
    const memberKeys = await readMemberKeys(supabase, league, cfg);
    const rows = scoreEventForLeague({ league, cfg, tournament: t, entries, memberKeys, override, dateKey, leaderKeys });
    if (!rows) {
      // Not (or no longer) a scoring event for this league: an exclusion or a
      // tightened filter takes its rows out.
      await removeEventRows(supabase, league.id, t.id);
      if (rebuild) await rebuildLeagueStandings(supabase, league);
      continue;
    }
    const now = new Date().toISOString();
    const stamped = rows.map(r => ({ ...r, updated_at: now }));
    if (stamped.length) {
      const { error } = await supabase
        .from('commander_league_event_results')
        .upsert(stamped, { onConflict: 'league_id,tournament_id,player_key' });
      if (error) throw error;
    }
    // Drop rows for people no longer in this event (a cancelled entry, a guest).
    // Stale rows are found in JS and deleted by id. Player keys carry free
    // text (walk-in names with quotes, commas or backslashes) and must never
    // be spliced into a PostgREST filter string.
    const { error: delErr } = await deleteRowsNotIn(supabase, league.id, t.id, stamped.map(r => r.player_key));
    if (delErr) throw delErr;
    if (rebuild) await rebuildLeagueStandings(supabase, league);
    applied.push(league.id);
    // A newly finished event (the completion hooks, not a season re-sync)
    // tells players what changed for them.
    if (!onlyLeague && rebuild) {
      try {
        const { sendLeagueAlerts } = await import('./leagueAlerts');
        await sendLeagueAlerts(supabase, league, t.id);
      } catch (alertErr) {
        console.error('[leagueStandings] league alerts failed', alertErr?.message || alertErr);
      }
    }
  }
  return { leagues: applied, players: uniquePlayers };
}

/**
 * Bring one league up to date with every finished event of its rooms in its
 * season. Called on the standings read so events finished before this code
 * existed (or whose hook failed) still count. Idempotent.
 * Pass `{ forceRecompute: true }` after editing scoring rules, dates, event
 * overrides, members or merges to re-score every event in the season and
 * purge events outside the updated rules.
 */
export async function syncLeagueWithFinishedEvents(supabase, league, { forceRecompute = false } = {}) {
  if (!league || (!forceRecompute && league.status !== 'active')) return { events: 0 };
  const venues = leagueVenueIds(league);
  const { rows: done } = await readAllPages(
    () => supabase
      .from('commander_league_event_results')
      .select('id, tournament_id, event_date')
      .eq('league_id', league.id),
    { maxRows: 100000 }
  );
  // Rows written before the season-operations columns existed carry no event
  // date (and no knockouts or entry counts): re-apply those events once so
  // older leagues get movement arrows, awards and streaks too.
  const stale = new Set(done.filter(r => !r.event_date).map(r => r.tournament_id));
  const applied = forceRecompute ? new Set() : new Set(done.map(r => r.tournament_id).filter(t => !stale.has(t)));
  const start = league.season_start || league.start_date;
  let events = 0;
  const matchedIds = new Set();
  let readWasTruncated = false;

  for (const venue of venues) {
    const { timeZone: venueTz } = await fetchVenueBusinessContext(supabase, venue);
    const win = seasonWindowIso(league, venueTz);
    const sinceIso = start ? win.since : null;
    // Bounded on BOTH ends of the season (with a day of slack; inSeason()
    // decides the edge cases), so a long-running room is not re-read back to
    // its first tournament on every staff view.
    const { rows: ts, truncated } = await readAllPages(() => {
      let q = supabase
        .from('commander_tournaments')
        .select('id, ended_at')
        .eq('venue_id', venue)
        .eq('status', 'completed');
      if (sinceIso) q = q.gte('scheduled_start', sinceIso);
      if (win.until) q = q.lte('scheduled_start', win.until);
      return q;
    }, { maxRows: 20000 });
    if (truncated) readWasTruncated = true;
    const toProcess = (ts || []).filter(t => !applied.has(t.id));
    if (!toProcess.length) continue;
    const { timeZone: tz, rolloverHour: rh } = await fetchVenueBusinessContext(supabase, venue);
    for (const t of toProcess) {
      const r = await applyTournamentToLeagues(supabase, t.id, { onlyLeague: league, timeZone: tz, rolloverHour: rh, rebuild: false });
      if (r.leagues.length) {
        events += 1;
        matchedIds.add(t.id);
      }
    }
  }

  // On forceRecompute, remove event results for tournaments that no longer qualify
  // (e.g. season dates narrowed or min_buyin raised).
  // Never delete results on a partial read: an event the read did not reach
  // is unknown, not "no longer qualifying".
  if (forceRecompute && readWasTruncated) {
    console.error('[leagueStandings] season tournament read was truncated; stale-result cleanup skipped', league.id);
  }
  if (forceRecompute && !readWasTruncated) {
    const priorTournamentIds = [...new Set(done.map(r => r.tournament_id).filter(Boolean))];
    const removedIds = priorTournamentIds.filter(tid => !matchedIds.has(tid));
    for (let i = 0; i < removedIds.length; i += 100) {
      const chunk = removedIds.slice(i, i + 100);
      const { error: rmErr } = await supabase
        .from('commander_league_event_results')
        .delete()
        .eq('league_id', league.id)
        .in('tournament_id', chunk);
      if (rmErr) throw rmErr;
    }
  }

  if (events || forceRecompute || stale.size) {
    await rebuildLeagueStandings(supabase, league);
  }
  return { events };
}

/** Ids of an event's stored rows whose player is no longer in it. Pure. */
export function staleEventRowIds(existingRows, keepKeys) {
  const keep = new Set(keepKeys || []);
  return (existingRows || []).filter(r => !keep.has(r.player_key)).map(r => r.id);
}

async function deleteRowsNotIn(supabase, leagueId, tournamentId, keepKeys) {
  let data;
  try {
    ({ rows: data } = await readAllPages(() => supabase.from('commander_league_event_results')
      .select('id, player_key').eq('league_id', leagueId).eq('tournament_id', tournamentId), { maxRows: 20000 }));
  } catch (error) {
    return { error };
  }
  const ids = staleEventRowIds(data, keepKeys);
  for (let i = 0; i < ids.length; i += 200) {
    const { error: dErr } = await supabase.from('commander_league_event_results').delete().in('id', ids.slice(i, i + 200));
    if (dErr) return { error: dErr };
  }
  return { error: null };
}

/**
 * The league's coming events: scheduled tournaments at its rooms, inside the
 * season, that its event filter would score (field size is unknown yet, so
 * the minimum-players rule is not applied). Excluded events are left out and
 * a major's multiplier is shown.
 */
export async function upcomingLeagueEvents(supabase, league, { now = new Date(), limit = 20 } = {}) {
  const cfg = parseLeagueConfig(league.scoring_system);
  const venues = leagueVenueIds(league);
  if (!venues.length) return [];
  const { until } = seasonWindowIso(league);
  let q = supabase.from('commander_tournaments')
    .select('id, name, scheduled_start, buyin_amount, status, venue_id, settings, variant, tournament_type')
    .in('venue_id', venues)
    .in('status', ['scheduled', 'registration'])
    .gte('scheduled_start', now.toISOString())
    .order('scheduled_start', { ascending: true })
    .limit(200);
  if (until) q = q.lte('scheduled_start', until);
  const { data, error } = await q;
  if (error) throw error;
  const eligible = (data || []).filter(t => matchesEventFilter(cfg, t, Number.MAX_SAFE_INTEGER, league.id));
  const ids = eligible.map(t => t.id);
  const overrides = new Map();
  if (ids.length) {
    const { data: ov, error: oErr } = await supabase.from('commander_league_event_overrides')
      .select('tournament_id, excluded, points_multiplier, label').eq('league_id', league.id).in('tournament_id', ids);
    if (oErr) throw oErr;
    for (const o of ov || []) overrides.set(o.tournament_id, o);
  }
  return eligible
    .filter(t => !overrides.get(t.id)?.excluded)
    .slice(0, limit)
    .map(t => {
      const o = overrides.get(t.id);
      return {
        id: t.id,
        name: o?.label || t.name || 'League Event',
        scheduled_start: t.scheduled_start,
        buyin: Number(t.buyin_amount) || 0,
        status: t.status,
        multiplier: Number(o?.points_multiplier) || 1,
      };
    });
}

/**
 * Every completed tournament at the league's rooms inside its season window,
 * scored or not. The rule-change preview needs the unscored ones too: a
 * loosened filter brings events IN, which a preview of only the scored
 * events can never show.
 */
export async function seasonTournamentIds(supabase, league) {
  const ids = new Set();
  let truncated = false;
  for (const venue of leagueVenueIds(league)) {
    const { timeZone } = await fetchVenueBusinessContext(supabase, venue);
    const win = seasonWindowIso(league, timeZone);
    const r = await readAllPages(() => {
      let q = supabase.from('commander_tournaments').select('id').eq('venue_id', venue).eq('status', 'completed');
      if (win.since) q = q.gte('scheduled_start', win.since);
      if (win.until) q = q.lte('scheduled_start', win.until);
      return q;
    }, { maxRows: 20000 });
    for (const t of r.rows) ids.add(t.id);
    if (r.truncated) truncated = true;
  }
  return { ids: [...ids], truncated };
}

