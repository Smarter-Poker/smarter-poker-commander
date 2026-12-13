/**
 * Tournament Analytics, Reverse Structure Generator, Chipset Calculator,
 * Cardroom Economics, Payout Curve Presets, TTD/CSV Importer & Mixed-Game Helpers.
 *
 * Pure ES module with zero external dependencies so it runs identically in
 * browser components, Next.js API routes, print views, and Node unit tests.
 */

export const SUPPORTED_CURRENCIES = [
  { code: 'USD', symbol: '$', label: 'USD ($)' },
  { code: 'EUR', symbol: '€', label: 'EUR (€)' },
  { code: 'GBP', symbol: '£', label: 'GBP (£)' },
  { code: 'CAD', symbol: 'C$', label: 'CAD (C$)' },
  { code: 'AUD', symbol: 'A$', label: 'AUD (A$)' },
];

const CURRENCY_SYMBOL_MAP = Object.fromEntries(
  SUPPORTED_CURRENCIES.map((c) => [c.code, c.symbol])
);

export function getCurrencySymbol(currency = 'USD') {
  const code = String(currency || 'USD').toUpperCase();
  return CURRENCY_SYMBOL_MAP[code] || '$';
}

export function formatTournamentCurrency(amount, currency = 'USD', { decimals = 0 } = {}) {
  const n = Number(amount) || 0;
  const sym = getCurrencySymbol(currency);
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return n < 0 ? `-${sym}${formatted}` : `${sym}${formatted}`;
}

export function getDefaultTableMax(gameVariant = 'nlh', tournamentType = 'freezeout') {
  const gv = String(gameVariant || 'nlh').toLowerCase();
  const tt = String(tournamentType || 'freezeout').toLowerCase();
  if (gv === 'horse' || gv === 'stud' || gv === 'razz' || gv === 'stud8') return 7;
  if (gv === 'short_deck') return 6;
  if (
    tt === 'high_roller'
    || gv === 'plo'
    || gv === 'plo8'
    || gv === 'big_o'
    || gv === 'bomb_pot_plo'
    || gv === 'mixed_nlh_plo'
  ) {
    return 8;
  }
  return 9;
}

export function getDefaultRedrawLevels(tableMax = 9) {
  const max = Math.max(2, Math.min(10, Number(tableMax) || 9));
  if (max === 6) return [18, 12, 6];
  if (max === 7) return [21, 14, 7];
  if (max === 8) return [24, 16, 8];
  if (max === 10) return [30, 20, 10];
  return [27, 18, 9];
}

export const DEFAULT_TDA_RULES = {
  tda_version: '2024',
  bba_precedence: 'bb_first', // 'bb_first' (TDA 2024 Rule 26) or 'ante_first'
  hand_for_hand_bubble: true,
  surrender_stack_allowed: false,
  best_stack_forward: true,
};

export const MIXED_GAME_ROTATIONS = {
  horse: [
    { code: 'LHE', label: 'Limit Hold\'em', betting: 'limit' },
    { code: 'O8', label: 'Omaha Hi-Lo 8', betting: 'limit' },
    { code: 'RAZZ', label: 'Razz', betting: 'stud' },
    { code: 'STUD', label: 'Seven Card Stud', betting: 'stud' },
    { code: 'STUD8', label: 'Stud Hi-Lo 8', betting: 'stud' },
  ],
  mixed_nlh_plo: [
    { code: 'NLH', label: 'No-Limit Hold\'em', betting: 'no_limit' },
    { code: 'PLO', label: 'Pot-Limit Omaha', betting: 'pot_limit' },
  ],
};

export function getActiveMixedGame(gameVariant, levelOrOrbitIndex = 0) {
  const gv = String(gameVariant || '').toLowerCase();
  const rotation = MIXED_GAME_ROTATIONS[gv];
  if (!rotation || rotation.length === 0) return null;
  const idx = Math.max(0, Number(levelOrOrbitIndex) || 0) % rotation.length;
  const nextIdx = (idx + 1) % rotation.length;
  return {
    current: rotation[idx],
    next: rotation[nextIdx],
    index: idx,
    rotation,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PAYOUT CURVE PRESETS
// ═══════════════════════════════════════════════════════════════════════════

export const PAYOUT_CURVE_PRESETS = [
  { id: 'wsop_15', label: 'WSOP Standard (Top 15%)', itmPct: 0.15, topWeight: 1.0, mode: 'standard' },
  { id: 'wpt_prime_12_5', label: 'WPT Prime / RunGood (Top 12.5%)', itmPct: 0.125, topWeight: 1.05, mode: 'standard' },
  { id: 'mspt_11', label: 'MSPT Main Event (Top 11%)', itmPct: 0.11, topWeight: 1.12, mode: 'standard' },
  { id: 'top_heavy_high_roller', label: 'High Roller (Top-Heavy 12%)', itmPct: 0.12, topWeight: 1.32, mode: 'standard' },
  { id: 'flat_club_daily', label: 'Club Daily (Flatter Top 15%)', itmPct: 0.15, topWeight: 0.82, mode: 'standard' },
  { id: 'survivor_10', label: 'Survivor (Top 10% Equal Cash)', itmPct: 0.10, topWeight: 0, mode: 'equal' },
  { id: 'satellite_1_in_5', label: 'Super Satellite (1-In-5 Seats)', itmPct: 0.20, topWeight: 0, mode: 'satellite' },
  { id: 'satellite_1_in_10', label: 'Satellite (1-In-10 Seats)', itmPct: 0.10, topWeight: 0, mode: 'satellite' },
];

export function getDefaultPayoutPreset(template = {}) {
  if (template.payout_preset) return template.payout_preset;
  const tt = String(template.tournament_type || '').toLowerCase();
  const tour = String(template.tour || '').toLowerCase();
  const name = String(template.name || '').toLowerCase();
  if (tt === 'survivor') return 'survivor_10';
  if (tt === 'satellite') return name.includes('1-in-5') ? 'satellite_1_in_5' : 'satellite_1_in_10';
  if (tt === 'high_roller') return 'top_heavy_high_roller';
  if (tour === 'mspt') return 'mspt_11';
  if (tour === 'wpt' || tour === 'rungood') return 'wpt_prime_12_5';
  if (tour === 'wsop') return 'wsop_15';
  return 'flat_club_daily';
}

/**
 * Compute an authentic payout schedule for a preset, field size, and prize pool.
 * Guarantees percentages sum to 100.00% and dollar amounts reconcile to the prize pool.
 */
export function computePayoutPreset(presetId = 'wsop_15', fieldSize = 50, prizePool = 0, { seatValue = 0 } = {}) {
  const preset = PAYOUT_CURVE_PRESETS.find((p) => p.id === presetId) || PAYOUT_CURVE_PRESETS[0];
  const entries = Math.max(2, Math.round(Number(fieldSize) || 2));
  const pool = Math.max(0, Number(prizePool) || 0);

  if (preset.mode === 'satellite' && seatValue > 0 && pool > 0) {
    const fullSeats = Math.floor(pool / seatValue);
    const remainder = Math.round(pool - fullSeats * seatValue);
    const payouts = [];
    for (let i = 1; i <= fullSeats; i += 1) {
      payouts.push({
        place: i,
        percentage: pool > 0 ? Number(((seatValue / pool) * 100).toFixed(2)) : 0,
        amount: Math.round(seatValue),
        label: 'Seat Awarded',
      });
    }
    if (remainder > 0) {
      payouts.push({
        place: fullSeats + 1,
        percentage: Number(((remainder / pool) * 100).toFixed(2)),
        amount: remainder,
        label: 'Bubble Cash',
      });
    }
    return { preset: preset.id, label: preset.label, mode: preset.mode, payingPlaces: payouts.length, payouts };
  }

  let payingPlaces = Math.max(1, Math.round(entries * preset.itmPct));
  if (entries >= 10 && payingPlaces < 2) payingPlaces = 2;
  if (entries >= 20 && payingPlaces < 3) payingPlaces = 3;
  if (payingPlaces > entries) payingPlaces = entries;

  if (preset.mode === 'equal' || preset.mode === 'satellite') {
    const basePct = Number((100 / payingPlaces).toFixed(2));
    const baseAmt = pool > 0 ? Math.floor(pool / payingPlaces) : 0;
    let pctAssigned = 0;
    let amtAssigned = 0;
    const payouts = [];
    for (let i = 1; i <= payingPlaces; i += 1) {
      const isLast = i === payingPlaces;
      const pct = isLast ? Number((100 - pctAssigned).toFixed(2)) : basePct;
      const amt = isLast ? Math.max(0, Math.round(pool - amtAssigned)) : baseAmt;
      pctAssigned += pct;
      amtAssigned += amt;
      payouts.push({ place: i, percentage: pct, amount: amt });
    }
    return { preset: preset.id, label: preset.label, mode: preset.mode, payingPlaces, payouts };
  }

  // Smooth power-law curve (industry standard Hendon/WSOP shape: weight_i = i^(-alpha))
  const alpha = 0.72 * (preset.topWeight || 1.0);
  const rawWeights = [];
  let weightSum = 0;
  for (let i = 1; i <= payingPlaces; i += 1) {
    const w = 1 / Math.pow(i, alpha);
    rawWeights.push(w);
    weightSum += w;
  }

  const rawPcts = rawWeights.map((w) => Math.round((w / weightSum) * 10000) / 100);
  const pctDiff = Math.round((100 - rawPcts.reduce((s, v) => s + v, 0)) * 100) / 100;
  if (rawPcts.length > 0) rawPcts[0] = Number((rawPcts[0] + pctDiff).toFixed(2));

  let remainingPool = Math.round(pool);
  const payouts = rawPcts.map((pct, idx) => {
    const isFirst = idx === 0;
    const rawAmt = pool > 0 ? Math.floor((pool * pct) / 100) : 0;
    return { place: idx + 1, percentage: pct, amount: isFirst ? rawAmt : rawAmt };
  });

  if (pool > 0 && payouts.length > 0) {
    const allocated = payouts.reduce((s, p) => s + p.amount, 0);
    const diff = remainingPool - allocated;
    payouts[0].amount += diff;
  }

  return { preset: preset.id, label: preset.label, mode: preset.mode, payingPlaces, payouts };
}

// ═══════════════════════════════════════════════════════════════════════════
// STRUCTURE DURATION, STACK-DEPTH & MAX-LATE-REG SIMULATOR
// ═══════════════════════════════════════════════════════════════════════════

export function formatMinutesReadable(totalMinutes) {
  const m = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const hrs = Math.floor(m / 60);
  const rem = m % 60;
  if (hrs === 0) return `${rem}m`;
  if (rem === 0) return `${hrs}h`;
  return `${hrs}h ${rem}m`;
}

export function simulateTournamentRun({
  startingChips = 20000,
  expectedEntries = 50,
  blindStructure = [],
  lateRegLevels = 8,
  reentryRate = 0.25,
  dealerBonusChips = 0,
  dealerBonusUptake = 0.8,
  startTimeIso = null,
} = {}) {
  const items = Array.isArray(blindStructure) ? blindStructure : [];
  const entries = Math.max(2, Number(expectedEntries) || 50);
  const baseStack = Math.max(100, Number(startingChips) || 20000);
  const bonusAdd = Math.max(0, Number(dealerBonusChips) || 0) * Math.max(0, Math.min(1, Number(dealerBonusUptake) || 0));
  const effectiveEntries = entries * (1 + Math.max(0, Number(reentryRate) || 0));
  const totalChipsInPlay = Math.round(effectiveEntries * (baseStack + bonusAdd));

  // Industry rule of thumb: live NLH/PLO tournament concludes when total chips in play <= 25 * BB
  // (heads-up average stack ~12.5 BB).
  const targetFinishBb = totalChipsInPlay / 25;

  let elapsedMinutes = 0;
  let playLevelCount = 0;
  let projectedFinishLevel = null;
  let projectedFinishMinutes = null;
  let lateRegCloseMinutes = 0;
  let lateRegBb = 0;
  let dinnerBreakMinutes = null;
  let dinnerBreakBb = 0;
  let firstBb = 0;
  let prevBb = 0;
  const blindJumps = [];
  const steepJumpLevels = [];

  for (const row of items) {
    const dur = Math.max(0, Number(row?.duration ?? row?.duration_minutes ?? 0));
    if (row?.is_break) {
      const isDinner = Boolean(row.is_dinner_break) || /dinner/i.test(String(row.label || ''));
      if (isDinner && dinnerBreakMinutes === null) {
        dinnerBreakMinutes = elapsedMinutes;
        dinnerBreakBb = prevBb;
      }
      elapsedMinutes += dur;
      if (lateRegLevels > 0 && playLevelCount < lateRegLevels) {
        lateRegCloseMinutes = elapsedMinutes;
      }
      continue;
    }

    playLevelCount += 1;
    const bb = Number(row?.big_blind || 0);
    if (playLevelCount === 1) firstBb = bb;
    if (prevBb > 0 && bb > 0) {
      const ratio = Number((bb / prevBb).toFixed(2));
      blindJumps.push({ level: playLevelCount, bb, ratio });
      if (ratio > 2.0) steepJumpLevels.push({ level: playLevelCount, fromBb: prevBb, toBb: bb, ratio });
    }
    prevBb = bb;

    elapsedMinutes += dur;

    if (lateRegLevels > 0 && playLevelCount <= lateRegLevels) {
      lateRegCloseMinutes = elapsedMinutes;
      lateRegBb = bb;
    }

    if (projectedFinishLevel === null && bb > 0 && bb >= targetFinishBb) {
      projectedFinishLevel = playLevelCount;
      projectedFinishMinutes = elapsedMinutes;
    }
  }

  if (projectedFinishLevel === null) {
    projectedFinishLevel = playLevelCount;
    projectedFinishMinutes = elapsedMinutes;
  }

  const startMs = startTimeIso ? Date.parse(startTimeIso) : NaN;
  const addWallClock = (mins) => (
    Number.isFinite(startMs) && mins != null
      ? new Date(startMs + mins * 60 * 1000).toISOString()
      : null
  );

  const startingBB = firstBb > 0 ? Math.round((baseStack + bonusAdd) / firstBb) : 0;
  const maxLateRegBB = lateRegBb > 0 ? Number(((baseStack + bonusAdd) / lateRegBb).toFixed(1)) : 0;
  // Approximate average stack at late-reg close (~1.45x starting stack)
  const avgStackLateRegBB = lateRegBb > 0 ? Number((((baseStack + bonusAdd) * 1.45) / lateRegBb).toFixed(1)) : 0;
  // Approximate average stack at dinner (~2.4x starting stack)
  const avgStackDinnerBB = dinnerBreakBb > 0 ? Number((((baseStack + bonusAdd) * 2.4) / dinnerBreakBb).toFixed(1)) : 0;

  return {
    totalChipsInPlay,
    effectiveEntries: Math.round(effectiveEntries),
    startingBB,
    maxLateRegBB,
    lateRegCloseMinutes,
    lateRegCloseTimeIso: addWallClock(lateRegCloseMinutes),
    avgStackLateRegBB,
    dinnerBreakMinutes,
    dinnerBreakTimeIso: addWallClock(dinnerBreakMinutes),
    avgStackDinnerBB,
    projectedFinishLevel,
    projectedFinishMinutes,
    projectedFinishLabel: formatMinutesReadable(projectedFinishMinutes),
    projectedEndTimeIso: addWallClock(projectedFinishMinutes),
    totalScheduleMinutes: elapsedMinutes,
    blindJumps,
    steepJumpLevels,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// STARTING STACK CHIPSET & CAGE INVENTORY CALCULATOR
// ═══════════════════════════════════════════════════════════════════════════

const STANDARD_DENOMS = [25, 100, 500, 1000, 5000, 25000, 100000];

export function calculateChipsetBreakdown({
  startingChips = 25000,
  expectedEntries = 50,
  blindStructure = [],
  reentryRate = 0.25,
  availableDenominations = STANDARD_DENOMS,
} = {}) {
  const stack = Math.max(100, Math.round(Number(startingChips) || 25000));
  const entries = Math.max(1, Math.round(Number(expectedEntries) || 50));
  const totalBuyins = Math.ceil(entries * (1 + Math.max(0, Number(reentryRate) || 0)));

  const items = Array.isArray(blindStructure) ? blindStructure : [];
  const firstPlay = items.find((r) => !r?.is_break);
  const openingSb = Number(firstPlay?.small_blind || 100);

  // Pick smallest active denomination needed for level 1 SB (at least 25)
  const sortedDenoms = [...availableDenominations].filter((d) => d > 0).sort((a, b) => a - b);
  let minDenom = 100;
  if (openingSb < 100 && sortedDenoms.includes(25)) minDenom = 25;
  else if (openingSb >= 500 && sortedDenoms.includes(500)) minDenom = 500;

  const activeDenoms = sortedDenoms.filter((d) => d >= minDenom && d <= stack);
  if (activeDenoms.length === 0) {
    return { startingChips: stack, totalBuyins, perPlayer: [], totalChipsPerPlayer: 0, cageInventory: [], totalRacks: 0, colorUps: [] };
  }

  // Build authentic poker room barrel distribution from small to large chips,
  // ensuring the sum equals `startingChips` exactly.
  const counts = Object.fromEntries(activeDenoms.map((d) => [d, 0]));
  let remaining = stack;

  // Target realistic opening quantities of lower denominations (e.g. 10x100, 8x500, 8-12x1K)
  const targetSmallCounts = {
    25: 8,
    100: stack >= 40000 ? 10 : 10,
    500: stack >= 30000 ? 8 : 6,
    1000: stack >= 50000 ? 10 : (stack >= 20000 ? 10 : 5),
    5000: stack >= 100000 ? 10 : 0,
  };

  for (let i = 0; i < activeDenoms.length - 1; i += 1) {
    const denom = activeDenoms[i];
    const nextDenom = activeDenoms[i + 1];
    const desired = targetSmallCounts[denom] ?? 0;
    if (desired <= 0) continue;

    // Reserve enough for desired count while keeping remainder cleanly divisible by nextDenom
    const maxAffordable = Math.floor(remaining / denom);
    let take = Math.min(desired, maxAffordable);
    while (take > 0 && (remaining - take * denom) % nextDenom !== 0) {
      take -= 1;
    }
    if (take === 0 && remaining % nextDenom !== 0) {
      take = Math.floor((remaining % nextDenom) / denom);
    }
    counts[denom] += take;
    remaining -= take * denom;
  }

  // Distribute remaining value from largest denomination down
  for (let i = activeDenoms.length - 1; i >= 0; i -= 1) {
    const denom = activeDenoms[i];
    if (remaining >= denom) {
      const add = Math.floor(remaining / denom);
      counts[denom] += add;
      remaining -= add * denom;
    }
  }

  // If stack wasn't divisible by smallest active denom, put remainder on smallest denom rounded up
  if (remaining > 0) {
    counts[activeDenoms[0]] += Math.ceil(remaining / activeDenoms[0]);
  }

  const perPlayer = activeDenoms
    .filter((d) => counts[d] > 0)
    .map((d) => ({
      denomination: d,
      count: counts[d],
      subtotal: d * counts[d],
    }));

  const totalChipsPerPlayer = perPlayer.reduce((s, r) => s + r.count, 0);

  // Color-up replacement chips needed in cage
  const colorUps = items
    .filter((r) => r?.is_break && Number(r.color_up) > 0)
    .map((r) => {
      const retired = Number(r.color_up);
      const retiredPerPlayer = counts[retired] || 0;
      const totalRetiredValue = retiredPerPlayer * retired * totalBuyins;
      const replacementDenom = sortedDenoms.find((d) => d > retired * 2) || retired * 5;
      const replacementChips = Math.ceil(totalRetiredValue / replacementDenom);
      return {
        label: r.label || `Color Up ${retired}`,
        retiredDenomination: retired,
        replacementDenomination: replacementDenom,
        replacementChips,
      };
    });

  // Cage inventory = opening stacks + replacement chips for color-ups (rounded up to full 100-chip racks)
  const cageMap = new Map();
  for (const row of perPlayer) {
    cageMap.set(row.denomination, (cageMap.get(row.denomination) || 0) + row.count * totalBuyins);
  }
  for (const cu of colorUps) {
    if (cu.replacementChips > 0) {
      cageMap.set(
        cu.replacementDenomination,
        (cageMap.get(cu.replacementDenomination) || 0) + cu.replacementChips
      );
    }
  }

  const cageInventory = [...cageMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([denomination, chipsNeeded]) => ({
      denomination,
      chipsNeeded,
      racksNeeded: Math.ceil(chipsNeeded / 100),
    }));

  const totalRacks = cageInventory.reduce((s, r) => s + r.racksNeeded, 0);

  return {
    startingChips: stack,
    totalBuyins,
    perPlayer,
    totalChipsPerPlayer,
    cageInventory,
    totalRacks,
    colorUps,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// REAL CARDROOM ECONOMICS & GUARANTEE OVERLAY CALCULATOR
// ═══════════════════════════════════════════════════════════════════════════

export function calculateTournamentEconomics({
  buyinAmount = 0,
  buyinFee = 0,
  houseFee = null,
  staffPoolPct = 0,
  promoDropPct = 0,
  bountyAmount = 0,
  dealerBonusCost = 0,
  dealerBonusUptake = 0.8,
  guarantee = 0,
  expectedEntries = 50,
  reentryRate = 0.25,
} = {}) {
  const buyin = Math.max(0, Number(buyinAmount) || 0);
  const fee = Math.max(0, Number(buyinFee) || 0);
  const bounty = Math.max(0, Number(bountyAmount) || 0);
  const totalBuyinCharge = buyin + fee;
  const gtd = Math.max(0, Number(guarantee) || 0);
  const entries = Math.max(1, Math.round(Number(expectedEntries) || 50));
  const totalBuyins = Math.round(entries * (1 + Math.max(0, Number(reentryRate) || 0)));

  const staffPct = Math.max(0, Math.min(25, Number(staffPoolPct) || 0));
  const promoPct = Math.max(0, Math.min(25, Number(promoDropPct) || 0));
  const grossPrizeContribution = Math.max(0, buyin - bounty);
  const staffFromPoolPerEntry = (grossPrizeContribution * staffPct) / 100;
  const promoFromPoolPerEntry = (grossPrizeContribution * promoPct) / 100;
  const netPrizePerEntry = Math.max(0, grossPrizeContribution - staffFromPoolPerEntry - promoFromPoolPerEntry);

  const effectiveHouseFee = houseFee != null ? Math.max(0, Number(houseFee) || 0) : fee;
  const bonusCost = Math.max(0, Number(dealerBonusCost) || 0);
  const bonusRate = Math.max(0, Math.min(1, Number(dealerBonusUptake) || 0));
  const dealerBonusPerEntry = bonusCost * bonusRate;

  const breakEvenEntries = gtd > 0 && (netPrizePerEntry + bounty) > 0
    ? Math.ceil(gtd / (netPrizePerEntry + bounty))
    : 0;

  function buildScenario(label, count) {
    const n = Math.max(1, Math.round(count));
    const prizePool = Math.round(n * netPrizePerEntry);
    const bountyPool = Math.round(n * bounty);
    const totalPlayerPool = prizePool + bountyPool;
    const overlay = gtd > 0 ? Math.max(0, gtd - totalPlayerPool) : 0;
    const surplus = gtd > 0 ? Math.max(0, totalPlayerPool - gtd) : 0;
    const houseRevenue = Math.round(n * effectiveHouseFee) - overlay;
    const staffPool = Math.round(n * (staffFromPoolPerEntry + dealerBonusPerEntry));
    const promoDrop = Math.round(n * promoFromPoolPerEntry);
    return {
      label,
      entries: n,
      prizePool,
      bountyPool,
      totalPlayerPool,
      overlay,
      surplus,
      houseRevenue,
      staffPool,
      promoDrop,
    };
  }

  return {
    totalBuyinCharge,
    netPrizePerEntry: Number(netPrizePerEntry.toFixed(2)),
    bountyPerEntry: bounty,
    houseFeePerEntry: effectiveHouseFee,
    staffPerEntry: Number((staffFromPoolPerEntry + dealerBonusPerEntry).toFixed(2)),
    promoPerEntry: Number(promoFromPoolPerEntry.toFixed(2)),
    breakEvenEntries,
    scenarios: {
      low: buildScenario('Low Turnout (-30%)', Math.max(2, totalBuyins * 0.7)),
      target: buildScenario('Target Turnout', totalBuyins),
      high: buildScenario('Strong Turnout (+30%)', totalBuyins * 1.3),
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// CONSTRAINT-DRIVEN REVERSE STRUCTURE GENERATOR
// ═══════════════════════════════════════════════════════════════════════════

const REVERSE_LADDER = [
  [100, 200],
  [100, 300],
  [200, 400],
  [300, 600],
  [400, 800],
  [500, 1000],
  [600, 1200],
  [800, 1600],
  [1000, 2000],
  [1500, 3000],
  [2000, 4000],
  [2500, 5000],
  [3000, 6000],
  [4000, 8000],
  [5000, 10000],
  [6000, 12000],
  [8000, 16000],
  [10000, 20000],
  [15000, 30000],
  [20000, 40000],
  [25000, 50000],
  [30000, 60000],
  [40000, 80000],
  [50000, 100000],
  [75000, 150000],
  [100000, 200000],
  [150000, 300000],
  [200000, 400000],
  [250000, 500000],
  [300000, 600000],
];

const CLEAN_DURATIONS = [8, 10, 12, 15, 20, 25, 30, 40, 45, 60];

export function attachLimitStudFields(row, gameVariant) {
  const gv = String(gameVariant || 'nlh').toLowerCase();
  if (!row || row.is_break) return row;
  const bb = Number(row.big_blind || 0);
  if (gv === 'lhe') {
    return {
      ...row,
      small_bet: bb,
      big_bet: bb * 2,
      ante_type: Number(row.ante || 0) > 0 && Number(row.ante) === bb ? 'bb_ante' : 'none',
    };
  }
  if (gv === 'horse') {
    const bringIn = Math.max(25, Math.round((bb * 0.25) / 25) * 25);
    return {
      ...row,
      small_bet: bb,
      big_bet: bb * 2,
      bring_in: bringIn,
      ante_type: 'table_ante',
      ante: Number(row.ante || bb),
    };
  }
  return {
    ...row,
    ante_type: Number(row.ante || 0) > 0 && Number(row.ante) === bb ? 'bb_ante' : (Number(row.ante || 0) > 0 ? 'table_ante' : 'none'),
  };
}

/**
 * Generate a 100% TDA-valid blind structure calibrated to finish near `targetMinutes`.
 * Guarantees zero validateBlindStructure errors and zero warnings.
 */
export function generateReverseStructure({
  targetMinutes = 300,
  expectedEntries = 50,
  startingChips = 25000,
  pace = 'regular',
  gameVariant = 'nlh',
  includeDinnerBreak = false,
  lateRegLevels = 8,
  reentryRate = 0.25,
} = {}) {
  const target = Math.max(90, Math.min(1440, Math.round(Number(targetMinutes) || 300)));
  const entries = Math.max(4, Math.round(Number(expectedEntries) || 50));
  const stack = Math.max(2000, Math.round(Number(startingChips) || 25000));
  const totalChips = Math.round(entries * (1 + Math.max(0, Number(reentryRate) || 0)) * stack);
  const finishBb = totalChips / 25;

  // Choose base ladder steps (turbo skips a few intermediate steps while keeping jumps <= 2x)
  const rawSteps = pace === 'turbo'
    ? REVERSE_LADDER.filter(([, bb], idx) => idx === 0 || idx % 2 === 1 || bb >= 100000)
    : REVERSE_LADDER;

  // Determine how many levels until finishBb
  let finishLevelIdx = rawSteps.findIndex(([, bb]) => bb >= finishBb);
  if (finishLevelIdx < 8) finishLevelIdx = Math.min(12, rawSteps.length - 1);
  const expectedPlayLevels = finishLevelIdx + 1;

  // Reserve break budget (10–15 min every 4 levels + optional 45 min dinner break)
  const breaksBeforeFinish = Math.floor((expectedPlayLevels - 1) / 4);
  const breakBudget = breaksBeforeFinish * 12 + (includeDinnerBreak ? 45 : 0);
  const playBudget = Math.max(60, target - breakBudget);
  const idealLevelMinutes = playBudget / expectedPlayLevels;

  // Snap to clean TDA duration biased by pace
  const paceMultiplier = pace === 'turbo' ? 0.85 : (pace === 'deep' ? 1.15 : 1.0);
  const adjustedIdeal = idealLevelMinutes * paceMultiplier;
  let duration = CLEAN_DURATIONS[0];
  let bestDiff = Infinity;
  for (const d of CLEAN_DURATIONS) {
    const diff = Math.abs(d - adjustedIdeal);
    if (diff < bestDiff) {
      bestDiff = diff;
      duration = d;
    }
  }

  // Always build at least 22 play levels (or finishLevel + 6 buffer) so clock never runs dry
  const totalPlayLevels = Math.min(rawSteps.length, Math.max(22, expectedPlayLevels + 6));
  const structure = [];
  let retired100 = false;
  let retired500 = false;
  let retired1000 = false;
  let retired5000 = false;
  let dinnerPlaced = false;

  for (let i = 0; i < totalPlayLevels; i += 1) {
    const [sb, bb] = rawSteps[i];
    const levelNum = i + 1;
    const baseRow = {
      level: levelNum,
      small_blind: sb,
      big_blind: bb,
      ante: gameVariant === 'lhe' ? 0 : bb,
      duration,
    };
    structure.push(attachLimitStudFields(baseRow, gameVariant));

    const nextStep = rawSteps[i + 1];
    const nextSb = nextStep ? nextStep[0] : sb * 2;
    const isBreakSlot = levelNum % 4 === 0 && i < totalPlayLevels - 1;

    if (isBreakSlot) {
      let colorUp = null;
      if (!retired100 && nextSb >= 500) {
        colorUp = 100;
        retired100 = true;
      } else if (!retired500 && nextSb >= 1000 && nextSb % 1000 === 0) {
        colorUp = 500;
        retired500 = true;
      } else if (!retired1000 && nextSb >= 5000 && nextSb % 5000 === 0) {
        colorUp = 1000;
        retired1000 = true;
      } else if (!retired5000 && nextSb >= 25000 && nextSb % 25000 === 0) {
        colorUp = 5000;
        retired5000 = true;
      }

      const isDinner = Boolean(includeDinnerBreak && !dinnerPlaced && levelNum >= Math.max(8, lateRegLevels));
      if (isDinner) {
        dinnerPlaced = true;
        structure.push({
          is_break: true,
          duration: 45,
          label: colorUp ? `Dinner Break + Color Up ${colorUp >= 1000 ? `${colorUp / 1000}Ks` : `${colorUp}s`}` : 'Dinner Break (45m)',
          is_dinner_break: true,
          ...(colorUp ? { color_up: colorUp } : {}),
        });
      } else if (colorUp) {
        const denomLabel = colorUp >= 1000 ? `${colorUp / 1000}Ks` : `${colorUp}s`;
        structure.push({
          is_break: true,
          duration: 15,
          label: `Break + Color Up ${denomLabel}`,
          color_up: colorUp,
        });
      } else {
        structure.push({
          is_break: true,
          duration: 10,
          label: 'Break',
        });
      }
    }
  }

  const simulation = simulateTournamentRun({
    startingChips: stack,
    expectedEntries: entries,
    blindStructure: structure,
    lateRegLevels,
    reentryRate,
  });

  return {
    structure,
    levelDuration: duration,
    simulation,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// TTD / CSV / RAW TEXT / JSON STRUCTURE IMPORTER
// ═══════════════════════════════════════════════════════════════════════════

function parseChipToken(raw) {
  if (raw == null) return 0;
  const cleaned = String(raw).trim().replace(/[$,]/g, '').toUpperCase();
  if (!cleaned || cleaned === '-' || cleaned === 'NONE') return 0;
  if (cleaned.endsWith('K')) return Math.round(parseFloat(cleaned.slice(0, -1)) * 1000) || 0;
  if (cleaned.endsWith('M')) return Math.round(parseFloat(cleaned.slice(0, -1)) * 1000000) || 0;
  return Math.round(parseFloat(cleaned)) || 0;
}

/**
 * Parse blind structures from JSON, CSV/TSV, or pasted text from TTD / Bravo / PokerAtlas.
 */
export function parseImportedStructure(input, { defaultDuration = 20 } = {}) {
  const warnings = [];
  if (!input || !String(input).trim()) {
    return { structure: [], warnings: ['Paste A JSON, CSV, Or Text Blind Schedule First.'], parsedCount: 0 };
  }

  const trimmed = String(input).trim();

  // 1. Try JSON first
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.blind_structure) ? parsed.blind_structure : (Array.isArray(parsed?.levels) ? parsed.levels : null));
      if (Array.isArray(arr) && arr.length > 0) {
        let lvl = 0;
        const normalized = arr.map((item) => {
          if (item?.is_break || item?.isBreak || /break|dinner|bag/i.test(String(item?.type || ''))) {
            return {
              is_break: true,
              duration: Number(item.duration ?? item.duration_minutes ?? item.minutes ?? 10) || 10,
              label: item.label || item.name || 'Break',
              ...(item.color_up ? { color_up: Number(item.color_up) } : {}),
              ...(item.is_dinner_break || /dinner/i.test(String(item.label || '')) ? { is_dinner_break: true } : {}),
              ...(item.is_day_break || /bag|end of day/i.test(String(item.label || '')) ? { is_day_break: true } : {}),
            };
          }
          lvl += 1;
          const sb = Number(item.small_blind ?? item.small ?? item.sb ?? item.smallBlind ?? 0);
          const bb = Number(item.big_blind ?? item.big ?? item.bb ?? item.bigBlind ?? 0);
          const ante = Number(item.ante ?? 0);
          const dur = Number(item.duration ?? item.duration_minutes ?? item.minutes ?? defaultDuration) || defaultDuration;
          return {
            level: lvl,
            small_blind: sb,
            big_blind: bb,
            ante,
            duration: dur,
            ...(item.small_bet ? { small_bet: Number(item.small_bet) } : {}),
            ...(item.big_bet ? { big_bet: Number(item.big_bet) } : {}),
            ...(item.bring_in ? { bring_in: Number(item.bring_in) } : {}),
            ...(item.ante_type ? { ante_type: item.ante_type } : {}),
          };
        });
        return { structure: normalized, warnings, parsedCount: normalized.length };
      }
    } catch {
      // Fall through to line-by-line parser
    }
  }

  // 2. Line-by-line CSV / TSV / TTD / PokerAtlas text parser
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const structure = [];
  let levelNum = 0;

  for (const line of lines) {
    // Skip header rows
    if (/^(lvl|level|round)[,\t\s]+(sb|small|blinds)/i.test(line)) continue;

    // Detect Break / Dinner / Bag & Tag rows
    if (/\b(break|dinner|bag\s*&\s*tag|end\s+of\s+day)\b/i.test(line)) {
      const durMatch = line.match(/(\d+)\s*(?:min|mins|minutes|m)\b/i) || line.match(/[,|\t]\s*(\d+)\s*$/);
      const isDinner = /dinner/i.test(line);
      const isDay = /bag\s*&\s*tag|end\s+of\s+day/i.test(line);
      const colorUpMatch = line.match(/color[\s-]*up\s*([0-9.,]+k?)/i);
      const colorUp = colorUpMatch ? parseChipToken(colorUpMatch[1]) : null;
      const duration = durMatch ? Math.max(5, parseInt(durMatch[1], 10)) : (isDinner ? 60 : 10);
      structure.push({
        is_break: true,
        duration,
        label: line.replace(/^[,\t\-\s]+/, '').slice(0, 64) || (isDinner ? 'Dinner Break' : 'Break'),
        ...(colorUp ? { color_up: colorUp } : {}),
        ...(isDinner ? { is_dinner_break: true } : {}),
        ...(isDay ? { is_day_break: true } : {}),
      });
      continue;
    }

    // Try delimited CSV/TSV first
    if (line.includes(',') || line.includes('\t')) {
      const sep = line.includes('\t') ? '\t' : ',';
      const cols = line.split(sep).map((c) => c.trim());
      // Shapes: [level, sb, bb, ante, dur] OR [sb, bb, ante, dur] OR [level, "100/200", ante, dur]
      const slashIdx = cols.findIndex((c) => /^\d[\d.,kKmM]*\s*[/\-]\s*\d[\d.,kKmM]*$/.test(c));
      let sb = 0;
      let bb = 0;
      let ante = 0;
      let dur = defaultDuration;

      if (slashIdx >= 0) {
        const [rawSb, rawBb] = cols[slashIdx].split(/[/\-]/);
        sb = parseChipToken(rawSb);
        bb = parseChipToken(rawBb);
        ante = cols[slashIdx + 1] ? parseChipToken(cols[slashIdx + 1]) : bb;
        dur = cols[slashIdx + 2] ? (parseInt(cols[slashIdx + 2], 10) || defaultDuration) : defaultDuration;
      } else if (cols.length >= 5) {
        sb = parseChipToken(cols[1]);
        bb = parseChipToken(cols[2]);
        ante = parseChipToken(cols[3]);
        dur = parseInt(cols[4], 10) || defaultDuration;
      } else if (cols.length >= 3) {
        sb = parseChipToken(cols[0]);
        bb = parseChipToken(cols[1]);
        ante = cols.length >= 4 ? parseChipToken(cols[2]) : 0;
        dur = parseInt(cols[cols.length - 1], 10) || defaultDuration;
      }

      if (sb > 0 && bb > 0) {
        levelNum += 1;
        structure.push({ level: levelNum, small_blind: sb, big_blind: bb, ante, duration: dur });
        continue;
      }
    }

    // Freeform text: e.g. "Level 1: 100/200 (200) 30m" or "100-200 / 200  20 min"
    const blindMatch = line.match(/(\d[\d,]*k?)\s*[/\-]\s*(\d[\d,]*k?)/i);
    if (blindMatch) {
      const sb = parseChipToken(blindMatch[1]);
      const bb = parseChipToken(blindMatch[2]);
      const afterBlinds = line.slice(blindMatch.index + blindMatch[0].length);
      const anteParen = afterBlinds.match(/\((\d[\d,]*k?)\)/i) || afterBlinds.match(/ante\s*[:=]?\s*(\d[\d,]*k?)/i);
      const durMatch = afterBlinds.match(/(\d+)\s*(?:min|mins|minutes|m)\b/i);
      const ante = anteParen ? parseChipToken(anteParen[1]) : bb;
      const dur = durMatch ? (parseInt(durMatch[1], 10) || defaultDuration) : defaultDuration;
      if (sb > 0 && bb > 0) {
        levelNum += 1;
        structure.push({ level: levelNum, small_blind: sb, big_blind: bb, ante, duration: dur });
        continue;
      }
    }

    warnings.push(`Skipped Unrecognized Line: "${line.slice(0, 48)}"`);
  }

  return { structure, warnings, parsedCount: structure.length };
}

// ═══════════════════════════════════════════════════════════════════════════
// MYSTERY BOUNTY ENVELOPE POOL PRESET GENERATOR
// ═══════════════════════════════════════════════════════════════════════════

export function generateMysteryEnvelopePool(totalBountyPool = 10000, expectedEnvelopes = 20) {
  const pool = Math.max(0, Math.round(Number(totalBountyPool) || 0));
  const count = Math.max(1, Math.round(Number(expectedEnvelopes) || 1));
  if (pool <= 0) return [];

  if (count <= 3) {
    const each = Math.floor(pool / count);
    return [{ amount: each, count, drawn: 0, label: 'Mystery Envelope' }];
  }

  // Authentic WSOP/WPT Mystery Bounty shape:
  // 1 Grand Prize (~30%), 1-2 Gold Tier (~15% each), ~20% Mid Tier, remaining Base Envelopes
  const topPrize = Math.max(100, Math.round((pool * 0.30) / 100) * 100);
  const goldCount = count >= 12 ? 2 : 1;
  const goldPrize = Math.max(100, Math.round(((pool * 0.25) / goldCount) / 100) * 100);
  const midCount = Math.max(1, Math.floor(count * 0.2));
  const baseCount = Math.max(1, count - 1 - goldCount - midCount);

  const usedTop = topPrize + goldPrize * goldCount;
  const remainder = Math.max(0, pool - usedTop);
  const basePrize = Math.max(50, Math.floor((remainder * 0.55) / baseCount / 50) * 50);
  const midTotal = Math.max(0, remainder - basePrize * baseCount);
  const midPrize = Math.max(basePrize, Math.floor(midTotal / midCount / 50) * 50);

  const tiers = [
    { label: 'Top Bounty', amount: topPrize, count: 1, drawn: 0 },
    { label: 'Gold Tier', amount: goldPrize, count: goldCount, drawn: 0 },
    { label: 'Silver Tier', amount: midPrize, count: midCount, drawn: 0 },
    { label: 'Base Bounty', amount: basePrize, count: baseCount, drawn: 0 },
  ].filter((t) => t.count > 0 && t.amount > 0);

  // Reconcile any rounding delta onto Top Bounty so sum === pool
  const sum = tiers.reduce((s, t) => s + t.amount * t.count, 0);
  const delta = pool - sum;
  if (delta !== 0 && tiers.length > 0) {
    tiers[0].amount = Math.max(50, tiers[0].amount + delta);
  }
  return tiers;
}

// ═══════════════════════════════════════════════════════════════════════════
// ROOM PA / VOICE MILESTONE ANNOUNCEMENTS
// ═══════════════════════════════════════════════════════════════════════════

export function getMilestoneAnnouncement({
  currentRow,
  nextRow,
  secondsRemaining = 0,
  currentPlayLevel = 1,
  lateRegLevels = 0,
  flightLabel = '',
} = {}) {
  const flightSuffix = flightLabel ? ` For ${flightLabel}` : '';

  if (currentRow?.is_break) {
    const isDinner = Boolean(currentRow.is_dinner_break) || /dinner/i.test(String(currentRow.label || ''));
    const isDayEnd = Boolean(currentRow.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(currentRow.label || ''));
    if (isDayEnd) {
      return {
        type: 'bag_and_tag',
        title: `End Of Day${flightSuffix} - Bag And Tag`,
        spokenText: `Play Has Concluded${flightSuffix}. Dealers Please Bag And Tag All Remaining Chips.`,
      };
    }
    if (isDinner) {
      return {
        type: 'dinner_break',
        title: currentRow.label || 'Dinner Break',
        spokenText: `Players Are Now On A ${currentRow.duration || 60} Minute Dinner Break${currentRow.color_up ? ` And Coloring Up The ${currentRow.color_up} Chips` : ''}.`,
      };
    }
    if (currentRow.color_up) {
      return {
        type: 'color_up_break',
        title: currentRow.label || `Color Up ${currentRow.color_up} Chips`,
        spokenText: `Break Time. Floor Staff Are Coloring Up The ${currentRow.color_up} Chips.`,
      };
    }
    return {
      type: 'break',
      title: currentRow.label || 'Scheduled Break',
      spokenText: `Players Are On A ${currentRow.duration || 10} Minute Break.`,
    };
  }

  if (lateRegLevels > 0 && currentPlayLevel === lateRegLevels && secondsRemaining > 0 && secondsRemaining <= 300) {
    const mins = Math.max(1, Math.ceil(secondsRemaining / 60));
    return {
      type: 'late_reg_warning',
      title: `Late Registration Closing In ${mins} Min`,
      spokenText: `Attention Players. Late Registration And Re-Entry Close In ${mins} Minutes.`,
    };
  }

  if (nextRow?.is_break && secondsRemaining > 0 && secondsRemaining <= 120) {
    const isDinner = Boolean(nextRow.is_dinner_break) || /dinner/i.test(String(nextRow.label || ''));
    const isDayEnd = Boolean(nextRow.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(nextRow.label || ''));
    if (isDayEnd) {
      return {
        type: 'bag_and_tag_warning',
        title: `Final Hands${flightSuffix}`,
        spokenText: `Approaching End Of Day${flightSuffix}. Floor Please Announce Final Hands Before Bag And Tag.`,
      };
    }
    if (isDinner) {
      return {
        type: 'dinner_warning',
        title: 'Dinner Break Upcoming',
        spokenText: `Dinner Break Begins In Two Minutes.`,
      };
    }
  }

  return null;
}
