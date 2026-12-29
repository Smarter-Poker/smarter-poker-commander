/**
 * Built-In Final-Table ICM & Chip-Chop Calculator (P5-10)
 *
 * Pure, deterministic Malmuth-Harville ICM probability/equity solver for 2–10
 * remaining In-The-Money (ITM) players, side-by-side Chip-Chop calculator,
 * chips-in-play reconciliation guard, ITM surface visibility gate, and
 * automatic IRS Form W-2G ($5,000+ net winnings) threshold flagging.
 */

export const MAX_ICM_PLAYERS = 10;
export const MIN_ICM_PLAYERS = 2;
export const W2G_NET_WIN_THRESHOLD = 5000;
export const ACTIVE_ICM_STATUSES = Object.freeze([
  'running',
  'active',
  'paused',
  'final_table',
  'in_progress',
]);

/**
 * Returns true ONLY when the tournament is active/paused/final_table AND
 * remainingPlayers is between 2 and paidPlaces inclusive.
 *
 * @param {{ remainingPlayers?: number, paidPlaces?: number, status?: string }} params
 * @returns {boolean}
 */
export function isInTheMoneyForIcm({ remainingPlayers, paidPlaces, status } = {}) {
  const normStatus = String(status || '').trim().toLowerCase();
  if (!ACTIVE_ICM_STATUSES.includes(normStatus)) return false;
  const rem = Number(remainingPlayers);
  const paid = Number(paidPlaces);
  if (!Number.isInteger(rem) || !Number.isInteger(paid)) return false;
  if (rem < MIN_ICM_PLAYERS || paid < MIN_ICM_PLAYERS) return false;
  return rem <= paid;
}

/**
 * Largest-remainder (Hamilton) deterministic rounding so the sum of rounded
 * allocations equals `targetUnits` with zero lost or created units.
 * Ties break deterministically by larger stack, then lower original index.
 *
 * @param {number[]} rawAmounts
 * @param {number} targetUnits - Integer target in smallest unit (dollars or cents)
 * @param {number[]} tieBreakStacks
 * @returns {number[]}
 */
function largestRemainderRound(rawAmounts, targetUnits, tieBreakStacks) {
  const floors = rawAmounts.map((v) => Math.floor(v + 1e-12));
  let remainder = Math.round(targetUnits) - floors.reduce((a, b) => a + b, 0);
  const order = rawAmounts.map((v, idx) => ({
    idx,
    frac: v - floors[idx],
    stack: Number(tieBreakStacks[idx]) || 0,
  }));

  if (remainder > 0) {
    order.sort((a, b) => (b.frac - a.frac) || (b.stack - a.stack) || (a.idx - b.idx));
    for (let i = 0; i < remainder; i += 1) {
      floors[order[i % order.length].idx] += 1;
    }
  } else if (remainder < 0) {
    order.sort((a, b) => (a.frac - b.frac) || (a.stack - b.stack) || (b.idx - a.idx));
    for (let i = 0; i < -remainder; i += 1) {
      const idx = order[i % order.length].idx;
      if (floors[idx] > 0) floors[idx] -= 1;
    }
  }
  return floors;
}

/**
 * Exact Malmuth-Harville finish-position equity solver via memoized bitmask DP.
 *
 * For N <= 10 players, the state space is at most 2^10 = 1024 subsets, making
 * exact recursion instantaneous (< 1 ms) and 100% deterministic.
 *
 * @param {number[]} stacks - Positive chip counts (length N, 2 <= N <= 10)
 * @param {number[]} prizes - Remaining prize amounts (length >= N, descending)
 * @returns {{ equities: number[], firstPlaceProbs: number[] }}
 */
function solveMalmuthHarville(stacks, prizes) {
  const n = stacks.length;
  const totalChips = stacks.reduce((a, b) => a + b, 0);
  const prizeVec = Array.from({ length: n }, (_, k) => Math.max(0, Number(prizes[k]) || 0));

  // Memoize expected remaining payout vector for a given bitmask of STILL-UNASSIGNED players
  // at finish slot `depth` (0 = 1st place, n-1 = last place).
  // Wait: simpler & faster top-down recursion over bitmask of ALREADY-PLACED players:
  // popcount(mask) = depth = next place to award.
  // For each mask, returns Float64Array(n) of expected prizes for every player given `mask` placed.
  /** @type {Map<number, Float64Array>} */
  const memo = new Map();

  /**
   * @param {number} placedMask
   * @param {number} depth
   * @param {number} remainingChips
   * @returns {Float64Array}
   */
  function solve(placedMask, depth, remainingChips) {
    if (depth >= n) {
      return new Float64Array(n);
    }
    const cached = memo.get(placedMask);
    if (cached) return cached;

    const result = new Float64Array(n);
    const prizeForPlace = prizeVec[depth];

    // Optimization: if all remaining prizes from `depth..n-1` are equal (e.g. all 0),
    // every unplaced player gets that prize with probability 1.
    let allEqual = true;
    for (let k = depth + 1; k < n; k += 1) {
      if (Math.abs(prizeVec[k] - prizeForPlace) > 1e-12) {
        allEqual = false;
        break;
      }
    }
    if (allEqual) {
      for (let i = 0; i < n; i += 1) {
        if ((placedMask & (1 << i)) === 0) {
          result[i] = prizeForPlace;
        }
      }
      memo.set(placedMask, result);
      return result;
    }

    if (remainingChips <= 0) {
      memo.set(placedMask, result);
      return result;
    }

    for (let i = 0; i < n; i += 1) {
      const bit = 1 << i;
      if ((placedMask & bit) !== 0) continue;
      const prob = stacks[i] / remainingChips;
      if (prob <= 0) continue;
      result[i] += prob * prizeForPlace;
      if (depth + 1 < n) {
        const sub = solve(placedMask | bit, depth + 1, remainingChips - stacks[i]);
        for (let j = 0; j < n; j += 1) {
          if (j !== i && (placedMask & (1 << j)) === 0) {
            result[j] += prob * sub[j];
          }
        }
      }
    }

    memo.set(placedMask, result);
    return result;
  }

  const equitiesArr = solve(0, 0, totalChips);
  const firstPlaceProbs = stacks.map((s) => (totalChips > 0 ? s / totalChips : 0));
  return {
    equities: Array.from(equitiesArr),
    firstPlaceProbs,
  };
}

/**
 * Validates that entered chip stacks reconcile with expected chips in play.
 *
 * @param {{ enteredStacks?: number[], expectedTotalChips?: number, tolerancePct?: number }} [params]
 */
export function validateChipsInPlay({ enteredStacks = [], expectedTotalChips = 0, tolerancePct = 2 } = {}) {
  const stacks = Array.isArray(enteredStacks) ? enteredStacks.map((v) => Number(v)) : [];
  if (stacks.some((v) => !Number.isFinite(v) || v < 0)) {
    return {
      ok: false,
      enteredTotal: 0,
      expectedTotal: Number(expectedTotalChips) || 0,
      diff: 0,
      diffPct: 100,
      requiresTdOverride: true,
      message: 'Every Player Chip Count Must Be A Non-Negative Number.',
    };
  }
  const enteredTotal = Math.round(stacks.reduce((a, b) => a + b, 0));
  const expectedTotal = Math.round(Number(expectedTotalChips) || 0);
  if (enteredTotal <= 0) {
    return {
      ok: false,
      enteredTotal,
      expectedTotal,
      diff: -expectedTotal,
      diffPct: 100,
      requiresTdOverride: true,
      message: 'Total Entered Chips Must Be Greater Than Zero.',
    };
  }
  if (expectedTotal <= 0) {
    return {
      ok: true,
      enteredTotal,
      expectedTotal: 0,
      diff: 0,
      diffPct: 0,
      requiresTdOverride: false,
      message: 'Expected Chips In Play Not Configured; Using Entered Total.',
    };
  }
  const diff = enteredTotal - expectedTotal;
  const diffPct = Math.round((Math.abs(diff) / expectedTotal) * 10000) / 100;
  const tol = Math.max(0, Number(tolerancePct) || 0);
  const ok = diffPct <= tol;
  return {
    ok,
    enteredTotal,
    expectedTotal,
    diff,
    diffPct,
    requiresTdOverride: !ok,
    message: ok
      ? `Chips Reconciled (${enteredTotal.toLocaleString()} Vs ${expectedTotal.toLocaleString()} Expected, ${diffPct}% Variance).`
      : `Chip Count Discrepancy: Entered ${enteredTotal.toLocaleString()} Vs Expected ${expectedTotal.toLocaleString()} (${diff > 0 ? '+' : ''}${diff.toLocaleString()}, ${diffPct}% Exceeds ${tol}% Tolerance). TD Override Reason Required.`,
  };
}

/**
 * @param {{ players: Array<Record<string, any>>, remainingPrizes: number[], saveForFirst?: number, precision?: 'dollars' | 'cents' | string }} params
 */
function normalizeInputs({ players, remainingPrizes, saveForFirst = 0, precision = 'dollars' }) {
  if (!Array.isArray(players) || players.length < MIN_ICM_PLAYERS || players.length > MAX_ICM_PLAYERS) {
    throw new Error(`ICM Requires Between ${MIN_ICM_PLAYERS} And ${MAX_ICM_PLAYERS} Remaining Players.`);
  }
  if (!Array.isArray(remainingPrizes) || remainingPrizes.length < players.length) {
    throw new Error('Remaining Prizes Must Have At Least One Prize Per Remaining Player.');
  }
  const scale = precision === 'cents' ? 100 : 1;
  const stacks = players.map((p, i) => {
    const chips = Number(p?.chips ?? p?.current_chips);
    if (!Number.isFinite(chips) || chips <= 0) {
      throw new Error(`Player At Index ${i} Must Have Positive Chips.`);
    }
    return chips;
  });
  const totalChips = stacks.reduce((a, b) => a + b, 0);
  const activePrizes = remainingPrizes.slice(0, players.length).map((v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error('Remaining Prizes Must Be Non-Negative Numbers.');
    return n;
  });
  // Sort prizes descending so slot 0 is 1st place
  activePrizes.sort((a, b) => b - a);
  const totalPrizePool = activePrizes.reduce((a, b) => a + b, 0);
  const save = Math.max(0, Number(saveForFirst) || 0);
  if (save > totalPrizePool) {
    throw new Error('Save For First Cannot Exceed Remaining Prize Pool.');
  }
  // Deduct saveForFirst from the top prize(s) cleanly so adjusted prizes sum to (totalPrizePool - save)
  const adjustedPrizes = [...activePrizes];
  let toDeduct = save;
  for (let i = 0; i < adjustedPrizes.length && toDeduct > 0; i += 1) {
    const take = Math.min(adjustedPrizes[i], toDeduct);
    adjustedPrizes[i] -= take;
    toDeduct -= take;
  }
  const distributablePool = totalPrizePool - save;
  return { scale, stacks, totalChips, activePrizes, adjustedPrizes, totalPrizePool, save, distributablePool };
}

/**
 * @param {Record<string, any>} player
 * @param {number} idx
 * @param {number} payout
 * @param {number} exactEquity
 * @param {number} chipSharePct
 * @param {number} totalChips
 * @param {number | null} [firstPlaceProb]
 */
function decoratePlayerResult(player, idx, payout, exactEquity, chipSharePct, totalChips, firstPlaceProb = null) {
  const buyIn = Math.max(0, Number(player?.buyIn ?? player?.buy_in ?? player?.total_invested ?? 0) || 0);
  const netWin = Math.round((payout - buyIn) * 100) / 100;
  const w2gRequired = netWin >= W2G_NET_WIN_THRESHOLD;
  return {
    entryId: player?.entryId ?? player?.entry_id ?? player?.id ?? `slot-${idx + 1}`,
    playerId: player?.playerId ?? player?.player_id ?? null,
    playerName: String(player?.playerName ?? player?.player_name ?? player?.name ?? `Player ${idx + 1}`).trim(),
    seatNumber: player?.seatNumber ?? player?.seat_number ?? null,
    tableNumber: player?.tableNumber ?? player?.table_number ?? null,
    chips: Number(player?.chips ?? player?.current_chips),
    chipSharePct: Math.round(chipSharePct * 10000) / 100,
    ...(firstPlaceProb !== null ? { firstPlaceProbPct: Math.round(firstPlaceProb * 10000) / 100 } : {}),
    exactEquity: Math.round(exactEquity * 100) / 100,
    payout,
    buyIn,
    netWin,
    w2gRequired,
    totalChips,
  };
}

/**
 * Computes exact Malmuth-Harville ICM payouts with guaranteed pool conservation:
 * `sum(payouts) + saveForFirst === sum(remainingPrizes)`.
 *
 * @param {{ players: Array<Record<string, any>>, remainingPrizes: number[], saveForFirst?: number, precision?: 'dollars' | 'cents' | string }} params
 */
export function computeIcmPayouts({ players, remainingPrizes, saveForFirst = 0, precision = 'dollars' }) {
  const {
    scale, stacks, totalChips, adjustedPrizes, totalPrizePool, save, distributablePool,
  } = normalizeInputs({ players, remainingPrizes, saveForFirst, precision });

  const { equities, firstPlaceProbs } = solveMalmuthHarville(stacks, adjustedPrizes);
  const targetUnits = Math.round(distributablePool * scale);
  const roundedUnits = largestRemainderRound(equities.map((e) => e * scale), targetUnits, stacks);
  const roundedPayouts = roundedUnits.map((u) => u / scale);

  const results = players.map((p, idx) => decoratePlayerResult(
    p,
    idx,
    roundedPayouts[idx],
    equities[idx],
    stacks[idx] / totalChips,
    totalChips,
    firstPlaceProbs[idx],
  ));

  return {
    method: 'icm',
    precision,
    totalChips,
    totalPrizePool: Math.round(totalPrizePool * scale) / scale,
    saveForFirst: Math.round(save * scale) / scale,
    distributablePool: targetUnits / scale,
    sumPayouts: roundedUnits.reduce((a, b) => a + b, 0) / scale,
    players: results,
    w2gCount: results.filter((r) => r.w2gRequired).length,
  };
}

/**
 * Computes Chip-Chop payouts (each player receives last-place floor + proportional
 * share of remaining distributable pool) with guaranteed pool conservation:
 * `sum(payouts) + saveForFirst === sum(remainingPrizes)`.
 *
 * @param {{ players: Array<Record<string, any>>, remainingPrizes: number[], saveForFirst?: number, precision?: 'dollars' | 'cents' | string }} params
 */
export function computeChipChopPayouts({ players, remainingPrizes, saveForFirst = 0, precision = 'dollars' }) {
  const {
    scale, stacks, totalChips, adjustedPrizes, totalPrizePool, save, distributablePool,
  } = normalizeInputs({ players, remainingPrizes, saveForFirst, precision });

  const floorPrize = adjustedPrizes[adjustedPrizes.length - 1] || 0;
  const remainderPool = Math.max(0, distributablePool - floorPrize * players.length);
  const rawEquities = stacks.map((s) => floorPrize + (remainderPool * (s / totalChips)));
  const targetUnits = Math.round(distributablePool * scale);
  const roundedUnits = largestRemainderRound(rawEquities.map((e) => e * scale), targetUnits, stacks);
  const roundedPayouts = roundedUnits.map((u) => u / scale);

  const results = players.map((p, idx) => decoratePlayerResult(
    p,
    idx,
    roundedPayouts[idx],
    rawEquities[idx],
    stacks[idx] / totalChips,
    totalChips,
    null,
  ));

  return {
    method: 'chip_chop',
    precision,
    totalChips,
    totalPrizePool: Math.round(totalPrizePool * scale) / scale,
    saveForFirst: Math.round(save * scale) / scale,
    distributablePool: targetUnits / scale,
    sumPayouts: roundedUnits.reduce((a, b) => a + b, 0) / scale,
    players: results,
    w2gCount: results.filter((r) => r.w2gRequired).length,
  };
}
