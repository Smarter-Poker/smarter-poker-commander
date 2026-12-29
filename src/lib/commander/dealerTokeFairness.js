/**
 * Dealer Down Fairness & Pro-Rata Toke-Pool Split Calculator (P7-02)
 *
 * Computes per-dealer down counts, high-stakes vs. standard down mix,
 * fairness variance index (coefficient of variation), verified toke-seal
 * pool total, and exact cents-accurate pro-rata toke payout split
 * (Hamilton / Largest Remainder Method so sum(payout_cents) === verified_pool_cents).
 */

const HIGH_STAKES_MIN_BB = 5;
const HIGH_STAKES_KEYWORDS = ['high', 'vip', 'nosebleed', 'big bet'];

/** @param {unknown} dollars */
function toCents(dollars) {
  const n = Number(dollars);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

/**
 * @param {number} val
 * @param {number} [decimals]
 */
function roundTo(val, decimals = 4) {
  if (!Number.isFinite(val)) return 0;
  const factor = 10 ** decimals;
  return Math.round((val + Number.EPSILON) * factor) / factor;
}

/**
 * Classify whether a dealer rotation down was dealt at a high-stakes table.
 * @param {any} rotation
 */
export function isHighStakesRotation(rotation) {
  if (!rotation || typeof rotation !== 'object') return false;
  if (rotation.is_high_stakes === true || rotation.high_stakes === true) return true;
  if (rotation.is_high_stakes === false || rotation.high_stakes === false) return false;

  const bigBlind = Number(rotation.big_blind ?? rotation.commander_tables?.big_blind ?? 0);
  if (Number.isFinite(bigBlind) && bigBlind >= HIGH_STAKES_MIN_BB) return true;

  const minBuyin = Number(rotation.min_buyin ?? rotation.commander_tables?.min_buyin ?? 0);
  if (Number.isFinite(minBuyin) && minBuyin >= 500) return true;

  const stakesRaw = String(
    rotation.stakes
    || rotation.game_stakes
    || rotation.commander_tables?.stakes
    || rotation.table_stakes
    || '',
  ).trim().toLowerCase();

  if (stakesRaw) {
    if (HIGH_STAKES_KEYWORDS.some((kw) => stakesRaw.includes(kw))) return true;
    const nums = stakesRaw.match(/\d+(?:\.\d+)?/g);
    if (nums && nums.length >= 2) {
      const bb = Number(nums[1]);
      if (Number.isFinite(bb) && bb >= HIGH_STAKES_MIN_BB) return true;
    } else if (nums && nums.length === 1) {
      const stake = Number(nums[0]);
      if (Number.isFinite(stake) && stake >= HIGH_STAKES_MIN_BB) return true;
    }
  }

  return false;
}

/** @param {any} rotation */
function computeRotationMinutes(rotation) {
  const explicit = Number(rotation?.duration_minutes);
  if (Number.isFinite(explicit) && explicit > 0) return Math.round(explicit);
  if (rotation?.started_at && rotation?.ended_at) {
    const startMs = new Date(rotation.started_at).getTime();
    const endMs = new Date(rotation.ended_at).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      return Math.round((endMs - startMs) / 60_000);
    }
  }
  return 0;
}

/**
 * Compute dealer down fairness metrics and cents-exact pro-rata toke split.
 *
 * @param {object} [params]
 * @param {Array<any>} [params.rotations]
 * @param {Array<any>} [params.tokeSeals]
 * @param {Array<any>} [params.dealers]
 */
export function computeDealerTokeFairness({ rotations = [], tokeSeals = [], dealers = [] } = {}) {
  const safeRotations = Array.isArray(rotations) ? rotations : [];
  const safeSeals = Array.isArray(tokeSeals) ? tokeSeals : [];
  const safeDealers = Array.isArray(dealers) ? dealers : [];

  const dealerMap = new Map();

  for (const d of safeDealers) {
    if (!d || d.id === undefined || d.id === null) continue;
    const id = String(d.id);
    dealerMap.set(id, {
      dealer_id: id,
      dealer_name: String(d.name || d.dealer_name || 'Dealer').trim() || 'Dealer',
      total_downs: 0,
      high_stakes_downs: 0,
      standard_downs: 0,
      minutes_dealt: 0,
    });
  }

  for (const r of safeRotations) {
    if (!r || typeof r !== 'object') continue;
    const rawId = r.dealer_id ?? r.commander_dealers?.id;
    if (rawId === undefined || rawId === null || rawId === '') continue;
    const id = String(rawId);
    if (!dealerMap.has(id)) {
      dealerMap.set(id, {
        dealer_id: id,
        dealer_name: String(r.dealer_name || r.commander_dealers?.name || 'Dealer').trim() || 'Dealer',
        total_downs: 0,
        high_stakes_downs: 0,
        standard_downs: 0,
        minutes_dealt: 0,
      });
    }
    const entry = dealerMap.get(id);
    entry.total_downs += 1;
    if (isHighStakesRotation(r)) {
      entry.high_stakes_downs += 1;
    } else {
      entry.standard_downs += 1;
    }
    entry.minutes_dealt += computeRotationMinutes(r);
  }

  let verifiedPoolCents = 0;
  let disputedPoolCents = 0;
  let verifiedSealCount = 0;
  let disputedSealCount = 0;

  for (const seal of safeSeals) {
    if (!seal || typeof seal !== 'object') continue;
    const status = String(seal.status || 'verified').trim().toLowerCase();
    const cents = toCents(seal.counted_amount_dollars);
    if (status === 'verified' || status === 'settled') {
      verifiedPoolCents += cents;
      verifiedSealCount += 1;
    } else if (status === 'disputed') {
      disputedPoolCents += cents;
      disputedSealCount += 1;
    }
  }

  const allEntries = [...dealerMap.values()].sort((a, b) => a.dealer_id.localeCompare(b.dealer_id));
  const totalDowns = allEntries.reduce((sum, d) => sum + d.total_downs, 0);

  // Fairness variance index (coefficient of variation of downs across active dealers)
  const activeEntries = allEntries.filter((d) => d.total_downs > 0);
  const sample = activeEntries.length > 0 ? activeEntries : allEntries;
  let meanDowns = 0;
  let minDowns = 0;
  let maxDowns = 0;
  let fairnessVarianceIndex = 0;

  if (sample.length > 0) {
    const counts = sample.map((d) => d.total_downs);
    meanDowns = counts.reduce((s, c) => s + c, 0) / counts.length;
    minDowns = Math.min(...counts);
    maxDowns = Math.max(...counts);
    if (meanDowns > 0 && counts.length > 1) {
      const variance = counts.reduce((s, c) => s + (c - meanDowns) ** 2, 0) / counts.length;
      fairnessVarianceIndex = roundTo(Math.sqrt(variance) / meanDowns, 4);
    }
  }

  // Exact pro-rata split using Largest Remainder Method (Hamilton apportionment)
  const payoutByDealer = new Map();
  let totalAllocatedCents = 0;

  if (totalDowns > 0 && verifiedPoolCents > 0) {
    const shares = allEntries.map((d) => {
      if (d.total_downs <= 0) {
        return { dealer_id: d.dealer_id, floorCents: 0, remainder: 0 };
      }
      const exactNumerator = verifiedPoolCents * d.total_downs;
      const floorCents = Math.floor(exactNumerator / totalDowns);
      const remainder = exactNumerator % totalDowns;
      return { dealer_id: d.dealer_id, floorCents, remainder };
    });

    let distributed = shares.reduce((sum, s) => sum + s.floorCents, 0);
    let remainingCents = verifiedPoolCents - distributed;

    // Sort descending by remainder, then deterministic ascending by dealer_id
    const ranked = [...shares]
      .filter((s) => s.remainder > 0)
      .sort((a, b) => {
        if (b.remainder !== a.remainder) return b.remainder - a.remainder;
        return a.dealer_id.localeCompare(b.dealer_id);
      });

    const bonusSet = new Set();
    for (let i = 0; i < remainingCents && i < ranked.length; i += 1) {
      bonusSet.add(ranked[i].dealer_id);
    }

    for (const s of shares) {
      const cents = s.floorCents + (bonusSet.has(s.dealer_id) ? 1 : 0);
      payoutByDealer.set(s.dealer_id, cents);
      totalAllocatedCents += cents;
    }
  }

  const dealerResults = allEntries
    .map((d) => {
      const payoutCents = payoutByDealer.get(d.dealer_id) || 0;
      return {
        dealer_id: d.dealer_id,
        dealer_name: d.dealer_name,
        total_downs: d.total_downs,
        high_stakes_downs: d.high_stakes_downs,
        standard_downs: d.standard_downs,
        high_stakes_ratio: d.total_downs > 0 ? roundTo(d.high_stakes_downs / d.total_downs, 4) : 0,
        minutes_dealt: d.minutes_dealt,
        share_pct: totalDowns > 0 ? roundTo((d.total_downs / totalDowns) * 100, 2) : 0,
        payout_cents: payoutCents,
        payout_dollars: roundTo(payoutCents / 100, 2),
      };
    })
    .sort((a, b) => {
      if (b.total_downs !== a.total_downs) return b.total_downs - a.total_downs;
      return a.dealer_name.localeCompare(b.dealer_name);
    });

  return {
    total_downs: totalDowns,
    active_dealer_count: activeEntries.length,
    verified_seal_count: verifiedSealCount,
    disputed_seal_count: disputedSealCount,
    verified_pool_cents: verifiedPoolCents,
    verified_pool_dollars: roundTo(verifiedPoolCents / 100, 2),
    disputed_pool_dollars: roundTo(disputedPoolCents / 100, 2),
    total_allocated_cents: totalAllocatedCents,
    total_allocated_dollars: roundTo(totalAllocatedCents / 100, 2),
    unallocated_pool_cents: verifiedPoolCents - totalAllocatedCents,
    mean_downs: roundTo(meanDowns, 2),
    min_downs: minDowns,
    max_downs: maxDowns,
    down_spread: maxDowns - minDowns,
    fairness_variance_index: fairnessVarianceIndex,
    dealers: dealerResults,
  };
}
