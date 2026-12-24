/**
 * Tournament Operations Wave 8 Pure Engines
 *
 * Pure ES module (zero external dependencies) powering:
 *  1. Hendon Mob / GPI / PokerAtlas Results Export (`buildHendonMobResultsExport`)
 *  2. Signed Event Webhooks (`buildTournamentWebhookEvent`, `TOURNAMENT_WEBHOOK_EVENTS`)
 *  3. IRS Form 5754 Staking & Action-Swap Tax Split (`computeForm5754StakingSplit`)
 *  4. Guarantee Overlay Velocity & Early-Warning Forecast (`computeGuaranteeOverlayVelocity`)
 *  5. Thermal Printer Fleet Hardware Telemetry & Replay Queue (`evaluatePrinterFleetHealth`)
 *  6. Live Alternates Queue with Auto-Callout Timers (`evaluateAlternatesQueue`)
 *  7. 2D Room Floorplan Table-Break & Balancing State (`buildRoomFloorplanTableState`)
 *  8. Apple / Google Wallet Seat & Day-2 Bag Pass Manifest (`buildMobileWalletPassPayload`)
 *  9. Cryptographic Multi-Table & Final-Table Redraw Engine (`generateCryptographicTableRedraw`)
 * 10. Mystery Bounty Live Podium & Remaining-Envelopes TV Board (`computeMysteryBountyPodiumState`)
 * 11. TDA Floor Ruling & Penalty Tracker with Orbit Countdown (`evaluateTdaPenaltyAndRuling`)
 * 12. Tournament Staff & Dealer Toke Pool Distribution (`computeTournamentStaffTokePool`)
 * 13. One-Click Seasonal Series Cloning & Template Diff (`cloneTournamentSeriesWithOffset`)
 * 14. Automated Early-Bird Bonus & Bubble Protection (`evaluateEarlyBirdAndBubbleProtection`)
 * 15. Scoped Media / Live-Reporter Updates Normalizer (`buildLiveMediaUpdateEntry`)
 * 16. Multi-Currency & FX Cage Settlement (`formatTournamentCurrencyAndFx`, `WAVE8_FX_CURRENCIES`)
 * 17. Satellite Seat-to-Target Auto-Enrollment & Credit Bridge (`evaluateSatelliteSeatBridge`)
 * 18. Official Side-Promo & Last-Longer Survivor Tracker (`evaluateLastLongerSidePromo`)
 * 19. ISP-Outage Deterministic Clock Continuity & Reconcile (`computeOfflineClockContinuity`)
 * 20. Shareable Winner / Cash Finisher Card Builder (`buildShareableFinisherCard`)
 * 21. 5-Minute Pre-Flight Go-Live Readiness Gate (`evaluateTournamentPreflightReadiness`)
 *
 * Note: Shot clocks run exclusively on table tablets, never as live timers on wall TVs.
 */

function toObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function toArr(v) {
  return Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined) : [];
}

function toNum(v, fallback = 0) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function toStr(v, fallback = '') {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return fallback;
}

function clamp(n, min, max) {
  const num = toNum(n, min);
  return Math.max(min, Math.min(max, num));
}

function csvCell(v) {
  const s = toStr(v, '');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// Pure deterministic 64-bit FNV-1a + xorshift hex digest (browser + Node safe, zero deps)
function deterministicHexHash(input) {
  const str = String(input || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const parts = [];
  let s1 = h1 || 0x12345678;
  let s2 = h2 || 0x9abcdef0;
  for (let i = 0; i < 8; i += 1) {
    s1 ^= s1 << 13; s1 >>>= 0;
    s1 ^= s1 >>> 17; s1 >>>= 0;
    s1 ^= s1 << 5; s1 >>>= 0;
    s2 ^= s2 << 7; s2 >>>= 0;
    s2 ^= s2 >>> 9; s2 >>>= 0;
    parts.push(((s1 ^ s2) >>> 0).toString(16).padStart(8, '0'));
  }
  return parts.join('');
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. HENDON MOB / GPI / POKERATLAS RESULTS EXPORT
// ═══════════════════════════════════════════════════════════════════════════

export function buildHendonMobResultsExport(tournamentInput, entriesInput, optionsInput) {
  const t = toObj(tournamentInput);
  const entries = toArr(entriesInput).map(toObj);
  const opts = toObj(optionsInput);
  const currency = toStr(opts.currency || t.currency, 'USD').toUpperCase();
  const eventName = toStr(t.name || t.title, 'Club Tournament');
  const venueName = toStr(opts.venue_name || t.venue_name, 'Cardroom');
  const eventDate = toStr(t.scheduled_start || t.created_at, '2026-01-01').slice(0, 10);
  const buyin = Math.max(0, toNum(t.buyin_amount, 0));
  const fee = Math.max(0, toNum(t.buyin_fee, 0));
  const totalEntries = Math.max(entries.length, Math.max(0, Math.round(toNum(t.total_entries, entries.length))));

  const explicitMaxPlaces = opts.max_places !== undefined && opts.max_places !== null && toNum(opts.max_places, 0) > 0
    ? Math.max(1, Math.round(toNum(opts.max_places, 0)))
    : null;

  const paid = entries
    .filter((e) => (
      toNum(e.payout_amount, 0) > 0
      || toNum(e.bounty_payout, 0) > 0
      || (explicitMaxPlaces !== null && toNum(e.finish_position, 0) > 0 && toNum(e.finish_position, 0) <= explicitMaxPlaces)
    ))
    .map((e, idx) => ({
      place: Math.max(1, Math.round(toNum(e.finish_position, idx + 1))),
      player_name: toStr(e.player_name, `Player ${idx + 1}`),
      city: toStr(e.city, ''),
      state: toStr(e.state, ''),
      country: toStr(e.country, 'US').toUpperCase(),
      payout: Math.max(0, Math.round(toNum(e.payout_amount, 0) * 100) / 100),
      bounty_payout: Math.max(0, Math.round(toNum(e.bounty_payout, 0) * 100) / 100),
      deal_made: Boolean(e.deal_made || t.deal_made),
    }))
    .sort((a, b) => a.place - b.place || b.payout - a.payout || a.player_name.localeCompare(b.player_name));

  const totalPrizePool = paid.reduce((acc, r) => acc + r.payout + r.bounty_payout, 0);
  const header = ['Place', 'Player Name', 'City', 'State', 'Country', 'Currency', 'Payout', 'Bounty', 'Deal', 'Event Name', 'Venue', 'Date', 'Buy-In', 'Fee', 'Entries'];
  const csvRows = [header.join(',')];
  for (const r of paid) {
    csvRows.push([
      r.place,
      r.player_name,
      r.city,
      r.state,
      r.country,
      currency,
      r.payout.toFixed(2),
      r.bounty_payout.toFixed(2),
      r.deal_made ? 'Y' : 'N',
      eventName,
      venueName,
      eventDate,
      buyin,
      fee,
      totalEntries,
    ].map(csvCell).join(','));
  }

  return {
    format: 'hendon_mob_gpi_v1',
    event_name: eventName,
    venue_name: venueName,
    event_date: eventDate,
    currency,
    buyin_amount: buyin,
    buyin_fee: fee,
    total_entries: totalEntries,
    paid_places: paid.length,
    total_prize_pool: Math.round(totalPrizePool * 100) / 100,
    rows: paid,
    csv: csvRows.join('\n'),
    filename: `hendon-mob-${eventDate}-${eventName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'event'}.csv`,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. SIGNED EVENT WEBHOOKS (DISCORD / X / POKERATLAS / CLUB APPS)
// ═══════════════════════════════════════════════════════════════════════════

export const TOURNAMENT_WEBHOOK_EVENTS = [
  'level_changed',
  'late_reg_closed',
  'in_the_money',
  'final_table_reached',
  'winner_crowned',
  'redraw_published',
  'mystery_bounty_revealed',
];

export function buildTournamentWebhookEvent(eventTypeInput, tournamentInput, payloadInput, optionsInput) {
  const rawType = toStr(eventTypeInput, 'level_changed');
  const eventType = TOURNAMENT_WEBHOOK_EVENTS.includes(rawType) ? rawType : 'level_changed';
  const t = toObj(tournamentInput);
  const payload = toObj(payloadInput);
  const opts = toObj(optionsInput);
  const timestamp = toStr(opts.timestamp, '2026-01-01T00:00:00.000Z');
  const secretHint = toStr(opts.signing_secret, 'commander-webhook-v1');
  const body = {
    schema: 'commander.tournament.webhook.v1',
    event: eventType,
    timestamp,
    tournament_id: toStr(t.id, ''),
    tournament_name: toStr(t.name, 'Tournament'),
    venue_id: toStr(t.venue_id, ''),
    data: payload,
  };
  const serialized = JSON.stringify(body);
  const customSig = toStr(opts.signature, '');
  const signature = customSig || `fnv1a64=${deterministicHexHash(`${secretHint}:${timestamp}:${serialized}`)}`;
  return {
    event: eventType,
    timestamp,
    signature,
    headers: {
      'Content-Type': 'application/json',
      'X-Commander-Event': eventType,
      'X-Commander-Timestamp': timestamp,
      'X-Commander-Signature': signature,
    },
    body,
    serialized,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. IRS FORM 5754 STAKING & ACTION-SWAP TAX SPLIT CALCULATOR
// ═══════════════════════════════════════════════════════════════════════════

export function computeForm5754StakingSplit(grossPayoutInput, buyinInput, recipientsInput, optionsInput) {
  const grossPayout = Math.max(0, toNum(grossPayoutInput, 0));
  const buyin = Math.max(0, toNum(buyinInput, 0));
  const opts = toObj(optionsInput);
  const w2gThreshold = Math.max(0, toNum(opts.w2g_threshold, 5000));
  const backupRate = clamp(toNum(opts.backup_withholding_rate, 0.24), 0, 0.5);
  const rawRecipients = toArr(recipientsInput).map(toObj);

  const normalized = rawRecipients.length > 0
    ? rawRecipients.map((r, idx) => ({
      name: toStr(r.name || r.player_name, `Recipient ${idx + 1}`),
      pct: Math.max(0, toNum(r.pct ?? r.percentage, 0)),
      tin_provided: r.tin_provided !== false,
      role: toStr(r.role, idx === 0 ? 'player' : 'backer'),
    }))
    : [{ name: 'Primary Winner', pct: 100, tin_provided: true, role: 'player' }];

  const totalPct = normalized.reduce((acc, r) => acc + r.pct, 0);
  const validSplit = Math.abs(totalPct - 100) <= 0.01;
  const grossCents = Math.round(grossPayout * 100);
  const buyinCents = Math.round(buyin * 100);

  let allocatedGrossCents = 0;
  let allocatedBuyinCents = 0;
  const rawShares = normalized.map((r) => {
    const ratio = totalPct > 0 ? r.pct / totalPct : (1 / normalized.length);
    const shareGrossCents = Math.floor(grossCents * ratio);
    const shareBuyinCents = Math.floor(buyinCents * ratio);
    allocatedGrossCents += shareGrossCents;
    allocatedBuyinCents += shareBuyinCents;
    return { r, ratio, shareGrossCents, shareBuyinCents };
  });
  if (rawShares.length > 0) {
    rawShares[0].shareGrossCents += (grossCents - allocatedGrossCents);
    rawShares[0].shareBuyinCents += (buyinCents - allocatedBuyinCents);
  }

  const splits = rawShares.map(({ r, ratio, shareGrossCents, shareBuyinCents }) => {
    const effectivePct = Math.round(ratio * 10000) / 100;
    const shareGross = shareGrossCents / 100;
    const shareBuyin = shareBuyinCents / 100;
    const netWinnings = Math.max(0, Math.round((shareGross - shareBuyin) * 100) / 100);
    const requiresW2g = netWinnings > w2gThreshold;
    const backupWithholding = requiresW2g && !r.tin_provided
      ? Math.round(netWinnings * backupRate * 100) / 100
      : 0;
    const netDisbursement = Math.max(0, Math.round((shareGross - backupWithholding) * 100) / 100);
    return {
      name: r.name,
      role: r.role,
      declared_pct: r.pct,
      effective_pct: effectivePct,
      gross_share: shareGross,
      buyin_basis: shareBuyin,
      net_winnings: netWinnings,
      requires_w2g: requiresW2g,
      tin_provided: r.tin_provided,
      backup_withholding: backupWithholding,
      net_disbursement: netDisbursement,
    };
  });

  return {
    form: 'IRS-5754',
    gross_payout: grossPayout,
    buyin_basis: buyin,
    w2g_threshold: w2gThreshold,
    declared_total_pct: Math.round(totalPct * 100) / 100,
    valid_split: validSplit,
    w2g_forms_required: splits.filter((s) => s.requires_w2g).length,
    total_backup_withholding: Math.round(splits.reduce((a, s) => a + s.backup_withholding, 0) * 100) / 100,
    splits,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. LIVE GUARANTEE OVERLAY VELOCITY & EARLY-WARNING FORECAST
// ═══════════════════════════════════════════════════════════════════════════

export function computeGuaranteeOverlayVelocity(metricsInput) {
  const m = toObj(metricsInput);
  const guarantee = Math.max(0, toNum(m.guaranteed_pool, 0));
  const buyinToPool = Math.max(1, toNum(m.buyin_to_pool, toNum(m.buyin_amount, 100)));
  const currentEntries = Math.max(0, Math.round(toNum(m.current_entries, 0)));
  const rawElapsedMins = Math.max(0, toNum(m.late_reg_elapsed_minutes, 0));
  const totalLateRegMins = Math.max(rawElapsedMins, toNum(m.late_reg_total_minutes, 180));
  const remainingMins = Math.max(0, totalLateRegMins - rawElapsedMins);
  const historicalLateSurgeMultiplier = clamp(toNum(m.historical_late_surge_multiplier, 1.15), 0.5, 2.5);

  const currentPool = currentEntries * buyinToPool;
  // Require at least 5 minutes of live elapsed play before extrapolating pre-registrations into an hourly rate
  const entriesPerHour = rawElapsedMins >= 5
    ? Math.round((currentEntries / (rawElapsedMins / 60)) * 10) / 10
    : 0;
  const projectedAdditionalEntries = rawElapsedMins >= 5
    ? Math.round((entriesPerHour * (remainingMins / 60)) * historicalLateSurgeMultiplier)
    : 0;
  const projectedFinalEntries = currentEntries + projectedAdditionalEntries;
  const projectedFinalPool = projectedFinalEntries * buyinToPool;
  const projectedOverlay = Math.max(0, guarantee - projectedFinalPool);
  const entriesNeededToCover = guarantee > 0 ? Math.max(0, Math.ceil((guarantee - currentPool) / buyinToPool)) : 0;
  const coveragePct = guarantee > 0 ? Math.min(200, Math.round((projectedFinalPool / guarantee) * 1000) / 10) : 100;

  let riskLevel = 'covered';
  const levers = [];
  if (guarantee > 0 && projectedOverlay > 0) {
    riskLevel = projectedOverlay >= guarantee * 0.2 ? 'high' : 'watch';
    levers.push('Trigger 1-Click Flash Turbo Satellite');
    if (remainingMins <= 45) levers.push('Consider Extending Late Registration By 1 Level');
    levers.push('Dispatch Late-Reg Last Call Push/SMS');
  }

  return {
    guaranteed_pool: guarantee,
    current_entries: currentEntries,
    current_pool: currentPool,
    entries_per_hour: entriesPerHour,
    remaining_late_reg_minutes: remainingMins,
    projected_final_entries: projectedFinalEntries,
    projected_final_pool: projectedFinalPool,
    projected_overlay: projectedOverlay,
    entries_needed_to_cover: entriesNeededToCover,
    projected_coverage_pct: coveragePct,
    risk_level: riskLevel,
    recommended_levers: levers,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. THERMAL PRINTER FLEET HARDWARE TELEMETRY & REPLAY QUEUE
// ═══════════════════════════════════════════════════════════════════════════

export function evaluatePrinterFleetHealth(printersInput, queuedJobsInput) {
  const printers = toArr(printersInput).map((p, idx) => {
    const obj = toObj(p);
    const status = toStr(obj.status, 'online').toLowerCase();
    const paperOut = Boolean(obj.paper_out);
    const coverOpen = Boolean(obj.cover_open);
    const healthy = status === 'online' && !paperOut && !coverOpen;
    const fault = paperOut ? 'paper_out' : coverOpen ? 'cover_open' : status !== 'online' ? 'offline' : null;
    return {
      id: toStr(obj.id, `printer-${idx + 1}`),
      name: toStr(obj.name, `Printer ${idx + 1}`),
      role: toStr(obj.role, 'registration').toLowerCase(),
      status: healthy ? 'online' : (fault || 'offline'),
      healthy,
      fault,
      paper_out: paperOut,
      cover_open: coverOpen,
      last_heartbeat_at: toStr(obj.last_heartbeat_at, ''),
    };
  });

  const queue = toArr(queuedJobsInput).map((j, idx) => {
    const obj = toObj(j);
    const role = toStr(obj.role, 'registration').toLowerCase();
    const target = printers.find((p) => p.role === role && p.healthy) || printers.find((p) => p.healthy) || null;
    return {
      job_id: toStr(obj.job_id || obj.id, `job-${idx + 1}`),
      role,
      can_replay_now: Boolean(target),
      replay_printer_id: target ? target.id : null,
      replay_printer_name: target ? target.name : null,
    };
  });

  const healthyCount = printers.filter((p) => p.healthy).length;
  return {
    total_printers: printers.length,
    healthy_printers: healthyCount,
    faulted_printers: printers.length - healthyCount,
    fleet_status: printers.length === 0 ? 'unconfigured' : healthyCount === printers.length ? 'healthy' : healthyCount > 0 ? 'degraded' : 'offline',
    printers,
    queued_jobs_total: queue.length,
    replayable_jobs_now: queue.filter((q) => q.can_replay_now).length,
    replay_plan: queue,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. LIVE ALTERNATES QUEUE WITH AUTO-CALLOUT TIMERS
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateAlternatesQueue(alternatesInput, optionsInput) {
  const opts = toObj(optionsInput);
  const nowMs = toNum(opts.now_ms, Date.parse('2026-01-01T00:00:00Z'));
  const calloutWindowSec = Math.max(60, Math.round(toNum(opts.callout_window_seconds, 300)));
  const openSeats = Math.max(0, Math.round(toNum(opts.open_seats, 0)));

  const items = toArr(alternatesInput).map((a, idx) => {
    const obj = toObj(a);
    const calledAtMs = obj.called_at ? Date.parse(obj.called_at) : NaN;
    let status = toStr(obj.status, 'waiting').toLowerCase();
    let secondsLeft = null;
    if (status === 'called' && Number.isFinite(calledAtMs)) {
      const elapsedSec = Math.max(0, Math.floor((nowMs - calledAtMs) / 1000));
      secondsLeft = Math.max(0, calloutWindowSec - elapsedSec);
      if (secondsLeft === 0) status = 'expired_no_show';
    }
    return {
      id: toStr(obj.id, `alt-${idx + 1}`),
      player_name: toStr(obj.player_name, `Alternate ${idx + 1}`),
      phone: toStr(obj.phone, ''),
      position: idx + 1,
      status,
      seconds_remaining: secondsLeft,
    };
  });

  const waiting = items.filter((i) => i.status === 'waiting');
  const nextToCall = openSeats > 0 ? waiting.slice(0, openSeats) : [];
  const expired = items.filter((i) => i.status === 'expired_no_show');

  return {
    total_queue: items.length,
    waiting_count: waiting.length,
    called_active_count: items.filter((i) => i.status === 'called').length,
    expired_no_show_count: expired.length,
    open_seats: openSeats,
    callout_window_seconds: calloutWindowSec,
    next_to_call: nextToCall,
    items,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. 2D ROOM FLOORPLAN TABLE-BREAK & BALANCING STATE
// ═══════════════════════════════════════════════════════════════════════════

export function buildRoomFloorplanTableState(tablesInput, optionsInput) {
  const opts = toObj(optionsInput);
  const nextBreakTable = Math.round(toNum(opts.next_to_break_table, 0));
  const tableMax = clamp(toNum(opts.table_max, 9), 2, 10);
  const rawTables = toArr(tablesInput).map(toObj);

  const active = rawTables.map((tb, idx) => {
    const tableNumber = Math.max(1, Math.round(toNum(tb.table_number, idx + 1)));
    const seated = clamp(Math.round(toNum(tb.seated_count, 0)), 0, tableMax);
    const hasFloorCall = Boolean(tb.has_floor_call);
    const chipRacePending = Boolean(tb.chip_race_pending);
    const isNextToBreak = nextBreakTable > 0 && tableNumber === nextBreakTable;
    return {
      table_number: tableNumber,
      zone: toStr(tb.zone, 'Main'),
      seated_count: seated,
      open_seats: Math.max(0, tableMax - seated),
      dealer_name: toStr(tb.dealer_name, ''),
      is_next_to_break: isNextToBreak,
      has_floor_call: hasFloorCall,
      chip_race_pending: chipRacePending,
      row: Math.floor(idx / 4),
      col: idx % 4,
    };
  });

  const counts = active.map((t) => t.seated_count);
  const maxSeated = counts.length ? Math.max(...counts) : 0;
  const minSeated = counts.length ? Math.min(...counts) : 0;
  const imbalanceDelta = Math.max(0, maxSeated - minSeated);

  return {
    table_count: active.length,
    total_seated: counts.reduce((a, c) => a + c, 0),
    table_max: tableMax,
    imbalance_delta: imbalanceDelta,
    needs_balance: imbalanceDelta >= 2,
    next_to_break_table: nextBreakTable || null,
    tables: active,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. APPLE WALLET / GOOGLE WALLET SEAT & DAY-2 BAG PASS MANIFEST
// ═══════════════════════════════════════════════════════════════════════════

export function buildMobileWalletPassPayload(entryInput, tournamentInput, optionsInput) {
  const e = toObj(entryInput);
  const t = toObj(tournamentInput);
  const opts = toObj(optionsInput);
  const passKind = toStr(opts.pass_kind, e.bag_chips ? 'day2_bag_pass' : 'seat_pass');
  const serial = deterministicHexHash(`${toStr(t.id)}:${toStr(e.id || e.entry_id)}:${passKind}`).slice(0, 16);
  const tableNum = toNum(e.table_number, 0);
  const seatNum = toNum(e.seat_number, 0);
  const chips = Math.max(0, Math.round(toNum(e.bag_chips ?? e.current_chips, toNum(t.starting_chips, 0))));

  return {
    schema: 'commander.wallet.pass.v1',
    serial_number: `CMD-${serial.toUpperCase()}`,
    pass_kind: passKind,
    apple_wallet_compatible: true,
    google_wallet_compatible: true,
    organization_name: toStr(opts.venue_name || t.venue_name, 'Smarter.Poker Club Commander'),
    event_name: toStr(t.name, 'Tournament'),
    player_name: toStr(e.player_name, 'Player'),
    table_seat_label: tableNum > 0 && seatNum > 0 ? `Table ${tableNum} · Seat ${seatNum}` : 'Unassigned',
    chip_count_label: chips > 0 ? chips.toLocaleString('en-US') : 'TBD',
    qr_barcode_message: toStr(opts.qr_url, `https://commander.smarter.poker/commander/tournaments/${toStr(t.id, 'live')}/public`),
    supports_live_push_update: true,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. CRYPTOGRAPHIC MULTI-TABLE & FINAL-TABLE REDRAW ENGINE
// ═══════════════════════════════════════════════════════════════════════════

export function generateCryptographicTableRedraw(playersInput, tablesInput, optionsInput) {
  const players = toArr(playersInput).map((p, idx) => {
    const obj = toObj(p);
    return {
      entry_id: toStr(obj.entry_id || obj.id, `entry-${idx + 1}`),
      player_name: toStr(obj.player_name, `Player ${idx + 1}`),
      current_chips: Math.max(0, Math.round(toNum(obj.current_chips, 0))),
      previous_table: Math.round(toNum(obj.table_number, 0)),
      previous_seat: Math.round(toNum(obj.seat_number, 0)),
    };
  });
  const opts = toObj(optionsInput);
  const tableMax = clamp(toNum(opts.table_max, 9), 2, 10);
  const rawTables = toArr(tablesInput).map((t) => Math.max(1, Math.round(toNum(typeof t === 'object' ? t.table_number : t, 1))));
  const neededTables = Math.max(1, Math.ceil(players.length / tableMax));
  const tableNumbers = rawTables.length >= neededTables
    ? rawTables.slice(0, neededTables)
    : Array.from({ length: neededTables }, (_, i) => i + 1);

  const seed = toStr(opts.seed, `redraw-${players.length}-${tableNumbers.join('-')}`);
  // Deterministic cryptographic-style key sort by hash(seed + entry_id)
  const shuffled = [...players].sort((a, b) => {
    const ha = deterministicHexHash(`${seed}:${a.entry_id}`);
    const hb = deterministicHexHash(`${seed}:${b.entry_id}`);
    return ha.localeCompare(hb) || a.entry_id.localeCompare(b.entry_id);
  });

  const assignments = shuffled.map((p, idx) => {
    const tableIdx = idx % tableNumbers.length;
    const seatNumber = Math.floor(idx / tableNumbers.length) + 1;
    return {
      entry_id: p.entry_id,
      player_name: p.player_name,
      current_chips: p.current_chips,
      previous_table: p.previous_table,
      previous_seat: p.previous_seat,
      new_table: tableNumbers[tableIdx],
      new_seat: seatNumber,
    };
  });

  const auditHash = deterministicHexHash(JSON.stringify({ seed, assignments: assignments.map((a) => [a.entry_id, a.new_table, a.new_seat]) }));
  const stageLabel = tableNumbers.length === 1 ? 'Final Table Redraw' : `${tableNumbers.length}-Table Redraw`;

  return {
    stage_label: stageLabel,
    seed,
    audit_hash: auditHash,
    table_count: tableNumbers.length,
    table_numbers: tableNumbers,
    player_count: assignments.length,
    assignments,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 10. MYSTERY BOUNTY LIVE PODIUM & REMAINING-ENVELOPES TV BOARD
// ═══════════════════════════════════════════════════════════════════════════

export function computeMysteryBountyPodiumState(envelopesInput, lastRevealInput) {
  const envelopes = toArr(envelopesInput).map((env, idx) => {
    const obj = toObj(env);
    return {
      id: toStr(obj.id, `env-${idx + 1}`),
      amount: Math.max(0, Math.round(toNum(obj.amount, 0))),
      claimed: Boolean(obj.claimed || obj.claimed_by),
      claimed_by: toStr(obj.claimed_by, ''),
      tier: toStr(obj.tier, ''),
    };
  });

  const remaining = envelopes.filter((e) => !e.claimed);
  const claimed = envelopes.filter((e) => e.claimed);
  const byAmount = new Map();
  for (const e of envelopes) {
    const entry = byAmount.get(e.amount) || { amount: e.amount, total: 0, remaining: 0, claimed: 0 };
    entry.total += 1;
    if (e.claimed) entry.claimed += 1;
    else entry.remaining += 1;
    byAmount.set(e.amount, entry);
  }
  const tiers = [...byAmount.values()].sort((a, b) => b.amount - a.amount);
  const topRemaining = remaining.length ? Math.max(...remaining.map((e) => e.amount)) : 0;
  const maxEnvelopeAmount = envelopes.length ? Math.max(...envelopes.map((e) => e.amount)) : 0;
  const remainingPool = remaining.reduce((acc, e) => acc + e.amount, 0);
  const reveal = toObj(lastRevealInput);

  return {
    total_envelopes: envelopes.length,
    remaining_envelopes: remaining.length,
    claimed_envelopes: claimed.length,
    remaining_pool: remainingPool,
    top_remaining_bounty: topRemaining,
    tiers,
    active_reveal: toNum(reveal.amount, 0) > 0
      ? {
        player_name: toStr(reveal.player_name, 'Winner'),
        amount: Math.max(0, Math.round(toNum(reveal.amount, 0))),
        is_grand_prize: maxEnvelopeAmount > 0 && toNum(reveal.amount, 0) >= maxEnvelopeAmount,
        revealed_at: toStr(reveal.revealed_at, ''),
      }
      : null,
    tv_safe_no_shot_clock: true,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 11. TDA FLOOR RULING & PENALTY TRACKER WITH TABLET ORBIT COUNTDOWN
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateTdaPenaltyAndRuling(penaltiesInput, optionsInput) {
  const opts = toObj(optionsInput);
  const tablePlayers = clamp(Math.round(toNum(opts.table_players, 9)), 2, 10);
  const raw = toArr(penaltiesInput).map((p, idx) => {
    const obj = toObj(p);
    const kind = toStr(obj.penalty_type, 'warning').toLowerCase();
    const orbits = kind === '2_orbit' ? 2 : kind === '1_orbit' ? 1 : Math.max(0, Math.round(toNum(obj.orbits, 0)));
    const explicitTotal = Math.max(0, Math.round(toNum(obj.missed_hands_total, 0)));
    const totalHands = explicitTotal > 0 ? explicitTotal : (orbits > 0 ? orbits * tablePlayers : 0);
    const servedHands = clamp(Math.round(toNum(obj.missed_hands_served, 0)), 0, totalHands);
    const remainingHands = Math.max(0, totalHands - servedHands);
    return {
      id: toStr(obj.id, `pen-${idx + 1}`),
      player_id: toStr(obj.player_id || obj.entry_id, ''),
      player_name: toStr(obj.player_name, `Player ${idx + 1}`),
      table_number: Math.round(toNum(obj.table_number, 0)),
      seat_number: Math.round(toNum(obj.seat_number, 0)),
      penalty_type: kind,
      ruling_code: toStr(obj.ruling_code, 'TDA-71'),
      reason: toStr(obj.reason, 'Floor Ruling'),
      total_missed_hands: totalHands,
      served_missed_hands: servedHands,
      remaining_missed_hands: remainingHands,
      active: kind === 'disqualification' || remainingHands > 0,
    };
  });

  const offenseCountByPlayer = new Map();
  for (const r of raw) {
    const key = r.player_id || r.player_name.toLowerCase();
    offenseCountByPlayer.set(key, (offenseCountByPlayer.get(key) || 0) + 1);
  }
  const enriched = raw.map((r) => {
    const key = r.player_id || r.player_name.toLowerCase();
    const prior = offenseCountByPlayer.get(key) || 1;
    return { ...r, series_offense_count: prior, repeat_offender: prior >= 2 };
  });

  return {
    total_rulings: enriched.length,
    active_penalties: enriched.filter((p) => p.active),
    repeat_offenders: [...new Set(enriched.filter((p) => p.repeat_offender).map((p) => p.player_name))],
    rulings: enriched,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 12. TOURNAMENT STAFF & DEALER TOKE POOL DISTRIBUTION
// ═══════════════════════════════════════════════════════════════════════════

export function computeTournamentStaffTokePool(totalPoolInput, staffLogsInput, optionsInput) {
  const totalPool = Math.max(0, toNum(totalPoolInput, 0));
  const opts = toObj(optionsInput);
  const dealerPoolPct = clamp(toNum(opts.dealer_pool_pct, 0.75), 0, 1);
  const floorPoolPct = Math.max(0, Math.round((1 - dealerPoolPct) * 1000) / 1000);
  const logs = toArr(staffLogsInput).map((s, idx) => {
    const obj = toObj(s);
    const role = toStr(obj.role, 'dealer').toLowerCase();
    return {
      staff_id: toStr(obj.staff_id || obj.id, `staff-${idx + 1}`),
      name: toStr(obj.name, `Staff ${idx + 1}`),
      role,
      units: Math.max(0, toNum(obj.downs ?? obj.points ?? obj.hours, 0)),
    };
  });

  const dealers = logs.filter((l) => l.role === 'dealer');
  const floor = logs.filter((l) => l.role !== 'dealer');
  const dealerPool = logs.length === 0
    ? Math.round(totalPool * dealerPoolPct * 100) / 100
    : (floor.length === 0 ? totalPool : (dealers.length === 0 ? 0 : Math.round(totalPool * dealerPoolPct * 100) / 100));
  const floorPool = logs.length === 0
    ? Math.max(0, Math.round((totalPool - dealerPool) * 100) / 100)
    : (dealers.length === 0 ? totalPool : (floor.length === 0 ? 0 : Math.max(0, Math.round((totalPool - dealerPool) * 100) / 100)));

  const totalDealerUnits = dealers.reduce((a, d) => a + d.units, 0);
  const totalFloorUnits = floor.reduce((a, f) => a + f.units, 0);

  const payouts = [
    ...dealers.map((d) => ({
      ...d,
      pool_bucket: 'dealer_downs',
      rate_per_unit: totalDealerUnits > 0 ? Math.round((dealerPool / totalDealerUnits) * 100) / 100 : 0,
      payout: totalDealerUnits > 0 ? Math.round((dealerPool * (d.units / totalDealerUnits)) * 100) / 100 : 0,
    })),
    ...floor.map((f) => ({
      ...f,
      pool_bucket: 'floor_points',
      rate_per_unit: totalFloorUnits > 0 ? Math.round((floorPool / totalFloorUnits) * 100) / 100 : 0,
      payout: totalFloorUnits > 0 ? Math.round((floorPool * (f.units / totalFloorUnits)) * 100) / 100 : 0,
    })),
  ];

  const csvRows = ['Staff ID,Name,Role,Bucket,Units,Rate,Payout'];
  for (const p of payouts) {
    csvRows.push([p.staff_id, p.name, p.role, p.pool_bucket, p.units, p.rate_per_unit.toFixed(2), p.payout.toFixed(2)].map(csvCell).join(','));
  }

  return {
    total_pool: totalPool,
    dealer_pool: dealerPool,
    floor_pool: floorPool,
    dealer_pool_pct: dealerPoolPct,
    floor_pool_pct: floorPoolPct,
    total_distributed: Math.round(payouts.reduce((a, p) => a + p.payout, 0) * 100) / 100,
    payouts,
    csv: csvRows.join('\n'),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 13. ONE-CLICK SEASONAL SERIES CLONING & TEMPLATE VERSION DIFF
// ═══════════════════════════════════════════════════════════════════════════

export function cloneTournamentSeriesWithOffset(eventsInput, optionsInput) {
  const opts = toObj(optionsInput);
  const offsetDays = Math.round(toNum(opts.offset_days, 90));
  const newSeriesName = toStr(opts.new_series_name, 'Cloned Series');
  const buyinDelta = toNum(opts.buyin_delta, 0);
  const msOffset = offsetDays * 86400 * 1000;

  const events = toArr(eventsInput).map((ev, idx) => {
    const obj = toObj(ev);
    const origMs = Date.parse(toStr(obj.scheduled_start, '2026-01-01T18:00:00.000Z'));
    const nextIso = Number.isFinite(origMs)
      ? new Date(origMs + msOffset).toISOString()
      : '2026-04-01T18:00:00.000Z';
    const origBuyin = Math.max(0, toNum(obj.buyin_amount, 0));
    const nextBuyin = Math.max(0, origBuyin + buyinDelta);
    const snapshotHash = deterministicHexHash(JSON.stringify({
      levels: toArr(obj.blind_structure),
      starting_chips: toNum(obj.starting_chips, 0),
    })).slice(0, 12);

    return {
      source_event_id: toStr(obj.id, `ev-${idx + 1}`),
      name: toStr(obj.name, `Event #${idx + 1}`),
      series_name: newSeriesName,
      original_start: toStr(obj.scheduled_start, ''),
      cloned_start: nextIso,
      original_buyin: origBuyin,
      cloned_buyin: nextBuyin,
      buyin_diff: nextBuyin - origBuyin,
      immutable_structure_snapshot_hash: snapshotHash,
    };
  });

  return {
    new_series_name: newSeriesName,
    offset_days: offsetDays,
    cloned_count: events.length,
    events,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 14. AUTOMATED EARLY-BIRD BONUS & BUBBLE PROTECTION ENFORCEMENT
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateEarlyBirdAndBubbleProtection(entryInput, tournamentInput, optionsInput) {
  const e = toObj(entryInput);
  const t = toObj(tournamentInput);
  const opts = toObj(optionsInput);
  const registeredLevel = Math.max(0, Math.round(toNum(e.registered_level ?? opts.registered_level, 1)));
  const earlyBirdCutoffLevel = Math.max(0, Math.round(toNum(opts.early_bird_cutoff_level ?? t.early_bird_cutoff_level, 1)));
  const earlyBirdBonusChips = Math.max(0, Math.round(toNum(opts.early_bird_bonus_chips ?? t.early_bird_bonus_chips, 2000)));
  const bubbleProtectionEnabled = opts.bubble_protection_enabled !== false;
  const finishPosition = Math.round(toNum(e.finish_position, 0));
  const paidPlaces = Math.max(0, Math.round(toNum(opts.paid_places ?? t.paid_places, 0)));
  const buyinRefundAmount = Math.max(0, toNum(t.buyin_amount, 0) + toNum(t.buyin_fee, 0));

  const earlyBirdEligible = registeredLevel <= earlyBirdCutoffLevel;
  const bubbleProtected = earlyBirdEligible && bubbleProtectionEnabled;
  const isStoneBubble = paidPlaces > 0 && finishPosition === paidPlaces + 1;
  const refundTriggered = bubbleProtected && isStoneBubble;

  return {
    player_name: toStr(e.player_name, 'Player'),
    early_bird_eligible: earlyBirdEligible,
    bonus_chips_awarded: earlyBirdEligible ? earlyBirdBonusChips : 0,
    bubble_protected: bubbleProtected,
    is_stone_bubble: isStoneBubble,
    refund_voucher_triggered: refundTriggered,
    refund_credit_amount: refundTriggered ? buyinRefundAmount : 0,
    voucher_code: refundTriggered
      ? `BUB-${deterministicHexHash(`${toStr(t.id)}:${toStr(e.id || e.player_name)}`).slice(0, 8).toUpperCase()}`
      : null,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 15. SCOPED MEDIA / LIVE-REPORTER UPDATES NORMALIZER
// ═══════════════════════════════════════════════════════════════════════════

export function buildLiveMediaUpdateEntry(input, optionsInput) {
  const data = toObj(input);
  const opts = toObj(optionsInput);
  const allowedCategories = ['chip_count', 'notable_hand', 'bustout', 'level_note', 'winner'];
  const rawCat = toStr(data.category, 'chip_count').toLowerCase();
  const category = allowedCategories.includes(rawCat) ? rawCat : 'chip_count';
  const headline = toStr(data.headline, 'Tournament Update').slice(0, 140);
  const body = toStr(data.body, '').slice(0, 1200);
  const reporter = toStr(data.reporter_name || opts.reporter_name, 'Media Desk').slice(0, 60);
  const level = Math.max(0, Math.round(toNum(data.level, 0)));
  const createdAt = toStr(data.created_at || opts.now_iso, '2026-01-01T00:00:00.000Z');

  return {
    id: toStr(data.id, `media-${deterministicHexHash(`${createdAt}:${headline}:${reporter}`).slice(0, 10)}`),
    category,
    headline,
    body,
    reporter_name: reporter,
    level,
    player_tags: toArr(data.player_tags).map((p) => toStr(p)).filter(Boolean).slice(0, 8),
    created_at: createdAt,
    public_visible: data.public_visible !== false,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 16. MULTI-CURRENCY & FX CAGE SETTLEMENT
// ═══════════════════════════════════════════════════════════════════════════

export const WAVE8_FX_CURRENCIES = {
  USD: { code: 'USD', symbol: '$', default_rate_to_usd: 1.0 },
  CAD: { code: 'CAD', symbol: 'C$', default_rate_to_usd: 0.73 },
  EUR: { code: 'EUR', symbol: '€', default_rate_to_usd: 1.08 },
  GBP: { code: 'GBP', symbol: '£', default_rate_to_usd: 1.27 },
  MXN: { code: 'MXN', symbol: 'MX$', default_rate_to_usd: 0.055 },
};

export function formatTournamentCurrencyAndFx(amountInput, fromCurrencyInput, toCurrencyInput, optionsInput) {
  const amount = toNum(amountInput, 0);
  const opts = toObj(optionsInput);
  const fromCode = toStr(fromCurrencyInput, 'USD').toUpperCase();
  const toCode = toStr(toCurrencyInput, fromCode).toUpperCase();
  const fromMeta = WAVE8_FX_CURRENCIES[fromCode] || WAVE8_FX_CURRENCIES.USD;
  const toMeta = WAVE8_FX_CURRENCIES[toCode] || WAVE8_FX_CURRENCIES.USD;

  const customRate = toNum(opts.fx_rate, 0);
  const derivedRate = customRate > 0
    ? customRate
    : Math.round((fromMeta.default_rate_to_usd / toMeta.default_rate_to_usd) * 10000) / 10000;
  const converted = Math.round(amount * derivedRate * 100) / 100;
  const fmt = (val, sym) => `${val < 0 ? '-' : ''}${sym}${Math.abs(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return {
    source_currency: fromMeta.code,
    target_currency: toMeta.code,
    source_amount: Math.round(amount * 100) / 100,
    fx_rate: derivedRate,
    converted_amount: converted,
    source_formatted: fmt(amount, fromMeta.symbol),
    converted_formatted: fmt(converted, toMeta.symbol),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 17. SATELLITE SEAT-TO-TARGET AUTO-ENROLLMENT & MULTI-SEAT CREDIT BRIDGE
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateSatelliteSeatBridge(winnersInput, existingTargetEntriesInput, optionsInput) {
  const opts = toObj(optionsInput);
  const targetEventId = toStr(opts.target_tournament_id, '');
  const seatValue = Math.max(0, toNum(opts.seat_value, 1100));
  const multiSeatPolicy = toStr(opts.multi_seat_policy, 'tournament_credit'); // 'tournament_credit' | 'cash_equivalent' | 'transferable_voucher'
  const existingIds = new Set(
    toArr(existingTargetEntriesInput).map((e) => toStr(typeof e === 'object' ? (e.player_id || e.player_name) : e).toLowerCase()).filter(Boolean)
  );

  const actions = [];
  for (const raw of toArr(winnersInput)) {
    const w = toObj(raw);
    const key = toStr(w.player_id || w.player_name).toLowerCase();
    const alreadyEnrolled = key && existingIds.has(key);
    if (key) existingIds.add(key);

    actions.push({
      player_id: toStr(w.player_id, ''),
      player_name: toStr(w.player_name, 'Satellite Winner'),
      target_tournament_id: targetEventId,
      action: alreadyEnrolled ? multiSeatPolicy : 'auto_enroll_target_seat',
      seat_value: seatValue,
      credit_amount: alreadyEnrolled ? seatValue : 0,
    });
  }

  return {
    target_tournament_id: targetEventId,
    seat_value: seatValue,
    multi_seat_policy: multiSeatPolicy,
    auto_enrolled_count: actions.filter((a) => a.action === 'auto_enroll_target_seat').length,
    converted_credit_count: actions.filter((a) => a.action !== 'auto_enroll_target_seat').length,
    total_credit_value: actions.reduce((a, x) => a + x.credit_amount, 0),
    actions,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 18. OFFICIAL SIDE-PROMO & LAST-LONGER AUTO-TRACKER
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateLastLongerSidePromo(promoInput, entriesInput) {
  const promo = toObj(promoInput);
  const entries = toArr(entriesInput).map(toObj);
  const enrolledIds = new Set(toArr(promo.enrolled_entry_ids).map((id) => toStr(id)));
  const poolAmount = Math.max(0, toNum(promo.prize_amount, 0));

  const eligible = entries.filter((e) => {
    const id = toStr(e.id || e.entry_id);
    if (enrolledIds.size > 0) return enrolledIds.has(id);
    return Boolean(e.last_longer_enrolled);
  });

  const active = eligible.filter((e) => {
    const st = toStr(e.status, 'active').toLowerCase();
    return st !== 'eliminated' && st !== 'busted';
  });

  const winner = eligible.length >= 2 && active.length === 1
    ? {
      entry_id: toStr(active[0].id || active[0].entry_id, ''),
      player_name: toStr(active[0].player_name, 'Winner'),
      prize_amount: poolAmount,
    }
    : null;

  return {
    promo_name: toStr(promo.name || promo.promo_name, 'Club Last Longer'),
    prize_amount: poolAmount,
    enrolled_count: eligible.length,
    remaining_count: active.length,
    status: eligible.length < 2 ? 'pending_entries' : winner ? 'winner_crowned' : active.length === 0 ? 'settled' : 'running',
    winner,
    surviving_players: active.map((a) => ({
      entry_id: toStr(a.id || a.entry_id, ''),
      player_name: toStr(a.player_name, 'Player'),
      current_chips: Math.max(0, Math.round(toNum(a.current_chips, 0))),
    })),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 19. ISP-OUTAGE DETERMINISTIC CLOCK CONTINUITY & RECONCILE
// ═══════════════════════════════════════════════════════════════════════════

export function computeOfflineClockContinuity(snapshotInput, nowMsInput) {
  const s = toObj(snapshotInput);
  const capturedAtMs = toNum(s.captured_at_ms, 0);
  const nowMs = Math.max(capturedAtMs, toNum(nowMsInput, capturedAtMs));
  const serverOffsetMs = toNum(s.server_offset_ms, 0);
  const status = toStr(s.status, 'paused').toLowerCase();
  const baseLevel = Math.max(1, Math.round(toNum(s.current_level, 1)));
  const baseRemainingSec = Math.max(0, Math.round(toNum(s.time_remaining_seconds, 0)));
  const levels = toArr(s.blind_structure).map(toObj);

  if (status !== 'running' || capturedAtMs <= 0) {
    return {
      status,
      current_level: baseLevel,
      time_remaining_seconds: baseRemainingSec,
      elapsed_offline_seconds: 0,
      levels_advanced_offline: 0,
      needs_reconcile: false,
    };
  }

  const elapsedSec = Math.max(0, Math.floor(((nowMs + serverOffsetMs) - capturedAtMs) / 1000));
  let level = baseLevel;
  let remaining = baseRemainingSec - elapsedSec;
  let levelsAdvanced = 0;

  while (remaining <= 0 && levelsAdvanced < 50) {
    const nextIdx = level; // 1-based level -> next array index
    const nextLevelObj = levels[nextIdx] || levels[levels.length - 1];
    const nextDurationSec = Math.max(60, Math.round(toNum(nextLevelObj?.duration_minutes, 20) * 60));
    level += 1;
    levelsAdvanced += 1;
    remaining += nextDurationSec;
  }

  return {
    status: 'running',
    current_level: level,
    time_remaining_seconds: Math.max(0, remaining),
    elapsed_offline_seconds: elapsedSec,
    levels_advanced_offline: levelsAdvanced,
    needs_reconcile: elapsedSec >= 15 || levelsAdvanced > 0,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 20. AUTO-GENERATED SHAREABLE WINNER & CASH FINISHER CARD
// ═══════════════════════════════════════════════════════════════════════════

export function buildShareableFinisherCard(entryInput, tournamentInput, optionsInput) {
  const e = toObj(entryInput);
  const t = toObj(tournamentInput);
  const opts = toObj(optionsInput);
  const place = Math.max(1, Math.round(toNum(e.finish_position, 1)));
  const payout = Math.max(0, Math.round(toNum(e.payout_amount, 0) * 100) / 100);
  const entries = Math.max(place, Math.round(toNum(t.total_entries, place)));
  const venue = toStr(opts.venue_name || t.venue_name, 'Smarter.Poker Club');
  const eventName = toStr(t.name, 'Tournament');
  const playerName = toStr(e.player_name, 'Champion');
  const currency = toStr(opts.currency || t.currency, 'USD').toUpperCase();
  const sym = (WAVE8_FX_CURRENCIES[currency] || WAVE8_FX_CURRENCIES.USD).symbol;
  const ordinal = (n) => {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
    if (n % 10 === 1) return `${n}st`;
    if (n % 10 === 2) return `${n}nd`;
    if (n % 10 === 3) return `${n}rd`;
    return `${n}th`;
  };
  const badge = place === 1 ? 'CHAMPION' : place <= 9 ? 'FINAL TABLE' : 'IN THE MONEY';
  const verificationHash = deterministicHexHash(`${toStr(t.id)}:${playerName}:${place}:${payout}`).slice(0, 10).toUpperCase();
  const shareText = `${playerName} finished ${ordinal(place)} of ${entries} in ${eventName} at ${venue} for ${sym}${payout.toLocaleString('en-US')}! #SmarterPoker #ClubCommander`;

  return {
    badge,
    place,
    place_ordinal: ordinal(place),
    player_name: playerName,
    event_name: eventName,
    venue_name: venue,
    total_entries: entries,
    payout,
    payout_formatted: `${sym}${payout.toLocaleString('en-US')}`,
    currency,
    verification_code: `VER-${verificationHash}`,
    share_text: shareText,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 21. 5-MINUTE PRE-FLIGHT GO-LIVE READINESS GATE
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateTournamentPreflightReadiness(contextInput) {
  const c = toObj(contextInput);
  const levels = toArr(c.blind_structure).map(toObj);
  const tabletsOnline = Math.max(0, Math.round(toNum(c.tablets_online, 0)));
  const tablesAssigned = Math.max(0, Math.round(toNum(c.tables_assigned, 0)));
  const printersHealthy = Math.max(0, Math.round(toNum(c.printers_healthy, 0)));
  const wallTvPaired = Boolean(c.wall_tv_paired);
  const buyin = Math.max(0, toNum(c.buyin_amount, 0));
  const startingChips = Math.max(0, toNum(c.starting_chips, 0));

  const structureValid = levels.length >= 3 && levels.every((lv) => lv.is_break || toNum(lv.big_blind, 0) > 0);
  const tabletsReady = tablesAssigned === 0 || tabletsOnline >= tablesAssigned;
  const printersReady = printersHealthy >= 1;
  const economicsReady = startingChips > 0 && buyin >= 0;

  const checks = [
    { id: 'structure', label: 'Blind & Break Structure Valid', passed: structureValid, fix_hint: 'Add At Least 3 Valid Blind Levels With Positive Big Blinds.' },
    { id: 'tablets', label: 'Assigned Table Tablets Online', passed: tabletsReady, fix_hint: `Pair Or Wake ${Math.max(0, tablesAssigned - tabletsOnline)} Table Tablet(s).` },
    { id: 'printers', label: 'Thermal Print Station Reachable', passed: printersReady, fix_hint: 'Verify Registration Or Cage Printer Is Online In Print Station.' },
    { id: 'economics', label: 'Buy-In & Starting Stack Reconciled', passed: economicsReady, fix_hint: 'Set Starting Chips > 0 Before Opening Registration.' },
    { id: 'wall_tv', label: 'Wall TV Clock Display Paired', passed: wallTvPaired, fix_hint: 'Open Clock Display On Room TV Or Pair Via Displays.' },
  ];

  const passedCount = checks.filter((x) => x.passed).length;
  const blockers = checks.filter((x) => !x.passed && (x.id === 'structure' || x.id === 'economics'));

  return {
    ready_to_start: blockers.length === 0,
    all_green: passedCount === checks.length,
    passed_count: passedCount,
    total_checks: checks.length,
    blocker_count: blockers.length,
    checks,
  };
}
