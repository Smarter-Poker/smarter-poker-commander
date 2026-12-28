/**
 * PERMANENT REGRESSION & TYPE-SAFETY LAW SUITE - Phase 5 Lane A (2026-12-27)
 *
 * Covers P5-01, P5-02, P5-03, P5-06, P5-10, and P5-13 end-to-end:
 *  - P5-01: Cashier Financial Holds Full Write, Offset & Dual-Custody Waive Console
 *           (`FinancialHoldsConsolePanel.jsx`, `/api/cashier/financial-holds`,
 *            `CageComplianceDrawer.jsx`, `pages/commander/reports/loss-prevention.js`, `practiceRoom.js`)
 *  - P5-02: Logical Venue Configuration Snapshots & Dual-Custody Restore UI
 *           (`VenueSnapshotsPanel.jsx`, `/api/admin/venue-snapshots`,
 *            `SystemInfoDetails.jsx`, `SettingsMorePanel.jsx`)
 *  - P5-03: Owner 30-Day Certificate & OAuth Credential Expiry Radar
 *           (`CredentialExpiryRadarCard.jsx`, `/api/internal/credential-expiry-watch`,
 *            owner-only mount in `SystemInfoDetails.jsx`, zero secret leakage)
 *  - P5-06: Stripe Terminal Physical Tap-to-Pay Cage Reader Flow
 *           (`StripeTerminalTapModal.jsx`, `/api/cashier/terminal-intent`,
 *            clean `503 STRIPE_TERMINAL_NOT_CONFIGURED` setup banner, lazy mount in `CashierToolsPanel.jsx`)
 *  - P5-10: Close-Day Pre-Flight Readiness & Auto-Snapshot Guardrail
 *           (`CloseDayPreflightCard.jsx`, `pages/commander/close-day.js`)
 *  - P5-13: Compile-Time `@ts-check` Type Safety Gate across all 8 core financial & compliance modules
 *           via TypeScript Compiler API (`0` syntactic & `0` semantic diagnostics)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

globalThis.React = React;

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: financialHoldsHandler } = await import('../../pages/api/cashier/financial-holds.js');
const { default: venueSnapshotsHandler } = await import('../../pages/api/admin/venue-snapshots.js');
const {
  default: credentialExpiryHandler,
  WATCHED_SECRET_ENV_NAMES,
} = await import('../../pages/api/internal/credential-expiry-watch.js');
const {
  default: terminalIntentHandler,
  __setStripeTerminalClientForTests,
} = await import('../../pages/api/cashier/terminal-intent.js');

const {
  isSarAuthorizedStaff,
  computeSarFilingDeadline,
  screenPayeeAgainstOfacWatchlist,
} = await import('../../src/lib/commander/fincenSarAndOfac.js');
const {
  readCashierIdempotencyKey,
  classifyCashTxType,
} = await import('../../src/lib/commander/cashier/cashierComplianceAndRatholeGates.js');
const {
  validateStakingSplitSubmission,
  computeTournamentStakingPayoutSplit,
} = await import('../../src/lib/commander/tournamentStakingSplit.js');
const {
  planTableChipRace,
  planTournamentColorUpWorksheet,
} = await import('../../src/lib/commander/tdaChipRacePlanner.js');
const {
  normalizeDaysOfWeek,
  sanitizeYieldPricingRules,
  resolveEffectiveSeatRateAndComps,
} = await import('../../src/lib/commander/yieldPricingEngine.js');
const {
  extractRequestedBuyinCents,
} = await import('../../src/lib/commander/ratholeSessionBridge.js');
const {
  createLanRelayJournal,
  appendSignedLanEvent,
  exportSignedLanBatch,
  verifyAndOrderLanBatch,
} = await import('../../src/lib/commander/lanContingencyRelay.js');
const {
  IRS_PUB1220_RECORD_LEN,
  generateIrsFireW2gBatch,
} = await import('../../src/lib/commander/irsFireGenerator.js');
const { createPracticeRoom } = await import('../../src/lib/commander/practiceRoom.js');
const { SATIN_DIALOG_IDS } = await import('../../src/components/commander/shared/staffRouteRegistry.js');
const { scan: scanTitleCase } = await import('../../scripts/title-case-scan.mjs');
const { missingSpanish } = await import('../../scripts/staff-spanish-coverage.mjs');

const { default: FinancialHoldsConsolePanel } = await import('../../src/components/commander/cashier/FinancialHoldsConsolePanel.jsx');
const { default: VenueSnapshotsPanel } = await import('../../src/components/commander/system/VenueSnapshotsPanel.jsx');
const { default: CredentialExpiryRadarCard } = await import('../../src/components/commander/system/CredentialExpiryRadarCard.jsx');
const { default: StripeTerminalTapModal } = await import('../../src/components/commander/cashier/StripeTerminalTapModal.jsx');
const { default: CloseDayPreflightCard } = await import('../../src/components/commander/ops/CloseDayPreflightCard.jsx');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const TS_CHECK_MODULES = [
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
  'src/lib/commander/cashier/cashierSplitTender.js',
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

const PHASE5_UI_COMPONENTS = [
  'src/components/commander/cashier/FinancialHoldsConsolePanel.jsx',
  'src/components/commander/system/VenueSnapshotsPanel.jsx',
  'src/components/commander/system/CredentialExpiryRadarCard.jsx',
  'src/components/commander/cashier/StripeTerminalTapModal.jsx',
  'src/components/commander/ops/CloseDayPreflightCard.jsx',
];

const PHASE5_TOUCHED_FILES = [
  ...PHASE5_UI_COMPONENTS,
  'src/components/commander/cashier/CageComplianceDrawer.jsx',
  'src/components/commander/cashier/CashierToolsPanel.jsx',
  'src/components/commander/system/SystemInfoDetails.jsx',
  'src/components/commander/settings/SettingsMorePanel.jsx',
  'pages/commander/reports/loss-prevention.js',
  'pages/commander/close-day.js',
];

const APPROVED_COBALT_HEXES = new Set([
  '#040D18',
  '#0D192E',
  '#102238',
  '#1E3A5F',
  '#0C55C0',
  '#1054AE',
  '#BDD0E2',
  '#F2F7FF',
  '#EF4444',
]);

const VENUE_A = 5101;
const STAFF_OWNER_ID = '11111111-aaaa-4111-8111-555555555501';
const STAFF_MANAGER_ID = '22222222-bbbb-4222-8222-555555555502';
const STAFF_MANAGER2_ID = '22222222-bbbb-4222-8222-555555555509';
const STAFF_ADMIN_ID = '77777777-aaaa-4777-8777-555555555507';
const STAFF_CASHIER_ID = '33333333-cccc-4333-8333-555555555503';
const STAFF_FLOOR_ID = '44444444-dddd-4444-8444-555555555504';
const MEMBER_1_ID = 'aaaaaaaa-1111-4111-8111-555555555511';
const USER_1_ID = '99999999-1111-4111-8111-555555555591';

const ownerStaff = staffRow(STAFF_OWNER_ID, VENUE_A, 'owner', { display_name: 'Owner Alpha' });
const managerStaff = staffRow(STAFF_MANAGER_ID, VENUE_A, 'manager', { display_name: 'Manager Beta' });
const secondManagerStaff = staffRow(STAFF_MANAGER2_ID, VENUE_A, 'manager', { display_name: 'Manager CoSign' });
const adminStaff = staffRow(STAFF_ADMIN_ID, VENUE_A, 'admin', { display_name: 'Admin Zeta' });
const cashierStaff = staffRow(STAFF_CASHIER_ID, VENUE_A, 'cashier', { display_name: 'Cashier Gamma' });
const floorStaff = staffRow(STAFF_FLOOR_ID, VENUE_A, 'floor', { display_name: 'Floor Delta' });

beforeEach(() => {
  __setStripeTerminalClientForTests(null);
  harness.reset({
    poker_venues: [
      {
        id: VENUE_A,
        name: 'Austin Royal Card Club',
        city: 'Austin',
        state: 'TX',
        timezone: 'America/Chicago',
        is_active: true,
        is_suppressed: false,
      },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        room_open: true,
        time_billing_rate: 14,
        auto_comp_rate: 1.5,
        desk_customization: {
          tc_config: {
            dual_custody_threshold: 500,
          },
        },
      },
    ],
    commander_staff: [
      ownerStaff,
      managerStaff,
      secondManagerStaff,
      adminStaff,
      cashierStaff,
      floorStaff,
    ],
    commander_members: [
      {
        id: MEMBER_1_ID,
        venue_id: VENUE_A,
        user_id: USER_1_ID,
        first_name: 'Elena',
        last_name: 'Rivers',
        member_number: 'ARC-101',
        payment_hold: false,
        payment_hold_reason: null,
      },
    ],
    commander_financial_holds: [],
    commander_venue_snapshots: [],
    commander_tables: [
      { id: 'tbl-1', venue_id: VENUE_A, table_number: 1, max_seats: 9, status: 'available' },
    ],
    commander_games: [],
    commander_membership_plans: [
      {
        id: 'bbbbbbbb-1111-4111-8111-bbbbbbbbbbb1',
        venue_id: VENUE_A,
        tier: 'gold',
        name: 'Gold Monthly',
        price_monthly: 79,
        sort_order: 1,
        is_active: true,
      },
    ],
    commander_promotions: [],
    commander_accounting_connections: [
      {
        venue_id: VENUE_A,
        provider: 'quickbooks',
        org_name: 'Austin Royal Books LLC',
        connected_at: '2026-12-01T00:00:00.000Z',
        disconnected_at: null,
        token_expires_at: new Date(Date.now() + 12 * 86_400_000).toISOString(),
      },
    ],
    commander_audit_logs: [],
  });

  harness.db.rpcHandlers.fn_verify_staff_pin = ({ p_venue_id, p_pin }) => {
    if (String(p_venue_id) !== String(VENUE_A)) return { data: null, error: null };
    if (p_pin === '2222') return { data: STAFF_MANAGER_ID, error: null };
    if (p_pin === '8899') return { data: STAFF_MANAGER2_ID, error: null };
    if (p_pin === '9999') return { data: STAFF_OWNER_ID, error: null };
    return { data: null, error: null };
  };
});

afterEach(() => {
  __setStripeTerminalClientForTests(null);
});

// ============================================================================
// P5-13: Compile-Time `@ts-check` Type Safety Gate on 8 Core Financial Modules
// ============================================================================
describe('P5-13 - Compile-Time @ts-check Type Safety Gate on Core Financial & Compliance Modules', () => {
  it('prepends // @ts-check and JSDoc annotations on all 8 modules and produces 0 syntactic or semantic TypeScript diagnostics', () => {
    const absPaths = TS_CHECK_MODULES.map((rel) => path.join(ROOT, rel));

    for (const rel of TS_CHECK_MODULES) {
      const src = read(rel);
      expect(src.startsWith('// @ts-check\n'), `${rel} must begin with // @ts-check`).toBe(true);
      expect(src, `${rel} must include JSDoc @param/@typedef annotations`).toMatch(/@param|@typedef/);
    }

    expect(TS_CHECK_MODULES.length).toBeGreaterThanOrEqual(18);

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

    const formattedDiagnostics = [];
    for (let i = 0; i < absPaths.length; i += 1) {
      const abs = absPaths[i];
      const rel = TS_CHECK_MODULES[i];
      const sourceFile = program.getSourceFile(abs);
      expect(sourceFile, `Missing TS SourceFile for ${rel}`).toBeTruthy();
      const fileDiags = [
        ...program.getSyntacticDiagnostics(sourceFile),
        ...program.getSemanticDiagnostics(sourceFile),
      ];
      for (const d of fileDiags) {
        const pos = d.file && d.start !== undefined
          ? d.file.getLineAndCharacterOfPosition(d.start)
          : { line: 0, character: 0 };
        formattedDiagnostics.push(
          `${rel}:${pos.line + 1}:${pos.character + 1} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`
        );
      }
    }

    expect(formattedDiagnostics).toEqual([]);
  });

  it('preserves exact runtime financial & compliance invariants across all 8 @ts-check modules', () => {
    // 1. fincenSarAndOfac.js
    expect(isSarAuthorizedStaff({ role: 'owner', is_active: true })).toBe(true);
    expect(isSarAuthorizedStaff({ role: 'cashier', is_active: true })).toBe(false);
    const sarDeadline = computeSarFilingDeadline('2026-12-01T00:00:00.000Z', {
      now: '2026-12-28T00:00:00.000Z',
      status: 'investigating',
    });
    expect(sarDeadline.due_soon).toBe(true);
    expect(sarDeadline.urgency).toBe('due_soon');
    const ofacHit = screenPayeeAgainstOfacWatchlist({
      fullName: 'Viktor Anatolyevich Bout',
      amountCents: 1_500_000,
    });
    expect(ofacHit.blocked).toBe(true);

    // 2. cashierComplianceAndRatholeGates.js
    expect(readCashierIdempotencyKey({ headers: { 'x-idempotency-key': 'idem_12345678' } })).toBe('idem_12345678');
    expect(classifyCashTxType({ type: 'cash_out', notes: '[PROMO PAYOUT] High Hand' })).toBe('promo_payout');

    // 3. tournamentStakingSplit.js
    const validSplit = validateStakingSplitSubmission({
      incomingSplit: { share_bps: 4000, markup: 1.15, backer_name: 'Lone Star Fund', backer_tin_last4: '4321' },
    });
    expect(validSplit.valid).toBe(true);
    const payoutSplit = computeTournamentStakingPayoutSplit({
      grossPayoutCents: 1_000_001,
      totalBuyinCents: 100_000,
      seller: { name: 'Elena Rivers', tin_last4: '9876' },
      splits: [{ id: 'sp-1', backer_name: 'Backer A', share_bps: 3333, status: 'active' }],
    });
    expect(payoutSplit.penny_exact_conserved).toBe(true);
    expect(payoutSplit.allocations.reduce((s, a) => s + a.gross_share_cents, 0)).toBe(1_000_001);

    // 4. tdaChipRacePlanner.js
    const race = planTableChipRace({
      tableNumber: 3,
      retiringDenom: 25,
      replacementDenom: 100,
      seats: [
        { seat_number: 1, player_name: 'P1', retiring_chips: 3, non_retiring_value: 0 },
        { seat_number: 2, player_name: 'P2', retiring_chips: 1, non_retiring_value: 0 },
      ],
    });
    expect(race.accounting_identity_valid).toBe(true);
    // Elimination protection ensures P2 (who had 1x25 and zero non-retiring chips) cannot be raced out
    expect(race.seats.every((s) => s.value_after_color_up > 0)).toBe(true);
    const ws = planTournamentColorUpWorksheet({
      tables: [{ table_number: 1, seats: [{ seat_number: 1, retiring_chips: 5, non_retiring_value: 500 }] }],
      retiringDenom: 25,
      replacementDenom: 100,
    });
    expect(ws.totals.accounting_identity_valid).toBe(true);

    // 5. yieldPricingEngine.js
    expect(normalizeDaysOfWeek(null, 0b0000101)).toEqual([0, 2]);
    const sanitizedRules = sanitizeYieldPricingRules([
      { name: 'Morning Starter', start_hour: 0, end_hour: 24, seat_fee_discount_pct: 25, early_bird_free_seats: 2, comp_multiplier: 2 },
    ]);
    expect(sanitizedRules.ok).toBe(true);
    if (sanitizedRules.ok) {
      const rate = resolveEffectiveSeatRateAndComps({
        baseHourlyRate: 12,
        baseCompRate: 1,
        seatedOrderIndex: 0,
        occupancyPct: 20,
        rules: sanitizedRules.rules,
      });
      expect(rate.is_yield_active).toBe(true);
      expect(rate.early_bird_applied).toBe(true);
      expect(rate.effective_hourly_rate).toBe(0);
    }

    // 6. ratholeSessionBridge.js
    expect(extractRequestedBuyinCents({ buyin_amount: 350 })).toBe(35000);
    expect(extractRequestedBuyinCents({ requested_buyin_cents: 25000 })).toBe(25000);

    // 7. lanContingencyRelay.js
    const journal = createLanRelayJournal({
      venueId: VENUE_A,
      signingSecret: 'phase5-lan-secret',
    });
    appendSignedLanEvent(journal, { event_type: 'seat_occupy', payload: { table_number: 1, seat_number: 2, player_name: 'A' } }, 'phase5-lan-secret');
    appendSignedLanEvent(journal, { event_type: 'seat_occupy', payload: { table_number: 1, seat_number: 2, player_name: 'B' } }, 'phase5-lan-secret');
    const verifiedBatch = verifyAndOrderLanBatch(exportSignedLanBatch(journal, 'phase5-lan-secret'), 'phase5-lan-secret');
    expect(verifiedBatch.valid).toBe(true);
    expect(verifiedBatch.quarantined_conflicts).toHaveLength(1);

    // 8. irsFireGenerator.js
    const fire = generateIrsFireW2gBatch({
      taxYear: 2026,
      payer: { name: 'Austin Royal Card Club', ein: '741234567', address: '100 Main St', city: 'Austin', state: 'TX', zip: '78701' },
      events: [{ id: 'ev-1', player_name: 'Elena Rivers', gross_amount: 12000, buy_in: 500, event_type: 'tournament_win', event_date: '20261220' }],
    });
    expect(fire.lines).toHaveLength(5);
    expect(fire.lines.every((l) => l.length === IRS_PUB1220_RECORD_LEN)).toBe(true);
  });
});

// ============================================================================
// P5-01: Cashier Financial Holds Full Write, Offset & Dual-Custody Waive Console
// ============================================================================
describe('P5-01 - Cashier Financial Holds Full Write, Offset & Dual-Custody Waive Console', () => {
  it('creates active holds, flags commander_members.payment_hold, refuses unilateral waive, and enforces two-person dual custody on waived_dual_custody', async () => {
    // 1. Place new nsf_return hold ($750.00)
    const createRes = await call(financialHoldsHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: {
        venue_id: VENUE_A,
        hold_type: 'nsf_return',
        member_id: MEMBER_1_ID,
        amount: 750,
        amount_cents: 75000,
        source_ref: 'ACH-RET-9901',
        reason: 'Elena Rivers: Returned ACH Transfer',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const holdId = 'cccccccc-1111-4111-8111-ccccccccccc1';
    harness.db.tables.commander_financial_holds[0].id = holdId;
    expect(harness.db.tables.commander_members[0].payment_hold).toBe(true);

    // 2. Unilateral waive without second supervisor PIN MUST be refused (403)
    const waiveRefused = await call(financialHoldsHandler, {
      method: 'PATCH',
      headers: await staffHeader(managerStaff),
      body: {
        venue_id: VENUE_A,
        hold_id: holdId,
        status: 'waived_dual_custody',
        resolution_notes: 'Attempting Unilateral Self-Waive',
      },
    });
    expect(waiveRefused.statusCode).toBe(403);
    expect(waiveRefused.body.code).toBe('MANAGER_APPROVAL_REQUIRED');

    // 3. Same manager entering their own PIN ('2222' === STAFF_MANAGER_ID) MUST ALSO be refused (403)
    const selfPinRefused = await call(financialHoldsHandler, {
      method: 'PATCH',
      headers: await staffHeader(managerStaff),
      body: {
        venue_id: VENUE_A,
        hold_id: holdId,
        status: 'waived_dual_custody',
        resolution_notes: 'Attempting Self-PIN Co-Sign',
        approver_pin: '2222',
      },
    });
    expect(selfPinRefused.statusCode).toBe(403);

    // 4. Second distinct manager PIN ('8899' === STAFF_MANAGER2_ID) succeeds and clears member payment_hold
    const waiveApproved = await call(financialHoldsHandler, {
      method: 'PATCH',
      headers: await staffHeader(managerStaff),
      body: {
        venue_id: VENUE_A,
        hold_id: holdId,
        status: 'waived_dual_custody',
        resolution_notes: 'Bank Error Letter Verified By Second Manager',
        approver_pin: '8899',
      },
    });
    expect(waiveApproved.statusCode).toBe(200);
    expect(waiveApproved.body.data.hold.status).toBe('waived_dual_custody');
    expect(waiveApproved.body.data.hold.dual_custody_staff_id).toBe(STAFF_MANAGER2_ID);
    expect(waiveApproved.body.data.member_payment_hold_cleared).toBe(true);
    expect(harness.db.tables.commander_members[0].payment_hold).toBe(false);
  });

  it('renders FinancialHoldsConsolePanel, supports practiceRoom holds round-trip, and mounts via next/dynamic({ ssr: false }) in CageComplianceDrawer and loss-prevention.js', () => {
    const html = renderToStaticMarkup(
      React.createElement(FinancialHoldsConsolePanel, { venueId: VENUE_A })
    );
    expect(html).toContain('data-testid="financial-holds-console-panel"');
    expect(html).toContain('Place Financial Hold');

    const drawerSrc = read('src/components/commander/cashier/CageComplianceDrawer.jsx');
    expect(drawerSrc).toMatch(/FinancialHoldsConsolePanel\s*=\s*dynamic\(\s*\(\)\s*=>\s*import\(['"]\.\/FinancialHoldsConsolePanel['"]\)\s*,\s*\{\s*ssr:\s*false\s*\}/);

    const lpSrc = read('pages/commander/reports/loss-prevention.js');
    expect(lpSrc).toMatch(/FinancialHoldsConsolePanel\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);

    const practice = createPracticeRoom();
    const created = practice.answer({
      method: 'POST',
      path: 'cashier/financial-holds',
      body: { hold_type: 'chargeback', amount_cents: 15000, reason: 'Practice Chargeback' },
    });
    expect(created.status).toBe(201);
    const listed = practice.answer({ method: 'GET', path: 'cashier/financial-holds', query: { status: 'active' } });
    expect(listed.body.data.active_count).toBe(1);
    const settled = practice.answer({
      method: 'PATCH',
      path: 'cashier/financial-holds',
      body: { hold_id: created.body.data.hold.id, status: 'offset_at_cage', resolution_notes: 'Offset' },
    });
    expect(settled.status).toBe(200);
    expect(settled.body.data.remaining_active_holds).toBe(0);
  });
});

// ============================================================================
// P5-02: Logical Venue Configuration Snapshots & Dual-Custody Restore UI
// ============================================================================
describe('P5-02 - Logical Venue Configuration Snapshots & Dual-Custody Restore UI', () => {
  it('captures SHA-256 verified venue snapshots for owner/admin and enforces two-person dual custody + digest integrity on restore', async () => {
    // Manager (non-owner/admin) is denied (403)
    const managerDenied = await call(venueSnapshotsHandler, {
      method: 'GET',
      headers: await staffHeader(managerStaff),
      query: { venue_id: String(VENUE_A) },
    });
    expect(managerDenied.statusCode).toBe(403);

    // Admin captures logical snapshot
    const capRes = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: { venue_id: VENUE_A, action: 'capture', label: 'Pre-Tournament Series Config' },
    });
    expect(capRes.statusCode).toBe(201);
    const snap = capRes.body.data.snapshot;
    expect(snap.payload_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(snap.row_counts).toMatchObject({
      venue_settings: 1,
      tables: 1,
      membership_plans: 1,
    });

    // Mutate live venue setting, then attempt restore WITHOUT dual custody -> 403
    harness.db.tables.commander_venue_settings[0].time_billing_rate = 99;
    const restoreRefused = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: { venue_id: VENUE_A, action: 'restore', snapshot_id: snap.id },
    });
    expect(restoreRefused.statusCode).toBe(403);

    // Restore WITH second distinct supervisor PIN ('9999' === Owner Alpha) -> 200 & settings restored
    const restoreOk = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: {
        venue_id: VENUE_A,
        action: 'restore',
        snapshot_id: snap.id,
        approver_pin: '9999',
      },
    });
    expect(restoreOk.statusCode).toBe(200);
    expect(restoreOk.body.data.restored).toBe(true);
    expect(harness.db.tables.commander_venue_settings[0].time_billing_rate).toBe(14);
  });

  it('renders read-only notice for lower roles, active controls for owner/admin, and mounts dynamically in SystemInfoDetails.jsx & SettingsMorePanel.jsx', () => {
    const readOnlyHtml = renderToStaticMarkup(
      React.createElement(VenueSnapshotsPanel, { venueId: VENUE_A, staffRole: 'manager' })
    );
    expect(readOnlyHtml).toContain('data-testid="venue-snapshots-readonly-notice"');
    expect(readOnlyHtml).not.toContain('venue-snapshots-capture-btn');

    const ownerHtml = renderToStaticMarkup(
      React.createElement(VenueSnapshotsPanel, { venueId: VENUE_A, staffRole: 'owner' })
    );
    expect(ownerHtml).toContain('data-testid="venue-snapshots-panel"');
    expect(ownerHtml).toContain('Capture Configuration Snapshot');

    expect(SATIN_DIALOG_IDS['venue-snapshot-restore-dual-custody']).toBe(
      'src/components/commander/system/VenueSnapshotsPanel.jsx'
    );

    const sysSrc = read('src/components/commander/system/SystemInfoDetails.jsx');
    expect(sysSrc).toMatch(/VenueSnapshotsPanel\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    const settingsMoreSrc = read('src/components/commander/settings/SettingsMorePanel.jsx');
    expect(settingsMoreSrc).toMatch(/VenueSnapshotsPanel\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
  });
});

// ============================================================================
// P5-03: Owner 30-Day Certificate & OAuth Credential Expiry Radar
// ============================================================================
describe('P5-03 - Owner 30-Day Certificate & OAuth Credential Expiry Radar', () => {
  it('enforces strict owner-only access on /api/internal/credential-expiry-watch, flags <=30d OAuth tokens, and never leaks secret values', async () => {
    const prevSecret = process.env.STRIPE_SECRET_KEY;
    process.env.STRIPE_SECRET_KEY = 'sk_test_SUPER_SECRET_NEVER_ECHO_998877';

    try {
      // Non-owner manager denied (403)
      const mgrDenied = await call(credentialExpiryHandler, {
        method: 'GET',
        headers: await staffHeader(managerStaff),
      });
      expect(mgrDenied.statusCode).toBe(403);

      // Owner allowed (200)
      const ownerRes = await call(credentialExpiryHandler, {
        method: 'GET',
        headers: await staffHeader(ownerStaff),
      });
      expect(ownerRes.statusCode).toBe(200);
      const data = ownerRes.body.data;
      for (const envName of WATCHED_SECRET_ENV_NAMES) {
        expect(typeof data.credential_presence[envName]).toBe('boolean');
      }
      expect(data.credential_presence.STRIPE_SECRET_KEY).toBe(true);
      expect(data.accounting_connections).toHaveLength(1);
      expect(data.accounting_connections[0].expiring_soon).toBe(true);
      expect(data.expiring_warnings.some((w) => w.kind === 'accounting_oauth_token')).toBe(true);

      // Zero secret leakage anywhere in serialized payload
      expect(JSON.stringify(ownerRes.body)).not.toContain('SUPER_SECRET_NEVER_ECHO');
    } finally {
      if (prevSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
      else process.env.STRIPE_SECRET_KEY = prevSecret;
    }
  });

  it('renders CredentialExpiryRadarCard and mounts via next/dynamic({ ssr: false }) in SystemInfoDetails.jsx strictly when isOwner is true', () => {
    const html = renderToStaticMarkup(React.createElement(CredentialExpiryRadarCard));
    expect(html).toContain('data-testid="credential-expiry-radar-card"');
    expect(html).toContain('Apple Wallet Signer X.509 Certificate');
    expect(html).toContain('Twilio SMS Dispatch Readiness');

    const sysSrc = read('src/components/commander/system/SystemInfoDetails.jsx');
    expect(sysSrc).toMatch(/CredentialExpiryRadarCard\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    expect(sysSrc).toContain('{isOwner && <CredentialExpiryRadarCard />}');
  });
});

// ============================================================================
// P5-06: Stripe Terminal Physical Tap-to-Pay Cage Reader Flow
// ============================================================================
describe('P5-06 - Stripe Terminal Physical Tap-to-Pay Cage Reader Flow', () => {
  it('returns 503 STRIPE_TERMINAL_NOT_CONFIGURED when unconfigured and mints connection_token + card_present PaymentIntent when configured', async () => {
    const prevStripe = process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;

    try {
      const unconfRes = await call(terminalIntentHandler, {
        method: 'POST',
        headers: await staffHeader(cashierStaff),
        body: { venue_id: VENUE_A, action: 'connection_token' },
      });
      expect(unconfRes.statusCode).toBe(503);
      expect(unconfRes.body.code).toBe('STRIPE_TERMINAL_NOT_CONFIGURED');

      __setStripeTerminalClientForTests({
        terminal: {
          connectionTokens: {
            create: vi.fn(async (params) => ({ secret: 'pst_test_conn_secret', params })),
          },
        },
        paymentIntents: {
          create: vi.fn(async (params) => ({
            id: 'pi_terminal_5101',
            client_secret: 'pi_terminal_5101_secret',
            amount: params.amount,
            currency: params.currency,
            status: 'requires_payment_method',
          })),
        },
      });

      const tokRes = await call(terminalIntentHandler, {
        method: 'POST',
        headers: await staffHeader(cashierStaff),
        body: { venue_id: VENUE_A, action: 'connection_token', location_id: 'tml_AustinCage01' },
      });
      expect(tokRes.statusCode).toBe(200);
      expect(tokRes.body.data.secret).toBe('pst_test_conn_secret');

      const piRes = await call(terminalIntentHandler, {
        method: 'POST',
        headers: await staffHeader(cashierStaff),
        body: {
          venue_id: VENUE_A,
          action: 'create_payment_intent',
          amount: 125,
          amount_cents: 12500,
          purpose: 'tournament_fee',
          member_id: MEMBER_1_ID,
          description: 'Nightly Deepstack Entry',
        },
      });
      expect(piRes.statusCode).toBe(201);
      expect(piRes.body.data).toMatchObject({
        payment_intent_id: 'pi_terminal_5101',
        amount_cents: 12500,
        currency: 'usd',
        status: 'requires_payment_method',
        purpose: 'tournament_fee',
      });
    } finally {
      if (prevStripe !== undefined) process.env.STRIPE_SECRET_KEY = prevStripe;
    }
  });

  it('renders StripeTerminalTapModal on SatinDialog, handles STRIPE_TERMINAL_NOT_CONFIGURED, and lazy-mounts in CashierToolsPanel.jsx only when opened', () => {
    const html = renderToStaticMarkup(
      React.createElement(StripeTerminalTapModal, {
        open: true,
        venueId: VENUE_A,
        onClose: () => {},
      })
    );
    expect(html).toContain('data-satin-dialog="cashier-stripe-terminal-tap"');
    expect(html).toContain('Card Reader Tap-To-Pay');
    expect(html).toContain('Create Card-Present Tap Intent');

    expect(SATIN_DIALOG_IDS['cashier-stripe-terminal-tap']).toBe(
      'src/components/commander/cashier/StripeTerminalTapModal.jsx'
    );

    const modalSrc = read('src/components/commander/cashier/StripeTerminalTapModal.jsx');
    expect(modalSrc).toContain('STRIPE_TERMINAL_NOT_CONFIGURED');
    expect(modalSrc).toContain('stripe-terminal-not-configured-banner');

    const toolsSrc = read('src/components/commander/cashier/CashierToolsPanel.jsx');
    expect(toolsSrc).toMatch(/StripeTerminalTapModal\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    expect(toolsSrc).toContain('{terminalTapOpen && <StripeTerminalTapModal');
  });
});

// ============================================================================
// P5-10: Close-Day Pre-Flight Readiness & Auto-Snapshot Guardrail
// ============================================================================
describe('P5-10 - Close-Day Pre-Flight Readiness & Auto-Snapshot Guardrail', () => {
  it('renders CloseDayPreflightCard with 1-click Pre-Close Snapshot button for owner/admin and mounts via next/dynamic({ ssr: false }) on close-day.js', () => {
    const ownerHtml = renderToStaticMarkup(
      React.createElement(CloseDayPreflightCard, { venueId: VENUE_A, staffRole: 'owner' })
    );
    expect(ownerHtml).toContain('data-testid="close-day-preflight-card"');
    expect(ownerHtml).toContain('Capture Pre-Close Snapshot');
    expect(ownerHtml).toContain('Active Cashier Financial Holds');

    const managerHtml = renderToStaticMarkup(
      React.createElement(CloseDayPreflightCard, { venueId: VENUE_A, staffRole: 'manager' })
    );
    expect(managerHtml).toContain('Owner Or Admin Checkpoint');
    expect(managerHtml).not.toContain('close-day-capture-snapshot-btn');

    const preflightSrc = read('src/components/commander/ops/CloseDayPreflightCard.jsx');
    expect(preflightSrc).toContain('/api/commander/cashier/financial-holds');
    expect(preflightSrc).toContain('/api/commander/admin/venue-snapshots');
    expect(preflightSrc).toContain("label: 'Pre-Close Shift Snapshot'");

    const closeDaySrc = read('pages/commander/close-day.js');
    expect(closeDaySrc).toMatch(/CloseDayPreflightCard\s*=\s*dynamic\([\s\S]*?ssr:\s*false/);
    expect(closeDaySrc).toContain('<CloseDayPreflightCard');
  });
});

// ============================================================================
// Cross-Cutting #SMARTERDESIGN, Bundle Budget, Title Case & Spanish Laws
// ============================================================================
describe('Phase 5 Lane A - #SMARTERDESIGN, Bundle Budget, Title Case & Spanish Coverage Laws', () => {
  it('enforces Cobalt/Satin primitives, min-h-[44px] touch targets, zero raw <button>, zero em/en-dashes, and zero bare fetch writes', () => {
    const spanishCheckFiles = fs.existsSync(path.join(ROOT, 'docs/phase5-es-lane-a.json'))
      ? ['docs/phase5-es-lane-a.json']
      : [];
    for (const rel of [...PHASE5_TOUCHED_FILES, ...TS_CHECK_MODULES, ...spanishCheckFiles]) {
      const raw = read(rel);
      expect(raw.includes('\u2014'), `U+2014 em-dash found in ${rel}`).toBe(false);
      expect(raw.includes('\u2013'), `U+2013 en-dash found in ${rel}`).toBe(false);
    }

    for (const rel of PHASE5_UI_COMPONENTS) {
      const code = stripComments(read(rel));
      expect(code, `${rel} must use SatinButton`).toContain('SatinButton');
      expect(code, `${rel} must use SatinPanel`).toContain('SatinPanel');
      expect(code, `${rel} must not author raw <button>`).not.toMatch(/<button\b/);
      expect(code, `${rel} must not use bare fetch()`).not.toMatch(/(?<![A-Za-z0-9_])fetch\s*\(/);
      expect(code, `${rel} must use commanderFetch`).toContain('commanderFetch');
      expect(code, `${rel} must not use window.alert/confirm`).not.toMatch(/window\.(alert|confirm)\s*\(/);

      // Every SatinButton and SatinChip must carry min-h-[44px] (or >= 44px)
      for (const m of code.matchAll(/<Satin(?:Button|Chip)\b/g)) {
        let i = m.index;
        for (let depth = 0; i < code.length; i += 1) {
          if (code[i] === '{') depth += 1;
          else if (code[i] === '}') depth -= 1;
          else if (code[i] === '>' && depth === 0 && code[i - 1] !== '=') break;
        }
        const tag = code.slice(m.index, i + 1);
        expect(tag, `Missing >=44px touch target in ${rel}: ${tag}`).toMatch(/min-h-\[(4[4-9]|[5-9]\d)px\]/);
      }

      const hexes = code.match(/#[0-9A-Fa-f]{6}\b/g) || [];
      for (const hex of hexes) {
        expect(APPROVED_COBALT_HEXES.has(hex.toUpperCase()), `Unapproved hex ${hex} in ${rel}`).toBe(true);
      }
    }

    // Budgeted entry routes must never statically import our new heavy panels/modals
    for (const budgetedPage of [
      'pages/commander/cashier.js',
      'pages/commander/system-info.js',
      'pages/commander/settings.js',
    ]) {
      const pageSrc = read(budgetedPage);
      expect(pageSrc).not.toContain('FinancialHoldsConsolePanel');
      expect(pageSrc).not.toContain('VenueSnapshotsPanel');
      expect(pageSrc).not.toContain('CredentialExpiryRadarCard');
      expect(pageSrc).not.toContain('StripeTerminalTapModal');
    }
  });

  it('passes House Title Case scan and achieves 100% Spanish coverage with docs/phase5-es-lane-a.json merged', () => {
    const { findings } = scanTitleCase([...PHASE5_TOUCHED_FILES, ...TS_CHECK_MODULES]);
    const openFindings = findings.filter((f) => !f.allowed);
    expect(openFindings).toEqual([]);

    const baseDict = JSON.parse(read('src/lib/commander/i18n/staff-es.json'));
    const laneADict = fs.existsSync(path.join(ROOT, 'docs/phase5-es-lane-a.json'))
      ? JSON.parse(read('docs/phase5-es-lane-a.json'))
      : {};
    const lane6CDict = fs.existsSync(path.join(ROOT, 'docs/phase6-es-lane-c.json'))
      ? JSON.parse(read('docs/phase6-es-lane-c.json'))
      : {};
    const mergedDict = { ...baseDict, ...laneADict, ...lane6CDict };
    const missing = missingSpanish(mergedDict, PHASE5_TOUCHED_FILES);
    expect(missing.map((m) => `${m.file}:${m.line} ${m.text}`)).toEqual([]);
  });
});
