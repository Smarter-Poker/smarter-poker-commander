/**
 * Dealer Push-Schedule & Down-Time Fairness Optimizer Engine
 *
 * Pure, deterministic fairness scoring, labor break-compliance evaluation,
 * and optimal dealer push assignment generator. No I/O or side effects.
 */

export const DEFAULT_BREAK_POLICY = Object.freeze({
  maxConsecutiveDowns: 3,
  maxMinutesWithoutBreak: 90,
  minBreakMinutes: 20,
  downDurationMinutes: 30,
});

const TIER_PRIORITY = Object.freeze({
  premium: 0,
  standard: 1,
  tournament: 2,
});

function sanitizePolicy(policy) {
  const src = policy && typeof policy === 'object' ? policy : {};
  const toPos = (val, fallback, minVal, maxVal) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(maxVal, Math.max(minVal, Math.round(n)));
  };
  return Object.freeze({
    maxConsecutiveDowns: toPos(src.maxConsecutiveDowns, DEFAULT_BREAK_POLICY.maxConsecutiveDowns, 1, 12),
    maxMinutesWithoutBreak: toPos(src.maxMinutesWithoutBreak, DEFAULT_BREAK_POLICY.maxMinutesWithoutBreak, 15, 480),
    minBreakMinutes: toPos(src.minBreakMinutes, DEFAULT_BREAK_POLICY.minBreakMinutes, 5, 120),
    downDurationMinutes: toPos(src.downDurationMinutes, DEFAULT_BREAK_POLICY.downDurationMinutes, 10, 120),
  });
}

function parseTimestampMs(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : null;
}

function parseStakesBlinds(stakes) {
  if (typeof stakes !== 'string' || !stakes.trim()) return [];
  const cleaned = stakes.replace(/\$/g, '').trim();
  const matches = cleaned.match(/\d+(?:\.\d+)?/g);
  if (!matches) return [];
  return matches.map((m) => Number(m)).filter((n) => Number.isFinite(n) && n > 0);
}

/**
 * Classify a cash or tournament table/game into 'premium', 'standard', or 'tournament'.
 */
export function classifyTableTier(tableOrGame = {}) {
  const item = tableOrGame && typeof tableOrGame === 'object' ? tableOrGame : {};

  const gameType = String(item.game_type || item.gameType || '').trim().toLowerCase();
  const tableType = String(item.table_type || item.tableType || '').trim().toLowerCase();
  const tablePurpose = String(item.table_purpose || item.tablePurpose || '').trim().toLowerCase();
  const mode = String(item.mode || '').trim().toLowerCase();
  const tableName = String(item.table_name || item.tableName || '').trim().toLowerCase();
  const stakesStr = String(item.stakes || '').trim().toLowerCase();

  const isTournament = Boolean(
    item.tournament_id
    || item.tournamentId
    || /\b(?:tournament|tourney|mtt|sng|sit\s*&?\s*go|satellite)\b/i.test(
      `${gameType} ${tableType} ${tablePurpose} ${mode} ${tableName}`
    )
  );
  if (isTournament) {
    return 'tournament';
  }

  if (item.is_premium === true || item.isPremium === true) {
    return 'premium';
  }

  if (
    /\b(?:plo|plo4|plo5|plo6|omaha|o8|big\s*o|bigo|mixed|horse|8-?game|high[\s-]*limit|vip|nosebleed|premium)\b/i.test(
      `${gameType} ${tableType} ${tableName} ${stakesStr}`
    )
  ) {
    return 'premium';
  }

  const blinds = parseStakesBlinds(stakesStr);
  if (blinds.length >= 2) {
    const smallBlind = blinds[0];
    const bigBlind = blinds[1];
    if (bigBlind >= 5 || (smallBlind >= 2 && bigBlind >= 5)) {
      return 'premium';
    }
  } else if (blinds.length === 1 && blinds[0] >= 5) {
    return 'premium';
  }

  return 'standard';
}

function resolveRotationTableMeta(rotation, tableById, tableByNumber, gameById, gameByTableId, gameByTableNumber) {
  const embeddedTable = rotation?.commander_tables && typeof rotation.commander_tables === 'object'
    ? rotation.commander_tables
    : null;
  const tableId = rotation?.table_id ?? embeddedTable?.id ?? null;
  const tableNumber = rotation?.table_number ?? embeddedTable?.table_number ?? null;
  const matchedTable = (tableId != null ? tableById.get(String(tableId)) : null)
    || (tableNumber != null ? tableByNumber.get(String(tableNumber)) : null)
    || embeddedTable
    || null;
  const matchedGame = (rotation?.game_id != null ? gameById.get(String(rotation.game_id)) : null)
    || (tableId != null ? gameByTableId.get(String(tableId)) : null)
    || (matchedTable?.id != null ? gameByTableId.get(String(matchedTable.id)) : null)
    || (tableNumber != null ? gameByTableNumber.get(String(tableNumber)) : null)
    || null;

  return {
    table_id: tableId ?? matchedTable?.id ?? null,
    table_number: tableNumber ?? matchedTable?.table_number ?? null,
    table_name: rotation?.table_name ?? matchedTable?.table_name ?? null,
    table_type: rotation?.table_type ?? matchedTable?.table_type ?? null,
    table_purpose: rotation?.table_purpose ?? matchedTable?.table_purpose ?? null,
    mode: rotation?.mode ?? matchedTable?.mode ?? null,
    tournament_id: rotation?.tournament_id ?? matchedTable?.tournament_id ?? null,
    game_type: rotation?.game_type ?? matchedGame?.game_type ?? matchedTable?.game_type ?? null,
    stakes: rotation?.stakes ?? matchedGame?.stakes ?? matchedTable?.stakes ?? null,
    is_premium: rotation?.is_premium === true || matchedGame?.is_premium === true || matchedTable?.is_premium === true,
  };
}

function computeStdDev(values, mean) {
  if (!Array.isArray(values) || values.length <= 1) return 0;
  const variance = values.reduce((acc, v) => acc + ((v - mean) ** 2), 0) / values.length;
  return Math.sqrt(Math.max(0, variance));
}

function computeDealerStreak(sortedRotations, dealer, policy, nowMs) {
  if (!Array.isArray(sortedRotations) || sortedRotations.length === 0) {
    return { consecutiveDowns: 0, minutesSinceBreak: 0 };
  }

  const latest = sortedRotations[sortedRotations.length - 1];
  const hasOpenRotation = !latest.ended_at;

  // Dealer currently resting on break or off duty has no active consecutive fatigue streak
  if (!hasOpenRotation && (dealer?.current_status === 'on_break' || dealer?.current_status === 'off_duty')) {
    return { consecutiveDowns: 0, minutesSinceBreak: 0 };
  }

  const latestEndMs = parseTimestampMs(latest.ended_at);
  if (!hasOpenRotation) {
    if (latest.break_after === true) {
      return { consecutiveDowns: 0, minutesSinceBreak: 0 };
    }
    if (latestEndMs !== null && Number.isFinite(nowMs)) {
      const restSinceLastMin = (nowMs - latestEndMs) / 60000;
      if (restSinceLastMin >= policy.minBreakMinutes) {
        return { consecutiveDowns: 0, minutesSinceBreak: 0 };
      }
    }
  }

  const streak = [latest];
  for (let i = sortedRotations.length - 2; i >= 0; i -= 1) {
    const prev = sortedRotations[i];
    const curr = streak[0];
    if (prev.break_after === true) break;

    const prevEndMs = parseTimestampMs(prev.ended_at);
    const currStartMs = parseTimestampMs(curr.started_at);
    if (prevEndMs !== null && currStartMs !== null) {
      const gapMinutes = (currStartMs - prevEndMs) / 60000;
      if (gapMinutes >= policy.minBreakMinutes) {
        break;
      }
    }
    streak.unshift(prev);
  }

  const firstStartMs = parseTimestampMs(streak[0].started_at);
  let minutesSinceBreak = 0;

  if (firstStartMs !== null) {
    const endRefMs = hasOpenRotation
      ? nowMs
      : (latestEndMs !== null ? Math.max(firstStartMs, latestEndMs) : nowMs);
    if (Number.isFinite(endRefMs)) {
      minutesSinceBreak = Math.max(0, Math.round((endRefMs - firstStartMs) / 60000));
    }
  } else {
    minutesSinceBreak = streak.reduce((sum, r) => {
      const dur = Number(r.duration_minutes);
      return sum + (Number.isFinite(dur) && dur > 0 ? dur : policy.downDurationMinutes);
    }, 0);
  }

  return {
    consecutiveDowns: streak.length,
    minutesSinceBreak,
  };
}

/**
 * Compute per-dealer fairness metrics, break-compliance status, and room-wide fairness score.
 */
export function computeDealerFairnessMetrics({
  dealers = [],
  rotations = [],
  tables = [],
  games = [],
  policy = DEFAULT_BREAK_POLICY,
  nowMs = Date.now(),
} = {}) {
  const effectivePolicy = sanitizePolicy(policy);
  const safeNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();

  const safeDealers = Array.isArray(dealers) ? dealers.filter(Boolean) : [];
  const safeRotations = Array.isArray(rotations) ? rotations.filter(Boolean) : [];
  const safeTables = Array.isArray(tables) ? tables.filter(Boolean) : [];
  const safeGames = Array.isArray(games) ? games.filter(Boolean) : [];

  const tableById = new Map();
  const tableByNumber = new Map();
  for (const t of safeTables) {
    if (t.id != null) tableById.set(String(t.id), t);
    if (t.table_number != null) tableByNumber.set(String(t.table_number), t);
  }

  const gameById = new Map();
  const gameByTableId = new Map();
  const gameByTableNumber = new Map();
  for (const g of safeGames) {
    if (g.id != null) gameById.set(String(g.id), g);
    const isActiveGame = !g.status || ['running', 'waiting', 'active'].includes(String(g.status).toLowerCase());
    if (isActiveGame) {
      if (g.table_id != null && !gameByTableId.has(String(g.table_id))) {
        gameByTableId.set(String(g.table_id), g);
      }
      if (g.table_number != null && !gameByTableNumber.has(String(g.table_number))) {
        gameByTableNumber.set(String(g.table_number), g);
      }
    }
  }

  // Group rotations by dealer_id
  const rotationsByDealer = new Map();
  for (let idx = 0; idx < safeRotations.length; idx += 1) {
    const r = safeRotations[idx];
    const did = r.dealer_id ?? r.commander_dealers?.id;
    if (did === null || did === undefined || did === '') continue;
    const key = String(did);
    if (!rotationsByDealer.has(key)) rotationsByDealer.set(key, []);
    rotationsByDealer.get(key).push({ ...r, _origIndex: idx });
  }

  // Build unified active dealer map
  const dealerMap = new Map();
  const inactiveDealerIds = new Set();
  for (const d of safeDealers) {
    if (d.id === null || d.id === undefined) continue;
    const key = String(d.id);
    if (d.is_active === false) {
      inactiveDealerIds.add(key);
      continue;
    }
    dealerMap.set(key, d);
  }

  // Include any dealer appearing in rotations who is not marked inactive
  for (const [key, list] of rotationsByDealer.entries()) {
    if (dealerMap.has(key) || inactiveDealerIds.has(key)) continue;
    const sample = list[list.length - 1];
    dealerMap.set(key, {
      id: sample.dealer_id ?? sample.commander_dealers?.id ?? key,
      name: sample.dealer_name || sample.commander_dealers?.name || 'Dealer',
      current_status: sample.ended_at ? 'available' : 'dealing',
    });
  }

  const dealerMetrics = [];

  for (const [key, dealer] of dealerMap.entries()) {
    const rawList = rotationsByDealer.get(key) || [];
    const sorted = rawList.slice().sort((a, b) => {
      const aTs = parseTimestampMs(a.started_at);
      const bTs = parseTimestampMs(b.started_at);
      if (aTs !== null && bTs !== null && aTs !== bTs) return aTs - bTs;
      if (aTs !== null && bTs === null) return -1;
      if (aTs === null && bTs !== null) return 1;
      return a._origIndex - b._origIndex;
    });

    let premiumDowns = 0;
    let standardDowns = 0;
    let tournamentDowns = 0;
    let lastTableNumber = null;

    for (const r of sorted) {
      const meta = resolveRotationTableMeta(
        r,
        tableById,
        tableByNumber,
        gameById,
        gameByTableId,
        gameByTableNumber
      );
      const tier = classifyTableTier(meta);
      if (tier === 'premium') premiumDowns += 1;
      else if (tier === 'tournament') tournamentDowns += 1;
      else standardDowns += 1;

      if (meta.table_number !== null && meta.table_number !== undefined) {
        lastTableNumber = meta.table_number;
      }
    }

    const totalDowns = sorted.length;
    const hasOpenRotation = sorted.some((r) => !r.ended_at);
    const derivedStatus = hasOpenRotation
      ? 'dealing'
      : (dealer.current_status || 'available');

    const { consecutiveDowns, minutesSinceBreak } = computeDealerStreak(
      sorted,
      { ...dealer, current_status: derivedStatus },
      effectivePolicy,
      safeNowMs
    );

    const breakOverdue = Boolean(
      derivedStatus !== 'on_break'
      && derivedStatus !== 'off_duty'
      && (
        consecutiveDowns >= effectivePolicy.maxConsecutiveDowns
        || minutesSinceBreak >= effectivePolicy.maxMinutesWithoutBreak
      )
    );

    const premiumSharePct = totalDowns > 0
      ? Number(((premiumDowns / totalDowns) * 100).toFixed(1))
      : 0;

    dealerMetrics.push({
      dealer_id: dealer.id,
      dealer_name: dealer.name || dealer.display_name || 'Dealer',
      current_status: derivedStatus,
      total_downs: totalDowns,
      premium_downs: premiumDowns,
      standard_downs: standardDowns,
      tournament_downs: tournamentDowns,
      consecutive_downs: consecutiveDowns,
      minutes_since_break: minutesSinceBreak,
      break_overdue: breakOverdue,
      last_table_number: lastTableNumber,
      premium_share_pct: premiumSharePct,
    });
  }

  // Deterministic ordering by dealer_name then dealer_id
  dealerMetrics.sort((a, b) => {
    const nameCmp = String(a.dealer_name).localeCompare(String(b.dealer_name));
    if (nameCmp !== 0) return nameCmp;
    return String(a.dealer_id).localeCompare(String(b.dealer_id));
  });

  // Active shift cohort (exclude off_duty dealers with zero downs from skew distortion)
  const onShiftCohort = dealerMetrics.filter(
    (m) => m.current_status !== 'off_duty' || m.total_downs > 0
  );
  const cohort = onShiftCohort.length > 0 ? onShiftCohort : dealerMetrics;

  const totalRoomDowns = cohort.reduce((sum, m) => sum + m.total_downs, 0);
  const averageDowns = cohort.length > 0
    ? Number((totalRoomDowns / cohort.length).toFixed(2))
    : 0;
  const overdueBreakCount = dealerMetrics.filter((m) => m.break_overdue).length;

  let fairnessScore = 100;
  if (cohort.length > 1 && totalRoomDowns > 0) {
    const downCounts = cohort.map((m) => m.total_downs);
    const downStd = computeStdDev(downCounts, averageDowns);
    const normalizedDownSpread = Math.min(1, downStd / Math.max(averageDowns, 1));
    const downPenalty = normalizedDownSpread * 45;

    const totalPremium = cohort.reduce((sum, m) => sum + m.premium_downs, 0);
    let premiumPenalty = 0;
    if (totalPremium > 0) {
      const premCounts = cohort.map((m) => m.premium_downs);
      const premMean = totalPremium / cohort.length;
      const premStd = computeStdDev(premCounts, premMean);
      const normalizedPremSpread = Math.min(1, premStd / Math.max(premMean, 1));

      const shareValues = cohort.map((m) => m.premium_share_pct);
      const shareMean = shareValues.reduce((s, v) => s + v, 0) / cohort.length;
      const shareStd = computeStdDev(shareValues, shareMean);
      const normalizedShareSpread = Math.min(1, shareStd / 50);

      premiumPenalty = ((normalizedPremSpread * 0.65) + (normalizedShareSpread * 0.35)) * 35;
    }

    const breakPenalty = Math.min(40, overdueBreakCount * 12);
    fairnessScore = Math.max(0, Math.min(100, Math.round(100 - downPenalty - premiumPenalty - breakPenalty)));
  } else if (overdueBreakCount > 0) {
    fairnessScore = Math.max(0, Math.round(100 - Math.min(40, overdueBreakCount * 12)));
  }

  // Build Title Case imbalance and break-compliance alerts
  const imbalanceAlerts = [];

  for (const m of dealerMetrics) {
    if (m.break_overdue) {
      imbalanceAlerts.push({
        type: 'break_overdue',
        severity: 'critical',
        dealer_id: m.dealer_id,
        dealer_name: m.dealer_name,
        message: `${m.dealer_name} Break Overdue (${m.consecutive_downs} Consecutive Downs, ${m.minutes_since_break} Min Without Break)`,
      });
    }
  }

  if (cohort.length >= 2) {
    let maxPrem = cohort[0];
    let minPrem = cohort[0];
    let maxTotal = cohort[0];
    let minTotal = cohort[0];

    for (const m of cohort) {
      if (m.premium_downs > maxPrem.premium_downs) maxPrem = m;
      if (m.premium_downs < minPrem.premium_downs) minPrem = m;
      if (m.total_downs > maxTotal.total_downs) maxTotal = m;
      if (m.total_downs < minTotal.total_downs) minTotal = m;
    }

    const premSkew = maxPrem.premium_downs - minPrem.premium_downs;
    if (premSkew >= 2) {
      imbalanceAlerts.push({
        type: 'premium_skew',
        severity: 'warning',
        dealer_id: maxPrem.dealer_id,
        dealer_name: maxPrem.dealer_name,
        spread: premSkew,
        message: `Premium Table Skew Detected (${maxPrem.dealer_name}: ${maxPrem.premium_downs} Vs ${minPrem.dealer_name}: ${minPrem.premium_downs})`,
      });
    }

    const totalSkew = maxTotal.total_downs - minTotal.total_downs;
    if (totalSkew >= 3) {
      imbalanceAlerts.push({
        type: 'down_skew',
        severity: 'warning',
        dealer_id: maxTotal.dealer_id,
        dealer_name: maxTotal.dealer_name,
        spread: totalSkew,
        message: `Down Count Imbalance Detected (${maxTotal.dealer_name}: ${maxTotal.total_downs} Vs ${minTotal.dealer_name}: ${minTotal.total_downs})`,
      });
    }
  }

  return {
    fairness_score: fairnessScore,
    overdue_break_count: overdueBreakCount,
    average_downs: averageDowns,
    total_downs: totalRoomDowns,
    active_dealer_count: cohort.length,
    dealer_metrics: dealerMetrics,
    imbalance_alerts: imbalanceAlerts,
    policy: effectivePolicy,
  };
}

/**
 * Compute an optimal, break-compliant next dealer push schedule.
 */
export function computeOptimalDealerPush({
  dealers = [],
  activeTables = [],
  rotations = [],
  games = [],
  policy = DEFAULT_BREAK_POLICY,
  nowMs = Date.now(),
} = {}) {
  const effectivePolicy = sanitizePolicy(policy);
  const safeNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const safeTables = Array.isArray(activeTables) ? activeTables.filter(Boolean) : [];
  const safeGames = Array.isArray(games) ? games.filter(Boolean) : [];
  const safeDealers = Array.isArray(dealers) ? dealers.filter(Boolean) : [];
  const safeRotations = Array.isArray(rotations) ? rotations.filter(Boolean) : [];

  const currentMetrics = computeDealerFairnessMetrics({
    dealers: safeDealers,
    rotations: safeRotations,
    tables: safeTables,
    games: safeGames,
    policy: effectivePolicy,
    nowMs: safeNowMs,
  });

  const activeGameByTableId = new Map();
  const activeGameByTableNumber = new Map();
  for (const g of safeGames) {
    const isActiveGame = !g.status || ['running', 'waiting', 'active'].includes(String(g.status).toLowerCase());
    if (!isActiveGame) continue;
    if (g.table_id != null && !activeGameByTableId.has(String(g.table_id))) {
      activeGameByTableId.set(String(g.table_id), g);
    }
    if (g.table_number != null && !activeGameByTableNumber.has(String(g.table_number))) {
      activeGameByTableNumber.set(String(g.table_number), g);
    }
  }

  // Separate mandatory breaks from eligible on-shift dealers
  const breaksRequired = [];
  const eligible = [];

  for (const m of currentMetrics.dealer_metrics) {
    if (m.current_status === 'off_duty') continue;
    if (m.break_overdue) {
      const reason = m.consecutive_downs >= effectivePolicy.maxConsecutiveDowns
        ? `Mandatory Break (${m.consecutive_downs} Consecutive Downs)`
        : `Mandatory Break (${m.minutes_since_break} Min Without Break)`;
      breaksRequired.push({
        dealer_id: m.dealer_id,
        dealer_name: m.dealer_name,
        consecutive_downs: m.consecutive_downs,
        minutes_since_break: m.minutes_since_break,
        reason,
      });
    } else {
      eligible.push(m);
    }
  }

  // Enrich & sort active tables by tier (premium -> standard -> tournament), then table_number
  const enrichedTables = safeTables.map((tbl) => {
    const matchedGame = (tbl.id != null ? activeGameByTableId.get(String(tbl.id)) : null)
      || (tbl.table_number != null ? activeGameByTableNumber.get(String(tbl.table_number)) : null)
      || null;
    const merged = {
      ...tbl,
      game_type: matchedGame?.game_type || tbl.game_type || null,
      stakes: matchedGame?.stakes || tbl.stakes || null,
      is_premium: tbl.is_premium === true || matchedGame?.is_premium === true,
    };
    return {
      ...merged,
      table_tier: classifyTableTier(merged),
    };
  });

  enrichedTables.sort((a, b) => {
    const tierDiff = (TIER_PRIORITY[a.table_tier] ?? 1) - (TIER_PRIORITY[b.table_tier] ?? 1);
    if (tierDiff !== 0) return tierDiff;
    const numDiff = Number(a.table_number || 0) - Number(b.table_number || 0);
    if (numDiff !== 0) return numDiff;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  const remaining = eligible.slice();
  const assignments = [];
  const unassignedTables = [];

  for (const tbl of enrichedTables) {
    if (remaining.length === 0) {
      unassignedTables.push({
        table_id: tbl.id ?? null,
        table_number: tbl.table_number ?? null,
        table_tier: tbl.table_tier,
        reason: 'No Eligible Dealer Available',
      });
      continue;
    }

    const tblNumStr = tbl.table_number != null ? String(tbl.table_number) : null;

    remaining.sort((a, b) => {
      if (tbl.table_tier === 'premium') {
        if (a.premium_downs !== b.premium_downs) return a.premium_downs - b.premium_downs;
        if (a.total_downs !== b.total_downs) return a.total_downs - b.total_downs;
      } else {
        if (a.total_downs !== b.total_downs) return a.total_downs - b.total_downs;
      }

      const aRepeat = tblNumStr !== null && a.last_table_number != null && String(a.last_table_number) === tblNumStr ? 1 : 0;
      const bRepeat = tblNumStr !== null && b.last_table_number != null && String(b.last_table_number) === tblNumStr ? 1 : 0;
      if (aRepeat !== bRepeat) return aRepeat - bRepeat;

      if (a.consecutive_downs !== b.consecutive_downs) return a.consecutive_downs - b.consecutive_downs;

      return String(a.dealer_id).localeCompare(String(b.dealer_id));
    });

    const chosen = remaining.shift();
    const avoidedRepeat = tblNumStr !== null && chosen.last_table_number != null && String(chosen.last_table_number) !== tblNumStr;

    let reason;
    if (tbl.table_tier === 'premium') {
      reason = avoidedRepeat
        ? `Lowest Premium Downs (${chosen.premium_downs}) & New Table`
        : `Lowest Premium Downs (${chosen.premium_downs} Premium, ${chosen.total_downs} Total)`;
    } else if (tbl.table_tier === 'tournament') {
      reason = avoidedRepeat
        ? `Lowest Total Downs (${chosen.total_downs}) & Fresh Table`
        : `Lowest Total Downs (${chosen.total_downs} Total)`;
    } else {
      reason = avoidedRepeat
        ? `Balanced Down Load (${chosen.total_downs} Total) & New Table`
        : `Balanced Down Load (${chosen.total_downs} Total)`;
    }

    assignments.push({
      dealer_id: chosen.dealer_id,
      dealer_name: chosen.dealer_name,
      table_id: tbl.id ?? null,
      table_number: tbl.table_number ?? null,
      table_tier: tbl.table_tier,
      reason,
    });
  }

  // Project fairness score if this push and mandatory breaks are applied now
  const breakIds = new Set(breaksRequired.map((b) => String(b.dealer_id)));
  const assignedIds = new Set(assignments.map((a) => String(a.dealer_id)));
  const nowIso = new Date(safeNowMs).toISOString();

  const projectedDealers = safeDealers.map((d) => {
    const key = String(d.id);
    if (breakIds.has(key)) {
      return { ...d, current_status: 'on_break', break_started_at: nowIso };
    }
    if (assignedIds.has(key)) {
      return { ...d, current_status: 'dealing', break_started_at: null };
    }
    return d;
  });

  const projectedRotations = [
    ...safeRotations.map((r) => (!r.ended_at ? { ...r, ended_at: nowIso } : r)),
    ...assignments.map((a) => ({
      dealer_id: a.dealer_id,
      dealer_name: a.dealer_name,
      table_id: a.table_id,
      table_number: a.table_number,
      started_at: nowIso,
      ended_at: null,
      is_premium: a.table_tier === 'premium',
      table_type: a.table_tier === 'tournament' ? 'tournament' : undefined,
    })),
  ];

  const projectedMetrics = computeDealerFairnessMetrics({
    dealers: projectedDealers,
    rotations: projectedRotations,
    tables: safeTables,
    games: safeGames,
    policy: effectivePolicy,
    nowMs: safeNowMs,
  });

  return {
    assignments,
    breaks_required: breaksRequired,
    unassigned_tables: unassignedTables,
    projected_fairness_score: projectedMetrics.fairness_score,
    current_fairness_score: currentMetrics.fairness_score,
  };
}
