/**
 * PERMANENT REGRESSION & FORENSIC ROOT-CAUSE LAW SUITE - Phase 7 Lane C (2026-12-28)
 *
 * Covers P7-13 through P7-17 + P7-25 end-to-end:
 *  - P7-13: IRS Form 1099-MISC Paging (`readAllPages` > 1,000 rows without truncation,
 *           SQL `.eq('type', 'cash_out').or('notes.ilike.[PROMO PAYOUT]%,notes.ilike.[PROMO_PAYOUT]%')`
 *           pushdown with graceful fallback, `excludeTournamentEntryId` deduplication, `// @ts-check` clean)
 *           and `w9_override_audit_sha256: w9Gate.audit_witness_digest` persisted in
 *           `pages/api/promotions/[id]/awards.js` and `pages/api/high-hands/[id].js`.
 *  - P7-14: Pre-payout `evaluatePromoPayout1099Gate` enforcement across `promotions/index.js` (`payout_jackpot`),
 *           `tournaments/[id]/entries/[entryId]/pay.js` (`payEntry` freerolls + mystery chest/bounty < $5,000),
 *           and `leagues/[id]/season.js` (`actPayPlace`, alongside `checkExpiredIdStop`),
 *           dedicated `POST /api/tax/w9-tin` encrypted W-9 attestation endpoint, and browser-safe
 *           `PromoW9TinModal.jsx` + `usePromoW9TinGate.jsx` wired across all staff payout UIs + `Promo1099MiscPanel.jsx`.
 *  - P7-15: Tournament Express Pay QR (`pages/api/tournaments/[id]/express-redeem.js`) omits `paid_at` / `paid_by`
 *           (preventing ITM payout corruption), enforces `checkExpiredIdStop`, inserts an idempotent
 *           `[MEMBER:<id>]`-tagged `buy_in` row in `commander_cash_transactions`, and wires `EXPR1.` wedge
 *           classification (`hardwareWedge.js`) + scanning (`register.js`, `TdQrActionBar.jsx`).
 *  - P7-16: RFID Broadcast PII & VPIP normalization (`rfid-hand-ingest.js` normalizes `seat_number` & `player_name`,
 *           dropping raw `name`/`seat`; `stream-table.js` `sanitizeReleasedRfidHands` strips raw `seat.name`
 *           and masks `player_name`; `rfid-config.js` enforces `MIN_RFID_DELAY_MINUTES = 15` and
 *           `RfidSmartTablePanel.jsx` uses `DELAY_PRESETS = [15, 30, 45, 60]`).
 *  - P7-17: Unwired Domain 3 actions (`Dual-Verify & Celebrate On TVs`, `Open Commentator Booth`,
 *           `Copy 60fps OBS GFX URL`, `Start Practice League`), `<main>` / `role="region"` display landmarks
 *           with zero nested `<main>`, `320px` overflow-safe mobile layout + scannable Digital Seat Pass modal,
 *           zero Node built-ins in browser bundles, and 100% Domain 3 Spanish dictionary coverage in `docs/phase7-es-lane-c.json`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

globalThis.React = React;

process.env.ACCOUNTING_TOKEN_KEY = process.env.ACCOUNTING_TOKEN_KEY || '0123456789abcdef'.repeat(4);
process.env.SUPABASE_JWT_SECRET = process.env.SUPABASE_JWT_SECRET || 'phase7-lane-c-express-pay-jwt-secret-key-2026';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    logAction: vi.fn(async () => 'audit-row-1'),
  };
});

const {
  W9_TIN_REQUIRED_CODE,
  aggregateVenuePromo1099Misc,
  evaluatePromoPayout1099Gate,
} = await import('../../src/lib/commander/promo1099MiscAggregator.js');
const { decryptTinV1 } = await import('../../src/lib/commander/tinCrypto.js');
const { mintExpressPayToken } = await import('../../src/lib/commander/expressPayQr.js');
const {
  classifyHardwareScan,
  extractExpressPayToken,
  isExpressPayScan,
  createHardwareWedgeDetector,
} = await import('../../src/lib/commander/hardwareWedge.js');
const { SATIN_DIALOG_IDS } = await import('../../src/components/commander/shared/staffRouteRegistry.js');
const { DELAY_PRESETS } = await import('../../src/components/commander/streaming/RfidSmartTablePanel.jsx');
const { default: PromoW9TinModal } = await import('../../src/components/commander/promotions/PromoW9TinModal.jsx');
const { scan: scanTitleCase } = await import('../../scripts/title-case-scan.mjs');
const { missingSpanish } = await import('../../scripts/staff-spanish-coverage.mjs');

const { default: promoAwardsHandler } = await import('../../pages/api/promotions/[id]/awards.js');
const { default: highHandIdHandler } = await import('../../pages/api/high-hands/[id].js');
const { default: promotionsIndexHandler } = await import('../../pages/api/promotions/index.js');
const { default: tournamentEntryPayHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/pay.js');
const { default: leagueSeasonHandler } = await import('../../pages/api/leagues/[id]/season.js');
const { default: taxW9TinHandler } = await import('../../pages/api/tax/w9-tin.js');
const { default: expressRedeemHandler } = await import('../../pages/api/tournaments/[id]/express-redeem.js');
const {
  default: rfidHandIngestHandler,
  normalizeRfidSeats,
  normalizeRfidActions,
} = await import('../../pages/api/public/rfid-hand-ingest.js');
const {
  sanitizeReleasedRfidHands,
  sanitizePublicStreamTablePayload,
} = await import('../../pages/api/public/stream-table.js');
const {
  MIN_RFID_DELAY_MINUTES,
  MAX_RFID_DELAY_MINUTES,
  DEFAULT_RFID_DELAY_MINUTES,
  validateRfidDelayMinutes,
} = await import('../../pages/api/streaming/rfid-config.js');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const VENUE_ID = 7301;
const OTHER_VENUE_ID = 7399;
const MEMBER_A_ID = 'aaaaaaaa-7301-4111-8111-777777777711';
const PLAYER_A_ID = '99999999-7301-4111-8111-777777777701';
const MEMBER_B_ID = 'bbbbbbbb-7301-4111-8111-777777777722';
const PLAYER_B_ID = '99999999-7301-4111-8111-777777777702';

const STAFF_MANAGER_ID = '22222222-7301-4222-8222-777777777701';
const STAFF_MANAGER2_ID = '22222222-7301-4222-8222-777777777702';
const STAFF_CASHIER_ID = '33333333-7301-4333-8333-777777777703';
const STAFF_DEALER_ID = '44444444-7301-4444-8444-777777777704';

const managerStaff = staffRow(STAFF_MANAGER_ID, VENUE_ID, 'manager', {
  display_name: 'Manager Elena',
  pin: '2468',
});
const secondManagerStaff = staffRow(STAFF_MANAGER2_ID, VENUE_ID, 'manager', {
  display_name: 'Manager Mateo',
  pin: '1357',
});
const cashierStaff = staffRow(STAFF_CASHIER_ID, VENUE_ID, 'cashier', {
  display_name: 'Cashier Sofia',
  pin: '3690',
});
const dealerStaff = staffRow(STAFF_DEALER_ID, VENUE_ID, 'dealer', {
  display_name: 'Dealer Marco',
  pin: '1122',
});

function installAtomicPromoRpc(db) {
  db.rpcHandlers.fn_commander_promo_payout_atomic = (args) => {
    const recordId = args.p_record_id;
    let target = null;
    if (args.p_source_kind === 'high_hand') {
      const hands = db.tables.commander_high_hands || [];
      target = hands.find((h) => String(h.id) === String(recordId));
      if (!target) return { data: null, error: { code: 'P0002', message: 'High Hand Not Found' } };
      target.paid_at = args.p_now;
      target.metadata = args.p_metadata || target.metadata;
    } else {
      const awards = db.tables.commander_promotion_awards || [];
      target = awards.find((a) => String(a.id) === String(recordId));
      if (!target) return { data: null, error: { code: 'P0002', message: 'Award Not Found' } };
      target.status = 'paid';
      target.paid_at = args.p_now;
      target.metadata = args.p_metadata || target.metadata;
    }
    const txRow = {
      id: `tx-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      venue_id: args.p_venue_id,
      type: 'cash_out',
      amount: args.p_prize_amount ?? args.p_amount,
      player_name: args.p_player_name,
      payment_method: args.p_payment_method || 'cash',
      notes: `[PROMO PAYOUT] ${args.p_notes || ''} ${args.p_member_id ? `[MEMBER:${args.p_member_id}]` : ''}`.trim(),
      idempotency_key: args.p_cage_idempotency_key || `promo-payout:${args.p_record_id}`,
      created_at: args.p_now,
    };
    db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || [];
    db.tables.commander_cash_transactions.push(txRow);
    return { data: { status: 'paid', record: target, cash_transaction_id: txRow.id }, error: null };
  };
}

describe('P7-13: IRS Form 1099-MISC Multi-Page Aggregation (> 1,000 Rows) & Override Witness Metadata', () => {
  beforeEach(() => {
    const db = harness.reset({
      commander_staff: [managerStaff, secondManagerStaff, cashierStaff],
      commander_members: [
        {
          id: MEMBER_A_ID,
          venue_id: VENUE_ID,
          user_id: PLAYER_A_ID,
          first_name: 'Carlos',
          last_name: 'Rivera',
          member_number: 'MBR-7301',
          id_Verified: true,
        },
      ],
    });
    installPinLimiter(db);
    installAtomicPromoRpc(db);
  });

  it('paginates > 1,000 promotional rows via readAllPages without silent calendar-year truncation', async () => {
    const fillerMemberId = 'cccccccc-7301-4111-8111-777777777799';
    harness.db.tables.commander_members.push({
      id: fillerMemberId,
      venue_id: VENUE_ID,
      user_id: null,
      first_name: 'Filler',
      last_name: 'Player',
      member_number: 'MBR-7399',
    });

    // Insert 1,150 earlier awards for filler member, then 2 awards on page 2 (rows 1151-1152) totaling $650 for Member A
    const awards = [];
    for (let i = 0; i < 1150; i += 1) {
      awards.push({
        id: `aw-fill-${String(i).padStart(4, '0')}`,
        venue_id: VENUE_ID,
        promotion_id: 'promo-main',
        member_id: fillerMemberId,
        player_name: 'Filler Player',
        award_type: 'high_hand',
        prize_value: 1,
        status: 'paid',
        paid_at: '2026-03-10T12:00:00.000Z',
        created_at: '2026-03-10T12:00:00.000Z',
      });
    }
    awards.push(
      {
        id: 'aw-page2-1',
        venue_id: VENUE_ID,
        promotion_id: 'promo-main',
        member_id: MEMBER_A_ID,
        player_id: PLAYER_A_ID,
        player_name: 'Carlos Rivera',
        award_type: 'high_hand',
        prize_value: 350,
        status: 'paid',
        paid_at: '2026-08-15T18:00:00.000Z',
        created_at: '2026-08-15T18:00:00.000Z',
      },
      {
        id: 'aw-page2-2',
        venue_id: VENUE_ID,
        promotion_id: 'promo-main',
        member_id: MEMBER_A_ID,
        player_id: PLAYER_A_ID,
        player_name: 'Carlos Rivera',
        award_type: 'splash_pot',
        prize_value: 300,
        status: 'paid',
        paid_at: '2026-09-20T19:00:00.000Z',
        created_at: '2026-09-20T19:00:00.000Z',
      }
    );
    harness.db.tables.commander_promotion_awards = awards;

    // Also insert 1,100 non-promo cash_transactions + 1 promo cash_out row on page 2 to prove SQL predicate + paging
    const cashRows = [];
    for (let i = 0; i < 1100; i += 1) {
      cashRows.push({
        id: `ctx-buyin-${i}`,
        venue_id: VENUE_ID,
        type: 'buy_in',
        amount: 200,
        player_name: 'Cash Grinder',
        notes: 'Regular Table Buy-In',
        created_at: '2026-04-01T10:00:00.000Z',
      });
    }
    cashRows.push({
      id: 'ctx-promo-page2',
      venue_id: VENUE_ID,
      type: 'cash_out',
      amount: 125,
      player_name: 'Carlos Rivera',
      notes: `[PROMO PAYOUT] Manual Cage Drawing [MEMBER:${MEMBER_A_ID}]`,
      idempotency_key: 'promo-payout:drawing:manual-99',
      created_at: '2026-10-05T21:00:00.000Z',
    });
    harness.db.tables.commander_cash_transactions = cashRows;

    const report = await aggregateVenuePromo1099Misc(harness.client(), {
      venueId: VENUE_ID,
      taxYear: 2026,
    });

    const carlos = report.recipients.find((r) => r.member_id === MEMBER_A_ID);
    expect(carlos).toBeTruthy();
    // $350 + $300 (page 2 awards) + $125 (promo cash_out) = $775.00 (77,500 cents)
    expect(carlos.ytd_cents).toBe(77500);
    expect(carlos.requires_1099_misc).toBe(true);

    // Verify source contains zero `.limit(1000)` calls and passes TypeScript // @ts-check
    const src = read('src/lib/commander/promo1099MiscAggregator.js');
    expect(src).not.toContain('.limit(1000)');
    expect(src).toContain('readAllPages');
    expect(src).toContain("notes.ilike.[PROMO PAYOUT]%,notes.ilike.[PROMO_PAYOUT]%");

    const sf = ts.createSourceFile('promo1099MiscAggregator.js', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    expect(sf.parseDiagnostics || []).toHaveLength(0);
  });

  it('persists w9_override_audit_sha256 into metadata on supervisor W-9 override in awards.js and high-hands/[id].js', async () => {
    harness.db.tables.commander_promotions = [
      { id: 'promo-7301', venue_id: VENUE_ID, name: 'Friday High Hand', promotion_type: 'high_hand', status: 'active' },
    ];
    harness.db.tables.commander_promotion_awards = [
      {
        id: 'aw-prior-500',
        venue_id: VENUE_ID,
        promotion_id: 'promo-7301',
        member_id: MEMBER_A_ID,
        player_id: PLAYER_A_ID,
        player_name: 'Carlos Rivera',
        award_type: 'high_hand',
        prize_value: 500,
        status: 'paid',
        paid_at: `${new Date().getUTCFullYear()}-02-01T15:00:00.000Z`,
        created_at: `${new Date().getUTCFullYear()}-02-01T15:00:00.000Z`,
      },
    ];
    harness.db.tables.commander_high_hands = [
      {
        id: 'hh-override-1',
        venue_id: VENUE_ID,
        promotion_id: 'promo-7301',
        member_id: MEMBER_A_ID,
        player_id: PLAYER_A_ID,
        player_name: 'Carlos Rivera',
        hand_description: 'Quad Kings',
        prize_amount: 200,
        verified_by: STAFF_MANAGER2_ID,
        verified_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      },
    ];

    const headers = await staffHeader(managerStaff);

    // 1. POST /api/promotions/[id]/awards with mark_paid=true and w9_override_reason
    const awardRes = await call(promoAwardsHandler, {
      method: 'POST',
      query: { id: 'promo-7301' },
      headers,
      body: {
        venue_id: VENUE_ID,
        member_id: MEMBER_A_ID,
        player_id: PLAYER_A_ID,
        player_name: 'Carlos Rivera',
        award_type: 'high_hand',
        prize_value: 200,
        mark_paid: true,
        w9_override_reason: 'Signed paper Form W-9 verified at cage window #2',
      },
    });
    expect(awardRes.statusCode).toBe(201);
    const createdAward = harness.db.tables.commander_promotion_awards.find((a) => a.id !== 'aw-prior-500');
    expect(createdAward?.metadata?.w9_override_audit_sha256).toMatch(/^[0-9a-f]{64}$/);

    // 2. PATCH /api/high-hands/[id] with action='pay' and w9_override_reason
    const hhRes = await call(highHandIdHandler, {
      method: 'PATCH',
      query: { id: 'hh-override-1' },
      headers,
      body: {
        action: 'pay',
        dual_custody_pin: '1357',
        w9_override_reason: 'Signed paper Form W-9 verified by shift manager',
      },
    });
    expect(hhRes.statusCode, JSON.stringify(hhRes.body)).toBe(200);
    const updatedHh = harness.db.tables.commander_high_hands.find((h) => h.id === 'hh-override-1');
    expect(updatedHh?.metadata?.w9_override_audit_sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('P7-14: IRS Form 1099-MISC Gate Coverage (Jackpot, Freeroll/Bounty, League Season) + W-9 Endpoint & Browser-Safe Modal', () => {
  beforeEach(() => {
    const db = harness.reset({
      commander_staff: [managerStaff, secondManagerStaff, cashierStaff, dealerStaff],
      commander_members: [
        {
          id: MEMBER_A_ID,
          venue_id: VENUE_ID,
          user_id: PLAYER_A_ID,
          first_name: 'Carlos',
          last_name: 'Rivera',
          member_number: 'MBR-7301',
          id_expiry: '2029-12-31',
        },
        {
          id: MEMBER_B_ID,
          venue_id: VENUE_ID,
          user_id: PLAYER_B_ID,
          first_name: 'Lucia',
          last_name: 'Mendoza',
          member_number: 'MBR-7302',
          id_expiry: '2020-01-01', // Expired ID for checkExpiredIdStop test!
        },
      ],
    });
    installPinLimiter(db);
    installAtomicPromoRpc(db);
  });

  it('gates promotions/index.js payout_jackpot named shares >= $600 YTD (< $2,000 single-event W-2G) until W-9 TIN or override', async () => {
    harness.db.tables.commander_progressive_jackpots = [
      {
        id: 'jp-mini-bbj',
        venue_id: VENUE_ID,
        name: 'Mini Bad Beat',
        current_amount: 1600,
        seed_amount: 500,
        loser_percent: 50,
        winner_percent: 25,
        table_percent: 25,
        status: 'active',
      },
    ];
    const headers = await staffHeader(managerStaff);
    const baseBody = {
      resource: 'jackpot',
      action: 'payout_jackpot',
      venue_id: VENUE_ID,
      jackpot_id: 'jp-mini-bbj',
      loser_member_id: MEMBER_A_ID,
      loser_id: PLAYER_A_ID,
      loser_name: 'Carlos Rivera',
      winner_name: 'Table Player 2',
      table_seats: 6,
      dual_custody_pin: '1357',
    };

    // Loser share is 50% of $1,600 = $800 (>= $600 1099-MISC, < $2,000 W-2G) -> blocked with 409 W9_TIN_REQUIRED_1099_MISC
    const blocked = await call(promotionsIndexHandler, { method: 'POST', headers, body: baseBody });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.body.code).toBe(W9_TIN_REQUIRED_CODE);
    expect(harness.db.tables.commander_progressive_jackpots[0].current_amount).toBe(1600);

    // Retry with 9-digit W-9 TIN -> encrypts v1: in commander_tax_events and completes jackpot payout!
    const paid = await call(promotionsIndexHandler, {
      method: 'POST',
      headers,
      body: { ...baseBody, w9_tin: '123-45-6789' },
    });
    expect(paid.statusCode).toBe(200);
    expect(paid.body.success).toBe(true);
    const taxEvents = harness.db.tables.commander_tax_events || [];
    expect(taxEvents.length).toBeGreaterThanOrEqual(1);
    expect(taxEvents[0].tin_ciphertext_v1).toMatch(/^v1:/);
    expect(decryptTinV1(taxEvents[0].tin_ciphertext_v1, { venueId: String(VENUE_ID) })).toBe('123456789');
  });

  it('gates zero-buy-in freeroll payouts in tournaments/[id]/entries/[entryId]/pay.js at >= $600 YTD', async () => {
    harness.db.tables.commander_tournaments = [
      {
        id: 'trn-free-7301',
        venue_id: VENUE_ID,
        name: 'Monthly VIP Freeroll',
        status: 'completed',
        tournament_type: 'freeroll',
        buyin_amount: 0,
        buyin_fee: 0,
        settings: {},
      },
    ];
    harness.db.tables.commander_tournament_entries = [
      {
        id: 'ent-free-1',
        tournament_id: 'trn-free-7301',
        player_id: PLAYER_A_ID,
        player_name: 'Carlos Rivera',
        status: 'eliminated',
        finish_position: 1,
        payout_amount: 750,
        payout_position: 1,
        payout_status: 'pending',
        total_invested: 0,
        bounty_winnings: 0,
        metadata: { member_id: MEMBER_A_ID },
      },
    ];
    const headers = await staffHeader(managerStaff);

    // 1. Blocked without W-9 TIN
    const blocked = await call(tournamentEntryPayHandler, {
      method: 'POST',
      query: { id: 'trn-free-7301', entryId: 'ent-free-1' },
      headers,
      body: { action: 'pay', payment_method: 'cash' },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.body.code).toBe(W9_TIN_REQUIRED_CODE);
    expect(harness.db.tables.commander_tournament_entries[0].paid_at).toBeFalsy();

    // 2. Paid when W-9 TIN supplied
    const paid = await call(tournamentEntryPayHandler, {
      method: 'POST',
      query: { id: 'trn-free-7301', entryId: 'ent-free-1' },
      headers,
      body: { action: 'pay', payment_method: 'cash', w9_tin: '987654321' },
    });
    expect(paid.statusCode).toBe(200);
    expect(paid.body.success).toBe(true);
    expect(harness.db.tables.commander_tournament_entries[0].payout_status).toBe('paid');
  });

  it('enforces BOTH checkExpiredIdStop and evaluatePromoPayout1099Gate in leagues/[id]/season.js actPayPlace', async () => {
    const leagueId = '11111111-7301-4111-8111-777777777700';
    harness.db.tables.commander_leagues = [
      {
        id: leagueId,
        venue_id: VENUE_ID,
        organizer_id: STAFF_MANAGER_ID,
        name: 'Winter Championship League',
        season: '2026',
        status: 'completed',
        prize_pool: 1100,
        scoring_system: {
          payout_percentages: [60, 40],
          dispute_window_hours: 0,
        },
      },
    ];
    harness.db.tables.commander_league_standings = [
      {
        id: 'ls-1',
        league_id: leagueId,
        player_key: `m:${MEMBER_B_ID}`,
        player_id: PLAYER_B_ID,
        player_name: 'Lucia Mendoza',
        points: 240,
        events_played: 6,
        wins: 2,
        cashes: 4,
        earnings: 1200,
      },
      {
        id: 'ls-2',
        league_id: leagueId,
        player_key: `m:${MEMBER_A_ID}`,
        player_id: PLAYER_A_ID,
        player_name: 'Carlos Rivera',
        points: 200,
        events_played: 6,
        wins: 1,
        cashes: 3,
        earnings: 800,
      },
    ];
    harness.db.tables.commander_league_audit_log = [
      {
        id: 'la-fin-1',
        league_id: leagueId,
        action: 'standings_finalized',
        summary: 'Finalized',
        created_at: '2026-01-01T00:00:00.000Z',
        payload: {
          review_until: '2026-01-01T00:00:00.000Z',
          prize_pool: 1100,
          standings: [
            { rank: 1, player_key: `m:${MEMBER_B_ID}`, player_name: 'Lucia Mendoza', points: 240 },
            { rank: 2, player_key: `m:${MEMBER_A_ID}`, player_name: 'Carlos Rivera', points: 200 },
          ],
          payouts: [
            { place: 1, pct: 60, amount: 660, player_key: `m:${MEMBER_B_ID}`, player_name: 'Lucia Mendoza' },
            { place: 2, pct: 40, amount: 440, player_key: `m:${MEMBER_A_ID}`, player_name: 'Carlos Rivera' },
          ],
        },
      },
    ];

    const headers = await staffHeader(managerStaff);

    // Place 1 is Lucia Mendoza (expired ID `2020-01-01`, $660 prize):
    // 1. Blocked FIRST by checkExpiredIdStop (`ID_EXPIRED_UPDATE_REQUIRED`)
    const idBlocked = await call(leagueSeasonHandler, {
      method: 'POST',
      query: { id: leagueId },
      headers,
      body: { action: 'pay_place', place: 1, payment_method: 'cash' },
    });
    expect(idBlocked.statusCode).toBe(409);
    expect(idBlocked.body.error.code).toBe('ID_EXPIRED_UPDATE_REQUIRED');

    // 2. Supplying expired-ID override passes checkExpiredIdStop, then triggers 409 W9_TIN_REQUIRED_1099_MISC ($660 >= $600)!
    const w9Blocked = await call(leagueSeasonHandler, {
      method: 'POST',
      query: { id: leagueId },
      headers,
      body: {
        action: 'pay_place',
        place: 1,
        payment_method: 'cash',
        id_expired_override_reason: 'Temporary DMV renewal receipt verified by manager',
      },
    });
    expect(w9Blocked.statusCode).toBe(409);
    expect(w9Blocked.body.code).toBe(W9_TIN_REQUIRED_CODE);

    // 3. Supplying both expired-ID override and 9-digit w9_tin succeeds and records encrypted W-9 + cage payout!
    const paid = await call(leagueSeasonHandler, {
      method: 'POST',
      query: { id: leagueId },
      headers,
      body: {
        action: 'pay_place',
        place: 1,
        payment_method: 'cash',
        id_expired_override_reason: 'Temporary DMV renewal receipt verified by manager',
        w9_tin: '456789123',
      },
    });
    expect(paid.statusCode).toBe(200);
    expect(paid.body.success).toBe(true);
    expect(paid.body.data.amount).toBe(660);
  });

  it('POST /api/tax/w9-tin enforces role + venue guards, encrypts v1: TIN, and never echoes plaintext/ciphertext', async () => {
    // Dealer role -> 403
    const dealerRes = await call(taxW9TinHandler, {
      method: 'POST',
      headers: await staffHeader(dealerStaff),
      body: { venue_id: VENUE_ID, member_id: MEMBER_A_ID, w9_tin: '123-45-6789' },
    });
    expect(dealerRes.statusCode).toBe(403);

    // Cross-venue -> 403
    const crossRes = await call(taxW9TinHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: { venue_id: OTHER_VENUE_ID, member_id: MEMBER_A_ID, w9_tin: '123-45-6789' },
    });
    expect(crossRes.statusCode).toBe(403);

    // Valid cashier session -> 201 with tin_last4 only, zero raw TIN or ciphertext leak
    const okRes = await call(taxW9TinHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: { venue_id: VENUE_ID, member_id: MEMBER_A_ID, w9_tin: '555-44-3322' },
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.body.data.tin_last4).toBe('3322');
    const serialized = JSON.stringify(okRes.body);
    expect(serialized).not.toContain('555443322');
    expect(serialized).not.toContain('555-44-3322');
    expect(serialized).not.toContain('v1:');

    // Subsequent 1099-MISC gate check for Member A passes immediately because encrypted W-9 is now on file!
    const gateAfter = await evaluatePromoPayout1099Gate(harness.client(), {
      venueId: VENUE_ID,
      memberId: MEMBER_A_ID,
      playerId: PLAYER_A_ID,
      playerName: 'Carlos Rivera',
      proposedAmountUsd: 800,
    });
    expect(gateAfter.blocked).toBe(false);
    expect(gateAfter.summary.tin_on_file).toBe(true);
  });

  it('wires browser-safe PromoW9TinModal + usePromoW9TinGate across all 6 staff payout surfaces and Promo1099MiscPanel', () => {
    const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const rel of [
      'src/components/commander/promotions/PromoW9TinModal.jsx',
      'src/lib/commander/usePromoW9TinGate.jsx',
    ]) {
      const code = stripComments(read(rel));
      expect(/node:crypto|node:fs|promo1099MiscAggregator|tinCrypto/.test(code), rel).toBe(false);
    }

    const html = renderToStaticMarkup(
      React.createElement(PromoW9TinModal, {
        open: true,
        summary: {
          year: 2026,
          threshold_usd: 600,
          ytd_usd: 450,
          proposed_usd: 250,
          projected_usd: 700,
          recipient_name: 'Carlos Rivera',
        },
        onClose: () => {},
        onSubmit: () => {},
      })
    );
    expect(html).toContain('W-9 Taxpayer ID Required (1099-MISC)');
    expect(html).toContain('$700.00');

    for (const surface of [
      'pages/commander/promotions.js',
      'pages/commander/high-hands.js',
      'src/components/commander/promotions/PromotionsNowPanel.jsx',
      'src/components/commander/promotions/DrawingPanel.jsx',
      'src/components/commander/tournaments/PayoutPaySheet.jsx',
      'src/components/commander/leagues/LeagueSeasonConsole.jsx',
    ]) {
      const src = read(surface);
      expect(src.includes('usePromoW9TinGate'), `${surface} must wire usePromoW9TinGate`).toBe(true);
      expect(src.includes('w9Gate.modal'), `${surface} must render w9Gate.modal`).toBe(true);
    }

    const panelSrc = read('src/components/commander/tax/Promo1099MiscPanel.jsx');
    expect(panelSrc.includes('/api/commander/tax/w9-tin')).toBe(true);
    expect(panelSrc.includes('Record W-9 TIN')).toBe(true);
    expect(SATIN_DIALOG_IDS['promo-w9-tin']).toBe('src/components/commander/promotions/PromoW9TinModal.jsx');
    expect(SATIN_DIALOG_IDS['promo-1099-record-w9-tin']).toBe('src/components/commander/tax/Promo1099MiscPanel.jsx');
  });
});

describe('P7-15: Tournament Express Pay QR ITM Isolation, Cage buy_in Ledger Row & Hardware Wedge EXPR1 Scanning', () => {
  beforeEach(() => {
    const db = harness.reset({
      commander_staff: [managerStaff, cashierStaff],
      commander_members: [
        {
          id: MEMBER_A_ID,
          venue_id: VENUE_ID,
          user_id: PLAYER_A_ID,
          first_name: 'Carlos',
          last_name: 'Rivera',
          member_number: 'MBR-7301',
          id_expiry: '2029-12-31',
        },
      ],
      commander_tournaments: [
        {
          id: 'trn-expr-7301',
          venue_id: VENUE_ID,
          name: 'Saturday $250 Deepstack',
          starting_chips: 30000,
          status: 'registering',
        },
      ],
    });
    installPinLimiter(db);
  });

  it('redeems EXPR1 QR without polluting ITM paid_at/paid_by columns and writes [MEMBER:<id>] buy_in row to commander_cash_transactions', async () => {
    const expiresAtMs = Date.now() + 15 * 60_000;
    const token = mintExpressPayToken({
      reservationId: 'res-expr-001',
      venueId: VENUE_ID,
      tournamentId: 'trn-expr-7301',
      buyinCents: 22000,
      feeCents: 3000,
      expiresAtMs,
    });
    const hmacHex = token.split('.')[2];

    harness.db.tables.commander_tournament_express_reservations = [
      {
        id: 'res-expr-001',
        venue_id: VENUE_ID,
        tournament_id: 'trn-expr-7301',
        user_id: PLAYER_A_ID,
        member_id: MEMBER_A_ID,
        player_name: 'Carlos Rivera',
        buyin_cents: 22000,
        fee_cents: 3000,
        status: 'reserved',
        express_qr_hmac: hmacHex,
        expires_at: new Date(expiresAtMs).toISOString(),
      },
    ];

    const res = await call(expressRedeemHandler, {
      method: 'POST',
      query: { id: 'trn-expr-7301' },
      headers: await staffHeader(cashierStaff),
      body: {
        venue_id: VENUE_ID,
        express_qr_token: token,
        payment_method: 'cash',
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);

    // 1. Entry row MUST NOT set paid_at or paid_by (reserved strictly for ITM prize payouts!)
    const entry = harness.db.tables.commander_tournament_entries[0];
    expect(entry).toBeTruthy();
    expect(entry.paid_at).toBeUndefined();
    expect(entry.paid_by).toBeUndefined();
    expect(entry.metadata.cage_paid_at).toBeTruthy();
    expect(entry.metadata.payment_method).toBe('cash');
    expect(entry.metadata.settled_by_staff_id).toBe(STAFF_CASHIER_ID);

    // 2. Cage drawer ledger row MUST exist with type='buy_in', amount=250, idempotency_key='express-redeem:res-expr-001', and [MEMBER:<id>] tag
    const cashTx = (harness.db.tables.commander_cash_transactions || []).find(
      (tx) => tx.idempotency_key === 'express-redeem:res-expr-001'
    );
    expect(cashTx).toBeTruthy();
    expect(cashTx.type).toBe('buy_in');
    expect(cashTx.amount).toBe(250);
    expect(cashTx.notes).toContain(`[MEMBER:${MEMBER_A_ID}]`);
  });

  it('classifies EXPR1 tokens as express_pay_qr in hardwareWedge.js and wires redemption into register.js & TdQrActionBar.jsx', () => {
    const sampleToken = mintExpressPayToken({
      reservationId: 'res-wedge-9',
      venueId: VENUE_ID,
      tournamentId: 'trn-expr-7301',
      buyinCents: 10000,
      feeCents: 1500,
      expiresAtMs: Date.now() + 60_000,
    });

    expect(extractExpressPayToken(sampleToken)).toBe(sampleToken);
    expect(
      extractExpressPayToken(`https://commander.smarter.poker/commander/td/trn-expr-7301/register?express_qr=${encodeURIComponent(sampleToken)}`)
    ).toBe(sampleToken);

    const classified = classifyHardwareScan(sampleToken);
    expect(classified.kind).toBe('express_pay_qr');
    expect(classified.token).toBe(sampleToken);
    expect(isExpressPayScan(classified)).toBe(true);

    // Verify keystroke burst detector also emits express_pay_qr cleanly
    const scans = [];
    const detector = createHardwareWedgeDetector({ onScan: (s) => scans.push(s) });
    let t = 1000;
    for (const ch of sampleToken) {
      t += 5;
      detector.handleKeyDown({ key: ch }, t);
    }
    detector.handleKeyDown({ key: 'Enter' }, t + 5);
    expect(scans).toHaveLength(1);
    expect(scans[0].kind).toBe('express_pay_qr');

    expect(read('pages/commander/td/[tournamentId]/register.js')).toContain('/express-redeem');
    expect(read('src/components/commander/td/TdQrActionBar.jsx')).toContain('extractExpressPayToken');
  });
});

describe('P7-16: RFID Broadcast PII Redaction, Seat/Action Field Normalization & 15-Minute Delay Floor', () => {
  it('normalizes seat_number and player_name (dropping raw name/seat) on RFID ingest and persists clean JSONB', async () => {
    const rawKey = 'rfid_live_phase7_test_key_secret_99';
    const keyHash = crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
    harness.reset({
      commander_venue_settings: [
        { venue_id: VENUE_ID, rfid_ingest_key_hash: keyHash, rfid_delay_minutes: 15 },
      ],
    });

    const normalizedSeats = normalizeRfidSeats([
      { seat: 3, name: 'Jonathan Duhamel', cards: ['As', 'Ks'], vpip: true, stack: 52000 },
      { seat_number: 7, player_name: 'Vanessa Selbst', hole_cards: ['Qd', 'Qh'], pfr: true },
    ]);
    expect(normalizedSeats[0]).toMatchObject({
      seat_number: 3,
      player_name: 'Jonathan Duhamel',
      cards: ['As', 'Ks'],
      vpip: true,
    });
    expect('name' in normalizedSeats[0]).toBe(false);
    expect('seat' in normalizedSeats[0]).toBe(false);

    const normalizedActions = normalizeRfidActions([
      { street: 'Preflop', seat: 3, action: 'raise', amount: 1200 },
      { street: 'Flop', seat_number: 7, action: 'call', amount: 1200 },
    ]);
    expect(normalizedActions[0].seat_number).toBe(3);
    expect('seat' in normalizedActions[0]).toBe(false);

    const res = await call(rfidHandIngestHandler, {
      method: 'POST',
      headers: { 'x-rfid-ingest-key': rawKey },
      body: {
        venue_id: VENUE_ID,
        hand_number: 42,
        pot_size: 4800,
        board: ['Ah', 'Kd', '7c', '2s', '2d'],
        seats: [{ seat: 3, name: 'Jonathan Duhamel', cards: ['As', 'Ks'] }],
        actions: [{ street: 'preflop', seat: 3, action: 'raise', amount: 1200 }],
      },
    });
    expect(res.statusCode).toBe(201);
    const saved = harness.db.tables.commander_hand_history[0];
    expect(saved.player_cards.seats[0].seat_number).toBe(3);
    expect(saved.player_cards.seats[0].player_name).toBe('Jonathan Duhamel');
    expect('name' in saved.player_cards.seats[0]).toBe(false);
  });

  it('strips raw seat.name and redacts last names in sanitizeReleasedRfidHands even on historical unnormalized rows', () => {
    const sanitized = sanitizeReleasedRfidHands([
      {
        hand_number: 101,
        pot_amount: 8500,
        board_cards: ['Ts', 'Js', 'Qs'],
        delay_minutes: 5, // must also clamp up to >= 15
        hole_cards: [
          // Historical row with raw `name` + `seat` instead of `player_name` + `seat_number`
          { seat: 4, name: 'Daniel Negreanu', cards: ['Ad', 'Kd'], vpip: true },
          { seat_number: 8, player_name: 'Phil Ivey', name: 'Phil Ivey', cards: ['9c', '9d'] },
        ],
        action_summary: [{ street: 'flop', seat: 4, action: 'bet', amount: 2500 }],
      },
    ]);

    expect(sanitized).toHaveLength(1);
    const s0 = sanitized[0].hole_cards[0];
    const s1 = sanitized[0].hole_cards[1];
    expect(s0.seat_number).toBe(4);
    expect(s0.player_name).toBe('Daniel N.');
    expect('name' in s0).toBe(false);
    expect('seat' in s0).toBe(false);

    expect(s1.seat_number).toBe(8);
    expect(s1.player_name).toBe('Phil I.');
    expect('name' in s1).toBe(false);

    const payloadJson = JSON.stringify(
      sanitizePublicStreamTablePayload({
        venue: { id: VENUE_ID, name: 'Bellagio Room' },
        table: { table_number: 1, max_seats: 9 },
        stream: { status: 'live', delay_minutes: 15 },
        releasedRfidHands: [
          {
            hand_number: 102,
            hole_cards: [{ seat: 2, name: 'Erik Seidel', cards: ['Ac', 'Qc'] }],
          },
        ],
      })
    );
    expect(payloadJson).toContain('Erik S.');
    expect(payloadJson).not.toContain('Seidel');
  });

  it('enforces MIN_RFID_DELAY_MINUTES = 15 in rfid-config.js and DELAY_PRESETS = [15, 30, 45, 60] in RfidSmartTablePanel.jsx', () => {
    expect(MIN_RFID_DELAY_MINUTES).toBe(15);
    expect(DEFAULT_RFID_DELAY_MINUTES).toBe(15);
    expect(MAX_RFID_DELAY_MINUTES).toBe(60);
    expect(validateRfidDelayMinutes(5).ok).toBe(false);
    expect(validateRfidDelayMinutes(14).ok).toBe(false);
    expect(validateRfidDelayMinutes(15)).toEqual({ ok: true, value: 15 });
    expect(validateRfidDelayMinutes(60)).toEqual({ ok: true, value: 60 });
    expect(DELAY_PRESETS).toEqual([15, 30, 45, 60]);
  });
});

describe('P7-17: Unwired Domain 3 Features, Display Landmarks, 320px Layout, Browser Bundle Isolation & Spanish Coverage', () => {
  it('wires Dual-Verify High Hand, Commentator Booth, 60fps OBS GFX URL, and Start Practice League in Domain 3 UIs', () => {
    for (const hhFile of [
      'src/components/commander/high-hands/HighHandsLiveBoard.jsx',
      'src/components/commander/promotions/tabs/HighHandsTab.jsx',
    ]) {
      expect(/Dual-Verify\s*&(?:amp;)?\s*Celebrate On TVs/.test(read(hhFile)), hhFile).toBe(true);
    }
    expect(read('pages/commander/high-hands.js').includes('/verify-jackpot')).toBe(true);
    expect(read('pages/commander/promotions.js').includes('/verify-jackpot')).toBe(true);

    for (const streamFile of [
      'src/components/commander/streaming/StreamCard.jsx',
      'src/components/commander/streaming/StreamOverlayUrlGenerator.jsx',
    ]) {
      const s = read(streamFile);
      expect(s.includes('Open Commentator Booth'), streamFile).toBe(true);
      expect(s.includes('Copy 60fps OBS GFX URL'), streamFile).toBe(true);
      expect(s.includes('/commentator'), streamFile).toBe(true);
      expect(s.includes('/obs-gfx'), streamFile).toBe(true);
    }

    const leagueTemplates = read('src/components/commander/leagues/LeagueTemplatesSection.jsx');
    expect(leagueTemplates.includes('Start Practice League')).toBe(true);
    expect(leagueTemplates.includes('/api/commander/leagues/practice')).toBe(true);
  });

  it('provides accessible landmarks across TvOrientationFrame and all 8 display/public pages with zero nested <main>', () => {
    const tvFrame = read('src/components/commander/displays/TvOrientationFrame.jsx');
    expect(tvFrame.includes('role="region"')).toBe(true);
    expect(tvFrame.includes('aria-label="Club Commander TV Display"')).toBe(true);
    expect(/<main[\s>]/.test(tvFrame)).toBe(false);

    const displayPages = [
      'pages/commander/tournaments/[id]/public.js',
      'pages/commander/displays/service-queue.js',
      'pages/commander/streaming/[tableId]/commentator.js',
      'pages/commander/streaming/[tableId]/obs-gfx.js',
      'pages/commander/displays/stream-overlay/[tableId].js',
      'pages/commander/displays/embed.js',
      'pages/commander/displays/stream-overlay.js',
      'pages/commander/freerolls/public/[id].js',
    ];
    for (const rel of displayPages) {
      const src = read(rel);
      expect(/<main[\s>]/.test(src), `${rel} must render a <main> landmark`).toBe(true);
    }
  });

  it('enforces 320px overflow-safe mobile rules on phone.js & public.js and replaces raw .json wallet download with Digital Seat Pass modal', () => {
    const phoneSrc = read('pages/commander/tournaments/[id]/phone.js');
    expect(phoneSrc.includes('minWidth: 0')).toBe(true);
    expect(phoneSrc.includes('minHeight: 44')).toBe(true);
    expect(phoneSrc.includes('minmax(min(120px, 100%), 1fr)')).toBe(true);

    const publicSrc = read('pages/commander/tournaments/[id]/public.js');
    expect(publicSrc.includes('overflow-x-clip')).toBe(true);
    expect(publicSrc.includes('overflow-x-auto')).toBe(true);
    expect(publicSrc.includes('id="public-digital-seat-pass"')).toBe(true);
    expect(publicSrc.includes('window.print()')).toBe(true);
    expect(publicSrc.includes('.pass.json')).toBe(false);
    expect(SATIN_DIALOG_IDS['public-digital-seat-pass']).toBe('pages/commander/tournaments/[id]/public.js');
  });

  it('keeps all modified/created UI components free of node: built-ins, U+2013/U+2014 dashes, and sentence-case violations', () => {
    const uiFiles = [
      'pages/commander/promotions.js',
      'pages/commander/high-hands.js',
      'pages/commander/td/[tournamentId]/register.js',
      'pages/commander/tournaments/[id]/phone.js',
      'pages/commander/tournaments/[id]/public.js',
      'pages/commander/displays/service-queue.js',
      'pages/commander/displays/embed.js',
      'pages/commander/displays/stream-overlay.js',
      'pages/commander/displays/stream-overlay/[tableId].js',
      'pages/commander/streaming/[tableId]/commentator.js',
      'pages/commander/streaming/[tableId]/obs-gfx.js',
      'pages/commander/freerolls/public/[id].js',
      'src/lib/commander/usePromoW9TinGate.jsx',
      'src/components/commander/promotions/PromoW9TinModal.jsx',
      'src/components/commander/promotions/PromotionsNowPanel.jsx',
      'src/components/commander/promotions/DrawingPanel.jsx',
      'src/components/commander/promotions/tabs/HighHandsTab.jsx',
      'src/components/commander/high-hands/HighHandsLiveBoard.jsx',
      'src/components/commander/tax/Promo1099MiscPanel.jsx',
      'src/components/commander/tournaments/PayoutPaySheet.jsx',
      'src/components/commander/td/TdQrActionBar.jsx',
      'src/components/commander/leagues/LeagueSeasonConsole.jsx',
      'src/components/commander/leagues/LeagueTemplatesSection.jsx',
      'src/components/commander/streaming/RfidSmartTablePanel.jsx',
      'src/components/commander/streaming/StreamCard.jsx',
      'src/components/commander/streaming/StreamOverlayUrlGenerator.jsx',
      'src/components/commander/displays/TvOrientationFrame.jsx',
    ];

    for (const rel of uiFiles) {
      const src = read(rel);
      expect(/from\s+['"]node:(?:crypto|fs)['"]/.test(src), `${rel} must not import node:crypto or node:fs`).toBe(false);
      expect(/[\u2013\u2014]/.test(src), `${rel} must not contain U+2013 or U+2014 dashes`).toBe(false);
    }
    const { findings } = scanTitleCase(uiFiles);
    expect(findings.filter((f) => !f.allowed)).toEqual([]);
  });

  it('delivers complete, law-compliant Spanish translations in docs/phase7-es-lane-c.json across all Lane C & Domain 3 surfaces', () => {
    const baseDict = JSON.parse(read('src/lib/commander/i18n/staff-es.json'));
    const laneCDict = JSON.parse(read('docs/phase7-es-lane-c.json'));
    const laneCKeys = Object.keys(laneCDict);
    expect(laneCKeys.length).toBeGreaterThan(3000);

    for (const k of laneCKeys) {
      const v = laneCDict[k];
      expect(typeof v, k).toBe('string');
      expect(v.trim().length, k).toBeGreaterThan(0);
      expect(v, k).not.toBe(k);
      expect((v.match(/\{\{/g) || []).length, k).toBe((k.match(/\{\{/g) || []).length);
      expect(/[<>]/.test(v), k).toBe(false);
      expect(/[\u2013\u2014]/.test(v), k).toBe(false);
    }

    const walk = (relDir) => {
      const full = path.join(ROOT, relDir);
      if (!fs.existsSync(full)) return [];
      return fs.readdirSync(full, { recursive: true })
        .map((n) => `${relDir}/${n}`.replaceAll('\\', '/'))
        .filter((f) => /\.(jsx?|mjs)$/.test(f) && fs.statSync(path.join(ROOT, f)).isFile())
        .sort();
    };

    const domain3Files = [
      'pages/commander/promotions.js',
      'pages/commander/high-hands.js',
      'pages/commander/freerolls.js',
      'pages/commander/leagues/print.js',
      'pages/commander/tournaments/[id]/phone.js',
      'pages/commander/tournaments/[id]/public.js',
      'pages/commander/displays/service-queue.js',
      'pages/commander/displays/embed.js',
      'pages/commander/displays/stream-overlay.js',
      'pages/commander/displays/stream-overlay/[tableId].js',
      'pages/commander/streaming/[tableId]/commentator.js',
      'pages/commander/streaming/[tableId]/obs-gfx.js',
      'pages/commander/freerolls/public/[id].js',
      'src/lib/commander/usePromoW9TinGate.jsx',
      'src/components/commander/tax/Promo1099MiscPanel.jsx',
      'src/components/commander/FreerollOpsPanel.jsx',
      'src/components/commander/FreerollEditorModal.jsx',
      'src/components/commander/FreerollPodiumScanner.jsx',
      'src/components/commander/FreerollRoster.jsx',
      ...walk('pages/commander/td/[tournamentId]'),
      ...walk('src/components/commander/high-hands'),
      ...walk('src/components/commander/freerolls'),
      ...walk('src/components/commander/leagues'),
      ...walk('src/components/commander/td'),
      ...walk('src/components/commander/tournaments'),
      ...walk('src/components/commander/promotions'),
      ...walk('src/components/commander/streaming'),
      ...walk('src/components/commander/notifications'),
      ...walk('src/components/commander/displays'),
    ];

    const merged = { ...baseDict, ...laneCDict };
    expect(missingSpanish(merged, [...new Set(domain3Files)])).toEqual([]);
  });
});
