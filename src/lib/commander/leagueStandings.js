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
import { businessDateKey } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { readAllPages } from './pagedRead';
import { parseLeagueConfig, calculateEventPoints, DEFAULT_TIEBREAKERS } from './leagueConfig';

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

/** Collapse a finished event's entries to one row per person. Pure. */
export function eventResultsByPlayer(entries) {
  const byKey = new Map();
  for (const e of entries || []) {
    if (!e || e.status === 'cancelled' || e.status === 'alternate') continue;
    const id = entryIdentity(e);
    if (!id) continue;
    const prev = byKey.get(id.player_key);
    const pos = Number(e.finish_position) > 0 ? Number(e.finish_position) : null;
    const paid = Number(e.payout_amount) > 0 ? Number(e.payout_amount) : 0;
    const kos = Number(e.bounties_collected) > 0 ? Number(e.bounties_collected) : 0;
    if (!prev) {
      byKey.set(id.player_key, { ...id, finish_position: pos, earnings: paid, knockouts: kos });
    } else {
      prev.finish_position = prev.finish_position == null ? pos : (pos == null ? prev.finish_position : Math.min(prev.finish_position, pos));
      prev.earnings += paid;
      prev.knockouts += kos;
      prev.player_id = prev.player_id || id.player_id;
      prev.member_id = prev.member_id || id.member_id;
      prev.player_name = prev.player_name || id.player_name;
    }
  }
  return [...byKey.values()];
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
 * season scoring rules when configured. Pure.
 */
export function standingsFromResults(rows, configInput = null) {
  const cfg = configInput ? parseLeagueConfig(configInput) : null;
  const bestN = cfg ? Number(cfg.best_n_events || 0) : 0;
  const dropLowestN = cfg ? Number(cfg.drop_lowest_n || 0) : 0;

  const byKey = new Map();
  for (const r of rows || []) {
    const s = byKey.get(r.player_key) || {
      player_key: r.player_key, player_id: null, member_id: null, player_name: null,
      points: 0, events_played: 0, cashes: 0, wins: 0, earnings: 0,
      _event_scores: [], _best_finish: null,
    };
    s.player_id = s.player_id || r.player_id || null;
    s.member_id = s.member_id || r.member_id || null;
    s.player_name = r.player_name || s.player_name;
    const pts = Number(r.points) || 0;
    s._event_scores.push(pts);
    s.events_played += 1;
    if (r.cashed) s.cashes += 1;
    if (r.won) s.wins += 1;
    s.earnings += Number(r.earnings) || 0;
    const fp = Number(r.finish_position);
    if (Number.isFinite(fp) && fp > 0) {
      s._best_finish = s._best_finish === null ? fp : Math.min(s._best_finish, fp);
    }
    byKey.set(r.player_key, s);
  }

  return [...byKey.values()].map(s => {
    const scores = s._event_scores;
    let counted = scores;
    if (bestN > 0 && scores.length > bestN) {
      counted = [...scores].sort((a, b) => b - a).slice(0, bestN);
    } else if (dropLowestN > 0 && scores.length > dropLowestN) {
      counted = [...scores].sort((a, b) => b - a).slice(0, scores.length - dropLowestN);
    }
    const totalPoints = counted.reduce((sum, v) => sum + v, 0);
    return {
      player_key: s.player_key,
      player_id: s.player_id,
      member_id: s.member_id,
      player_name: s.player_name,
      points: totalPoints,
      events_played: s.events_played,
      cashes: s.cashes,
      wins: s.wins,
      earnings: s.earnings,
    };
  });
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

function inSeason(league, dateKey) {
  const start = league.season_start || league.start_date;
  const end = league.season_end || league.end_date;
  if (start && dateKey < String(start).slice(0, 10)) return false;
  if (end && dateKey > String(end).slice(0, 10)) return false;
  return true;
}

function matchesEventFilter(league, tournament, fieldSize) {
  const cfg = parseLeagueConfig(league?.scoring_system);
  if (cfg.is_legacy) return true;
  if (cfg.min_players_for_points > 0 && fieldSize < cfg.min_players_for_points) return false;
  if (cfg.event_filter === 'min_buyin' && cfg.min_buyin_amount > 0) {
    const buyin = Number(tournament?.buyin_amount) || 0;
    if (buyin < cfg.min_buyin_amount) return false;
  }
  if (cfg.event_filter === 'matching_game_type' && cfg.game_variant && cfg.game_variant !== 'Any') {
    const gt = String(tournament?.tournament_type || tournament?.name || '').toUpperCase();
    if (gt) {
      if (cfg.game_variant === 'NLH' && !gt.includes('NLH') && !gt.includes('HOLD') && !gt.includes('NO_LIMIT')) return false;
      if (cfg.game_variant === 'PLO' && !gt.includes('PLO') && !gt.includes('OMAHA')) return false;
      if (cfg.game_variant === 'Mixed' && !gt.includes('MIX') && !gt.includes('HORSE')) return false;
    }
  }
  return true;
}

/**
 * The league a tournament that is still being played counts toward: the first
 * ACTIVE league of its room whose season covers the event's business date and
 * whose event filter it passes, by the same rules a finished event is applied
 * with. Null when the room has none. Read only.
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
  return data.find(league => inSeason(league, dateKey) && matchesEventFilter(league, t, Number(t.current_entries) || 0)) || null;
}

async function rebuildLeagueStandings(supabase, leagueId, scoringSystem = null) {
  let sys = scoringSystem;
  if (sys === null) {
    const { data: lg, error: lgErr } = await supabase
      .from('commander_leagues')
      .select('scoring_system')
      .eq('id', leagueId)
      .maybeSingle();
    if (lgErr) throw lgErr;
    sys = lg?.scoring_system ?? null;
  }
  const { rows } = await readAllPages(
    () => supabase
      .from('commander_league_event_results')
      .select('id, player_key, player_id, member_id, player_name, finish_position, points, cashed, won, earnings')
      .eq('league_id', leagueId),
    { maxRows: 100000 }
  );
  const standings = standingsFromResults(rows, sys);
  const now = new Date().toISOString();
  if (standings.length) {
    const { error: upErr } = await supabase
      .from('commander_league_standings')
      .upsert(standings.map(s => ({ league_id: leagueId, ...s, updated_at: now })), { onConflict: 'league_id,player_key' });
    if (upErr) throw upErr;
  }
  // A player whose only event rows are gone (an event re-applied without them)
  // goes back to zero rather than keeping points nothing supports. Rows from
  // the app join that never played (events_played 0) are left as they are.
  const keep = new Set(standings.map(s => s.player_key));
  const { rows: existing } = await readAllPages(
    () => supabase
      .from('commander_league_standings')
      .select('id, player_key, events_played')
      .eq('league_id', leagueId)
      .gt('events_played', 0),
    { maxRows: 100000 }
  );
  const stale = existing.filter(r => !keep.has(r.player_key)).map(r => r.id);
  for (let i = 0; i < stale.length; i += 200) {
    const chunk = stale.slice(i, i + 200);
    const { error: zErr } = await supabase
      .from('commander_league_standings')
      .update({ points: 0, events_played: 0, cashes: 0, wins: 0, earnings: 0, updated_at: now })
      .in('id', chunk);
    if (zErr) throw zErr;
  }
  return standings.length;
}

/**
 * Apply one finished tournament to every league it belongs to. Safe to call
 * any number of times. Returns { leagues: [ids], players }.
 * `onlyLeague` limits it to one league (used by the standings read).
 */
export async function applyTournamentToLeagues(supabase, tournamentId, { onlyLeague = null, timeZone = null, rolloverHour = null, rebuild = true } = {}) {
  const { data: t, error: tErr } = await supabase
    .from('commander_tournaments')
    .select('id, venue_id, status, scheduled_start, actual_start, ended_at, buyin_amount, tournament_type, name')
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
      .select('id, venue_id, venues, status, scoring_system, season_start, season_end, start_date, end_date')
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
      .select('id, player_id, player_name, metadata, status, finish_position, payout_amount, bounties_collected')
      .eq('tournament_id', t.id),
    { maxRows: 50000 }
  );
  const results = eventResultsByPlayer(entries);
  const eventContext = {
    fieldSize: results.length,
    buyin: Number(t.buyin_amount) || 0,
  };

  const applied = [];
  for (const league of leagues) {
    const eligible = inSeason(league, dateKey) && matchesEventFilter(league, t, results.length);
    if (!eligible) continue;
    const scoring = leagueScoring(league);
    const now = new Date().toISOString();
    const rows = results.map(r => ({
      league_id: league.id,
      tournament_id: t.id,
      venue_id: Number(t.venue_id),
      player_key: r.player_key,
      player_id: r.player_id,
      member_id: r.member_id,
      player_name: r.player_name,
      finish_position: r.finish_position,
      points: pointsFor({ ...r, cashed: r.earnings > 0 }, scoring, eventContext),
      cashed: r.earnings > 0,
      won: r.finish_position === 1,
      earnings: r.earnings,
      updated_at: now,
    }));
    if (rows.length) {
      const { error } = await supabase
        .from('commander_league_event_results')
        .upsert(rows, { onConflict: 'league_id,tournament_id,player_key' });
      if (error) throw error;
    }
    // Drop rows for people no longer in this event (a cancelled entry).
    const keys = rows.map(r => r.player_key);
    let del = supabase.from('commander_league_event_results').delete()
      .eq('league_id', league.id).eq('tournament_id', t.id);
    if (keys.length) del = del.not('player_key', 'in', `(${keys.map(k => `"${String(k).replace(/"/g, '')}"`).join(',')})`);
    const { error: delErr } = await del;
    if (delErr) throw delErr;
    if (rebuild) await rebuildLeagueStandings(supabase, league.id, league.scoring_system);
    applied.push(league.id);
  }
  return { leagues: applied, players: results.length };
}

/**
 * Bring one league up to date with every finished event of its rooms in its
 * season. Called on the standings read so events finished before this code
 * existed (or whose hook failed) still count. Idempotent.
 * Pass `{ forceRecompute: true }` after editing scoring rules or dates to
 * re-score every event in the season and purge events outside the updated rules.
 */
export async function syncLeagueWithFinishedEvents(supabase, league, { forceRecompute = false } = {}) {
  if (!league || (!forceRecompute && league.status !== 'active')) return { events: 0 };
  const venues = new Set([league.venue_id, ...(Array.isArray(league.venues) ? league.venues : [])]
    .filter(v => v !== null && v !== undefined).map(Number).filter(Number.isFinite));
  const { rows: done } = await readAllPages(
    () => supabase
      .from('commander_league_event_results')
      .select('id, tournament_id')
      .eq('league_id', league.id),
    { maxRows: 100000 }
  );
  const applied = forceRecompute ? new Set() : new Set(done.map(r => r.tournament_id));
  const start = league.season_start || league.start_date;
  let events = 0;
  const matchedIds = new Set();

  for (const venue of venues) {
    let q = supabase
      .from('commander_tournaments')
      .select('id')
      .eq('venue_id', venue)
      .eq('status', 'completed')
      .order('ended_at', { ascending: false })
      .limit(300);
    // A day of slack either side of the season start; inSeason() decides.
    if (start) q = q.gte('scheduled_start', new Date(new Date(`${String(start).slice(0, 10)}T00:00:00Z`).getTime() - 86400000).toISOString());
    const { data: ts, error } = await q;
    if (error) throw error;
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
  if (forceRecompute) {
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

  if (events || forceRecompute) {
    await rebuildLeagueStandings(supabase, league.id, league.scoring_system);
  }
  return { events };
}
