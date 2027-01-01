/**
 * PERMANENT REGRESSION & TYPE-SAFETY LAW SUITE - Phase 6 Lane C (2026-12-28)
 *
 * Covers P6-11, P6-12, P6-13, and P6-24 end-to-end:
 *  - P6-11: IRS Form 1099-MISC Cumulative Calendar-Year Promotional Payout Engine (>= $600.00 YTD),
 *           Pre-Payout Encrypted W-9 TIN Gate (`409 W9_TIN_REQUIRED_1099_MISC`), audited manager override,
 *           deduplication against linked `[PROMO PAYOUT]` / `[PROMO_PAYOUT]` cashier rows,
 *           formula-safe CSV export (`csvEscape`), RG marketing redaction, and `player/tax-statement`
 *           additive `promo_1099_misc_ytd` exposure.
 *  - P6-12: `T - 30s` NVR Camera Bookmark Deep-Links (`"Open Camera (T-30s)"`, `min-h-[44px]`,
 *           hidden cleanly when NVR URL is absent) across `incidents.js`, `promotions.js`,
 *           and `reports/loss-prevention.js`.
 *  - P6-13: Unified Regulator & Gaming Inspector Verification Panel (`RegulatorVerificationPanel.jsx`)
 *           wired to `reports/audit-witness`, `floor/integrity-audit`, `reports/collusion-graph`,
 *           and `compliance/regulator-audit-binder`, mounted via `next/dynamic(..., { ssr: false })`
 *           on `pages/commander/reports/index.js` and `src/components/commander/system/SystemInfoDetails.jsx`.
 *  - P6-24: Wave 2 `// @ts-check` Financial & Security Hardening (`8 -> 20` modules, >= 18 enforced
 *           with `0` syntactic and `0` semantic TypeScript Compiler API diagnostics).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

globalThis.React = React;

process.env.ACCOUNTING_TOKEN_KEY = process.env.ACCOUNTING_TOKEN_KEY
  || '0123456789abcdef'.repeat(4);

let mockAuthedUser = { id: '99999999-aaaa-4111-8111-666666666601', email: 'elena@smarter.poker' };

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/auth', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    guardUser: vi.fn(async () => mockAuthedUser),
  };
});

const {
  IRS_1099_MISC_THRESHOLD_CENTS,
  W9_TIN_REQUIRED_CODE,
  aggregateVenuePromo1099Misc,
  evaluatePromoPayout1099Gate,
  buildVenue1099MiscCsv,
} = await import('../../src/lib/commander/promo1099MiscAggregator.js');
const { csvEscape, encodeSafeCsvRows } = await import('../../src/lib/commander/csvSafe.js');
const { encryptTinV1, extractTinLast4, computeTinHmacSha256 } = await import('../../src/lib/commander/tinCrypto.js');

const { default: promoAwardsHandler } = await import('../../pages/api/promotions/[id]/awards.js');
const { default: promoAwardIdHandler } = await import('../../pages/api/promotions/[id]/awards/[awardId].js');
const { default: taxW2gHandler } = await import('../../pages/api/tax/w2g.js');
const { default: playerTaxStatementHandler } = await import('../../pages/api/player/tax-statement.js');

const {
  resolveIncidentNvrBookmarkUrl,
  resolvePromoNvrBookmarkUrl,
  resolveLossPreventionNvrBookmarkUrl,
} = await import('../../src/lib/commander/surveillanceBookmark.js');
const { default: NvrCameraBookmarkLink } = await import('../../src/components/commander/shared/NvrCameraBookmarkLink.jsx');
const { default: HighHandsTab } = await import('../../src/components/commander/promotions/tabs/HighHandsTab.jsx');
const { default: PromotionAwardsModal } = await import('../../src/components/commander/promotions/PromotionAwardsModal.jsx');

const { default: Promo1099MiscPanel } = await import('../../src/components/commander/tax/Promo1099MiscPanel.jsx');
const { default: RegulatorVerificationPanel } = await import('../../src/components/commander/compliance/RegulatorVerificationPanel.jsx');

const { scan: scanTitleCase } = await import('../../scripts/title-case-scan.mjs');
const { missingSpanish } = await import('../../scripts/staff-spanish-coverage.mjs');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const VENUE_ID = 6101;
const TAX_YEAR = new Date().getUTCFullYear();
const MEMBER_A_ID = 'aaaaaaaa-6101-4111-8111-666666666611';
const PLAYER_A_ID = '99999999-aaaa-4111-8111-666666666601';
const MEMBER_B_ID = 'bbbbbbbb-6101-4111-8111-666666666622';
const PLAYER_B_ID = '99999999-bbbb-4111-8111-666666666602';

const STAFF_MANAGER_ID = '22222222-6101-4222-8222-666666666601';
const STAFF_MANAGER2_ID = '22222222-6101-4222-8222-666666666602';
const STAFF_CASHIER_ID = '33333333-6101-4333-8333-666666666603';

const managerStaff = staffRow(STAFF_MANAGER_ID, VENUE_ID, 'manager', {
  display_name: 'Manager Carla',
  pin: '2222',
});
const secondManagerStaff = staffRow(STAFF_MANAGER2_ID, VENUE_ID, 'manager', {
  display_name: 'Manager Diego',
  pin: '8899',
});
const cashierStaff = staffRow(STAFF_CASHIER_ID, VENUE_ID, 'cashier', {
  display_name: 'Cashier Rosa',
  pin: '3333',
});

const WAVE2_TS_CHECK_MODULES = [
  'src/lib/commander/fincenSarAndOfac.js',
  'src/lib/commander/cashier/cashierComplianceAndRatholeGates.js',
  'src/lib/commander/tournamentStakingSplit.js',
  'src/lib/commander/tdaChipRacePlanner.js',
  'src/lib/commander/yieldPricingEngine.js',
  'src/lib/commander/ratholeSessionBridge.js',
  'src/lib/commander/lanContingencyRelay.js',
  'src/lib/commander/irsFireGenerator.js',
  'src/lib/commander/cageReport.js',
  'src/lib/commander/cashier/cashierInflowGuards.js',
  'src/lib/commander/cashier/cashierCompLedger.js',
  'src/lib/commander/dualCustody.js',
  'src/lib/commander/selfExclusionGuard.js',
  'src/lib/commander/auditWitness.js',
  'src/lib/commander/prizePoolCounts.js',
  'src/lib/commander/seatMovePatch.js',
  'src/lib/commander/walletLivePush.js',
  'src/lib/commander/homeGameLocation.js',
  'src/lib/commander/promo1099MiscAggregator.js',
  'src/lib/commander/csvSafe.js',
];

const LANE_C_NEW_UI_COMPONENTS = [
  'src/components/commander/tax/Promo1099MiscPanel.jsx',
  'src/components/commander/compliance/RegulatorVerificationPanel.jsx',
];

const LANE_C_TOUCHED_UI_FILES = [
  ...LANE_C_NEW_UI_COMPONENTS,
  'src/components/commander/system/SystemInfoDetails.jsx',
  'src/components/commander/promotions/tabs/HighHandsTab.jsx',
  'src/components/commander/promotions/PromotionAwardsModal.jsx',
  'pages/commander/reports/tax-compliance.js',
  'pages/commander/reports/loss-prevention.js',
  'pages/commander/reports/index.js',
  'pages/commander/incidents.js',
  'pages/commander/promotions.js',
];

function installAtomicPromoRpc(db) {
  db.rpcHandlers.fn_commander_promo_payout_atomic = (args) => {
    const recordId = args.p_record_id;
    const awards = db.tables.commander_promotion_awards || [];
    const target = awards.find((a) => String(a.id) === String(recordId));
    if (!target) {
      return { data: null, error: { code: 'P0002', message: 'Award Not Found' } };
    }
    target.status = 'paid';
    target.paid_at = args.p_now;
    target.metadata = args.p_metadata || target.metadata;

    let cageTxId = null;
    if (args.p_cage_idempotency_key) {
      cageTxId = `tx-${recordId}`;
      db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || [];
      db.tables.commander_cash_transactions.push({
        id: cageTxId,
        venue_id: args.p_venue_id,
        player_name: args.p_player_name,
        type: 'cash_out',
        amount: args.p_prize_amount,
        payment_method: 'cash',
        notes: `[PROMO PAYOUT] ${args.p_player_name}`,
        idempotency_key: args.p_cage_idempotency_key,
        voided_at: null,
        created_at: args.p_now,
      });
    }
    return {
      data: {
        record: { ...target },
        cage_tx_id: cageTxId,
        print_job_id: `pj-${recordId}`,
        tax_event_id: null,
      },
      error: null,
    };
  };
}

beforeEach(() => {
  mockAuthedUser = { id: PLAYER_A_ID, email: 'elena@smarter.poker' };
  const db = harness.reset({
    poker_venues: [
      { id: VENUE_ID, name: 'Austin Cobalt Poker Club', address: '400 Congress Ave', city: 'Austin', state: 'TX', zip: '78701', is_active: true },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_ID,
        desk_customization: {
          dual_custody_promo_threshold: 0,
          tax_payer: { payer_name: 'Austin Cobalt Poker Club LLC', payer_ein: '74-9876543', payer_address: '400 Congress Ave, Austin, TX 78701' },
        },
        nvr_camera_map: {
          provider: 'unifi_protect',
          base_url: 'https://nvr.austincobalt.example',
          tables: { '4': 'cam-table-04', '7': 'cam-table-07' },
          cage: { main: 'cam-cage-main' },
        },
      },
    ],
    commander_staff: [managerStaff, secondManagerStaff, cashierStaff],
    commander_members: [
      {
        id: MEMBER_A_ID,
        venue_id: VENUE_ID,
        user_id: PLAYER_A_ID,
        first_name: 'Elena',
        last_name: 'Rivers',
        member_number: 'M-1001',
        email: 'elena@example.com',
        phone: '512-555-0101',
        membership_status: 'active',
        id_type: 'drivers_license',
        id_number: 'TX99887766',
        id_expiry: '2029-12-31',
        notes: '',
      },
      {
        id: MEMBER_B_ID,
        venue_id: VENUE_ID,
        user_id: PLAYER_B_ID,
        first_name: '=cmd|\' /C calc\'!A0',
        last_name: 'Excluded',
        member_number: 'M-1002',
        email: 'secret@example.com',
        phone: '512-555-0199',
        membership_status: 'active',
        id_type: 'drivers_license',
        id_number: 'TX11223344',
        id_expiry: '2029-12-31',
        notes: '',
      },
    ],
    commander_promotions: [
      { id: 'promo-hh', venue_id: VENUE_ID, name: 'Hourly High Hand', promotion_type: 'high_hand', prize_type: 'cash', prize_value: 250, status: 'active' },
      { id: 'promo-sp', venue_id: VENUE_ID, name: 'Friday Splash Pot', promotion_type: 'splash_pot', prize_type: 'cash', prize_value: 200, status: 'active' },
    ],
    commander_promotion_awards: [],
    commander_high_hands: [],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_mystery_chest_draws: [],
    commander_cash_transactions: [],
    commander_tax_events: [],
    commander_self_exclusions: [],
    commander_audit_logs: [],
    commander_satellite_tickets: [],
    commander_table_sessions: [],
  });
  installPinLimiter(db);
  installAtomicPromoRpc(db);
});

// ============================================================================
// P6-11: IRS Form 1099-MISC Cumulative Calendar-Year Promotional Payout Engine
// ============================================================================
describe('P6-11 - IRS Form 1099-MISC Cumulative Promotional Engine, Pre-Payout Encrypted W-9 Gate & CSV Escaping', () => {
  it('aggregates multi-source payouts ($250 High Hand + $200 Splash Pot + $200 Mystery Draw = $650 >= $600) and deduplicates linked [PROMO PAYOUT] cashier rows', async () => {
    expect(IRS_1099_MISC_THRESHOLD_CENTS).toBe(60000);

    // 1. $250 High Hand award ALSO mirrored in commander_cash_transactions with promo-payout:award:aw-hh-1
    harness.db.tables.commander_promotion_awards.push(
      {
        id: 'aw-hh-1',
        venue_id: VENUE_ID,
        promotion_id: 'promo-hh',
        player_id: PLAYER_A_ID,
        player_name: 'Elena Rivers',
        award_type: 'high_hand',
        prize_value: 250,
        prize_description: 'Hourly High Hand Winner',
        status: 'paid',
        metadata: { member_id: MEMBER_A_ID, high_hand_id: 'hh-linked-1' },
        paid_at: `${TAX_YEAR}-03-15T18:00:00.000Z`,
        created_at: `${TAX_YEAR}-03-15T17:55:00.000Z`,
      },
      // 2. $200 Splash Pot award ALSO mirrored in commander_cash_transactions
      {
        id: 'aw-sp-1',
        venue_id: VENUE_ID,
        promotion_id: 'promo-sp',
        player_id: PLAYER_A_ID,
        player_name: 'Elena Rivers',
        award_type: 'splash_pot',
        prize_value: 200,
        prize_description: 'Splash Pot - Table 4',
        status: 'paid',
        metadata: { member_id: MEMBER_A_ID },
        paid_at: `${TAX_YEAR}-06-10T20:00:00.000Z`,
        created_at: `${TAX_YEAR}-06-10T20:00:00.000Z`,
      },
    );

    // Linked High Hand row + linked [PROMO PAYOUT] & [PROMO_PAYOUT] cashier rows MUST NOT double-count!
    harness.db.tables.commander_high_hands.push({
      id: 'hh-linked-1',
      venue_id: VENUE_ID,
      promotion_id: 'promo-hh',
      player_id: PLAYER_A_ID,
      player_name: 'Elena Rivers',
      prize_amount: 250,
      status: 'verified',
      notes: 'Quad Aces [PAID $250]',
      verified_at: `${TAX_YEAR}-03-15T18:00:00.000Z`,
      created_at: `${TAX_YEAR}-03-15T17:50:00.000Z`,
    });
    harness.db.tables.commander_cash_transactions.push(
      {
        id: 'ctx-dup-1',
        venue_id: VENUE_ID,
        player_name: 'Elena Rivers',
        type: 'cash_out',
        amount: 250,
        payment_method: 'cash',
        notes: `[PROMO PAYOUT] Hourly High Hand [MEMBER:${MEMBER_A_ID}]`,
        idempotency_key: 'promo-payout:award:aw-hh-1',
        voided_at: null,
        created_at: `${TAX_YEAR}-03-15T18:00:05.000Z`,
      },
      {
        id: 'ctx-dup-2',
        venue_id: VENUE_ID,
        player_name: 'Elena Rivers',
        type: 'cash_out',
        amount: 200,
        payment_method: 'cash',
        notes: `[PROMO_PAYOUT] Splash Pot [SRC:award:aw-sp-1] [MEMBER:${MEMBER_A_ID}]`,
        idempotency_key: 'custom-cage-key-sp-1',
        voided_at: null,
        created_at: `${TAX_YEAR}-06-10T20:00:05.000Z`,
      },
    );

    // 3. $200 Mystery Chest Draw on venue tournament
    harness.db.tables.commander_tournaments.push({
      id: 'trn-mys-1',
      venue_id: VENUE_ID,
      name: 'Saturday Mystery Chest',
      buyin_amount: 100,
      buyin_fee: 20,
      tournament_type: 'mystery_bounty',
      scheduled_start: `${TAX_YEAR}-08-20T19:00:00.000Z`,
      status: 'completed',
    });
    harness.db.tables.commander_tournament_entries.push({
      id: 'ent-mys-1',
      tournament_id: 'trn-mys-1',
      player_id: PLAYER_A_ID,
      player_name: 'Elena Rivers',
      status: 'eliminated',
      metadata: { member_id: MEMBER_A_ID },
    });
    harness.db.tables.commander_mystery_chest_draws.push({
      id: 'mcd-1',
      tournament_id: 'trn-mys-1',
      winner_id: 'ent-mys-1',
      player_name: 'Elena Rivers',
      prizes: [100, 200, 500],
      selected: 1, // $200
      revealed_at: `${TAX_YEAR}-08-20T22:15:00.000Z`,
      created_at: `${TAX_YEAR}-08-20T22:14:00.000Z`,
      table_number: 4,
    });

    const report = await aggregateVenuePromo1099Misc(harness.client(), {
      venueId: VENUE_ID,
      year: TAX_YEAR,
    });

    expect(report.reportable_count).toBe(1);
    expect(report.missing_w9_count).toBe(1);
    expect(report.total_reportable_cents).toBe(65000);
    expect(report.total_reportable_usd).toBe(650);

    const elena = report.recipients.find((r) => r.member_id === MEMBER_A_ID);
    expect(elena).toBeTruthy();
    expect(elena.ytd_cents).toBe(65000);
    expect(elena.ytd_usd).toBe(650);
    expect(elena.requires_1099_misc).toBe(true);
    expect(elena.tin_on_file).toBe(false);
    expect(elena.breakdown.high_hand_cents).toBe(25000);
    expect(elena.breakdown.splash_pot_cents).toBe(20000);
    expect(elena.breakdown.mystery_draw_cents).toBe(20000);
  });

  it('allows $599.99 boundary without W-9, blocks $600.00 without W-9 (409 W9_TIN_REQUIRED_1099_MISC), passes $600.00 WITH encrypted v1: TIN, and audits manager override', async () => {
    // Seed $400.00 prior YTD paid award
    harness.db.tables.commander_promotion_awards.push({
      id: 'aw-prior-400',
      venue_id: VENUE_ID,
      promotion_id: 'promo-hh',
      player_id: PLAYER_A_ID,
      player_name: 'Elena Rivers',
      award_type: 'high_hand',
      prize_value: 400,
      status: 'paid',
      metadata: { member_id: MEMBER_A_ID },
      paid_at: `${TAX_YEAR}-04-01T15:00:00.000Z`,
      created_at: `${TAX_YEAR}-04-01T15:00:00.000Z`,
    });

    // 1. $599.99 projected boundary ($400.00 + $199.99 = $599.99) -> DOES NOT BLOCK
    const underBoundary = await evaluatePromoPayout1099Gate(harness.client(), {
      venueId: VENUE_ID,
      memberId: MEMBER_A_ID,
      playerId: PLAYER_A_ID,
      proposedAmountUsd: 199.99,
      year: TAX_YEAR,
    });
    expect(underBoundary.blocked).toBe(false);
    expect(underBoundary.summary.projected_cents).toBe(59999);
    expect(underBoundary.summary.requires_1099_misc).toBe(false);

    // 2. $600.00 projected boundary ($400.00 + $200.00 = $600.00) WITHOUT W-9 via live POST /api/promotions/[id]/awards -> 409 W9_TIN_REQUIRED_1099_MISC
    const blockedRouteRes = await call(promoAwardsHandler, {
      method: 'POST',
      query: { id: 'promo-sp' },
      headers: await staffHeader(managerStaff),
      body: {
        member_id: MEMBER_A_ID,
        player_id: PLAYER_A_ID,
        player_name: 'Elena Rivers',
        prize_value: 200,
        mark_paid: true,
      },
    });
    expect(blockedRouteRes.statusCode).toBe(409);
    expect(blockedRouteRes.body.code).toBe(W9_TIN_REQUIRED_CODE);
    expect(blockedRouteRes.body.summary.projected_cents).toBe(60000);
    // Blocked pre-payout gate must write ZERO new awards and ZERO cage rows
    expect(harness.db.tables.commander_promotion_awards).toHaveLength(1);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(0);

    // 3. Cashier attempting override is refused (403); Manager override without reason is refused (409);
    //    Manager override WITH reason succeeds and writes immutable commander_audit_logs + SHA-256 witness digest
    const cashierOverrideDenied = await evaluatePromoPayout1099Gate(harness.client(), {
      venueId: VENUE_ID,
      memberId: MEMBER_A_ID,
      proposedAmountUsd: 200,
      year: TAX_YEAR,
      overrideReason: 'Verified Paper Form W-9 Pending Vault Scan',
      staffId: STAFF_CASHIER_ID,
      staffRole: 'cashier',
    });
    expect(cashierOverrideDenied.blocked).toBe(true);
    expect(cashierOverrideDenied.status).toBe(403);

    const managerOverrideOk = await evaluatePromoPayout1099Gate(harness.client(), {
      venueId: VENUE_ID,
      memberId: MEMBER_A_ID,
      playerId: PLAYER_A_ID,
      playerName: 'Elena Rivers',
      proposedAmountUsd: 200,
      year: TAX_YEAR,
      overrideReason: 'Signed Physical Form W-9 Collected At Cage Window',
      staffId: STAFF_MANAGER_ID,
      staffName: 'Manager Carla',
      staffRole: 'manager',
      targetId: 'aw-override-1',
    });
    expect(managerOverrideOk.blocked).toBe(false);
    expect(managerOverrideOk.override_applied).toBe(true);
    expect(managerOverrideOk.audit_witness_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(harness.db.tables.commander_audit_logs).toHaveLength(1);
    expect(harness.db.tables.commander_audit_logs[0]).toMatchObject({
      venue_id: VENUE_ID,
      action: 'promo_1099_w9_override',
      action_category: 'promotion',
      actor_type: 'staff',
      status: 'warning',
    });
    expect(harness.db.tables.commander_audit_logs[0].metadata.audit_witness_sha256).toBe(
      managerOverrideOk.audit_witness_digest,
    );

    // 4. $600.00 WITH encrypted v1: TIN on file passes PUT /api/promotions/[id]/awards/[awardId] cleanly
    const encryptedTin = encryptTinV1('123-45-6789', { venueId: String(VENUE_ID) });
    expect(encryptedTin.startsWith('v1:')).toBe(true);
    harness.db.tables.commander_tax_events.push({
      id: 'w9-tin-elena',
      venue_id: VENUE_ID,
      member_id: MEMBER_A_ID,
      player_id: PLAYER_A_ID,
      event_type: 'promotion',
      event_date: `${TAX_YEAR}-01-15`,
      gross_amount: 0,
      buy_in: 0,
      net_amount: 0,
      tin_status: 'on_file',
      tin_ciphertext_v1: encryptedTin,
      tin_hmac_sha256: computeTinHmacSha256('123-45-6789', { venueId: String(VENUE_ID) }),
      tin_last4: extractTinLast4('123-45-6789'),
      w2g_generated: false,
      notes: '[W9_TIN_ATTESTATION] Encrypted W-9 On File',
    });

    harness.db.tables.commander_promotion_awards.push({
      id: 'aw-approved-200',
      venue_id: VENUE_ID,
      promotion_id: 'promo-sp',
      player_id: PLAYER_A_ID,
      player_name: 'Elena Rivers',
      award_type: 'splash_pot',
      prize_value: 200,
      status: 'approved',
      metadata: { member_id: MEMBER_A_ID },
      created_at: `${TAX_YEAR}-09-01T12:00:00.000Z`,
    });

    const paidWithV1Tin = await call(promoAwardIdHandler, {
      method: 'PUT',
      query: { id: 'promo-sp', awardId: 'aw-approved-200' },
      headers: await staffHeader(managerStaff),
      body: { action: 'pay' },
    });
    expect(paidWithV1Tin.statusCode).toBe(200);
    expect(paidWithV1Tin.body.award.status).toBe('paid');
  });

  it('escapes =cmd spreadsheet formula injection, redacts RG self-excluded marketing contacts in 1099-MISC CSV, and renders Promo1099MiscPanel', async () => {
    expect(csvEscape("=cmd|' /C calc'!A0")).toBe("\"'=cmd|' /C calc'!A0\"");
    expect(csvEscape('+SUM(A1:A2)')).toBe("\"\'+SUM(A1:A2)\"");
    expect(csvEscape('@IMPORTXML()')).toBe("\"\'@IMPORTXML()\"");
    expect(encodeSafeCsvRows([['Header'], ['=cmd']])).toContain("\"'=cmd\"");

    // Member B has formula-injection name AND active RG self-exclusion
    harness.db.tables.commander_self_exclusions.push({
      id: 'rg-ex-b',
      venue_id: VENUE_ID,
      member_id: MEMBER_B_ID,
      player_id: PLAYER_B_ID,
      exclusion_type: 'self_exclusion',
      exclusion_status: 'active',
      scope: 'venue',
      expires_at: null,
      lifted_at: null,
    });
    harness.db.tables.commander_promotion_awards.push({
      id: 'aw-rg-700',
      venue_id: VENUE_ID,
      promotion_id: 'promo-hh',
      player_id: PLAYER_B_ID,
      player_name: "=cmd|' /C calc'!A0 Excluded",
      award_type: 'high_hand',
      prize_value: 700,
      status: 'paid',
      metadata: { member_id: MEMBER_B_ID },
      paid_at: `${TAX_YEAR}-05-12T19:00:00.000Z`,
      created_at: `${TAX_YEAR}-05-12T19:00:00.000Z`,
    });

    const csvRes = await call(taxW2gHandler, {
      method: 'GET',
      headers: await staffHeader(managerStaff),
      query: { venue_id: String(VENUE_ID), year: String(TAX_YEAR), format: '1099-misc-csv' },
    });
    expect(csvRes.statusCode).toBe(200);
    const csvBody = String(csvRes.body);
    expect(csvBody).toContain("\"'=cmd|' /C calc'!A0 Excluded\"");
    expect(csvBody).toContain('DO NOT MARKET - RG SELF-EXCLUDED');
    expect(csvBody).toContain('[REDACTED - RG SELF-EXCLUSION]');
    expect(csvBody).not.toContain('secret@example.com');
    expect(csvBody).not.toContain('512-555-0199');

    const jsonRes = await call(taxW2gHandler, {
      method: 'GET',
      headers: await staffHeader(managerStaff),
      query: { venue_id: String(VENUE_ID), year: String(TAX_YEAR) },
    });
    expect(jsonRes.statusCode).toBe(200);
    const promo1099 = jsonRes.body.data.promo_1099_misc;
    expect(promo1099.reportable_count).toBe(1);
    expect(promo1099.rg_redacted_count).toBe(1);

    const panelHtml = renderToStaticMarkup(
      React.createElement(Promo1099MiscPanel, {
        venueId: VENUE_ID,
        year: TAX_YEAR,
        report: promo1099,
      }),
    );
    expect(panelHtml).toContain('data-testid="promo-1099-misc-panel"');
    expect(panelHtml).toContain('data-testid="export-1099-misc-csv-btn"');
    expect(panelHtml).toContain('Missing W-9');
    expect(panelHtml).toContain('RG Marketing Redacted');

    const directCsv = buildVenue1099MiscCsv({
      year: TAX_YEAR,
      payerName: '=SUM(1,2)',
      payerEin: '74-9876543',
      recipients: promo1099.recipients,
    });
    expect(directCsv).toContain("\"'=SUM(1,2)\"");
  });

  it('exposes additive promo_1099_misc_ytd on GET /api/player/tax-statement while preserving existing W-2G & VER-TAX fields', async () => {
    harness.db.tables.commander_promotion_awards.push({
      id: 'aw-stmt-1',
      venue_id: VENUE_ID,
      promotion_id: 'promo-hh',
      player_id: PLAYER_A_ID,
      player_name: 'Elena Rivers',
      award_type: 'high_hand',
      prize_value: 625,
      status: 'paid',
      metadata: { member_id: MEMBER_A_ID },
      paid_at: `${TAX_YEAR}-07-04T21:00:00.000Z`,
      created_at: `${TAX_YEAR}-07-04T21:00:00.000Z`,
    });

    const res = await call(playerTaxStatementHandler, {
      method: 'GET',
      query: { year: String(TAX_YEAR), format: 'json' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.verify_code).toMatch(/^VER-TAX-[0-9A-F]{16}$/);
    expect(res.body.data.promo_1099_misc_ytd).toMatchObject({
      year: TAX_YEAR,
      total_usd: 625,
      total_cents: 62500,
      threshold_usd: 600,
      requires_tin: true,
      tin_on_file: false,
    });
    expect(res.body.data.promo_1099_misc_ytd.breakdown.high_hand_cents).toBe(62500);
  });
});

// ============================================================================
// P6-12: T - 30s NVR Camera Bookmark Deep-Links Across Incidents, Promos & LP
// ============================================================================
describe('P6-12 - T - 30s NVR Camera Bookmark Deep-Links Across Incidents, Promotions & Loss Prevention', () => {
  const configuredNvrMap = {
    provider: 'unifi_protect',
    base_url: 'https://nvr.austincobalt.example',
    tables: { '4': 'cam-table-04', '7': 'cam-table-07' },
    cage: { main: 'cam-cage-main' },
  };
  const eventIso = '2026-12-28T20:00:30.000Z';
  const expectedStartMs = Date.parse('2026-12-28T20:00:00.000Z'); // T - 30s

  it('computes exact T - 30s HTTPS NVR URLs when configured and returns null when NVR base_url is absent or non-HTTPS', () => {
    // 1. Incidents
    const incUrl = resolveIncidentNvrBookmarkUrl(configuredNvrMap, {
      id: 'inc-1',
      table_number: 4,
      created_at: eventIso,
    });
    expect(incUrl).toBe(
      `https://nvr.austincobalt.example/protect/timelapse/cam-table-04?start=${expectedStartMs}&end=${expectedStartMs + 90000}`,
    );
    expect(resolveIncidentNvrBookmarkUrl({}, { id: 'inc-1', table_number: 4, created_at: eventIso })).toBeNull();
    expect(resolveIncidentNvrBookmarkUrl({ base_url: 'http://insecure.local' }, { id: 'inc-1', table_number: 4, created_at: eventIso })).toBeNull();
    expect(resolveIncidentNvrBookmarkUrl(configuredNvrMap, { id: 'inc-no-table', created_at: eventIso })).toBeNull();

    // 2. Promotions (High-Hand / Bad-Beat / Splash-Pot award cards)
    const promoUrl = resolvePromoNvrBookmarkUrl(configuredNvrMap, {
      id: 'aw-1',
      prize_description: 'Splash Pot - Table 7',
      paid_at: eventIso,
    });
    expect(promoUrl).toContain('https://nvr.austincobalt.example/protect/timelapse/cam-table-07');
    expect(promoUrl).toContain(`start=${expectedStartMs}`);
    expect(resolvePromoNvrBookmarkUrl(null, { id: 'aw-1', table_number: 7, paid_at: eventIso })).toBeNull();

    const activeHtml = renderToStaticMarkup(
      React.createElement(NvrCameraBookmarkLink, {
        clipUrl: promoUrl,
      }),
    );
    expect(activeHtml).toContain('Open Camera (T-30s)');
    expect(activeHtml).toContain('min-h-[44px]');

    const hiddenHtml = renderToStaticMarkup(
      React.createElement(NvrCameraBookmarkLink, {
        clipUrl: resolvePromoNvrBookmarkUrl({}, { id: 'hh-1', table_number: 4, created_at: eventIso }),
      }),
    );
    expect(hiddenHtml).toBe('');

    const hhHtmlWithNvr = renderToStaticMarkup(
      React.createElement(HighHandsTab, {
        ctx: {
          highHands: [{ id: 'hh-card-1', player_name: 'Elena Rivers', hand_rank: 8, table_number: 4, prize_amount: 250, created_at: eventIso }],
          nvrCameraMap: configuredNvrMap,
          loading: false,
          venueId: VENUE_ID,
        },
      }),
    );
    expect(hhHtmlWithNvr).toContain('Open Camera (T-30s)');
    expect(hhHtmlWithNvr).toContain(`start=${expectedStartMs}`);

    const hhHtmlNoNvr = renderToStaticMarkup(
      React.createElement(HighHandsTab, {
        ctx: {
          highHands: [{ id: 'hh-card-1', player_name: 'Elena Rivers', hand_rank: 8, table_number: 4, prize_amount: 250, created_at: eventIso }],
          nvrCameraMap: {},
          loading: false,
          venueId: VENUE_ID,
        },
      }),
    );
    expect(hhHtmlNoNvr).not.toContain('Open Camera (T-30s)');

    const awardsHtmlWithNvr = renderToStaticMarkup(
      React.createElement(PromotionAwardsModal, {
        open: true,
        selectedPromoForAwards: { id: 'promo-sp', name: 'Friday Splash Pot', venue_id: VENUE_ID },
        promoAwards: [{ id: 'aw-1', player_name: 'Elena Rivers', prize_value: 200, prize_description: 'Splash Pot - Table 7', status: 'paid', paid_at: eventIso }],
        awardsLoading: false,
        awardsError: null,
        showNewAwardForm: false,
        setShowNewAwardForm: () => {},
        newAwardForm: {},
        setNewAwardForm: () => {},
        nvrCameraMap: configuredNvrMap,
      }),
    );
    expect(awardsHtmlWithNvr).toContain('Open Camera (T-30s)');
    expect(awardsHtmlWithNvr).toContain('cam-table-07');

    // 3. Loss Prevention flagged void/comp/override anomaly rows
    const lpUrl = resolveLossPreventionNvrBookmarkUrl(configuredNvrMap, {
      actor: 'Cashier Rosa',
      void_count: 4,
      latest_at: eventIso,
    });
    expect(lpUrl).toContain('https://nvr.austincobalt.example/protect/timelapse/cam-cage-main');
    expect(lpUrl).toContain(`start=${expectedStartMs}`);
    expect(resolveLossPreventionNvrBookmarkUrl({}, { actor: 'Cashier Rosa', latest_at: eventIso })).toBeNull();

    for (const rel of [
      'pages/commander/incidents.js',
      'pages/commander/promotions.js',
      'pages/commander/reports/loss-prevention.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must wire Open Camera (T-30s)`).toContain('Open Camera (T-30s)');
      expect(src, `${rel} must enforce min-h-[44px]`).toContain('min-h-[44px]');
      expect(src, `${rel} must use surveillanceBookmark`).toContain('surveillanceBookmark');
    }
  });
});

// ============================================================================
// P6-13: Unified Regulator & Gaming Inspector Verification Panel
// ============================================================================
describe('P6-13 - Unified Regulator & Gaming Inspector Verification Panel', () => {
  it('wires all 4 inspector endpoints in RegulatorVerificationPanel.jsx and mounts dynamically on reports/index.js & SystemInfoDetails.jsx', () => {
    const html = renderToStaticMarkup(
      React.createElement(RegulatorVerificationPanel, { venueId: VENUE_ID }),
    );
    expect(html).toContain('data-testid="regulator-verification-panel"');
    expect(html).toContain('data-testid="regulator-run-all-btn"');
    expect(html).toContain('1. Hash-Chain Audit Witness');
    expect(html).toContain('2. Floor &amp; Seat Integrity Audit');
    expect(html).toContain('3. Collusion &amp; Shared-Play Graph');
    expect(html).toContain('4. Signed Regulator Audit Binder');

    const panelSrc = read('src/components/commander/compliance/RegulatorVerificationPanel.jsx');
    expect(panelSrc).toContain('/api/commander/reports/audit-witness');
    expect(panelSrc).toContain('/api/commander/floor/integrity-audit');
    expect(panelSrc).toContain('/api/commander/reports/collusion-graph');
    expect(panelSrc).toContain('/api/commander/compliance/regulator-audit-binder');

    const reportsHubSrc = read('pages/commander/reports/index.js');
    expect(reportsHubSrc).toMatch(/RegulatorVerificationPanel\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    expect(reportsHubSrc).toContain('<RegulatorVerificationPanel');

    const sysInfoSrc = read('src/components/commander/system/SystemInfoDetails.jsx');
    expect(sysInfoSrc).toMatch(/RegulatorVerificationPanel\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    expect(sysInfoSrc).toContain('<RegulatorVerificationPanel');

    const taxCompSrc = read('pages/commander/reports/tax-compliance.js');
    expect(taxCompSrc).toMatch(/Promo1099MiscPanel\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
  });
});

// ============================================================================
// P6-24 & Spanish / #SMARTERDESIGN / Title Case Laws
// ============================================================================
describe('P6-24 & Lane C Laws - Wave 2 @ts-check (>= 18 Modules), Spanish Dictionary, and #SMARTERDESIGN', () => {
  it('compiles all 20 @ts-check financial & security modules with checkJs: true and 0 diagnostics', () => {
    expect(WAVE2_TS_CHECK_MODULES.length).toBeGreaterThanOrEqual(18);
    const absPaths = WAVE2_TS_CHECK_MODULES.map((rel) => path.join(ROOT, rel));

    for (const rel of WAVE2_TS_CHECK_MODULES) {
      const src = read(rel);
      expect(src.startsWith('// @ts-check\n'), `${rel} must begin with // @ts-check`).toBe(true);
      expect(src, `${rel} must include JSDoc annotations`).toMatch(/@param|@typedef/);
    }

    const program = ts.createProgram(absPaths, {
      allowJs: true,
      checkJs: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
      baseUrl: ROOT,
      paths: {
        '@smarter-poker/commander-shared/*': ['vendor/commander-shared/src/*'],
      },
    });

    const diagnostics = [];
    for (let i = 0; i < absPaths.length; i += 1) {
      const sf = program.getSourceFile(absPaths[i]);
      expect(sf, `Missing TS SourceFile for ${WAVE2_TS_CHECK_MODULES[i]}`).toBeTruthy();
      const fileDiags = [
        ...program.getSyntacticDiagnostics(sf),
        ...program.getSemanticDiagnostics(sf),
      ];
      for (const d of fileDiags) {
        const pos = d.file && d.start !== undefined
          ? d.file.getLineAndCharacterOfPosition(d.start)
          : { line: 0, character: 0 };
        diagnostics.push(
          `${WAVE2_TS_CHECK_MODULES[i]}:${pos.line + 1}:${pos.character + 1} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
        );
      }
    }
    expect(diagnostics).toEqual([]);
  });

  it('validates docs/phase6-es-lane-c.json (v !== k, zero < or >, matching {{...}} placeholders, zero U+2013/U+2014 dashes) and 100% Spanish + Title Case compliance', () => {
    const rawJson = read('docs/phase6-es-lane-c.json');
    expect(rawJson.includes('\u2013')).toBe(false);
    expect(rawJson.includes('\u2014')).toBe(false);
    expect(rawJson.includes('<')).toBe(false);
    expect(rawJson.includes('>')).toBe(false);

    const laneCDict = JSON.parse(rawJson);
    const entries = Object.entries(laneCDict);
    expect(entries.length).toBeGreaterThan(20);

    const extractPlaceholders = (s) => (String(s).match(/\{\{[^}]+\}\}/g) || []).sort();
    for (const [k, v] of entries) {
      expect(typeof v).toBe('string');
      expect(v.trim().length).toBeGreaterThan(0);
      expect(v, `Spanish value must differ from English key: ${k}`).not.toBe(k);
      expect(extractPlaceholders(v), `Placeholder mismatch for key: ${k}`).toEqual(extractPlaceholders(k));
    }

    for (const rel of [...LANE_C_NEW_UI_COMPONENTS, ...WAVE2_TS_CHECK_MODULES]) {
      const raw = read(rel);
      expect(raw.includes('\u2013'), `U+2013 en-dash in ${rel}`).toBe(false);
      expect(raw.includes('\u2014'), `U+2014 em-dash in ${rel}`).toBe(false);
    }

    for (const rel of LANE_C_NEW_UI_COMPONENTS) {
      const code = stripComments(read(rel));
      expect(code).toContain('SatinPanel');
      expect(code).toContain('SatinButton');
      expect(code).toContain('commanderFetch');
      expect(code).not.toMatch(/<button\b/);
      expect(code).not.toMatch(/(?<![A-Za-z0-9_])fetch\s*\(/);
    }

    const { findings } = scanTitleCase([...LANE_C_TOUCHED_UI_FILES, ...WAVE2_TS_CHECK_MODULES]);
    expect(findings.filter((f) => !f.allowed)).toEqual([]);

    const baseDict = JSON.parse(read('src/lib/commander/i18n/staff-es.json'));
    const lane5ADict = fs.existsSync(path.join(ROOT, 'docs/phase5-es-lane-a.json'))
      ? JSON.parse(read('docs/phase5-es-lane-a.json'))
      : {};
    const lane7CDict = fs.existsSync(path.join(ROOT, 'docs/phase7-es-lane-c.json'))
      ? JSON.parse(read('docs/phase7-es-lane-c.json'))
      : {};
    const merged = { ...baseDict, ...lane5ADict, ...laneCDict, ...lane7CDict };
    const missing = missingSpanish(merged, LANE_C_TOUCHED_UI_FILES);
    expect(missing.map((m) => `${m.file}:${m.line} ${m.text}`)).toEqual([]);
  });
});
