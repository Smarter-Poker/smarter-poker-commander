/**
 * Wave L — Floor, Cage, Visual Hand Picker & Hardware Law Suite (2026-12-02)
 *
 * Verifies every Wave L deliverable and pins permanent zero-regression laws:
 *  1. Table-Change Seat-Preference Board (`findMatchingTableChangeRequests`,
 *     `pages/api/waitlist/table-changes.js` security contract, lazy `next/dynamic`
 *     wiring in `pages/commander/waitlist/desk.js`, and pre-waitlist priority banner
 *     in `src/components/commander/tables/SeatActionDrawer.jsx`)
 *  2. Live Per-Table House Rules (`TABLE_HOUSE_RULE_OPTIONS`, `sanitizeHouseRuleKeys`,
 *     `normalizeTableHouseRules`, `pages/api/tables/house-rules.js` security contract,
 *     zero-PII propagation through `pages/api/public/embed-feed.js`, and live pill
 *     rendering in `pages/commander/displays/embed.js` and `displays/tables.js`)
 *  3. Table-To-Cage Chip Runner & Fill/Credit Dual-Signoff (`advanceFillTicket`,
 *     strict linear state transitions, dual-custody Manager PIN enforcement >= $1,000,
 *     API security contract in `pages/api/cashier/fills.js`, and lazy `next/dynamic`
 *     wiring of `ChipFillRunnerDrawer` in `cashier.js` and `floor-calls.js`)
 *  4. Casino Blind Cage Count & Variance Manager Co-Sign (`evaluateBlindCageCount`
 *     in `CageComplianceDrawer.jsx` and blind-count + PIN co-sign wiring in
 *     `pages/commander/close-day.js`)
 *  5. Visual 5-Card High-Hand Picker & Evaluator (`evaluateFiveCardHand` &
 *     `evaluateFiveCardHandDetails` across all 10 poker hand ranks including wheel
 *     straight, duplicate rejection, SVG-only suits, and 1-tap TV takeover wiring
 *     in `pages/commander/high-hands.js`)
 *  6. Third-Man-Walking / Meal-Lock Timers in `dealer/[tableNumber].js` &
 *     `tablet/[tableNumber].js`, plus Web NFC & ESC/POS Thermal Print wiring in
 *     `kiosk.js` and `cashier.js`
 *  7. Global Wave L #SMARTERDESIGN palette, zero-emoji, zero-raw-`json.data`, and
 *     zero-native-dialog (`alert`/`confirm`/`prompt`) hygiene across all 19 files
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  findMatchingTableChangeRequests,
  SEAT_PREFERENCE_OPTIONS,
} from '../../pages/api/waitlist/table-changes.js';
import {
  TABLE_HOUSE_RULE_OPTIONS,
  sanitizeHouseRuleKeys,
  normalizeTableHouseRules,
} from '../../pages/api/tables/house-rules.js';
import { sanitizePublicEmbedPayload } from '../../pages/api/public/embed-feed.js';
import {
  advanceFillTicket,
  DUAL_SIGNOFF_THRESHOLD,
  VALID_TICKET_TYPES,
  VALID_FILL_STATUSES,
  FILL_STATUS_TRANSITIONS,
} from '../../pages/api/cashier/fills.js';
import { evaluateBlindCageCount } from '../../src/components/commander/cashier/cageComplianceRules.js';
import {
  evaluateFiveCardHand,
  evaluateFiveCardHandDetails,
  normalizeCardCode,
} from '../../src/components/commander/promotions/VisualFiveCardPicker.jsx';
import { CASHIER_WINDOWS, readCashierWindow } from './helpers/cashierSource.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const read = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');

const WAVE_L_STAFF_API_FILES = [
  'pages/api/waitlist/table-changes.js',
  'pages/api/tables/house-rules.js',
  'pages/api/cashier/fills.js',
];

const WAVE_L_NEW_UI_FILES = [
  'src/components/commander/waitlist/TableChangeBoardPanel.jsx',
  'src/components/commander/cashier/ChipFillRunnerDrawer.jsx',
  'src/components/commander/promotions/VisualFiveCardPicker.jsx',
];

const WAVE_L_MODIFIED_FILES = [
  'pages/commander/waitlist/desk.js',
  'src/components/commander/tables/SeatActionDrawer.jsx',
  'pages/api/public/embed-feed.js',
  'pages/commander/displays/embed.js',
  'pages/commander/displays/tables.js',
  ...CASHIER_WINDOWS.page,
  'pages/commander/floor-calls.js',
  'pages/commander/dealer/[tableNumber].js',
  'pages/commander/tablet/[tableNumber].js',
  ...CASHIER_WINDOWS.compliance,
  'pages/commander/close-day.js',
  'pages/commander/high-hands.js',
  'pages/commander/kiosk.js',
];

const ALL_WAVE_L_FILES = [
  ...WAVE_L_STAFF_API_FILES,
  ...WAVE_L_NEW_UI_FILES,
  ...WAVE_L_MODIFIED_FILES,
];

function collectObjectKeys(value, out = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectObjectKeys(item, out);
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      out.add(key.toLowerCase());
      collectObjectKeys(nested, out);
    }
  }
  return out;
}

function assertStaffApiSecurityContract(relPath) {
  expect(existsSync(join(ROOT, relPath)), `${relPath} must exist`).toBe(true);
  const src = read(relPath);
  expect(src, `${relPath} must enforce guardStaff`).toContain('guardStaff');
  expect(src, `${relPath} must enforce guardWriteStaff`).toContain('guardWriteStaff');
  expect(src, `${relPath} must enforce denyCrossVenue`).toContain('denyCrossVenue');
  expect(src, `${relPath} must enforce applyRateLimit`).toContain('applyRateLimit');
  expect(src, `${relPath} must report unexpected errors via reportApiError`).toContain('reportApiError');
  expect(src, `${relPath} must set Cache-Control: private, no-store`).toMatch(
    /setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store['"]\s*\)/
  );
  expect(src, `${relPath} must persist state inside commander_venue_settings`).toContain('commander_venue_settings');
  expect(src, `${relPath} must write immutable audit logs to commander_audit_logs`).toContain('commander_audit_logs');
}

describe('Wave L.1 — Table-Change Seat-Preference Board & Pre-Waitlist Priority', () => {
  it('matches FIFO priority, end_seats (1/9), middle (2..8), specific seat, and specific vs any table', () => {
    expect(SEAT_PREFERENCE_OPTIONS).toEqual({
      any: 'Any Seat',
      end_seats: 'End Seats',
      middle: 'Middle Seats',
    });

    const requests = [
      {
        id: 'req-late',
        player_name: 'Late Mover',
        target_table: 'any',
        seat_preference: 'any',
        status: 'waiting',
        created_at: '2026-12-02T10:30:00.000Z',
      },
      {
        id: 'req-end-t3',
        player_name: 'End Seat T3',
        target_table: 3,
        seat_preference: 'end_seats',
        status: 'waiting',
        created_at: '2026-12-02T10:05:00.000Z',
      },
      {
        id: 'req-middle-any',
        player_name: 'Middle Any',
        target_table: 'any',
        seat_preference: 'middle',
        status: 'waiting',
        created_at: '2026-12-02T10:10:00.000Z',
      },
      {
        id: 'req-seat5-t3',
        player_name: 'Seat 5 T3',
        target_table: 3,
        seat_preference: 5,
        status: 'waiting',
        created_at: '2026-12-02T10:02:00.000Z',
      },
      {
        id: 'req-completed',
        player_name: 'Already Moved',
        target_table: 3,
        seat_preference: 'any',
        status: 'completed',
        created_at: '2026-12-02T09:00:00.000Z',
      },
      {
        id: 'req-cancelled',
        player_name: 'Cancelled Mover',
        target_table: 'any',
        seat_preference: 'end_seats',
        status: 'cancelled',
        created_at: '2026-12-02T09:05:00.000Z',
      },
      {
        id: 'req-t7-only',
        player_name: 'Table 7 Only',
        target_table: 7,
        seat_preference: 'any',
        status: 'waiting',
        created_at: '2026-12-02T10:01:00.000Z',
      },
    ];

    // Table 3 Seat 1 (end seat): matches end_seats on T3 (10:05) then any/any (10:30)
    const t3s1 = findMatchingTableChangeRequests(requests, { tableNumber: 3, seatNumber: 1, maxSeats: 9 });
    expect(t3s1.map((r) => r.id)).toEqual(['req-end-t3', 'req-late']);

    // Table 3 Seat 9 (other end seat on 9-max): same FIFO match
    const t3s9 = findMatchingTableChangeRequests(requests, { tableNumber: 3, seatNumber: 9, maxSeats: 9 });
    expect(t3s9.map((r) => r.id)).toEqual(['req-end-t3', 'req-late']);

    // Custom 8-max table: seat 8 is an end seat, seat 9 is out of bounds
    const t3s8Max8 = findMatchingTableChangeRequests(requests, { tableNumber: 3, seatNumber: 8, maxSeats: 8 });
    expect(t3s8Max8.map((r) => r.id)).toEqual(['req-end-t3', 'req-late']);
    expect(findMatchingTableChangeRequests(requests, { tableNumber: 3, seatNumber: 9, maxSeats: 8 })).toEqual([]);

    for (const maxSeats of [2, 6, 10, 12]) {
      const exactSeat = { id: 'last', target_table: 3, seat_preference: maxSeats, status: 'waiting' };
      const lastSeatMatches = findMatchingTableChangeRequests([...requests, exactSeat], { tableNumber: 3, seatNumber: maxSeats, maxSeats });
      expect(lastSeatMatches.map(r => r.id)).toContain('last');
      expect(lastSeatMatches.map(r => r.id)).toContain('req-end-t3');
      expect(lastSeatMatches.map(r => r.id)).not.toContain('req-middle-any');
      expect(findMatchingTableChangeRequests(requests, { tableNumber: 3, seatNumber: maxSeats + 1, maxSeats })).toEqual([]);
    }

    // Table 3 Seat 5 (middle + exact seat 5): FIFO order Seat 5 (10:02) -> Middle Any (10:10) -> Late (10:30)
    const t3s5 = findMatchingTableChangeRequests(requests, { tableNumber: 3, seatNumber: 5, maxSeats: 9 });
    expect(t3s5.map((r) => r.id)).toEqual(['req-seat5-t3', 'req-middle-any', 'req-late']);

    // Table 7 Seat 4 (middle): FIFO order Table 7 Only (10:01) -> Middle Any (10:10) -> Late (10:30)
    const t7s4 = findMatchingTableChangeRequests(requests, { tableNumber: 7, seatNumber: 4, maxSeats: 9 });
    expect(t7s4.map((r) => r.id)).toEqual(['req-t7-only', 'req-middle-any', 'req-late']);

    // Empty or invalid inputs degrade safely
    expect(findMatchingTableChangeRequests([], { tableNumber: 1, seatNumber: 1 })).toEqual([]);
    expect(findMatchingTableChangeRequests(null, { tableNumber: 1, seatNumber: 1 })).toEqual([]);
    expect(findMatchingTableChangeRequests(requests, { tableNumber: 0, seatNumber: 1 })).toEqual([]);
    expect(findMatchingTableChangeRequests(requests, { tableNumber: 3, seatNumber: 0 })).toEqual([]);
  });

  it('table-changes API satisfies full staff/venue-scope/rate-limit/no-store contract and wires lazily into desk.js & SeatActionDrawer.jsx', () => {
    assertStaffApiSecurityContract('pages/api/waitlist/table-changes.js');

    const deskSrc = read('pages/commander/waitlist/desk.js');
    expect(deskSrc).toMatch(
      /const\s+TableChangeBoardPanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\([^)]*TableChangeBoardPanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/
    );
    expect(deskSrc).not.toMatch(/^\s*import\s+[^;\n]*TableChangeBoardPanel[^;\n]*from\s+['"]/m);
    expect(deskSrc).toContain('<TableChangeBoardPanel');

    const drawerSrc = read('src/components/commander/tables/SeatActionDrawer.jsx');
    expect(drawerSrc).toContain('/api/commander/waitlist/table-changes');
    expect(drawerSrc).toContain('Priority Table Change Match');
    expect(drawerSrc).toContain('Ahead Of Waitlist');
  });
});

describe('Wave L.2 — Live Per-Table House Rules & Zero-PII Public Displays', () => {
  it('defines canonical TABLE_HOUSE_RULE_OPTIONS and sanitizes/normalizes rule maps cleanly', () => {
    // QA wave 2 (2026-12-07): the dealer and table tablet chips are rule
    // keys too; without them every chip tap answered 400.
    expect(TABLE_HOUSE_RULE_OPTIONS).toEqual({
      straddle: 'Straddle',
      bomb_pots: 'Bomb Pots',
      run_it_twice: 'Run It Twice',
      kill_pot: 'Kill Pot',
      no_chop: 'No Chop',
      mississippi_straddle: 'Mississippi Straddle',
      double_board_bomb_pot: 'Double-Board Bomb Pot',
      seven_two_game: '7-2 Bounty Game',
      ante_rock: 'Button Ante Or Rock',
    });

    expect(
      sanitizeHouseRuleKeys([
        'mississippi_straddle',
        'DOUBLE_BOARD_BOMB_POT',
        'mississippi_straddle',
        'unknown_rule',
        '',
      ])
    ).toEqual(['mississippi_straddle', 'double_board_bomb_pot']);

    expect(
      normalizeTableHouseRules({
        '1': ['mississippi_straddle', 'seven_two_game', 'invalid'],
        '2': ['invalid_only'],
        '0': ['ante_rock'],
        '999': ['ante_rock'],
        '4': ['ante_rock'],
      })
    ).toEqual({
      '1': ['mississippi_straddle', 'seven_two_game'],
      '4': ['ante_rock'],
    });
  });

  it('house-rules API satisfies staff security contract and propagates zero-PII pills to embed-feed.js, displays/embed.js, and displays/tables.js', () => {
    assertStaffApiSecurityContract('pages/api/tables/house-rules.js');
    const apiSrc = read('pages/api/tables/house-rules.js');
    expect(apiSrc).toContain('broadcast_entities');

    // Zero-PII verification through sanitizePublicEmbedPayload
    const payload = sanitizePublicEmbedPayload({
      venue: {
        id: 42,
        name: 'Bellagio Room',
        city: 'Las Vegas',
        state: 'NV',
        owner_email: 'secret@venue.test',
        phone: '555-0100',
      },
      tables: [{ id: 'tbl-1', table_number: 5, status: 'in_use' }],
      games: [
        {
          id: 'g-1',
          table_id: 'tbl-1',
          game_type: 'NLH',
          stakes: '$2/$5',
          status: 'running',
          current_players: 7,
          max_players: 9,
          player_name: 'Private VIP',
          notes: 'Internal Staff Note',
        },
      ],
      waitlist: [
        {
          id: 'w-1',
          game_type: 'NLH',
          stakes: '$2/$5',
          status: 'waiting',
          player_name: 'John Secret',
          player_phone: '555-9999',
          email: 'john@example.com',
        },
      ],
      tableHouseRules: {
        '5': ['mississippi_straddle', 'double_board_bomb_pot', 'bogus_rule'],
      },
    });

    expect(payload.games[0].house_rules).toEqual(['mississippi_straddle', 'double_board_bomb_pot']);
    expect(payload.games[0].house_rule_labels).toEqual([
      'Mississippi Straddle',
      'Double-Board Bomb Pot',
    ]);
    expect(payload.cash_games[0].house_rule_labels).toEqual([
      'Mississippi Straddle',
      'Double-Board Bomb Pot',
    ]);
    expect(payload.table_house_rules['5']).toEqual([
      { key: 'mississippi_straddle', label: 'Mississippi Straddle' },
      { key: 'double_board_bomb_pot', label: 'Double-Board Bomb Pot' },
    ]);

    const allKeys = collectObjectKeys(payload);
    for (const forbiddenPiiKey of ['player_name', 'player_phone', 'phone', 'email', 'owner_email', 'notes', 'member_number']) {
      expect(allKeys.has(forbiddenPiiKey), `PII key leaked in embed payload: ${forbiddenPiiKey}`).toBe(false);
    }

    const embedUiSrc = read('pages/commander/displays/embed.js');
    expect(embedUiSrc).toContain('house_rule_labels');
    expect(embedUiSrc).toContain('table_house_rules');

    const tablesDisplaySrc = read('pages/commander/displays/tables.js');
    expect(tablesDisplaySrc).toContain('/api/commander/tables/house-rules');
    expect(tablesDisplaySrc).toContain('getTableHouseRuleLabels');
    expect(tablesDisplaySrc).toContain('overlayRuleLabels');
    expect(tablesDisplaySrc).toContain('lockedRuleLabels');
    expect(tablesDisplaySrc).toContain('tableRuleLabels');
  });
});

describe('Wave L.3 — Chip Runner & Table Fill/Credit Dual-Signoff State Machine', () => {
  it('enforces linear state progression requested -> dispatched -> in_transit -> verified_signed and cancellation', () => {
    expect(DUAL_SIGNOFF_THRESHOLD).toBe(1000);
    expect(VALID_TICKET_TYPES).toEqual(['table_fill', 'table_credit', 'chip_runner']);
    expect(VALID_FILL_STATUSES).toEqual([
      'requested',
      'dispatched',
      'in_transit',
      'verified_signed',
      'cancelled',
    ]);
    expect(FILL_STATUS_TRANSITIONS.verified_signed).toEqual([]);
    expect(FILL_STATUS_TRANSITIONS.cancelled).toEqual([]);

    const baseTicket = {
      id: 'fill-1',
      ticket_number: 'FILL-A1B2',
      ticket_type: 'table_fill',
      table_number: 4,
      amount: 500,
      status: 'requested',
      history: [],
    };

    // Illegal skips rejected
    expect(advanceFillTicket(baseTicket, 'in_transit').ok).toBe(false);
    expect(advanceFillTicket(baseTicket, 'verified_signed').ok).toBe(false);
    expect(advanceFillTicket(baseTicket, 'bogus_status').ok).toBe(false);
    expect(advanceFillTicket(null, 'dispatched').ok).toBe(false);

    // Valid linear transitions (< $1,000 needs no co-sign PIN)
    const step1 = advanceFillTicket(baseTicket, 'dispatched', { actorName: 'Cage Alex' });
    expect(step1.ok).toBe(true);
    expect(step1.ticket.status).toBe('dispatched');
    expect(step1.ticket.dispatched_by).toBe('Cage Alex');

    const step2 = advanceFillTicket(step1.ticket, 'in_transit', { actorName: 'Runner Sam' });
    expect(step2.ok).toBe(true);
    expect(step2.ticket.status).toBe('in_transit');

    // Backward transition rejected
    expect(advanceFillTicket(step2.ticket, 'dispatched').ok).toBe(false);

    const step3 = advanceFillTicket(step2.ticket, 'verified_signed', { actorName: 'Floor Pat' });
    expect(step3.ok).toBe(true);
    expect(step3.ticket.status).toBe('verified_signed');
    expect(step3.ticket.history).toHaveLength(3);

    // Terminal state cannot advance or cancel
    expect(advanceFillTicket(step3.ticket, 'cancelled').ok).toBe(false);

    // Cancellation from active state succeeds and becomes terminal
    const cancelled = advanceFillTicket(step1.ticket, 'cancelled', { actorName: 'Floor Pat' });
    expect(cancelled.ok).toBe(true);
    expect(cancelled.ticket.status).toBe('cancelled');
    expect(advanceFillTicket(cancelled.ticket, 'in_transit').ok).toBe(false);
  });

  it('enforces dual-custody Manager PIN co-sign for verified_signed on amounts >= $1,000', () => {
    const highValueInTransit = {
      id: 'fill-high',
      ticket_number: 'FILL-9999',
      ticket_type: 'table_fill',
      table_number: 1,
      amount: 1000,
      status: 'in_transit',
      history: [],
    };

    // Denied without coSignPinVerified === true
    const denied = advanceFillTicket(highValueInTransit, 'verified_signed', {
      actorName: 'Cashier Lee',
      coSignPinVerified: false,
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toMatch(/Dual-Custody Manager PIN/i);

    // Also denied at $2,500 when omitted
    const deniedHigh = advanceFillTicket({ ...highValueInTransit, amount: 2500 }, 'verified_signed', {
      actorName: 'Cashier Lee',
    });
    expect(deniedHigh.ok).toBe(false);

    // Allowed when coSignPinVerified === true
    const approved = advanceFillTicket(highValueInTransit, 'verified_signed', {
      actorName: 'Cashier Lee',
      coSignPinVerified: true,
      coSignActor: 'Manager Jordan',
    });
    expect(approved.ok).toBe(true);
    expect(approved.ticket.status).toBe('verified_signed');
    expect(approved.ticket.requires_co_sign).toBe(true);
    expect(approved.ticket.co_sign_verified).toBe(true);
    expect(approved.ticket.co_sign_actor).toBe('Manager Jordan');
  });

  it('fills API satisfies staff security & server-side PIN contract and ChipFillRunnerDrawer is lazy-loaded in cashier.js & floor-calls.js', () => {
    assertStaffApiSecurityContract('pages/api/cashier/fills.js');
    const fillsApiSrc = read('pages/api/cashier/fills.js');
    expect(fillsApiSrc).toContain('fn_verify_staff_pin');
    expect(fillsApiSrc).toContain('commander_staff');

    for (const pagePath of ['pages/commander/cashier.js', 'pages/commander/floor-calls.js']) {
      const pageSrc = read(pagePath);
      expect(pageSrc, `${pagePath} must lazy-load ChipFillRunnerDrawer`).toMatch(
        /const\s+ChipFillRunnerDrawer\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\([^)]*ChipFillRunnerDrawer['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}\s*\)/s
      );
      expect(pageSrc, `${pagePath} must not eagerly import ChipFillRunnerDrawer`).not.toMatch(
        /^\s*import\s+[^;\n]*ChipFillRunnerDrawer[^;\n]*from\s+['"]/m
      );
      expect(pageSrc, `${pagePath} must render <ChipFillRunnerDrawer`).toContain('<ChipFillRunnerDrawer');
    }
  });
});

describe('Wave L.4 — Casino Blind Cage Count & Manager PIN Co-Sign', () => {
  it('evaluateBlindCageCount classifies balanced, over, short, and manager signoff tolerance accurately', () => {
    expect(evaluateBlindCageCount({ physicalTotal: 15000, expectedTotal: 15000 })).toEqual({
      physicalTotal: 15000,
      expectedTotal: 15000,
      variance: 0,
      status: 'balanced',
      requiresManagerSignoff: false,
    });

    expect(evaluateBlindCageCount({ physicalTotal: 15250.5, expectedTotal: 15000 })).toEqual({
      physicalTotal: 15250.5,
      expectedTotal: 15000,
      variance: 250.5,
      status: 'over',
      requiresManagerSignoff: true,
    });

    expect(evaluateBlindCageCount({ physicalTotal: 14875.25, expectedTotal: 15000 })).toEqual({
      physicalTotal: 14875.25,
      expectedTotal: 15000,
      variance: -124.75,
      status: 'short',
      requiresManagerSignoff: true,
    });

    // Tolerance boundary: within tolerance stays balanced; exceeding tolerance requires manager sign-off
    expect(
      evaluateBlindCageCount({ physicalTotal: 10002, expectedTotal: 10000, toleranceDollars: 5 })
    ).toEqual({
      physicalTotal: 10002,
      expectedTotal: 10000,
      variance: 2,
      status: 'balanced',
      requiresManagerSignoff: false,
    });
    expect(
      evaluateBlindCageCount({ physicalTotal: 9994.99, expectedTotal: 10000, toleranceDollars: 5 })
    ).toEqual({
      physicalTotal: 9994.99,
      expectedTotal: 10000,
      variance: -5.01,
      status: 'short',
      requiresManagerSignoff: true,
    });
  });

  it('wires Blind Count Mode and Manager PIN Co-Sign in CageComplianceDrawer.jsx and close-day.js', () => {
    const drawerSrc = readCashierWindow('compliance');
    expect(drawerSrc).toContain('Blind Count Mode');
    expect(drawerSrc).toContain('Submit Blind Count');
    expect(drawerSrc).toContain('/api/commander/staff/verify-pin');
    expect(drawerSrc).toContain('Manager PIN Co-Sign Required');

    const closeDaySrc = [
      'pages/commander/close-day.js',
      'src/components/commander/close-day/CloseDayStep2ZReport.jsx',
      'src/components/commander/close-day/CloseDayStep3BlindCount.jsx',
    ].map(read).join('\n');
    expect(closeDaySrc).toContain('evaluateBlindCageCount');
    expect(closeDaySrc).toContain('Blind Count Mode');
    expect(closeDaySrc).toContain('Submit Blind Count');
    expect(closeDaySrc).toContain('Manager PIN Co-Sign Required');
  });
});

describe('Wave L.5 — Visual 5-Card High-Hand Picker & Poker Hand Evaluator', () => {
  it('evaluateFiveCardHand evaluates all 10 poker hand ranks accurately (including wheel A-2-3-4-5) and rejects duplicates/invalid inputs', () => {
    const samples = [
      { rank: 'Royal Flush', cards: ['AS', 'KS', 'QS', 'JS', 'TS'] },
      { rank: 'Straight Flush', cards: ['9H', '8H', '7H', '6H', '5H'] },
      { rank: 'Four Of A Kind', cards: ['AC', 'AD', 'AH', 'AS', 'KH'] },
      { rank: 'Full House', cards: ['KS', 'KH', 'KD', 'QC', 'QD'] },
      { rank: 'Flush', cards: ['AS', 'JS', '8S', '4S', '2S'] },
      { rank: 'Straight', cards: ['9S', '8D', '7C', '6H', '5S'] },
      { rank: 'Three Of A Kind', cards: ['QS', 'QH', 'QD', '9C', '4S'] },
      { rank: 'Two Pair', cards: ['JS', 'JD', '8C', '8H', 'AS'] },
      { rank: 'One Pair', cards: ['TS', 'TD', 'KC', '7H', '3S'] },
      { rank: 'High Card', cards: ['AS', 'KD', '9C', '6H', '2S'] },
    ];

    const scores = [];
    for (const { rank, cards } of samples) {
      expect(evaluateFiveCardHand(cards)).toBe(rank);
      const details = evaluateFiveCardHandDetails(cards);
      expect(details).not.toBeNull();
      expect(details.rankName).toBe(rank);
      scores.push(details.exactScore);
    }

    // Strict descending score order from Royal Flush down to High Card
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i - 1]).toBeGreaterThan(scores[i]);
    }

    // Wheel straight (A-2-3-4-5) and steel wheel straight flush
    expect(evaluateFiveCardHand(['AS', '2D', '3C', '4H', '5S'])).toBe('Straight');
    expect(evaluateFiveCardHand(['AD', '2D', '3D', '4D', '5D'])).toBe('Straight Flush');
    const wheelDetails = evaluateFiveCardHandDetails(['AS', '2D', '3C', '4H', '5S']);
    const sixHighDetails = evaluateFiveCardHandDetails(['6S', '5D', '4C', '3H', '2S']);
    expect(sixHighDetails.exactScore).toBeGreaterThan(wheelDetails.exactScore);

    // Lowercase and 10 notation normalization
    expect(normalizeCardCode('10h')?.code).toBe('TH');
    expect(evaluateFiveCardHand(['10s', 'js', 'qs', 'ks', 'as'])).toBe('Royal Flush');

    // Duplicate cards, wrong length, or malformed cards return null
    expect(evaluateFiveCardHand(['AS', 'AS', 'KS', 'QS', 'JS'])).toBeNull();
    expect(evaluateFiveCardHand(['AS', 'KS', 'QS', 'JS'])).toBeNull();
    expect(evaluateFiveCardHand(['AS', 'KS', 'QS', 'JS', 'TS', '9S'])).toBeNull();
    expect(evaluateFiveCardHand(['AS', 'KS', 'QS', 'JS', 'ZZ'])).toBeNull();
    expect(evaluateFiveCardHand(null)).toBeNull();
  });

  it('VisualFiveCardPicker uses SVG suit shapes and wires into high-hands.js with 1-Tap Publish To All TVs', () => {
    const pickerSrc = read('src/components/commander/promotions/VisualFiveCardPicker.jsx');
    expect(pickerSrc).toContain('export function SuitSvg');
    expect(pickerSrc).toContain('<svg');

    const highHandsSrc = [
      'pages/commander/high-hands.js',
      'src/components/commander/high-hands/HighHandsPayoutModal.jsx',
    ].map(read).join('\n');
    expect(highHandsSrc).toContain('VisualFiveCardPicker');
    expect(highHandsSrc).toContain('<VisualFiveCardPicker');
    expect(highHandsSrc).toContain('1-Tap Publish To All TVs');
    expect(highHandsSrc).toContain('/api/commander/displays/takeover');
  });
});

describe('Wave L.6 — TMW / Meal-Lock Timers & Web NFC / ESC-POS Hardware Wiring', () => {
  it('wires Away / TMW (15m), Meal Lock (45m / 60m), 0:00 floor pickup escalation, and house rules in dealer & tablet views', () => {
    for (const filePath of [
      'pages/commander/dealer/[tableNumber].js',
      'pages/commander/tablet/[tableNumber].js',
    ]) {
      const src = read(filePath);
      expect(src, `${filePath} missing Away / TMW (15m)`).toContain('Away / TMW (15m)');
      expect(src, `${filePath} missing 900s TMW duration`).toContain('durationSec: 900');
      expect(src, `${filePath} missing Meal Lock (45m)`).toContain('Meal Lock (45m)');
      expect(src, `${filePath} missing 2700s Meal 45m duration`).toContain('durationSec: 2700');
      expect(src, `${filePath} missing Meal Lock (60m)`).toContain('Meal Lock (60m)');
      expect(src, `${filePath} missing 3600s Meal 60m duration`).toContain('durationSec: 3600');
      expect(src, `${filePath} missing Call Floor To Pick Up escalation`).toContain('Call Floor To Pick Up');
      expect(src, `${filePath} missing live house-rules API call`).toContain('/api/commander/tables/house-rules');
      expect(src, `${filePath} missing broadcastChange('tables')`).toContain("broadcastChange('tables')");
    }

    const tabletSrc = read('pages/commander/tablet/[tableNumber].js');
    expect(tabletSrc).toContain('printTabletSeatSlip(receiptConfig)');
    expect(tabletSrc).toContain('Print Seat Slip');
    const templates = read('src/lib/commander/receiptTemplates.js');
    const printSlip = templates.slice(
      templates.indexOf('export async function printTabletSeatSlip('),
      templates.indexOf('export function buildCompVoucherHtml('),
    );
    expect(printSlip).toContain("import('./escposPrinter')");
    expect(printSlip).toContain('await printer.tryReconnectThermalPrinter()');
    expect(printSlip).toContain('thermalReceipts: [receipt]');
    expect(printSlip).toContain('forceDirect: true');
  });

  it('wires Web NFC and ESC/POS Thermal Print in kiosk.js and cashier.js', () => {
    const kioskSrc = read('pages/commander/kiosk.js');
    expect(kioskSrc).toContain('src/lib/commander/nfcReader');
    expect(kioskSrc).toContain('startNfcScan');
    expect(kioskSrc).toContain('src/lib/commander/escposPrinter');
    expect(kioskSrc).toContain('autoPrintReceipt');
    expect(kioskSrc).toContain('forceDirect: true');
    expect(kioskSrc).toContain('tryReconnectThermalPrinter');
    expect(kioskSrc).not.toContain('Thermal Printer Ready');
    expect(kioskSrc).toContain('Thermal Printer');

    const cashierSrc = read('pages/commander/cashier.js');
    // Since 2026-12-06 the cashier loads its device actions on first use, to
    // stay inside the page's first-load budget; the wiring lives in that module.
    expect(cashierSrc).toContain('src/components/commander/cashier/cashierDeviceActions');
    expect(cashierSrc).toContain('m.toggleNfcTap(');
    expect(cashierSrc).toContain('m.runThermalToolbarPrint(');
    const deviceSrc = read('src/components/commander/cashier/cashierDeviceActions.js');
    expect(deviceSrc).toContain('lib/commander/nfcReader');
    expect(deviceSrc).toContain('lib/commander/escposPrinter');
    expect(read('src/components/commander/cashier/CashierToolsPanel.jsx')).toContain('NFC Tap');
    expect(cashierSrc).toContain('Thermal Print');
  });
});

describe('Wave L.7 — Global #SMARTERDESIGN Palette & Hygiene Laws', () => {
  const PROHIBITED_HEX = new RegExp(
    '#(?:' +
      [
        'F59E0B',
        'F97316',
        'A855F7',
        'D97706',
        'EAB308',
        '1877F2',
        'B0B3B8',
        '3A3B3C',
        '242526',
        '18191A',
      ].join('|') +
      ')\\b',
    'gi'
  );
  const RAW_JSON_DATA = /\bjson\.data(?:\?\.|\.)[A-Za-z_]/g;
  const EMOJI_RE = /\p{Extended_Pictographic}|[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
  const NATIVE_DIALOG_RE = /(?<![.\w])(?:alert|confirm|prompt)\(|\bwindow\.(?:alert|confirm|prompt)\(/g;

  it('all 19 Wave L files exist and contain ZERO prohibited #SMARTERDESIGN hex colors', () => {
    const hits = [];
    for (const file of ALL_WAVE_L_FILES) {
      expect(existsSync(join(ROOT, file)), `${file} missing`).toBe(true);
      const m = read(file).match(PROHIBITED_HEX);
      if (m) hits.push(`${file}: ${[...new Set(m)].join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all 19 Wave L files contain ZERO raw json.data field accesses', () => {
    const hits = [];
    for (const file of ALL_WAVE_L_FILES) {
      const m = read(file).match(RAW_JSON_DATA);
      if (m) hits.push(`${file}: ${m.join(', ')}`);
    }
    expect(hits).toEqual([]);
  });

  it('all 19 Wave L files contain ZERO emoji characters and ZERO native alert/confirm/prompt calls', () => {
    const emojiHits = [];
    const dialogHits = [];
    for (const file of ALL_WAVE_L_FILES) {
      const src = read(file);
      const em = src.match(EMOJI_RE);
      if (em) emojiHits.push(`${file}: ${[...new Set(em)].join(' ')}`);
      const dg = src.match(NATIVE_DIALOG_RE);
      if (dg) dialogHits.push(`${file}: ${dg.join(', ')}`);
    }
    expect(emojiHits).toEqual([]);
    expect(dialogHits).toEqual([]);
  });
});
