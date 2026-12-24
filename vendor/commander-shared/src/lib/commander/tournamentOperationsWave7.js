/**
 * Club Commander Tournament Operations Suite — Wave 7 Pure Engines
 *
 * 100% null-safe, deterministic, penny-exact, Title-Case-clean pure ES module:
 *  1. Automated Tournament Lifecycle SMS/Push Cadence (24h · 90m Day-2 · 48h Retention)
 *  2. RFID Feature-Table Ingest Bridge (PokerGFX / Live-Stream Auto-Sync)
 *  3. Unified Tournament-To-Comp Wallet & Tier-Points Accrual
 *  4. Zero-Touch Tablet Fleet Kiosk Provisioning Profile (iPad / Android Kiosk)
 *  5. 1-Click Rolling Sit & Go Satellite Spawner (Festival Turbo Feeder)
 *  6. Phone-First Floor-Walk Companion Mode (1-Hand Supervisor Queue)
 */

function asObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function asObjArray(v) {
  return Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [];
}

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toCents(amount) {
  return Math.round(toNum(amount, 0) * 100);
}

function fromCents(cents) {
  return Math.round(toNum(cents, 0)) / 100;
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, toNum(n, min)));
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

// ═══════════════════════════════════════════════════════════════════════════
// 1. AUTOMATED TOURNAMENT LIFECYCLE SMS/PUSH CADENCE
// ═══════════════════════════════════════════════════════════════════════════

export const LIFECYCLE_CADENCE_TEMPLATES = [
  {
    id: 'pre_event_24h',
    label: '24-Hour Pre-Event Reminder',
    offsetMinutes: -1440,
    audience: 'registered',
  },
  {
    id: 'day2_bag_90m',
    label: '90-Minute Day 2 Bag Restart Reminder',
    offsetMinutes: -90,
    audience: 'bagged',
  },
  {
    id: 'post_event_48h',
    label: '48-Hour Next Series Retention Nudge',
    offsetMinutes: 2880,
    audience: 'all_participants',
  },
];

export function buildTournamentLifecycleCadencePlan(rawOpts) {
  const opts = asObj(rawOpts);
  const tournamentName = String(opts.tournamentName || 'Tournament');
  const stageId = String(opts.stageId || 'pre_event_24h');
  const localHour = clamp(Math.floor(toNum(opts.localHour, 12)), 0, 23);
  const quietStart = clamp(Math.floor(toNum(opts.quietHoursStart, 21)), 0, 23);
  const quietEnd = clamp(Math.floor(toNum(opts.quietHoursEnd, 8)), 0, 23);
  const recipients = asObjArray(opts.recipients);

  const inQuietHours = quietStart > quietEnd
    ? (localHour >= quietStart || localHour < quietEnd)
    : (localHour >= quietStart && localHour < quietEnd);

  const spec = LIFECYCLE_CADENCE_TEMPLATES.find((t) => t.id === stageId) || LIFECYCLE_CADENCE_TEMPLATES[0];

  const eligible = [];
  let suppressedCount = 0;

  for (const r of recipients) {
    if (r.sms_suppressed || r.opted_out || r.unsubscribed) {
      suppressedCount += 1;
      continue;
    }
    const channel = r.push_token ? 'push' : (r.phone ? 'sms' : 'none');
    if (channel === 'none') {
      suppressedCount += 1;
      continue;
    }
    eligible.push({
      player_id: String(r.player_id || r.id || ''),
      player_name: String(r.player_name || 'Player'),
      channel,
      message: `${spec.label}: ${tournamentName}`,
    });
  }

  return {
    stage_id: spec.id,
    stage_label: spec.label,
    quiet_hours_active: inQuietHours,
    can_dispatch_now: !inQuietHours && eligible.length > 0,
    eligible_count: eligible.length,
    suppressed_count: suppressedCount,
    recipients: eligible,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. RFID FEATURE-TABLE INGEST BRIDGE (POKERGFX / LIVE-STREAM AUTO-SYNC)
// ═══════════════════════════════════════════════════════════════════════════

export function normalizeRfidFeatureTableSnapshot(rawOpts) {
  const opts = asObj(rawOpts);
  const source = String(opts.source || 'pokergfx').toLowerCase();
  const tableNumber = Math.max(1, Math.floor(toNum(opts.tableNumber, 1)));
  const handNumber = Math.max(0, Math.floor(toNum(opts.handNumber, 0)));
  const potSize = Math.max(0, Math.floor(toNum(opts.potSize, 0)));
  const totalChipsExpected = Math.max(0, Math.floor(toNum(opts.totalChipsExpected, 0)));
  const boardCards = Array.isArray(opts.boardCards) ? opts.boardCards.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean).slice(0, 5) : [];
  const rawSeats = asObjArray(opts.seats);

  const seats = rawSeats.map((s, idx) => ({
    seat_number: clamp(Math.floor(toNum(s.seat_number ?? s.seat, idx + 1)), 1, 10),
    player_name: String(s.player_name || s.name || `Seat ${idx + 1}`).slice(0, 80),
    chips: Math.max(0, Math.floor(toNum(s.chips ?? s.stack, 0))),
    eliminated: Boolean(s.eliminated || s.busted || (toNum(s.chips ?? s.stack, 1) === 0 && s.in_hand === false)),
    dealer_verified: true,
    rfid_synced: true,
  }));

  const reportedTableChips = seats.reduce((acc, s) => acc + s.chips, 0) + potSize;
  const eliminationsDetected = seats.filter((s) => s.eliminated).map((s) => s.player_name);
  const sanityOk = totalChipsExpected === 0 || reportedTableChips <= Math.ceil(totalChipsExpected * 1.02);

  return {
    source,
    table_number: tableNumber,
    hand_number: handNumber,
    pot_size: potSize,
    board_cards: boardCards,
    seat_count: seats.length,
    reported_table_chips: reportedTableChips,
    eliminations_detected: eliminationsDetected,
    sanity_ok: sanityOk,
    seats,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. UNIFIED TOURNAMENT-TO-COMP WALLET & TIER-POINTS ACCRUAL
// ═══════════════════════════════════════════════════════════════════════════

export function computeTournamentCompAccrual(rawOpts) {
  const opts = asObj(rawOpts);
  const buyinAmount = Math.max(0, toNum(opts.buyinAmount, 0));
  const houseFee = Math.max(0, toNum(opts.houseFee, 0));
  const compPctOfFee = clamp(toNum(opts.compPctOfFee, 10), 0, 100);
  const earlyBirdCheckedIn = Boolean(opts.earlyBirdCheckedIn);
  const earlyBirdCompDollars = Math.max(0, toNum(opts.earlyBirdCompDollars, 5));
  const finishedItm = Boolean(opts.finishedItm);
  const itmBonusTierPoints = Math.max(0, Math.floor(toNum(opts.itmBonusTierPoints, 25)));
  const tierPointsPerDollar = Math.max(0, toNum(opts.tierPointsPerDollar, 0.5));

  const feeCompCents = Math.round((toCents(houseFee) * compPctOfFee) / 100);
  const earlyCents = earlyBirdCheckedIn ? toCents(earlyBirdCompDollars) : 0;
  const totalCompCents = feeCompCents + earlyCents;

  const baseTierPoints = Math.round((buyinAmount + houseFee) * tierPointsPerDollar);
  const totalTierPoints = baseTierPoints + (finishedItm ? itmBonusTierPoints : 0);

  return {
    base_comp_dollars: fromCents(feeCompCents),
    early_bird_comp_dollars: fromCents(earlyCents),
    total_comp_dollars: fromCents(totalCompCents),
    base_tier_points: baseTierPoints,
    itm_bonus_tier_points: finishedItm ? itmBonusTierPoints : 0,
    total_tier_points: totalTierPoints,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. ZERO-TOUCH TABLET FLEET KIOSK PROVISIONING PROFILE
// ═══════════════════════════════════════════════════════════════════════════

export function buildTabletKioskProvisioningProfile(rawOpts) {
  const opts = asObj(rawOpts);
  const venueId = String(opts.venueId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const tableNumber = clamp(Math.floor(toNum(opts.tableNumber, 1)), 1, 200);
  const platform = String(opts.platform || 'ipad_guided_access').toLowerCase();
  const baseUrl = String(opts.baseUrl || 'https://commander.smarter.poker').replace(/\/$/, '');
  const mode = String(opts.mode || 'dealer').toLowerCase() === 'tablet' ? 'tablet' : 'dealer';

  const kioskUrl = `${baseUrl}/commander/${mode}/${tableNumber}?venue=${encodeURIComponent(venueId)}&kiosk=1`;
  const profileId = `KIOSK-${simpleHashHex(`${venueId}|${tableNumber}|${platform}|${mode}`).slice(0, 8)}`;

  return {
    profile_id: profileId,
    venue_id: venueId,
    table_number: tableNumber,
    platform,
    kiosk_url: kioskUrl,
    single_app_mode: true,
    auto_reconnect: true,
    wake_lock_enabled: true,
    hide_browser_chrome: true,
    enrollment_qr_payload: kioskUrl,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. 1-CLICK ROLLING SIT & GO SATELLITE SPAWNER
// ═══════════════════════════════════════════════════════════════════════════

export function buildRollingSngSatellitePlan(rawOpts) {
  const opts = asObj(rawOpts);
  const waitlist = asObjArray(opts.waitlist);
  const seatsPerSng = clamp(Math.floor(toNum(opts.seatsPerSng, 10)), 2, 10);
  const buyinAmount = Math.max(0, toNum(opts.buyinAmount, 120));
  const houseFee = Math.max(0, toNum(opts.houseFee, 20));
  const targetSeatValue = Math.max(1, toNum(opts.targetSeatValue, 500));
  const nextOpenTable = Math.max(1, Math.floor(toNum(opts.nextOpenTable, 1)));
  const targetEventName = String(opts.targetEventName || 'Main Event');

  const readyToSpawn = waitlist.length >= seatsPerSng;
  const selected = waitlist.slice(0, seatsPerSng).map((p, idx) => ({
    player_id: String(p.player_id || p.id || `sng-p-${idx + 1}`),
    player_name: String(p.player_name || `Player ${idx + 1}`),
    table_number: nextOpenTable,
    seat_number: idx + 1,
  }));

  const prizePoolCents = selected.length * toCents(buyinAmount);
  const seatValueCents = toCents(targetSeatValue);
  const seatsAwarded = seatValueCents > 0 ? Math.floor(prizePoolCents / seatValueCents) : 0;
  const oddChipCashCents = Math.max(0, prizePoolCents - (seatsAwarded * seatValueCents));
  const sngCode = `SNG-${nextOpenTable}-${simpleHashHex(`${targetEventName}|${selected.length}|${nextOpenTable}`).slice(0, 6)}`;

  return {
    sng_code: sngCode,
    ready_to_spawn: readyToSpawn,
    waitlist_needed: Math.max(0, seatsPerSng - waitlist.length),
    table_number: nextOpenTable,
    seats_per_sng: seatsPerSng,
    total_prize_pool: fromCents(prizePoolCents),
    house_fees_total: fromCents(selected.length * toCents(houseFee)),
    target_event_name: targetEventName,
    seats_awarded: seatsAwarded,
    odd_chip_cash_payout: fromCents(oddChipCashCents),
    seat_assignments: selected,
    remaining_waitlist_count: Math.max(0, waitlist.length - seatsPerSng),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. PHONE-FIRST FLOOR-WALK COMPANION MODE (1-HAND SUPERVISOR QUEUE)
// ═══════════════════════════════════════════════════════════════════════════

export function buildFloorWalkQuickQueue(rawOpts) {
  const opts = asObj(rawOpts);
  const floorTickets = asObjArray(opts.floorTickets);
  const activePenalties = asObjArray(opts.activePenalties);
  const pendingChipApprovals = asObjArray(opts.pendingChipApprovals);
  const readyTableBreaks = asObjArray(opts.readyTableBreaks);

  const items = [];

  for (const t of floorTickets) {
    if (String(t.status || 'open') === 'resolved') continue;
    items.push({
      id: String(t.id || `fd-${t.table_number || 0}`),
      kind: 'floor_dispatch',
      urgency: t.overdue ? 1 : 2,
      table_number: Math.max(0, Math.floor(toNum(t.table_number, 0))),
      title: `${t.category_label || 'Floor Call'} · Table ${t.table_number || '?'}`,
      subtitle: String(t.notes || 'Dealer Requested Floor Assistance'),
      action_label: 'Resolve Call',
    });
  }

  for (const p of pendingChipApprovals) {
    items.push({
      id: String(p.id || `chip-${p.player_id || 0}`),
      kind: 'chip_edit_approval',
      urgency: 1,
      table_number: Math.max(0, Math.floor(toNum(p.table_number, 0))),
      title: `Supervisor PIN Needed · Table ${p.table_number || '?'}`,
      subtitle: `${p.player_name || 'Player'} Stack Adjustment Approval`,
      action_label: 'Approve Edit',
    });
  }

  for (const b of readyTableBreaks) {
    items.push({
      id: String(b.id || `brk-${b.table_number || 0}`),
      kind: 'table_break',
      urgency: 2,
      table_number: Math.max(0, Math.floor(toNum(b.table_number, 0))),
      title: `Break Table ${b.table_number || '?'} Ready`,
      subtitle: `${b.zone_name || 'Main Room'} · ${toNum(b.active_players, 0)} Seated`,
      action_label: 'Confirm Break',
    });
  }

  for (const pen of activePenalties) {
    if (pen.is_active === false) continue;
    items.push({
      id: String(pen.id || `pen-${pen.seat_number || 0}`),
      kind: 'tda_penalty',
      urgency: 3,
      table_number: Math.max(0, Math.floor(toNum(pen.table_number, 0))),
      title: `Active Penalty · ${pen.player_name || 'Player'}`,
      subtitle: String(pen.sitting_out_banner || pen.penalty_label || 'TDA Penalty Active'),
      action_label: 'Advance Hand',
    });
  }

  items.sort((a, b) => (a.urgency - b.urgency) || (a.table_number - b.table_number));
  return {
    total_items: items.length,
    urgent_count: items.filter((i) => i.urgency === 1).length,
    items,
  };
}
