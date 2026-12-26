/**
 * Club Commander Tournament Operations Suite — Wave 5 Pure Engines
 *
 * Covers all 24 Wave 5 operational, financial, fairness, mixed-game, hardware,
 * offline-resilience, deal-negotiation, media, and owner-P&L capabilities:
 *   1. Floor-Call, Chip-Runner & TDA Rulings Dispatch Queue
 *   2. TDA Penalty & Orbit-Ban Tracker (Synced to Dealer Tablets)
 *   3. Automated Alternate Seat-Hold Timer & Lobby Call-Up
 *   4. Multi-Room / Ballroom Zone-Aware Table Breaking
 *   5. Live Mixed-Game Rotation Engine (HORSE, 8-Game, 10-Game, TORSE, Dealer's Choice)
 *   6. Physical Chip-Set Inventory & Denomination Shortfall Guard
 *   7. Live Guarantee Overlay Risk & Satellite Feeder Forecaster
 *   8. Auto-Targeted "Find My Seat" Dispatch & Lookup
 *   9. Fast-Track Self-Service Pre-Registration & Digital Media Waiver
 *  10. Tag-Team / Pairs Event Mode & Pre-Final-Table Action-Swap Registry
 *  11. 1-Click Hendon Mob / GPI / PokerAtlas Official Results Export
 *  12. Offline-First IndexedDB Mutation Queue Reconciler + TD Hotkeys & Voice Pack
 *  13. Automated Cage Shift-Handoff & Dual-Custody Tournament Vault Ledger
 *  14. Proactive Cash-Floor Surge Predictor (Bust-Wave -> Table & Dealer Opening)
 *  15. Configurable Player-Of-The-Series (POTS) / POY Points Engine
 *  16. Automated "Last-Call For Late Reg" Countdown & Regular-Player Nudge
 *  17. Seating Conflict-Of-Interest & Mutual-Separation Guard
 *  18. Multi-Venue / Tour Master Template Governance
 *  19. Self-Service Player Annual Tournament Win/Loss Statement
 *  20. Pre-Flight Tournament Hardware Readiness Evaluator
 *  21. Live Break Chip-Count Verification Queue
 *  22. Final-Table Deal / Chop Negotiation Suite (ICM + Chip-Chop + 10% Left + Savers)
 *  23. 1-Click Winner Press Release & Social Media Results Pack
 *  24. Owner Event Net P&L & Table-Hour Yield Scorecard
 *
 * Pure ES module — zero external dependencies, deterministic, penny-exact.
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

function toCents(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

function fromCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function simpleHashHex(input) {
  const str = String(input || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x27d4eb2d) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.toUpperCase();
}

function csvCell(val) {
  const s = String(val == null ? '' : val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. LIVE FLOOR-CALL, CHIP-RUNNER & TDA RULINGS DISPATCH
// ═══════════════════════════════════════════════════════════════════════════

export const FLOOR_DISPATCH_CATEGORIES = [
  { id: 'floor_call', label: 'Floor Ruling', defaultSlaSeconds: 90, priority: 1 },
  { id: 'chip_fill', label: 'Chip Fill Runner', defaultSlaSeconds: 180, priority: 2 },
  { id: 'color_up_runner', label: 'Color-Up Runner', defaultSlaSeconds: 240, priority: 2 },
  { id: 'tda_ruling', label: 'TDA Ruling Log', defaultSlaSeconds: 120, priority: 1 },
];

export function buildFloorDispatchTicket(rawOpts) {
  const {
    tableNumber,
    category = 'floor_call',
    requestedBy = 'Dealer Tablet',
    notes = '',
    rulingCode = '',
    rulingSummary = '',
    nowMs = Date.now(),
  } = asObj(rawOpts);
  const meta = FLOOR_DISPATCH_CATEGORIES.find((c) => c.id === category) || FLOOR_DISPATCH_CATEGORIES[0];
  const tbl = Math.max(1, toNum(tableNumber, 1) || 1);
  const ts = toNum(nowMs, Date.now()) || Date.now();
  const id = `FD-${tbl}-${simpleHashHex(`${tbl}|${meta.id}|${ts}|${notes}`).slice(0, 6)}`;
  return {
    id,
    table_number: tbl,
    category: meta.id,
    category_label: meta.label,
    priority: meta.priority,
    sla_seconds: meta.defaultSlaSeconds,
    status: 'open',
    requested_by: String(requestedBy || 'Dealer Tablet').slice(0, 80),
    notes: String(notes || '').slice(0, 300),
    ruling_code: String(rulingCode || '').slice(0, 40),
    ruling_summary: String(rulingSummary || '').slice(0, 300),
    created_at_ms: ts,
    resolved_at_ms: null,
    resolved_by: null,
  };
}

export function summarizeFloorDispatchQueue(tickets = [], rawOpts) {
  const { nowMs = Date.now() } = asObj(rawOpts);
  const now = toNum(nowMs, Date.now()) || Date.now();
  const list = asObjArray(tickets);
  const open = [];
  const rulingsLog = [];
  let overdueCount = 0;

  for (const t of list) {
    const elapsedSec = Math.max(0, Math.floor((now - (toNum(t.created_at_ms, now) || now)) / 1000));
    const sla = Math.max(30, toNum(t.sla_seconds, 120) || 120);
    const isOverdue = t.status !== 'resolved' && elapsedSec > sla;
    if (isOverdue) overdueCount += 1;
    const enriched = { ...t, elapsed_seconds: elapsedSec, overdue: isOverdue };
    if (t.status !== 'resolved') open.push(enriched);
    if (t.category === 'tda_ruling' || t.ruling_code || t.ruling_summary) {
      rulingsLog.push(enriched);
    }
  }

  open.sort((a, b) => (a.priority - b.priority) || (b.elapsed_seconds - a.elapsed_seconds));
  return {
    open_count: open.length,
    overdue_count: overdueCount,
    open_tickets: open,
    rulings_log: rulingsLog,
    shift_handover_digest: `${open.length} Open Ticket(s), ${overdueCount} Overdue, ${rulingsLog.length} TDA Ruling(s) Logged`,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. TDA PENALTY & ORBIT-BAN TRACKER (SYNCED TO DEALER TABLETS)
// ═══════════════════════════════════════════════════════════════════════════

export const TDA_PENALTY_TYPES = [
  { id: '1_hand', label: '1-Hand Penalty', mode: 'hands', defaultUnits: 1 },
  { id: '1_orbit', label: '1-Orbit Penalty', mode: 'hands', defaultUnits: 9 },
  { id: '10_min', label: '10-Minute Penalty', mode: 'time', defaultUnits: 600 },
  { id: '20_min', label: '20-Minute Penalty', mode: 'time', defaultUnits: 1200 },
  { id: 'disqualified', label: 'Disqualified', mode: 'permanent', defaultUnits: 0 },
];

export function evaluatePlayerPenaltyState(rawOpts) {
  const {
    penaltyType = '1_orbit',
    tableSeats = 9,
    handsElapsed = 0,
    startedAtMs = 0,
    nowMs = Date.now(),
    priorPenaltyCount = 0,
    reason = '',
  } = asObj(rawOpts);
  const spec = TDA_PENALTY_TYPES.find((p) => p.id === penaltyType) || TDA_PENALTY_TYPES[1];
  const seats = clamp(toNum(tableSeats, 9) || 9, 2, 10);
  const prior = Math.max(0, toNum(priorPenaltyCount, 0));
  const now = toNum(nowMs, Date.now()) || Date.now();
  const start = toNum(startedAtMs, now) || now;

  let handsRemaining = 0;
  let secondsRemaining = 0;
  let isActive = false;

  if (spec.mode === 'permanent') {
    isActive = true;
  } else if (spec.mode === 'hands') {
    const totalHands = spec.id === '1_orbit' ? seats : spec.defaultUnits;
    handsRemaining = Math.max(0, totalHands - Math.max(0, toNum(handsElapsed, 0)));
    isActive = handsRemaining > 0;
  } else {
    const elapsedSec = Math.max(0, Math.floor((now - start) / 1000));
    secondsRemaining = Math.max(0, spec.defaultUnits - elapsedSec);
    isActive = secondsRemaining > 0;
  }

  let sittingOutBanner = 'Penalty Served';
  if (spec.mode === 'permanent') {
    sittingOutBanner = 'DISQUALIFIED — Do Not Deal';
  } else if (isActive && spec.mode === 'hands') {
    sittingOutBanner = `PENALTY — Sitting Out (${handsRemaining} Hand${handsRemaining === 1 ? '' : 's'} Left)`;
  } else if (isActive && spec.mode === 'time') {
    const mins = Math.ceil(secondsRemaining / 60);
    sittingOutBanner = `PENALTY — Sitting Out (${mins} Min Left)`;
  }

  return {
    penalty_type: spec.id,
    penalty_label: spec.label,
    mode: spec.mode,
    is_active: isActive,
    hands_remaining: handsRemaining,
    seconds_remaining: secondsRemaining,
    sitting_out_banner: sittingOutBanner,
    prior_penalty_count: prior,
    repeat_offender_flag: prior >= 1,
    reason: String(reason || '').slice(0, 200),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. AUTOMATED ALTERNATE SEAT-HOLD TIMER & LOBBY CALL-UP
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateAlternateSeatHoldQueue(alternates = [], rawOpts) {
  const { holdSeconds = 180, openSeats = 1, nowMs = Date.now() } = asObj(rawOpts);
  const now = toNum(nowMs, Date.now()) || Date.now();
  const hold = clamp(toNum(holdSeconds, 180) || 180, 30, 900);
  const seats = Math.max(0, toNum(openSeats, 0));
  const list = asObjArray(alternates);

  const activeHolds = [];
  const expiredHolds = [];
  const waiting = [];

  for (const alt of list) {
    if (alt.status === 'called' && alt.called_at_ms) {
      const elapsed = Math.max(0, Math.floor((now - toNum(alt.called_at_ms, now)) / 1000));
      const remaining = Math.max(0, hold - elapsed);
      if (remaining > 0) {
        activeHolds.push({ ...alt, remaining_seconds: remaining, expired: false });
      } else {
        expiredHolds.push({ ...alt, remaining_seconds: 0, expired: true });
      }
    } else if (alt.status === 'waiting' || !alt.status) {
      waiting.push(alt);
    }
  }

  waiting.sort((a, b) => (Number(a.queue_position) || 99999) - (Number(b.queue_position) || 99999));
  const availableSlots = Math.max(0, seats - activeHolds.length);
  const nextToCall = waiting.slice(0, availableSlots);

  const lobbyBannerItems = activeHolds.map((h) => ({
    player_name: h.player_name || 'Alternate',
    table_number: h.reserved_table || null,
    seat_number: h.reserved_seat || null,
    remaining_seconds: h.remaining_seconds,
    banner_text: `${h.player_name || 'Alternate'} — Claim Seat Within ${Math.ceil(h.remaining_seconds / 60)}m`,
  }));

  return {
    hold_seconds: hold,
    active_holds: activeHolds,
    expired_holds: expiredHolds,
    next_alternates_to_call: nextToCall,
    waiting_count: waiting.length,
    lobby_banner_items: lobbyBannerItems,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. MULTI-ROOM / BALLROOM ZONE-AWARE TABLE BREAKING
// ═══════════════════════════════════════════════════════════════════════════

export function planZoneAwareTableBreakOrder(zones = [], tables = []) {
  const validZones = asObjArray(zones);
  const zoneList = validZones.length > 0
    ? validZones
    : [{ id: 'main', name: 'Main Poker Room', break_priority: 2, release_deadline: null }];
  const zoneMap = Object.fromEntries(zoneList.map((z) => [String(z.id ?? 'main'), z]));
  const activeTables = asObjArray(tables).filter((t) => toNum(t.active_players, 0) > 0);

  const breakOrder = [...activeTables]
    .map((t) => {
      const z = zoneMap[String(t.zone_id || 'main')] || zoneList[0];
      return {
        table_number: toNum(t.table_number, 0),
        zone_id: String(z.id ?? 'main'),
        zone_name: z.name || String(z.id ?? 'main'),
        break_priority: toNum(z.break_priority, 99) || 99,
        active_players: toNum(t.active_players, 0),
        max_seats: Math.max(2, toNum(t.max_seats, 9) || 9),
      };
    })
    .sort((a, b) => (a.break_priority - b.break_priority) || (a.active_players - b.active_players) || (b.table_number - a.table_number));

  const zoneHeatMap = zoneList.map((z) => {
    const zId = String(z.id ?? 'main');
    const zTables = activeTables.filter((t) => String(t.zone_id || 'main') === zId);
    const totalPlayers = zTables.reduce((s, t) => s + toNum(t.active_players, 0), 0);
    const totalCapacity = zTables.reduce((s, t) => s + Math.max(2, toNum(t.max_seats, 9) || 9), 0);
    const occupancyPct = totalCapacity > 0 ? Math.round((totalPlayers / totalCapacity) * 100) : 0;
    return {
      zone_id: zId,
      zone_name: z.name || zId,
      break_priority: toNum(z.break_priority, 99) || 99,
      release_deadline: z.release_deadline || null,
      active_tables: zTables.length,
      active_players: totalPlayers,
      total_capacity: totalCapacity,
      occupancy_pct: occupancyPct,
      ready_to_release: zTables.length === 0,
    };
  });

  return {
    break_order: breakOrder,
    next_table_to_break: breakOrder[0] || null,
    zone_heat_map: zoneHeatMap,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. LIVE MIXED-GAME ROTATION ENGINE
// ═══════════════════════════════════════════════════════════════════════════

export const WAVE5_MIXED_GAME_ROTATIONS = {
  horse: ['Limit Hold\'em', 'Omaha Hi-Lo 8', 'Razz', 'Seven Card Stud', 'Stud Hi-Lo 8'],
  '8_game': [
    'Limit 2-7 Triple Draw',
    'Limit Hold\'em',
    'Omaha Hi-Lo 8',
    'Razz',
    'Seven Card Stud',
    'Stud Hi-Lo 8',
    'No-Limit Hold\'em',
    'Pot-Limit Omaha',
  ],
  '10_game': [
    'Limit 2-7 Triple Draw',
    'Limit Hold\'em',
    'Omaha Hi-Lo 8',
    'Razz',
    'Seven Card Stud',
    'Stud Hi-Lo 8',
    'No-Limit Hold\'em',
    'Pot-Limit Omaha',
    'No-Limit 2-7 Single Draw',
    'Badugi',
  ],
  torse: ['Limit 2-7 Triple Draw', 'Omaha Hi-Lo 8', 'Razz', 'Seven Card Stud', 'Stud Hi-Lo 8'],
  mixed_nlh_plo: ['No-Limit Hold\'em', 'Pot-Limit Omaha'],
  dealers_choice: ['Dealer\'s Choice'],
};

export function computeMixedGameRotationState(rawOpts) {
  const {
    rotationKey = 'horse',
    customGames = null,
    mode = 'hands',
    handsPerGame = 8,
    minutesPerGame = 30,
    currentHandNumber = 1,
    elapsedMinutes = 0,
    dealerSelectedGame = '',
  } = asObj(rawOpts);
  const key = String(rotationKey || 'horse').toLowerCase();
  const validCustom = Array.isArray(customGames)
    ? customGames.filter((g) => g != null && String(g).trim() !== '').map(String)
    : [];
  const games = validCustom.length > 0
    ? validCustom
    : (WAVE5_MIXED_GAME_ROTATIONS[key] || WAVE5_MIXED_GAME_ROTATIONS.horse);

  if (key === 'dealers_choice' && dealerSelectedGame) {
    return {
      rotation_key: key,
      mode: 'dealers_choice',
      active_game: String(dealerSelectedGame),
      next_game: 'Next Button Choice',
      game_index: 0,
      unit_in_game: 1,
      units_per_game: 1,
      units_remaining: 0,
      orbit_label: `Dealer's Choice: ${dealerSelectedGame}`,
      games,
    };
  }

  if (mode === 'minutes') {
    const step = Math.max(1, toNum(minutesPerGame, 30) || 30);
    const elapsed = Math.max(0, toNum(elapsedMinutes, 0));
    const gameIdx = Math.floor(elapsed / step) % games.length;
    const nextIdx = (gameIdx + 1) % games.length;
    const minInGame = (elapsed % step) + 1;
    const minRemaining = Math.max(0, step - (elapsed % step));
    return {
      rotation_key: key,
      mode: 'minutes',
      active_game: games[gameIdx],
      next_game: games[nextIdx],
      game_index: gameIdx,
      unit_in_game: minInGame,
      units_per_game: step,
      units_remaining: minRemaining,
      orbit_label: `${games[gameIdx]} (${minRemaining}m Left — Next: ${games[nextIdx]})`,
      games,
    };
  }

  const perGame = Math.max(1, toNum(handsPerGame, 8) || 8);
  const hand = Math.max(1, toNum(currentHandNumber, 1) || 1);
  const zeroBased = hand - 1;
  const gameIdx = Math.floor(zeroBased / perGame) % games.length;
  const nextIdx = (gameIdx + 1) % games.length;
  const handInGame = (zeroBased % perGame) + 1;
  const handsRemaining = perGame - handInGame;
  return {
    rotation_key: key,
    mode: 'hands',
    active_game: games[gameIdx],
    next_game: games[nextIdx],
    game_index: gameIdx,
    unit_in_game: handInGame,
    units_per_game: perGame,
    units_remaining: handsRemaining,
    orbit_label: `${games[gameIdx]} — Hand ${handInGame} Of ${perGame} (Next: ${games[nextIdx]})`,
    games,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. PHYSICAL CHIP-SET INVENTORY & DENOMINATION SHORTFALL GUARD
// ═══════════════════════════════════════════════════════════════════════════

export function auditPhysicalChipInventory(rawOpts) {
  const {
    projectedEntries = 100,
    projectedReentries = 25,
    projectedAddons = 0,
    startingStackBreakdown = { 100: 10, 500: 6, 1000: 11, 5000: 3 },
    addonBreakdown = {},
    vaultInventory = {},
    colorUpBufferPct = 15,
  } = asObj(rawOpts);
  const ssb = asObj(startingStackBreakdown);
  const ab = asObj(addonBreakdown);
  const vi = asObj(vaultInventory);
  const totalBuyinStacks = Math.max(0, toNum(projectedEntries, 0)) + Math.max(0, toNum(projectedReentries, 0));
  const addons = Math.max(0, toNum(projectedAddons, 0));
  const bufferMult = 1 + (Math.max(0, toNum(colorUpBufferPct, 0)) / 100);

  const denoms = new Set([
    ...Object.keys(ssb),
    ...Object.keys(ab),
    ...Object.keys(vi),
  ]);

  const requiredByDenom = {};
  const shortfallByDenom = {};
  const adjustments = [];
  let sufficient = true;

  for (const d of Array.from(denoms).sort((a, b) => toNum(a, 0) - toNum(b, 0))) {
    const perStack = Math.max(0, toNum(ssb[d], 0));
    const perAddon = Math.max(0, toNum(ab[d], 0));
    const baseReq = (perStack * totalBuyinStacks) + (perAddon * addons);
    const reqWithBuffer = Math.ceil(baseReq * bufferMult);
    const available = Math.max(0, toNum(vi[d], 0));
    const shortfall = Math.max(0, reqWithBuffer - available);
    requiredByDenom[d] = reqWithBuffer;
    shortfallByDenom[d] = shortfall;
    if (shortfall > 0) {
      sufficient = false;
      adjustments.push(`Short ${shortfall.toLocaleString('en-US')} X T${d} Chips (Need ${reqWithBuffer.toLocaleString('en-US')}, Vault Has ${available.toLocaleString('en-US')})`);
    }
  }

  return {
    total_stacks_projected: totalBuyinStacks,
    sufficient,
    required_by_denom: requiredByDenom,
    shortfall_by_denom: shortfallByDenom,
    recommended_adjustments: adjustments,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. LIVE GUARANTEE OVERLAY RISK & SATELLITE FEEDER FORECASTER
// ═══════════════════════════════════════════════════════════════════════════

export function forecastGuaranteeOverlayAndFeeders(rawOpts) {
  const {
    guaranteedPool = 0,
    buyinPrizeContribution = 0,
    currentEntries = 0,
    flightsCompleted = 1,
    totalFlights = 3,
    satelliteSeatRatio = 10,
  } = asObj(rawOpts);
  const gtdCents = Math.max(0, toCents(guaranteedPool));
  const perEntryCents = Math.max(0, toCents(buyinPrizeContribution));
  const entries = Math.max(0, toNum(currentEntries, 0));
  const doneFlights = Math.max(1, toNum(flightsCompleted, 1) || 1);
  const allFlights = Math.max(doneFlights, toNum(totalFlights, 1) || 1);
  const satRatio = Math.max(2, toNum(satelliteSeatRatio, 10) || 10);

  const currentPoolCents = entries * perEntryCents;
  const avgPerFlight = entries / doneFlights;
  // Later flights (Day 1C / Turbo) historically draw ~15% heavier than early flights
  const remainingFlights = Math.max(0, allFlights - doneFlights);
  const projectedFinalEntries = Math.round(entries + (remainingFlights * avgPerFlight * 1.15));
  const projectedPoolCents = projectedFinalEntries * perEntryCents;

  const currentOverlayCents = Math.max(0, gtdCents - currentPoolCents);
  const projectedOverlayCents = Math.max(0, gtdCents - projectedPoolCents);
  const coveragePct = gtdCents > 0 ? Math.round((currentPoolCents / gtdCents) * 1000) / 10 : 100;
  const projectedCoveragePct = gtdCents > 0 ? Math.round((projectedPoolCents / gtdCents) * 1000) / 10 : 100;

  const seatsNeeded = (projectedOverlayCents > 0 && perEntryCents > 0)
    ? Math.ceil(projectedOverlayCents / perEntryCents)
    : 0;
  const riskLevel = projectedOverlayCents === 0
    ? 'low'
    : (projectedCoveragePct >= 85 ? 'moderate' : 'high');

  return {
    guaranteed_pool: fromCents(gtdCents),
    current_prize_pool: fromCents(currentPoolCents),
    projected_final_entries: projectedFinalEntries,
    projected_prize_pool: fromCents(projectedPoolCents),
    coverage_pct: coveragePct,
    projected_coverage_pct: projectedCoveragePct,
    current_overlay_dollars: fromCents(currentOverlayCents),
    projected_overlay_dollars: fromCents(projectedOverlayCents),
    recommended_turbo_satellite_seats: seatsNeeded,
    recommended_satellite_entries_estimate: seatsNeeded * satRatio,
    risk_level: riskLevel,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. AUTO-TARGETED "FIND MY SEAT" DISPATCH & LOOKUP
// ═══════════════════════════════════════════════════════════════════════════

export function buildSeatMoveNotifications(priorSeats = [], nextSeats = [], rawOpts) {
  const { eventLabel = 'Tournament' } = asObj(rawOpts);
  const priorMap = new Map();
  for (const s of asObjArray(priorSeats)) {
    if (s.player_id) priorMap.set(String(s.player_id), s);
  }
  const notifications = [];
  let unchangedCount = 0;

  for (const next of asObjArray(nextSeats)) {
    if (!next.player_id) continue;
    const prev = priorMap.get(String(next.player_id));
    const moved = !prev
      || Number(prev.table_number) !== Number(next.table_number)
      || Number(prev.seat_number) !== Number(next.seat_number);
    if (!moved) {
      unchangedCount += 1;
      continue;
    }
    notifications.push({
      player_id: String(next.player_id),
      player_name: next.player_name || 'Player',
      from_table: prev?.table_number ?? null,
      from_seat: prev?.seat_number ?? null,
      to_table: Number(next.table_number) || 0,
      to_seat: Number(next.seat_number) || 0,
      zone_name: next.zone_name || 'Main Room',
      message: `${eventLabel}: Move To Table ${next.table_number}, Seat ${next.seat_number}${next.zone_name ? ` (${next.zone_name})` : ''}.`,
    });
  }

  return {
    moved_count: notifications.length,
    unchanged_count: unchangedCount,
    notifications,
  };
}

export function findPlayerSeatAssignment(seats = [], query = '') {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  return asObjArray(seats)
    .filter((s) => {
      const name = String(s.player_name || '').toLowerCase();
      const code = String(s.seat_code || s.player_id || '').toLowerCase();
      return name.includes(q) || code.includes(q);
    })
    .slice(0, 20)
    .map((s) => ({
      player_id: s.player_id || null,
      player_name: s.player_name || 'Player',
      table_number: toNum(s.table_number, 0),
      seat_number: toNum(s.seat_number, 0),
      zone_name: s.zone_name || 'Main Room',
      chip_count: toNum(s.chip_count, 0),
    }));
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. FAST-TRACK SELF-SERVICE PRE-REGISTRATION & DIGITAL MEDIA WAIVER
// ═══════════════════════════════════════════════════════════════════════════

export function buildPreRegistrationFastTrackToken(rawOpts) {
  const {
    venueId,
    tournamentId,
    playerName,
    flightLabel = 'Flight A',
    waiverAccepted = false,
    waiverVersion = 'TDA-2026-V1',
    buyinAmount = 0,
  } = asObj(rawOpts);
  const payload = `${venueId || ''}|${tournamentId || ''}|${String(playerName || '').trim().toUpperCase()}|${flightLabel}|${waiverVersion}`;
  const sig = simpleHashHex(payload).slice(0, 8);
  const tokenCode = `PREREG-${sig.slice(0, 4)}-${sig.slice(4, 8)}`;
  return {
    token_code: tokenCode,
    venue_id: String(venueId || ''),
    tournament_id: String(tournamentId || ''),
    player_name: String(playerName || '').trim(),
    flight_label: String(flightLabel || 'Flight A'),
    waiver_accepted: Boolean(waiverAccepted),
    waiver_version: String(waiverVersion),
    buyin_amount: fromCents(toCents(buyinAmount)),
    cage_fast_track_ready: Boolean(waiverAccepted && playerName && tournamentId),
  };
}

export function verifyPreRegistrationFastTrackToken(token = {}) {
  if (!token || typeof token !== 'object' || Array.isArray(token) || !token.token_code) {
    return { valid: false, reason: 'Missing Pre-Registration Token Code' };
  }
  const expected = buildPreRegistrationFastTrackToken({
    venueId: token.venue_id,
    tournamentId: token.tournament_id,
    playerName: token.player_name,
    flightLabel: token.flight_label,
    waiverAccepted: token.waiver_accepted,
    waiverVersion: token.waiver_version,
    buyinAmount: token.buyin_amount,
  });
  if (expected.token_code !== String(token.token_code).trim().toUpperCase()) {
    return { valid: false, reason: 'Token Checksum Mismatch' };
  }
  if (!token.waiver_accepted) {
    return { valid: false, reason: 'Digital Media Waiver Not Signed' };
  }
  return { valid: true, reason: 'Verified For 5-Second Cage Fast-Track', token_code: expected.token_code };
}

// ═══════════════════════════════════════════════════════════════════════════
// 10. TAG-TEAM / PAIRS EVENT MODE & PRE-FINAL-TABLE ACTION-SWAP REGISTRY
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateTagTeamRosterState(rawOpts) {
  const {
    teamId,
    members = [],
    activeMemberId = null,
    swapHistory = [],
    mandatoryMinSwaps = 1,
  } = asObj(rawOpts);
  const roster = asObjArray(members).filter((m) => m.id);
  const validSize = roster.length >= 2 && roster.length <= 4;
  const active = roster.find((m) => String(m.id) === String(activeMemberId)) || roster[0] || null;
  const swaps = Array.isArray(swapHistory) ? swapHistory.length : 0;
  const minSwaps = Math.max(0, toNum(mandatoryMinSwaps, 0));
  return {
    team_id: String(teamId || ''),
    valid_roster_size: validSize,
    member_count: roster.length,
    active_member_id: active?.id || null,
    active_player_name: active?.name || 'Unassigned',
    swaps_completed: swaps,
    mandatory_min_swaps: minSwaps,
    compliance_ok: validSize && swaps >= minSwaps,
  };
}

export function buildPreFinalTableActionSwaps(swaps = [], totalPayoutDollars = 0) {
  const list = asObjArray(swaps);
  let totalPct = 0;
  const normalized = [];
  for (const s of list) {
    const pct = Math.max(0, toNum(s.share_pct, 0));
    totalPct += pct;
    normalized.push({
      recipient_name: String(s.recipient_name || 'Backer'),
      share_pct: Math.round(pct * 100) / 100,
    });
  }
  const valid = totalPct <= 100.0001;
  const payoutCents = Math.max(0, toCents(totalPayoutDollars));
  const recipients = normalized.map((n) => ({
    ...n,
    gross_amount: fromCents(Math.round((payoutCents * n.share_pct) / 100)),
  }));
  const allocatedCents = recipients.reduce((acc, r) => acc + toCents(r.gross_amount), 0);
  const playerRetainedCents = Math.max(0, payoutCents - allocatedCents);
  return {
    valid,
    total_allocated_pct: Math.round(totalPct * 100) / 100,
    player_retained_pct: Math.max(0, Math.round((100 - totalPct) * 100) / 100),
    player_retained_amount: fromCents(playerRetainedCents),
    form_5754_recipients: recipients,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 11. 1-CLICK HENDON MOB / GPI / POKERATLAS OFFICIAL RESULTS EXPORT
// ═══════════════════════════════════════════════════════════════════════════

export function buildOfficialResultsExports(rawTournament, entries = []) {
  const tournament = asObj(rawTournament);
  const tName = tournament.name || 'Tournament';
  const eventDate = tournament.event_date || tournament.scheduled_start || '';
  const currency = String(tournament.currency || 'USD').toUpperCase();
  const list = asObjArray(entries)
    .filter((e) => toNum(e.finish_position, 0) > 0)
    .sort((a, b) => (toNum(a.finish_position, 99999) || 99999) - (toNum(b.finish_position, 99999) || 99999));

  let anonymizedCount = 0;
  const rows = list.map((e) => {
    const isAnon = Boolean(e.privacy_opt_out || e.anonymous_results);
    if (isAnon) anonymizedCount += 1;
    return {
      place: Number(e.finish_position),
      player_name: isAnon ? `Anonymous Player #${e.finish_position}` : String(e.player_name || 'Unknown'),
      country: String(e.country || 'US').toUpperCase(),
      payout: fromCents(toCents(e.payout_amount || 0)),
      bounties: fromCents(toCents(e.bounty_payout || 0)),
      currency,
    };
  });

  const header = ['Place', 'Player Name', 'Country', 'Payout', 'Bounties', 'Currency', 'Event', 'Date'].join(',');
  const csvLines = rows.map((r) => [
    r.place,
    csvCell(r.player_name),
    r.country,
    r.payout.toFixed(2),
    r.bounties.toFixed(2),
    r.currency,
    csvCell(tName),
    csvCell(eventDate),
  ].join(','));

  return {
    hendon_mob_csv: [header, ...csvLines].join('\n'),
    gpi_json: {
      event_name: tName,
      event_date: eventDate,
      currency,
      total_entries: Number(tournament.total_entries) || list.length,
      prize_pool: fromCents(toCents(tournament.prize_pool || 0)),
      results: rows,
    },
    result_count: rows.length,
    anonymized_count: anonymizedCount,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 12. OFFLINE-FIRST MUTATION QUEUE RECONCILER + TD HOTKEYS & VOICE PACK
// ═══════════════════════════════════════════════════════════════════════════

export const TD_KEYBOARD_SHORTCUTS = [
  { key: 'Space', action: 'toggle_clock', label: 'Pause / Resume Clock' },
  { key: 'B', action: 'open_bust_modal', label: 'Bust Player' },
  { key: 'M', action: 'open_move_seat', label: 'Move Player Seat' },
  { key: 'H', action: 'toggle_hand_for_hand', label: 'Toggle Hand-For-Hand' },
  { key: 'A', action: 'open_announcement', label: 'Broadcast Announcement' },
  { key: 'F', action: 'open_floor_dispatch', label: 'Open Floor Dispatch Queue' },
];

export const TD_VOICE_ANNOUNCEMENT_TEMPLATES = [
  { id: 'shuffle_up', label: 'Shuffle Up And Deal', text: 'Players, Take Your Seats. Dealers, Shuffle Up And Deal.' },
  { id: 'break_2m', label: 'Break In 2 Minutes', text: 'Attention Players, Color-Up Break Begins In Two Minutes.' },
  { id: 'hand_for_hand', label: 'Hand-For-Hand Active', text: 'We Are Now On The Money Bubble. Dealers, Hold All Decks For Hand-For-Hand Play.' },
  { id: 'in_the_money', label: 'In The Money', text: 'Congratulations Players, You Are Officially In The Money.' },
  { id: 'bag_and_tag', label: 'Bag And Tag', text: 'Play Has Concluded For The Flight. Please Remain Seated To Verify And Sign Your Chip Bag.' },
];

export function reconcileOfflineMutationQueue(queue = []) {
  const seen = new Map();
  let deduplicatedCount = 0;
  const conflicts = [];

  const sorted = [...(Array.isArray(queue) ? queue : [])]
    .filter((m) => m && typeof m === 'object')
    .sort((a, b) => (Number(a.client_ts) || 0) - (Number(b.client_ts) || 0));

  for (const item of sorted) {
    const key = String(item.idempotency_key || `${item.action}|${item.entity_id || ''}|${item.client_ts || 0}`);
    if (seen.has(key)) {
      deduplicatedCount += 1;
      continue;
    }
    if (item.expected_version != null && item.server_version != null && item.expected_version !== item.server_version) {
      conflicts.push({ ...item, reason: 'Version Mismatch During Offline Replay' });
      continue;
    }
    seen.set(key, item);
  }

  return {
    replay_batch: Array.from(seen.values()),
    deduplicated_count: deduplicatedCount,
    conflict_count: conflicts.length,
    conflicts,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 13. AUTOMATED CAGE SHIFT-HANDOFF & DUAL-CUSTODY VAULT LEDGER
// ═══════════════════════════════════════════════════════════════════════════

export function reconcileCageShiftHandoff(rawOpts) {
  const {
    openingCash = 0,
    buyinsCash = 0,
    payoutsCash = 0,
    bountyLammersIssued = 0,
    bountyLammersRedeemed = 0,
    promoVouchersValue = 0,
    physicalCountedCash = 0,
    outgoingCashier = '',
    incomingCashier = '',
    varianceThreshold = 5,
  } = asObj(rawOpts);
  const expectedCents = toCents(openingCash) + toCents(buyinsCash) - toCents(payoutsCash);
  const countedCents = toCents(physicalCountedCash);
  const varianceCents = countedCents - expectedCents;
  const thresholdCents = toCents(Math.abs(toNum(varianceThreshold, 5)));
  const requiresOverride = Math.abs(varianceCents) > thresholdCents;
  const dualSigned = Boolean(outgoingCashier && incomingCashier && outgoingCashier !== incomingCashier);

  return {
    expected_cash: fromCents(expectedCents),
    physical_counted_cash: fromCents(countedCents),
    variance_dollars: fromCents(varianceCents),
    bounty_lammers_outstanding: Math.max(0, toNum(bountyLammersIssued, 0) - toNum(bountyLammersRedeemed, 0)),
    promo_vouchers_value: fromCents(toCents(promoVouchersValue)),
    requires_supervisor_override: requiresOverride,
    dual_custody_verified: dualSigned && !requiresOverride,
    status: !dualSigned ? 'awaiting_dual_signoff' : (requiresOverride ? 'supervisor_override_required' : 'balanced'),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 14. PROACTIVE CASH-FLOOR SURGE PREDICTOR
// ═══════════════════════════════════════════════════════════════════════════

export function predictCashFloorSurgeFromTournament(rawOpts) {
  const {
    activePlayers = 0,
    totalEntries = 0,
    minutesToLateRegClose = 60,
    playersToBubble = 20,
    historicalCashConversionRate = 0.28,
    avgSeatsPerCashTable = 9,
  } = asObj(rawOpts);
  const active = Math.max(0, toNum(activePlayers, 0));
  const minsLate = Math.max(0, toNum(minutesToLateRegClose, 0));
  const toBubble = Math.max(0, toNum(playersToBubble, 0));
  const conv = clamp(toNum(historicalCashConversionRate, 0.28) || 0.28, 0.05, 0.85);
  const seatsPerTable = clamp(toNum(avgSeatsPerCashTable, 9) || 9, 6, 10);

  let bustRate30m = 0.12;
  if (minsLate <= 30) bustRate30m = 0.22;
  if (toBubble <= 5 && active > 15) bustRate30m = 0.28;

  const projectedBustWave = Math.round(active * bustRate30m);
  const projectedCashSignups = Math.round(projectedBustWave * conv);
  const tablesToOpen = projectedCashSignups >= 6 ? Math.ceil(projectedCashSignups / seatsPerTable) : 0;
  const dealersFreed = Math.floor(projectedBustWave / seatsPerTable);
  const urgency = tablesToOpen >= 3 ? 'high' : (tablesToOpen >= 1 ? 'moderate' : 'low');

  return {
    total_entries: Math.max(active, Number(totalEntries) || 0),
    projected_bust_wave_30m: projectedBustWave,
    projected_cash_signups: projectedCashSignups,
    recommended_cash_tables_to_open: tablesToOpen,
    dealers_freed_from_breaks: dealersFreed,
    urgency_level: urgency,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 15. CONFIGURABLE PLAYER-OF-THE-SERIES (POTS) / POY POINTS ENGINE
// ═══════════════════════════════════════════════════════════════════════════

export function computeSeriesLeaderboardPoints(eventResults = [], rawOpts) {
  const { formula = 'wsop_weighted', bountyPointsEach = 5, day2BagBonus = 10 } = asObj(rawOpts);
  const bountyPts = toNum(bountyPointsEach, 0);
  const day2Bonus = toNum(day2BagBonus, 0);
  const byPlayer = new Map();
  for (const r of asObjArray(eventResults)) {
    if (!r.player_id) continue;
    const pid = String(r.player_id);
    const finish = Math.max(1, toNum(r.finish_position, 999) || 999);
    const field = Math.max(finish, toNum(r.field_size, 20) || 20);
    const buyin = Math.max(1, toNum(r.buyin_amount, 100) || 100);
    const bounties = Math.max(0, toNum(r.bounties_won, 0));
    const baggedDay2 = Boolean(r.bagged_day2);
    const cashCents = toCents(r.payout_amount || 0);

    let pts = 0;
    if (formula === 'flat_finish') {
      pts = Math.max(1, 100 - ((finish - 1) * 8));
    } else if (formula === 'bounty_bonus') {
      pts = Math.max(5, Math.round(Math.sqrt(field) * (10 / Math.sqrt(finish)))) + (bounties * bountyPts);
    } else {
      // WSOP / GPI style buyin & field-weighted formula
      pts = Math.round((Math.sqrt(field * Math.log10(buyin + 10)) * 10) / Math.sqrt(finish));
    }
    if (baggedDay2) pts += day2Bonus;

    const cur = byPlayer.get(pid) || {
      player_id: pid,
      player_name: r.player_name || 'Player',
      points: 0,
      wins: 0,
      final_tables: 0,
      cashes: 0,
      total_payout_cents: 0,
      bounties_won: 0,
    };
    cur.points += pts;
    if (finish === 1) cur.wins += 1;
    if (finish <= 9) cur.final_tables += 1;
    if (cashCents > 0) cur.cashes += 1;
    cur.total_payout_cents += cashCents;
    cur.bounties_won += bounties;
    byPlayer.set(pid, cur);
  }

  const ranked = Array.from(byPlayer.values())
    .sort((a, b) => (b.points - a.points)
      || (b.wins - a.wins)
      || (b.final_tables - a.final_tables)
      || (b.total_payout_cents - a.total_payout_cents)
      || a.player_name.localeCompare(b.player_name))
    .map((row, idx) => ({
      rank: idx + 1,
      player_id: row.player_id,
      player_name: row.player_name,
      points: row.points,
      wins: row.wins,
      final_tables: row.final_tables,
      cashes: row.cashes,
      total_payout: fromCents(row.total_payout_cents),
      bounties_won: row.bounties_won,
    }));

  return { formula, total_players: ranked.length, standings: ranked };
}

// ═══════════════════════════════════════════════════════════════════════════
// 16. AUTOMATED "LAST-CALL FOR LATE REG" COUNTDOWN & REGULAR NUDGE
// ═══════════════════════════════════════════════════════════════════════════

export function buildLateRegLastCallCampaign(rawOpts) {
  const {
    minutesRemaining = 30,
    guaranteedPool = 0,
    currentPrizePool = 0,
    startingStack = 20000,
    currentBigBlind = 400,
    eligibleRegularIds = [],
    alreadyEnteredIds = [],
  } = asObj(rawOpts);
  const mins = Math.max(0, toNum(minutesRemaining, 0));
  const overlayCents = Math.max(0, toCents(guaranteedPool) - toCents(currentPrizePool));
  const bb = Math.max(1, toNum(currentBigBlind, 1) || 1);
  const startingBbDepth = Math.round((Math.max(0, toNum(startingStack, 0)) / bb) * 10) / 10;
  const enteredSet = new Set((Array.isArray(alreadyEnteredIds) ? alreadyEnteredIds : []).filter((x) => x != null).map(String));
  const targeted = (Array.isArray(eligibleRegularIds) ? eligibleRegularIds : [])
    .filter((x) => x != null)
    .map(String)
    .filter((id) => !enteredSet.has(id));

  const overlayPart = overlayCents > 0 ? ` — Current Overlay $${fromCents(overlayCents).toLocaleString('en-US')}` : '';
  return {
    minutes_remaining: mins,
    should_trigger_30m: mins > 15 && mins <= 30,
    should_trigger_15m: mins > 0 && mins <= 15,
    starting_bb_depth: startingBbDepth,
    overlay_dollars: fromCents(overlayCents),
    targeted_player_ids: targeted,
    lobby_banner_text: `Last Call: ${mins}m Left To Register (${startingBbDepth} BB Starting Stack${overlayPart})`,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 17. SEATING CONFLICT-OF-INTEREST & MUTUAL-SEPARATION GUARD
// ═══════════════════════════════════════════════════════════════════════════

export function auditAndResolveSeatingConflicts(seatAssignments = [], conflictPairs = [], rawOpts) {
  const { totalOpenTables = 2 } = asObj(rawOpts);
  const seats = asObjArray(seatAssignments).map((s) => ({ ...s }));
  const pairs = Array.isArray(conflictPairs) ? conflictPairs.filter(Boolean) : [];
  const openTables = Math.max(1, toNum(totalOpenTables, 1) || 1);

  const detected = [];
  const resolvedSwaps = [];
  let forcedByTableCount = 0;

  for (const pair of pairs) {
    const [aId, bId] = Array.isArray(pair) ? pair.map(String) : [String(pair?.a || ''), String(pair?.b || '')];
    if (!aId || !bId) continue;
    const seatA = seats.find((s) => String(s.player_id) === aId);
    const seatB = seats.find((s) => String(s.player_id) === bId);
    if (!seatA || !seatB || Number(seatA.table_number) !== Number(seatB.table_number)) continue;

    detected.push({ player_a: aId, player_b: bId, table_number: Number(seatA.table_number) });
    if (openTables <= 1) {
      forcedByTableCount += 1;
      continue;
    }

    // Find a safe swap partner on a different table who doesn't conflict with seatA or seatB
    const partner = seats.find((cand) => Number(cand.table_number) !== Number(seatB.table_number)
      && String(cand.player_id) !== aId
      && String(cand.player_id) !== bId);
    if (partner) {
      const oldBTable = seatB.table_number;
      const oldBSeat = seatB.seat_number;
      seatB.table_number = partner.table_number;
      seatB.seat_number = partner.seat_number;
      partner.table_number = oldBTable;
      partner.seat_number = oldBSeat;
      resolvedSwaps.push({
        moved_player_id: bId,
        swapped_with_player_id: String(partner.player_id),
        from_table: oldBTable,
        to_table: seatB.table_number,
      });
    } else {
      forcedByTableCount += 1;
    }
  }

  return {
    conflicts_detected: detected.length,
    resolved_swaps: resolvedSwaps,
    forced_by_table_count: forcedByTableCount,
    updated_seats: seats,
    audit_digest: simpleHashHex(JSON.stringify({ detected, resolvedSwaps, forcedByTableCount })),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 18. MULTI-VENUE / TOUR MASTER TEMPLATE GOVERNANCE
// ═══════════════════════════════════════════════════════════════════════════

export function validateMasterTourTemplateOverride(rawMasterTemplate, rawVenueOverride) {
  const masterTemplate = asObj(rawMasterTemplate);
  const venueOverride = asObj(rawVenueOverride);
  const lockedFields = Array.isArray(masterTemplate.locked_fields)
    ? masterTemplate.locked_fields
    : ['blind_structure', 'starting_chips', 'level_duration_minutes'];
  const violated = [];

  for (const field of lockedFields) {
    if (venueOverride[field] !== undefined && JSON.stringify(venueOverride[field]) !== JSON.stringify(masterTemplate[field])) {
      violated.push(field);
    }
  }

  const minFee = toNum(masterTemplate.min_house_fee, 0);
  const maxFee = toNum(masterTemplate.max_house_fee, 10000);
  const localFee = venueOverride.house_fee != null ? toNum(venueOverride.house_fee, 0) : toNum(masterTemplate.house_fee, 0);
  const feeWithinBounds = localFee >= minFee && localFee <= maxFee;

  const allowed = violated.length === 0 && feeWithinBounds;
  return {
    allowed,
    locked_fields_violated: violated,
    fee_within_bounds: feeWithinBounds,
    version_tag: masterTemplate.version_tag || 'TOUR-V1',
    effective_template: allowed ? { ...masterTemplate, ...venueOverride } : null,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 19. SELF-SERVICE PLAYER ANNUAL TOURNAMENT WIN/LOSS STATEMENT
// ═══════════════════════════════════════════════════════════════════════════

export function buildAnnualPlayerWinLossStatement(rawOpts) {
  const { playerName = 'Player', taxYear = 2026, entries = [] } = asObj(rawOpts);
  const yr = toNum(taxYear, 2026) || 2026;
  const list = asObjArray(entries);

  let buyinCents = 0;
  let rebuyCents = 0;
  let addonCents = 0;
  let bountyCents = 0;
  let cashCents = 0;
  let w2gCount = 0;

  const rows = [];
  for (const e of list) {
    const b = toCents(e.buyin_amount || 0);
    const rb = toCents(e.rebuy_amount || 0);
    const ad = toCents(e.addon_amount || 0);
    const bn = toCents(e.bounty_payout || 0);
    const cs = toCents(e.payout_amount || 0);
    buyinCents += b;
    rebuyCents += rb;
    addonCents += ad;
    bountyCents += bn;
    cashCents += cs;
    const netEventCents = (cs + bn) - (b + rb + ad);
    if (netEventCents >= 500000) w2gCount += 1;
    rows.push({
      date: e.event_date || '',
      event: e.tournament_name || 'Tournament',
      total_in: fromCents(b + rb + ad),
      total_out: fromCents(cs + bn),
      net: fromCents(netEventCents),
    });
  }

  const totalInCents = buyinCents + rebuyCents + addonCents;
  const totalOutCents = cashCents + bountyCents;
  const netCents = totalOutCents - totalInCents;

  const csvHeader = 'Date,Event,Total Buy-Ins,Total Payouts,Net Profit/Loss';
  const csvBody = rows.map((r) => [
    csvCell(r.date),
    csvCell(r.event),
    r.total_in.toFixed(2),
    r.total_out.toFixed(2),
    r.net.toFixed(2),
  ].join(','));

  return {
    player_name: String(playerName),
    tax_year: yr,
    total_events: rows.length,
    total_buyins: fromCents(buyinCents),
    total_rebuys: fromCents(rebuyCents),
    total_addons: fromCents(addonCents),
    total_bounties_won: fromCents(bountyCents),
    total_cashes: fromCents(cashCents),
    net_profit_loss: fromCents(netCents),
    w2g_qualifying_count: w2gCount,
    csv_export: [csvHeader, ...csvBody].join('\n'),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 20. PRE-FLIGHT TOURNAMENT HARDWARE READINESS EVALUATOR
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateTournamentHardwareReadiness(rawOpts) {
  const {
    tablets = [],
    wallTvs = [],
    printers = [],
    minBatteryPct = 25,
    maxHeartbeatStaleSec = 120,
  } = asObj(rawOpts);
  const minBatt = toNum(minBatteryPct, 25);
  const maxStale = toNum(maxHeartbeatStaleSec, 120);
  const tabletList = asObjArray(tablets);
  const tvList = asObjArray(wallTvs);
  const printerList = asObjArray(printers);
  const lowBatteryTablets = [];
  const offlineTablets = [];
  const offlineTvs = [];
  const printerAlerts = [];

  for (const t of tabletList) {
    if (toNum(t.heartbeat_age_sec, 0) > maxStale || t.online === false) {
      offlineTablets.push(t);
    } else if (t.battery_pct != null && toNum(t.battery_pct, 100) < minBatt) {
      lowBatteryTablets.push(t);
    }
  }

  for (const tv of tvList) {
    if (toNum(tv.heartbeat_age_sec, 0) > maxStale || tv.online === false) {
      offlineTvs.push(tv);
    }
  }

  for (const pr of printerList) {
    if (pr.online === false || pr.paper_low === true) {
      printerAlerts.push(pr);
    }
  }

  const totalDevices = tabletList.length + tvList.length + printerList.length;
  const issues = lowBatteryTablets.length + offlineTablets.length + offlineTvs.length + printerAlerts.length;
  const healthy = Math.max(0, totalDevices - issues);
  const score = totalDevices > 0 ? Math.round((healthy / totalDevices) * 100) : 100;

  return {
    overall_ready: issues === 0,
    readiness_score_pct: score,
    total_devices: totalDevices,
    low_battery_tablets: lowBatteryTablets,
    offline_tablets: offlineTablets,
    offline_tvs: offlineTvs,
    printer_alerts: printerAlerts,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 21. LIVE BREAK CHIP-COUNT VERIFICATION QUEUE
// ═══════════════════════════════════════════════════════════════════════════

export function reconcileBreakChipCounts(submissions = [], rawOpts) {
  const { totalChipsInPlay = 0, tolerancePct = 2 } = asObj(rawOpts);
  const tol = Math.max(0, toNum(tolerancePct, 2));
  const list = asObjArray(submissions);
  let verifiedCount = 0;
  let pendingCount = 0;
  let reportedTotal = 0;

  const normalized = list.map((s) => {
    const chips = Math.max(0, toNum(s.chip_count, 0));
    const verified = Boolean(s.dealer_verified);
    if (verified) verifiedCount += 1;
    else pendingCount += 1;
    reportedTotal += chips;
    return {
      player_id: s.player_id || null,
      player_name: s.player_name || 'Player',
      table_number: toNum(s.table_number, 0),
      chip_count: chips,
      dealer_verified: verified,
      badge: verified ? 'Dealer-Verified' : 'Pending Dealer Confirm',
    };
  });

  const expected = Math.max(0, toNum(totalChipsInPlay, 0));
  const variance = reportedTotal - expected;
  const variancePct = expected > 0 ? Math.abs(variance / expected) * 100 : 0;
  const topStacks = [...normalized].sort((a, b) => b.chip_count - a.chip_count).slice(0, 10);

  return {
    verified_count: verifiedCount,
    pending_count: pendingCount,
    reported_total_chips: reportedTotal,
    expected_total_chips: expected,
    chip_variance: variance,
    variance_pct: Math.round(variancePct * 100) / 100,
    within_tolerance: expected === 0 || variancePct <= tol,
    top_stacks: topStacks,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 22. FINAL-TABLE DEAL / CHOP NEGOTIATION SUITE
// ═══════════════════════════════════════════════════════════════════════════

function computeExactIcmShares(stacks, payouts) {
  const n = stacks.length;
  const total = stacks.reduce((s, x) => s + x, 0);
  if (n === 0 || total <= 0) return [];
  const paid = Math.min(payouts.length, n);
  const size = 1 << n;
  const f = new Float64Array(size);
  const chipsIn = new Float64Array(size);
  const finishedCount = new Uint8Array(size);
  f[0] = 1;

  for (let mask = 1; mask < size; mask += 1) {
    const low = mask & -mask;
    const idx = 31 - Math.clz32(low);
    const rest = mask ^ low;
    chipsIn[mask] = chipsIn[rest] + stacks[idx];
    finishedCount[mask] = finishedCount[rest] + 1;
  }

  const expected = new Array(n).fill(0);
  for (let mask = 0; mask < size; mask += 1) {
    const prob = f[mask];
    if (prob === 0) continue;
    const pos = finishedCount[mask];
    if (pos >= paid) continue;
    const rem = total - chipsIn[mask];
    if (rem <= 0) continue;
    const prize = payouts[pos] || 0;
    for (let i = 0; i < n; i += 1) {
      const bit = 1 << i;
      if ((mask & bit) || stacks[i] <= 0) continue;
      const step = prob * (stacks[i] / rem);
      if (step === 0) continue;
      expected[i] += step * prize;
      f[mask | bit] += step;
    }
  }
  return expected;
}

function allocatePennyExact(rawAmounts, targetCents) {
  const floors = rawAmounts.map((v) => Math.floor(v * 100));
  const fracs = rawAmounts.map((v, idx) => ({ idx, frac: (v * 100) - floors[idx] }));
  let diff = targetCents - floors.reduce((s, x) => s + x, 0);
  fracs.sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < fracs.length && diff > 0; i += 1) {
    floors[fracs[i].idx] += 1;
    diff -= 1;
  }
  return floors.map(fromCents);
}

export function buildFinalTableDealComparison(rawOpts) {
  const {
    players = [],
    remainingPayouts = [],
    leftToPlayPct = 10,
    saverAmountEach = 0,
    saverCount = 0,
  } = asObj(rawOpts);
  const active = asObjArray(players).filter((p) => toNum(p.chips, 0) > 0);
  const payouts = (Array.isArray(remainingPayouts) ? remainingPayouts : [])
    .slice(0, active.length)
    .map((p) => Math.max(0, toNum(p, 0)));
  const totalPoolCents = payouts.reduce((s, p) => s + toCents(p), 0);
  const saversTotalCents = Math.max(0, toCents(saverAmountEach)) * Math.max(0, toNum(saverCount, 0));
  const afterSaversCents = Math.max(0, totalPoolCents - saversTotalCents);
  const leftPct = clamp(toNum(leftToPlayPct, 0), 0, 50);
  const leftToPlayCents = Math.round((afterSaversCents * leftPct) / 100);
  const distributableCents = Math.max(0, afterSaversCents - leftToPlayCents);

  const totalChips = active.reduce((s, p) => s + toNum(p.chips, 0), 0);
  const scaleFactor = totalPoolCents > 0 ? (distributableCents / totalPoolCents) : 0;
  const scaledPayouts = payouts.map((p) => p * scaleFactor);

  // Exact subset-DP Malmuth-Harville ICM for <= 18 players; normalized compression fallback for > 18
  const icmRaw = active.length <= 18
    ? computeExactIcmShares(active.map((p) => toNum(p.chips, 0)), scaledPayouts)
    : (() => {
      const weights = active.map((p) => (totalChips > 0 ? Math.pow(toNum(p.chips, 0) / totalChips, 0.85) : 0));
      const wSum = weights.reduce((a, b) => a + b, 0);
      return weights.map((w) => (wSum > 0 ? (w / wSum) * fromCents(distributableCents) : 0));
    })();

  const minPayout = (scaledPayouts.length > 0 && scaledPayouts.length >= active.length)
    ? Math.min(...scaledPayouts)
    : 0;
  const surplusDollars = Math.max(0, fromCents(distributableCents) - (minPayout * active.length));
  const chipChopRaw = active.map((p) => minPayout + (totalChips > 0 ? (toNum(p.chips, 0) / totalChips) * surplusDollars : 0));
  const hybridRaw = active.map((_, i) => (icmRaw[i] + chipChopRaw[i]) / 2);

  const icmExact = allocatePennyExact(icmRaw, distributableCents);
  const chipExact = allocatePennyExact(chipChopRaw, distributableCents);
  const hybridExact = allocatePennyExact(hybridRaw, distributableCents);

  const rows = active.map((p, i) => ({
    player_id: p.player_id || null,
    player_name: p.player_name || `Player ${i + 1}`,
    chips: Number(p.chips),
    chip_pct: totalChips > 0 ? Math.round((Number(p.chips) / totalChips) * 1000) / 10 : 0,
    icm_payout: icmExact[i],
    chip_chop_payout: chipExact[i],
    hybrid_payout: hybridExact[i],
  }));

  const icmSumCents = rows.reduce((s, r) => s + toCents(r.icm_payout), 0);
  return {
    total_remaining_pool: fromCents(totalPoolCents),
    savers_total: fromCents(saversTotalCents),
    left_to_play_pct: leftPct,
    left_to_play_amount: fromCents(leftToPlayCents),
    distributable_pool: fromCents(distributableCents),
    penny_exact_verified: icmSumCents === distributableCents,
    rows,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 23. 1-CLICK WINNER PRESS RELEASE & SOCIAL MEDIA RESULTS PACK
// ═══════════════════════════════════════════════════════════════════════════

export function buildWinnerPressAndSocialPack(rawOpts) {
  const {
    tournamentName = 'Main Event',
    venueName = 'Poker Room',
    totalEntries = 0,
    prizePool = 0,
    durationMinutes = 0,
    payouts = [],
    featureMoments = [],
  } = asObj(rawOpts);
  const sorted = asObjArray(payouts)
    .sort((a, b) => (toNum(a.finish_position, 999) || 999) - (toNum(b.finish_position, 999) || 999));
  const winner = sorted[0] || { player_name: 'Champion', payout_amount: 0 };
  const safeEntries = Math.max(0, Math.round(toNum(totalEntries, 0)));
  const safePoolCents = Math.max(0, toCents(prizePool));
  const poolStr = `$${fromCents(safePoolCents).toLocaleString('en-US')}`;
  const winStr = `$${fromCents(Math.max(0, toCents(winner.payout_amount || 0))).toLocaleString('en-US')}`;
  const safeDuration = Math.max(0, Math.round(toNum(durationMinutes, 0)));
  const hrs = Math.floor(safeDuration / 60);
  const mins = safeDuration % 60;
  const durLabel = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;

  const headline = `${winner.player_name || 'Champion'} Wins ${tournamentName} At ${venueName} For ${winStr}`;
  const pressRelease = `${winner.player_name || 'Champion'} topped a field of ${safeEntries} entries in the ${tournamentName} at ${venueName}, capturing the top prize of ${winStr} from a ${poolStr} prize pool after ${durLabel} of play.`;
  const socialCaption = `Champion Crowned: ${winner.player_name || 'Champion'} Wins The ${tournamentName} (${safeEntries} Entries, ${poolStr} Prize Pool) For ${winStr}!`;

  return {
    headline,
    press_release_text: pressRelease,
    social_caption: socialCaption,
    final_table_results: sorted.slice(0, 9),
    featured_highlights: (Array.isArray(featureMoments) ? featureMoments : []).slice(0, 5),
    metrics_card_json: {
      champion: winner.player_name || 'Champion',
      first_place_prize: fromCents(Math.max(0, toCents(winner.payout_amount || 0))),
      total_entries: safeEntries,
      prize_pool: fromCents(safePoolCents),
      duration: durLabel,
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 24. OWNER EVENT NET P&L & TABLE-HOUR YIELD SCORECARD
// ═══════════════════════════════════════════════════════════════════════════

export function computeOwnerEventPnlScorecard(rawOpts) {
  const {
    totalEntries = 0,
    adminFeePerEntry = 0,
    overlayAbsorbed = 0,
    addedMoney = 0,
    dealerDownCost = 0,
    floorCageLaborCost = 0,
    estimatedCashCrossoverRake = 0,
    totalTableHours = 1,
  } = asObj(rawOpts);
  const grossFeeCents = Math.max(0, toNum(totalEntries, 0)) * toCents(adminFeePerEntry);
  const crossoverCents = toCents(estimatedCashCrossoverRake);
  const grossRevenueCents = grossFeeCents + crossoverCents;

  const totalCostsCents = toCents(overlayAbsorbed)
    + toCents(addedMoney)
    + toCents(dealerDownCost)
    + toCents(floorCageLaborCost);

  const netMarginCents = grossRevenueCents - totalCostsCents;
  const marginPct = grossRevenueCents > 0 ? Math.round((netMarginCents / grossRevenueCents) * 1000) / 10 : 0;
  const tableHours = Math.max(0.5, toNum(totalTableHours, 1) || 1);
  const netPerTableHour = fromCents(Math.round(netMarginCents / tableHours));

  let grade = 'C';
  if (marginPct >= 45) grade = 'A';
  else if (marginPct >= 25) grade = 'B';
  else if (marginPct < 0) grade = 'F';

  return {
    gross_admin_fees: fromCents(grossFeeCents),
    cash_crossover_rake: fromCents(crossoverCents),
    gross_revenue: fromCents(grossRevenueCents),
    total_costs: fromCents(totalCostsCents),
    net_margin: fromCents(netMarginCents),
    margin_pct: marginPct,
    total_table_hours: tableHours,
    net_per_table_hour: netPerTableHour,
    grade,
  };
}
