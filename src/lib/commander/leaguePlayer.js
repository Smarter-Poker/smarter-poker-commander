/**
 * The player's own season (2026-12-13, leagues phase 4): rank history,
 * "what do I need", head-to-head rivals, season projections, badges and
 * alerts. Pure functions over the stored league rows.
 */
import { parseLeagueConfig, calculateEventPoints } from './leagueConfig';
import { standingsFromResults, sortStandingsByTiebreakers } from './leagueStandings';

/** Rank after each event date, oldest first. Pure. */
export function rankHistory(rows, configInput, playerKey, { adjustments = [], names = new Map() } = {}) {
  const cfg = parseLeagueConfig(configInput);
  const dates = [...new Set((rows || []).map(r => r.event_date).filter(Boolean))].sort();
  const out = [];
  for (const d of dates) {
    const upTo = rows.filter(r => r.event_date && r.event_date <= d);
    const ranked = sortStandingsByTiebreakers(standingsFromResults(upTo, cfg, { adjustments }), cfg.tiebreakers);
    const idx = ranked.findIndex(s => s.player_key === playerKey);
    const mine = rows.filter(r => r.event_date === d && r.player_key === playerKey);
    if (!mine.length && idx < 0) continue;
    for (const m of mine.length ? mine : [null]) {
      out.push({
        event_date: d,
        tournament_id: m?.tournament_id || null,
        tournament_name: m ? (names.get(m.tournament_id) || 'Tournament') : null,
        finish_position: m?.finish_position ?? null,
        // A week the player sat out is marked, not shown as a "+0" result.
        played: Boolean(m),
        points: m ? Number(m.points) || 0 : null,
        rank_after: idx >= 0 ? idx + 1 : null,
      });
    }
  }
  return out;
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

/**
 * What finish next week moves this player inside the cut, assuming the
 * player on the cut line only collects attendance points. Pure.
 */
export function neededForCut(ranked, playerKey, configInput, { cutN = null, fieldSize = 20, buyin = 0, eventsRemaining = 1 } = {}) {
  const cfg = parseLeagueConfig(configInput);
  if (!cutN || !Array.isArray(ranked) || !ranked.length) return null;
  const me = ranked.find(r => r.player_key === playerKey);
  if (!me) return null;
  if (me.clinched) return { cut_rank: cutN, points_to_cut: 0, finish_needed_next: null, message: `You Have Clinched A Spot In The Top ${cutN}` };
  if (eventsRemaining <= 0) return { cut_rank: cutN, points_to_cut: null, finish_needed_next: null, message: 'The Regular Season Is Over' };
  const cutPlayer = ranked[Math.min(cutN, ranked.length) - 1];
  if (me.rank <= cutN) {
    const chaser = ranked[cutN];
    const cushion = chaser ? (Number(me.points) || 0) - (Number(chaser.points) || 0) : null;
    return { cut_rank: cutN, points_to_cut: 0, finish_needed_next: null, message: cushion !== null ? `You Are Inside The Top ${cutN} With A ${cushion} Pt Cushion` : `You Are Inside The Top ${cutN}` };
  }
  const gap = (Number(cutPlayer?.points) || 0) - (Number(me.points) || 0);
  const ctx = { fieldSize: Math.max(2, fieldSize), buyin, multiplier: 1 };
  const theirFloor = calculateEventPoints({ finish_position: null }, cfg, ctx);
  // The worst finish that still gets there (points fall as the finish drops).
  let worst = null;
  for (let p = 1; p <= Math.max(2, fieldSize); p += 1) {
    const mine = calculateEventPoints({ finish_position: p, cashed: false }, cfg, ctx);
    if (mine - theirFloor > gap) worst = p; else break;
  }
  if (worst) {
    return { cut_rank: cutN, points_to_cut: gap + 1, finish_needed_next: worst, message: worst === 1 ? `Win Next Week To Move Inside The Top ${cutN}` : `Finish ${ordinal(worst)} Or Better Next Week To Move Inside The Top ${cutN}` };
  }
  return { cut_rank: cutN, points_to_cut: gap + 1, finish_needed_next: null, message: `You Are ${gap + 1} Pts From The Top ${cutN}. It Will Take More Than One Week` };
}

/** Head-to-head: in events both played, how often I finished ahead / behind. Pure. */
export function headToHead(rows, playerKey, { limit = 5, rankedByKey = new Map() } = {}) {
  const byEvent = new Map();
  for (const r of rows || []) {
    if (!r.tournament_id || !(Number(r.finish_position) > 0)) continue;
    if (!byEvent.has(r.tournament_id)) byEvent.set(r.tournament_id, []);
    byEvent.get(r.tournament_id).push(r);
  }
  const tally = new Map();
  for (const list of byEvent.values()) {
    const mine = list.find(r => r.player_key === playerKey);
    if (!mine) continue;
    for (const o of list) {
      if (o.player_key === playerKey) continue;
      const t = tally.get(o.player_key) || { player_key: o.player_key, player_name: o.player_name || 'Player', ahead: 0, behind: 0 };
      if (Number(mine.finish_position) < Number(o.finish_position)) t.ahead += 1; else t.behind += 1;
      tally.set(o.player_key, t);
    }
  }
  return [...tally.values()]
    .map(t => ({ ...t, rank: rankedByKey.get(t.player_key)?.rank ?? null, points: rankedByKey.get(t.player_key)?.points ?? null }))
    .sort((a, b) => (b.ahead + b.behind) - (a.ahead + a.behind) || (a.rank ?? 1e9) - (b.rank ?? 1e9))
    .slice(0, limit);
}

/** Small seeded generator so a projection is repeatable. */
export function seededRandom(seed = 1) {
  let s = (Number(seed) >>> 0) || 1;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Season projection by simulation: each player attends the remaining events
 * at their own attendance rate and scores like one of their past events
 * (resampled). Returns Map player_key -> { make_final_pct, win_season_pct }.
 */
export function projectSeason(ranked, rows, { cutN = null, eventsHeld = 0, eventsRemaining = 0, simulations = 2000, seed = 7 } = {}) {
  const out = new Map();
  if (!Array.isArray(ranked) || !ranked.length) return out;
  const scores = new Map();
  for (const r of rows || []) {
    if (!scores.has(r.player_key)) scores.set(r.player_key, []);
    scores.get(r.player_key).push(Number(r.points) || 0);
  }
  const rand = seededRandom(seed);
  const n = ranked.length;
  const counts = ranked.map(() => ({ final: 0, win: 0 }));
  const held = Math.max(1, eventsHeld);
  const sims = eventsRemaining > 0 ? simulations : 1;
  for (let s = 0; s < sims; s += 1) {
    const totals = ranked.map((p) => {
      let t = Number(p.points) || 0;
      const past = scores.get(p.player_key) || [0];
      const rate = Math.min(1, (Number(p.events_played) || 0) / held);
      for (let e = 0; e < eventsRemaining; e += 1) {
        if (rand() < rate) t += past[Math.floor(rand() * past.length)];
      }
      return t;
    });
    const order = totals.map((t, i) => [t + rand() * 1e-6, i]).sort((a, b) => b[0] - a[0]);
    order.forEach(([, i], pos) => {
      if (pos === 0) counts[i].win += 1;
      if (cutN && pos < cutN) counts[i].final += 1;
    });
  }
  for (let i = 0; i < n; i += 1) {
    out.set(ranked[i].player_key, {
      make_final_pct: cutN ? Math.round((counts[i].final / sims) * 100) : null,
      win_season_pct: Math.round((counts[i].win / sims) * 100),
      // No events left: the result is the current order, not a simulation.
      simulations: eventsRemaining > 0 ? sims : 0,
      settled: !(eventsRemaining > 0),
    });
  }
  return out;
}

export const BADGES = Object.freeze([
  { id: 'first_cash', label: 'In The Money', description: 'First Cash Of The Season' },
  { id: 'first_win', label: 'First Win', description: 'Won A League Event' },
  { id: 'three_wins', label: 'Hat Trick', description: 'Three League Wins' },
  { id: 'ten_events', label: 'Regular', description: 'Played 10 League Events' },
  { id: 'ft_streak_3', label: 'On A Heater', description: 'Three Final Tables In A Row' },
  { id: 'bounty_10', label: 'Headhunter', description: '10 Knockouts This Season' },
  { id: 'never_missed', label: 'Perfect Attendance', description: 'Played Every League Event So Far' },
  { id: 'champion', label: 'Season Champion', description: 'Won A League Season' },
]);

/** Badges earned from my event rows (oldest first). Pure. */
export function earnedBadges(myRows, { allEventDates = [], titles = 0 } = {}) {
  const rows = [...(myRows || [])].sort((a, b) => String(a.event_date || '').localeCompare(String(b.event_date || '')));
  const got = new Map();
  const give = (id, when) => { if (!got.has(id)) got.set(id, when || null); };
  let wins = 0; let kos = 0; let ftRun = 0;
  rows.forEach((r, i) => {
    const pos = Number(r.finish_position);
    if (r.cashed) give('first_cash', r.event_date);
    if (pos === 1) { wins += 1; give('first_win', r.event_date); if (wins >= 3) give('three_wins', r.event_date); }
    if (i + 1 >= 10) give('ten_events', r.event_date);
    ftRun = pos > 0 && pos <= 9 ? ftRun + 1 : 0;
    if (ftRun >= 3) give('ft_streak_3', r.event_date);
    kos += Number(r.knockouts) || 0;
    if (kos >= 10) give('bounty_10', r.event_date);
  });
  const myDates = new Set(rows.map(r => r.event_date).filter(Boolean));
  if (allEventDates.length >= 3 && allEventDates.every(d => myDates.has(d))) give('never_missed', allEventDates[allEventDates.length - 1]);
  if (titles > 0) give('champion', null);
  return BADGES.filter(b => got.has(b.id)).map(b => ({ ...b, earned_at: got.get(b.id) }));
}

/** Alerts for one player right now. Pure. */
export function playerAlerts(me, { cutN = null, maxPerEvent = 0, eventsRemaining = 0, seasonDues = 0, duesPaid = null } = {}) {
  const out = [];
  if (!me) return out;
  if (me.clinched) out.push({ type: 'clinched', message: `You Have Clinched Your Spot In The Final` });
  else if (cutN && me.rank <= cutN) out.push({ type: 'inside_cut', message: `You Are Inside The Top ${cutN}` });
  if (cutN && me.rank > cutN && Number(me.previous_rank) > 0 && Number(me.previous_rank) <= cutN) out.push({ type: 'dropped_out', message: `You Dropped Out Of The Top ${cutN} This Week` });
  if (cutN && me.rank > cutN && me.points_from_cut !== null && me.points_from_cut !== undefined && eventsRemaining > 0 && me.points_from_cut <= maxPerEvent) {
    out.push({ type: 'near_cut', message: `You Are ${me.points_from_cut} Pts From The Cut Line` });
  }
  if (seasonDues > 0 && duesPaid === false) out.push({ type: 'dues_due', message: `Season Dues Of $${seasonDues} Are Due At The Cage` });
  return out;
}
