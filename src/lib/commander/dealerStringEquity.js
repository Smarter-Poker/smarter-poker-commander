/**
 * Dealer Push-String Equity & High-Action Table Fairness Balancer (P3-19).
 *
 * Prevents shift-long tip inequity where one string of dealers monopolizes
 * VIP / High-Stakes PLO / Bomb-Pot tables while another string loops through
 * dead spreads or low-tip tournament downs.
 */

export const ACTION_WEIGHT_HIGH = 1.5;
export const ACTION_WEIGHT_STANDARD = 1.0;
export const ACTION_WEIGHT_TOURNAMENT_OR_DEAD = 0.75;

const HIGH_ACTION_GAMES = new Set(['plo', 'plo5', 'plo6', 'plo8', 'bigo', 'omaha', 'mixed']);
const HIGH_ACTION_RULE_FLAGS = new Set([
  'bomb_pots',
  'double_board_bomb_pot',
  'vip',
  'high_action',
  'seven_two_game',
  'kill_pot',
  'mississippi_straddle',
]);

function parseBigBlindFromStakes(stakes) {
  const str = String(stakes || '').replace(/\$/g, '').trim();
  if (!str) return 0;
  const parts = str.split(/[/\-]/).map((p) => Number(p.trim())).filter((n) => Number.isFinite(n) && n > 0);
  if (parts.length === 0) return 0;
  return Math.max(...parts);
}

function hasHighActionFeatures(tableOrGame) {
  const features = tableOrGame?.features && typeof tableOrGame.features === 'object' ? tableOrGame.features : {};
  const settings = tableOrGame?.settings && typeof tableOrGame.settings === 'object' ? tableOrGame.settings : {};
  if (features.is_vip === true || features.vip === true || features.bomb_pots === true || features.high_action === true) {
    return true;
  }
  if (settings.is_vip === true || settings.bomb_pots === true || tableOrGame?.is_vip === true || tableOrGame?.bomb_pots === true) {
    return true;
  }
  const rules = [
    ...(Array.isArray(tableOrGame?.house_rules) ? tableOrGame.house_rules : []),
    ...(Array.isArray(features.house_rules) ? features.house_rules : []),
    ...(Array.isArray(features.tags) ? features.tags : []),
  ];
  return rules.some((r) => HIGH_ACTION_RULE_FLAGS.has(String(r || '').trim().toLowerCase()));
}

/**
 * Compute action equity weight for a table or active game:
 *  - `1.5`: VIP / High-Stakes (BB >= 10, or PLO with BB >= 5) / PLO Bomb-Pot / High-Action tables
 *  - `0.75`: Tournament tables, break tables, or dead/empty spreads (`current_players === 0` when explicitly tracked as dead)
 *  - `1.0`: Standard NLH / cash tables
 */
export function computeTableActionWeight(tableOrGame = {}) {
  if (!tableOrGame || typeof tableOrGame !== 'object') return ACTION_WEIGHT_STANDARD;

  const mode = String(tableOrGame.mode || tableOrGame.table_purpose || '').trim().toLowerCase();
  const gameType = String(tableOrGame.game_type || '').trim().toLowerCase();
  const status = String(tableOrGame.status || '').trim().toLowerCase();

  if (
    mode === 'tournament' ||
    gameType === 'tournament' ||
    Boolean(tableOrGame.tournament_id) ||
    tableOrGame.is_break_table === true ||
    tableOrGame?.features?.is_break_table === true ||
    tableOrGame.is_dead_spread === true ||
    status === 'available' ||
    status === 'inactive'
  ) {
    return ACTION_WEIGHT_TOURNAMENT_OR_DEAD;
  }

  const bigBlind = parseBigBlindFromStakes(tableOrGame.stakes);
  if (
    hasHighActionFeatures(tableOrGame) ||
    bigBlind >= 10 ||
    (HIGH_ACTION_GAMES.has(gameType) && (bigBlind >= 5 || bigBlind === 0))
  ) {
    return ACTION_WEIGHT_HIGH;
  }

  return ACTION_WEIGHT_STANDARD;
}

/**
 * Aggregate shift-to-date `action_equity_score` per dealer from `rotationHistory`.
 * Each completed or active down contributes `tableWeight * (downMinutes / 30)` (clamped 0.25..4 downs,
 * defaulting to 1.0 down when timestamps are omitted in unit tests).
 */
export function computeDealerShiftEquity(dealers = [], rotationHistory = [], activeTables = [], nowMs = Date.now()) {
  const tableMapById = new Map();
  const tableMapByNumber = new Map();
  for (const t of Array.isArray(activeTables) ? activeTables : []) {
    if (!t || typeof t !== 'object') continue;
    if (t.id != null) tableMapById.set(String(t.id), t);
    if (t.table_number != null) tableMapByNumber.set(Number(t.table_number), t);
  }

  const scores = new Map();
  for (const d of Array.isArray(dealers) ? dealers : []) {
    if (!d?.id) continue;
    scores.set(String(d.id), {
      dealer_id: d.id,
      dealer_name: d.name || 'Dealer',
      action_equity_score: 0,
      downs_dealt: 0,
      high_action_downs: 0,
    });
  }

  for (const rot of Array.isArray(rotationHistory) ? rotationHistory : []) {
    if (!rot?.dealer_id) continue;
    const key = String(rot.dealer_id);
    if (!scores.has(key)) {
      scores.set(key, {
        dealer_id: rot.dealer_id,
        dealer_name: rot.dealer_name || 'Dealer',
        action_equity_score: 0,
        downs_dealt: 0,
        high_action_downs: 0,
      });
    }
    const bucket = scores.get(key);

    const matchedTable =
      rot.commander_tables ||
      (rot.table_id != null ? tableMapById.get(String(rot.table_id)) : null) ||
      (rot.table_number != null ? tableMapByNumber.get(Number(rot.table_number)) : null) ||
      rot;

    const weight = Number.isFinite(Number(rot.action_weight))
      ? Number(rot.action_weight)
      : computeTableActionWeight(matchedTable);

    let downUnits = 1;
    if (rot.started_at) {
      const startMs = Date.parse(String(rot.started_at));
      const endMs = rot.ended_at ? Date.parse(String(rot.ended_at)) : nowMs;
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        const mins = (endMs - startMs) / 60_000;
        downUnits = Math.min(4, Math.max(0.25, mins / 30));
      }
    }

    bucket.action_equity_score = Math.round((bucket.action_equity_score + weight * downUnits) * 1000) / 1000;
    bucket.downs_dealt += 1;
    if (weight >= ACTION_WEIGHT_HIGH) {
      bucket.high_action_downs += 1;
    }
  }

  return scores;
}

/**
 * Build an equity-balanced dealer push order and table assignment recommendation:
 *  - Dealers with LOWER cumulative `action_equity_score` are prioritized for higher-weight
 *    tables (`1.5x` VIP / PLO / Bomb-Pot) so shift equity converges toward tight variance.
 *  - Off-duty dealers are excluded from active recommendations.
 */
export function buildBalancedPushOrder(dealers = [], rotationHistory = [], activeTables = [], options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const equityMap = computeDealerShiftEquity(dealers, rotationHistory, activeTables, nowMs);

  const eligibleDealers = (Array.isArray(dealers) ? dealers : [])
    .filter((d) => d && d.id && d.is_active !== false && d.current_status !== 'off_duty')
    .map((d) => {
      const eq = equityMap.get(String(d.id)) || {
        action_equity_score: 0,
        downs_dealt: 0,
        high_action_downs: 0,
      };
      return {
        ...d,
        action_equity_score: eq.action_equity_score,
        downs_dealt: eq.downs_dealt,
        high_action_downs: eq.high_action_downs,
      };
    })
    .sort((a, b) => {
      if (a.action_equity_score !== b.action_equity_score) {
        return a.action_equity_score - b.action_equity_score;
      }
      if (a.high_action_downs !== b.high_action_downs) {
        return a.high_action_downs - b.high_action_downs;
      }
      return String(a.id).localeCompare(String(b.id));
    });

  const weightedTables = (Array.isArray(activeTables) ? activeTables : [])
    .filter((t) => t && (t.id != null || t.table_number != null))
    .map((t) => ({
      ...t,
      action_weight: computeTableActionWeight(t),
    }));

  // Pair highest-action tables with lowest-cumulative-equity dealers so variance shrinks every push
  const tablesByActionDesc = [...weightedTables].sort((a, b) => {
    if (b.action_weight !== a.action_weight) return b.action_weight - a.action_weight;
    return (Number(a.table_number) || 0) - (Number(b.table_number) || 0);
  });

  const assignmentByTableKey = new Map();
  const projectedScores = new Map(
    eligibleDealers.map((d) => [String(d.id), d.action_equity_score])
  );

  const availablePool = eligibleDealers.filter((d) => d.current_status !== 'on_break');
  const poolForTables = availablePool.length >= tablesByActionDesc.length
    ? availablePool
    : eligibleDealers;

  tablesByActionDesc.forEach((tbl, idx) => {
    const picked = poolForTables[idx] || null;
    const tKey = String(tbl.id ?? tbl.table_number);
    if (picked) {
      const nextProj = Math.round(((projectedScores.get(String(picked.id)) || 0) + tbl.action_weight) * 1000) / 1000;
      projectedScores.set(String(picked.id), nextProj);
      assignmentByTableKey.set(tKey, {
        table_id: tbl.id ?? null,
        table_number: tbl.table_number ?? null,
        action_weight: tbl.action_weight,
        recommended_dealer_id: picked.id,
        recommended_dealer_name: picked.name || 'Dealer',
        prior_equity_score: picked.action_equity_score,
        projected_equity_score: nextProj,
      });
    } else {
      assignmentByTableKey.set(tKey, {
        table_id: tbl.id ?? null,
        table_number: tbl.table_number ?? null,
        action_weight: tbl.action_weight,
        recommended_dealer_id: null,
        recommended_dealer_name: null,
        prior_equity_score: 0,
        projected_equity_score: 0,
      });
    }
  });

  // Preserve physical room table_number order in recommendedSlots
  const recommendedSlots = weightedTables
    .slice()
    .sort((a, b) => (Number(a.table_number) || 0) - (Number(b.table_number) || 0))
    .map((tbl) => assignmentByTableKey.get(String(tbl.id ?? tbl.table_number)));

  const currentValues = eligibleDealers.map((d) => d.action_equity_score);
  const projectedValues = eligibleDealers.map((d) => projectedScores.get(String(d.id)) ?? d.action_equity_score);

  const calcStats = (vals) => {
    if (vals.length === 0) return { min: 0, max: 0, mean: 0, spread: 0, variance: 0 };
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
    return {
      min: Math.round(min * 1000) / 1000,
      max: Math.round(max * 1000) / 1000,
      mean: Math.round(mean * 1000) / 1000,
      spread: Math.round((max - min) * 1000) / 1000,
      variance: Math.round(variance * 1000) / 1000,
    };
  };

  return {
    orderedDealers: eligibleDealers,
    recommendedIncomingDealer: availablePool[0] || eligibleDealers[0] || null,
    recommendedSlots,
    equitySummary: {
      before: calcStats(currentValues),
      projectedAfterPush: calcStats(projectedValues),
    },
  };
}
