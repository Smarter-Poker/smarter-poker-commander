/**
 * ICM (Independent Chip Model) & Chip-Chop Calculator
 *
 * Exact Malmuth-Harville dynamic program over finished-player subsets:
 *   f[S] = probability that the exact subset S of players has finished (in any order)
 *   f[{}] = 1
 *   f[S u {i}] += f[S] * stack[i] / (totalChips - chips(S))
 *
 * Runs exact O(2^n * n) subset DP up to EXACT_MAX = 18 players (covering every
 * final table and two-table redraw without approximation) and normalized
 * power-law compression above 18 players, reconciled penny-exact to the active
 * remaining prize pool.
 */

export const EXACT_MAX = 18;

/** Round an array of dollar values to cents so the sum matches `target` to the penny. */
function reconcileToTotal(values, target) {
  const cents = values.map((v) => Math.round(v * 100));
  const targetCents = Math.round(target * 100);
  let drift = targetCents - cents.reduce((a, b) => a + b, 0);
  if (drift !== 0 && cents.length > 0) {
    const order = cents
      .map((c, i) => ({ c, i, frac: (values[i] * 100) - Math.floor(values[i] * 100) }))
      .sort((a, b) => (drift > 0 ? (b.frac - a.frac) || (b.c - a.c) : (a.frac - b.frac) || (b.c - a.c)))
      .map((x) => x.i);
    let k = 0;
    const step = drift > 0 ? 1 : -1;
    while (drift !== 0) {
      const idx = order[k % order.length];
      if (step < 0 && cents[idx] <= 0 && order.some((j) => cents[j] > 0)) {
        k++;
        continue;
      }
      cents[idx] += step;
      drift -= step;
      k++;
    }
  }
  return cents.map((c) => c / 100);
}

/** Exact Malmuth-Harville equities via subset DP. */
export function computeExactMalmuthHarville(stacks, prizes, totalChips) {
  const n = stacks.length;
  const paid = Math.min(prizes.length, n);
  const size = 1 << n;

  const f = new Float64Array(size);
  const chipsIn = new Float64Array(size);
  const finishedCount = new Uint8Array(size);
  f[0] = 1;

  for (let mask = 1; mask < size; mask++) {
    const low = mask & -mask;
    const idx = 31 - Math.clz32(low);
    const rest = mask ^ low;
    chipsIn[mask] = chipsIn[rest] + stacks[idx];
    finishedCount[mask] = finishedCount[rest] + 1;
  }

  const equities = new Array(n).fill(0);

  for (let mask = 0; mask < size; mask++) {
    const prob = f[mask];
    if (prob === 0) continue;
    const position = finishedCount[mask];
    if (position >= paid) continue;
    const remaining = totalChips - chipsIn[mask];
    if (remaining <= 0) continue;

    const prize = Number(prizes[position]) || 0;
    for (let i = 0; i < n; i++) {
      const bit = 1 << i;
      if (mask & bit) continue;
      if (stacks[i] <= 0) continue;
      const step = prob * (stacks[i] / remaining);
      if (step === 0) continue;
      equities[i] += step * prize;
      f[mask | bit] += step;
    }
  }

  return equities;
}

/** Normalized power-law ICM compression for fields larger than EXACT_MAX. */
function largeFieldEquities(stacks, totalPrize, totalChips) {
  const COMPRESSION = 0.85;
  const weights = stacks.map((s) => (s > 0 ? Math.pow(s / totalChips, COMPRESSION) : 0));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum <= 0) return stacks.map(() => 0);
  return weights.map((w) => (w / weightSum) * totalPrize);
}

/**
 * Calculate ICM equity for all remaining players.
 * Note: Only the top `stacks.length` prizes can be won by `stacks.length` remaining
 * players; any deeper prizes belong to already-eliminated positions and are sliced off.
 *
 * @param {number[]} stacks - chip stacks for each remaining player
 * @param {number[]} prizes - prize amounts (1st, 2nd, 3rd, ...)
 * @returns {Object[]} [{ stack, equity, percentage }]
 */
export function calculateICM(stacks, prizes) {
  if (!stacks || stacks.length === 0) return [];
  if (!prizes || prizes.length === 0) {
    return stacks.map((s) => ({ stack: s, equity: 0, percentage: 0 }));
  }

  const safeStacks = stacks.map((s) => (Number.isFinite(Number(s)) && Number(s) > 0 ? Number(s) : 0));
  const activePlayersWithChips = safeStacks.filter((s) => s > 0).length;
  const totalChips = safeStacks.reduce((sum, s) => sum + s, 0);

  if (totalChips === 0 || activePlayersWithChips === 0) {
    return stacks.map((s) => ({ stack: s, equity: 0, percentage: 0 }));
  }

  const activePrizes = prizes
    .slice(0, activePlayersWithChips)
    .map((p) => (Number.isFinite(Number(p)) && Number(p) > 0 ? Number(p) : 0));
  const totalPrize = activePrizes.reduce((sum, p) => sum + p, 0);

  if (totalPrize === 0) {
    return stacks.map((s) => ({ stack: s, equity: 0, percentage: 0 }));
  }

  const raw = safeStacks.length <= EXACT_MAX
    ? computeExactMalmuthHarville(safeStacks, activePrizes, totalChips)
    : largeFieldEquities(safeStacks, totalPrize, totalChips);

  const settled = reconcileToTotal(raw, totalPrize);

  return stacks.map((stack, i) => ({
    stack,
    equity: settled[i],
    percentage: totalPrize > 0 ? Math.round((settled[i] / totalPrize) * 10000) / 100 : 0,
  }));
}

/**
 * Calculate chip chop (chip-proportional split, optionally honoring a min-cash floor).
 * @param {number[]} stacks - Array of chip stacks
 * @param {number|number[]} totalPrizeOrPrizes - Total remaining prize pool (number) or remaining prizes array
 * @param {Object} [options]
 * @param {number} [options.minCash=0] - Guaranteed floor per active player before splitting surplus
 * @returns {Object[]} [{ stack, chop, percentage }]
 */
export function calculateChipChop(stacks, totalPrizeOrPrizes, options = {}) {
  if (!stacks || stacks.length === 0) return [];
  const safeStacks = stacks.map((s) => (Number.isFinite(Number(s)) && Number(s) > 0 ? Number(s) : 0));
  const activeIndices = safeStacks.map((s, idx) => (s > 0 ? idx : -1)).filter((idx) => idx >= 0);
  const totalChips = safeStacks.reduce((sum, s) => sum + s, 0);

  let totalPrize = 0;
  let inferredMinCash = 0;
  if (Array.isArray(totalPrizeOrPrizes)) {
    const sliced = totalPrizeOrPrizes
      .slice(0, activeIndices.length)
      .map((p) => (Number.isFinite(Number(p)) && Number(p) > 0 ? Number(p) : 0));
    totalPrize = sliced.reduce((sum, p) => sum + p, 0);
    if (sliced.length >= activeIndices.length && activeIndices.length > 0) {
      inferredMinCash = Math.min(...sliced);
    }
  } else {
    totalPrize = Number.isFinite(Number(totalPrizeOrPrizes)) && Number(totalPrizeOrPrizes) > 0
      ? Number(totalPrizeOrPrizes)
      : 0;
  }

  if (!totalPrize) return [];
  if (totalChips === 0 || activeIndices.length === 0) {
    return stacks.map((s) => ({ stack: s, chop: 0, percentage: 0 }));
  }

  const requestedFloor = options.minCash !== undefined
    ? Math.max(0, Number(options.minCash) || 0)
    : inferredMinCash;
  const effectiveFloor = requestedFloor * activeIndices.length <= totalPrize ? requestedFloor : 0;
  const surplusPool = Math.max(0, totalPrize - effectiveFloor * activeIndices.length);

  const raw = safeStacks.map((s) => (s > 0 ? effectiveFloor + (s / totalChips) * surplusPool : 0));
  const settled = reconcileToTotal(raw, totalPrize);

  return stacks.map((stack, i) => ({
    stack,
    chop: settled[i],
    percentage: totalPrize > 0 ? Math.round((settled[i] / totalPrize) * 10000) / 100 : 0,
  }));
}

/**
 * Format money value
 * @param {number} amount
 * @returns {string}
 */
export function formatPrize(amount) {
  if (!amount && amount !== 0) return '$0.00';
  return '$' + Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
