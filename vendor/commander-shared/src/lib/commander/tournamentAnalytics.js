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

// ═══════════════════════════════════════════════════════════════════════════
// UNIFIED TABLE-TABLET SHOT CLOCK NORMALIZER
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Canonical shot clock reader supporting both legacy flat keys
 * (`shot_clock_enabled`, `shot_clock_seconds`, `shot_clock_time_banks`) used by
 * table tablets and nested `settings.shot_clock = { enabled, seconds, time_bank_chips }`.
 * Shot clocks run on table tablets (not as live timers on wall TVs).
 */
export function normalizeShotClockConfig(settingsOrTournament = {}) {
  const s = (settingsOrTournament && typeof settingsOrTournament === 'object' && settingsOrTournament.settings && typeof settingsOrTournament.settings === 'object')
    ? settingsOrTournament.settings
    : (settingsOrTournament && typeof settingsOrTournament === 'object' ? settingsOrTournament : {});

  const nested = s.shot_clock && typeof s.shot_clock === 'object' ? s.shot_clock : null;
  const enabled = Boolean(
    nested?.enabled !== undefined
      ? nested.enabled
      : (s.shot_clock_enabled !== undefined ? s.shot_clock_enabled : false)
  );
  const seconds = Math.max(
    10,
    Math.min(120, Number(nested?.seconds ?? s.shot_clock_seconds ?? 30) || 30)
  );
  const timeBankChips = Math.max(
    0,
    Math.min(20, Number(nested?.time_bank_chips ?? nested?.time_banks ?? s.shot_clock_time_banks ?? (enabled ? 6 : 0)) || 0)
  );
  const timeBankSeconds = Math.max(
    10,
    Math.min(120, Number(nested?.time_bank_seconds ?? s.shot_clock_time_bank_seconds ?? 30) || 30)
  );

  return {
    enabled,
    seconds,
    time_bank_chips: timeBankChips,
    time_bank_seconds: timeBankSeconds,
    device_target: 'table_tablet',
  };
}

/**
 * Build a settings patch that writes BOTH nested and flat shot clock keys so
 * table tablets, settings forms, APIs, and structure sheets stay 100% synchronized.
 */
export function buildShotClockSettingsPatch(cfg = {}) {
  const norm = normalizeShotClockConfig({ shot_clock: cfg });
  return {
    shot_clock: {
      enabled: norm.enabled,
      seconds: norm.seconds,
      time_bank_chips: norm.time_bank_chips,
      time_bank_seconds: norm.time_bank_seconds,
      device_target: 'table_tablet',
    },
    shot_clock_enabled: norm.enabled,
    shot_clock_seconds: norm.seconds,
    shot_clock_time_banks: norm.time_bank_chips,
    shot_clock_time_bank_seconds: norm.time_bank_seconds,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// TD STRUCTURE PREFLIGHT VALIDATOR (CATCH CASINO ERRORS BEFORE SHUFFLE UP)
// ═══════════════════════════════════════════════════════════════════════════

export function validateStructurePreflight({
  blindStructure = [],
  startingChips = 20000,
  lateRegLevels = 8,
  gameVariant = 'nlh',
  tournamentType = 'freezeout',
  bountyAmount = 0,
  expectedEntries = 50,
  mysteryBountyEnvelopes = null,
} = {}) {
  const items = Array.isArray(blindStructure) ? blindStructure : [];
  const errors = [];
  const warnings = [];
  const gv = String(gameVariant || 'nlh').toLowerCase();
  const tt = String(tournamentType || 'freezeout').toLowerCase();

  const playRows = items.filter((r) => r && !r.is_break);
  if (playRows.length === 0) {
    errors.push({ code: 'NO_LEVELS', message: 'Blind Structure Has Zero Play Levels.' });
    return { ok: false, errors, warnings, score: 0 };
  }

  let retiredDenoms = [];
  let prevBb = 0;
  let playIndex = 0;
  let lateRegBb = 0;

  for (const row of items) {
    if (!row) continue;
    if (row.is_break) {
      const cu = Number(row.color_up || 0);
      if (cu > 0 && !retiredDenoms.includes(cu)) {
        retiredDenoms.push(cu);
      }
      continue;
    }
    playIndex += 1;
    const sb = Number(row.small_blind || 0);
    const bb = Number(row.big_blind || 0);
    const ante = Number(row.ante || 0);
    const dur = Number(row.duration ?? row.duration_minutes ?? 0);

    if (sb <= 0 || bb <= 0) {
      errors.push({ code: 'INVALID_BLINDS', level: playIndex, message: `Level ${playIndex} Has Non-Positive Blinds.` });
    }
    if (dur <= 0) {
      errors.push({ code: 'INVALID_DURATION', level: playIndex, message: `Level ${playIndex} Must Have Duration Above Zero.` });
    }
    if (prevBb > 0 && bb < prevBb) {
      errors.push({ code: 'DECREASING_BLINDS', level: playIndex, message: `Level ${playIndex} Big Blind (${bb}) Drops Below Previous Level (${prevBb}).` });
    }
    if (prevBb > 0 && bb > prevBb * 2) {
      warnings.push({ code: 'STEEP_JUMP', level: playIndex, message: `Level ${playIndex} Jumps ${(bb / prevBb).toFixed(2)}× (${prevBb} → ${bb}).` });
    }
    if (ante > bb && bb > 0) {
      warnings.push({ code: 'ANTE_GT_BB', level: playIndex, message: `Level ${playIndex} Ante (${ante}) Exceeds Big Blind (${bb}).` });
    }
    if ((gv === 'lhe' || gv === 'horse') && Number(row.small_bet) > 0 && Number(row.big_bet) > 0) {
      if (Number(row.big_bet) !== Number(row.small_bet) * 2) {
        warnings.push({ code: 'LIMIT_RATIO', level: playIndex, message: `Level ${playIndex} Big Bet (${row.big_bet}) Is Not 2× Small Bet (${row.small_bet}).` });
      }
    }

    // Check if any retired denomination is still needed by SB, BB, or Ante
    const NEXT_DENOM_MAP = { 25: 100, 100: 500, 500: 1000, 1000: 5000, 5000: 25000, 25000: 100000 };
    for (const denom of retiredDenoms) {
      const nextStep = NEXT_DENOM_MAP[denom] || denom * 5;
      const needsRetired = (sb > 0 && sb % nextStep !== 0)
        || (bb > 0 && bb % nextStep !== 0)
        || (ante > 0 && ante % nextStep !== 0);
      if (needsRetired) {
        errors.push({
          code: 'COLOR_UP_CONFLICT',
          level: playIndex,
          denomination: denom,
          message: `Level ${playIndex} (${sb}/${bb}) Still Requires ${denom} Chips After They Were Colored Up.`,
        });
      }
    }

    if (lateRegLevels > 0 && playIndex === lateRegLevels) {
      lateRegBb = bb;
    }
    prevBb = bb;
  }

  if (lateRegBb > 0 && startingChips > 0) {
    const lrDepth = startingChips / lateRegBb;
    if (lrDepth < 10 && tt !== 'turbo' && tt !== 'hyper' && tt !== 'satellite') {
      warnings.push({
        code: 'SHALLOW_LATE_REG',
        message: `Late Registration Closes At ${lrDepth.toFixed(1)} BB (Below 10 BB Standard For Non-Turbo Events).`,
      });
    }
  }

  if (tt === 'mystery_bounty' && Array.isArray(mysteryBountyEnvelopes) && mysteryBountyEnvelopes.length > 0 && Number(bountyAmount) > 0 && Number(expectedEntries) > 0) {
    const envTotal = mysteryBountyEnvelopes.reduce((s, t) => s + (Number(t.amount) || 0) * (Number(t.count) || 0), 0);
    const expectedPool = Math.round(Number(bountyAmount) * Number(expectedEntries));
    if (Math.abs(envTotal - expectedPool) > Math.max(100, expectedPool * 0.15)) {
      warnings.push({
        code: 'MYSTERY_POOL_MISMATCH',
        message: `Mystery Bounty Envelopes Total ${envTotal.toLocaleString()} Vs Projected Bounty Pool ${expectedPool.toLocaleString()}.`,
      });
    }
  }

  const penalty = errors.length * 30 + warnings.length * 10;
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    score: Math.max(0, 100 - penalty),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// LIVE ICM (MALMUTH-HARVILLE) & CHIP-CHOP DEAL CALCULATOR
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Exact Malmuth-Harville ICM equity calculation for up to 10 remaining players
 * (deterministic fast Harville approximation if > 10 players), plus Chip Chop,
 * Even Split, and optional Save-For-1st % (e.g. 10% left to play for).
 * Guarantees penny-exact integer dollar sum reconciliation.
 */
export function calculateIcmDeal(players = [], remainingPayouts = [], { mode = 'icm', saveForFirstPct = 0 } = {}) {
  const validPlayers = (Array.isArray(players) ? players : [])
    .map((p, idx) => ({
      id: p.id ?? p.entry_id ?? String(idx + 1),
      name: p.name || p.player_name || `Player ${idx + 1}`,
      chips: Math.max(0, Number(p.chips ?? p.current_chips ?? 0)),
    }))
    .filter((p) => p.chips > 0);

  const n = validPlayers.length;
  const rawPayouts = (Array.isArray(remainingPayouts) ? remainingPayouts : [])
    .map((v) => Math.max(0, Number(typeof v === 'object' ? v.amount : v) || 0))
    .sort((a, b) => b - a);

  const totalPool = Math.round(rawPayouts.reduce((s, v) => s + v, 0));
  if (n === 0 || totalPool <= 0) {
    return { mode, totalPool, savedForFirst: 0, distributablePool: 0, players: [] };
  }

  const pctSave = Math.max(0, Math.min(50, Number(saveForFirstPct) || 0));
  const savedForFirst = Math.round((totalPool * pctSave) / 100);
  const distributablePool = Math.max(0, totalPool - savedForFirst);

  // Scale payout ladder proportionally into distributablePool
  const scale = totalPool > 0 ? distributablePool / totalPool : 0;
  const scaledPayouts = rawPayouts.slice(0, n).map((v) => v * scale);
  while (scaledPayouts.length < n) scaledPayouts.push(0);

  const totalChips = validPlayers.reduce((s, p) => s + p.chips, 0);
  const stacks = validPlayers.map((p) => p.chips);

  // Compute ICM equity vector
  const icmRaw = new Array(n).fill(0);
  if (n <= 10) {
    // Exact Malmuth-Harville recursion with memoization on bitmask of remaining players
    const activePlaces = scaledPayouts.filter((v) => v > 0).length;
    const memo = new Map();

    function solve(mask, placeIdx, remChips) {
      if (placeIdx >= activePlaces || remChips <= 0) return new Array(n).fill(0);
      const key = `${mask}:${placeIdx}`;
      if (memo.has(key)) return memo.get(key);

      const res = new Array(n).fill(0);
      const prize = scaledPayouts[placeIdx];
      for (let i = 0; i < n; i += 1) {
        if ((mask & (1 << i)) === 0) continue;
        const prob = stacks[i] / remChips;
        res[i] += prob * prize;
        if (placeIdx + 1 < activePlaces) {
          const sub = solve(mask ^ (1 << i), placeIdx + 1, remChips - stacks[i]);
          for (let j = 0; j < n; j += 1) {
            if (j !== i && (mask & (1 << j)) !== 0) {
              res[j] += prob * sub[j];
            }
          }
        }
      }
      memo.set(key, res);
      return res;
    }

    const fullMask = (1 << n) - 1;
    const exact = solve(fullMask, 0, totalChips);
    for (let i = 0; i < n; i += 1) icmRaw[i] = exact[i];
  } else {
    // Deterministic Harville-weighted fallback for > 10 players
    const minPrize = scaledPayouts[n - 1] || 0;
    const variablePool = Math.max(0, distributablePool - minPrize * n);
    for (let i = 0; i < n; i += 1) {
      icmRaw[i] = minPrize + variablePool * (stacks[i] / totalChips);
    }
  }

  // Chip Chop: every player gets guaranteed lowest remaining cash + chip-proportional share of remainder
  const minGuaranteed = scaledPayouts[n - 1] || 0;
  const chopRemainder = Math.max(0, distributablePool - minGuaranteed * n);
  const chipChopRaw = stacks.map((c) => minGuaranteed + chopRemainder * (c / totalChips));
  const evenRaw = stacks.map(() => distributablePool / n);

  const selectedRaw = mode === 'chip_chop'
    ? chipChopRaw
    : (mode === 'even' ? evenRaw : icmRaw);

  // Largest-remainder rounding so sum(dealAmount) === distributablePool exactly
  const floors = selectedRaw.map((v) => Math.floor(v));
  let remainderDollars = distributablePool - floors.reduce((s, v) => s + v, 0);
  const order = selectedRaw
    .map((v, i) => ({ i, frac: v - floors[i], chips: stacks[i] }))
    .sort((a, b) => (b.frac - a.frac) || (b.chips - a.chips));

  for (let k = 0; k < order.length && remainderDollars > 0; k += 1) {
    floors[order[k].i] += 1;
    remainderDollars -= 1;
  }

  const results = validPlayers.map((p, i) => ({
    id: p.id,
    name: p.name,
    chips: p.chips,
    chipPct: Number(((p.chips / totalChips) * 100).toFixed(2)),
    icmEquity: Math.round(icmRaw[i]),
    chipChopAmount: Math.round(chipChopRaw[i]),
    evenAmount: Math.round(evenRaw[i]),
    dealAmount: floors[i],
  }));

  return {
    mode,
    totalPool,
    savedForFirst,
    distributablePool,
    players: results,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PROGRESSIVE KNOCKOUT (PKO) 50/50 AUTO-SPLIT CALCULATOR
// ═══════════════════════════════════════════════════════════════════════════

export function calculatePkoKnockoutSplit(eliminatedLiveBounty = 0, killerCurrentBounty = 0) {
  const elim = Math.max(0, Math.round(Number(eliminatedLiveBounty) || 0));
  const killer = Math.max(0, Math.round(Number(killerCurrentBounty) || 0));
  const addedToKillerHead = Math.floor(elim / 2);
  const instantCashAward = elim - addedToKillerHead; // odd dollar goes to instant cashout
  return {
    eliminatedBounty: elim,
    instantCashAward,
    addedToKillerHead,
    killerNewBounty: killer + addedToKillerHead,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// CHIPS-IN-PLAY VS. CHIPS-ISSUED RECONCILIATION AUDIT (ANTI-TYPO GUARD)
// ═══════════════════════════════════════════════════════════════════════════

export function auditChipsInPlay({
  startingChips = 20000,
  totalEntries = 0,
  rebuyChipsTotal = 0,
  addonChipsTotal = 0,
  earlyBirdChipsTotal = 0,
  dealerBonusChipsTotal = 0,
  countedStacks = [],
} = {}) {
  const baseIssued = Math.max(0, Number(startingChips) || 0) * Math.max(0, Number(totalEntries) || 0);
  const expectedTotalChips = Math.round(
    baseIssued
    + Math.max(0, Number(rebuyChipsTotal) || 0)
    + Math.max(0, Number(addonChipsTotal) || 0)
    + Math.max(0, Number(earlyBirdChipsTotal) || 0)
    + Math.max(0, Number(dealerBonusChipsTotal) || 0)
  );

  const normalizedStacks = (Array.isArray(countedStacks) ? countedStacks : [])
    .map((s, idx) => ({
      id: s.id ?? s.entry_id ?? String(idx + 1),
      name: s.name || s.player_name || `Player ${idx + 1}`,
      chips: Math.max(0, Number(s.chips ?? s.current_chips ?? 0)),
    }))
    .filter((s) => s.chips > 0);

  const countedTotalChips = Math.round(normalizedStacks.reduce((sum, s) => sum + s.chips, 0));
  const delta = countedTotalChips - expectedTotalChips;
  const variancePct = expectedTotalChips > 0
    ? Number(((Math.abs(delta) / expectedTotalChips) * 100).toFixed(2))
    : 0;

  const avgStack = normalizedStacks.length > 0 ? countedTotalChips / normalizedStacks.length : 0;
  const outliers = normalizedStacks.filter((s) => (
    normalizedStacks.length >= 4 && (
      (expectedTotalChips > 0 && s.chips > expectedTotalChips * 0.45)
      || (avgStack > 0 && s.chips > avgStack * 8)
    )
  ));

  let status = 'balanced';
  if (Math.abs(delta) > 0) {
    status = variancePct <= 1.0 ? 'minor_variance' : 'discrepancy';
  }

  return {
    expectedTotalChips,
    countedTotalChips,
    delta,
    variancePct,
    status,
    countedPlayers: normalizedStacks.length,
    outliers,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// DETERMINISTIC TABLE-BREAKING ORDER QUEUE
// ═══════════════════════════════════════════════════════════════════════════

export function computeTableBreakingOrder(tables = [], { protectedTableNumbers = [] } = {}) {
  const protectedSet = new Set((protectedTableNumbers || []).map((n) => Number(n)));
  const active = (Array.isArray(tables) ? tables : [])
    .map((t) => ({
      table_number: Number(t.table_number ?? t.number ?? 0),
      player_count: Number(t.player_count ?? t.occupied ?? (Array.isArray(t.players) ? t.players.length : 0)),
      is_feature: Boolean(t.is_feature || t.is_stream || protectedSet.has(Number(t.table_number ?? t.number ?? 0))),
    }))
    .filter((t) => t.table_number > 0 && t.player_count > 0);

  return active.sort((a, b) => {
    // Protected / feature tables break last
    if (a.is_feature !== b.is_feature) return a.is_feature ? 1 : -1;
    // Fewest players break first
    if (a.player_count !== b.player_count) return a.player_count - b.player_count;
    // Highest table number breaks first (keeps low-numbered main-pit tables open)
    return b.table_number - a.table_number;
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// LIVE LATE-REG VELOCITY & GUARANTEE OVERLAY EARLY-WARNING TELEMETRY
// ═══════════════════════════════════════════════════════════════════════════

export function calculateRegistrationVelocityAndOverlay({
  guarantee = 0,
  buyinAmount = 0,
  bountyAmount = 0,
  staffPoolPct = 0,
  promoDropPct = 0,
  currentEntries = 0,
  currentLevel = 1,
  lateRegLevels = 8,
} = {}) {
  const gtd = Math.max(0, Number(guarantee) || 0);
  const buyin = Math.max(0, Number(buyinAmount) || 0);
  const bounty = Math.max(0, Number(bountyAmount) || 0);
  const entries = Math.max(0, Number(currentEntries) || 0);
  const lr = Math.max(1, Number(lateRegLevels) || 8);
  const lvl = Math.max(1, Number(currentLevel) || 1);

  const grossPrize = Math.max(0, buyin - bounty);
  const netPrizePerEntry = grossPrize * (1 - ((Number(staffPoolPct) || 0) + (Number(promoDropPct) || 0)) / 100);
  const totalContribPerEntry = netPrizePerEntry + bounty;
  const breakEvenEntries = gtd > 0 && totalContribPerEntry > 0
    ? Math.ceil(gtd / totalContribPerEntry)
    : 0;

  const progressRatio = Math.min(1, lvl / lr);
  // Real tournaments typically accumulate ~65% of entries in first half of late reg, ~35% in second half
  const curveWeight = Math.max(0.2, Math.pow(progressRatio, 0.75));
  const projectedFinalEntries = lvl >= lr ? entries : Math.max(entries, Math.round(entries / curveWeight));
  const currentPool = Math.round(entries * totalContribPerEntry);
  const projectedPool = Math.round(projectedFinalEntries * totalContribPerEntry);
  const projectedOverlay = gtd > 0 ? Math.max(0, gtd - projectedPool) : 0;
  const currentOverlay = gtd > 0 ? Math.max(0, gtd - currentPool) : 0;

  let riskLevel = 'none';
  if (gtd > 0) {
    if (currentPool >= gtd) riskLevel = 'covered';
    else if (projectedOverlay > 0) riskLevel = 'overlay_risk';
    else riskLevel = 'watch';
  }

  return {
    guarantee: gtd,
    breakEvenEntries,
    currentEntries: entries,
    projectedFinalEntries,
    currentPool,
    projectedPool,
    currentOverlay,
    projectedOverlay,
    entriesNeededForGuarantee: Math.max(0, breakEvenEntries - entries),
    riskLevel,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// MULTI-EVENT CAGE CHIPSET OVERLAP & VAULT SHORTAGE DETECTOR
// ═══════════════════════════════════════════════════════════════════════════

export function detectCageChipsetOverlaps(scheduledEvents = [], vaultInventory = {}) {
  const events = (Array.isArray(scheduledEvents) ? scheduledEvents : [])
    .filter((e) => e && e.scheduled_start);

  const windowMs = 6 * 60 * 60 * 1000; // 6-hour overlap window
  const overlapGroups = [];

  const sorted = [...events].sort((a, b) => Date.parse(a.scheduled_start) - Date.parse(b.scheduled_start));
  for (const ev of sorted) {
    const startMs = Date.parse(ev.scheduled_start);
    if (!Number.isFinite(startMs)) continue;
    const lastGroup = overlapGroups[overlapGroups.length - 1];
    if (lastGroup && startMs - lastGroup.windowStartMs <= windowMs) {
      lastGroup.events.push(ev);
    } else {
      overlapGroups.push({ windowStartMs: startMs, windowStartIso: ev.scheduled_start, events: [ev] });
    }
  }

  const vault = vaultInventory && typeof vaultInventory === 'object' ? vaultInventory : {};
  const hasVault = Object.keys(vault).length > 0;

  const windows = overlapGroups.map((group) => {
    const neededByDenom = new Map();
    for (const ev of group.events) {
      const breakdown = calculateChipsetBreakdown({
        startingChips: ev.starting_chips || 20000,
        expectedEntries: ev.expected_entries || ev.max_entries || 50,
        blindStructure: ev.blind_structure || [],
      });
      for (const row of breakdown.cageInventory) {
        neededByDenom.set(row.denomination, (neededByDenom.get(row.denomination) || 0) + row.chipsNeeded);
      }
    }

    const denominations = [...neededByDenom.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([denomination, chipsNeeded]) => {
        const available = hasVault ? Number(vault[denomination] ?? vault[String(denomination)] ?? 0) : null;
        const shortage = available != null ? Math.max(0, chipsNeeded - available) : 0;
        return {
          denomination,
          chipsNeeded,
          racksNeeded: Math.ceil(chipsNeeded / 100),
          vaultAvailable: available,
          shortage,
        };
      });

    const shortages = denominations.filter((d) => d.shortage > 0);
    return {
      windowStartIso: group.windowStartIso,
      eventCount: group.events.length,
      eventNames: group.events.map((e) => e.name || 'Tournament'),
      totalRacksNeeded: denominations.reduce((s, d) => s + d.racksNeeded, 0),
      denominations,
      hasShortage: shortages.length > 0,
      shortages,
    };
  });

  return {
    windows,
    hasAnyShortage: windows.some((w) => w.hasShortage),
    peakRacksNeeded: windows.reduce((max, w) => Math.max(max, w.totalRacksNeeded), 0),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// ALTERNATE-LIST LIVE WAIT ETA ESTIMATOR
// ═══════════════════════════════════════════════════════════════════════════

export function estimateAlternateWaitMinutes({
  alternatesCount = 0,
  eliminatedCount = 0,
  elapsedMinutes = 0,
  activePlayers = 0,
} = {}) {
  const alts = Math.max(0, Number(alternatesCount) || 0);
  if (alts === 0) return { alternatesCount: 0, bustoutsPerHour: 0, estimatedMinutesPerSeat: 0, estimatedQueueClearMinutes: 0 };
  const busted = Math.max(0, Number(eliminatedCount) || 0);
  const elapsed = Math.max(0, Number(elapsedMinutes) || 0);

  let bustoutsPerHour;
  if (busted >= 3 && elapsed >= 15) {
    bustoutsPerHour = (busted / elapsed) * 60;
  } else {
    // Baseline early-level bustout rate (~12% of active field per hour, floor 4/hr)
    bustoutsPerHour = Math.max(4, (Math.max(10, Number(activePlayers) || 40) * 0.12));
  }
  const minsPerSeat = Math.max(1, Math.round(60 / Math.max(1, bustoutsPerHour)));
  return {
    alternatesCount: alts,
    bustoutsPerHour: Number(bustoutsPerHour.toFixed(1)),
    estimatedMinutesPerSeat: minsPerSeat,
    estimatedQueueClearMinutes: minsPerSeat * alts,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// VISUAL PLAYABILITY CURVE & SIDE-BY-SIDE TEMPLATE DIFF
// ═══════════════════════════════════════════════════════════════════════════

export function computePlayabilityCurve(blindStructure = [], startingChips = 20000, { lateRegLevels = 0, expectedEntries = 50 } = {}) {
  const items = Array.isArray(blindStructure) ? blindStructure : [];
  const stack = Math.max(100, Number(startingChips) || 20000);
  const points = [];
  let elapsedMinutes = 0;
  let playLevel = 0;

  for (let i = 0; i < items.length; i += 1) {
    const row = items[i];
    const dur = Math.max(0, Number(row?.duration ?? row?.duration_minutes ?? 0));
    if (row?.is_break) {
      elapsedMinutes += dur;
      continue;
    }
    playLevel += 1;
    const bb = Math.max(1, Number(row?.big_blind || 1));
    // Smooth survival-adjusted avg stack growth (~1.0x at L1 rising toward 4.5x deep)
    const progress = Math.min(1, playLevel / Math.max(12, Math.min(24, items.length)));
    const avgMultiplier = 1 + progress * Math.min(5, Math.log2(Math.max(4, expectedEntries)) * 0.65);
    const nextRow = items[i + 1];
    const isDinnerAfter = Boolean(nextRow?.is_break && (nextRow.is_dinner_break || /dinner/i.test(String(nextRow.label || ''))));

    points.push({
      level: playLevel,
      elapsedMinutes,
      bigBlind: bb,
      startingStackBB: Number((stack / bb).toFixed(1)),
      avgStackBB: Number(((stack * avgMultiplier) / bb).toFixed(1)),
      isLateRegClose: lateRegLevels > 0 && playLevel === lateRegLevels,
      isDinnerAfter,
    });
    elapsedMinutes += dur;
  }

  return points;
}

export function diffTemplates(tplA = {}, tplB = {}) {
  const simA = simulateTournamentRun({
    startingChips: tplA.starting_chips || 20000,
    blindStructure: tplA.blind_structure || [],
    lateRegLevels: tplA.late_registration_levels || 0,
  });
  const simB = simulateTournamentRun({
    startingChips: tplB.starting_chips || 20000,
    blindStructure: tplB.blind_structure || [],
    lateRegLevels: tplB.late_registration_levels || 0,
  });

  const rows = [
    { metric: 'Total Buy-In', a: `${formatTournamentCurrency((Number(tplA.buyin_amount) || 0) + (Number(tplA.buyin_fee) || 0), tplA.currency)}`, b: `${formatTournamentCurrency((Number(tplB.buyin_amount) || 0) + (Number(tplB.buyin_fee) || 0), tplB.currency)}` },
    { metric: 'Starting Stack', a: `${(Number(tplA.starting_chips) || 0).toLocaleString()} (${simA.startingBB} BB)`, b: `${(Number(tplB.starting_chips) || 0).toLocaleString()} (${simB.startingBB} BB)` },
    { metric: 'Max Late Reg Stack', a: simA.maxLateRegBB > 0 ? `${simA.maxLateRegBB} BB (L${tplA.late_registration_levels || 0})` : 'N/A', b: simB.maxLateRegBB > 0 ? `${simB.maxLateRegBB} BB (L${tplB.late_registration_levels || 0})` : 'N/A' },
    { metric: 'Est. Runtime (50 Ent.)', a: simA.projectedFinishLabel, b: simB.projectedFinishLabel },
    { metric: 'Table Max', a: `${tplA.table_max || 9}-Max`, b: `${tplB.table_max || 9}-Max` },
    { metric: 'Payout Curve', a: tplA.payout_preset || getDefaultPayoutPreset(tplA), b: tplB.payout_preset || getDefaultPayoutPreset(tplB) },
    { metric: 'Format / Game', a: `${tplA.tournament_type || 'freezeout'} / ${tplA.game_variant || tplA.variant || 'nlh'}`, b: `${tplB.tournament_type || 'freezeout'} / ${tplB.game_variant || tplB.variant || 'nlh'}` },
    { metric: 'Multi-Day', a: tplA.is_multi_day ? `${tplA.total_days || 2} Days` : 'Single Day', b: tplB.is_multi_day ? `${tplB.total_days || 2} Days` : 'Single Day' },
  ];

  return {
    leftName: tplA.name || 'Template A',
    rightName: tplB.name || 'Template B',
    rows,
    simA,
    simB,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// TDA 2024 FLOOR RULING QUICK-REFERENCE & CURATED ROOM STARTER PACKS
// ═══════════════════════════════════════════════════════════════════════════

export const TDA_2024_QUICK_RULES = [
  { rule: 'Rule 1', title: 'Floor Decisions & Best Interest', summary: 'Floor prioritizes fairness and the best interest of the game; unusual circumstances may override technical readings.' },
  { rule: 'Rule 16', title: 'Chip Race & Color-Up', summary: 'Odd chips are raced off starting Seat 1 clockwise; a player cannot be eliminated by a chip race (always receives at least one smallest active chip).' },
  { rule: 'Rule 19', title: 'Redraws & Table Balancing', summary: 'Tables break in predetermined order; players move from the breaking table to fill worst-position seats. Full redraws trigger at scheduled thresholds (27/18/9 or 24/16/8).' },
  { rule: 'Rule 26', title: 'Big Blind Ante (BB First)', summary: 'In Big Blind Ante format, when a player is short-stacked, the Big Blind is posted first before the Ante (TDA 2024 BB-First standard).' },
  { rule: 'Rule 30', title: 'Random Seat Assignments', summary: 'Tournament and satellite seats are randomly assigned; a player starting in the wrong seat with the wrong stack must be corrected immediately.' },
  { rule: 'Rule 36', title: 'Dead Button Rule', summary: 'Tournaments use a dead button so every player posts the blinds fairly; the button never skips a player.' },
  { rule: 'Rule 43', title: 'One-Chip Rule', summary: 'Tossing a single oversized chip without a verbal declaration is a call unless it is less than a call, or the player announced a raise before releasing the chip.' },
  { rule: 'Rule 45', title: 'String Bets & Forward Motion', summary: 'Chips must be put in with one single motion or a clear verbal declaration before moving chips; multiple unannounced motions are ruled a string bet.' },
  { rule: 'Rule 50', title: 'Showdown & Tabling Cards', summary: 'All cards must be tabled face up to win a pot. In all-in runouts, all remaining hands must be turned face up immediately.' },
  { rule: 'Rule 54', title: 'Verbal Declarations Binding', summary: 'In-turn verbal declarations (fold, check, call, bet, raise, all-in) are binding. Out-of-turn action may bind if action does not change.' },
  { rule: 'Rule 65', title: 'Penalties & Etiquette', summary: 'Escalating penalties: verbal warning, 1-hand, 1-orbit, 2-orbits, disqualification. Penalized players still post blinds/antes while away from the table.' },
  { rule: 'Rule 71', title: 'Unprotected Hands', summary: 'Players must protect their own cards at all times. If a dealer kills an unprotected hand, the player has no redress.' },
];

export const STARTER_ROOM_PACKS = [
  {
    id: 'daily_grinder',
    name: 'Daily Grinder Room Pack',
    description: '5 Ready-To-Run Daily Club Staples: Daily Deepstack, Nightly Turbo, Bounty Hunter, Rebuy Madness, And Weekly Survivor.',
    templateIds: [
      'daily-deepstack',
      'nightly-turbo',
      'bounty-hunter',
      'rebuy-madness',
      'wpt-survivor-1-in-10',
    ],
  },
  {
    id: 'weekend_deepstack_bounty',
    name: 'Weekend Deepstack & Bounty Pack',
    description: '5 High-Turnout Weekend Events: RunGood Deepstack, MSPT Regional, Mystery Millions, PKO, And PLO Championship.',
    templateIds: [
      'rungood-deepstack-ring',
      'mspt-regional-400',
      'wsop-mystery-millions',
      'progressive-knockout',
      'wsop-plo-championship',
    ],
  },
  {
    id: 'multi_flight_festival',
    name: 'Multi-Flight Championship Series Pack',
    description: '5 Festival Anchor Events: WPT Prime Multi-Flight, MSPT Main Event, WSOP Monster Stack, Mega Satellite, And High Roller.',
    templateIds: [
      'wpt-prime-championship',
      'mspt-main-event',
      'wsop-monster-stack',
      'mspt-mega-satellite',
      'wsop-high-roller-shot-clock',
    ],
  },
];

export {
  calculateSatellitePayouts,
  detectMilestoneQualifiers,
  reconcileMultiFlightBags,
  resolveSimultaneousBubbleBusts,
  summarizeMysteryBountyVault,
  computeFinancialProForma,
  evaluateFinalTableStructureAdjustment,
  computeLiveLateRegMetrics,
  estimateTournamentFinishTime,
  computeColorUpRaceOff,
  calculateDynamicPoyPoints,
  parseImportedBlindStructure,
  buildKeepApartAvoidancePlan,
  evaluateFloorCageExceptions,
  buildAccountingGlJournalCsv,
  PRESET_FLOOR_ANNOUNCEMENTS,
} from './tournamentOperationsWave3.js';

export {
  buildBustToCashConversionOffer,
  summarizeFestivalSeries,
  detectFestivalTableCapacityConflicts,
  generateCrossVenueSatelliteVoucher,
  verifyCrossVenueSatelliteVoucher,
  computeDealerStringRotationAndTokes,
  reconcileSplitTenderSettlement,
  computeMultiDayEscrowLedger,
  buildTaxComplianceFormsSummary,
  evaluateFreerollQualification,
  reconcilePhysicalBountyTokens,
  computePostEventStructureAutoTune,
  computeLivePaceDriftAndOverflow,
  evaluateBubbleProtectionAndVipAlerts,
  JURISDICTION_COMPLIANCE_PRESETS,
  applyJurisdictionCompliancePreset,
  generateSandboxTrainingDrillFixture,
  PUBLIC_TOURNAMENT_ES_LABELS,
  translatePublicTournamentLabel,
} from './tournamentOperationsWave4.js';

export {
  FLOOR_DISPATCH_CATEGORIES,
  buildFloorDispatchTicket,
  summarizeFloorDispatchQueue,
  TDA_PENALTY_TYPES,
  evaluatePlayerPenaltyState,
  evaluateAlternateSeatHoldQueue,
  planZoneAwareTableBreakOrder,
  WAVE5_MIXED_GAME_ROTATIONS,
  computeMixedGameRotationState,
  auditPhysicalChipInventory,
  forecastGuaranteeOverlayAndFeeders,
  buildSeatMoveNotifications,
  findPlayerSeatAssignment,
  buildPreRegistrationFastTrackToken,
  verifyPreRegistrationFastTrackToken,
  evaluateTagTeamRosterState,
  buildPreFinalTableActionSwaps,
  buildOfficialResultsExports,
  TD_KEYBOARD_SHORTCUTS,
  TD_VOICE_ANNOUNCEMENT_TEMPLATES,
  reconcileOfflineMutationQueue,
  reconcileCageShiftHandoff,
  predictCashFloorSurgeFromTournament,
  computeSeriesLeaderboardPoints,
  buildLateRegLastCallCampaign,
  auditAndResolveSeatingConflicts,
  validateMasterTourTemplateOverride,
  buildAnnualPlayerWinLossStatement,
  evaluateTournamentHardwareReadiness,
  reconcileBreakChipCounts,
  buildFinalTableDealComparison,
  buildWinnerPressAndSocialPack,
  computeOwnerEventPnlScorecard,
} from './tournamentOperationsWave5.js';

export {
  PRINTER_JOB_ROLE_MAP,
  routeThermalPrintJobWithFailover,
  computeChipRaceAudit,
  detectTournamentIntegrityAnomalies,
  evaluateBestStackForwardForfeiture,
  selectBreakSponsorSlideAndLogAirtime,
  buildTournamentSeriesIcsFeed,
  buildClubScheduleEmbedSnippet,
  summarizePlayerSatisfactionPulse,
  computeLiveSeatAvailabilityMeter,
  buildFestivalAuditBinderManifest,
  evaluateIndexedDbSyncBatch,
  evaluatePlayerSelfServiceSession,
  buildRealtimeFloorBroadcastPayload,
} from './tournamentOperationsWave6.js';

export {
  LIFECYCLE_CADENCE_TEMPLATES,
  buildTournamentLifecycleCadencePlan,
  normalizeRfidFeatureTableSnapshot,
  computeTournamentCompAccrual,
  buildTabletKioskProvisioningProfile,
  buildRollingSngSatellitePlan,
  buildFloorWalkQuickQueue,
} from './tournamentOperationsWave7.js';

export {
  TOURNAMENT_WEBHOOK_EVENTS,
  WAVE8_FX_CURRENCIES,
  buildHendonMobResultsExport,
  buildTournamentWebhookEvent,
  computeForm5754StakingSplit,
  computeGuaranteeOverlayVelocity,
  evaluatePrinterFleetHealth,
  evaluateAlternatesQueue,
  buildRoomFloorplanTableState,
  buildMobileWalletPassPayload,
  generateCryptographicTableRedraw,
  computeMysteryBountyPodiumState,
  evaluateTdaPenaltyAndRuling,
  computeTournamentStaffTokePool,
  cloneTournamentSeriesWithOffset,
  evaluateEarlyBirdAndBubbleProtection,
  buildLiveMediaUpdateEntry,
  formatTournamentCurrencyAndFx,
  evaluateSatelliteSeatBridge,
  evaluateLastLongerSidePromo,
  computeOfflineClockContinuity,
  buildShareableFinisherCard,
  evaluateTournamentPreflightReadiness,
} from './tournamentOperationsWave8.js';


