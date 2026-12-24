/**
 * Club Commander Tournament Operations Suite — Wave 6 Pure Engines
 *
 * 100% null-safe, deterministic, penny-exact, Title-Case-clean pure ES module:
 *  1. Role-Based Thermal Printer Routing & Automatic Failover
 *  2. Interactive Table-Tablet Chip-Race & Color-Up Wizard
 *  3. Real-Time Tournament Integrity & Anti-Collusion Anomaly Detector
 *  4. Best-Stack-Forward Forfeiture & Min-Cash Bonus Workflow
 *  5. Wall TV Break-Time Sponsor & Club-Promo Rotator + Airtime Proof Log
 *  6. Live RFC 5545 .ics Calendar Feed & Embeddable Club Schedule Snippet
 *  7. 1-Tap Post-Event Player Satisfaction Pulse (Tied To Template P&L)
 *  8. Live Late-Reg Seat-Availability & Alternate Wait-Time Meter
 *  9. 1-Click Festival Compliance & CPA Audit Binder Manifest
 * 10. Auto-Sync IndexedDB Offline Queue & Conflict Resolution Payload
 * 11. Player-Authenticated Multi-Event Annual Win/Loss Aggregator
 * 12. Sub-250ms Supabase Realtime Floor Broadcast Envelope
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
// 1. ROLE-BASED THERMAL PRINTER ROUTING & AUTOMATIC FAILOVER
// ═══════════════════════════════════════════════════════════════════════════

export const PRINTER_JOB_ROLE_MAP = {
  seat_card: 'registration',
  wristband: 'registration',
  fast_track_prereg: 'registration',
  payout_slip: 'cage',
  express_payout_pass: 'cage',
  tax_5754: 'cage',
  ft_deal_receipt: 'cage',
  annual_win_loss: 'cage',
  bag_and_tag: 'floor',
  vault_manifest: 'floor',
  bilingual_structure: 'floor',
  winner_press_results: 'floor',
};

export function routeThermalPrintJobWithFailover(rawOpts) {
  const opts = asObj(rawOpts);
  const jobType = String(opts.jobType || 'seat_card').toLowerCase();
  const preferredRole = String(opts.preferredRole || PRINTER_JOB_ROLE_MAP[jobType] || 'registration').toLowerCase();
  const printers = asObjArray(opts.printers);

  const isHealthy = (p) => p.online !== false && p.paper_out !== true && p.paper_low !== true;
  const isAvailable = (p) => p.online !== false && p.paper_out !== true;

  const roleMatches = printers.filter((p) => String(p.role || '').toLowerCase() === preferredRole);
  let selected = roleMatches.find(isHealthy) || roleMatches.find(isAvailable) || null;
  let failoverUsed = false;
  let failoverReason = '';

  if (!selected) {
    const fallback = printers.find(isHealthy) || printers.find(isAvailable) || null;
    if (fallback) {
      selected = fallback;
      failoverUsed = true;
      failoverReason = `Primary ${preferredRole.toUpperCase()} Printer Unavailable — Routed To ${String(fallback.name || fallback.id || 'Backup Printer')}`;
    }
  }

  return {
    job_type: jobType,
    preferred_role: preferredRole,
    routed: Boolean(selected),
    failover_used: failoverUsed,
    failover_reason: failoverReason,
    printer_id: selected ? String(selected.id || selected.name || '') : null,
    printer_name: selected ? String(selected.name || selected.id || 'Printer') : 'Browser Print Fallback',
    printer_role: selected ? String(selected.role || preferredRole) : preferredRole,
    protocol: selected ? String(selected.protocol || 'cloudprnt') : 'browser_dialog',
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. INTERACTIVE TABLE-TABLET CHIP-RACE & COLOR-UP WIZARD
// ═══════════════════════════════════════════════════════════════════════════

const CARD_RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUIT_ORDER = { C: 1, D: 2, H: 3, S: 4 };

function cardScore(cardCode) {
  const s = String(cardCode || '').trim().toUpperCase();
  if (s.length < 2) return 0;
  const rawRank = s.slice(0, -1);
  const rank = rawRank === '10' ? 'T' : rawRank;
  const suit = s.slice(-1);
  const rIdx = CARD_RANKS.indexOf(rank);
  const sIdx = SUIT_ORDER[suit] || 0;
  if (rIdx < 0 || sIdx === 0) return 0;
  return (rIdx + 2) * 10 + sIdx;
}

export function computeChipRaceAudit(rawOpts) {
  const opts = asObj(rawOpts);
  const retiringDenom = Math.max(1, toNum(opts.retiringDenom, 25));
  const nextDenom = Math.max(retiringDenom, toNum(opts.nextDenom, 100));
  const seats = asObjArray(opts.seats);

  const normalized = seats.map((s, idx) => {
    const oddChips = Math.max(0, Math.floor(toNum(s.odd_chips, 0)));
    const drawnCards = Array.isArray(s.drawn_cards) ? s.drawn_cards.map(String) : [];
    const bestCard = drawnCards.reduce((best, c) => (cardScore(c) > cardScore(best) ? c : best), '');
    return {
      seat_number: Math.max(1, Math.floor(toNum(s.seat_number, idx + 1))),
      player_name: String(s.player_name || `Seat ${idx + 1}`),
      odd_chips: oddChips,
      odd_value: oddChips * retiringDenom,
      drawn_cards: drawnCards,
      best_card: bestCard,
      best_score: cardScore(bestCard),
    };
  });

  const totalOddValue = normalized.reduce((acc, s) => acc + s.odd_value, 0);
  const newChipsAwardedCount = totalOddValue > 0 ? Math.ceil(totalOddValue / nextDenom) : 0;
  const totalAwardedValue = newChipsAwardedCount * nextDenom;
  const chipDrift = totalAwardedValue - totalOddValue;

  const ranked = [...normalized]
    .filter((s) => s.odd_chips > 0)
    .sort((a, b) => (b.best_score - a.best_score) || (a.seat_number - b.seat_number));

  const winners = ranked.slice(0, newChipsAwardedCount).map((w) => ({
    seat_number: w.seat_number,
    player_name: w.player_name,
    winning_card: w.best_card || 'High Card',
    awarded_value: nextDenom,
  }));
  const winnersAwardedTotal = winners.reduce((acc, w) => acc + w.awarded_value, 0);

  return {
    retiring_denom: retiringDenom,
    next_denom: nextDenom,
    total_odd_value: totalOddValue,
    new_chips_awarded_count: newChipsAwardedCount,
    total_awarded_value: totalAwardedValue,
    chip_drift: chipDrift,
    winners,
    reconciled: totalAwardedValue === totalOddValue + chipDrift && winnersAwardedTotal === totalAwardedValue,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. REAL-TIME TOURNAMENT INTEGRITY & ANTI-COLLUSION ANOMALY DETECTOR
// ═══════════════════════════════════════════════════════════════════════════

export function detectTournamentIntegrityAnomalies(rawOpts) {
  const opts = asObj(rawOpts);
  const entries = asObjArray(opts.entries);
  const eliminations = asObjArray(opts.eliminations);
  const manualEdits = asObjArray(opts.manualEdits);
  const bountyClaims = asObjArray(opts.bountyClaims);
  const editThresholdPct = clamp(toNum(opts.editThresholdPct, 30), 5, 100);

  const alerts = [];

  // 1. Double-seated active player check
  const activeByPlayer = new Map();
  for (const e of entries) {
    const status = String(e.status || '').toLowerCase();
    if (status !== 'active' && status !== 'seated') continue;
    const pid = String(e.player_id || e.player_name || '').trim().toLowerCase();
    if (!pid) continue;
    const list = activeByPlayer.get(pid) || [];
    list.push(e);
    activeByPlayer.set(pid, list);
  }
  for (const [, list] of activeByPlayer.entries()) {
    if (list.length > 1) {
      alerts.push({
        severity: 'high',
        code: 'DOUBLE_SEATED_ACTIVE_PLAYER',
        title: 'Duplicate Active Seat Detected',
        detail: `${list[0].player_name || 'Player'} Appears Active On ${list.length} Seats Simultaneously.`,
        player_id: list[0].player_id || null,
      });
    }
  }

  // 2. Rapid repeated bust-and-reentry between same pair (potential chip-dumping)
  const pairCounts = new Map();
  for (const el of eliminations) {
    const a = String(el.eliminated_player_id || '').trim();
    const b = String(el.eliminator_player_id || '').trim();
    if (!a || !b || a === b) continue;
    const key = `${a}__${b}`;
    pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
  }
  for (const [key, count] of pairCounts.entries()) {
    if (count >= 2) {
      const [victim, killer] = key.split('__');
      alerts.push({
        severity: 'high',
        code: 'REPEATED_PAIR_ELIMINATION',
        title: 'Repeated Pair Elimination Pattern',
        detail: `Player ${victim} Eliminated By ${killer} ${count} Times In The Same Event.`,
        player_id: victim,
      });
    }
  }

  // 3. Bounty claims exceeding verified eliminations
  const verifiedKoByPlayer = new Map();
  for (const el of eliminations) {
    const killer = String(el.eliminator_player_id || '').trim();
    if (killer) verifiedKoByPlayer.set(killer, (verifiedKoByPlayer.get(killer) || 0) + 1);
  }
  for (const claim of bountyClaims) {
    const pid = String(claim.player_id || '').trim();
    const claimed = Math.max(0, Math.floor(toNum(claim.claimed_bounties, 0)));
    const verified = verifiedKoByPlayer.get(pid) || 0;
    if (pid && claimed > verified) {
      alerts.push({
        severity: 'medium',
        code: 'BOUNTY_CLAIM_EXCEEDS_KO',
        title: 'Bounty Claim Exceeds Verified Knockouts',
        detail: `${claim.player_name || pid} Claimed ${claimed} Bounties With Only ${verified} Verified Eliminations.`,
        player_id: pid,
      });
    }
  }

  // 4. Unapproved manual chip edits outside breaks
  for (const ed of manualEdits) {
    const before = Math.max(1, toNum(ed.chips_before, 0));
    const after = Math.max(0, toNum(ed.chips_after, 0));
    const pctChange = (Math.abs(after - before) / before) * 100;
    if (pctChange >= editThresholdPct && !ed.during_break && !ed.supervisor_pin_verified) {
      alerts.push({
        severity: 'medium',
        code: 'UNAPPROVED_MANUAL_CHIP_EDIT',
        title: 'Large Unapproved Chip Edit Outside Break',
        detail: `${ed.player_name || 'Player'} Stack Changed By ${Math.round(pctChange)}% Without Supervisor PIN.`,
        player_id: ed.player_id || null,
      });
    }
  }

  const highCount = alerts.filter((a) => a.severity === 'high').length;
  return {
    anomaly_count: alerts.length,
    high_severity_count: highCount,
    clean: alerts.length === 0,
    alerts,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. BEST-STACK-FORWARD FORFEITURE & MIN-CASH BONUS WORKFLOW
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateBestStackForwardForfeiture(rawOpts) {
  const opts = asObj(rawOpts);
  const bags = asObjArray(opts.bags);
  const minCashBonusDollars = Math.max(0, toNum(opts.minCashBonusDollars, 0));

  const byPlayer = new Map();
  for (const b of bags) {
    const pid = String(b.player_id || b.player_name || '').trim().toLowerCase();
    if (!pid) continue;
    const list = byPlayer.get(pid) || [];
    list.push({
      bag_id: String(b.bag_id || b.id || ''),
      player_id: b.player_id || null,
      player_name: String(b.player_name || 'Player'),
      flight_label: String(b.flight_label || 'Day 1'),
      chip_count: Math.max(0, toNum(b.chip_count, 0)),
    });
    byPlayer.set(pid, list);
  }

  const keptBags = [];
  const forfeitedBags = [];
  let totalBonusCents = 0;

  for (const [, list] of byPlayer.entries()) {
    list.sort((a, b) => (b.chip_count - a.chip_count) || a.bag_id.localeCompare(b.bag_id));
    keptBags.push(list[0]);
    for (let i = 1; i < list.length; i += 1) {
      const bonusCents = toCents(minCashBonusDollars);
      totalBonusCents += bonusCents;
      const code = `BSF-${simpleHashHex(`${list[i].bag_id}|${list[i].player_name}|${list[i].chip_count}`).slice(0, 8)}`;
      forfeitedBags.push({
        ...list[i],
        forfeited: true,
        locked_from_day2_redraw: true,
        min_cash_bonus: fromCents(bonusCents),
        forfeiture_receipt_code: code,
      });
    }
  }

  return {
    unique_day2_players: keptBags.length,
    forfeited_bag_count: forfeitedBags.length,
    total_min_cash_bonus: fromCents(totalBonusCents),
    kept_bags: keptBags,
    forfeited_bags: forfeitedBags,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. WALL TV BREAK-TIME SPONSOR & CLUB-PROMO ROTATOR + AIRTIME LOG
// ═══════════════════════════════════════════════════════════════════════════

export function selectBreakSponsorSlideAndLogAirtime(rawOpts) {
  const opts = asObj(rawOpts);
  const slides = asObjArray(opts.slides).filter((s) => s.active !== false);
  const isBreak = Boolean(opts.isBreak);
  const rotationIndex = Math.max(0, Math.floor(toNum(opts.rotationIndex, 0)));
  const slotSeconds = clamp(toNum(opts.slotSeconds, 20), 5, 120);

  if (!isBreak || slides.length === 0) {
    return {
      should_display: false,
      active_slide: null,
      next_index: rotationIndex,
      airtime_entry: null,
    };
  }

  const idx = rotationIndex % slides.length;
  const slide = slides[idx];
  return {
    should_display: true,
    active_slide: {
      id: String(slide.id || `sponsor-${idx + 1}`),
      sponsor_name: String(slide.sponsor_name || 'Club Partner'),
      headline: String(slide.headline || ''),
      tagline: String(slide.tagline || ''),
      logo_url: String(slide.logo_url || ''),
      slot_seconds: slotSeconds,
    },
    next_index: (idx + 1) % slides.length,
    airtime_entry: {
      slide_id: String(slide.id || `sponsor-${idx + 1}`),
      sponsor_name: String(slide.sponsor_name || 'Club Partner'),
      seconds_displayed: slotSeconds,
      impressions: 1,
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. LIVE RFC 5545 .ICS CALENDAR FEED & EMBEDDABLE SCHEDULE SNIPPET
// ═══════════════════════════════════════════════════════════════════════════

function formatIcsUtc(dateVal) {
  const d = new Date(dateVal);
  if (!Number.isFinite(d.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function escapeIcsText(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

export function buildTournamentSeriesIcsFeed(rawOpts) {
  const opts = asObj(rawOpts);
  const venueName = String(opts.venueName || 'Club Commander Poker Room');
  const tournaments = asObjArray(opts.tournaments);
  const baseUrl = String(opts.baseUrl || 'https://commander.smarter.poker').replace(/\/$/, '');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Smarter.Poker//Club Commander Tournament Schedule//EN',
    `X-WR-CALNAME:${escapeIcsText(venueName)} Tournaments`,
  ];

  let eventCount = 0;
  for (const t of tournaments) {
    const dtStart = formatIcsUtc(t.scheduled_start || t.start_time);
    if (!dtStart) continue;
    const startMs = new Date(t.scheduled_start || t.start_time).getTime();
    const durationMin = clamp(toNum(t.estimated_duration_minutes, 240), 30, 1440);
    const dtEnd = formatIcsUtc(startMs + durationMin * 60000);
    const uid = `${String(t.id || simpleHashHex(`${t.name}|${dtStart}`))}@commander.smarter.poker`;
    const gtd = toNum(t.guaranteed_pool, 0);
    const buyin = toNum(t.buyin_amount, 0);
    const desc = `Buy-In: $${buyin}${gtd > 0 ? ` | Guaranteed: $${gtd.toLocaleString('en-US')}` : ''} | Live Hub: ${baseUrl}/commander/tournaments/${encodeURIComponent(String(t.id || ''))}/public`;

    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:${escapeIcsText(t.name || 'Tournament')}`,
      `LOCATION:${escapeIcsText(venueName)}`,
      `DESCRIPTION:${escapeIcsText(desc)}`,
      'END:VEVENT'
    );
    eventCount += 1;
  }

  lines.push('END:VCALENDAR');
  return {
    event_count: eventCount,
    content_type: 'text/calendar; charset=utf-8',
    ics_body: `${lines.join('\r\n')}\r\n`,
  };
}

export function buildClubScheduleEmbedSnippet(rawOpts) {
  const opts = asObj(rawOpts);
  const venueId = String(opts.venueId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const baseUrl = String(opts.baseUrl || 'https://commander.smarter.poker').replace(/\/$/, '');
  const height = clamp(toNum(opts.height, 640), 320, 1400);
  const icsUrl = `${baseUrl}/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}&format=ics`;
  const iframeUrl = `${baseUrl}/commander/displays/embed?venue_id=${encodeURIComponent(venueId)}&mode=tournaments`;
  const iframeHtml = `<iframe src="${iframeUrl}" title="Live Tournament Schedule" width="100%" height="${height}" style="border:0;border-radius:12px;" loading="lazy"></iframe>`;
  return {
    venue_id: venueId,
    ics_url: icsUrl,
    iframe_url: iframeUrl,
    iframe_html: iframeHtml,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. 1-TAP POST-EVENT PLAYER SATISFACTION PULSE
// ═══════════════════════════════════════════════════════════════════════════

export function summarizePlayerSatisfactionPulse(rawOpts) {
  const opts = asObj(rawOpts);
  const responses = asObjArray(opts.responses);
  if (responses.length === 0) {
    return {
      response_count: 0,
      avg_overall: 0,
      avg_structure: 0,
      avg_dealers: 0,
      avg_room: 0,
      nps_score: 0,
    };
  }

  let sumOverall = 0;
  let sumStructure = 0;
  let sumDealers = 0;
  let sumRoom = 0;
  let promoters = 0;
  let detractors = 0;

  for (const r of responses) {
    const s = clamp(toNum(r.structure_rating ?? r.rating, 5), 1, 5);
    const d = clamp(toNum(r.dealers_rating ?? r.rating, 5), 1, 5);
    const rm = clamp(toNum(r.room_rating ?? r.rating, 5), 1, 5);
    const overall = (s + d + rm) / 3;
    sumStructure += s;
    sumDealers += d;
    sumRoom += rm;
    sumOverall += overall;
    if (overall >= 4.5) promoters += 1;
    else if (overall <= 3.0) detractors += 1;
  }

  const n = responses.length;
  const round1 = (v) => Math.round((v / n) * 10) / 10;
  const nps = Math.round(((promoters - detractors) / n) * 100);

  return {
    response_count: n,
    avg_overall: round1(sumOverall),
    avg_structure: round1(sumStructure),
    avg_dealers: round1(sumDealers),
    avg_room: round1(sumRoom),
    nps_score: nps,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. LIVE LATE-REG SEAT-AVAILABILITY & ALTERNATE WAIT-TIME METER
// ═══════════════════════════════════════════════════════════════════════════

export function computeLiveSeatAvailabilityMeter(rawOpts) {
  const opts = asObj(rawOpts);
  const totalSeatsConfigured = Math.max(0, Math.floor(toNum(opts.totalSeatsConfigured, 0)));
  const seatedPlayers = Math.max(0, Math.floor(toNum(opts.seatedPlayers, 0)));
  const alternatesWaiting = Math.max(0, Math.floor(toNum(opts.alternatesWaiting, 0)));
  const avgBustsPerHour = Math.max(1, toNum(opts.avgBustsPerHour, 12));

  const openSeatsNow = Math.max(0, totalSeatsConfigured - seatedPlayers);
  const estWaitMinutes = openSeatsNow > 0
    ? 0
    : Math.max(1, Math.ceil(((alternatesWaiting + 1) / avgBustsPerHour) * 60));

  let status = 'immediate_seating';
  let label = `${openSeatsNow} Open Seat${openSeatsNow === 1 ? '' : 's'} Now`;
  if (openSeatsNow === 0) {
    status = alternatesWaiting > 0 ? 'alternate_queue' : 'at_capacity';
    label = alternatesWaiting > 0
      ? `Alternates Waiting: ${alternatesWaiting} (~${estWaitMinutes}m Est. Wait)`
      : `At Capacity (~${estWaitMinutes}m Est. Wait)`;
  }

  return {
    total_seats_configured: totalSeatsConfigured,
    seated_players: seatedPlayers,
    open_seats_now: openSeatsNow,
    alternates_waiting: alternatesWaiting,
    est_wait_minutes: estWaitMinutes,
    status,
    label,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. 1-CLICK FESTIVAL COMPLIANCE & CPA AUDIT BINDER MANIFEST
// ═══════════════════════════════════════════════════════════════════════════

export function buildFestivalAuditBinderManifest(rawOpts) {
  const opts = asObj(rawOpts);
  const festivalName = String(opts.festivalName || 'Tournament Festival');
  const venueName = String(opts.venueName || 'Poker Room');
  const events = asObjArray(opts.events);

  let totalPrizePoolCents = 0;
  let totalEntries = 0;
  let totalTaxForms = 0;
  let totalRulings = 0;
  let totalShiftHandoffs = 0;

  const sections = events.map((ev, idx) => {
    const poolCents = toCents(ev.prize_pool || 0);
    const entries = Math.max(0, Math.floor(toNum(ev.total_entries, 0)));
    const taxCount = Math.max(0, Math.floor(toNum(ev.tax_forms_count, 0)));
    const rulings = Math.max(0, Math.floor(toNum(ev.tda_rulings_count, 0)));
    const handoffs = Math.max(0, Math.floor(toNum(ev.cage_handoffs_count, 0)));
    totalPrizePoolCents += poolCents;
    totalEntries += entries;
    totalTaxForms += taxCount;
    totalRulings += rulings;
    totalShiftHandoffs += handoffs;
    return {
      event_index: idx + 1,
      tournament_id: String(ev.id || `event-${idx + 1}`),
      tournament_name: String(ev.name || `Event #${idx + 1}`),
      total_entries: entries,
      prize_pool: fromCents(poolCents),
      tax_forms_count: taxCount,
      tda_rulings_count: rulings,
      cage_handoffs_count: handoffs,
      closeout_verified: Boolean(ev.closeout_verified),
    };
  });

  const digest = simpleHashHex(JSON.stringify({ festivalName, venueName, sections }));
  return {
    binder_id: `BINDER-${digest.slice(0, 10)}`,
    festival_name: festivalName,
    venue_name: venueName,
    event_count: sections.length,
    total_entries: totalEntries,
    total_prize_pool: fromCents(totalPrizePoolCents),
    total_tax_forms: totalTaxForms,
    total_tda_rulings: totalRulings,
    total_cage_handoffs: totalShiftHandoffs,
    integrity_sha_digest: digest,
    sections,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 10. AUTO-SYNC INDEXEDDB OFFLINE QUEUE & CONFLICT RESOLVER
// ═══════════════════════════════════════════════════════════════════════════

export function evaluateIndexedDbSyncBatch(rawOpts) {
  const opts = asObj(rawOpts);
  const pendingItems = asObjArray(opts.pendingItems);
  const serverVersionMap = asObj(opts.serverVersionMap);

  const readyToReplay = [];
  const conflicts = [];

  for (const item of pendingItems) {
    const entityKey = String(item.entity_id || item.action || 'global');
    const serverVer = serverVersionMap[entityKey];
    if (item.expected_version != null && serverVer != null && Number(item.expected_version) !== Number(serverVer)) {
      conflicts.push({
        idempotency_key: String(item.idempotency_key || ''),
        action: String(item.action || ''),
        entity_id: entityKey,
        client_version: Number(item.expected_version),
        server_version: Number(serverVer),
        resolution_options: ['Keep Server State', 'Force Client Replay'],
      });
    } else {
      readyToReplay.push(item);
    }
  }

  return {
    ready_count: readyToReplay.length,
    conflict_count: conflicts.length,
    can_auto_sync: readyToReplay.length > 0 && conflicts.length === 0,
    ready_to_replay: readyToReplay,
    conflicts,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 11. PLAYER-AUTHENTICATED MULTI-EVENT ANNUAL WIN/LOSS AGGREGATOR
// ═══════════════════════════════════════════════════════════════════════════

export function evaluatePlayerSelfServiceSession(rawOpts) {
  const opts = asObj(rawOpts);
  const playerId = String(opts.playerId || '').trim();
  const taxYear = Math.max(2020, Math.floor(toNum(opts.taxYear, 2026)));
  const entries = asObjArray(opts.entries);

  const filtered = entries.filter((e) => {
    const matchesPlayer = !playerId || String(e.player_id || '').trim() === playerId;
    const rawDate = String(e.event_date || e.created_at || '');
    const yr = rawDate.length >= 4 ? Number(rawDate.slice(0, 4)) : taxYear;
    return matchesPlayer && (!Number.isFinite(yr) || yr === taxYear);
  });

  let inCents = 0;
  let outCents = 0;
  for (const e of filtered) {
    inCents += toCents(e.buyin_amount) + toCents(e.rebuy_amount) + toCents(e.addon_amount);
    outCents += toCents(e.payout_amount) + toCents(e.bounty_payout);
  }

  return {
    player_id: playerId || null,
    tax_year: taxYear,
    event_count: filtered.length,
    total_buyins_and_addons: fromCents(inCents),
    total_payouts_and_bounties: fromCents(outCents),
    net_profit_loss: fromCents(outCents - inCents),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 12. SUB-250MS SUPABASE REALTIME FLOOR BROADCAST ENVELOPE
// ═══════════════════════════════════════════════════════════════════════════

export function buildRealtimeFloorBroadcastPayload(rawOpts) {
  const opts = asObj(rawOpts);
  const tournamentId = String(opts.tournamentId || '').trim();
  const eventType = String(opts.eventType || 'floor_dispatch_ticket').trim();
  const tableNumber = Math.max(0, Math.floor(toNum(opts.tableNumber, 0)));
  const payload = asObj(opts.payload);
  return {
    channel: `commander-tournament-floor:${tournamentId || 'global'}`,
    event: eventType,
    table_number: tableNumber || null,
    priority: eventType === 'floor_dispatch_ticket' || eventType === 'record_player_penalty' ? 'urgent' : 'normal',
    payload,
  };
}
