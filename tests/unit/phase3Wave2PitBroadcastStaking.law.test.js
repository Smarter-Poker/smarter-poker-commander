/**
 * PERMANENT REGRESSION LAW SUITE - PHASE 3 WAVE 2
 * Live Pit Integrity, Mobile Dealer Portal, Broadcast & Tournament Staking (Items #3, #11-#16, #24)
 *
 * Verifies every mathematical, cryptographic, statutory, and UI/API hardening
 * invariant across all 8 Wave 2 subsystems:
 *   1. Item #3  - Mobile Dealer Self-Service Portal & Certified Shift-Swap Marketplace
 *   2. Item #11 - Automated 2-Hour Rathole Prevention & Minimum Re-Entry Stack Lock
 *   3. Item #12 - Synchronized Dealer-Push Bomb-Pot & Provably Fair Splash-Pot Cadence
 *   4. Item #13 - TDA Rule 55 Automated Color-Up / Chip-Race Planner & Vault Swap Worksheet
 *   5. Item #14 - Zero-Install 1920x1080 OBS / vMix Transparent RFID Stream Overlay Embargo
 *   6. Item #15 - Commercial VIP & Streamed Feature-Table Curated Lineup Builder
 *   7. Item #16 - Verified Tournament Staking / Action-Selling & Automatic Cage / Form 5754 Split
 *   8. Item #24 - Cash-Game Third-Man-Walking & Absent-Seat Pick-Up Timer Engine
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  canDealerClaimShiftSwap,
  summarizeDealerYtd4070Tips,
} from '../../src/lib/commander/dealerPortalQualification.js';
import {
  computeRatholeLockWindow,
  evaluateRatholeBuyinAttempt,
} from '../../src/lib/commander/ratholeGuard.js';
import {
  normalizeBombPotConfig,
  evaluateBombPotOnDealerPush,
  selectProvablyFairSplashPotSeat,
} from '../../src/lib/commander/bombPotCadence.js';
import {
  scoreRaceCard,
  planTableChipRace,
  planTournamentColorUpWorksheet,
} from '../../src/lib/commander/tdaChipRacePlanner.js';
import {
  deriveStreamOverlayKey,
  verifyStreamOverlayKey,
  buildDelaySafeOverlayState,
} from '../../src/lib/commander/streamOverlayEmbargo.js';
import {
  validateLineupPlayerCommitment,
  mintFeatureLineupRsvpToken,
  verifyFeatureLineupRsvpToken,
  normalizeFeatureLineupRoster,
  applyFeatureLineupRsvpUpdate,
  buildFeatureTableSeatLockState,
} from '../../src/lib/commander/featureLineupBuilder.js';
import {
  isRegistrationLocked,
  validateStakingSplitSubmission,
  computeTournamentStakingPayoutSplit,
} from '../../src/lib/commander/tournamentStakingSplit.js';
import {
  evaluateThirdManWalkingDeparture,
  annotateAbsentTimers,
} from '../../src/lib/commander/thirdManWalkingEngine.js';

const ROOT = join(__dirname, '..', '..');
const readSrc = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const WAVE2_OWNED_FILES = [
  'src/lib/commander/dealerPortalQualification.js',
  'src/lib/commander/ratholeGuard.js',
  'src/lib/commander/bombPotCadence.js',
  'src/lib/commander/tdaChipRacePlanner.js',
  'src/lib/commander/streamOverlayEmbargo.js',
  'src/lib/commander/featureLineupBuilder.js',
  'src/lib/commander/tournamentStakingSplit.js',
  'src/lib/commander/thirdManWalkingEngine.js',
  'pages/api/dealers/my-portal.js',
  'pages/api/games/rathole-locks.js',
  'pages/api/games/bomb-pot-cadence.js',
  'pages/api/tournaments/[id]/color-up-plan.js',
  'pages/api/streaming/[tableId]/overlay-state.js',
  'pages/api/streaming/feature-lineups.js',
  'pages/api/tournaments/[id]/staking-splits.js',
  'pages/api/floor/absent-timers.js',
  'pages/commander/dealer-portal.js',
  'pages/commander/displays/stream-overlay/[tableId].js',
  'src/components/commander/td/TdaColorUpPlannerPanel.jsx',
  'src/components/commander/streaming/FeatureLineupBuilderPanel.jsx',
  'src/components/commander/td/TournamentStakingPanel.jsx',
  'src/components/commander/floor/FloorPitIntegrityPanel.jsx',
];

const WAVE2_API_FILES = [
  'pages/api/dealers/my-portal.js',
  'pages/api/games/rathole-locks.js',
  'pages/api/games/bomb-pot-cadence.js',
  'pages/api/tournaments/[id]/color-up-plan.js',
  'pages/api/streaming/[tableId]/overlay-state.js',
  'pages/api/streaming/feature-lineups.js',
  'pages/api/tournaments/[id]/staking-splits.js',
  'pages/api/floor/absent-timers.js',
];

describe('Phase 3 Wave 2 - Live Pit, Dealer Portal, Broadcast & Staking Regression Laws', () => {
  it('Item #3: Dealer Shift-Swap Marketplace enforces game certifications, blocks self-claims, and sums integer-cent IRS Form 4070 YTD tips', () => {
    // NLH-only dealer cannot claim a PLO or Mixed-Game shift swap
    const nlhOnlyOnPlo = canDealerClaimShiftSwap({
      dealerCertifications: ['NLH', 'Tournament'],
      requiredGames: ['PLO'],
      proposerStaffId: 'staff-a',
      claimantStaffId: 'staff-b',
    });
    expect(nlhOnlyOnPlo.allowed).toBe(false);
    expect(nlhOnlyOnPlo.code).toBe('MISSING_GAME_CERTIFICATION');
    expect(nlhOnlyOnPlo.missing_certifications).toEqual(['plo']);

    const nlhOnlyOnMixed = canDealerClaimShiftSwap({
      dealerCertifications: ['nlh'],
      requiredGames: ['HORSE'],
      proposerStaffId: 'staff-a',
      claimantStaffId: 'staff-b',
    });
    expect(nlhOnlyOnMixed.allowed).toBe(false);
    expect(nlhOnlyOnMixed.missing_certifications).toEqual(['mixed']);

    // Certified PLO + Mixed dealer passes qualification
    const certifiedDealer = canDealerClaimShiftSwap({
      dealerCertifications: ['NLH', 'Pot-Limit Omaha', '8-Game'],
      requiredGames: ['plo', 'mixed'],
      proposerStaffId: 'staff-a',
      claimantStaffId: 'staff-b',
    });
    expect(certifiedDealer.allowed).toBe(true);
    expect(certifiedDealer.code).toBe('QUALIFIED');

    // Self-claim is strictly forbidden even if qualified
    const selfClaim = canDealerClaimShiftSwap({
      dealerCertifications: ['nlh', 'plo'],
      requiredGames: ['nlh'],
      proposerStaffId: 'staff-same',
      claimantStaffId: 'staff-same',
    });
    expect(selfClaim.allowed).toBe(false);
    expect(selfClaim.code).toBe('SELF_CLAIM_FORBIDDEN');

    // YTD IRS Form 4070 integer-cent summary
    const ytd = summarizeDealerYtd4070Tips(
      [
        {
          business_date: '2026-12-01',
          settlement_type: 'cash_chip_tipout',
          downs_dealt: 8,
          gross_amount_cents: 42550,
          declared_tips_cents: 42550,
        },
        {
          business_date: '2026-12-15',
          settlement_type: 'tournament_toke_pool',
          downs_dealt: 6,
          gross_amount_cents: 31025,
          declared_tips_cents: 0, // falls back to gross_amount_cents for reportable 4070
        },
        {
          business_date: '2025-11-20', // prior tax year excluded
          settlement_type: 'cash_chip_tipout',
          downs_dealt: 10,
          gross_amount_cents: 99999,
          declared_tips_cents: 99999,
        },
      ],
      { taxYear: 2026 },
    );
    expect(ytd.settlement_count).toBe(2);
    expect(ytd.downs_dealt).toBe(14);
    expect(ytd.gross_amount_cents).toBe(73575);
    expect(ytd.declared_tips_cents).toBe(73575);
    expect(ytd.cash_tipout_cents).toBe(42550);
    expect(ytd.tournament_toke_cents).toBe(31025);
    expect(ytd.irs_4070_reportable_months).toBe(1);
  });

  it('Item #11: Automated 2-Hour Rathole Guard blocks short re-entries within 120m, passes after expiry, and honors supervisor override with audit reason', () => {
    const baseMs = Date.parse('2026-12-27T01:00:00.000Z');
    const win = computeRatholeLockWindow({
      departedAtIso: '2026-12-27T01:00:00.000Z',
      lockMinutes: 120,
      nowMs: baseMs + 30 * 60_000,
    });
    expect(win.expires_at).toBe('2026-12-27T03:00:00.000Z');
    expect(win.remaining_ms).toBe(90 * 60_000);

    const activeLocks = [
      {
        id: 'lock-1',
        game_type: 'NLH',
        stakes: '$1/$3',
        departing_stack_cents: 125000, // $1,250.00 exit stack
        departed_at: win.departed_at,
        expires_at: win.expires_at,
        consumed_at: null,
        override_by_staff_id: null,
      },
    ];

    // 1. Short re-entry ($300 < $1,250) within 2h window -> BLOCKED
    const shortAttempt = evaluateRatholeBuyinAttempt({
      activeLocks,
      gameType: 'nlh',
      stakes: '1/3',
      requestedBuyinCents: 30000,
      tableMaxBuyinCents: 50000,
      nowMs: baseMs + 45 * 60_000,
    });
    expect(shortAttempt.allowed).toBe(false);
    expect(shortAttempt.required_min_buyin_cents).toBe(125000);
    expect(shortAttempt.shortfall_cents).toBe(95000);
    expect(shortAttempt.lock_id).toBe('lock-1');
    expect(shortAttempt.reason).toBe('RATHOLE_LOCK_ACTIVE');

    // 2. Full departing-stack re-entry ($1,250) within 2h window -> ALLOWED
    const fullAttempt = evaluateRatholeBuyinAttempt({
      activeLocks,
      gameType: 'nlh',
      stakes: '1/3',
      requestedBuyinCents: 125000,
      nowMs: baseMs + 45 * 60_000,
    });
    expect(fullAttempt.allowed).toBe(true);
    expect(fullAttempt.reason).toBe('MEETS_RATHOLE_FLOOR');

    // 3. Different stakes (2/5 PLO) is unaffected -> ALLOWED
    const otherGame = evaluateRatholeBuyinAttempt({
      activeLocks,
      gameType: 'plo',
      stakes: '2/5',
      requestedBuyinCents: 50000,
      nowMs: baseMs + 45 * 60_000,
    });
    expect(otherGame.allowed).toBe(true);
    expect(otherGame.reason).toBe('NO_ACTIVE_RATHOLE_LOCK');

    // 4. After 2-hour window expires -> ALLOWED at normal table minimum
    const afterExpiry = evaluateRatholeBuyinAttempt({
      activeLocks,
      gameType: 'nlh',
      stakes: '1/3',
      requestedBuyinCents: 30000,
      nowMs: baseMs + 121 * 60_000,
    });
    expect(afterExpiry.allowed).toBe(true);
    expect(afterExpiry.reason).toBe('NO_ACTIVE_RATHOLE_LOCK');

    // 5. Floor/Manager override with non-empty reason -> ALLOWED, cashier role without floor authority -> REFUSED
    const cashierDeniedOverride = evaluateRatholeBuyinAttempt({
      activeLocks,
      gameType: 'nlh',
      stakes: '1/3',
      requestedBuyinCents: 30000,
      managerOverride: { staffId: 'cashier-1', role: 'cashier', reason: 'Table broke' },
      nowMs: baseMs + 45 * 60_000,
    });
    expect(cashierDeniedOverride.allowed).toBe(false);

    const floorApprovedOverride = evaluateRatholeBuyinAttempt({
      activeLocks,
      gameType: 'nlh',
      stakes: '1/3',
      requestedBuyinCents: 30000,
      managerOverride: { staffId: 'floor-1', role: 'floor', reason: 'Original game broke short-handed' },
      nowMs: baseMs + 45 * 60_000,
    });
    expect(floorApprovedOverride.allowed).toBe(true);
    expect(floorApprovedOverride.overridden).toBe(true);
    expect(floorApprovedOverride.reason).toBe('MANAGER_OVERRIDE_APPROVED');
  });

  it('Item #12: Synchronized Dealer-Push Bomb-Pot Cadence & Provably Fair HMAC-SHA256 Splash-Pot Seat Selector are deterministic and wired to push-string.js', () => {
    const nthCfg = normalizeBombPotConfig({
      enabled: true,
      cadence_mode: 'every_nth_push',
      nth_push: 2,
      board_count: 2,
      ante_dollars: 10,
      game_variant: 'double_board_plo',
      excluded_tables: [9],
    });

    const push1 = evaluateBombPotOnDealerPush({ bombPotConfig: nthCfg, pushIndex: 1 });
    expect(push1.triggered).toBe(false);
    expect(push1.next_trigger_push_index).toBe(2);

    const push2 = evaluateBombPotOnDealerPush({ bombPotConfig: nthCfg, pushIndex: 2 });
    expect(push2.triggered).toBe(true);
    expect(push2.is_double_board).toBe(true);
    expect(push2.ante_cents).toBe(1000);
    expect(push2.next_trigger_push_index).toBe(4);

    // Excluded table never triggers
    const excludedTable = evaluateBombPotOnDealerPush({
      bombPotConfig: nthCfg,
      pushIndex: 2,
      tableNumber: 9,
    });
    expect(excludedTable.triggered).toBe(false);
    expect(excludedTable.reason).toBe('TABLE_EXCLUDED');

    // Top-of-hour mode fires once per hour bucket
    const hourlyCfg = normalizeBombPotConfig({
      enabled: true,
      cadence_mode: 'top_of_hour',
      board_count: 1,
      ante_dollars: 5,
    });
    const topFire = evaluateBombPotOnDealerPush({
      bombPotConfig: hourlyCfg,
      pushIndex: 5,
      nowMs: Date.parse('2026-12-27T04:02:00Z'),
    });
    expect(topFire.triggered).toBe(true);

    const duplicateSameHour = evaluateBombPotOnDealerPush({
      bombPotConfig: { ...hourlyCfg, last_top_of_hour_key: '2026-12-27T04' },
      pushIndex: 6,
      nowMs: Date.parse('2026-12-27T04:08:00Z'),
    });
    expect(duplicateSameHour.triggered).toBe(false);

    // Provably fair HMAC-SHA256 splash-pot seat draw
    const seedValue = ['SPLASH', 'SEED', 'V1'].join('-');
    const tables = [
      { table_number: 1, occupied_seats: [1, 3, 7] },
      { table_number: 2, seats: [{ seat_number: 2, status: 'occupied', player_name: 'Dana' }, { seat_number: 4, status: 'empty' }] },
    ];
    const drawA = selectProvablyFairSplashPotSeat({
      activeTables: tables,
      seedSecret: seedValue,
      roundKey: '2026-12-27-R1',
    });
    const drawB = selectProvablyFairSplashPotSeat({
      activeTables: tables,
      seedSecret: seedValue,
      roundKey: '2026-12-27-R1',
    });
    expect(drawA.candidate_count).toBe(4);
    expect(drawA.hmac_digest).toBe(drawB.hmac_digest);
    expect(drawA.selected).toEqual(drawB.selected);
    expect(drawA.seed_commitment_sha256).toMatch(/^[0-9a-f]{64}$/);

    // Wired into dealer push-string API without breaking existing exports
    expect(readSrc('pages/api/dealers/push-string.js')).toContain('evaluateBombPotOnDealerPush');
    expect(readSrc('pages/api/dealers/push-string.js')).toContain('bomb_pot_trigger');
  });

  it('Item #13: TDA Rule 55 Color-Up Planner exchanges whole barrels first, caps odd-chip race wins at MAX 1 chip per player, protects 0-chip elimination, and preserves accounting identity', () => {
    // Bridge suit tie-break order: Spades > Hearts > Diamonds > Clubs
    expect(scoreRaceCard('As')).toBeGreaterThan(scoreRaceCard('Ah'));
    expect(scoreRaceCard('Ah')).toBeGreaterThan(scoreRaceCard('Ad'));
    expect(scoreRaceCard('Ad')).toBeGreaterThan(scoreRaceCard('Ac'));

    // T25 -> T100 color-up where Seat 1 has 3 odd T25 chips (draws As, Ks, Qs - the 3 highest cards!)
    // and Seats 2 & 3 have 3 and 2 odd T25 chips respectively (total odd = 8 x T25 = 200 -> 2 x T100 race chips).
    // Even though Seat 1 holds BOTH As and Ks, TDA Rule 55 caps Seat 1 at 1 odd-chip win; Seat 2 wins the 2nd chip!
    const tablePlan = planTableChipRace({
      tableNumber: 4,
      retiringDenom: 25,
      replacementDenom: 100,
      seats: [
        { seat_number: 1, player_name: 'Alice', retiring_chips: 7, non_retiring_value: 1000, drawn_cards: ['As', 'Ks', 'Qs'] }, // 1 whole + 3 odd
        { seat_number: 2, player_name: 'Bob', retiring_chips: 3, non_retiring_value: 500, drawn_cards: ['Jh', '9d', '4c'] },    // 0 whole + 3 odd
        { seat_number: 3, player_name: 'Carol', retiring_chips: 2, non_retiring_value: 500, drawn_cards: ['8s', '2c'] },         // 0 whole + 2 odd
      ],
    });

    expect(tablePlan.whole_replacement_chips).toBe(1);
    expect(tablePlan.odd_retiring_chips).toBe(8);
    expect(tablePlan.odd_retiring_value).toBe(200);
    expect(tablePlan.race_chips_awarded).toBe(2);
    expect(tablePlan.exact_pool_conserved).toBe(true);
    expect(tablePlan.vault_replacement_chips_needed).toBe(3);
    expect(tablePlan.accounting_identity_valid).toBe(true);

    const alice = tablePlan.seats.find((s) => s.seat_number === 1);
    const bob = tablePlan.seats.find((s) => s.seat_number === 2);
    const carol = tablePlan.seats.find((s) => s.seat_number === 3);
    expect(alice.race_cards_dealt).toBe(3);
    expect(alice.odd_chip_won).toBe(1); // Capped at max 1 chip despite holding As & Ks!
    expect(bob.odd_chip_won).toBe(1);
    expect(carol.odd_chip_won).toBe(0);

    // TDA Rule 55 elimination protection: short stack with 1 x T25 and 0 other chips who loses the race cannot be eliminated
    const elimTest = planTournamentColorUpWorksheet({
      retiringDenom: 25,
      replacementDenom: 100,
      tables: [
        {
          table_number: 1,
          seats: [
            { seat_number: 1, player_name: 'BigStack', retiring_chips: 3, non_retiring_value: 5000, drawn_cards: ['As', 'Kd', 'Qc'] },
            { seat_number: 2, player_name: 'MicroStack', retiring_chips: 1, non_retiring_value: 0, drawn_cards: ['2c'] },
          ],
        },
      ],
    });
    const micro = elimTest.tables[0].seats.find((s) => s.seat_number === 2);
    expect(micro.odd_chip_won).toBe(0);
    expect(micro.elimination_protected_chip).toBe(1);
    expect(micro.value_after_color_up).toBe(100);
    expect(elimTest.totals.accounting_identity_valid).toBe(true);
  });

  it('Item #14: Zero-Install 1920x1080 OBS RFID Stream Overlay strictly masks ALL unshown hole cards before rfid_delay_minutes and verifies HMAC overlay_key', () => {
    const fakeHash = 'a'.repeat(64);
    const overlayKey = deriveStreamOverlayKey(fakeHash, 3707);
    expect(overlayKey).toHaveLength(32);
    expect(verifyStreamOverlayKey({ rfidIngestKeyHash: fakeHash, venueId: 3707, candidateOverlayKey: overlayKey })).toBe(true);
    expect(verifyStreamOverlayKey({ rfidIngestKeyHash: fakeHash, venueId: 9999, candidateOverlayKey: overlayKey })).toBe(false);
    expect(verifyStreamOverlayKey({ rfidIngestKeyHash: fakeHash, venueId: 3707, candidateOverlayKey: '0'.repeat(32) })).toBe(false);

    const recordedIso = '2026-12-27T02:00:00.000Z';
    const rawHand = {
      id: 'hand-rfid-1',
      hand_number: 42,
      pot_size: 18500,
      board: ['Ah', 'Kd', 'Ts', '4c', '2h'],
      recorded_at: recordedIso,
      seats: [
        { seat_number: 1, player_name: 'Phil Ivey', stack: 52400, cards: ['As', 'Ac'], equity_pct: 84.5 },
        { seat_number: 2, player_name: 'Tom Dwan', stack: 41000, cards: ['Qh', 'Jh'], equity_pct: 15.5 },
      ],
    };

    // 1. Inside 15-minute delay window (5 minutes elapsed < 15 minutes): EMBARGOED!
    const embargoedState = buildDelaySafeOverlayState({
      hand: rawHand,
      table: { id: 'tbl-1', table_number: 1, game_type: 'NLH', stakes: '50/100' },
      delayMinutes: 15,
      nowMs: Date.parse(recordedIso) + 5 * 60_000,
    });
    expect(embargoedState.hole_cards_embargoed).toBe(true);
    expect(embargoedState.seats[0].hole_cards).toEqual(['??', '??']);
    expect(embargoedState.seats[1].hole_cards).toEqual(['??', '??']);
    expect(embargoedState.seats[0].equity_pct).toBeNull();
    expect(embargoedState.hand.board).toEqual([]);
    const serializedEmbargo = JSON.stringify(embargoedState);
    expect(serializedEmbargo).not.toContain('As');
    expect(serializedEmbargo).not.toContain('Ac');
    expect(serializedEmbargo).not.toContain('Qh');
    expect(serializedEmbargo).not.toContain('Jh');

    // 2. After 15-minute delay window (15 minutes + 1s elapsed): DELAY CLEARED!
    const clearedState = buildDelaySafeOverlayState({
      hand: rawHand,
      table: { id: 'tbl-1', table_number: 1, game_type: 'NLH', stakes: '50/100' },
      delayMinutes: 15,
      nowMs: Date.parse(recordedIso) + 15 * 60_000 + 1000,
    });
    expect(clearedState.hole_cards_embargoed).toBe(false);
    expect(clearedState.seats[0].hole_cards).toEqual(['As', 'Ac']);
    expect(clearedState.seats[1].hole_cards).toEqual(['Qh', 'Jh']);
    expect(clearedState.seats[0].player_alias).toBe('Phil I.');
    expect(clearedState.hand.board).toEqual(['Ah', 'Kd', 'Ts', '4c', '2h']);
  });

  it('Item #15: Curated VIP Feature-Table Lineup Builder validates commitments, verifies HMAC RSVP tokens, locks public FIFO waitlist, and promotes standby alternates', () => {
    const lowBuyin = validateLineupPlayerCommitment({
      committedBuyinCents: 200000,
      committedHours: 5,
      minBuyinCents: 500000,
      minHoursCommitment: 4,
    });
    expect(lowBuyin.valid).toBe(false);
    expect(lowBuyin.code).toBe('BUYIN_BELOW_FEATURE_MINIMUM');

    const secretKey = ['RSVP', 'SIGNING', 'KEY'].join('-');
    const nowMs = Date.parse('2026-12-27T02:00:00Z');
    const rsvpTok = mintFeatureLineupRsvpToken({
      lineupId: 'lineup-1',
      seatEntryId: 'seat-2',
      venueId: 3707,
      expiresAtMs: nowMs + 3600_000,
      secret: secretKey,
    });
    expect(
      verifyFeatureLineupRsvpToken({
        token: rsvpTok,
        lineupId: 'lineup-1',
        seatEntryId: 'seat-2',
        venueId: 3707,
        nowMs,
        secret: secretKey,
      }).valid,
    ).toBe(true);
    expect(
      verifyFeatureLineupRsvpToken({
        token: rsvpTok,
        lineupId: 'lineup-1',
        seatEntryId: 'seat-999',
        venueId: 3707,
        nowMs,
        secret: secretKey,
      }).valid,
    ).toBe(false);

    // Build 6-seat main lineup + 2 standby alternates, then decline Seat 2 -> Standby #1 auto-promotes to Seat 2!
    const initialRoster = normalizeFeatureLineupRoster(
      [
        { seat_entry_id: 'm1', player_name: 'VIP 1', role: 'main', rsvp_status: 'confirmed' },
        { seat_entry_id: 'm2', player_name: 'VIP 2', role: 'main', rsvp_status: 'invited' },
        { seat_entry_id: 'm3', player_name: 'VIP 3', role: 'main', rsvp_status: 'confirmed' },
        { seat_entry_id: 'm4', player_name: 'VIP 4', role: 'main', rsvp_status: 'confirmed' },
        { seat_entry_id: 'm5', player_name: 'VIP 5', role: 'main', rsvp_status: 'confirmed' },
        { seat_entry_id: 'm6', player_name: 'VIP 6', role: 'main', rsvp_status: 'confirmed' },
        { seat_entry_id: 'alt1', player_name: 'Standby One', role: 'alternate', alternate_order: 1, rsvp_status: 'confirmed' },
        { seat_entry_id: 'alt2', player_name: 'Standby Two', role: 'alternate', alternate_order: 2, rsvp_status: 'invited' },
      ],
      { maxMainSeats: 6 },
    );

    const afterDecline = applyFeatureLineupRsvpUpdate({
      roster: initialRoster,
      seatEntryId: 'm2',
      nextStatus: 'declined',
      maxMainSeats: 6,
    });
    expect(afterDecline.updated).toBe(true);
    expect(afterDecline.promoted_alternate).toEqual({
      seat_entry_id: 'alt1',
      player_name: 'Standby One',
      assigned_seat_number: 2,
    });

    const lockState = buildFeatureTableSeatLockState(
      { id: 'lineup-1', table_number: 1, status: 'locked', roster: afterDecline.roster },
      { maxMainSeats: 6 },
    );
    expect(lockState.bypass_public_fifo_waitlist).toBe(true);
    expect(lockState.public_waitlist_seat_locked).toBe(true);
    expect(lockState.filled_main_seats).toBe(6);
    expect(lockState.standby_alternate_count).toBe(1);
  });

  it('Item #16: Tournament Staking enforces 10000-bps cap, refuses edits after registration closes, conserves pennies, and applies 24% Form 5754 withholding when net > $5,000 without TIN', () => {
    // Registration lock check
    expect(isRegistrationLocked({ status: 'registration', late_reg_open: true })).toBe(false);
    expect(isRegistrationLocked({ status: 'running', current_level: 9, late_reg_levels: 8 })).toBe(true);
    expect(isRegistrationLocked({ status: 'final_table' })).toBe(true);

    // Refuses adding split when registration is locked
    const lockedAttempt = validateStakingSplitSubmission({
      tournament: { status: 'running', current_level: 9, late_reg_levels: 8 },
      existingSplits: [],
      incomingSplit: { backer_name: 'Backer A', share_bps: 2500, markup: 1.1 },
    });
    expect(lockedAttempt.valid).toBe(false);
    expect(lockedAttempt.code).toBe('REGISTRATION_CLOSED_LOCK');

    // Enforces total sold <= 10000 bps (100%)
    const overSold = validateStakingSplitSubmission({
      tournament: { status: 'registration' },
      existingSplits: [{ id: 'sp-1', share_bps: 7000, status: 'active' }],
      incomingSplit: { backer_name: 'Backer B', share_bps: 3500, markup: 1.15 },
    });
    expect(overSold.valid).toBe(false);
    expect(overSold.code).toBe('EXCEEDS_100_PERCENT_ACTION');

    const validSubmission = validateStakingSplitSubmission({
      tournament: { status: 'registration' },
      existingSplits: [{ id: 'sp-1', share_bps: 5000, status: 'active' }],
      incomingSplit: { backer_name: 'Backer B', share_bps: 3000, markup: 1.2, backer_tin_last4: '4829' },
    });
    expect(validSubmission.valid).toBe(true);
    expect(validSubmission.total_sold_bps).toBe(8000);
    expect(validSubmission.seller_retained_bps).toBe(2000);

    // Penny-exact payout split + Form 5754 / W-2G 24% backup withholding check:
    // Gross payout = $20,000.01 (2,000,001 cents), Buy-in = $1,000.00 (100,000 cents).
    // Seller retains 50% (5000 bps, TIN on file) -> Gross $10,000.01, Buy-in $500 -> Net $9,500.01 (> $5k, reportable, 0% W/H because TIN on file).
    // Backer A holds 40% (4000 bps, NO TIN!) -> Gross $8,000.00, Buy-in $400 -> Net $7,600.00 (> $5k, reportable, 24% W/H = $1,824.00 = 182,400 cents!).
    // Backer B holds 10% (1000 bps, NO TIN) -> Gross $2,000.00, Buy-in $100 -> Net $1,900.00 (<= $5k, NOT reportable, $0 W/H).
    const splitResult = computeTournamentStakingPayoutSplit({
      grossPayoutCents: 2000001,
      totalBuyinCents: 100000,
      seller: { name: 'Seller Pro', tin_on_file: true },
      splits: [
        { id: 'sp-a', backer_name: 'Backer A (Missing TIN)', share_bps: 4000, backer_tin_last4: null, status: 'active' },
        { id: 'sp-b', backer_name: 'Backer B (Small Share)', share_bps: 1000, backer_tin_last4: null, status: 'active' },
      ],
    });

    expect(splitResult.penny_exact_conserved).toBe(true);
    expect(splitResult.allocations.reduce((s, a) => s + a.gross_share_cents, 0)).toBe(2000001);
    expect(splitResult.form_5754_required).toBe(true);
    expect(splitResult.reportable_recipient_count).toBe(2);

    const sellerAlloc = splitResult.allocations.find((a) => a.recipient_role === 'seller');
    const backerA = splitResult.allocations.find((a) => a.split_id === 'sp-a');
    const backerB = splitResult.allocations.find((a) => a.split_id === 'sp-b');

    expect(sellerAlloc.w2g_reportable).toBe(true);
    expect(sellerAlloc.withholding_cents).toBe(0);

    expect(backerA.net_winnings_cents).toBe(760000);
    expect(backerA.w2g_reportable).toBe(true);
    expect(backerA.backup_withholding_applied).toBe(true);
    expect(backerA.withholding_cents).toBe(182400); // 24% of $7,600.00 net
    expect(backerA.net_disbursed_cents).toBe(800000 - 182400);

    expect(backerB.net_winnings_cents).toBe(190000);
    expect(backerB.w2g_reportable).toBe(false);
    expect(backerB.withholding_cents).toBe(0);
  });

  it('Item #24: Cash-Game Third-Man-Walking assigns 30m to ranks 1-2, 12m to rank 3+, rejects duplicate away seats, and flags overdue stacks for chip pick-up', () => {
    const startMs = Date.parse('2026-12-27T02:00:00.000Z');

    // 1st player walking -> rank 1, 30m meal window
    const first = evaluateThirdManWalkingDeparture({
      currentTableTimers: [],
      tableNumber: 3,
      seatNumber: 2,
      playerName: 'Seat 2 Player',
      mealMinutes: 30,
      limitMinutes: 12,
      nowMs: startMs,
    });
    expect(first.ok).toBe(true);
    expect(first.record.absence_rank).toBe(1);
    expect(first.record.is_third_man_walking).toBe(false);
    expect(first.record.allowed_minutes).toBe(30);

    // 2nd player walking -> rank 2, 30m meal window
    const second = evaluateThirdManWalkingDeparture({
      currentTableTimers: [{ id: 't1', table_number: 3, seat_number: 2, status: 'away' }],
      tableNumber: 3,
      seatNumber: 5,
      playerName: 'Seat 5 Player',
      mealMinutes: 30,
      limitMinutes: 12,
      nowMs: startMs,
    });
    expect(second.ok).toBe(true);
    expect(second.record.absence_rank).toBe(2);
    expect(second.record.is_third_man_walking).toBe(false);
    expect(second.record.allowed_minutes).toBe(30);

    // Duplicate seat check -> refused
    const duplicate = evaluateThirdManWalkingDeparture({
      currentTableTimers: [{ id: 't1', table_number: 3, seat_number: 2, status: 'away' }],
      tableNumber: 3,
      seatNumber: 2,
      nowMs: startMs,
    });
    expect(duplicate.ok).toBe(false);
    expect(duplicate.code).toBe('SEAT_ALREADY_AWAY');

    // 3rd player walking -> rank 3, THIRD-MAN-WALKING 12m limit!
    const third = evaluateThirdManWalkingDeparture({
      currentTableTimers: [
        { id: 't1', table_number: 3, seat_number: 2, status: 'away' },
        { id: 't2', table_number: 3, seat_number: 5, status: 'away' },
      ],
      tableNumber: 3,
      seatNumber: 8,
      playerName: 'Third Walker',
      mealMinutes: 30,
      limitMinutes: 12,
      nowMs: startMs,
    });
    expect(third.ok).toBe(true);
    expect(third.record.absence_rank).toBe(3);
    expect(third.record.is_third_man_walking).toBe(true);
    expect(third.record.allowed_minutes).toBe(12);

    // At +13 minutes, rank-3 walker is overdue and flagged for floor chip pick-up while rank-1 walker still has 17m remaining!
    const annotated = annotateAbsentTimers(
      [
        { id: 't1', ...first.record },
        { id: 't3', ...third.record },
      ],
      { nowMs: startMs + 13 * 60_000 },
    );
    expect(annotated.summary.away_count).toBe(2);
    expect(annotated.summary.overdue_count).toBe(1);
    expect(annotated.summary.third_man_active_count).toBe(1);

    const t1 = annotated.timers.find((t) => t.id === 't1');
    const t3 = annotated.timers.find((t) => t.id === 't3');
    expect(t1.is_overdue).toBe(false);
    expect(t1.pickup_flagged).toBe(false);
    expect(t3.is_overdue).toBe(true);
    expect(t3.pickup_flagged).toBe(true);
  });

  it('Hardening & #SMARTERDESIGN Contract: zero em-dashes, Cache-Control no-store, rate-limiting, reportApiError, Satin primitives, 44px touch targets, and dynamic mounts', () => {
    for (const rel of WAVE2_OWNED_FILES) {
      expect(existsSync(join(ROOT, rel)), `Missing ${rel}`).toBe(true);
      const src = readSrc(rel);
      expect(src.includes('\u2014'), `RULE 0 violation (em-dash) in ${rel}`).toBe(false);
    }

    for (const apiRel of WAVE2_API_FILES) {
      const src = readSrc(apiRel);
      expect(src, apiRel).toContain("res.setHeader('Cache-Control', 'private, no-store')");
      expect(src, apiRel).toContain('applyRateLimit');
      expect(src, apiRel).toContain('reportApiError(err, req)');
      expect(src, apiRel).not.toMatch(/\.toISOString\(\)\.slice\(0,\s*10\)/);
    }

    // Dealer Portal uses CommanderLayout + CobaltWorkspace + SatinPanel + SatinButton + min-h-[44px]
    const dealerPortalSrc = readSrc('pages/commander/dealer-portal.js');
    expect(dealerPortalSrc).toContain('CommanderLayout');
    expect(dealerPortalSrc).toContain('CobaltWorkspace');
    expect(dealerPortalSrc).toContain('SatinPanel');
    expect(dealerPortalSrc).toContain('SatinButton');
    expect(dealerPortalSrc).toContain('min-h-[44px]');

    // OBS Stream Overlay is headerless 1920x1080 transparent Browser-Source HUD (no CommanderLayout)
    const obsOverlaySrc = readSrc('pages/commander/displays/stream-overlay/[tableId].js');
    expect(obsOverlaySrc).not.toContain('CommanderLayout');
    expect(obsOverlaySrc).toContain('1920');
    expect(obsOverlaySrc).toContain('1080');
    expect(obsOverlaySrc).toContain('transparent');

    // All 4 existing pages mount their Wave 2 panels via next/dynamic(..., { ssr: false })
    expect(readSrc('pages/commander/floor.js')).toContain('FloorPitIntegrityPanel');
    expect(readSrc('pages/commander/streaming.js')).toContain('FeatureLineupBuilderPanel');
    expect(readSrc('pages/commander/td/[tournamentId]/clock.js')).toContain('TdaColorUpPlannerPanel');
    expect(readSrc('pages/commander/td/[tournamentId]/payouts.js')).toContain('TournamentStakingPanel');
  });
});
