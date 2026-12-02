/**
 * Tournament Pro Math Utilities
 * Pure, deterministic, zero-NaN functions for:
 *  - Guarantee Overlay Radar (real-time coverage, run-rate projection, overlay alert status)
 *  - Chip-Set Vault Inventory Planner (per-player stacks, rack totals, color-up reserve)
 *  - 1-Tap Auto-Seat Next Alternate FIFO selector
 */

export const DEFAULT_CHIP_DENOMINATIONS = Object.freeze([
  Object.freeze({ denom: 25, colorName: 'Green' }),
  Object.freeze({ denom: 100, colorName: 'Black' }),
  Object.freeze({ denom: 500, colorName: 'Purple' }),
  Object.freeze({ denom: 1000, colorName: 'Yellow' }),
  Object.freeze({ denom: 5000, colorName: 'Orange' }),
  Object.freeze({ denom: 25000, colorName: 'Teal' }),
]);

const DEFAULT_COLOR_BY_DENOM = new Map(
  DEFAULT_CHIP_DENOMINATIONS.map((item) => [item.denom, item.colorName])
);

const EXCLUDED_ALTERNATE_STATUSES = new Set([
  'seated',
  'active',
  'eliminated',
  'busted',
  'cancelled',
  'canceled',
  'refunded',
  'winner',
  'cashed',
  'bagged',
  'removed',
  'passed',
]);

function toSafeNumber(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

function toSafeInt(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

/**
 * Guarantee Overlay Radar
 * Evaluates current prize pool coverage, hourly entry velocity, and projected
 * end-of-late-registration prize pool against the tournament guarantee.
 */
export function calculateOverlayRadar({
  guaranteedPool = 0,
  buyinAmount = 0,
  entriesCount = 0,
  reentriesCount = 0,
  addonAmount = 0,
  addonsCount = 0,
  lateRegRemainingMinutes = 0,
  elapsedMinutes = 0,
} = {}) {
  const guarantee = toSafeNumber(guaranteedPool, 0);
  const buyin = toSafeNumber(buyinAmount, 0);
  const addon = toSafeNumber(addonAmount, 0);
  const entries = toSafeInt(entriesCount, 0);
  const reentries = toSafeInt(reentriesCount, 0);
  const addons = toSafeInt(addonsCount, 0);
  const lateRegMinutes = toSafeNumber(lateRegRemainingMinutes, 0);
  const elapsed = toSafeNumber(elapsedMinutes, 0);

  const totalBuyinEntries = entries + reentries;
  const currentPrizePool = totalBuyinEntries * buyin + addons * addon;
  const overlayAmount = Math.max(0, guarantee - currentPrizePool);
  const entriesNeededToCover = buyin > 0 ? Math.ceil(overlayAmount / buyin) : 0;

  const currentRunRatePerHour =
    elapsed > 0 ? Number(((totalBuyinEntries / elapsed) * 60).toFixed(2)) : 0;

  const projectedAdditionalEntries =
    lateRegMinutes > 0 && currentRunRatePerHour > 0
      ? Math.floor((currentRunRatePerHour * lateRegMinutes) / 60)
      : 0;

  const projectedFinalPrizePool = currentPrizePool + projectedAdditionalEntries * buyin;
  const projectedOverlayAmount = Math.max(0, guarantee - projectedFinalPrizePool);

  const coveragePercent =
    guarantee > 0
      ? Math.min(999, Math.round((currentPrizePool / guarantee) * 100))
      : 100;

  let status = 'no_guarantee';
  if (guarantee <= 0) {
    status = 'no_guarantee';
  } else if (overlayAmount === 0) {
    status = 'covered';
  } else if (projectedOverlayAmount === 0) {
    status = 'on_track';
  } else if (projectedOverlayAmount < guarantee * 0.25) {
    status = 'at_risk';
  } else {
    status = 'overlay_alert';
  }

  return {
    guaranteedPool: guarantee,
    buyinAmount: buyin,
    addonAmount: addon,
    entriesCount: entries,
    reentriesCount: reentries,
    addonsCount: addons,
    totalBuyinEntries,
    currentPrizePool,
    overlayAmount,
    entriesNeededToCover,
    currentRunRatePerHour,
    lateRegRemainingMinutes: lateRegMinutes,
    elapsedMinutes: elapsed,
    projectedAdditionalEntries,
    projectedFinalPrizePool,
    projectedOverlayAmount,
    coveragePercent,
    status,
  };
}

function normalizeDenominations(denominations) {
  const source =
    Array.isArray(denominations) && denominations.length > 0
      ? denominations
      : DEFAULT_CHIP_DENOMINATIONS;

  const deduped = new Map();
  for (const item of source) {
    let denom = 0;
    let colorName = '';
    if (typeof item === 'number' || typeof item === 'string') {
      denom = toSafeInt(item, 0);
      colorName = DEFAULT_COLOR_BY_DENOM.get(denom) || 'Custom';
    } else if (item && typeof item === 'object') {
      denom = toSafeInt(item.denom ?? item.value, 0);
      const rawName = String(item.colorName ?? item.color_name ?? item.label ?? '').trim();
      colorName = rawName || DEFAULT_COLOR_BY_DENOM.get(denom) || 'Custom';
    }
    if (denom > 0 && !deduped.has(denom)) {
      deduped.set(denom, { denom, colorName });
    }
  }

  const sorted = [...deduped.values()].sort((a, b) => a.denom - b.denom);
  return sorted.length > 0 ? sorted : [...DEFAULT_CHIP_DENOMINATIONS];
}

function buildPerPlayerStack(startingChips, sortedDenoms) {
  const counts = new Map(sortedDenoms.map((d) => [d.denom, 0]));
  if (startingChips <= 0 || sortedDenoms.length === 0) return counts;

  const usable = sortedDenoms.filter((d) => d.denom <= startingChips);
  if (usable.length === 0) return counts;

  // Prefer playable lower denominations for starting stacks and keep the top
  // denomination in reserve for color-ups when lower denominations cover the stack cleanly.
  let active = usable;
  if (usable.length >= 3) {
    const secondHighest = usable[usable.length - 2].denom;
    if (startingChips <= secondHighest * 15) {
      active = usable.slice(0, usable.length - 1);
    }
  }

  let remaining = startingChips;
  let runningValue = 0;

  // Bottom-up playable seeding so each lower denomination carries enough
  // change-making chips and aligns cleanly to the next denomination up.
  for (let i = 0; i < active.length - 1; i++) {
    const denom = active[i].denom;
    const nextDenom = active[i + 1].denom;
    if (remaining < denom) break;

    const ratio = Math.max(1, Math.round(nextDenom / denom));
    let chips = Math.min(10, Math.max(4, ratio === 4 ? 8 : ratio));

    const projected = runningValue + chips * denom;
    const remainderToNext = projected % nextDenom;
    if (remainderToNext !== 0) {
      const needed = nextDenom - remainderToNext;
      if (needed % denom === 0) {
        chips += needed / denom;
      }
    }
    if (chips > 12 && chips - ratio >= 2) {
      chips -= ratio;
    }

    const maxBudgetValue = Math.floor(remaining * 0.38);
    if (chips * denom > maxBudgetValue) {
      let capped = Math.floor(maxBudgetValue / denom);
      if (capped > 0 && nextDenom % denom === 0) {
        const alignRem = (runningValue + capped * denom) % nextDenom;
        if (alignRem !== 0 && capped - alignRem / denom >= 1) {
          capped -= alignRem / denom;
        }
      }
      chips = Math.max(0, capped);
    }

    if (chips > 0 && chips * denom <= remaining) {
      counts.set(denom, (counts.get(denom) || 0) + chips);
      remaining -= chips * denom;
      runningValue += chips * denom;
    }
  }

  // Top-down fill for the remainder of the starting stack.
  for (let i = active.length - 1; i >= 0 && remaining > 0; i--) {
    const denom = active[i].denom;
    const add = Math.floor(remaining / denom);
    if (add > 0) {
      counts.set(denom, (counts.get(denom) || 0) + add);
      remaining -= add * denom;
    }
  }

  return counts;
}

/**
 * Chip-Set Vault Inventory Planner
 * Computes per-player stack breakdown, total chips and racks required (100 chips/rack),
 * plus high-denomination color-up reserve (~25% of total chips in play).
 */
export function calculateChipInventory({
  expectedEntries = 50,
  expectedReentries = 15,
  startingChips = 20000,
  denominations = null,
  bufferPercent = 15,
} = {}) {
  const entries = toSafeInt(expectedEntries, 0);
  const reentries = toSafeInt(expectedReentries, 0);
  const totalEntries = entries + reentries;
  const stack = toSafeInt(startingChips, 0);
  const bufferPct = Math.min(200, toSafeNumber(bufferPercent, 0));

  const sortedDenoms = normalizeDenominations(denominations);
  const perPlayerCounts = buildPerPlayerStack(stack, sortedDenoms);

  const breakdown = sortedDenoms.map((item) => {
    const chipsPerPlayer = perPlayerCounts.get(item.denom) || 0;
    const baseChipsNeeded = chipsPerPlayer * totalEntries;
    const bufferChips = Math.ceil(baseChipsNeeded * (bufferPct / 100));
    const totalChipsNeeded = baseChipsNeeded + bufferChips;
    const racksNeeded = totalChipsNeeded > 0 ? Math.ceil(totalChipsNeeded / 100) : 0;

    return {
      denom: item.denom,
      colorName: item.colorName,
      chipsPerPlayer,
      baseChipsNeeded,
      bufferChips,
      totalChipsNeeded,
      racksNeeded,
    };
  });

  const totalChipsInPlay = totalEntries * stack;
  const totalChipsRequired = breakdown.reduce((sum, row) => sum + row.totalChipsNeeded, 0);
  const totalRacks = breakdown.reduce((sum, row) => sum + row.racksNeeded, 0);
  const perPlayerChipCount = breakdown.reduce((sum, row) => sum + row.chipsPerPlayer, 0);
  const perPlayerStackValue = breakdown.reduce(
    (sum, row) => sum + row.chipsPerPlayer * row.denom,
    0
  );

  // Color-up reserve: ~25% of total chips in play covered by top high denominations.
  const targetReserveValue = Math.round(totalChipsInPlay * 0.25);
  const highDenoms =
    sortedDenoms.length >= 2
      ? [sortedDenoms[sortedDenoms.length - 1], sortedDenoms[sortedDenoms.length - 2]]
      : [sortedDenoms[sortedDenoms.length - 1]];

  const reserveDenominations = [];
  if (targetReserveValue > 0 && highDenoms.length > 0) {
    if (highDenoms.length === 1) {
      const top = highDenoms[0];
      const chipsNeeded = Math.ceil(targetReserveValue / top.denom);
      reserveDenominations.push({
        denom: top.denom,
        colorName: top.colorName,
        chipsNeeded,
        value: chipsNeeded * top.denom,
        racksNeeded: chipsNeeded > 0 ? Math.ceil(chipsNeeded / 100) : 0,
      });
    } else {
      const primary = highDenoms[0];
      const secondary = highDenoms[1];
      const primaryTarget = Math.round(targetReserveValue * 0.6);
      const primaryChips = Math.ceil(primaryTarget / primary.denom);
      const primaryValue = primaryChips * primary.denom;
      const secondaryTarget = Math.max(0, targetReserveValue - primaryValue);
      const secondaryChips =
        secondaryTarget > 0
          ? Math.ceil(secondaryTarget / secondary.denom)
          : Math.ceil((targetReserveValue * 0.25) / secondary.denom);
      const secondaryValue = secondaryChips * secondary.denom;

      reserveDenominations.push(
        {
          denom: secondary.denom,
          colorName: secondary.colorName,
          chipsNeeded: secondaryChips,
          value: secondaryValue,
          racksNeeded: secondaryChips > 0 ? Math.ceil(secondaryChips / 100) : 0,
        },
        {
          denom: primary.denom,
          colorName: primary.colorName,
          chipsNeeded: primaryChips,
          value: primaryValue,
          racksNeeded: primaryChips > 0 ? Math.ceil(primaryChips / 100) : 0,
        }
      );
    }
  }

  const colorUpReserve = {
    targetValue: targetReserveValue,
    totalChips: reserveDenominations.reduce((sum, r) => sum + r.chipsNeeded, 0),
    totalValue: reserveDenominations.reduce((sum, r) => sum + r.value, 0),
    totalRacks: reserveDenominations.reduce((sum, r) => sum + r.racksNeeded, 0),
    denominations: reserveDenominations,
  };

  return {
    expectedEntries: entries,
    expectedReentries: reentries,
    totalEntries,
    startingChips: stack,
    bufferPercent: bufferPct,
    totalChipsInPlay,
    perPlayerChipCount,
    perPlayerStackValue,
    denominations: breakdown,
    breakdown,
    totalChipsRequired,
    totalRacks,
    colorUpReserve,
  };
}

function extractQueuePosition(entry) {
  const candidates = [
    entry.alternate_number,
    entry.waitlist_position,
    entry.queue_position,
    entry.position,
  ];
  for (const val of candidates) {
    if (val === null || val === undefined || val === '') continue;
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return Infinity;
}

function extractTimestamp(entry) {
  const raw = entry.registered_at || entry.created_at;
  if (!raw) return Infinity;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : Infinity;
}

/**
 * 1-Tap Auto-Seat Next Alternate selector
 * Filters unseated waiting alternate/waitlist entries and returns the earliest FIFO candidate.
 */
export function pickNextAlternateToSeat(entries = []) {
  if (!Array.isArray(entries) || entries.length === 0) return null;

  const eligible = [];
  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (!entry || typeof entry !== 'object') continue;

    const status = String(entry.status || '').toLowerCase().trim();
    if (EXCLUDED_ALTERNATE_STATUSES.has(status)) continue;

    // Exclude entries already holding a seat assignment.
    if (entry.table_number != null && entry.seat_number != null) continue;

    const entryType = String(entry.entry_type || '').toLowerCase().trim();
    const isEligible =
      status === 'alternate' ||
      status === 'waitlist' ||
      entry.is_alternate === true ||
      entryType === 'alternate';

    if (!isEligible) continue;

    const id = entry.id ?? entry.entry_id ?? null;
    if (id == null || String(id).trim() === '') continue;

    eligible.push({
      entry,
      idx,
      pos: extractQueuePosition(entry),
      ts: extractTimestamp(entry),
      id,
      status: status || 'alternate',
    });
  }

  if (eligible.length === 0) return null;

  eligible.sort((a, b) => {
    if (a.pos !== b.pos) return a.pos - b.pos;
    if (a.ts !== b.ts) return a.ts - b.ts;
    return a.idx - b.idx;
  });

  const best = eligible[0];
  return {
    id: best.id,
    entry_id: best.entry.entry_id ?? best.entry.id ?? best.id,
    player_name: best.entry.player_name || best.entry.name || 'Alternate Player',
    position: Number.isFinite(best.pos) ? best.pos : 1,
    status: best.status,
    registered_at: best.entry.registered_at || best.entry.created_at || null,
  };
}
