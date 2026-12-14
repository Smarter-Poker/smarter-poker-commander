/**
 * League race integrity (2026-12-13, leagues phase 3).
 *
 * Pure helpers that keep a season race fair and explainable:
 *  - who is off the board (self-excluded, banned, moved to another division)
 *  - a tie straddling the championship cut line and what decides it
 *  - the finalization window: standings frozen and shown before any payout
 *  - player disputes, read from the append-only audit trail
 *  - soft-play / collusion signals for the director to review
 *  - the next eligible alternate when a Championship qualifier no-shows
 */
import { TIEBREAKER_OPTIONS } from './leagueConfig';

/** Keys removed from the board, with the reason. Pure. */
export function removedFromBoard(standings, { excludedIds = [], movedOut = {} } = {}) {
  const ex = new Set((excludedIds || []).map(String));
  const out = new Map();
  for (const s of standings || []) {
    if (!s?.player_key) continue;
    if (movedOut[s.player_key]) out.set(s.player_key, { reason: 'moved', to_league_id: movedOut[s.player_key] });
    else if ((s.player_id && ex.has(String(s.player_id))) || (s.member_id && ex.has(String(s.member_id)))) out.set(s.player_key, { reason: 'excluded' });
  }
  return out;
}

const tbValue = (row, tb) => {
  if (tb === 'best_finish') return Number(row.best_finish) > 0 ? -Number(row.best_finish) : -999999;
  return Number(row[tb]) || 0;
};

/**
 * A points tie across the cut line (the last qualifier and the first player
 * out on the same points). Says which tiebreaker decided it, or that it is
 * still dead level. Pure.
 */
export function cutLineTie(ranked, cutN, tiebreakers = []) {
  if (!cutN || !Array.isArray(ranked) || ranked.length <= cutN) return null;
  const inside = ranked[cutN - 1];
  const outside = ranked[cutN];
  if ((Number(inside.points) || 0) !== (Number(outside.points) || 0)) return null;
  const tied = ranked.filter(r => (Number(r.points) || 0) === (Number(inside.points) || 0));
  let decidedBy = null;
  for (const tb of tiebreakers) {
    if (tbValue(inside, tb) !== tbValue(outside, tb)) { decidedBy = tb; break; }
  }
  const label = decidedBy ? (TIEBREAKER_OPTIONS.find(o => o.value === decidedBy)?.label || decidedBy) : null;
  return {
    points: Number(inside.points) || 0,
    players: tied.map(r => ({ rank: r.rank, player_name: r.player_name, player_key: r.player_key })),
    decided_by: decidedBy,
    decided_by_label: label,
    message: label
      ? `Tied On ${Number(inside.points) || 0} Pts At The Cut Line: Decided By ${label}`
      : `Tied On ${Number(inside.points) || 0} Pts At The Cut Line: Every Tiebreaker Is Level, The Director Decides`,
  };
}

/** Open and resolved disputes from audit rows (newest first). Pure. */
export function disputesFromAudit(rows) {
  const resolved = new Map();
  for (const r of rows || []) {
    if (r.action === 'dispute_resolved' && r.payload?.dispute_id) resolved.set(String(r.payload.dispute_id), r);
  }
  return (rows || [])
    .filter(r => r.action === 'dispute_opened')
    .map(r => {
      const res = resolved.get(String(r.id)) || null;
      return {
        id: r.id,
        player_key: r.payload?.player_key || null,
        player_name: r.payload?.player_name || 'Player',
        message: r.payload?.message || r.summary,
        tournament_id: r.payload?.tournament_id || null,
        opened_at: r.created_at,
        status: res ? 'resolved' : 'open',
        resolution: res?.payload?.resolution || null,
        resolved_by: res?.actor_name || null,
        resolved_at: res?.created_at || null,
      };
    })
    .sort((a, b) => String(b.opened_at).localeCompare(String(a.opened_at)));
}

/**
 * Finalization: the director freezes the final standings, players get the
 * dispute window to see them, and only then can the cage pay. Pure.
 */
export function finalizationState(rows, { now = new Date() } = {}) {
  const fin = (rows || []).filter(r => r.action === 'standings_finalized').sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] || null;
  const reopened = (rows || []).some(r => r.action === 'standings_reopened' && fin && String(r.created_at) > String(fin.created_at));
  if (!fin || reopened) return { finalized: false, review_until: null, window_open: false, payable: false, snapshot: null };
  const until = fin.payload?.review_until ? new Date(fin.payload.review_until) : new Date(fin.created_at);
  const openDisputes = disputesFromAudit(rows).filter(d => d.status === 'open').length;
  const windowOpen = until.getTime() > now.getTime();
  return {
    finalized: true,
    finalized_at: fin.created_at,
    finalized_by: fin.actor_name || null,
    review_until: until.toISOString(),
    window_open: windowOpen,
    open_disputes: openDisputes,
    payable: !windowOpen && openDisputes === 0,
    snapshot: Array.isArray(fin.payload?.standings) ? fin.payload.standings : null,
    frozen_payouts: Array.isArray(fin.payload?.payouts) ? fin.payload.payouts : null,
  };
}

/**
 * THE prize plan. Every place the season pays (the payouts view, the cage
 * payment, the Hall of Fame) reads it from here, so the name on screen and
 * the name the cage pays can never differ. Pure.
 *   - finalized with frozen payouts: exactly what players reviewed (names
 *     AND amounts), whatever the live board or pool does afterwards;
 *   - finalized before amounts were frozen: reviewed names, live amounts;
 *   - not finalized: the live ladder, marked provisional.
 * A place whose player has since come off the board (self-excluded,
 * banned, moved) is marked withheld; it is never paid or passed down
 * automatically.
 */
export function payoutPlan({ payout_ladder: ladder = [], finalization = null, removed = [] } = {}) {
  const fin = finalization || {};
  const removedKeys = new Set((removed || []).map(r => r.player_key));
  let rows;
  if (fin.finalized && Array.isArray(fin.frozen_payouts) && fin.frozen_payouts.length) {
    rows = fin.frozen_payouts.map(r => ({ ...r }));
  } else if (fin.finalized && Array.isArray(fin.snapshot) && fin.snapshot.length) {
    const byRank = new Map(fin.snapshot.map(r => [Number(r.rank), r]));
    rows = (ladder || []).map(r => {
      const fr = byRank.get(Number(r.place));
      return { ...r, player_key: fr?.player_key || null, player_name: fr?.player_name || null };
    });
  } else {
    rows = (ladder || []).map(r => ({ ...r }));
  }
  return rows.map(r => ({
    ...r,
    provisional: !fin.finalized,
    withheld: r.player_key && removedKeys.has(r.player_key) ? 'removed_from_board' : null,
  }));
}

/**
 * Soft-play / collusion signals across the season. Inputs per event:
 * { tournament_id, entries: [{ player_key, finish_position, eliminated_by_key }],
 *   deal_keys: [player_key...] }. Pure. Signals are prompts for the director,
 * never automatic penalties.
 */
export function collusionSignals(events, { names = new Map(), minDeals = 3, minAdjacent = 4, minEliminations = 3 } = {}) {
  const pairKey = (a, b) => [a, b].sort().join('|');
  const deals = new Map();
  const adjacent = new Map();
  const knockouts = new Map();
  for (const ev of events || []) {
    const dk = [...new Set(ev.deal_keys || [])];
    for (let i = 0; i < dk.length; i += 1) {
      for (let j = i + 1; j < dk.length; j += 1) {
        const k = pairKey(dk[i], dk[j]);
        deals.set(k, (deals.get(k) || 0) + 1);
      }
    }
    const placed = (ev.entries || []).filter(e => Number(e.finish_position) > 0).sort((a, b) => a.finish_position - b.finish_position);
    for (let i = 0; i + 1 < placed.length; i += 1) {
      const a = placed[i]; const b = placed[i + 1];
      if (a.player_key === b.player_key) continue;
      const k = `${a.player_key}>${b.player_key}`;
      adjacent.set(k, (adjacent.get(k) || 0) + 1);
    }
    for (const e of ev.entries || []) {
      if (!e.eliminated_by_key || e.eliminated_by_key === e.player_key) continue;
      const k = `${e.eliminated_by_key}>${e.player_key}`;
      knockouts.set(k, (knockouts.get(k) || 0) + 1);
    }
  }
  const nm = (k) => names.get(k) || 'Player';
  const out = [];
  for (const [k, n] of deals) {
    if (n < minDeals) continue;
    const [a, b] = k.split('|');
    out.push({ type: 'repeat_deals', count: n, players: [a, b], message: `${nm(a)} And ${nm(b)} Have Chopped Together ${n} Times` });
  }
  for (const [k, n] of adjacent) {
    if (n < minAdjacent) continue;
    const [a, b] = k.split('>');
    out.push({ type: 'always_just_behind', count: n, players: [a, b], message: `${nm(b)} Finished One Spot Behind ${nm(a)} ${n} Times` });
  }
  for (const [k, n] of knockouts) {
    if (n < minEliminations) continue;
    const [a, b] = k.split('>');
    out.push({ type: 'repeat_knockouts', count: n, players: [a, b], message: `${nm(a)} Knocked Out ${nm(b)} ${n} Times` });
  }
  return out.sort((x, y) => y.count - x.count);
}

/** Next eligible alternate below the cut for an empty Championship seat. Pure. */
export function nextAlternate(ranked, seatedKeys, cfg) {
  if (!cfg?.championship_enabled) return null;
  const requiresDues = cfg.dues_required_for_championship && Number(cfg.season_dues) > 0;
  const seated = new Set(seatedKeys || []);
  // A vacancy relaxes the rank cutoff only. Attendance, points and dues still apply.
  return (ranked || []).find(r => !r.qualified && !seated.has(r.player_key) && Number(r.points) > 0
    && (!requiresDues || r.dues_paid === true)
    && (Number(r.events_played) || 0) >= (Number(cfg.min_events_to_qualify) || 0)
    && (cfg.championship_qualify_mode !== 'min_points' || Number(r.points) >= (Number(cfg.championship_min_points) || 0))) || null;
}
