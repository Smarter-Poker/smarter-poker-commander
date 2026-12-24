/**
 * Club Commander Wave 4 Tournament Operations Pure Engines
 * Shared single-source-of-truth calculators & compliance models for:
 *  1. 1-Tap Busted -> Cash Game Waitlist & Express Re-Entry Loop
 *  2. Multi-Event Festival Master Summary & Physical Table-Capacity Conflict Detector
 *  3. Cross-Venue Satellite Seat Vouchers & Inter-Venue Settlement Ledger
 *  4. Automated Tournament Dealer String Rotation & Penny-Exact Down-Weighted Toke Settlement
 *  5. Split-Tender Atomic Buy-In / Payout Breakdown & Multi-Day Prize Pool Escrow Sub-Ledger
 *  6. IRS Form W-2G, Foreign 1042-S & IRS Form 5754 Multi-Recipient Tax Attribution
 *  7. Cash-Hours & League-Points Auto-Qualification Gate for Freerolls / Invitationals
 *  8. Physical Bounty Token / Lammer Custody Conservation Reconciliation
 *  9. Post-Event Structure Debrief & 1-Click Auto-Tuner
 * 10. Real-Time Pace-Drift Telemetry & Overflow Table Demand Forecaster
 * 11. Stone-Bubble Protection Evaluator & VIP Regular Late-Reg No-Show Nudge
 * 12. State / Jurisdiction Regulatory Compliance Presets (TX, FL, NV, NJ, Tribal/NIGC)
 * 13. Sandboxed (is_test_data) Multi-Table Staff Training Drill Fixture Generator
 * 14. Bilingual (EN / ES) Player Mobile Hub & Printable Sheet Dictionary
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

function roundCents(v) {
  return Math.round((toNum(v, 0) + Number.EPSILON) * 100) / 100;
}

function simpleHashHex(input) {
  const str = String(input || '');
  let h1 = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h1 ^= str.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. 1-TAP BUSTED -> CASH GAME WAITLIST & EXPRESS RE-ENTRY LOOP
// ═══════════════════════════════════════════════════════════════════════════

export function buildBustToCashConversionOffer(rawOpts) {
  const {
    tournament: rawTournament = {},
    bustedEntry: rawBustedEntry = {},
    cashGames = [],
    canReenter = false,
    lateRegOpen = false,
    payoutAmount = 0,
    finishPosition = null,
  } = asObj(rawOpts);
  const tournament = asObj(rawTournament);
  const bustedEntry = asObj(rawBustedEntry);
  const entryId = String(bustedEntry?.id || bustedEntry?.entry_id || '').trim();
  const playerId = bustedEntry?.player_id || null;
  const playerName = String(bustedEntry?.player_name || 'Player').trim();
  const buyin = Math.max(0, roundCents(tournament?.buyin_amount));
  const fee = Math.max(0, roundCents(tournament?.buyin_fee));
  const reentryEligible = Boolean(canReenter && lateRegOpen);

  const recommendedCashGames = asObjArray(cashGames)
    .filter((g) => g.status !== 'closed')
    .map((g) => {
      const waitCount = Math.max(0, Math.round(toNum(g.waitlist_count ?? g.waiting_count, 0)));
      const openSeats = Math.max(0, Math.round(toNum(g.open_seats, 0)));
      const estWaitMinutes = openSeats > 0 ? 0 : waitCount * 12;
      return {
        game_id: g.id || g.game_id || null,
        game_type: g.game_type || 'NLH',
        stakes: g.stakes || '$1/$3',
        open_seats: openSeats,
        waitlist_count: waitCount,
        estimated_wait_minutes: estWaitMinutes,
        instant_seat_available: openSeats > 0,
      };
    })
    .sort((a, b) => a.estimated_wait_minutes - b.estimated_wait_minutes)
    .slice(0, 4);

  const expressReentryCode = reentryEligible
    ? `REENTRY-${simpleHashHex(`${tournament?.id}:${entryId}:${bustedEntry?.rebuy_count || 0}`).slice(0, 6)}`
    : null;

  const isItm = roundCents(payoutAmount) > 0;
  const expressPayoutPass = isItm
    ? {
        pass_code: `PAY-${simpleHashHex(`${tournament?.id}:${entryId}:${finishPosition}:${payoutAmount}`).slice(0, 8)}`,
        entry_id: entryId || null,
        player_id: playerId,
        player_name: playerName,
        finish_position: finishPosition,
        gross_payout: roundCents(payoutAmount),
        net_winnings: roundCents(Math.max(0, roundCents(payoutAmount) - buyin - fee)),
        // The IRS January 2026 instructions report a net of exactly $5,000.
        w2g_required: roundCents(Math.max(0, roundCents(payoutAmount) - buyin - fee)) >= 5000,
      }
    : null;

  return {
    entry_id: entryId || null,
    player_id: playerId,
    player_name: playerName,
    reentry_eligible: reentryEligible,
    reentry_total_cost: roundCents(buyin + fee),
    express_reentry_code: expressReentryCode,
    recommended_cash_games: recommendedCashGames,
    express_payout_pass: expressPayoutPass,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. FESTIVAL MASTER SUMMARY & PHYSICAL TABLE-CAPACITY CONFLICT DETECTOR
// ═══════════════════════════════════════════════════════════════════════════

export function summarizeFestivalSeries(events = [], rawOpts) {
  const { festivalName = 'Championship Series' } = asObj(rawOpts);
  const list = asObjArray(events);
  let totalEntries = 0;
  let totalGuarantee = 0;
  let totalCollectedPool = 0;
  let totalHouseFees = 0;
  let completedCount = 0;
  let activeCount = 0;
  let upcomingCount = 0;

  for (const ev of list) {
    const entries = Math.max(0, Math.round(toNum(ev.current_entries ?? ev.total_entries, 0)));
    const buyin = Math.max(0, roundCents(ev.buyin_amount));
    const fee = Math.max(0, roundCents(ev.buyin_fee));
    const gtd = Math.max(0, roundCents(ev.guaranteed_pool ?? ev.guarantee));
    const pool = Math.max(0, roundCents(ev.prize_pool != null ? ev.prize_pool : entries * buyin));
    totalEntries += entries;
    totalGuarantee = roundCents(totalGuarantee + gtd);
    totalCollectedPool = roundCents(totalCollectedPool + pool);
    totalHouseFees = roundCents(totalHouseFees + entries * fee);
    const st = String(ev.status || 'scheduled').toLowerCase();
    if (st === 'completed') completedCount += 1;
    else if (st === 'cancelled') { /* excluded */ }
    else if (['running', 'paused', 'break', 'hand_for_hand', 'final_table', 'registration', 'registering'].includes(st)) activeCount += 1;
    else upcomingCount += 1;
  }

  const seriesOverlayExposure = Math.max(0, roundCents(totalGuarantee - totalCollectedPool));
  return {
    festivalName,
    eventCount: list.length,
    completedCount,
    activeCount,
    upcomingCount,
    totalEntries,
    totalGuarantee,
    totalCollectedPool,
    totalHouseFees,
    seriesOverlayExposure,
    guaranteeCoveragePct: totalGuarantee > 0 ? Math.min(999, Math.round((totalCollectedPool / totalGuarantee) * 1000) / 10) : 100,
  };
}

export function detectFestivalTableCapacityConflicts(rawOpts) {
  const {
    events = [],
    totalRoomTables = 20,
    reservedCashTables = 6,
    defaultTableMax = 9,
  } = asObj(rawOpts);
  const maxTournTables = Math.max(1, Math.round(toNum(totalRoomTables, 20) - Math.max(0, toNum(reservedCashTables, 0))));
  const list = asObjArray(events)
    .filter((e) => e.scheduled_start && String(e.status || '').toLowerCase() !== 'cancelled');

  // Bucket hourly table demand across each event's active window
  const hourlyBuckets = new Map();
  for (const ev of list) {
    const startMs = new Date(ev.scheduled_start).getTime();
    if (!Number.isFinite(startMs)) continue;
    const expectedEntries = Math.max(
      1,
      Math.round(toNum(ev.expected_entries ?? ev.max_entries ?? ev.current_entries, 45))
    );
    const tMax = Math.max(2, Math.round(toNum(ev.settings?.table_max ?? ev.table_max, defaultTableMax)));
    const peakTables = Math.max(1, Math.ceil((expectedEntries * 0.75) / tMax));
    const estHours = Math.max(2, Math.min(14, Math.round(toNum(ev.estimated_hours, 6))));

    for (let h = 0; h < estHours; h += 1) {
      // Decay table usage after hour 2 as field busts down
      const decay = h <= 2 ? 1.0 : Math.max(0.2, 1 - ((h - 2) / estHours) * 0.85);
      const tablesNeeded = Math.max(1, Math.ceil(peakTables * decay));
      const hourAlignedMs = Math.floor((startMs + h * 3600 * 1000) / (3600 * 1000)) * (3600 * 1000);
      const hourIso = new Date(hourAlignedMs).toISOString();
      if (!hourlyBuckets.has(hourIso)) {
        hourlyBuckets.set(hourIso, { hourIso, tablesNeeded: 0, overlappingEvents: [] });
      }
      const bucket = hourlyBuckets.get(hourIso);
      bucket.tablesNeeded += tablesNeeded;
      bucket.overlappingEvents.push({
        id: ev.id || null,
        name: ev.name || 'Event',
        tablesNeeded,
      });
    }
  }

  const conflicts = [];
  let peakTablesRequested = 0;
  for (const b of hourlyBuckets.values()) {
    if (b.tablesNeeded > peakTablesRequested) peakTablesRequested = b.tablesNeeded;
    if (b.tablesNeeded > maxTournTables) {
      conflicts.push({
        hourIso: b.hourIso,
        tablesRequested: b.tablesNeeded,
        availableTournamentTables: maxTournTables,
        shortageTables: b.tablesNeeded - maxTournTables,
        overlappingEvents: b.overlappingEvents,
      });
    }
  }
  conflicts.sort((a, b) => a.hourIso.localeCompare(b.hourIso));

  return {
    hasConflicts: conflicts.length > 0,
    totalRoomTables: Math.round(toNum(totalRoomTables, 20)),
    reservedCashTables: Math.max(0, Math.round(toNum(reservedCashTables, 0))),
    availableTournamentTables: maxTournTables,
    peakTablesRequested,
    conflictCount: conflicts.length,
    conflicts,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. CROSS-VENUE SATELLITE VOUCHERS & INTER-VENUE SETTLEMENT
// ═══════════════════════════════════════════════════════════════════════════

export function generateCrossVenueSatelliteVoucher(rawOpts) {
  const {
    sourceVenueId,
    targetVenueId,
    sourceTournamentId,
    targetEventName = 'Championship Main Event',
    playerName = 'Player',
    playerId = null,
    seatValue = 1100,
    issuedAt = new Date().toISOString(),
  } = asObj(rawOpts);
  const srcV = String(sourceVenueId ?? '').trim();
  const tgtV = String(targetVenueId ?? srcV).trim();
  const val = Math.max(0, roundCents(seatValue));
  const payloadSeed = `${srcV}|${tgtV}|${sourceTournamentId || ''}|${playerId || playerName}|${val}|${issuedAt}`;
  const sig = simpleHashHex(payloadSeed);
  const voucherCode = `XVSAT-${srcV || '0'}-${tgtV || '0'}-${sig}`;
  return {
    voucher_code: voucherCode,
    checksum: sig,
    source_venue_id: srcV || null,
    target_venue_id: tgtV || null,
    source_tournament_id: sourceTournamentId || null,
    target_event_name: targetEventName,
    player_id: playerId || null,
    player_name: playerName,
    seat_value: val,
    issued_at: issuedAt,
    inter_venue_payable: srcV !== tgtV ? val : 0,
  };
}

export function verifyCrossVenueSatelliteVoucher(voucher = {}, redeemingVenueId) {
  if (!voucher || typeof voucher !== 'object' || Array.isArray(voucher) || !voucher.voucher_code) {
    return { valid: false, reason: 'Missing voucher record.' };
  }
  if (voucher.redeemed_at) {
    return { valid: false, reason: 'Voucher has already been redeemed.' };
  }
  const targetV = String(voucher.target_venue_id ?? '').trim();
  const redeemV = String(redeemingVenueId ?? '').trim();
  if (targetV && redeemV && targetV !== redeemV) {
    return { valid: false, reason: `Voucher is designated for venue ${targetV}, not ${redeemV}.` };
  }
  const expected = generateCrossVenueSatelliteVoucher({
    sourceVenueId: voucher.source_venue_id,
    targetVenueId: voucher.target_venue_id,
    sourceTournamentId: voucher.source_tournament_id,
    targetEventName: voucher.target_event_name,
    playerName: voucher.player_name,
    playerId: voucher.player_id,
    seatValue: voucher.seat_value,
    issuedAt: voucher.issued_at,
  });
  if (expected.checksum !== voucher.checksum || expected.voucher_code !== voucher.voucher_code) {
    return { valid: false, reason: 'Voucher checksum verification failed.' };
  }
  return {
    valid: true,
    seat_value: roundCents(voucher.seat_value),
    inter_venue_receivable: String(voucher.source_venue_id || '') !== redeemV ? roundCents(voucher.seat_value) : 0,
    source_venue_id: voucher.source_venue_id,
    target_venue_id: redeemV || targetV,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. AUTOMATED DEALER STRING ROTATION & DOWN-WEIGHTED TOKE SETTLEMENT
// ═══════════════════════════════════════════════════════════════════════════

export function computeDealerStringRotationAndTokes(rawOpts) {
  const {
    dealers = [],
    activeTables = [],
    brokenTables = [],
    tokePool = 0,
    rotationMinutes = 30,
  } = asObj(rawOpts);
  const brokenSet = new Set((Array.isArray(brokenTables) ? brokenTables : []).map((n) => Number(n)));
  const liveTables = [...new Set(
    (Array.isArray(activeTables) ? activeTables : [])
      .map((t) => Number(typeof t === 'object' ? t?.table_number : t))
      .filter((n) => Number.isInteger(n) && n > 0 && !brokenSet.has(n))
  )].sort((a, b) => a - b);

  const roster = asObjArray(dealers).map((d, idx) => ({
    dealer_id: d.dealer_id || d.id || `dealer-${idx + 1}`,
    dealer_name: d.dealer_name || d.name || `Dealer ${idx + 1}`,
    downs_dealt: Math.max(0, toNum(d.downs_dealt ?? d.downs, 0)),
    current_table: d.current_table != null && Number.isFinite(Number(d.current_table)) ? Number(d.current_table) : null,
  }));

  // Build ordered string assignments: liveTables mapped to first N dealers, remaining dealers on relief/break
  const nextAssignments = roster.map((d, idx) => {
    const assignedTable = idx < liveTables.length ? liveTables[idx] : null;
    const nextIdx = (idx + 1) % Math.max(1, roster.length);
    const pushTargetDealer = roster[nextIdx]?.dealer_name || null;
    return {
      ...d,
      assigned_table: assignedTable,
      role_state: assignedTable != null ? 'dealing' : 'relief_break',
      next_push_relieves: pushTargetDealer,
    };
  });

  // Penny-exact down-weighted toke pool distribution
  const poolCents = Math.max(0, Math.round(roundCents(tokePool) * 100));
  const totalDowns = roster.reduce((s, d) => s + d.downs_dealt, 0);
  const weightSum = totalDowns > 0 ? totalDowns : Math.max(1, roster.length);

  let allocatedCents = 0;
  const rawShares = roster.map((d, rowIndex) => {
    const w = totalDowns > 0 ? d.downs_dealt : 1;
    const exactCents = (poolCents * w) / weightSum;
    const floorCents = Math.floor(exactCents);
    allocatedCents += floorCents;
    return {
      rowIndex,
      dealer_id: d.dealer_id,
      dealer_name: d.dealer_name,
      downs_dealt: d.downs_dealt,
      floorCents,
      frac: exactCents - floorCents,
    };
  });

  let remCents = poolCents - allocatedCents;
  const byRemainder = [...rawShares].sort(
    (a, b) => (b.frac - a.frac)
      || (b.downs_dealt - a.downs_dealt)
      || String(a.dealer_id).localeCompare(String(b.dealer_id))
      || (a.rowIndex - b.rowIndex)
  );
  const bonusMap = new Map();
  for (let i = 0; i < byRemainder.length && remCents > 0; i += 1) {
    const key = byRemainder[i].rowIndex;
    bonusMap.set(key, (bonusMap.get(key) || 0) + 1);
    remCents -= 1;
  }

  const tokeSettlement = rawShares.map((s) => {
    const finalCents = s.floorCents + (bonusMap.get(s.rowIndex) || 0);
    return {
      dealer_id: s.dealer_id,
      dealer_name: s.dealer_name,
      downs_dealt: s.downs_dealt,
      share_pct: weightSum > 0 ? Math.round(((totalDowns > 0 ? s.downs_dealt : 1) / weightSum) * 1000) / 10 : 0,
      toke_payout: finalCents / 100,
    };
  });

  return {
    rotationMinutes: Math.max(10, Math.round(toNum(rotationMinutes, 30))),
    liveTables,
    reliefCount: Math.max(0, roster.length - liveTables.length),
    shortageCount: Math.max(0, liveTables.length - roster.length),
    totalDowns,
    tokePool: poolCents / 100,
    totalDistributed: roundCents(tokeSettlement.reduce((s, r) => s + r.toke_payout, 0)),
    stringAssignments: nextAssignments,
    tokeSettlement,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. SPLIT-TENDER ATOMIC CHECKOUT & MULTI-DAY PRIZE POOL ESCROW SUB-LEDGER
// ═══════════════════════════════════════════════════════════════════════════

const ALLOWED_TENDER_TYPES = new Set(['cash', 'chips', 'voucher', 'player_bank', 'check', 'wire', 'comp']);

export function reconcileSplitTenderSettlement(rawOpts) {
  const { totalDue = 0, tenders = [] } = asObj(rawOpts);
  const dueCents = Math.max(0, Math.round(roundCents(totalDue) * 100));
  const normalized = asObjArray(tenders)
    .filter((t) => toNum(t.amount, 0) > 0)
    .map((t) => {
      const rawType = String(t.type || 'cash').trim().toLowerCase();
      const type = ALLOWED_TENDER_TYPES.has(rawType) ? rawType : 'cash';
      const cents = Math.max(0, Math.round(roundCents(t.amount) * 100));
      return {
        type,
        amount: cents / 100,
        cents,
        reference: t.reference ? String(t.reference).trim() : null,
      };
    });

  const sumCents = normalized.reduce((s, t) => s + t.cents, 0);
  const diffCents = sumCents - dueCents;
  const byType = {};
  for (const t of normalized) {
    byType[t.type] = roundCents((byType[t.type] || 0) + t.amount);
  }

  return {
    balanced: diffCents === 0,
    totalDue: dueCents / 100,
    totalTendered: sumCents / 100,
    shortfall: diffCents < 0 ? Math.abs(diffCents) / 100 : 0,
    overpaymentChange: diffCents > 0 ? diffCents / 100 : 0,
    byType,
    tenders: normalized.map(({ cents: _c, ...rest }) => rest),
  };
}

export function computeMultiDayEscrowLedger(rawOpts) {
  const {
    flights = [],
    day2PayoutsPaid = 0,
    seriesGuarantee = 0,
  } = asObj(rawOpts);
  const flightRows = asObjArray(flights).map((f) => {
    const entries = Math.max(0, Math.round(toNum(f.entries ?? f.current_entries, 0)));
    const buyin = Math.max(0, roundCents(f.buyin_amount));
    const fee = Math.max(0, roundCents(f.buyin_fee));
    const collectedPool = roundCents(f.prize_pool_collected != null ? f.prize_pool_collected : entries * buyin);
    const flightPayoutsPaid = Math.max(0, roundCents(f.payouts_paid ?? 0));
    const escrowCarryover = roundCents(collectedPool - flightPayoutsPaid);
    return {
      flight_id: f.id || null,
      flight_label: f.flight_label || f.name || 'Flight',
      entries,
      collected_prize_pool: collectedPool,
      house_fees_recognized: roundCents(entries * fee),
      day1_min_cashes_paid: flightPayoutsPaid,
      escrow_carried_to_day2: escrowCarryover,
    };
  });

  const totalCollectedPool = roundCents(flightRows.reduce((s, r) => s + r.collected_prize_pool, 0));
  const totalDay1Paid = roundCents(flightRows.reduce((s, r) => s + r.day1_min_cashes_paid, 0));
  const totalEscrowCarried = roundCents(flightRows.reduce((s, r) => s + r.escrow_carried_to_day2, 0));
  const gtd = Math.max(0, roundCents(seriesGuarantee));
  const overlayTopUp = Math.max(0, roundCents(gtd - totalCollectedPool));
  const day2Paid = Math.max(0, roundCents(day2PayoutsPaid));
  const remainingEscrowLiability = roundCents(totalEscrowCarried + overlayTopUp - day2Paid);

  return {
    flights: flightRows,
    totalCollectedPool,
    totalDay1Paid,
    totalEscrowCarried,
    overlayTopUp,
    totalAvailableForDay2: roundCents(totalEscrowCarried + overlayTopUp),
    day2PayoutsPaid: day2Paid,
    remainingEscrowLiability,
    settled: Math.abs(remainingEscrowLiability) < 0.01,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. IRS FORM W-2G, FOREIGN 1042-S & FORM 5754 MULTI-RECIPIENT TAX SPLITS
// ═══════════════════════════════════════════════════════════════════════════

export function buildTaxComplianceFormsSummary(rawOpts) {
  const {
    playerName = 'Winner',
    tinProvided = true,
    isForeignPlayer = false,
    grossPayout = 0,
    buyinCost = 0,
    splitRecipients = [],
    foreignTreatyExempt = false,
  } = asObj(rawOpts);
  const gross = Math.max(0, roundCents(grossPayout));
  const buyin = Math.max(0, roundCents(buyinCost));
  const totalNet = Math.max(0, roundCents(gross - buyin));

  const validSplits = asObjArray(splitRecipients);
  const rawRecipients = validSplits.length > 0
    ? validSplits
    : [{
        recipient_name: playerName,
        share_pct: 100,
        tin_provided: tinProvided,
        is_foreign: isForeignPlayer,
        treaty_exempt: foreignTreatyExempt,
      }];

  const rawPctSum = rawRecipients.reduce((s, r) => s + Math.max(0, toNum(r.share_pct, 0)), 0);
  const equalFallback = rawPctSum <= 0;
  const pctSum = equalFallback ? rawRecipients.length : rawPctSum;
  const grossCents = Math.round(gross * 100);
  const buyinCents = Math.round(buyin * 100);
  let allocGross = 0;
  let allocBuyin = 0;

  const recipientForms = rawRecipients.map((r, idx) => {
    const isLast = idx === rawRecipients.length - 1;
    const weight = equalFallback
      ? (1 / pctSum)
      : (Math.max(0, toNum(r.share_pct, 0)) / pctSum);
    const remGross = Math.max(0, grossCents - allocGross);
    const remBuyin = Math.max(0, buyinCents - allocBuyin);
    const shareGrossCents = isLast ? remGross : Math.min(remGross, Math.round(grossCents * weight));
    const shareBuyinCents = isLast ? remBuyin : Math.min(remBuyin, Math.round(buyinCents * weight));
    allocGross += shareGrossCents;
    allocBuyin += shareBuyinCents;

    const rGross = shareGrossCents / 100;
    const rBuyin = shareBuyinCents / 100;
    const rNet = Math.max(0, roundCents(rGross - rBuyin));
    const foreign = Boolean(r.is_foreign);
    const hasTin = r.tin_provided !== false;
    const treaty = Boolean(r.treaty_exempt);

    let formType = 'NONE';
    let withholdingRate = 0;
    if (foreign) {
      if (rNet > 0) {
        formType = '1042-S';
        withholdingRate = treaty ? 0 : 0.30;
      }
    } else if (rNet >= 5000) {
      formType = 'W-2G';
      withholdingRate = hasTin ? 0 : 0.24;
    }

    // Backup withholding (no TIN) is taken on the full tournament winnings;
    // the 1042-S rate stays on the net.
    const withholdingAmount = roundCents((formType === 'W-2G' ? rGross : rNet) * withholdingRate);
    const netDisbursement = roundCents(rGross - withholdingAmount);

    return {
      recipient_name: r.recipient_name || `Recipient ${idx + 1}`,
      share_pct: Math.round(weight * 10000) / 100,
      gross_share: rGross,
      buyin_basis_share: rBuyin,
      net_taxable_winnings: rNet,
      form_type: formType,
      tin_provided: hasTin,
      withholding_rate_pct: Math.round(withholdingRate * 100),
      withholding_amount: withholdingAmount,
      net_disbursement_to_player: netDisbursement,
    };
  });

  const requiresForm5754 = rawRecipients.length > 1 && recipientForms.some((f) => f.form_type !== 'NONE');
  return {
    grossPayout: gross,
    buyinCost: buyin,
    totalNetWinnings: totalNet,
    requiresForm5754,
    totalWithholding: roundCents(recipientForms.reduce((s, r) => s + r.withholding_amount, 0)),
    totalNetDisbursed: roundCents(recipientForms.reduce((s, r) => s + r.net_disbursement_to_player, 0)),
    recipients: recipientForms,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. CASH-HOURS & LEAGUE-POINTS AUTO-QUALIFICATION GATE FOR FREEROLLS
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateFreerollQualification(rawOpts) {
  const {
    cashMinutesPlayed = 0,
    leaguePoints = 0,
    baseBuyin = 0,
    rules: rawRules = {},
  } = asObj(rawOpts);
  const rules = asObj(rawRules);
  const minHours = Math.max(0, toNum(rules?.min_cash_hours, 0));
  const discountTierHours = Math.max(0, toNum(rules?.discount_tier_hours, 0));
  const discountPct = Math.max(0, Math.min(100, toNum(rules?.discount_pct, 50)));
  const minPoints = Math.max(0, toNum(rules?.min_league_points, 0));
  const hardGate = Boolean(rules?.strict_qualification_only);

  const hoursPlayed = Math.round((Math.max(0, toNum(cashMinutesPlayed, 0)) / 60) * 100) / 100;
  const pts = Math.max(0, toNum(leaguePoints, 0));
  const buyin = Math.max(0, roundCents(baseBuyin));

  if (minHours <= 0 && minPoints <= 0) {
    return {
      qualified: true,
      tier: 'open',
      hoursPlayed,
      leaguePoints: pts,
      hoursShortfall: 0,
      pointsShortfall: 0,
      effectiveBuyin: buyin,
      discountApplied: 0,
    };
  }

  const meetsHours = minHours > 0 ? hoursPlayed >= minHours : true;
  const meetsPoints = minPoints > 0 ? pts >= minPoints : true;

  if (meetsHours && meetsPoints) {
    return {
      qualified: true,
      tier: 'full_freeroll',
      hoursPlayed,
      leaguePoints: pts,
      hoursShortfall: 0,
      pointsShortfall: 0,
      effectiveBuyin: 0,
      discountApplied: buyin,
    };
  }

  if (discountTierHours > 0 && hoursPlayed >= discountTierHours && meetsPoints) {
    const discountAmt = roundCents(buyin * (discountPct / 100));
    return {
      qualified: true,
      tier: 'partial_discount',
      hoursPlayed,
      leaguePoints: pts,
      hoursShortfall: Math.max(0, roundCents(minHours - hoursPlayed)),
      pointsShortfall: 0,
      effectiveBuyin: Math.max(0, roundCents(buyin - discountAmt)),
      discountApplied: discountAmt,
    };
  }

  return {
    qualified: !hardGate,
    tier: hardGate ? 'ineligible' : 'full_buyin_fallback',
    hoursPlayed,
    leaguePoints: pts,
    hoursShortfall: minHours > 0 ? Math.max(0, roundCents(minHours - hoursPlayed)) : 0,
    pointsShortfall: minPoints > 0 ? Math.max(0, roundCents(minPoints - pts)) : 0,
    effectiveBuyin: buyin,
    discountApplied: 0,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. PHYSICAL BOUNTY TOKEN / LAMMER CUSTODY RECONCILIATION
// ═══════════════════════════════════════════════════════════════════════════

export function reconcilePhysicalBountyTokens(rawOpts) {
  const {
    totalPaidBountyEntries = 0,
    redeemedTokensAtCage = 0,
    activeSurvivingPlayers = 0,
    unredeemedPlayerHeldTokens = 0,
    bountyPerToken = 0,
  } = asObj(rawOpts);
  const issued = Math.max(0, Math.round(toNum(totalPaidBountyEntries, 0)));
  const redeemed = Math.max(0, Math.round(toNum(redeemedTokensAtCage, 0)));
  const surviving = Math.max(0, Math.round(toNum(activeSurvivingPlayers, 0)));
  const heldOut = Math.max(0, Math.round(toNum(unredeemedPlayerHeldTokens, 0)));
  const unit = Math.max(0, roundCents(bountyPerToken));

  const accountedTokens = redeemed + surviving + heldOut;
  const varianceTokens = accountedTokens - issued;

  return {
    balanced: varianceTokens === 0,
    issuedTokens: issued,
    redeemedAtCage: redeemed,
    activeOnFelt: surviving,
    unredeemedPlayerHeld: heldOut,
    accountedTokens,
    varianceTokens,
    status: varianceTokens === 0
      ? 'balanced'
      : (varianceTokens < 0 ? 'missing_tokens' : 'excess_tokens_alert'),
    expectedBountyPool: roundCents(issued * unit),
    paidBountyCash: roundCents(redeemed * unit),
    outstandingBountyLiability: roundCents((surviving + heldOut) * unit),
    dollarVariance: roundCents(varianceTokens * unit),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. POST-EVENT STRUCTURE DEBRIEF & 1-CLICK AUTO-TUNER
// ═══════════════════════════════════════════════════════════════════════════

export function computePostEventStructureAutoTune(rawOpts) {
  const {
    plannedMinutes = 360,
    actualMinutes = 450,
    finalTableAvgBb = 14,
    targetFtAvgBb = 25,
    blindStructure = [],
  } = asObj(rawOpts);
  const planned = Math.max(60, toNum(plannedMinutes, 360));
  const actual = Math.max(30, toNum(actualMinutes, 360));
  const driftMinutes = Math.round(actual - planned);
  const driftRatio = planned / actual;
  const ftBb = Math.max(1, toNum(finalTableAvgBb, 25));
  const targetBb = Math.max(10, toNum(targetFtAvgBb, 25));
  const levels = asObjArray(blindStructure);

  const recommendations = [];
  if (Math.abs(driftMinutes) >= 25) {
    recommendations.push(
      driftMinutes > 0
        ? `Event Ran ${driftMinutes}m Longer Than Target; Trim Mid-Stage Level Durations.`
        : `Event Finished ${Math.abs(driftMinutes)}m Early; Lengthen Mid/Late Play Levels.`
    );
  }
  if (ftBb < targetBb * 0.75) {
    recommendations.push(
      `Final Table Average Stack Was Shallow (${ftBb} BB Vs ${targetBb} BB Target); Soften Late Blind Jumps.`
    );
  }

  let playCounter = 0;
  const totalPlayLevels = levels.filter((l) => !l?.is_break).length;
  const tunedStructure = levels.map((row) => {
    if (!row || row.is_break) return { ...row };
    playCounter += 1;
    const isMidOrLate = playCounter > Math.max(3, Math.floor(totalPlayLevels * 0.35));
    const origDur = Math.max(5, Math.round(toNum(row.duration, 20)));
    // Scale mid/late durations gently toward planned target (snapped to 5-minute increments, clamped 10..60)
    let nextDur = origDur;
    if (isMidOrLate && Math.abs(driftMinutes) >= 25) {
      const scaled = origDur * Math.max(0.7, Math.min(1.35, driftRatio));
      nextDur = Math.max(10, Math.min(60, Math.round(scaled / 5) * 5));
    }
    return {
      ...row,
      duration: nextDur,
    };
  });

  return {
    plannedMinutes: planned,
    actualMinutes: actual,
    driftMinutes,
    finalTableAvgBb: ftBb,
    targetFtAvgBb: targetBb,
    needsTuning: recommendations.length > 0,
    recommendations,
    tunedStructure,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 10. REAL-TIME PACE-DRIFT TELEMETRY & OVERFLOW TABLE FORECASTER
// ═══════════════════════════════════════════════════════════════════════════

export function computeLivePaceDriftAndOverflow(rawOpts) {
  const {
    totalEntries = 0,
    activePlayers = 0,
    elapsedMinutes = 0,
    plannedTotalMinutes = 360,
    allocatedTables = 6,
    tableMax = 9,
    lateRegOpen = true,
    entriesPer30Min = 0,
    bustsPer30Min = 0,
  } = asObj(rawOpts);
  const entries = Math.max(0, Math.round(toNum(totalEntries, 0)));
  const active = Math.max(0, Math.round(toNum(activePlayers, 0)));
  const elapsed = Math.max(0, toNum(elapsedMinutes, 0));
  const planned = Math.max(60, toNum(plannedTotalMinutes, 360));
  const tablesAlloc = Math.max(1, Math.round(toNum(allocatedTables, 1)));
  const tMax = Math.max(2, Math.round(toNum(tableMax, 9)));

  // Expected survival fraction at elapsed/planned
  const progress = Math.min(1, elapsed / planned);
  const expectedSurvivalPct = Math.max(0.05, 1 - Math.pow(progress, 1.15) * 0.92);
  const actualSurvivalPct = entries > 0 ? active / entries : 1;
  const paceDeltaPct = entries >= 10 && elapsed >= 30
    ? Math.round(((actualSurvivalPct - expectedSurvivalPct) / Math.max(0.1, expectedSurvivalPct)) * 100)
    : 0;
  const projectedShiftMinutes = Math.round((paceDeltaPct / 100) * Math.max(30, planned - elapsed) * 0.6);

  const netGrowth30m = lateRegOpen
    ? Math.round(toNum(entriesPer30Min, 0) - toNum(bustsPer30Min, 0))
    : -Math.max(0, Math.round(toNum(bustsPer30Min, 0)));
  const projectedActiveIn30m = Math.max(0, active + netGrowth30m);
  const currentTablesUsed = Math.max(1, Math.ceil(active / tMax));
  const projectedTablesIn30m = Math.max(1, Math.ceil(projectedActiveIn30m / tMax));
  const overflowTablesNeeded = Math.max(0, projectedTablesIn30m - tablesAlloc);

  return {
    paceStatus: paceDeltaPct > 12 ? 'slower_than_projected' : (paceDeltaPct < -12 ? 'faster_than_projected' : 'on_pace'),
    paceDeltaPct,
    projectedShiftMinutes,
    currentTablesUsed,
    allocatedTables: tablesAlloc,
    projectedActiveIn30m,
    projectedTablesIn30m,
    overflowAlert: overflowTablesNeeded > 0,
    overflowTablesNeeded,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 11. BUBBLE PROTECTION EVALUATOR & VIP REGULAR LATE-REG NUDGE
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateBubbleProtectionAndVipAlerts(rawOpts) {
  const {
    bustedPosition = null,
    payingPlaces = 0,
    entryMeta: rawEntryMeta = {},
    bubbleProtectionEnabled = false,
    buyinAmount = 0,
    regularPlayersInCashGames = [],
    registeredPlayerIds = [],
    minutesToLateRegClose = 60,
  } = asObj(rawOpts);
  const entryMeta = asObj(rawEntryMeta);
  const pos = bustedPosition != null ? Math.round(toNum(bustedPosition, 0)) : null;
  const paid = Math.max(0, Math.round(toNum(payingPlaces, 0)));
  const isStoneBubble = Boolean(pos && paid > 0 && pos === paid + 1);
  const qualifiedForBubbleProtection = Boolean(
    bubbleProtectionEnabled
    && isStoneBubble
    && (entryMeta?.early_bird_applied || entryMeta?.online_prereg || entryMeta?.bubble_protection_enrolled)
  );

  const regSet = new Set((Array.isArray(registeredPlayerIds) ? registeredPlayerIds : []).filter((x) => x != null).map((x) => String(x)));
  const minsLeft = toNum(minutesToLateRegClose, 999);
  const vipNudges = (minsLeft > 0 && minsLeft <= 45)
    ? asObjArray(regularPlayersInCashGames)
        .filter((p) => p.player_id && !regSet.has(String(p.player_id)))
        .map((p) => ({
          player_id: p.player_id,
          player_name: p.player_name || 'VIP Regular',
          cash_table_number: p.table_number ?? null,
          minutes_to_close: Math.round(minsLeft),
        }))
    : [];

  return {
    isStoneBubble,
    bubbleProtectionAwarded: qualifiedForBubbleProtection,
    bubbleVoucherValue: qualifiedForBubbleProtection ? Math.max(0, roundCents(buyinAmount)) : 0,
    vipLateRegNudges: vipNudges,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 12. STATE / JURISDICTION REGULATORY COMPLIANCE PRESETS
// ═══════════════════════════════════════════════════════════════════════════

export const JURISDICTION_COMPLIANCE_PRESETS = [
  {
    id: 'texas_social',
    name: 'Texas Social Poker Club',
    jurisdiction: 'TX',
    feeLabel: 'Administrative / Seat Access Fee',
    allowsHouseRakePct: false,
    w2gNetThreshold: 5000,
    receiptDisclosure: '100% Of Tournament Buy-Ins Enter The Player Prize Pool. Administrative & Membership Access Fees Are Accounted Separately.',
  },
  {
    id: 'florida_dbpr',
    name: 'Florida DBPR Cardroom',
    jurisdiction: 'FL',
    feeLabel: 'Entry Fee',
    allowsHouseRakePct: true,
    w2gNetThreshold: 5000,
    receiptDisclosure: 'Conducted Pursuant To Florida Statutes Sec. 849.086 (DBPR Pari-Mutuel Wagering Cardroom Rules).',
  },
  {
    id: 'nevada_ngc',
    name: 'Nevada NGC Licensed Room',
    jurisdiction: 'NV',
    feeLabel: 'Entry & Staff Fee',
    allowsHouseRakePct: true,
    w2gNetThreshold: 5000,
    receiptDisclosure: 'Subject To Nevada Gaming Control Board Regulation 22A / Tournament Poker Rules & TDA Standards.',
  },
  {
    id: 'new_jersey_dge',
    name: 'New Jersey DGE Casino Room',
    jurisdiction: 'NJ',
    feeLabel: 'Entry Fee',
    allowsHouseRakePct: true,
    w2gNetThreshold: 5000,
    receiptDisclosure: 'Regulated By The New Jersey Division Of Gaming Enforcement. Valid ID & TIN Required For W-2G Payouts.',
  },
  {
    id: 'tribal_nigc',
    name: 'Tribal Gaming Commission (NIGC)',
    jurisdiction: 'TRIBAL',
    feeLabel: 'Entry & Promotional Fee',
    allowsHouseRakePct: true,
    w2gNetThreshold: 5000,
    receiptDisclosure: 'Operated Under Tribal Gaming Commission Class II/III Tournament Regulations.',
  },
];

export function applyJurisdictionCompliancePreset(presetId, rawSettings) {
  const currentSettings = asObj(rawSettings);
  const preset = JURISDICTION_COMPLIANCE_PRESETS.find((p) => p.id === presetId) || null;
  if (!preset) return { ...currentSettings };
  return {
    ...currentSettings,
    jurisdiction_preset: preset.id,
    jurisdiction_code: preset.jurisdiction,
    fee_display_label: preset.feeLabel,
    w2g_net_threshold: preset.w2gNetThreshold,
    receipt_compliance_disclosure: preset.receiptDisclosure,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 13. SANDBOXED (is_test_data) STAFF TRAINING DRILL FIXTURE GENERATOR
// ═══════════════════════════════════════════════════════════════════════════

export function generateSandboxTrainingDrillFixture(rawOpts) {
  const {
    venueId,
    playerCount = 27,
    tableMax = 9,
    nowIso = new Date().toISOString(),
  } = asObj(rawOpts);
  const count = Math.max(9, Math.min(180, Math.round(toNum(playerCount, 27))));
  const tMax = Math.max(6, Math.min(10, Math.round(toNum(tableMax, 9))));
  const tablesNeeded = Math.ceil(count / tMax);

  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const tableNum = (i % tablesNeeded) + 1;
    const seatNum = Math.floor(i / tablesNeeded) + 1;
    entries.push({
      player_name: `Training Player ${String(i + 1).padStart(3, '0')}`,
      status: 'active',
      table_number: tableNum,
      seat_number: seatNum,
      current_chips: 25000 + ((i * 3500) % 45000),
      is_test_data: true,
      metadata: {
        is_sandbox_drill: true,
        verified_at: nowIso,
      },
    });
  }

  return {
    tournament: {
      venue_id: venueId ?? null,
      name: '[TRAINING DRILL] 3-Table Bubble & Mystery Bounty Rehearsal',
      tournament_type: 'mystery_bounty',
      buyin_amount: 200,
      buyin_fee: 40,
      bounty_amount: 50,
      starting_chips: 30000,
      status: 'running',
      current_level: 5,
      is_test_data: true,
      scheduled_start: nowIso,
      settings: {
        is_sandbox_drill: true,
        table_max: tMax,
        shot_clock_enabled: true,
        shot_clock_seconds: 30,
        shot_clock_time_banks: 4,
        shot_clock: { enabled: true, seconds: 30, time_bank_chips: 4, device_target: 'table_tablet' },
        mystery_bounty_activation_mode: 'itm',
      },
    },
    tablesNeeded,
    entries,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 14. BILINGUAL (EN / ES) PLAYER PUBLIC HUB & PRINTABLE SHEET DICTIONARY
// ═══════════════════════════════════════════════════════════════════════════

export const PUBLIC_TOURNAMENT_ES_LABELS = {
  'Live Clock': 'Reloj En Vivo',
  'Current Level': 'Nivel Actual',
  'Next Level': 'Siguiente Nivel',
  'Blinds': 'Ciegas',
  'Big Blind Ante': 'Ante De Ciega Grande',
  'Players Remaining': 'Jugadores Restantes',
  'Total Entries': 'Entradas Totales',
  'Average Stack': 'Stack Promedio',
  'Prize Pool': 'Pozo De Premios',
  'Guarantee': 'Garantizado',
  'Payouts': 'Premios',
  'Blind Structure': 'Estructura De Ciegas',
  'Chip Counts': 'Conteo De Fichas',
  'Table Roster': 'Mesas Y Asientos',
  'Seat Card Lookup': 'Buscar Mi Asiento',
  'Find Your Seat': 'Encuentra Tu Asiento',
  'Table': 'Mesa',
  'Seat': 'Asiento',
  'Starting Stack': 'Stack Inicial',
  'Late Registration': 'Registro Tardío',
  'Estimated Finish': 'Fin Estimado',
  'Mystery Bounty Vault': 'Bóveda Mystery Bounty',
  'Live Pull EV': 'Valor Promedio Por Sobre',
  'Break': 'Descanso',
  'Dinner Break': 'Descanso De Cena',
  'Official Structure Sheet': 'Hoja Oficial De Estructura',
  'Live Updates': 'Actualizaciones En Vivo',
  'Join Cash Waitlist': 'Unirse A Lista De Espera Cash',
  'Express Re-Entry': 'Re-Entrada Rápida',
};

export function translatePublicTournamentLabel(text, lang = 'en') {
  const raw = String(text ?? '');
  if (String(lang || 'en').toLowerCase() !== 'es') return raw;
  return PUBLIC_TOURNAMENT_ES_LABELS[raw] || raw;
}
