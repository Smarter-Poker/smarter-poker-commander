/**
 * Multi-Event Tournament Series & Player-Of-The-Year (POY) Points Engine
 *
 * Pure deterministic scoring, leaderboard aggregation, and formula-safe CSV
 * export for multi-event poker tournament series.
 */

export const POY_FORMULAS = Object.freeze({
  wsop_weighted: 'WSOP Field-Weighted',
  hendon_log: 'Logarithmic Buy-In Scaled',
  linear_top10: 'Standard Top-10 Linear',
});

const LINEAR_TOP10_POINTS = Object.freeze([100, 80, 65, 52, 42, 34, 27, 21, 16, 12]);

function toFiniteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function roundMoney(value) {
  const n = toFiniteNumber(value, 0);
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeFormula(formula) {
  if (typeof formula === 'string' && Object.prototype.hasOwnProperty.call(POY_FORMULAS, formula)) {
    return formula;
  }
  return 'wsop_weighted';
}

/**
 * Calculate deterministic POY points for a single tournament finish.
 * Returns 0 for invalid or non-positive place or entries. Never returns NaN or Infinity.
 */
export function calculateEventPoints({
  place = 0,
  entries = 0,
  buyin = 0,
  prize = 0,
  formula = 'wsop_weighted',
} = {}) {
  const rawPlace = toFiniteNumber(place, 0);
  const rawEntries = toFiniteNumber(entries, 0);
  if (rawPlace <= 0 || rawEntries <= 0) return 0;

  const safePlace = Math.floor(rawPlace);
  if (safePlace <= 0) return 0;

  const safeEntries = rawEntries;
  const safeBuyin = Math.max(0, toFiniteNumber(buyin, 0));
  const safePrize = Math.max(0, toFiniteNumber(prize, 0));
  const activeFormula = normalizeFormula(formula);

  let points = 0;

  if (activeFormula === 'hendon_log') {
    const raw =
      (50 * Math.log2(safeEntries + 1) * (1 + Math.sqrt(safeBuyin) / 25)) /
      Math.pow(safePlace, 0.65);
    points = Math.round(Math.max(5, raw));
  } else if (activeFormula === 'linear_top10') {
    points = LINEAR_TOP10_POINTS[safePlace - 1] || (safePrize > 0 ? 5 : 0);
  } else {
    const raw =
      (100 * Math.sqrt(safeEntries) * Math.max(1, Math.log10(Math.max(10, safeBuyin)))) /
      Math.pow(safePlace, 0.72);
    points = Math.round(Math.max(10, raw));
  }

  return Number.isFinite(points) && points > 0 ? points : 0;
}

function resolvePlayerKey(result) {
  if (result.player_key && String(result.player_key).trim()) {
    return String(result.player_key).trim();
  }
  if (result.player_id !== undefined && result.player_id !== null && String(result.player_id).trim()) {
    return `id:${String(result.player_id).trim()}`;
  }
  const normalizedName = String(result.player_name || 'Unknown Player').trim().toLowerCase();
  return `name:${normalizedName || 'unknown player'}`;
}

/**
 * Aggregate finishing results across multiple tournament events into a
 * deterministically sorted Player-Of-The-Year leaderboard.
 */
export function aggregateSeriesLeaderboard({
  events = [],
  results = [],
  formula = 'wsop_weighted',
  limit = 100,
} = {}) {
  const activeFormula = normalizeFormula(formula);
  const safeEvents = Array.isArray(events) ? events : [];
  const safeResults = Array.isArray(results) ? results : [];
  const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0
    ? Math.trunc(Number(limit))
    : 100;

  // Count non-cancelled results per event as fallback when event.entries is missing or 0
  const resultCountsByEvent = new Map();
  for (const r of safeResults) {
    if (!r || String(r.status || '').toLowerCase() === 'cancelled') continue;
    const eid = r.event_id ?? r.tournament_id ?? r.eventId;
    if (eid === undefined || eid === null || String(eid).trim() === '') continue;
    const key = String(eid);
    resultCountsByEvent.set(key, (resultCountsByEvent.get(key) || 0) + 1);
  }

  // Map eventId -> { entries, buyin, name }
  const eventMap = new Map();
  for (const ev of safeEvents) {
    if (!ev) continue;
    const eid = ev.id ?? ev.event_id ?? ev.tournament_id;
    if (eid === undefined || eid === null || String(eid).trim() === '') continue;
    const key = String(eid);
    const explicitEntries = Math.max(0, toFiniteNumber(ev.entries ?? ev.current_entries ?? ev.entry_count, 0));
    const fallbackEntries = resultCountsByEvent.get(key) || 0;
    const resolvedEntries = explicitEntries > 0 ? explicitEntries : fallbackEntries;
    const resolvedBuyin = Math.max(0, toFiniteNumber(ev.buyin ?? ev.buyin_amount, 0));
    eventMap.set(key, {
      entries: resolvedEntries,
      buyin: resolvedBuyin,
      name: String(ev.name || 'Tournament').trim() || 'Tournament',
    });
  }

  // Ensure any event referenced in results without an explicit event entry is tracked
  for (const [key, count] of resultCountsByEvent.entries()) {
    if (!eventMap.has(key)) {
      eventMap.set(key, {
        entries: count,
        buyin: 0,
        name: 'Tournament',
      });
    }
  }

  const playerMap = new Map();

  for (const r of safeResults) {
    if (!r || String(r.status || '').toLowerCase() === 'cancelled') continue;

    const place = toFiniteNumber(r.place ?? r.finish_position ?? r.payout_position, 0);
    const prize = Math.max(0, toFiniteNumber(r.prize ?? r.payout_amount, 0));

    // Only score results with a valid finishing position or cash payout
    if (place <= 0 && prize <= 0) continue;

    const eid = r.event_id ?? r.tournament_id ?? r.eventId;
    const eventMeta = (eid !== undefined && eid !== null)
      ? eventMap.get(String(eid))
      : null;

    const entriesForEvent = eventMeta
      ? eventMeta.entries
      : Math.max(0, toFiniteNumber(r.entries, 0));
    const buyinForEvent = eventMeta
      ? eventMeta.buyin
      : Math.max(0, toFiniteNumber(r.buyin, 0));

    const points = place > 0
      ? calculateEventPoints({
          place,
          entries: entriesForEvent,
          buyin: buyinForEvent,
          prize,
          formula: activeFormula,
        })
      : 0;

    const playerKey = resolvePlayerKey(r);
    const playerName = String(r.player_name || 'Unknown Player').trim() || 'Unknown Player';

    if (!playerMap.has(playerKey)) {
      playerMap.set(playerKey, {
        player_key: playerKey,
        player_name: playerName,
        total_points: 0,
        events_played: 0,
        wins: 0,
        final_tables: 0,
        cashes: 0,
        total_prizes: 0,
        best_finish: null,
      });
    }

    const row = playerMap.get(playerKey);
    if (row.player_name === 'Unknown Player' && playerName !== 'Unknown Player') {
      row.player_name = playerName;
    }

    const intPlace = place > 0 ? Math.floor(place) : 0;
    row.total_points += points;
    row.events_played += 1;
    if (intPlace === 1) row.wins += 1;
    if (intPlace >= 1 && intPlace <= 9) row.final_tables += 1;
    if (prize > 0) row.cashes += 1;
    row.total_prizes = roundMoney(row.total_prizes + prize);
    if (intPlace > 0 && (row.best_finish === null || intPlace < row.best_finish)) {
      row.best_finish = intPlace;
    }
  }

  const sorted = [...playerMap.values()].sort((a, b) => (
    (b.total_points - a.total_points) ||
    (b.wins - a.wins) ||
    (b.final_tables - a.final_tables) ||
    (b.cashes - a.cashes) ||
    (b.total_prizes - a.total_prizes) ||
    String(a.player_name).localeCompare(String(b.player_name))
  ));

  const standings = sorted.slice(0, safeLimit).map((player, idx) => ({
    rank: idx + 1,
    ...player,
  }));

  return {
    formula: activeFormula,
    formula_label: POY_FORMULAS[activeFormula],
    // 2026-12-07 QA sweep: an event counts once somebody has finished in it.
    // eventMap also holds every scheduled event in the window, so a room with
    // one finished event and five on the calendar was told "6 Events".
    total_events: countPlayedEvents(safeResults),
    total_players: sorted.length,
    standings,
  };
}

/**
 * Formula-safe CSV cell escaping (RFC 4180 + spreadsheet injection guard).
 * Prefixes leading =, +, -, @, \t, \r with a single quote.
 */
function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  let safe = raw;
  if (/^[=+\-@\t\r]/.test(safe)) {
    safe = `'${safe}`;
  }
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r') || safe !== raw) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Export ranked POY standings to a formula-safe UTF-8 CSV string.
 */
export function formatLeaderboardCsv(standings = []) {
  const rows = Array.isArray(standings) ? standings : [];
  const header = [
    'Rank',
    'Player',
    'Points',
    'Events Played',
    'Wins',
    'Final Tables',
    'Cashes',
    'Total Prizes',
    'Best Finish',
  ];

  const lines = [header.map(escapeCsvCell).join(',')];

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i] || {};
    const rankVal = Number.isFinite(Number(r.rank)) && Number(r.rank) > 0 ? Math.trunc(Number(r.rank)) : i + 1;
    const totalPrizes = roundMoney(r.total_prizes);
    const line = [
      rankVal,
      r.player_name || 'Unknown Player',
      toFiniteNumber(r.total_points, 0),
      toFiniteNumber(r.events_played, 0),
      toFiniteNumber(r.wins, 0),
      toFiniteNumber(r.final_tables, 0),
      toFiniteNumber(r.cashes, 0),
      `$${totalPrizes.toFixed(2)}`,
      r.best_finish ? `#${r.best_finish}` : '',
    ];
    lines.push(line.map(escapeCsvCell).join(','));
  }

  return lines.join('\n');
}

export default {
  POY_FORMULAS,
  calculateEventPoints,
  aggregateSeriesLeaderboard,
  formatLeaderboardCsv,
};

function countPlayedEvents(results) {
  const played = new Set();
  for (const r of results) {
    if (!r || String(r.status || '').toLowerCase() === 'cancelled') continue;
    const eid = r.event_id ?? r.tournament_id ?? r.eventId;
    if (eid === undefined || eid === null || String(eid).trim() === '') continue;
    const place = toFiniteNumber(r.place ?? r.finish_position ?? r.payout_position, 0);
    if (place > 0) played.add(String(eid));
  }
  return played.size;
}
