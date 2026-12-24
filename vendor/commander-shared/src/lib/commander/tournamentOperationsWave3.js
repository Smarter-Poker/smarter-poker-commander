/**
 * Club Commander Wave 3 Tournament Operations Pure Engines
 * Shared single-source-of-truth calculators for:
 *  - Satellite Seat + Odd-Chip Payouts & Milestone Auto-Claim
 *  - Multi-Flight Best-Stack-Forward (Multi-Bag Surrender) Reconciliation
 *  - Hand-for-Hand Simultaneous Multi-Table Bubble Tie-Breaker (TDA Rule #17)
 *  - Mystery Bounty Vault Live Inventory, Pull EV & Activation Gate
 *  - Pre-Launch Financial Pro-Forma & Overlay Sensitivity Simulator
 *  - Final Table Blind Rollback & Heads-Up Level Halving Evaluator
 *  - Live Late-Reg Starting Stack BB & Exact Wall-Clock Cutoff
 *  - Projected Event Finish Time ("Estimated End Clock")
 *  - TDA Rule #24 Color-Up Race-Off Assistant
 *  - Dynamic WSOP / GPI / CardPlayer POY Points Engine
 *  - CSV / TSV / Excel-Paste / JSON Blind Structure Importer
 *  - Keep-Apart Anti-Collusion Seating Constraint Planner
 *  - Real-Time Floor-vs-Cage Exception Radar
 *  - QuickBooks / Xero Accounting GL Journal CSV Builder
 *  - Preset Tournament Floor PA Announcement Deck
 */

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asObj(input) {
  return input && typeof input === 'object' && !Array.isArray(input) ? input : {};
}

function asObjArray(input) {
  return Array.isArray(input) ? input.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [];
}

function safeIsoDate(ms) {
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : new Date().toISOString();
}

function roundCents(v) {
  return Math.round((toNum(v, 0) + Number.EPSILON) * 100) / 100;
}

function csvSafeCell(value) {
  const s = value == null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. SATELLITE SEAT + ODD-CHIP REMAINDER & MILESTONE AUTO-CLAIM
// ═══════════════════════════════════════════════════════════════════════════

export function calculateSatellitePayouts(rawOpts) {
  const {
    prizePool = 0,
    targetSeatCost = 0,
    milestoneChips = 0,
    totalChipsInPlay = 0,
  } = asObj(rawOpts);
  const pool = Math.max(0, roundCents(prizePool));
  const seatCost = Math.max(0, roundCents(targetSeatCost));
  const milestone = Math.max(0, toNum(milestoneChips, 0));
  const totalChips = Math.max(0, toNum(totalChipsInPlay, 0));
  const milestoneCapacity = milestone > 0 ? Math.floor(totalChips / milestone) : 0;
  if (pool <= 0 || seatCost <= 0) {
    return {
      valid: false,
      prizePool: pool,
      targetSeatCost: seatCost,
      seatsAwarded: 0,
      oddChipRemainder: pool,
      bubbleSpot: pool > 0 ? 1 : null,
      milestoneCapacity,
      payouts: [],
    };
  }

  const seatsAwarded = Math.floor(pool / seatCost);
  const oddChipRemainder = roundCents(pool - seatsAwarded * seatCost);
  const payouts = [];
  for (let i = 1; i <= seatsAwarded; i += 1) {
    payouts.push({
      position: i,
      type: 'seat',
      amount: seatCost,
      label: `Target Seat (#${i})`,
    });
  }
  if (oddChipRemainder > 0) {
    payouts.push({
      position: seatsAwarded + 1,
      type: 'odd_chip_cash',
      amount: oddChipRemainder,
      label: 'Odd-Chip Cash Remainder',
    });
  }

  return {
    valid: true,
    prizePool: pool,
    targetSeatCost: seatCost,
    seatsAwarded,
    oddChipRemainder,
    bubbleSpot: oddChipRemainder > 0 ? seatsAwarded + 1 : null,
    milestoneCapacity,
    payouts,
  };
}

export function detectMilestoneQualifiers(entries = [], milestoneChips = 0) {
  const target = Math.max(0, Math.round(toNum(milestoneChips, 0)));
  if (target <= 0 || !Array.isArray(entries)) return [];
  const activeStatuses = new Set(['active', 'seated', 'playing', 'registered']);
  return entries
    .filter((e) => {
      if (!e || typeof e !== 'object') return false;
      const st = String(e.status || 'active').toLowerCase();
      if (!activeStatuses.has(st)) return false;
      const chips = toNum(e.current_chips ?? e.chips ?? 0, 0);
      return chips >= target && !e.metadata?.milestone_claimed_at;
    })
    .map((e) => {
      const chips = Math.round(toNum(e.current_chips ?? e.chips ?? 0, 0));
      return {
        entry_id: e.id,
        player_id: e.player_id || null,
        player_name: e.player_name || 'Player',
        table_number: e.table_number ?? null,
        seat_number: e.seat_number ?? null,
        current_chips: chips,
        milestone_chips: target,
        excess_chips: Math.max(0, chips - target),
      };
    })
    .sort((a, b) => b.current_chips - a.current_chips);
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. MULTI-FLIGHT BEST-STACK-FORWARD (MULTI-BAG SURRENDER) RECONCILIATION
// ═══════════════════════════════════════════════════════════════════════════

function normalizeIdentityKey(entry, fallbackIndex = 0) {
  if (entry?.player_id) return `pid:${String(entry.player_id).trim().toLowerCase()}`;
  const memberNum = entry?.member_number || entry?.metadata?.member_number;
  if (memberNum) return `mem:${String(memberNum).trim().toLowerCase()}`;
  const name = String(entry?.player_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (name) return `name:${name}`;
  if (entry?.id != null && String(entry.id).trim() !== '') return `entry:${String(entry.id).trim()}`;
  return `entry:anon-${fallbackIndex}`;
}

export function reconcileMultiFlightBags(flightEntries = [], rawOpts) {
  const {
    mode = 'best_stack_forward',
    doubleBagBonus = 0,
  } = asObj(rawOpts);
  const rows = asObjArray(flightEntries);
  const groups = new Map();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const key = normalizeIdentityKey(row, i);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const advancing = [];
  const surrendered = [];
  const multiBagPlayers = [];
  const bonusPerBag = Math.max(0, roundCents(doubleBagBonus));

  for (const [identityKey, bags] of groups.entries()) {
    const sorted = [...bags].sort((a, b) => {
      const diff = toNum(b.current_chips ?? b.chips ?? 0, 0) - toNum(a.current_chips ?? a.chips ?? 0, 0);
      if (diff !== 0) return diff;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });

    if (mode === 'cumulative') {
      const totalChips = sorted.reduce((s, b) => s + Math.max(0, Math.round(toNum(b.current_chips ?? b.chips ?? 0, 0))), 0);
      const primary = { ...sorted[0], current_chips: totalChips, merged_bag_count: sorted.length };
      advancing.push(primary);
      if (sorted.length > 1) {
        multiBagPlayers.push({
          identity_key: identityKey,
          player_name: primary.player_name || 'Player',
          bag_count: sorted.length,
          kept_entry_id: primary.id,
          kept_chips: totalChips,
          surrendered_entry_ids: sorted.slice(1).map((x) => x.id),
          surrendered_chips: 0,
          bonus_owed: 0,
        });
      }
      continue;
    }

    const best = sorted[0];
    advancing.push(best);
    if (sorted.length > 1) {
      const forfeited = sorted.slice(1);
      let forfeitedChips = 0;
      for (const f of forfeited) {
        const c = Math.max(0, Math.round(toNum(f.current_chips ?? f.chips ?? 0, 0)));
        forfeitedChips += c;
        surrendered.push({
          ...f,
          surrendered_reason: 'best_stack_forward',
          kept_entry_id: best.id,
          kept_chips: Math.round(toNum(best.current_chips ?? best.chips ?? 0, 0)),
          double_bag_bonus: bonusPerBag,
        });
      }
      multiBagPlayers.push({
        identity_key: identityKey,
        player_name: best.player_name || 'Player',
        bag_count: sorted.length,
        kept_entry_id: best.id,
        kept_flight: best.flight_label || best.source_flight || null,
        kept_chips: Math.round(toNum(best.current_chips ?? best.chips ?? 0, 0)),
        surrendered_entry_ids: forfeited.map((x) => x.id),
        surrendered_chips: forfeitedChips,
        bonus_owed: roundCents(bonusPerBag * forfeited.length),
      });
    }
  }

  return {
    mode,
    totalInputBags: rows.length,
    advancingCount: advancing.length,
    surrenderedCount: surrendered.length,
    totalChipsAdvancing: advancing.reduce((s, r) => s + Math.max(0, Math.round(toNum(r.current_chips ?? r.chips ?? 0, 0))), 0),
    totalChipsRemovedFromSurrender: surrendered.reduce((s, r) => s + Math.max(0, Math.round(toNum(r.current_chips ?? r.chips ?? 0, 0))), 0),
    totalDoubleBagBonuses: roundCents(surrendered.reduce((s, r) => s + toNum(r.double_bag_bonus, 0), 0)),
    advancing,
    surrendered,
    multiBagPlayers,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. HAND-FOR-HAND SIMULTANEOUS MULTI-TABLE BUBBLE TIE-BREAKER (TDA RULE #17)
// ═══════════════════════════════════════════════════════════════════════════

export function resolveSimultaneousBubbleBusts(bustedPlayers = [], rawOpts) {
  const {
    payoutSlots = [],
    nextPaidPosition = 1,
    tieBreakMode = 'starting_stack',
  } = asObj(rawOpts);
  const players = asObjArray(bustedPlayers);
  if (players.length === 0) {
    return { count: 0, mode: tieBreakMode, placements: [], totalPoolDistributed: 0 };
  }

  const slots = Array.isArray(payoutSlots) ? payoutSlots.map((p) => Math.max(0, roundCents(p))) : [];
  const totalPool = roundCents(slots.reduce((s, v) => s + v, 0));
  const highestPos = Math.max(1, Math.round(toNum(nextPaidPosition, 1)));
  const comparePlayers = (a, b) => {
    const diff = toNum(b.pre_hand_chips, 0) - toNum(a.pre_hand_chips, 0);
    if (diff !== 0) return diff;
    return String(a.entry_id ?? a.id ?? '').localeCompare(String(b.entry_id ?? b.id ?? ''));
  };

  if (tieBreakMode === 'split_bubble') {
    const centsTotal = Math.round(totalPool * 100);
    const baseCents = Math.floor(centsTotal / players.length);
    let rem = centsTotal - baseCents * players.length;
    const sorted = [...players].sort(comparePlayers);
    const placements = sorted.map((p, idx) => {
      const shareCents = baseCents + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
      return {
        entry_id: p.entry_id || p.id,
        player_name: p.player_name || 'Player',
        table_number: p.table_number ?? null,
        pre_hand_chips: Math.round(toNum(p.pre_hand_chips, 0)),
        finish_position: highestPos + idx,
        payout_amount: shareCents / 100,
        rule_note: 'TDA Rule #17 Simultaneous Bubble Split',
      };
    });
    return { count: placements.length, mode: 'split_bubble', placements, totalPoolDistributed: totalPool };
  }

  // TDA Rule #17 default: rank by pre-hand starting stack (highest stack finishes highest).
  // Exact stack ties share the spanned payout positions evenly.
  const sorted = [...players].sort(comparePlayers);
  const placements = [];
  let cursor = 0;
  while (cursor < sorted.length) {
    const stack = Math.round(toNum(sorted[cursor].pre_hand_chips, 0));
    let end = cursor + 1;
    while (end < sorted.length && Math.round(toNum(sorted[end].pre_hand_chips, 0)) === stack) {
      end += 1;
    }
    const tiedGroup = sorted.slice(cursor, end);
    const groupPool = roundCents(slots.slice(cursor, end).reduce((s, v) => s + v, 0));
    const centsTotal = Math.round(groupPool * 100);
    const baseCents = Math.floor(centsTotal / tiedGroup.length);
    let rem = centsTotal - baseCents * tiedGroup.length;
    for (let i = 0; i < tiedGroup.length; i += 1) {
      const p = tiedGroup[i];
      const shareCents = baseCents + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
      placements.push({
        entry_id: p.entry_id || p.id,
        player_name: p.player_name || 'Player',
        table_number: p.table_number ?? null,
        pre_hand_chips: stack,
        finish_position: highestPos + cursor + i,
        payout_amount: shareCents / 100,
        rule_note: tiedGroup.length > 1
          ? 'TDA Rule #17 Tied Pre-Hand Stack Split'
          : 'TDA Rule #17 Ranked By Pre-Hand Starting Stack',
      });
    }
    cursor = end;
  }

  return {
    count: placements.length,
    mode: 'starting_stack',
    placements,
    totalPoolDistributed: roundCents(placements.reduce((s, p) => s + p.payout_amount, 0)),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. MYSTERY BOUNTY LIVE VAULT, EXPECTED VALUE & ACTIVATION GATE
// ═══════════════════════════════════════════════════════════════════════════

export function summarizeMysteryBountyVault(tiers = [], drawnHistory = [], rawOpts) {
  const {
    activationMode = 'itm',
    activationLevel = 0,
    currentLevel = 1,
    isItm = false,
    currentDay = 1,
  } = asObj(rawOpts);
  const list = asObjArray(tiers);
  const normalizedTiers = list.map((t, idx) => {
    const amount = Math.max(0, roundCents(t?.amount ?? t?.value ?? 0));
    const total = Math.max(0, Math.round(toNum(t?.count ?? t?.total ?? 0, 0)));
    const drawn = Math.max(0, Math.min(total, Math.round(toNum(t?.drawn ?? t?.claimed ?? 0, 0))));
    const remaining = Math.max(0, total - drawn);
    return {
      index: idx,
      label: t?.label || `$${amount.toLocaleString()}`,
      amount,
      total,
      drawn,
      remaining,
      remaining_value: roundCents(amount * remaining),
    };
  }).sort((a, b) => b.amount - a.amount);

  const totalEnvelopes = normalizedTiers.reduce((s, t) => s + t.total, 0);
  const totalDrawn = normalizedTiers.reduce((s, t) => s + t.drawn, 0);
  const totalRemainingEnvelopes = normalizedTiers.reduce((s, t) => s + t.remaining, 0);
  const remainingPoolValue = roundCents(normalizedTiers.reduce((s, t) => s + t.remaining_value, 0));
  const livePullEv = totalRemainingEnvelopes > 0 ? roundCents(remainingPoolValue / totalRemainingEnvelopes) : 0;
  const topRemainingBounty = normalizedTiers.find((t) => t.remaining > 0)?.amount || 0;

  const mode = String(activationMode || 'itm').toLowerCase();
  let isActivated = true;
  let activationLabel = 'Mystery Bounties Active';
  if (mode === 'itm') {
    isActivated = Boolean(isItm);
    activationLabel = isActivated ? 'Active (In The Money)' : 'Locked Until In The Money (ITM)';
  } else if (mode === 'day2') {
    isActivated = toNum(currentDay, 1) >= 2;
    activationLabel = isActivated ? 'Active (Day 2+)' : 'Locked Until Day 2 Start';
  } else if (mode === 'level') {
    const targetLvl = Math.max(1, Math.round(toNum(activationLevel, 1)));
    isActivated = toNum(currentLevel, 1) >= targetLvl;
    activationLabel = isActivated ? `Active (Level ${targetLvl}+)` : `Locked Until Level ${targetLvl}`;
  } else {
    isActivated = true;
    activationLabel = 'Active From Level 1';
  }

  return {
    tiers: normalizedTiers,
    totalEnvelopes,
    totalDrawn,
    totalRemainingEnvelopes,
    remainingPoolValue,
    livePullEv,
    topRemainingBounty,
    drawnCountFromHistory: Array.isArray(drawnHistory) ? drawnHistory.length : totalDrawn,
    activationMode: mode,
    isActivated,
    activationLabel,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. PRE-LAUNCH FINANCIAL PRO-FORMA & OVERLAY SENSITIVITY SIMULATOR
// ═══════════════════════════════════════════════════════════════════════════

export function computeFinancialProForma(rawOpts) {
  const {
    buyinAmount = 0,
    buyinFee = 0,
    staffFee = 0,
    bountyAmount = 0,
    guarantee = 0,
    expectedEntries = 50,
    dealerHourlyRate = 28,
    tablesCount = 6,
    estimatedHours = 7,
    tableMax = 9,
  } = asObj(rawOpts);
  const buyin = Math.max(0, roundCents(buyinAmount));
  const fee = Math.max(0, roundCents(buyinFee));
  const staff = Math.max(0, roundCents(staffFee));
  const bounty = Math.max(0, roundCents(bountyAmount));
  const gtd = Math.max(0, roundCents(guarantee));
  const entries = Math.max(0, Math.round(toNum(expectedEntries, 0)));
  const totalCostPerEntry = roundCents(buyin + fee + staff);
  const prizePerEntry = roundCents(buyin); // buyin includes bounty portion in standard poker accounting
  const hours = Math.max(0.5, toNum(estimatedHours, 6));
  const rate = Math.max(0, toNum(dealerHourlyRate, 0));
  const maxTables = Math.max(0, Math.round(toNum(tablesCount, 0)));
  const seatsPerTable = Math.max(2, Math.round(toNum(tableMax, 9)));

  const runScenario = (nEntries, label) => {
    const count = Math.max(0, Math.round(nEntries));
    const peakTables = Math.max(1, maxTables > 0 ? Math.min(maxTables, Math.ceil(count / seatsPerTable)) : Math.ceil(count / seatsPerTable));
    // Average active tables across a tournament is ~55% of peak tables due to eliminations
    const avgTables = Math.max(1, peakTables * 0.55);
    const grossCollected = roundCents(count * totalCostPerEntry);
    const collectedPrizePool = roundCents(count * prizePerEntry);
    const overlayAmount = Math.max(0, roundCents(gtd - collectedPrizePool));
    const houseFeeRevenue = roundCents(count * fee);
    const staffTokePool = roundCents(count * staff);
    const bountyPool = roundCents(count * bounty);
    const dealerLaborCost = roundCents(avgTables * hours * rate);
    const projectedNetHouseProfit = roundCents(houseFeeRevenue - overlayAmount - dealerLaborCost);
    return {
      label,
      entries: count,
      grossCollected,
      collectedPrizePool,
      bountyPool,
      overlayAmount,
      houseFeeRevenue,
      staffTokePool,
      dealerLaborCost,
      projectedNetHouseProfit,
    };
  };

  const base = runScenario(entries, 'Target (100%)');
  const breakEvenForGuarantee = prizePerEntry > 0 && gtd > 0 ? Math.ceil(gtd / prizePerEntry) : 0;
  const effectiveRakePct = totalCostPerEntry > 0
    ? Math.round(((fee + staff) / totalCostPerEntry) * 1000) / 10
    : 0;

  return {
    totalCostPerEntry,
    effectiveRakePct,
    breakEvenForGuarantee,
    base,
    sensitivity: [
      runScenario(Math.round(entries * 0.6), '60% Turnout'),
      runScenario(Math.round(entries * 0.8), '80% Turnout'),
      base,
      runScenario(Math.round(entries * 1.2), '120% Turnout'),
    ],
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. FINAL TABLE BLIND ROLLBACK & HEADS-UP LEVEL HALVING EVALUATOR
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateFinalTableStructureAdjustment(rawOpts) {
  const {
    playersRemaining = 0,
    totalChipsInPlay = 0,
    blindStructure = [],
    currentLevelIndex = 0,
    ftMinAvgBb = 25,
    ftTargetAvgBb = 30,
    headsUpHalveMinutes = true,
    tableMax = 9,
  } = asObj(rawOpts);
  const players = Math.max(0, Math.round(toNum(playersRemaining, 0)));
  const totalChips = Math.max(0, toNum(totalChipsInPlay, 0));
  const levels = asObjArray(blindStructure);
  const minAvgBb = Math.max(0, toNum(ftMinAvgBb, 25));
  const targetAvgBb = Math.max(0, toNum(ftTargetAvgBb, 30));
  const idx = Math.max(0, Math.min(levels.length - 1, Math.round(toNum(currentLevelIndex, 0))));
  const currentRow = levels[idx] || null;
  const currentBb = Math.max(0, toNum(currentRow?.big_blind, 0));
  const avgStack = players > 0 ? totalChips / players : 0;
  const currentAvgBb = currentBb > 0 ? Math.round((avgStack / currentBb) * 10) / 10 : 0;

  const isFinalTable = players > 0 && players <= Math.max(2, toNum(tableMax, 9));
  const isHeadsUp = players === 2;
  let rollbackRecommended = false;
  let recommendedLevelIndex = idx;
  let recommendedLevelNumber = null;
  let projectedAvgBb = currentAvgBb;

  if (isFinalTable && minAvgBb > 0 && currentAvgBb > 0 && currentAvgBb < minAvgBb) {
    // Walk backward to the highest level whose avg BB >= targetAvgBb
    let playNum = 0;
    const playLevels = levels.map((row, i) => {
      if (!row?.is_break) playNum += 1;
      return { row, i, playNum: row?.is_break ? null : playNum };
    });
    for (let j = idx - 1; j >= 0; j -= 1) {
      const candidate = playLevels[j];
      if (!candidate || candidate.row?.is_break) continue;
      const bb = toNum(candidate.row?.big_blind, 0);
      if (bb <= 0) continue;
      const candAvgBb = Math.round((avgStack / bb) * 10) / 10;
      recommendedLevelIndex = j;
      recommendedLevelNumber = candidate.playNum;
      projectedAvgBb = candAvgBb;
      rollbackRecommended = true;
      if (candAvgBb >= targetAvgBb) break;
    }
  }

  const currentDuration = Math.max(1, Math.round(toNum(currentRow?.duration, 20)));
  const headsUpRecommendedMinutes = isHeadsUp && headsUpHalveMinutes && currentDuration > 10
    ? Math.max(5, Math.round(currentDuration / 2))
    : null;

  return {
    isFinalTable,
    isHeadsUp,
    currentAvgBb,
    rollbackRecommended,
    recommendedLevelIndex,
    recommendedLevelNumber,
    projectedAvgBb,
    headsUpHalvingRecommended: Boolean(headsUpRecommendedMinutes),
    headsUpRecommendedMinutes,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. LIVE LATE-REG STARTING STACK BB & EXACT WALL-CLOCK CUTOFF
// ═══════════════════════════════════════════════════════════════════════════

export function computeLiveLateRegMetrics(rawOpts) {
  const {
    startingChips = 0,
    currentBigBlind = 0,
    blindStructure = [],
    currentLevelIndex = 0,
    secondsRemainingInLevel = 0,
    lateRegLevels = 0,
    nowMs = Date.now(),
    lowStackBbThreshold = 10,
  } = asObj(rawOpts);
  const startStack = Math.max(0, toNum(startingChips, 0));
  const levels = asObjArray(blindStructure);
  const idx = Math.max(0, Math.round(toNum(currentLevelIndex, 0)));
  const activeBb = toNum(currentBigBlind, 0) > 0
    ? toNum(currentBigBlind, 0)
    : toNum(levels[idx]?.big_blind, 0);
  const startingStackBb = activeBb > 0 ? Math.round((startStack / activeBb) * 10) / 10 : 0;
  const maxLateReg = Math.max(0, Math.round(toNum(lateRegLevels, 0)));

  let currentPlayLevel = 0;
  for (let i = 0; i <= Math.min(idx, levels.length - 1); i += 1) {
    if (!levels[i]?.is_break) currentPlayLevel += 1;
  }

  const isLateRegOpen = maxLateReg > 0 && currentPlayLevel <= maxLateReg;
  let secondsUntilLateRegClose = 0;
  if (isLateRegOpen) {
    secondsUntilLateRegClose = Math.max(0, Math.round(toNum(secondsRemainingInLevel, 0)));
    let playCount = currentPlayLevel;
    for (let i = idx + 1; i < levels.length; i += 1) {
      const row = levels[i];
      const durSec = Math.max(0, Math.round(toNum(row?.duration, 0) * 60));
      if (row?.is_break) {
        // Include breaks immediately following the last late-reg level (standard casino rule: closes at end of break)
        if (playCount <= maxLateReg) secondsUntilLateRegClose += durSec;
        if (playCount >= maxLateReg) break;
      } else {
        playCount += 1;
        if (playCount > maxLateReg) break;
        secondsUntilLateRegClose += durSec;
      }
    }
  }

  const closeMs = toNum(nowMs, Date.now()) + secondsUntilLateRegClose * 1000;
  return {
    startingStackBb,
    currentBigBlind: activeBb,
    currentPlayLevel,
    lateRegLevels: maxLateReg,
    isLateRegOpen,
    isLowStackWarning: isLateRegOpen && startingStackBb > 0 && startingStackBb < Math.max(1, toNum(lowStackBbThreshold, 10)),
    secondsUntilLateRegClose,
    estimatedLateRegCloseIso: isLateRegOpen ? safeIsoDate(closeMs) : null,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. PROJECTED TOURNAMENT FINISH TIME ("ESTIMATED END CLOCK")
// ═══════════════════════════════════════════════════════════════════════════

export function estimateTournamentFinishTime(rawOpts) {
  const {
    totalChipsInPlay = 0,
    blindStructure = [],
    currentLevelIndex = 0,
    secondsRemainingInLevel = 0,
    nowMs = Date.now(),
    finishTotalBbThreshold = 30,
  } = asObj(rawOpts);
  const totalChips = Math.max(0, toNum(totalChipsInPlay, 0));
  const levels = asObjArray(blindStructure);
  const bbThreshold = Math.max(1, toNum(finishTotalBbThreshold, 30));
  if (totalChips <= 0 || levels.length === 0) {
    return {
      estimatedMinutesRemaining: null,
      estimatedFinishIso: null,
      projectedEndLevel: null,
      totalBbNow: 0,
    };
  }

  const idx = Math.max(0, Math.min(levels.length - 1, Math.round(toNum(currentLevelIndex, 0))));
  const firstBb = Math.max(1, toNum(levels[idx]?.big_blind || levels.find((l) => !l?.is_break)?.big_blind, 1));
  const totalBbNow = Math.round((totalChips / firstBb) * 10) / 10;

  let secondsTotal = Math.max(0, Math.round(toNum(secondsRemainingInLevel, 0)));
  let playLevelNum = 0;
  for (let i = 0; i <= idx; i += 1) {
    if (!levels[i]?.is_break) playLevelNum += 1;
  }

  if (totalBbNow <= bbThreshold) {
    const mins = Math.max(5, Math.round(secondsTotal / 60));
    return {
      estimatedMinutesRemaining: mins,
      estimatedFinishIso: safeIsoDate(toNum(nowMs, Date.now()) + mins * 60 * 1000),
      projectedEndLevel: playLevelNum,
      totalBbNow,
    };
  }

  let lastBb = firstBb;
  let lastDuration = Math.max(5, toNum(levels[idx]?.duration, 20));
  for (let i = idx + 1; i < levels.length; i += 1) {
    const row = levels[i];
    const durMin = Math.max(1, toNum(row?.duration, lastDuration));
    secondsTotal += durMin * 60;
    if (!row?.is_break) {
      playLevelNum += 1;
      lastDuration = durMin;
      const bb = toNum(row?.big_blind, lastBb);
      if (bb > 0) lastBb = bb;
      if (totalChips / lastBb <= bbThreshold) {
        const mins = Math.round(secondsTotal / 60);
        return {
          estimatedMinutesRemaining: mins,
          estimatedFinishIso: safeIsoDate(toNum(nowMs, Date.now()) + secondsTotal * 1000),
          projectedEndLevel: playLevelNum,
          totalBbNow,
        };
      }
    }
  }

  // Extrapolate geometrically (1.35x BB per level) if totalChips exceeds last configured level
  let guard = 0;
  while (totalChips / lastBb > bbThreshold && guard < 30) {
    guard += 1;
    playLevelNum += 1;
    lastBb = Math.max(lastBb + 1, Math.round(lastBb * 1.35));
    secondsTotal += lastDuration * 60;
  }

  const mins = Math.round(secondsTotal / 60);
  return {
    estimatedMinutesRemaining: mins,
    estimatedFinishIso: safeIsoDate(toNum(nowMs, Date.now()) + secondsTotal * 1000),
    projectedEndLevel: playLevelNum,
    totalBbNow,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. TDA RULE #24 COLOR-UP RACE-OFF ASSISTANT
// ═══════════════════════════════════════════════════════════════════════════

export function computeColorUpRaceOff(seatChips = [], rawOpts) {
  const { fromDenom = 25, toDenom = 100 } = asObj(rawOpts);
  const fromD = Math.max(1, Math.round(toNum(fromDenom, 25)));
  const toD = Math.max(fromD + 1, Math.round(toNum(toDenom, 100)));
  const ratio = toD / fromD;
  const seats = asObjArray(seatChips);

  let totalSmallChips = 0;
  let totalGuaranteedNew = 0;
  let totalProtectedMinOne = 0;
  let totalOddCards = 0;

  const breakdown = seats.map((s) => {
    const count = Math.max(0, Math.round(toNum(s?.small_chips_count ?? s?.count ?? 0, 0)));
    const hasLarger = Boolean(s?.has_larger_chips ?? true);
    const totalVal = count * fromD;
    const guaranteed = Math.floor(totalVal / toD);
    const oddChips = count - Math.round(guaranteed * ratio);
    // TDA Rule #24: A player cannot be eliminated by a chip race.
    const protectedMinOne = guaranteed === 0 && oddChips > 0 && !hasLarger;
    const raceCards = protectedMinOne ? 0 : oddChips;

    totalSmallChips += count;
    totalGuaranteedNew += guaranteed;
    if (protectedMinOne) totalProtectedMinOne += 1;
    totalOddCards += raceCards;

    return {
      seat_number: s?.seat_number ?? null,
      player_name: s?.player_name || `Seat ${s?.seat_number ?? '?'}`,
      small_chips_count: count,
      guaranteed_new_chips: guaranteed + (protectedMinOne ? 1 : 0),
      protected_by_tda_24: protectedMinOne,
      race_off_cards: raceCards,
    };
  });

  const totalSmallValue = totalSmallChips * fromD;
  const totalNewChipsToIssue = Math.max(
    totalGuaranteedNew + totalProtectedMinOne,
    Math.ceil(totalSmallValue / toD)
  );
  const raceOffPoolChips = Math.max(0, totalNewChipsToIssue - totalGuaranteedNew - totalProtectedMinOne);

  return {
    fromDenom: fromD,
    toDenom: toD,
    totalSmallChips,
    totalSmallValue,
    totalNewChipsToIssue,
    totalGuaranteedNew,
    totalProtectedMinOne,
    raceOffPoolChips,
    totalOddCards,
    seats: breakdown,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 10. DYNAMIC WSOP / GPI / CARDPLAYER POY POINTS ENGINE
// ═══════════════════════════════════════════════════════════════════════════

export function calculateDynamicPoyPoints(rawOpts) {
  const {
    finishPosition = 1,
    totalEntries = 50,
    buyinAmount = 200,
    formula = 'wsop_gpi',
    customTable = null,
  } = asObj(rawOpts);
  const pos = Math.max(1, Math.round(toNum(finishPosition, 1)));
  const entries = Math.max(1, Math.round(toNum(totalEntries, 1)));
  const buyin = Math.max(1, toNum(buyinAmount, 100));
  const mode = String(formula || 'wsop_gpi').toLowerCase();

  if (mode === 'fixed_rank' && Array.isArray(customTable)) {
    const match = customTable.find((r) => Number(r?.position) === pos);
    return match ? toNum(match.points, 0) : 0;
  }

  if (mode === 'cardplayer') {
    const buyinFactor = buyin >= 1000 ? 1.5 : buyin >= 400 ? 1.2 : 1.0;
    const raw = (Math.sqrt(entries) * 35 * buyinFactor) / Math.pow(pos, 0.7);
    return Math.round(raw * 10) / 10;
  }

  // Default: WSOP / GPI-inspired log(buyin) * sqrt(entries) / sqrt(position)
  const buyinWeight = Math.log10(Math.max(50, buyin));
  const fieldWeight = Math.sqrt(entries);
  const raw = (fieldWeight * buyinWeight * 25) / Math.sqrt(pos);
  return Math.round(raw * 10) / 10;
}

// ═══════════════════════════════════════════════════════════════════════════
// 11. CSV / TSV / EXCEL-PASTE / JSON BLIND STRUCTURE IMPORTER
// ═══════════════════════════════════════════════════════════════════════════

export function parseImportedBlindStructure(rawInput, rawOpts) {
  const { defaultDuration = 20 } = asObj(rawOpts);
  const defDur = Math.max(1, Math.round(toNum(defaultDuration, 20)));
  const warnings = [];
  if (rawInput == null || String(rawInput).trim() === '') {
    return { ok: false, levels: [], warnings: ['Input Is Empty.'] };
  }

  const trimmed = String(rawInput).trim();
  // Try JSON first
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const rawArr = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.blind_structure) ? parsed.blind_structure : parsed?.levels);
      const arr = asObjArray(rawArr);
      if (arr.length > 0) {
        const levels = arr.map((row, idx) => {
          if (row.is_break) {
            return {
              is_break: true,
              duration: Math.max(1, Math.round(toNum(row.duration, 15))),
              label: String(row.label || 'Break'),
              ...(row.color_up ? { color_up: String(row.color_up) } : {}),
              ...(row.is_dinner_break ? { is_dinner_break: true } : {}),
            };
          }
          const bb = Math.max(1, Math.round(toNum(row.big_blind ?? row.bb, 200)));
          const sb = Math.max(1, Math.round(toNum(row.small_blind ?? row.sb, Math.round(bb / 2))));
          const ante = Math.max(0, Math.round(toNum(row.ante ?? row.bba, 0)));
          return {
            level: Math.round(toNum(row.level, idx + 1)),
            small_blind: sb,
            big_blind: bb,
            ante,
            duration: Math.max(1, Math.round(toNum(row.duration ?? row.minutes, defDur))),
          };
        });
        return { ok: levels.length > 0, levels, warnings };
      }
    } catch {
      warnings.push('Could Not Parse JSON; Attempting Tabular CSV/TSV Parse.');
    }
  }

  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const levels = [];
  let levelNum = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(lvl|level|sb|small[\s_]?blind|blinds)\b/i.test(line)) continue; // skip header row

    if (/\b(break|dinner|color[\s-]?up|bag\s*&\s*tag)\b/i.test(line)) {
      const durMatch = line.match(/(\d+)\s*(?:min|m\b)?/i);
      const dur = durMatch ? Math.max(5, Math.min(180, Number(durMatch[1]))) : 15;
      levels.push({
        is_break: true,
        duration: dur,
        label: /dinner/i.test(line) ? 'Dinner Break' : 'Break',
        ...(/dinner/i.test(line) ? { is_dinner_break: true } : {}),
      });
      continue;
    }

    // Split by tab, comma, or pipe; also support "100/200 (200) 20m" shorthand
    const slashMatch = line.match(/(\d[\d,]*)\s*\/\s*(\d[\d,]*)(?:\s*\(?(\d[\d,]*)\)?)?(?:\s+(\d+)\s*m?)?/);
    const cols = line.split(/[\t,|]+/).map((c) => c.trim()).filter(Boolean);

    let sb = 0;
    let bb = 0;
    let ante = 0;
    let duration = defDur;

    if (cols.length >= 3 && !cols[0].includes('/')) {
      const nums = cols.map((c) => Number(c.replace(/[^0-9.]/g, '')));
      if (cols.length >= 5 && Number.isFinite(nums[0]) && nums[0] <= 100 && nums[1] > 0 && nums[2] >= nums[1]) {
        // Level, SB, BB, Ante, Duration
        sb = Math.round(nums[1]);
        bb = Math.round(nums[2]);
        ante = Number.isFinite(nums[3]) ? Math.round(nums[3]) : 0;
        duration = Number.isFinite(nums[4]) && nums[4] > 0 ? Math.round(nums[4]) : defDur;
      } else if (nums[0] > 0 && nums[1] >= nums[0]) {
        // SB, BB, Ante [, Duration]
        sb = Math.round(nums[0]);
        bb = Math.round(nums[1]);
        ante = Number.isFinite(nums[2]) ? Math.round(nums[2]) : 0;
        duration = Number.isFinite(nums[3]) && nums[3] > 0 ? Math.round(nums[3]) : defDur;
      }
    } else if (slashMatch) {
      sb = Math.round(Number(slashMatch[1].replace(/,/g, '')));
      bb = Math.round(Number(slashMatch[2].replace(/,/g, '')));
      ante = slashMatch[3] ? Math.round(Number(slashMatch[3].replace(/,/g, ''))) : 0;
      duration = slashMatch[4] ? Math.round(Number(slashMatch[4])) : defDur;
    }

    if (sb > 0 && bb >= sb) {
      levelNum += 1;
      levels.push({
        level: levelNum,
        small_blind: sb,
        big_blind: bb,
        ante: Math.max(0, ante),
        duration: Math.max(1, duration),
      });
    } else {
      warnings.push(`Skipped Unrecognized Line ${i + 1}: "${line.slice(0, 60)}"`);
    }
  }

  return { ok: levels.length > 0, levels, warnings };
}

// ═══════════════════════════════════════════════════════════════════════════
// 12. KEEP-APART ANTI-COLLUSION SEATING CONSTRAINT PLANNER
// ═══════════════════════════════════════════════════════════════════════════

export function buildKeepApartAvoidancePlan(playerIdentity, candidateTables = [], keepApartGroups = []) {
  const id = String(playerIdentity || '').trim().toLowerCase();
  const tables = asObjArray(candidateTables);
  const groups = Array.isArray(keepApartGroups) ? keepApartGroups.filter(Boolean) : [];

  const avoidSet = new Set();
  for (const g of groups) {
    const members = (Array.isArray(g) ? g : (Array.isArray(g?.members) ? g.members : []))
      .map((m) => String(m || '').trim().toLowerCase())
      .filter(Boolean);
    if (id && members.includes(id)) {
      for (const m of members) {
        if (m !== id) avoidSet.add(m);
      }
    }
  }

  const scored = tables.map((t) => {
    const seatedIds = (Array.isArray(t.players) ? t.players : [])
      .filter((p) => p != null)
      .map((p) => String(p?.player_id || p?.player_name || p || '').trim().toLowerCase());
    const conflicts = seatedIds.filter((s) => avoidSet.has(s));
    return {
      table_number: t.table_number ?? null,
      player_count: toNum(t.player_count ?? seatedIds.length, 0),
      conflict_count: conflicts.length,
      conflicts,
    };
  }).sort((a, b) => {
    if (a.conflict_count !== b.conflict_count) return a.conflict_count - b.conflict_count;
    if (a.player_count !== b.player_count) return a.player_count - b.player_count;
    return toNum(a.table_number, 0) - toNum(b.table_number, 0);
  });

  const best = scored[0] || null;
  return {
    preferredTable: best ? best.table_number : null,
    avoidedConflicts: best ? best.conflict_count === 0 && scored.some((s) => s.conflict_count > 0) : false,
    remainingConflicts: best ? best.conflicts : [],
    tdaReason: best && best.conflict_count === 0 && scored.some((s) => s.conflict_count > 0)
      ? 'Keep-Apart Seating Constraint Applied (TDA Floor Discretion)'
      : 'Standard Balanced Table Assignment (TDA Rule #11)',
    rankedTables: scored,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 13. REAL-TIME FLOOR-VS-CAGE EXCEPTION RADAR
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateFloorCageExceptions(rawOpts) {
  const {
    entries = [],
    nowMs = Date.now(),
    unseatedThresholdMinutes = 5,
  } = asObj(rawOpts);
  const rows = asObjArray(entries);
  const cutoffMs = Math.max(1, toNum(unseatedThresholdMinutes, 5)) * 60 * 1000;

  const unseatedPaid = [];
  const unpaidItm = [];
  const zeroChipActive = [];

  for (const e of rows) {
    const st = String(e.status || '').toLowerCase();
    const createdMs = e.created_at ? new Date(e.created_at).getTime() : NaN;
    if ((st === 'registered' || st === 'paid') && e.table_number == null) {
      const waitMs = Number.isFinite(createdMs) ? Math.max(0, toNum(nowMs, Date.now()) - createdMs) : 0;
      if (waitMs >= cutoffMs) {
        unseatedPaid.push({
          entry_id: e.id,
          player_name: e.player_name || 'Player',
          minutes_waiting: Math.round(waitMs / 60000),
        });
      }
    }
    if ((st === 'eliminated' || st === 'busted') && toNum(e.payout_amount, 0) > 0 && !e.payout_paid) {
      unpaidItm.push({
        entry_id: e.id,
        player_name: e.player_name || 'Player',
        finish_position: e.finish_position ?? null,
        payout_amount: roundCents(e.payout_amount),
      });
    }
    if ((st === 'active' || st === 'seated') && e.table_number != null && toNum(e.current_chips, 0) <= 0) {
      zeroChipActive.push({
        entry_id: e.id,
        player_name: e.player_name || 'Player',
        table_number: e.table_number,
        seat_number: e.seat_number ?? null,
      });
    }
  }

  const totalCount = unseatedPaid.length + unpaidItm.length + zeroChipActive.length;
  return {
    healthy: totalCount === 0,
    totalCount,
    unseatedPaid,
    unpaidItm,
    zeroChipActive,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 14. QUICKBOOKS / XERO ACCOUNTING GL JOURNAL CSV BUILDER
// ═══════════════════════════════════════════════════════════════════════════

export function buildAccountingGlJournalCsv(rawTournament, rawReconciliation) {
  const tournament = asObj(rawTournament);
  const reconciliation = asObj(rawReconciliation);
  const dateStr = String(tournament?.completed_at || tournament?.scheduled_start || new Date().toISOString()).slice(0, 10);
  const name = tournament?.name || 'Tournament Event';
  const refNo = `TOURN-${String(tournament?.id || 'EVT').slice(0, 8).toUpperCase()}`;

  const collectedPrize = Math.max(0, roundCents(reconciliation?.prize_pool_collected ?? tournament?.prize_pool ?? 0));
  const houseFees = Math.max(0, roundCents(reconciliation?.house_fees_collected ?? 0));
  const dealerTokes = Math.max(0, roundCents(reconciliation?.dealer_bonus_toke_pool ?? reconciliation?.staff_fees_collected ?? 0));
  const overlayExpense = Math.max(0, roundCents(reconciliation?.overlay_amount ?? 0));
  const totalCashIn = roundCents(collectedPrize + houseFees + dealerTokes);
  const totalPrizeLiability = roundCents(collectedPrize + overlayExpense);

  const journalRows = [
    { account: '1010 - Cage Cash & Clearing', debit: totalCashIn, credit: 0, memo: `${name} Total Entry & Add-On Receipts` },
    ...(overlayExpense > 0
      ? [{ account: '5210 - Tournament Guarantee Overlay Expense', debit: overlayExpense, credit: 0, memo: `${name} House Guarantee Overlay` }]
      : []),
    { account: '2100 - Tournament Prize Pool Liability', debit: 0, credit: totalPrizeLiability, memo: `${name} Player Payout Pool` },
    ...(houseFees > 0
      ? [{ account: '4100 - Tournament Admin & House Fee Revenue', debit: 0, credit: houseFees, memo: `${name} House Entry Fees` }]
      : []),
    ...(dealerTokes > 0
      ? [{ account: '2250 - Staff & Dealer Toke Pool Liability', debit: 0, credit: dealerTokes, memo: `${name} Dealer Add-On / Staff Pool` }]
      : []),
  ];

  const header = ['Date', 'JournalRef', 'Account', 'Debit', 'Credit', 'Memo'].map(csvSafeCell).join(',');
  const body = journalRows.map((r) => [
    dateStr,
    refNo,
    r.account,
    r.debit > 0 ? r.debit.toFixed(2) : '',
    r.credit > 0 ? r.credit.toFixed(2) : '',
    r.memo,
  ].map(csvSafeCell).join(','));

  const totalDebit = roundCents(journalRows.reduce((s, r) => s + r.debit, 0));
  const totalCredit = roundCents(journalRows.reduce((s, r) => s + r.credit, 0));

  return {
    balanced: Math.abs(totalDebit - totalCredit) < 0.01,
    totalDebit,
    totalCredit,
    rowCount: journalRows.length,
    csv: [header, ...body].join('\n'),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 15. PRESET TOURNAMENT FLOOR PA ANNOUNCEMENT DECK
// ═══════════════════════════════════════════════════════════════════════════

export const PRESET_FLOOR_ANNOUNCEMENTS = [
  { id: 'shuffle_up', label: 'Shuffle Up & Deal', type: 'announcement', message: 'Players, Please Take Your Seats. Dealers, Shuffle Up And Deal!' },
  { id: 'late_reg_15m', label: '15-Min Late Reg Last Call', type: 'warning', message: 'Last Call For Late Registration And Re-Entries: 15 Minutes Remaining!' },
  { id: 'late_reg_closed', label: 'Registration Closed', type: 'info', message: 'Late registration and re-entries are now closed. Official prize pool and payouts will post shortly.' },
  { id: 'hand_for_hand', label: 'Hand-For-Hand In Effect', type: 'warning', message: 'We are now Hand-For-Hand on the money bubble. Dealers, hold after each hand until instructed.' },
  { id: 'mystery_bounty_live', label: 'Mystery Bounties Live', type: 'announcement', message: 'Mystery Bounties are now LIVE! Bring your knockout bounty chips to the Mystery Vault stage on break.' },
  { id: 'final_table_redraw', label: 'Final Table Redraw', type: 'announcement', message: 'Congratulations Final Table! Please rack your chips and await your official Final Table seat draw.' },
  { id: 'bag_and_tag', label: 'Bag & Tag Procedure', type: 'info', message: 'End of Day play is complete. Count your chips, verify with the dealer, and seal your official chip bag.' },
  { id: 'break_5m', label: 'Break Ending In 5 Min', type: 'info', message: 'Five Minutes Remaining In Break. Please Return To Your Assigned Table Promptly.' },
];
