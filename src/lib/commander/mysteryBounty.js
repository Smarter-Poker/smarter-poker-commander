/**
 * Mystery Bounty, PKO & Live Chip-Count Reconciliation Engine
 *
 * Pure deterministic domain math (isomorphic — uses universal Web Crypto
 * `globalThis.crypto.getRandomValues` with zero Node `crypto` import so
 * client bundles never pull `crypto-browserify`).
 */

import { displayPlayLevelNumber } from '../parseBlindStructure';

// Use the tournament setting when present. Older pools carry their own opening level.
export function mysteryGate(event) {
  const settings = event?.settings || {};
  const pool = settings.mystery_bounty || {};
  const mode = settings.mystery_bounty_activation_mode ?? settings.mystery_bounty_activation_gate
    ?? settings.mystery_bounty_activation ?? pool.activation_mode;
  const activationMode = mode ?? 'level';
  const activationLevel = Math.max(1, Number(settings.mystery_bounty_activation_level ?? pool.active_from_level) || 1);
  const currentLevel = Math.max(1,displayPlayLevelNumber(event?.blind_structure, event?.current_level));
  const currentDay = Number(event?.current_day) || 1;
  const isItm = Number(event?.players_remaining) > 0 && Number(event?.players_remaining) <= Number(event?.paying_places);
  const eligible = activationMode === 'immediate' || (activationMode === 'day2' && currentDay >= 2)
    || (activationMode === 'itm' && isItm) || (activationMode === 'level' && currentLevel >= activationLevel);
  return {activationMode,activationLevel,currentLevel,currentDay,isItm,eligible,managed:mode != null};
}

export const W2G_NET_THRESHOLD_USD = 5000;

function secureRandomInt(maxExclusive) {
  const limit = Math.max(1, Math.floor(Number(maxExclusive) || 1));
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    const maxUnbiased = Math.floor(0xffffffff / limit) * limit;
    let val = 0;
    do {
      globalThis.crypto.getRandomValues(arr);
      val = arr[0];
    } while (val >= maxUnbiased && maxUnbiased > 0);
    return val % limit;
  }
  return Math.floor(Math.random() * limit);
}

function secureHexSuffix(byteCount = 3) {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(byteCount);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.random().toString(16).slice(2, 2 + byteCount * 2).padEnd(byteCount * 2, '0');
}

export function normalizeEnvelopeTiers(rawTiers = []) {
  if (!Array.isArray(rawTiers)) return [];
  const tiers = [];
  for (const t of rawTiers) {
    if (!t || typeof t !== 'object') continue;
    const amount = Math.round(Number(t.amount) || 0);
    const totalCount = Math.max(0, Math.floor(Number(t.total_count ?? t.count ?? 0)));
    const drawnCount = Math.max(0, Math.min(totalCount, Math.floor(Number(t.drawn_count ?? 0))));
    if (amount <= 0 || totalCount <= 0) continue;
    tiers.push({
      id: String(t.id || `tier_${amount}_${tiers.length}`),
      label: typeof t.label === 'string' && t.label.trim() ? t.label.trim() : `$${amount.toLocaleString()} Envelope`,
      amount,
      total_count: totalCount,
      drawn_count: drawnCount,
      remaining_count: Math.max(0, totalCount - drawnCount),
      is_top_prize: Boolean(t.is_top_prize),
    });
  }
  tiers.sort((a, b) => b.amount - a.amount);
  if (tiers.length > 0 && !tiers.some((x) => x.is_top_prize)) {
    tiers[0].is_top_prize = true;
  }
  return tiers;
}

// Keep player and staff identifiers, history and prize inventory off the public clock.
export function publicMysteryCounts(tiers) {
  if (!Array.isArray(tiers) || !tiers.length) return null;
  const { total_envelopes, drawn_envelopes, remaining_envelopes } = summarizeMysteryBountyPool({ tiers });
  return { total_envelopes, drawn_envelopes, remaining_envelopes };
}

export function summarizeMysteryBountyPool(config = {}) {
  const tiers = normalizeEnvelopeTiers(config.tiers || []);
  const draws = Array.isArray(config.draws) ? config.draws : [];

  const totalEnvelopes = tiers.reduce((s, t) => s + t.total_count, 0);
  const remainingEnvelopes = tiers.reduce((s, t) => s + t.remaining_count, 0);
  const totalPoolUsd = tiers.reduce((s, t) => s + t.amount * t.total_count, 0);
  const awardedUsd = tiers.reduce((s, t) => s + t.amount * t.drawn_count, 0);
  const remainingPoolUsd = Math.max(0, totalPoolUsd - awardedUsd);
  const topRemainingTier = tiers.find((t) => t.remaining_count > 0) || null;
  const averageRemainingUsd = remainingEnvelopes > 0 ? Math.round(remainingPoolUsd / remainingEnvelopes) : 0;

  return {
    enabled: Boolean(config.enabled ?? tiers.length > 0),
    active_from_level: Math.max(1, Math.floor(Number(config.active_from_level) || 1)),
    tiers,
    draws,
    total_envelopes: totalEnvelopes,
    drawn_envelopes: totalEnvelopes - remainingEnvelopes,
    remaining_envelopes: remainingEnvelopes,
    total_pool_usd: totalPoolUsd,
    awarded_usd: awardedUsd,
    remaining_pool_usd: remainingPoolUsd,
    top_remaining_usd: topRemainingTier ? topRemainingTier.amount : 0,
    average_remaining_usd: averageRemainingUsd,
    latest_draw: draws.length > 0 ? draws[0] : null,
  };
}

/**
 * Draws one mystery bounty envelope cleanly from the remaining pool using
 * cryptographic randomness (`crypto.randomInt`) or an explicit selected tierId
 * (when a live physical envelope is opened on stage).
 */
export function drawMysteryBountyEnvelope(config = {}, {
  winnerName = '',
  winnerEntryId = null,
  eliminatedPlayerName = '',
  tierId = null,
  drawnBy = 'Tournament Director',
  tableNumber = null,
} = {}) {
  const tiers = normalizeEnvelopeTiers(config.tiers || []);
  const remainingPool = [];
  for (const tier of tiers) {
    for (let i = 0; i < tier.remaining_count; i += 1) {
      remainingPool.push(tier);
    }
  }
  if (remainingPool.length === 0) {
    return { ok: false, error: 'No Mystery Bounty Envelopes Remaining In Pool' };
  }

  let selectedTier = null;
  if (tierId) {
    selectedTier = tiers.find((t) => t.id === tierId && t.remaining_count > 0) || null;
    if (!selectedTier) {
      return { ok: false, error: 'Selected Envelope Tier Has No Envelopes Remaining' };
    }
  } else {
    const idx = secureRandomInt(remainingPool.length);
    selectedTier = remainingPool[idx];
  }

  const nextTiers = tiers.map((t) => {
    if (t.id !== selectedTier.id) return t;
    const nextDrawn = t.drawn_count + 1;
    return {
      ...t,
      drawn_count: nextDrawn,
      remaining_count: Math.max(0, t.total_count - nextDrawn),
    };
  });

  const drawRecord = {
    id: `mb_${Date.now()}_${secureHexSuffix(3)}`,
    tier_id: selectedTier.id,
    label: selectedTier.label,
    amount_usd: selectedTier.amount,
    is_top_prize: selectedTier.is_top_prize,
    winner_name: String(winnerName || '').trim() || 'Player',
    winner_entry_id: winnerEntryId || null,
    eliminated_player_name: String(eliminatedPlayerName || '').trim() || null,
    table_number: tableNumber !== null && tableNumber !== undefined && tableNumber !== '' ? Number(tableNumber) : null,
    drawn_by: String(drawnBy || 'Tournament Director'),
    drawn_at: new Date().toISOString(),
  };

  const prevDraws = Array.isArray(config.draws) ? config.draws : [];
  const nextConfig = {
    ...config,
    enabled: true,
    tiers: nextTiers,
    draws: [drawRecord, ...prevDraws].slice(0, 500),
    updated_at: drawRecord.drawn_at,
  };

  return {
    ok: true,
    draw: drawRecord,
    config: nextConfig,
    summary: summarizeMysteryBountyPool(nextConfig),
  };
}

/**
 * Aggregates tournament place payout + all Mystery Bounty / PKO prizes won by a
 * player to compute accurate IRS W-2G reportability (net winnings > $5,000).
 */
export function aggregatePlayerW2GWithBounties({
  placePayoutUsd = 0,
  bountyDraws = [],
  pkoBountiesUsd = 0,
  totalBuyinsUsd = 0,
} = {}) {
  const mysteryTotal = (Array.isArray(bountyDraws) ? bountyDraws : []).reduce(
    (sum, d) => sum + (Number(d?.amount_usd ?? d?.amount) || 0),
    0
  );
  const grossProceeds = Math.round((Number(placePayoutUsd) || 0) + mysteryTotal + (Number(pkoBountiesUsd) || 0));
  const wager = Math.max(0, Math.round(Number(totalBuyinsUsd) || 0));
  const netReportable = Math.max(0, grossProceeds - wager);
  return {
    place_payout_usd: Math.round(Number(placePayoutUsd) || 0),
    mystery_bounty_usd: Math.round(mysteryTotal),
    pko_bounty_usd: Math.round(Number(pkoBountiesUsd) || 0),
    gross_proceeds_usd: grossProceeds,
    total_wager_usd: wager,
    net_reportable_usd: netReportable,
    w2g_required: netReportable > W2G_NET_THRESHOLD_USD,
  };
}

/* ─── Live Tournament Chip-Count Audit & Color-Up Calculator ─────────────── */

export function computeChipCountAudit({
  entryCount = 0,
  startingChips = 0,
  rebuyCount = 0,
  rebuyChips = null,
  addonCount = 0,
  addonChips = 0,
  countedStacks = [],
  nextMinChipDenom = 100,
} = {}) {
  const safeEntries = Math.max(0, Math.floor(Number(entryCount) || 0));
  const safeStart = Math.max(0, Math.floor(Number(startingChips) || 0));
  const safeRebuys = Math.max(0, Math.floor(Number(rebuyCount) || 0));
  const effRebuyChips = rebuyChips !== null && rebuyChips !== undefined ? Math.max(0, Math.floor(Number(rebuyChips) || 0)) : safeStart;
  const safeAddons = Math.max(0, Math.floor(Number(addonCount) || 0));
  const safeAddonChips = Math.max(0, Math.floor(Number(addonChips) || 0));

  const expectedTotal = safeEntries * safeStart + safeRebuys * effRebuyChips + safeAddons * safeAddonChips;
  const stacks = (Array.isArray(countedStacks) ? countedStacks : []).map((s) => Math.max(0, Math.floor(Number(s) || 0)));
  const countedTotal = stacks.reduce((sum, s) => sum + s, 0);
  const discrepancy = countedTotal - expectedTotal;
  const discrepancyPct = expectedTotal > 0 ? Math.round((Math.abs(discrepancy) / expectedTotal) * 10000) / 100 : 0;

  const denom = Math.max(1, Math.floor(Number(nextMinChipDenom) || 100));
  let totalRemainderChips = 0;
  let playersWithOddChips = 0;
  for (const stack of stacks) {
    const rem = stack % denom;
    if (rem > 0) {
      totalRemainderChips += rem;
      playersWithOddChips += 1;
    }
  }
  const raceOffChipsAwarded = Math.ceil(totalRemainderChips / denom);

  return {
    expected_total_chips: expectedTotal,
    counted_total_chips: countedTotal,
    discrepancy_chips: discrepancy,
    discrepancy_pct: discrepancyPct,
    balanced: discrepancy === 0,
    within_tolerance: discrepancyPct <= 0.5,
    next_min_denom: denom,
    players_with_odd_chips: playersWithOddChips,
    total_odd_chips_value: totalRemainderChips,
    race_off_new_chips_to_issue: raceOffChipsAwarded,
  };
}

export default {
  W2G_NET_THRESHOLD_USD,
  normalizeEnvelopeTiers,
  summarizeMysteryBountyPool,
  drawMysteryBountyEnvelope,
  aggregatePlayerW2GWithBounties,
  computeChipCountAudit,
};
