/**
 * Commander Phase-4 Lane C Comprehensive Unit & Route Integration Suite
 *
 * Verifies all 8 Lane C deliverables against authoritative source and live API handlers:
 *  1. P4-13: Final-Table ICM / Chip-Chop Deal Contract (`chopDealW2gEngine` + `chop-agreement.js`)
 *            with 100% active finalist digital consent, penny-exact pool conservation, and
 *            auto-recalculated IRS Form W-2G net-winnings (> $5,000) stamped on entries.
 *  2. P4-17: Algorithmic Table-Break & Big-Blind-Fair Seat-Balancing Solver (`tableBreakSolver.js`
 *            + `pages/api/floor/table-break-solver.js`) with `seatMovePatch` & automatic KDS
 *            service-request table rerouting.
 *  3. P4-18: Multi-Flight Best-Stack-Forward (`bestStackForward.js` + `combine-flights.js`)
 *            with secondary-bag min-cash settlement (`surrendered_multi_bag`).
 *  4. P4-19: BBJ & High-Hand Dual-Custody Verification + Wall TV Celebration Takeover
 *            (`verify-jackpot.js`, `JackpotCelebrationOverlay.jsx`, lazy `pages/tv.js` split).
 *  5. P4-20: Dedicated Kitchen / Bar / Chip-Runner Bump-Screen KDS (`/api/services/kds` + `/commander/kds`)
 *            with live seat-move auto-rerouting, SLA badges, and USB bump-bar hotkeys 1-9.
 *  6. P4-21 & P4-22: Automated Waitlist No-Show Cascade Pager (`waitlistCascadeEngine.js` +
 *            `cascade-pager.js`) & 1-Tap Interest-List Threshold -> Live Table Launch (`launch-interest-list.js`).
 *  7. P4-23 & P4-08: Texas Time-Club 15-Minute Prepaid Seat-Time Depletion Alert (`prepaidTimeAlerts.js`)
 *            & `pages/commander/dealer/[tableNumber].js` dynamic splits.
 *  8. P4-24: Corporate Group Sister-Property BOLO / Trespass ID-Scan Alert & NVR Bookmarking
 *            (`corporateBoloGuard.js`, `bolo-check.js`, and `members/checkin.js` 403 block).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

const smsMock = vi.hoisted(() => ({
  enabled: true,
  calls: [],
}));

const pulseMock = vi.hoisted(() => ({
  calls: [],
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/twilio', () => ({
  sendSMS: vi.fn(async (to, body) => {
    smsMock.calls.push({ to, body });
    return { success: true };
  }),
  isTwilioConfigured: () => smsMock.enabled,
}));
vi.mock('../../src/lib/commander/venueRealtimePulse', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    fireServerVenuePulse: vi.fn((venueId, entities) => {
      pulseMock.calls.push({ venueId, entities });
      return Promise.resolve({ ok: true, count: Array.isArray(entities) ? entities.length : 1 });
    }),
  };
});

const ROOT = process.cwd();
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  verifyChopPoolConservation,
  validateFinalistConsents,
  recalculateChopW2gObligations,
} = await import('../../src/lib/commander/chopDealW2gEngine.js');
const chopAgreementApi = (await import('../../pages/api/tournaments/[id]/chop-agreement.js')).default;

const {
  relativeSeatDistanceFromButton,
  handsUntilBigBlind,
  solveBigBlindFairTableBreak,
  solveTableBalanceMove,
} = await import('../../src/lib/commander/tableBreakSolver.js');
const tableBreakSolverApi = (await import('../../pages/api/floor/table-break-solver.js')).default;

const { resolveBestStackForwardBags } = await import('../../src/lib/commander/bestStackForward.js');
const combineFlightsApi = (await import('../../pages/api/tournaments/[id]/combine-flights.js')).default;

const verifyJackpotApi = (await import('../../pages/api/high-hands/[id]/verify-jackpot.js')).default;
const kdsApi = (await import('../../pages/api/services/kds.js')).default;

const { planWaitlistNoShowCascade } = await import('../../src/lib/commander/waitlistCascadeEngine.js');
const cascadePagerApi = (await import('../../pages/api/waitlist/cascade-pager.js')).default;
const launchInterestListApi = (await import('../../pages/api/waitlist/launch-interest-list.js')).default;

const { evaluatePrepaidSeatTimeAlerts } = await import('../../src/lib/commander/prepaidTimeAlerts.js');

const {
  buildBoloNvrWindow,
  checkCorporateGroupBolo,
} = await import('../../src/lib/commander/corporateBoloGuard.js');
const boloCheckApi = (await import('../../pages/api/incidents/bolo-check.js')).default;
const membersCheckinApi = (await import('../../pages/api/members/checkin.js')).default;

const VENUE_A = 410;
const VENUE_A_SISTER = 411;
const VENUE_OTHER = 999;

const MANAGER_1 = staffRow('11111111-1111-4111-8111-111111111101', VENUE_A, 'manager', {
  pin: '1234',
  display_name: 'Manager One',
  user_id: 'aaaa1111-1111-4111-8111-111111111101',
});
const MANAGER_2 = staffRow('11111111-1111-4111-8111-111111111102', VENUE_A, 'manager', {
  pin: '5678',
  display_name: 'Manager Two',
  user_id: 'aaaa1111-1111-4111-8111-111111111102',
});
const FLOOR_1 = staffRow('11111111-1111-4111-8111-111111111103', VENUE_A, 'floor', {
  pin: '2222',
  display_name: 'Floor Lead',
});
const OTHER_VENUE_MANAGER = staffRow('22222222-2222-4222-8222-222222222201', VENUE_OTHER, 'manager', {
  pin: '9999',
  display_name: 'Other Venue Manager',
});

describe('Commander Phase-4 Lane C Deliverables', () => {
  beforeEach(() => {
    smsMock.enabled = true;
    smsMock.calls = [];
    pulseMock.calls = [];
    const db = harness.reset({
      poker_venues: [
        { id: VENUE_A, name: 'Texas Card House Austin', claimed_by: 'org-tch', is_active: true },
        { id: VENUE_A_SISTER, name: 'Texas Card House Dallas', claimed_by: 'org-tch', is_active: true },
        { id: VENUE_OTHER, name: 'Unrelated Club', claimed_by: 'org-other', is_active: true },
      ],
      commander_staff: [MANAGER_1, MANAGER_2, FLOOR_1, OTHER_VENUE_MANAGER],
      commander_venue_settings: [
        { venue_id: VENUE_A, desk_customization: { tc_config: { dual_custody_threshold: 500 } } },
      ],
      commander_subscriptions: [
        { venue_id: VENUE_A, owner_id: 'corp-owner-1', status: 'active' },
        { venue_id: VENUE_A_SISTER, owner_id: 'corp-owner-1', status: 'active' },
      ],
      commander_tournaments: [],
      commander_tournament_entries: [],
      commander_tournament_chop_agreements: [],
      commander_incidents: [],
    });
    installPinLimiter(db);
  });

  it('P4-13: chopDealW2gEngine + chop-agreement.js enforce penny pool conservation, 100% active finalist consent, and auto-recalculated W-2G (> $5,000 net)', async () => {
    // Pure engine checks: sum(payouts) + left_to_play === distributable_pool
    const badPool = verifyChopPoolConservation({
      payoutVector: [
        { entry_id: 'e1', amount: 6000 },
        { entry_id: 'e2', amount: 5000 },
      ],
      leftToPlayAmount: 500,
      distributablePool: 11000, // 6000 + 5000 + 500 = 11500 !== 11000
    });
    expect(badPool.ok).toBe(false);
    expect(badPool.code).toBe('POOL_MISMATCH');

    const goodPool = verifyChopPoolConservation({
      payoutVector: [
        { entry_id: 'e1', amount: 5800 },
        { entry_id: 'e2', amount: 4700 },
      ],
      leftToPlayAmount: 500,
      distributablePool: 11000,
    });
    expect(goodPool.ok).toBe(true);

    // Seed 3-player final table where unchopped 1st was $9,000 (> $5k net) and 2nd/3rd were $3,500/$2,500,
    // then a 3-way chop pays $6,200, $5,400, and $3,400 on a $500 buy-in:
    //  - e1: $6,200 - $500 = $5,700 (> $5,000 -> W-2G reportable!)
    //  - e2: $5,400 - $500 = $4,900 (<= $5,000 -> W-2G cleared!)
    //  - e3: $3,400 - $500 = $2,900 (<= $5,000 -> W-2G cleared!)
    const TOURN_ID = 't-p4-chop-1';
    harness.db.tables.commander_tournaments.push({
      id: TOURN_ID,
      venue_id: VENUE_A,
      name: 'Sunday $15K GTD',
      status: 'running',
      buyin_amount: 450,
      buyin_fee: 50,
      rebuy_amount: 450,
      rebuy_fee: 50,
    });
    harness.db.tables.commander_tournament_entries.push(
      { id: 'e1', tournament_id: TOURN_ID, player_id: 'p1', player_name: 'Alice Ace', status: 'active', current_chips: 600000, rebuy_count: 0, addon_taken: false, metadata: {} },
      { id: 'e2', tournament_id: TOURN_ID, player_id: 'p2', player_name: 'Bob King', status: 'active', current_chips: 500000, rebuy_count: 0, addon_taken: false, metadata: {} },
      { id: 'e3', tournament_id: TOURN_ID, player_id: 'p3', player_name: 'Carol Queen', status: 'seated', current_chips: 300000, rebuy_count: 0, addon_taken: false, metadata: {} },
      { id: 'e4-out', tournament_id: TOURN_ID, player_id: 'p4', player_name: 'Busted Player', status: 'eliminated', current_chips: 0, rebuy_count: 0, addon_taken: false, metadata: {} }
    );

    const headers = await staffHeader(MANAGER_1);

    // Reject chop omitting active finalist e3
    const missingFinalistRes = await call(chopAgreementApi, {
      method: 'POST',
      query: { id: TOURN_ID },
      headers,
      body: {
        action: 'propose',
        deal_method: 'icm',
        distributable_pool: 15000,
        left_to_play_amount: 0,
        payout_vector: [
          { position: 1, entry_id: 'e1', player_id: 'p1', player_name: 'Alice Ace', chips: 600000, amount: 8000 },
          { position: 2, entry_id: 'e2', player_id: 'p2', player_name: 'Bob King', chips: 500000, amount: 7000 },
        ],
      },
    });
    expect(missingFinalistRes.statusCode).toBe(409);
    expect(missingFinalistRes.body.error.code).toBe('ACTIVE_FINALISTS_MISMATCH');

    // Propose valid 3-finalist ICM chop with $500 left to play (sum = $14,500 + $500 = $15,000)
    const propRes = await call(chopAgreementApi, {
      method: 'POST',
      query: { id: TOURN_ID },
      headers,
      body: {
        action: 'propose',
        deal_method: 'icm',
        distributable_pool: 15000,
        left_to_play_amount: 500,
        payout_vector: [
          { position: 1, entry_id: 'e1', player_id: 'p1', player_name: 'Alice Ace', chips: 600000, amount: 5700 },
          { position: 2, entry_id: 'e2', player_id: 'p2', player_name: 'Bob King', chips: 500000, amount: 5400 },
          { position: 3, entry_id: 'e3', player_id: 'p3', player_name: 'Carol Queen', chips: 300000, amount: 3400 },
        ],
      },
    });
    expect(propRes.statusCode).toBe(201);
    const agreementId = propRes.body.data.agreement.id;

    // Record only 2 of 3 consents -> lock MUST fail with 409 UNANIMOUS_CONSENT_REQUIRED
    for (const eid of ['e1', 'e2']) {
      const cRes = await call(chopAgreementApi, {
        method: 'POST',
        query: { id: TOURN_ID },
        headers,
        body: { action: 'record_consent', agreement_id: agreementId, entry_id: eid },
      });
      expect(cRes.statusCode).toBe(200);
    }

    const prematureLock = await call(chopAgreementApi, {
      method: 'POST',
      query: { id: TOURN_ID },
      headers,
      body: { action: 'lock', agreement_id: agreementId },
    });
    expect(prematureLock.statusCode).toBe(409);
    expect(prematureLock.body.error.code).toBe('UNANIMOUS_CONSENT_REQUIRED');

    // Finalist #3 consents -> approve/lock succeeds and recalculates W-2G net winnings
    await call(chopAgreementApi, {
      method: 'POST',
      query: { id: TOURN_ID },
      headers,
      body: { action: 'record_consent', agreement_id: agreementId, entry_id: 'e3' },
    });

    const lockRes = await call(chopAgreementApi, {
      method: 'POST',
      query: { id: TOURN_ID },
      headers,
      body: { action: 'approve', agreement_id: agreementId },
    });
    expect(lockRes.statusCode).toBe(200);
    expect(lockRes.body.data.agreement.status).toBe('locked');
    expect(lockRes.body.data.w2g_recalculation.reportable_entries).toHaveLength(1);
    expect(lockRes.body.data.w2g_recalculation.reportable_entries[0]).toMatchObject({
      entry_id: 'e1',
      chop_payout_usd: 5700,
      total_invested_usd: 500,
      net_winnings_usd: 5200,
      w2g_required: true,
    });
    expect(lockRes.body.data.w2g_recalculation.cleared_entries).toHaveLength(2);
    expect(lockRes.body.data.w2g_recalculation.cleared_entries.map((c) => c.entry_id).sort()).toEqual(['e2', 'e3']);

    // Verify metadata.chop_w2g_required was stamped onto commander_tournament_entries
    const e1Row = harness.db.tables.commander_tournament_entries.find((e) => e.id === 'e1');
    const e2Row = harness.db.tables.commander_tournament_entries.find((e) => e.id === 'e2');
    expect(e1Row.metadata.chop_w2g_required).toBe(true);
    expect(e2Row.metadata.chop_w2g_required).toBe(false);

    // Direct helper check for exact $5,000.00 boundary (not reportable at $5,000.00; reportable at $5,000.01)
    const exactBoundary = recalculateChopW2gObligations({
      payoutVector: [
        { entry_id: 'b1', amount: 5500.00 },
        { entry_id: 'b2', amount: 5500.01 },
      ],
      entries: [
        { id: 'b1', total_invested_usd: 500 },
        { id: 'b2', total_invested_usd: 500 },
      ],
    });
    expect(exactBoundary.reportable_entries.map((r) => r.entry_id)).toEqual(['b2']);
    expect(exactBoundary.cleared_entries.map((r) => r.entry_id)).toEqual(['b1']);
    expect(validateFinalistConsents({ payoutVector: [{ entry_id: 'x' }] }).ok).toBe(false);
  });

  it('P4-17: tableBreakSolver prevents double-blind assignments, executes via seatMovePatch, and auto-reroutes open KDS service tickets', async () => {
    // Button at seat 1 on 9-max: SB=2 (offset 1), BB=3 (offset 2), UTG=4 (offset 3 -> just paid BB? Wait: BTN moves clockwise 1->2, so next hand BTN=2, SB=3, BB=4; seat 2 just paid SB/BB and waits 8 hands!)
    expect(relativeSeatDistanceFromButton(2, 1, 9)).toBe(1);
    expect(relativeSeatDistanceFromButton(3, 1, 9)).toBe(2);
    expect(handsUntilBigBlind(3, 1, 9)).toBe(0); // currently BB
    expect(handsUntilBigBlind(2, 1, 9)).toBe(8); // SB waits 8 hands until BB

    // Player at seat 2 (just passed BB, 8 hands away) breaking to Table 2 (button at seat 1):
    // Open seats on Table 2 are Seat 3 (immediate BB: 0 hands away!) and Seat 2 (SB: 8 hands away).
    // Solver MUST assign player at Seat 2 -> Seat 2 (0 penalty) instead of Seat 3 (double-blind penalty)!
    const breakPlan = solveBigBlindFairTableBreak({
      sourceTableNumber: 4,
      sourceButtonSeat: 1,
      sourceSeats: [
        { entry_id: 'ent-just-paid', player_id: 'u-paid', player_name: 'Just Paid BB', seat_number: 2, current_chips: 85000 },
        { entry_id: 'ent-due-bb', player_id: 'u-due', player_name: 'Due For BB', seat_number: 3, current_chips: 62000 },
      ],
      destinationOpenSeats: [
        { table_number: 1, seat_number: 2 },
        { table_number: 1, seat_number: 3 },
      ],
      destButtonSeats: { 1: 1 },
    });
    expect(breakPlan.ok).toBe(true);
    const paidMove = breakPlan.moves.find((m) => m.entry_id === 'ent-just-paid');
    const dueMove = breakPlan.moves.find((m) => m.entry_id === 'ent-due-bb');
    expect(paidMove.to_seat).toBe(2);
    expect(dueMove.to_seat).toBe(3);
    expect(paidMove.escpos_slip).toContain('MOVE TO    : TABLE 1 / SEAT 2');

    // Table balance solver: 8 players on Table 3 vs 5 players on Table 2 -> moves 1 player to reach 7 vs 6
    const balPlan = solveTableBalanceMove({
      tables: [
        {
          table_number: 3,
          button_seat: 1,
          max_seats: 9,
          players: [1, 2, 3, 4, 5, 6, 7, 8].map((s) => ({
            entry_id: `t3-s${s}`,
            player_name: `P${s}`,
            seat_number: s,
          })),
        },
        {
          table_number: 2,
          button_seat: 1,
          max_seats: 9,
          players: [1, 2, 5, 6, 7].map((s) => ({
            entry_id: `t2-s${s}`,
            player_name: `Q${s}`,
            seat_number: s,
          })),
        },
      ],
    });
    expect(balPlan.balanced).toBe(true);
    expect(balPlan.moves).toHaveLength(1);
    expect(balPlan.moves[0].from_table).toBe(3);
    expect(balPlan.moves[0].to_table).toBe(2);

    // API dry_run + atomic execution with seatMovePatch & KDS service ticket auto-rerouting
    const TOURN_ID = 't-break-1';
    harness.db.tables.commander_tournaments.push({ id: TOURN_ID, venue_id: VENUE_A, name: 'Deepstack Freezeout' });
    harness.db.tables.commander_tournament_entries.push({
      id: 'move-e1',
      tournament_id: TOURN_ID,
      player_id: 'patron-99',
      player_name: 'Moving Patron',
      table_number: 5,
      seat_number: 2,
      current_chips: 120000,
      status: 'active',
      metadata: { verified_at: '2026-12-28T10:00:00Z', verified_by: 'Old Dealer' },
    });
    harness.db.tables.commander_service_requests = [
      {
        id: 'srv-1',
        venue_id: VENUE_A,
        player_id: 'patron-99',
        request_type: 'food',
        status: 'preparing',
        kds_status: 'preparing',
        table_number: 5,
        seat_number: 2,
        notes: 'Club Sandwich',
        created_at: new Date().toISOString(),
      },
    ];

    const floorHeaders = await staffHeader(FLOOR_1);
    const previewRes = await call(tableBreakSolverApi, {
      method: 'POST',
      headers: floorHeaders,
      body: {
        venue_id: VENUE_A,
        tournament_id: TOURN_ID,
        dry_run: true,
        source_table_number: 5,
        source_button_seat: 1,
        source_seats: [{ entry_id: 'move-e1', player_id: 'patron-99', player_name: 'Moving Patron', table_number: 5, seat_number: 2, current_chips: 120000 }],
        destination_open_seats: [{ table_number: 2, seat_number: 2 }],
        dest_button_seats: { 2: 1 },
      },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.body.data.dry_run).toBe(true);
    // Dry-run must NOT mutate DB seat or ticket
    expect(harness.db.tables.commander_tournament_entries[0].table_number).toBe(5);
    expect(harness.db.tables.commander_service_requests[0].table_number).toBe(5);

    const execRes = await call(tableBreakSolverApi, {
      method: 'POST',
      headers: floorHeaders,
      body: {
        venue_id: VENUE_A,
        tournament_id: TOURN_ID,
        dry_run: false,
        source_table_number: 5,
        source_button_seat: 1,
        source_seats: [{ entry_id: 'move-e1', player_id: 'patron-99', player_name: 'Moving Patron', table_number: 5, seat_number: 2, current_chips: 120000 }],
        destination_open_seats: [{ table_number: 2, seat_number: 2 }],
        dest_button_seats: { 2: 1 },
      },
    });
    expect(execRes.statusCode).toBe(200);
    const movedEntry = harness.db.tables.commander_tournament_entries.find((e) => e.id === 'move-e1');
    expect(movedEntry.table_number).toBe(2);
    expect(movedEntry.seat_number).toBe(2);
    // seatMovePatch strips old dealer verification and stamps incoming_move
    expect(movedEntry.status).toBe('seated');
    expect(movedEntry.metadata.incoming_move).toMatchObject({ from_table: 5, from_seat: 2, to_table: 2, to_seat: 2 });

    const reroutedTicket = harness.db.tables.commander_service_requests.find((r) => r.id === 'srv-1');
    expect(reroutedTicket.table_number).toBe(2);
    expect(reroutedTicket.seat_number).toBe(2);
    expect(reroutedTicket.rerouted_from_table).toBe(5);
    expect(reroutedTicket.rerouted_at).toBeTruthy();
  });

  it('P4-18: bestStackForward advances highest chip bag per player and settles smaller duplicate bags with min-cash', async () => {
    const resolved = resolveBestStackForwardBags(
      [
        { id: 'bag-1a', tournament_id: 'f1a', player_id: 'user-1', player_name: 'Multi Bagger', current_chips: 110000, status: 'bagged' },
        { id: 'bag-1b', tournament_id: 'f1b', player_id: 'user-1', player_name: 'Multi Bagger', current_chips: 275000, status: 'bagged' },
        { id: 'bag-1c', tournament_id: 'f1c', player_id: 'user-1', player_name: 'Multi Bagger', current_chips: 160000, status: 'bagged' },
        { id: 'bag-solo', tournament_id: 'f1a', player_id: 'user-2', player_name: 'Single Bagger', current_chips: 190000, status: 'bagged' },
      ],
      { minCashAmount: 800 }
    );
    expect(resolved.advancing).toHaveLength(2);
    expect(resolved.advancing.find((e) => e.player_id === 'user-1').id).toBe('bag-1b');
    expect(resolved.surrendered).toHaveLength(2);
    for (const s of resolved.surrendered) {
      expect(s.status).toBe('surrendered_multi_bag');
      expect(s.payout_status).toBe('pending_min_cash');
      expect(s.payout_amount).toBe(800);
      expect(s.advancing_entry_id).toBe('bag-1b');
    }
    expect(resolved.minCashTotal).toBe(1600);

    // Zero min-cash configuration marks payout_status as 'surrendered'
    const noBonus = resolveBestStackForwardBags(
      [
        { id: 'b1', player_id: 'u9', player_name: 'Dup', current_chips: 50000 },
        { id: 'b2', player_id: 'u9', player_name: 'Dup', current_chips: 90000 },
      ],
      { minCashAmount: 0 }
    );
    expect(noBonus.surrendered[0]).toMatchObject({
      id: 'b1',
      status: 'surrendered_multi_bag',
      payout_status: 'surrendered',
      payout_amount: 0,
    });

    // End-to-end combine-flights route check
    const DAY2 = 'd2-bsf-1';
    const F1A = 'f1a-bsf';
    const F1B = 'f1b-bsf';
    harness.db.tables.commander_tournaments.push(
      { id: DAY2, venue_id: VENUE_A, name: 'Main Event Day 2', status: 'scheduled', buyin_amount: 400, current_entries: 0, settings: {} },
      { id: F1A, venue_id: VENUE_A, name: 'Flight 1A', flight_label: '1A', buyin_amount: 400, current_entries: 25, actual_prizepool: 10000, parent_tournament_id: DAY2, settings: {} },
      { id: F1B, venue_id: VENUE_A, name: 'Flight 1B', flight_label: '1B', buyin_amount: 400, current_entries: 30, actual_prizepool: 12000, parent_tournament_id: DAY2, settings: {} }
    );
    harness.db.tables.commander_tournament_entries.push(
      { id: 'e-f1a', tournament_id: F1A, player_id: 'u-pro', player_name: 'Pro Grinder', status: 'bagged', current_chips: 95000, metadata: {} },
      { id: 'e-f1b', tournament_id: F1B, player_id: 'u-pro', player_name: 'Pro Grinder', status: 'bagged', current_chips: 240000, metadata: {} }
    );

    const combRes = await call(combineFlightsApi, {
      method: 'POST',
      query: { id: DAY2 },
      headers: await staffHeader(MANAGER_1),
      body: { duplicate_bag_min_cash: 750 },
    });
    expect(combRes.statusCode).toBe(200);
    expect(combRes.body.data.advancing_count).toBe(1);
    expect(combRes.body.data.surrendered_bags).toBe(1);
    expect(combRes.body.data.surrendered_entries[0]).toMatchObject({
      id: 'e-f1a',
      status: 'surrendered_multi_bag',
      payout_status: 'pending_min_cash',
      payout_amount: 750,
    });
    const retiredRow = harness.db.tables.commander_tournament_entries.find((e) => e.id === 'e-f1a');
    expect(retiredRow.status).toBe('cashed');
    expect(retiredRow.metadata?.surrendered_multi_bag).toBe(true);
    expect(retiredRow.payout_status).toBe('pending_min_cash');
    expect(retiredRow.payout_amount).toBe(750);
  });

  it('P4-19: verify-jackpot enforces distinct dual-person verification, NVR bookmark (T-90s..T+30s), 90s TV celebration, and split W-2G drafts', async () => {
    const HH_ID = 'hh-bbj-1';
    const handTs = '2026-12-28T14:00:00.000Z';
    harness.db.tables.commander_high_hands = [
      {
        id: HH_ID,
        venue_id: VENUE_A,
        player_id: 'p-loser',
        player_name: 'Quad Tens',
        table_number: 7,
        prize_amount: 20000,
        status: 'pending',
        verified: false,
        created_at: handTs,
      },
    ];

    // 1. Same manager attempting to co-sign their own verification MUST fail 403
    const selfSignRes = await call(verifyJackpotApi, {
      method: 'POST',
      query: { id: HH_ID },
      headers: await staffHeader(MANAGER_1),
      body: { second_staff_pin: '1234', prize_amount: 20000 },
    });
    expect(selfSignRes.statusCode).toBe(403);

    // 2. Cross-venue manager MUST fail 403
    const crossVenueRes = await call(verifyJackpotApi, {
      method: 'POST',
      query: { id: HH_ID },
      headers: await staffHeader(OTHER_VENUE_MANAGER),
      body: { second_staff_pin: '5678', prize_amount: 20000 },
    });
    expect(crossVenueRes.statusCode).toBe(403);

    // 3. Manager #1 + Manager #2 PIN ('5678') succeeds with BBJ split W-2G drafts
    const okRes = await call(verifyJackpotApi, {
      method: 'POST',
      query: { id: HH_ID },
      headers: await staffHeader(MANAGER_1),
      body: {
        second_staff_pin: '5678',
        prize_amount: 20000,
        hand_timestamp: handTs,
        recipients: [
          { recipient_role: 'bad_beat_loser', player_name: 'Quad Tens', player_id: 'p-loser', gross_share_usd: 10000 },
          { recipient_role: 'hand_winner', player_name: 'Straight Flush', player_id: 'p-winner', gross_share_usd: 5000 },
          { recipient_role: 'table_share_1', player_name: 'Table Player 3', player_id: 'p-t3', gross_share_usd: 2500 },
          { recipient_role: 'table_share_2', player_name: 'Table Player 4', player_id: 'p-t4', gross_share_usd: 2500 },
        ],
      },
    });
    expect(okRes.statusCode).toBe(200);
    const data = okRes.body.data;
    expect(data.high_hand.verified).toBe(true);
    expect(data.high_hand.status).toBe('verified');
    expect(data.dual_custody.first_verifier_id).toBe(MANAGER_1.id);
    expect(data.dual_custody.second_verifier_id).toBe(MANAGER_2.id);
    // NVR window: 14:00:00 - 90s = 13:58:30, + 30s = 14:00:30
    expect(decodeURIComponent(data.nvr_bookmark_url)).toContain('2026-12-28T13:58:30.000Z');
    expect(decodeURIComponent(data.nvr_bookmark_url)).toContain('2026-12-28T14:00:30.000Z');
    expect(Date.parse(data.tv_celebration_until)).toBeGreaterThan(Date.now() + 60_000);
    // Only share strictly > $5,000 ($10,000) is w2g_required: true; $5,000 and $2,500 are false
    expect(data.w2g_drafts.map((d) => d.w2g_required)).toEqual([true, false, false, false]);

    // Verify lazy dynamic import in pages/tv.js and palette safety in JackpotCelebrationOverlay.jsx
    const tvSrc = readRepo('pages/tv.js');
    expect(tvSrc).toMatch(/const\s+JackpotCelebrationOverlay\s*=\s*dynamic\(/);
    const overlaySrc = readRepo('src/components/commander/displays/JackpotCelebrationOverlay.jsx');
    expect(overlaySrc).not.toMatch(/#F59E0B|#22D3EE|[\u2013\u2014]/i);
    expect(overlaySrc).toContain('prefers-reduced-motion: reduce');
  });

  it('P4-20: /api/services/kds auto-reroutes moved patrons via commander_table_seats, advances queued->preparing->dispatched->delivered, and /commander/kds enforces Satin palette & hotkeys', async () => {
    const tenMinsAgo = new Date(Date.now() - 12 * 60 * 1000).toISOString();
    harness.db.tables.commander_service_requests = [
      {
        id: 'kds-1',
        venue_id: VENUE_A,
        player_id: 'member-77',
        request_type: 'food',
        status: 'pending',
        priority: 2,
        kds_status: 'queued',
        table_number: 3,
        seat_number: 4,
        notes: 'Steak Tacos',
        menu_items: [{ name: 'Steak Tacos', qty: 1 }],
        created_at: tenMinsAgo,
      },
    ];
    // Patron moved from Table 3 Seat 4 to Table 8 Seat 1 after placing order!
    harness.db.tables.commander_table_seats = [
      {
        id: 'ts-1',
        venue_id: VENUE_A,
        member_id: 'member-77',
        table_number: 8,
        seat_number: 1,
        status: 'occupied',
      },
    ];

    const headers = await staffHeader(FLOOR_1);
    const getRes = await call(kdsApi, {
      method: 'GET',
      query: { venue_id: String(VENUE_A) },
      headers,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.tickets).toHaveLength(1);
    const ticket = getRes.body.data.tickets[0];
    expect(ticket.rerouted).toBe(true);
    expect(ticket.rerouted_from_table).toBe(3);
    expect(ticket.effective_table_number).toBe(8);
    expect(ticket.effective_seat_number).toBe(1);
    expect(ticket.sla_bucket).toBe('>10m');

    // Step through queued -> preparing -> dispatched -> delivered
    const prepRes = await call(kdsApi, {
      method: 'PATCH',
      headers,
      body: { id: 'kds-1' },
    });
    expect(prepRes.statusCode).toBe(200);
    expect(prepRes.body.data.ticket.kds_status).toBe('preparing');
    expect(prepRes.body.data.ticket.prep_started_at).toBeTruthy();

    const dispRes = await call(kdsApi, {
      method: 'PATCH',
      headers,
      body: { id: 'kds-1' },
    });
    expect(dispRes.statusCode).toBe(200);
    expect(dispRes.body.data.ticket.kds_status).toBe('dispatched');

    const delivRes = await call(kdsApi, {
      method: 'PATCH',
      headers,
      body: { id: 'kds-1' },
    });
    expect(delivRes.statusCode).toBe(200);
    expect(delivRes.body.data.ticket.kds_status).toBe('delivered');
    expect(delivRes.body.data.ticket.delivered_at).toBeTruthy();

    // Verify /commander/kds page contract (Satin primitives, 1-9 USB bump-bar hotkeys, zero banned colors/dashes)
    const kdsPageSrc = readRepo('pages/commander/kds.js');
    expect(kdsPageSrc).toContain('Rerouted From Table');
    expect(kdsPageSrc).toContain('/^[1-9]$/');
    expect(kdsPageSrc).toContain('isEditableTarget');
    expect(kdsPageSrc).not.toMatch(/#F59E0B|#22D3EE|#5AA9FF|[\u2013\u2014]/i);
  });

  it('P4-21 & P4-22: waitlistCascadeEngine expires overdue seat calls & promotes next waiting patron, and launch-interest-list opens live game at threshold', async () => {
    const nowMs = Date.now();
    const expiredCallIso = new Date(nowMs - 20 * 60 * 1000).toISOString();
    const freshCallIso = new Date(nowMs - 2 * 60 * 1000).toISOString();

    const plan = planWaitlistNoShowCascade(
      [
        { id: 'w-overdue', status: 'called', game_type: 'NLH', stakes: '1/3', last_called_at: expiredCallIso },
        { id: 'w-fresh', status: 'called', game_type: 'NLH', stakes: '1/3', last_called_at: freshCallIso },
        { id: 'w-next-1', status: 'waiting', game_type: 'NLH', stakes: '1/3', position: 1, player_phone: '+15125550101' },
        { id: 'w-next-2', status: 'waiting', game_type: 'NLH', stakes: '1/3', position: 2, player_phone: '+15125550102' },
      ],
      { holdMinutes: 10, nowMs }
    );
    expect(plan.expiredRows.map((r) => r.id)).toEqual(['w-overdue']);
    expect(plan.promotedRows.map((r) => r.id)).toEqual(['w-next-1']);

    // Route execution for cascade-pager
    harness.db.tables.commander_waitlist = [
      { id: 'w-overdue', venue_id: VENUE_A, status: 'called', game_type: 'NLH', stakes: '1/3', last_called_at: expiredCallIso, player_name: 'Late Patron' },
      { id: 'w-next-1', venue_id: VENUE_A, status: 'waiting', game_type: 'NLH', stakes: '1/3', position: 1, player_name: 'Ready Patron', player_phone: '+15125550101' },
    ];
    const headers = await staffHeader(FLOOR_1);
    const cascadeRes = await call(cascadePagerApi, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_A, game_type: 'NLH', hold_minutes: 10 },
    });
    expect(cascadeRes.statusCode).toBe(200);
    expect(cascadeRes.body.data.expired_count).toBe(1);
    expect(cascadeRes.body.data.promoted_count).toBe(1);
    expect(cascadeRes.body.data.sms_sent_count).toBe(1);
    expect(harness.db.tables.commander_waitlist.find((r) => r.id === 'w-overdue').status).toBe('passed');
    expect(harness.db.tables.commander_waitlist.find((r) => r.id === 'w-next-1').status).toBe('called');

    // Route execution for launch-interest-list: refuse when below min_players, launch & call top 9 when met
    harness.db.tables.commander_tables = [
      { id: 'tbl-12', venue_id: VENUE_A, table_number: 12, max_seats: 9, status: 'available' },
    ];
    harness.db.tables.commander_games = [];
    harness.db.tables.commander_waitlist = Array.from({ length: 4 }, (_, idx) => ({
      id: `plo-int-${idx + 1}`,
      venue_id: VENUE_A,
      game_type: 'PLO',
      stakes: '2/5',
      status: 'interest',
      position: idx + 1,
      player_name: `PLO Patron ${idx + 1}`,
      player_phone: `+1512555020${idx}`,
    }));

    const belowRes = await call(launchInterestListApi, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_A, game_type: 'PLO', stakes: '2/5', min_players: 6, table_number: 12 },
    });
    expect(belowRes.statusCode).toBe(409);
    expect(belowRes.body.error.code).toBe('INTEREST_THRESHOLD_NOT_MET');

    // Add 7 more interested patrons (total 11 -> top 9 promoted to called with 15m hold, 2 overflow moved to waiting)
    for (let idx = 4; idx < 11; idx += 1) {
      harness.db.tables.commander_waitlist.push({
        id: `plo-int-${idx + 1}`,
        venue_id: VENUE_A,
        game_type: 'PLO',
        stakes: '2/5',
        status: 'interest',
        position: idx + 1,
        player_name: `PLO Patron ${idx + 1}`,
        player_phone: `+151255502${idx + 10}`,
      });
    }

    const launchRes = await call(launchInterestListApi, {
      method: 'POST',
      headers,
      body: { venue_id: VENUE_A, game_type: 'PLO', stakes: '2/5', min_players: 8, max_seats: 9, table_number: 12 },
    });
    expect(launchRes.statusCode).toBe(200);
    expect(launchRes.body.data.called_count).toBe(9);
    expect(launchRes.body.data.overflow_waiting_count).toBe(2);
    expect(launchRes.body.data.hold_minutes).toBe(15);
    expect(harness.db.tables.commander_games).toHaveLength(1);
    expect(harness.db.tables.commander_games[0].status).toBe('running');
    expect(harness.db.tables.commander_tables[0].status).toBe('in_use');
  });

  it('P4-23 & P4-08: prepaidTimeAlerts flags <= 15m seated players and dealer/[tableNumber].js lazy-loads cold components without banned colors', () => {
    const nowMs = Date.now();
    const evaluation = evaluatePrepaidSeatTimeAlerts(
      [
        { seat_number: 1, player_name: 'Plenty Time', has_time_clock: true, time_remaining: 2400 }, // 40m
        { seat_number: 2, player_name: 'Fifteen Min', has_time_clock: true, time_remaining: 780 }, // 13m -> warning
        { seat_number: 3, player_name: 'Four Min', has_time_clock: true, time_remaining: 210 }, // 3.5m -> critical
        { seat_number: 4, player_name: 'Paused Seat', has_time_clock: true, time_remaining: 180, session_status: 'paused' },
        { seat_number: 5, player_name: 'Member Bank Low', member_id: 'm-5' },
      ],
      [],
      [{ id: 'm-5', first_name: 'Member', last_name: 'Five', time_balance_minutes: 12 }],
      { warnThresholdMinutes: 15, criticalThresholdMinutes: 5, nowMs }
    );

    expect(evaluation.lowSeatNumbers).toEqual([2, 3, 5]);
    expect(evaluation.criticalSeatNumbers).toEqual([3]);
    expect(evaluation.bySeatNumber[2]).toMatchObject({ severity: 'warning', badge_label: 'Time Low' });
    expect(evaluation.bySeatNumber[3]).toMatchObject({ severity: 'critical', badge_label: 'Time Low' });
    expect(evaluation.bySeatNumber[5]).toMatchObject({ severity: 'warning', remaining_minutes: 12 });

    const dealerSrc = readRepo('pages/commander/dealer/[tableNumber].js');
    expect(dealerSrc).toContain('evaluatePrepaidSeatTimeAlerts');
    expect(dealerSrc).toContain('Time Low');
    // Verify dynamic imports added for cold modals/components
    expect(dealerSrc).toMatch(/const\s+CashOrChips\s*=\s*dynamic\(/);
    expect(dealerSrc).toMatch(/const\s+RoomAnnouncementBanner\s*=\s*dynamic\(/);
    expect(dealerSrc).toMatch(/const\s+CashAlerts\s*=\s*dynamic\(/);
    expect(dealerSrc).toMatch(/const\s+DealerTournamentStatusBanner\s*=\s*dynamic\(/);
  });

  it('P4-24: corporateBoloGuard + bolo-check.js bookmark NVR windows (T-120s..T+60s), detect sister-property BOLOs, and block members/checkin with 403 CORPORATE_BOLO_ALERT', async () => {
    const incidentIso = '2026-12-28T15:00:00.000Z';
    const nvr = buildBoloNvrWindow({
      venueId: VENUE_A_SISTER,
      incidentId: 'inc-77',
      tableNumber: 4,
      incidentTimestampMs: Date.parse(incidentIso),
    });
    expect(nvr.nvr_window_start).toBe('2026-12-28T14:58:00.000Z'); // -120s
    expect(nvr.nvr_window_end).toBe('2026-12-28T15:01:00.000Z'); // +60s
    expect(nvr.nvr_bookmark_url).toContain('table-4');

    const MEMBER_BOLO = 'mem-bolo-1';
    const USER_BOLO = 'usr-bolo-1';
    harness.db.tables.commander_members = [
      {
        id: MEMBER_BOLO,
        venue_id: VENUE_A,
        user_id: USER_BOLO,
        first_name: 'Banned',
        last_name: 'Traveler',
        membership_status: 'active',
        membership_active: true,
        total_visits: 3,
      },
    ];

    // Create corporate group BOLO at sister property VENUE_A_SISTER
    const sisterManager = staffRow('33333333-3333-4333-8333-333333333301', VENUE_A_SISTER, 'manager', {
      user_id: 'aaaa1111-1111-4111-8111-111111111101',
    });
    harness.db.tables.commander_staff.push(sisterManager);

    const postBoloRes = await call(boloCheckApi, {
      method: 'POST',
      headers: await staffHeader(sisterManager),
      body: {
        venue_id: VENUE_A_SISTER,
        player_id: USER_BOLO,
        players_involved: ['Banned Traveler'],
        incident_time: incidentIso,
        table_number: 6,
        description: 'Counterfeit Chip Attempt At Sister Property',
      },
    });
    expect(postBoloRes.statusCode).toBe(201);
    expect(postBoloRes.body.data.incident.is_group_bolo).toBe(true);
    expect(postBoloRes.body.data.nvr_window_start).toBe('2026-12-28T14:58:00.000Z');
    expect(postBoloRes.body.data.nvr_window_end).toBe('2026-12-28T15:01:00.000Z');

    // GET /api/incidents/bolo-check from VENUE_A detects sister-property BOLO
    const getBoloRes = await call(boloCheckApi, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), member_id: MEMBER_BOLO },
      headers: await staffHeader(MANAGER_1),
    });
    expect(getBoloRes.statusCode).toBe(200);
    expect(getBoloRes.body.data.matched).toBe(true);
    expect(getBoloRes.body.data.primary_bolo.is_sister_property).toBe(true);
    expect(getBoloRes.body.data.nvr_bookmark_url).toContain('table-6');

    // POST /api/members/checkin at VENUE_A refuses with 403 CORPORATE_BOLO_ALERT
    const blockedCheckin = await call(membersCheckinApi, {
      method: 'POST',
      headers: await staffHeader(FLOOR_1),
      body: { member_id: MEMBER_BOLO },
    });
    expect(blockedCheckin.statusCode).toBe(403);
    expect(blockedCheckin.body.code).toBe('CORPORATE_BOLO_ALERT');
    expect(blockedCheckin.body.error).toBe('Active Security BOLO Or Trespass Notice On File');
    expect(blockedCheckin.body.bolo.nvr_bookmark_url).toContain('table-6');

    // Non-manager passing manager_bolo_override: true is STILL refused 403
    const spoofedOverride = await call(membersCheckinApi, {
      method: 'POST',
      headers: await staffHeader(FLOOR_1),
      body: { member_id: MEMBER_BOLO, manager_bolo_override: true },
    });
    expect(spoofedOverride.statusCode).toBe(403);
    expect(spoofedOverride.body.code).toBe('CORPORATE_BOLO_ALERT');

    // Authenticated Manager with explicit manager_bolo_override: true succeeds 200
    const overrideCheckin = await call(membersCheckinApi, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: { member_id: MEMBER_BOLO, manager_bolo_override: true },
    });
    expect(overrideCheckin.statusCode).toBe(200);
    expect(overrideCheckin.body.success).toBe(true);

    // Expired BOLO does NOT match
    harness.db.tables.commander_incidents[0].bolo_expires_at = '2026-01-01T00:00:00.000Z';
    const expiredCheck = await checkCorporateGroupBolo(harness.client(), {
      venueId: VENUE_A,
      memberId: MEMBER_BOLO,
      userId: USER_BOLO,
    });
    expect(expiredCheck.matched).toBe(false);
  });
});
