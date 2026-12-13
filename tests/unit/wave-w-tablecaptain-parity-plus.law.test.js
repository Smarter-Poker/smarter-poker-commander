/**
 * Wave W Law Suite — TableCaptain 1:1 Parity + Better
 *
 * Regression locks for:
 *  - Unconstrained Table Rule Tags (`tableRuleTags.js` + `/api/tables/tags`)
 *  - Hardware-Agnostic USB/BT RFID/NFC/Barcode Card Wedge (`useCardWedgeScanner.js`)
 *  - Table Tablet Low-Time & Away-Lock Escalation (`timeAlertEngine.js` + `TabletFloorToolsBar`)
 *  - Dealer One-Tap Seat-Change & Table-Change (`/api/dealer/seat-change`)
 *  - Must-Move Decline & Auto-Promote Enforcement (`/api/games/[id]/must-move-decline`)
 *  - Kiosk Self-Service Tournament Registration (`/api/kiosk/tournament-register`)
 *  - Close-Day Dealer Toke Pool Reconciliation (`/api/reports/close-day-toke-summary`)
 *  - Wall TV Progressive Jackpot / Must-Move / Rule Tags Board (`/api/displays/room-board`)
 *  - Remote Multi-Game Batch Waitlist Join + Call-In Window + Self-Exclusion (`/api/waitlist/public-join`)
 *  - Fail-closed auth, venue scoping, `Cache-Control: private, no-store`, and UI wiring
 */
import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

import {
  CURATED_TABLE_RULE_TAGS,
  normalizeRuleTag,
  normalizeRuleTagList,
  extractTableRuleTags,
  mergeTagsIntoFeatures,
  mergeTagsIntoGameSettings,
} from '../../src/lib/commander/tableRuleTags';
import { parseCardWedgeInput } from '../../src/lib/commander/useCardWedgeScanner';
import {
  classifySeatTimeState,
  summarizeTableTimeAlerts,
} from '../../src/lib/commander/timeAlertEngine';
import { buildDealerSeatChangeEntry } from '../../pages/api/dealer/seat-change';
import { resolveMustMoveDeclineQueue } from '../../pages/api/games/[id]/must-move-decline';
import {
  evaluateTournamentKioskEligibility,
  generateKioskReceiptCode,
} from '../../pages/api/kiosk/tournament-register';
import { computeCloseDayTokeSummary } from '../../pages/api/reports/close-day-toke-summary';
import { buildRoomBoardPayload } from '../../pages/api/displays/room-board';
import { normalizePublicJoinGames } from '../../pages/api/waitlist/public-join';

const ROOT = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Wave W: Table Rule Tags (Unconstrained House Rules)', () => {
  it('normalizes curated tags and sanitizes custom freeform house rules safely', () => {
    expect(CURATED_TABLE_RULE_TAGS.length).toBeGreaterThanOrEqual(12);
    const curated = normalizeRuleTag('bomb_pot');
    expect(curated).toMatchObject({ id: 'bomb_pot', label: 'Bomb Pot', custom: false });

    const custom = normalizeRuleTag('  <script>Every Orbit PLO ~5</script>  ');
    expect(custom.custom).toBe(true);
    expect(custom.label).not.toMatch(/[<>{}~]/);
    expect(custom.label.length).toBeLessThanOrEqual(36);
  });

  it('extracts and merges tags from commander_tables.features and commander_games.settings without clobbering', () => {
    const mergedFeatures = mergeTagsIntoFeatures({ usb_charging: true }, ['bomb_pot', 'Mississippi Straddle', 'Bomb Pot']);
    expect(mergedFeatures.usb_charging).toBe(true);
    expect(mergedFeatures.rule_tags).toEqual(['Bomb Pot', 'Mississippi Straddle']);

    const mergedSettings = mergeTagsIntoGameSettings({ ante: 5 }, ['stand_up', '7-2 Bounty']);
    expect(mergedSettings.ante).toBe(5);
    expect(mergedSettings.rule_tags).toEqual(['Stand-Up Game', '7-2 Bounty']);

    const extracted = extractTableRuleTags(
      { features: mergedFeatures },
      { is_must_move: true, settings: mergedSettings }
    );
    const labels = extracted.map((t) => t.label);
    expect(labels).toContain('Bomb Pot');
    expect(labels).toContain('Stand-Up Game');
    expect(labels).toContain('Must-Move Table');
    expect(normalizeRuleTagList(Array.from({ length: 20 }, (_, i) => `Custom Rule ${i}`)).length).toBe(12);
  });
});

describe('Wave W: Hardware-Agnostic RFID / NFC / Barcode Card Wedge Parser', () => {
  it('parses QR URLs, MagStripe tracks, member codes, UUIDs, and RFID hex UIDs', () => {
    expect(parseCardWedgeInput('https://commander.smarter.poker/check-in?qr=MEM-4821')).toMatchObject({
      valid: true,
      kind: 'qr_url',
      value: 'MEM-4821',
    });
    expect(parseCardWedgeInput('%B441299012345^SMITH/JOHN^2701?')).toMatchObject({
      valid: true,
      kind: 'magstripe',
      value: '441299012345',
    });
    expect(parseCardWedgeInput('mem-9001')).toMatchObject({
      valid: true,
      kind: 'member_code',
      value: 'MEM-9001',
    });
    expect(parseCardWedgeInput('04A1B2C3D4E5')).toMatchObject({
      valid: true,
      kind: 'rfid_uid',
      value: '04A1B2C3D4E5',
    });
    expect(parseCardWedgeInput('ab').valid).toBe(false);
  });
});

describe('Wave W: Table Tablet Time-Alert & Away-Lock Engine', () => {
  it('classifies ok, 15m warn, 5m critical, expired, and 45m/60m away-lock tiers accurately', () => {
    const now = Date.parse('2026-12-05T20:00:00.000Z');
    const mk = (minsAgo, alloc, extra = {}) => ({
      id: `s_${minsAgo}`,
      seat_number: 1,
      player_name: 'Alice',
      status: 'active',
      started_at: new Date(now - minsAgo * 60000).toISOString(),
      time_allocated_minutes: alloc,
      time_added_minutes: 0,
      total_paused_minutes: 0,
      ...extra,
    });

    expect(classifySeatTimeState(mk(30, 120), now).tier).toBe('ok');
    expect(classifySeatTimeState(mk(108, 120), now).tier).toBe('warn_15m');
    expect(classifySeatTimeState(mk(116, 120), now).tier).toBe('critical_5m');
    expect(classifySeatTimeState(mk(125, 120), now).tier).toBe('expired');
    // Added time rescues an expired seat back to ok
    expect(classifySeatTimeState(mk(125, 120, { time_added_minutes: 60 }), now).tier).toBe('ok');
    // Away / meal break lock escalation
    expect(
      classifySeatTimeState(
        mk(100, 120, { status: 'meal_break', paused_at: new Date(now - 50 * 60000).toISOString() }),
        now
      ).tier
    ).toBe('away_warn_45m');
    expect(
      classifySeatTimeState(
        mk(100, 120, { status: 'paused', paused_at: new Date(now - 65 * 60000).toISOString() }),
        now
      ).tier
    ).toBe('away_expired_60m');

    const summary = summarizeTableTimeAlerts([
      mk(30, 120, { seat_number: 1 }),
      mk(116, 120, { seat_number: 2 }),
      mk(125, 120, { seat_number: 3 }),
    ], now);
    expect(summary.total_attention).toBe(2);
    expect(summary.expired_count).toBe(1);
    expect(summary.critical_count).toBe(1);
    expect(summary.alerts[0].seat_number).toBe(3);
  });
});

describe('Wave W: Dealer Seat-Change, Must-Move Decline, Kiosk Tournaments, Tokes & Room Board', () => {
  it('builds Table-Change Board compatible entries for dealer Seat Change & Table Change taps', () => {
    const sc = buildDealerSeatChangeEntry({
      from_table: 4,
      from_seat: 2,
      player_name: 'Marcus Bell',
      request_kind: 'seat_change',
      seat_preference: 'end_seats',
    });
    expect(sc.request_kind).toBe('seat_change');
    expect(sc.target_table).toBe(4);
    expect(sc.seat_preference).toBe('end_seats');
    expect(sc.status).toBe('waiting');

    const tc = buildDealerSeatChangeEntry({
      from_table: 4,
      player_name: 'Marcus Bell',
      request_kind: 'table_change',
      target_table: 'any',
      seat_preference: 9,
    });
    expect(tc.target_table).toBe('any');
    expect(tc.seat_preference).toBe(9);
  });

  it('orders Must-Move decline queue FIFO and auto-promotes next longest-seated candidate', () => {
    const seats = [
      { id: 's2', seat_number: 2, player_name: 'Second', status: 'seated', seated_at: '2026-12-05T18:10:00Z' },
      { id: 's1', seat_number: 1, player_name: 'First', status: 'seated', seated_at: '2026-12-05T18:00:00Z' },
      { id: 's3', seat_number: 3, player_name: 'Third', status: 'seated', seated_at: '2026-12-05T18:20:00Z' },
    ];
    const locked = resolveMustMoveDeclineQueue(seats, 's1', 'lock_seat');
    expect(locked.declined.id).toBe('s1');
    expect(locked.next_candidate.id).toBe('s2');
    expect(locked.ordered_queue.map((s) => s.id)).toEqual(['s2', 's3']);

    const back = resolveMustMoveDeclineQueue(seats, 's1', 'back_of_queue');
    expect(back.next_candidate.id).toBe('s2');
    expect(back.ordered_queue.map((s) => s.id)).toEqual(['s2', 's3', 's1']);
  });

  it('enforces kiosk tournament eligibility and generates valid receipt codes', () => {
    expect(evaluateTournamentKioskEligibility({ status: 'registration', current_entries: 10, max_entries: 50 }).eligible).toBe(true);
    // 'registering' is not a database status; it must not be treated as open.
    expect(evaluateTournamentKioskEligibility({ status: 'registering', current_entries: 10, max_entries: 50 }).eligible).toBe(false);
    const structure = [{ level: 1 }, { level: 2 }, { is_break: true }, { level: 3 }];
    // Running, play level 2 of 2 late-registration levels: still open.
    expect(evaluateTournamentKioskEligibility({ status: 'running', late_registration_levels: 2, current_level: 1, blind_structure: structure }).eligible).toBe(true);
    // The break after level 2 does not close it; play level 3 does.
    expect(evaluateTournamentKioskEligibility({ status: 'running', late_registration_levels: 2, current_level: 2, blind_structure: structure }).eligible).toBe(true);
    expect(evaluateTournamentKioskEligibility({ status: 'running', late_registration_levels: 2, current_level: 3, blind_structure: structure }).eligible).toBe(false);
    expect(evaluateTournamentKioskEligibility({ status: 'registration', current_entries: 50, max_entries: 50 }).eligible).toBe(false);
    expect(generateKioskReceiptCode('abc12345')).toMatch(/^K-ABC1-[A-F0-9]{6}$/);
  });

  it('computes Close-Day Dealer Toke Pool totals and pooled payouts accurately', () => {
    const summary = computeCloseDayTokeSummary([
      { dealer_id: 'd1', dealer_name: 'Sam', duration_minutes: 30, hands_dealt: 18, tips_reported: 40 },
      { dealer_id: 'd1', dealer_name: 'Sam', duration_minutes: 30, hands_dealt: 20, tips_reported: 20 },
      { dealer_id: 'd2', dealer_name: 'Taylor', duration_minutes: 30, hands_dealt: 15, tips_reported: 30 },
    ]);
    expect(summary.total_tokes).toBe(90);
    expect(summary.total_downs).toBe(3);
    expect(summary.per_down_rate).toBe(30);
    expect(summary.dealers[0]).toMatchObject({ dealer_name: 'Sam', downs: 2, pooled_payout: 60 });
    expect(summary.dealers[1]).toMatchObject({ dealer_name: 'Taylor', downs: 1, pooled_payout: 30 });
  });

  it('shapes Wall TV Room Board payload with jackpots, must-move chains, tags, and PII-redacted high hand', () => {
    const payload = buildRoomBoardPayload({
      jackpots: [
        { id: 'jp1', name: 'Bad Beat Jackpot', current_amount: 42500, status: 'active' },
        { id: 'jp2', name: 'Inactive', current_amount: 99999, status: 'paused' },
      ],
      tables: [
        { id: 't1', table_number: 1, game_type: 'NLH', stakes: '2/5', features: { rule_tags: ['Bomb Pot'] }, current_game_id: 'g1' },
        { id: 't2', table_number: 2, game_type: 'NLH', stakes: '2/5', features: {}, current_game_id: 'g2' },
      ],
      games: [
        { id: 'g1', table_id: 't1', game_type: 'NLH', stakes: '2/5', is_must_move: false },
        { id: 'g2', table_id: 't2', game_type: 'NLH', stakes: '2/5', is_must_move: true, parent_game_id: 'g1' },
      ],
      highHands: [
        { id: 'hh1', player_name: 'Jordan Henderson', hand_rank: 'Quad Aces', prize_amount: 500, table_number: 1 },
      ],
    });
    expect(payload.jackpots).toHaveLength(1);
    expect(payload.jackpots[0].current_amount).toBe(42500);
    expect(payload.must_move_chains).toEqual([
      expect.objectContaining({ feeder_table_number: 2, main_table_number: 1 }),
    ]);
    expect(payload.high_hand_leader.player_display).toBe('Jordan H.');
  });

  it('normalizes multi-game batch waitlist joins with deduplication and 5-game cap', () => {
    const batch = normalizePublicJoinGames({
      games: [
        { game_type: 'NLH', stakes: '$1/$3' },
        { game_type: 'nlh', stakes: '1/3' },
        { game_type: 'NLH', stakes: '2/5' },
        { game_type: 'PLO', stakes: '1/2' },
        { game_type: 'PLO', stakes: '2/5' },
        { game_type: 'NLH', stakes: '5/10' },
        { game_type: 'NLH', stakes: '10/20' },
      ],
    });
    expect(batch).toHaveLength(5);
    expect(normalizePublicJoinGames({ game_type: 'NLH', stakes: '1/3' })).toEqual([
      { game_type: 'nlh', stakes: '1/3' },
    ]);
  });
});

describe('Wave W: Fail-Closed Security & Wiring Contracts', () => {
  const newStaffApis = [
    'pages/api/tables/tags.js',
    'pages/api/dealer/seat-change.js',
    'pages/api/games/[id]/must-move-decline.js',
    'pages/api/kiosk/tournament-register.js',
    'pages/api/reports/close-day-toke-summary.js',
    'pages/api/displays/room-board.js',
  ];

  it.each(newStaffApis)('%s enforces guardStaff, denyCrossVenue, rate limiting, and private no-store', (rel) => {
    const src = readSrc(rel);
    expect(src).toContain("res.setHeader('Cache-Control', 'private, no-store')");
    expect(src).toMatch(/guardStaff|guardManager/);
    expect(src).toContain('denyCrossVenue');
    expect(src).toContain('applyRateLimit');
  });

  it('enforces self-exclusion on both kiosk tournament-register and public-join', () => {
    expect(readSrc('pages/api/kiosk/tournament-register.js')).toContain('checkPlayerSelfExclusion');
    const pj = readSrc('pages/api/waitlist/public-join.js');
    expect(pj).toContain('checkPlayerSelfExclusion');
    expect(pj).toContain('call_in_expires_at');
  });

  it('wires all Wave W UI panels into their live Commander operator screens', () => {
    expect(readSrc('pages/commander/floor-calls.js')).toContain('ServiceRequestsDispatchPanel');
    expect(readSrc('pages/commander/tables.js')).toContain('TableRuleTagsDrawer');
    expect(readSrc('pages/commander/waitlist/desk.js')).toContain('TableRuleTagsDrawer');
    expect(readSrc('pages/commander/tablet/[tableNumber].js')).toContain('TabletFloorToolsBar');
    expect(readSrc('pages/commander/must-move.js')).toContain('must-move-decline');
    expect(readSrc('pages/commander/kiosk.js')).not.toContain('KioskTournamentPanel');
    expect(readSrc('pages/commander/kiosk.js')).toContain('KioskAccountPanel');
    expect(readSrc('pages/commander/close-day.js')).toContain('CloseDayTokePoolCard');
    expect(readSrc('pages/commander/displays/combined.js')).toContain('RoomBoardTickerStrip');
    expect(readSrc('pages/commander/displays/waitlist.js')).toContain('RoomBoardTickerStrip');
  });
});
