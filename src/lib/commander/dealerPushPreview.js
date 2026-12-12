/**
 * Pre-Push Dealer Certification & Break-Fairness Preview Helpers
 *
 * Pure deterministic engine (zero I/O, zero Node built-ins) usable on both
 * client and server:
 *  - `computeDealerWorkload(rotations, dealers, now)`
 *  - `evaluatePushStringCertifications(stringSlots, onDeckDealer, tableGameMap, dealersById)`
 *  - `buildCertifiedPushAdjustment(mismatches, stringSlots, availableDealers, tableGameMap, dealersById)`
 */

const BREAK_GAP_MS = 10 * 60 * 1000;
const OVERDUE_CONSECUTIVE_DOWNS = 4;
const OVERDUE_MINUTES_SINCE_BREAK = 120;

const GAME_DISPLAY_LABELS = {
  nlh: 'NLH',
  nlhe: 'NLH',
  plo: 'PLO',
  plo4: 'PLO',
  plo5: 'PLO5',
  plo6: 'PLO6',
  plo8: 'PLO8',
  o8: 'O8',
  bigo: 'Big O',
  big_o: 'Big O',
  omaha: 'PLO',
  mixed: 'Mixed',
  horse: 'HORSE',
  stud: 'Stud',
  razz: 'Razz',
  limit: 'Limit',
  lhe: 'Limit',
  flhe: 'Limit',
};

export function normalizeDealerGameFamily(gameType) {
  const raw = String(gameType || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'nlh' || raw === 'nlhe' || raw.includes('no limit') || raw.includes('hold')) {
    if (raw.includes('limit') && !raw.includes('no limit')) return 'limit';
    return 'nlh';
  }
  if (raw.startsWith('plo') || raw === 'o8' || raw === 'omaha' || raw === 'bigo' || raw === 'big_o' || raw.includes('omaha')) {
    return 'plo';
  }
  if (raw.includes('mix') || raw === 'horse' || raw === '8game' || raw === '8-game') return 'mixed';
  if (raw.includes('stud') || raw === 'razz') return 'stud';
  if (raw === 'limit' || raw === 'lhe' || raw === 'flhe') return 'limit';
  return raw;
}

export function formatDealerGameLabel(gameType) {
  const raw = String(gameType || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (GAME_DISPLAY_LABELS[lower]) return GAME_DISPLAY_LABELS[lower];
  return raw.toUpperCase();
}

function formatCertifiedGamesList(certs) {
  if (!Array.isArray(certs) || certs.length === 0) return '';
  const labels = [];
  const seen = new Set();
  for (const c of certs) {
    const label = formatDealerGameLabel(c);
    if (label && !seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels.join(', ');
}

/**
 * Matches existing `dealer-rotation.js` and `pages/api/dealers/swap.js` semantics:
 * empty or unset `certified_games` is treated as unrestricted / unconfigured.
 */
export function isDealerCertifiedForGame(dealer, gameType) {
  const family = normalizeDealerGameFamily(gameType);
  if (!family) return true;
  const certs = Array.isArray(dealer?.certified_games) ? dealer.certified_games : [];
  if (certs.length === 0) return true;
  const normalized = new Set(certs.map(normalizeDealerGameFamily));
  return normalized.has(family);
}

function parseEpochMs(value) {
  if (value instanceof Date) {
    const ts = value.getTime();
    return Number.isFinite(ts) ? ts : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const ts = Date.parse(value);
    return Number.isFinite(ts) ? ts : null;
  }
  return null;
}

function resolveDealerLookup(dealersById) {
  const map = new Map();
  if (!dealersById) return map;
  if (dealersById instanceof Map) {
    for (const [k, v] of dealersById.entries()) {
      if (v) map.set(String(k), v);
    }
    return map;
  }
  if (Array.isArray(dealersById)) {
    for (const d of dealersById) {
      if (d && d.id != null) map.set(String(d.id), d);
    }
    return map;
  }
  if (typeof dealersById === 'object') {
    for (const [k, v] of Object.entries(dealersById)) {
      if (v) map.set(String(k), v);
    }
  }
  return map;
}

function resolveTableGameType(slot, tableGameMap) {
  if (!slot) return '';
  const readMap = (key) => {
    if (key == null || !tableGameMap) return null;
    if (tableGameMap instanceof Map) return tableGameMap.get(String(key)) ?? tableGameMap.get(key) ?? null;
    if (typeof tableGameMap === 'object') return tableGameMap[String(key)] ?? tableGameMap[key] ?? null;
    return null;
  };
  const fromMap = readMap(slot.table_id ?? slot.id) ?? readMap(slot.table_number);
  if (typeof fromMap === 'string' && fromMap.trim()) return fromMap.trim();
  if (fromMap && typeof fromMap === 'object') {
    const gt = fromMap.game_type ?? fromMap.gameType ?? '';
    if (String(gt).trim()) return String(gt).trim();
  }
  const direct = slot.game_type ?? slot.gameType ?? '';
  if (String(direct).trim()) return String(direct).trim();
  if (typeof slot.game_label === 'string' && slot.game_label.trim()) {
    const parts = slot.game_label.trim().split(/\s+/);
    const last = parts[parts.length - 1];
    if (last && normalizeDealerGameFamily(last)) return last;
  }
  return '';
}

function resolveSlotDealer(slot, dealerMap) {
  if (!slot) return null;
  const rawDealer = slot.dealer && typeof slot.dealer === 'object' ? slot.dealer : null;
  const dealerId = slot.dealer_id ?? rawDealer?.id ?? null;
  if (!dealerId && !rawDealer) return null;
  const fromMap = dealerId != null ? dealerMap.get(String(dealerId)) : null;
  if (fromMap) return fromMap;
  if (rawDealer) return rawDealer;
  return {
    id: dealerId,
    name: slot.dealer_name || 'Dealer',
    certified_games: Array.isArray(slot.certified_games) ? slot.certified_games : [],
  };
}

/**
 * Computes per-dealer workload metrics for the current shift:
 *   `{ [dealerId]: { dealerId, downsToday, consecutiveDowns, minutesSinceLastBreak, currentDownMinutes, overdueForBreak } }`
 */
export function computeDealerWorkload(rotations = [], dealers = [], now = Date.now()) {
  const nowMs = parseEpochMs(now) ?? Date.now();
  const rotList = Array.isArray(rotations) ? rotations : [];
  const dealerList = Array.isArray(dealers) ? dealers : [];

  const rotsByDealer = new Map();
  const activeByDealer = new Map();

  for (const r of rotList) {
    if (!r || typeof r !== 'object') continue;
    const rawId = r.commander_dealers?.id ?? r.dealer_id;
    if (rawId == null) continue;
    const did = String(rawId);
    if (!rotsByDealer.has(did)) rotsByDealer.set(did, []);
    rotsByDealer.get(did).push(r);
    if (!r.ended_at && !activeByDealer.has(did)) {
      activeByDealer.set(did, r);
    }
  }

  const allDealerIds = new Set();
  for (const d of dealerList) {
    if (d && d.id != null) allDealerIds.add(String(d.id));
  }
  for (const did of rotsByDealer.keys()) {
    allDealerIds.add(did);
  }

  const workload = {};

  for (const did of allDealerIds) {
    const historyAsc = (rotsByDealer.get(did) || [])
      .slice()
      .sort((a, b) => (parseEpochMs(a.started_at) || 0) - (parseEpochMs(b.started_at) || 0));
    const activeRot = activeByDealer.get(did) || null;
    const downsToday = historyAsc.length;

    let currentDownMinutes = 0;
    if (activeRot) {
      const startMs = parseEpochMs(activeRot.started_at);
      if (startMs != null) {
        currentDownMinutes = Math.max(0, Math.floor((nowMs - startMs) / 60000));
      }
    }

    let consecutiveDowns = 0;
    let minutesSinceLastBreak = 0;

    if (activeRot && historyAsc.length > 0) {
      const activeIdx = historyAsc.lastIndexOf(activeRot);
      const endIdx = activeIdx >= 0 ? activeIdx : historyAsc.length - 1;
      consecutiveDowns = 1;
      let streakStartMs = parseEpochMs(historyAsc[endIdx].started_at) ?? nowMs;

      for (let i = endIdx - 1; i >= 0; i -= 1) {
        const prev = historyAsc[i];
        const next = historyAsc[i + 1];
        if (prev.break_after === true) break;
        const prevEnd = parseEpochMs(prev.ended_at);
        const nextStart = parseEpochMs(next.started_at);
        if (prevEnd != null && nextStart != null && nextStart - prevEnd >= BREAK_GAP_MS) {
          break;
        }
        consecutiveDowns += 1;
        const prevStart = parseEpochMs(prev.started_at);
        if (prevStart != null) streakStartMs = prevStart;
      }

      minutesSinceLastBreak = Math.max(0, Math.round((nowMs - streakStartMs) / 60000));
    } else if (!activeRot && historyAsc.length > 0) {
      // Dealer is currently off-table (on break or available): count consecutive streak
      // only if they finished a down without a recorded break and within BREAK_GAP_MS.
      const lastRot = historyAsc[historyAsc.length - 1];
      const lastEnd = parseEpochMs(lastRot.ended_at);
      if (!lastRot.break_after && lastEnd != null && nowMs - lastEnd < BREAK_GAP_MS) {
        consecutiveDowns = 1;
        let streakStartMs = parseEpochMs(lastRot.started_at) ?? lastEnd;
        for (let i = historyAsc.length - 2; i >= 0; i -= 1) {
          const prev = historyAsc[i];
          const next = historyAsc[i + 1];
          if (prev.break_after === true) break;
          const prevEnd = parseEpochMs(prev.ended_at);
          const nextStart = parseEpochMs(next.started_at);
          if (prevEnd != null && nextStart != null && nextStart - prevEnd >= BREAK_GAP_MS) {
            break;
          }
          consecutiveDowns += 1;
          const prevStart = parseEpochMs(prev.started_at);
          if (prevStart != null) streakStartMs = prevStart;
        }
        minutesSinceLastBreak = Math.max(0, Math.round((nowMs - streakStartMs) / 60000));
      }
    }

    workload[did] = {
      dealerId: did,
      downsToday,
      consecutiveDowns,
      minutesSinceLastBreak,
      currentDownMinutes,
      overdueForBreak:
        consecutiveDowns >= OVERDUE_CONSECUTIVE_DOWNS
        || minutesSinceLastBreak >= OVERDUE_MINUTES_SINCE_BREAK,
    };
  }

  return workload;
}

/**
 * Evaluates every move in the next Push String step for game certification compliance.
 * Step 0: onDeckDealer -> stringSlots[0]
 * Step i (i >= 1): stringSlots[i - 1].dealer -> stringSlots[i]
 */
export function evaluatePushStringCertifications(
  stringSlots = [],
  onDeckDealer = null,
  tableGameMap = {},
  dealersById = {}
) {
  const slots = Array.isArray(stringSlots) ? stringSlots : [];
  const dealerMap = resolveDealerLookup(dealersById);
  const resolvedOnDeck = onDeckDealer
    ? (onDeckDealer.id != null && dealerMap.has(String(onDeckDealer.id))
      ? dealerMap.get(String(onDeckDealer.id))
      : onDeckDealer)
    : null;

  const steps = [];
  const mismatches = [];

  for (let i = 0; i < slots.length; i += 1) {
    const targetSlot = slots[i];
    if (!targetSlot) continue;

    const sourceSlot = i > 0 ? slots[i - 1] : null;
    const movingDealer = i === 0 ? resolvedOnDeck : resolveSlotDealer(sourceSlot, dealerMap);
    const targetGameType = resolveTableGameType(targetSlot, tableGameMap);
    const targetGameLabel = formatDealerGameLabel(targetGameType);
    const targetTableId = targetSlot.table_id ?? targetSlot.id ?? null;
    const targetTableNumber = targetSlot.table_number ?? null;

    if (!movingDealer) {
      steps.push({
        stepIndex: i,
        dealerId: null,
        dealerName: null,
        fromTableId: sourceSlot ? (sourceSlot.table_id ?? sourceSlot.id ?? null) : null,
        fromTableNumber: sourceSlot ? (sourceSlot.table_number ?? null) : null,
        toTableId: targetTableId,
        toTableNumber: targetTableNumber,
        gameType: targetGameLabel,
        certified: true,
        isFromOnDeck: i === 0,
      });
      continue;
    }

    const dealerName = String(movingDealer.name || movingDealer.display_name || 'Dealer').trim();
    const certified = isDealerCertifiedForGame(movingDealer, targetGameType);

    steps.push({
      stepIndex: i,
      dealerId: movingDealer.id ?? null,
      dealerName,
      fromTableId: sourceSlot ? (sourceSlot.table_id ?? sourceSlot.id ?? null) : null,
      fromTableNumber: sourceSlot ? (sourceSlot.table_number ?? null) : null,
      toTableId: targetTableId,
      toTableNumber: targetTableNumber,
      gameType: targetGameLabel,
      certified,
      isFromOnDeck: i === 0,
    });

    if (!certified) {
      const certsList = formatCertifiedGamesList(movingDealer.certified_games);
      const message = certsList
        ? `Table ${targetTableNumber} Is ${targetGameLabel} - ${dealerName} Is Certified For ${certsList}`
        : `Table ${targetTableNumber} Is ${targetGameLabel} - ${dealerName} Is Not Certified For ${targetGameLabel}`;

      mismatches.push({
        stepIndex: i,
        sourceSlotIndex: i > 0 ? i - 1 : null,
        sourceTableId: sourceSlot ? (sourceSlot.table_id ?? sourceSlot.id ?? null) : null,
        sourceTableNumber: sourceSlot ? (sourceSlot.table_number ?? null) : null,
        sourceRotationId: sourceSlot?.rotation_id ?? null,
        targetTableId,
        targetTableNumber,
        gameType: targetGameLabel,
        gameFamily: normalizeDealerGameFamily(targetGameType),
        dealerId: movingDealer.id ?? null,
        dealerName,
        certifiedGames: Array.isArray(movingDealer.certified_games) ? movingDealer.certified_games : [],
        isFromOnDeck: i === 0,
        message,
      });
    }
  }

  return {
    hasMismatches: mismatches.length > 0,
    mismatchCount: mismatches.length,
    mismatches,
    steps,
  };
}

/**
 * Computes concrete one-tap swap or certified-relief adjustments for each
 * detected pre-push certification mismatch before the floor advances the string.
 */
export function buildCertifiedPushAdjustment(
  mismatches = [],
  stringSlots = [],
  availableDealers = [],
  tableGameMap = {},
  dealersById = {}
) {
  const mismatchList = Array.isArray(mismatches) ? mismatches : [];
  const slots = Array.isArray(stringSlots) ? stringSlots : [];
  const availList = Array.isArray(availableDealers) ? availableDealers : [];
  const dealerMap = resolveDealerLookup(dealersById);
  for (const d of availList) {
    if (d && d.id != null && !dealerMap.has(String(d.id))) {
      dealerMap.set(String(d.id), d);
    }
  }

  const seatedDealerIds = new Set(
    slots.map((s) => (s?.dealer_id != null ? String(s.dealer_id) : null)).filter(Boolean)
  );
  const suggestions = [];
  const usedSwapPairs = new Set();

  for (const mismatch of mismatchList) {
    if (!mismatch) continue;
    let bestSwap = null;

    // Strategy 1: Swap two seated dealers so a certified dealer moves into mismatch.targetTable
    if (!mismatch.isFromOnDeck && mismatch.sourceSlotIndex != null && slots[mismatch.sourceSlotIndex]) {
      const srcIdx = mismatch.sourceSlotIndex;
      const srcSlot = slots[srcIdx];
      const srcDealer = resolveSlotDealer(srcSlot, dealerMap);
      const srcTableGame = resolveTableGameType(srcSlot, tableGameMap);
      const targetTableGame = mismatch.gameFamily || mismatch.gameType;

      let bestScore = -1;

      for (let j = 0; j < slots.length; j += 1) {
        if (j === srcIdx) continue;
        const candSlot = slots[j];
        if (!candSlot || !candSlot.dealer_id) continue;
        const candDealer = resolveSlotDealer(candSlot, dealerMap);
        if (!candDealer || String(candDealer.id) === String(srcDealer?.id)) continue;

        // Candidate dealer MUST be certified for the mismatch target table they will push into!
        if (!isDealerCertifiedForGame(candDealer, targetTableGame)) continue;

        // Check what table srcDealer will push into after swapping into slot j:
        // If j is the last slot in the string, srcDealer goes to Break (always certified!).
        const nextSlotAfterJ = j + 1 < slots.length ? slots[j + 1] : null;
        const nextGameAfterJ = nextSlotAfterJ ? resolveTableGameType(nextSlotAfterJ, tableGameMap) : '';
        if (nextGameAfterJ && !isDealerCertifiedForGame(srcDealer, nextGameAfterJ)) {
          continue;
        }

        // Score higher when both dealers are also certified for their immediate swapped tables
        // and when the swap is between closer / adjacent tables.
        const candTableGame = resolveTableGameType(candSlot, tableGameMap);
        const immediateClean =
          isDealerCertifiedForGame(candDealer, srcTableGame)
          && isDealerCertifiedForGame(srcDealer, candTableGame);
        const distancePenalty = Math.abs(j - srcIdx);
        const score = (immediateClean ? 1000 : 500) + (nextSlotAfterJ ? 0 : 50) - distancePenalty;

        if (score > bestScore) {
          bestScore = score;
          const srcName = String(srcDealer?.name || srcSlot.dealer_name || 'Dealer').trim();
          const candName = String(candDealer?.name || candSlot.dealer_name || 'Dealer').trim();
          bestSwap = {
            type: 'swap_tables',
            mismatch,
            tableAId: srcSlot.table_id ?? srcSlot.id,
            tableANumber: srcSlot.table_number,
            dealerAId: srcDealer?.id ?? srcSlot.dealer_id,
            dealerAName: srcName,
            rotationAId: srcSlot.rotation_id ?? null,
            tableBId: candSlot.table_id ?? candSlot.id,
            tableBNumber: candSlot.table_number,
            dealerBId: candDealer.id,
            dealerBName: candName,
            rotationBId: candSlot.rotation_id ?? null,
            targetTableId: mismatch.targetTableId,
            targetTableNumber: mismatch.targetTableNumber,
            targetGameType: mismatch.gameType,
            immediateCertified: immediateClean,
            buttonLabel: 'Swap To Certified Dealer',
            summary: `Swap ${srcName} (T${srcSlot.table_number}) With ${candName} (T${candSlot.table_number}) So ${candName} Moves To Table ${mismatch.targetTableNumber} (${mismatch.gameType})`,
          };
        }
      }
    }

    if (bestSwap) {
      const pairKey = [String(bestSwap.tableAId), String(bestSwap.tableBId)].sort().join(':');
      if (!usedSwapPairs.has(pairKey)) {
        usedSwapPairs.add(pairKey);
        suggestions.push(bestSwap);
        continue;
      }
    }

    // Strategy 2: Pull an available certified relief dealer onto the table
    const targetGame = mismatch.gameFamily || mismatch.gameType;
    const reliefCandidates = availList.filter((d) => {
      if (!d || d.is_active === false) return false;
      if (d.id != null && seatedDealerIds.has(String(d.id))) return false;
      if (d.id != null && mismatch.dealerId != null && String(d.id) === String(mismatch.dealerId)) return false;
      const st = String(d.current_status || 'available').toLowerCase();
      if (st === 'off_duty' || st === 'dealing') return false;
      return isDealerCertifiedForGame(d, targetGame);
    });

    if (reliefCandidates.length > 0) {
      const relief = reliefCandidates[0];
      const reliefName = String(relief.name || relief.display_name || 'Dealer').trim();
      const assignTableId = mismatch.isFromOnDeck
        ? mismatch.targetTableId
        : (mismatch.sourceTableId || mismatch.targetTableId);
      const assignTableNumber = mismatch.isFromOnDeck
        ? mismatch.targetTableNumber
        : (mismatch.sourceTableNumber ?? mismatch.targetTableNumber);

      suggestions.push({
        type: 'assign_relief',
        mismatch,
        reliefDealerId: relief.id,
        reliefDealerName: reliefName,
        targetTableId: assignTableId,
        targetTableNumber: assignTableNumber,
        destinationTableNumber: mismatch.targetTableNumber,
        targetGameType: mismatch.gameType,
        buttonLabel: 'Assign Certified Relief',
        summary: mismatch.isFromOnDeck
          ? `Assign ${reliefName} To Table ${mismatch.targetTableNumber} (${mismatch.gameType}) Ahead Of Push`
          : `Place Certified Relief ${reliefName} On Table ${assignTableNumber} Before Pushing To Table ${mismatch.targetTableNumber} (${mismatch.gameType})`,
      });
    }
  }

  return suggestions;
}

export default {
  normalizeDealerGameFamily,
  formatDealerGameLabel,
  isDealerCertifiedForGame,
  computeDealerWorkload,
  evaluatePushStringCertifications,
  buildCertifiedPushAdjustment,
};
