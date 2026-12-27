/**
 * PERMANENT REGRESSION & BEHAVIORAL LAW SUITE - Phase 4 Lane A
 * Cage Compliance, Custody, Switchover, LAN Relay, Wallet Pass & Navigation (2026-12-27)
 *
 * Covers P4-02 through P4-07 end-to-end:
 *   - P4-02: FinCEN CTR XML (`desk_customization` EIN/legal_name + `readAllPages` >1,000 rows),
 *            IRS FIRE Pub. 1220 (`notes` + `commander_members` & `profiles` payee enrichment),
 *            Multi-entry Form 5754 CSV schedule (`commander_tournament_entries` + `commander_tournaments`),
 *            and 1-click `SatinButton` downloads on `pages/commander/reports/tax-compliance.js`.
 *   - P4-03: Real-time `>=$10,000` Cashier `cash_out` & W-2G OFAC SDN gate + idempotent confidential
 *            `commander_fincen_sar_cases` (`identity_fraud`) auto-staging + ZERO `commander_activity_log`
 *            tipping-off + manager clearance (`ofac_cleared_by_manager` + >=8-char reason).
 *   - P4-04: Safe-locker atomic `commander_txn_award_comp` comp billing + fallback, member/witness pickers
 *            in `PhysicalSafeLockersPanel.jsx`, `AbandonedChipBagsPanel.jsx`, and dynamic mounting in
 *            `CageComplianceDrawer.jsx` + `loss-prevention.js`.
 *   - P4-05: `pages/commander/switchover.js` `<CobaltWorkspace section="reports">`, `readAllPages` >1,000
 *            roster pagination, `runInBatches` updates, and `commander_member_comp_log` opening audit rows.
 *   - P4-06: `GET` + `POST` `/api/system/lan-relay-sync`, `LanRelayReplayPanel.jsx` dynamic mount in
 *            `SystemInfoDetails.jsx`, and SLO Canary `ms` units + `fail` vs `warn` + probe `detail`.
 *   - P4-07: `GiftPassesPanel.jsx` dynamic mount on `membership-plans.js` & `CashierToolsPanel.jsx`,
 *            `/api/public/member-pass-wallet` `?probe=1`, Bearer auth + `format=json` CORS-safe Google
 *            Wallet response, `/api/player/tax-statement` `tin_status` & `acknowledged_at`,
 *            `practiceRoom.js` mock shape parity, and role-gated navigation registration.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: efilingExportHandler } = await import('../../pages/api/compliance/efiling-export.js');
const { default: cashierHandler } = await import('../../pages/api/cashier.js');
const { default: w2gHandler } = await import('../../pages/api/tax/w2g.js');
const { default: safeLockersHandler } = await import('../../pages/api/cashier/safe-lockers.js');
const { default: switchoverImportHandler } = await import('../../pages/api/switchover/import.js');
const { default: lanRelaySyncHandler } = await import('../../pages/api/system/lan-relay-sync.js');
const { default: memberPassWalletHandler } = await import('../../pages/api/public/member-pass-wallet.js');
const { default: playerTaxStatementHandler } = await import('../../pages/api/player/tax-statement.js');

const { deriveSessionSubkey } = await import('../../src/lib/commander/auth.js');
const { createMemberPassToken } = await import('../../src/lib/commander/memberPassToken.js');
const {
  createLanRelayJournal,
  appendSignedLanEvent,
  exportSignedLanBatch,
} = await import('../../src/lib/commander/lanContingencyRelay.js');
const { createPracticeRoom } = await import('../../src/lib/commander/practiceRoom.js');
const {
  workspaceCurrentLabel,
  getExtendedWorkspaceRoutes,
  isWorkspaceRouteAllowedForRole,
} = await import('../../src/lib/commander/cobaltWorkspaceNavigation.js');
const {
  REPORT_SHORTCUTS,
  getReportShortcutsForRole,
} = await import('../../src/components/commander/reports/reportTools.js');
const {
  COMMANDER_ROUTE_CATALOG,
  filterRouteCatalog,
} = await import('../../src/components/commander/shared/CommanderPowerHost.jsx');
const {
  RELATED_PAGES,
  relatedPages,
} = await import('../../src/components/commander/settings/SettingsMorePanel.jsx');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const APPROVED_COBALT_HEXES = new Set([
  '#040D18',
  '#0D192E',
  '#102238',
  '#1E3A5F',
  '#0C55C0',
  '#BDD0E2',
  '#F2F7FF',
  '#EF4444',
]);

const VENUE_A = 4101;
const VENUE_OTHER = 4299;

const STAFF_OWNER_ID = '11111111-aaaa-4111-8111-111111111111';
const STAFF_MANAGER_ID = '22222222-bbbb-4222-8222-222222222222';
const STAFF_CASHIER_ID = '33333333-cccc-4333-8333-333333333333';
const STAFF_FLOOR_ID = '44444444-dddd-4444-8444-444444444444';
const STAFF_DEALER_ID = '55555555-eeee-4555-8555-555555555555';
const STAFF_OTHER_MANAGER_ID = '66666666-ffff-4666-8666-666666666666';

const USER_PLAYER_1 = '99999999-1111-4111-8111-999999999991';
const USER_PLAYER_2 = '99999999-2222-4222-8222-999999999992';
const MEMBER_1_ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1';
const MEMBER_2_ID = 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaa2';

const TOURNAMENT_1_ID = '77777777-1111-4111-8111-777777777771';
const TOURNAMENT_2_ID = '77777777-2222-4222-8222-777777777772';
const ENTRY_1_ID = '88888888-1111-4111-8111-888888888881';
const ENTRY_2_ID = '88888888-2222-4222-8222-888888888882';

const ownerStaff = staffRow(STAFF_OWNER_ID, VENUE_A, 'owner', { display_name: 'Owner Alpha' });
const managerStaff = staffRow(STAFF_MANAGER_ID, VENUE_A, 'manager', { display_name: 'Manager Beta' });
const cashierStaff = staffRow(STAFF_CASHIER_ID, VENUE_A, 'cashier', { display_name: 'Cashier Gamma' });
const floorStaff = staffRow(STAFF_FLOOR_ID, VENUE_A, 'floor', { display_name: 'Floor Delta' });
const dealerStaff = staffRow(STAFF_DEALER_ID, VENUE_A, 'dealer', { display_name: 'Dealer Epsilon' });
const otherVenueManager = staffRow(STAFF_OTHER_MANAGER_ID, VENUE_OTHER, 'manager', { display_name: 'Other Manager' });

let tmpDir;
let appleTestEnv;
let googleTestEnv;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-lane-a-wallet-'));
  const runOpenssl = (args) => execFileSync('openssl', args, { cwd: tmpDir, stdio: ['ignore', 'pipe', 'pipe'] });
  runOpenssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=P4 WWDR CA']);
  runOpenssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'sig.key', '-out', 'sig.csr', '-subj', '/UID=pass.p4.club/CN=Pass Type ID: pass.p4.club']);
  runOpenssl(['x509', '-req', '-in', 'sig.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'sig.pem', '-days', '2']);
  runOpenssl(['genrsa', '-out', 'gwallet.key', '2048']);

  appleTestEnv = {
    APPLE_WALLET_PASS_TYPE_ID: 'pass.p4.club',
    APPLE_WALLET_TEAM_ID: 'TEAMP40001',
    APPLE_WALLET_SIGNER_CERT_PEM: fs.readFileSync(path.join(tmpDir, 'sig.pem'), 'utf8'),
    APPLE_WALLET_SIGNER_KEY_PEM: fs.readFileSync(path.join(tmpDir, 'sig.key'), 'utf8'),
    APPLE_WALLET_WWDR_CERT_PEM: fs.readFileSync(path.join(tmpDir, 'ca.pem'), 'utf8'),
    APPLE_WALLET_AUTH_SECRET: 'p4-lane-a-apple-pass-hmac-secret-key',
  };
  googleTestEnv = {
    GOOGLE_WALLET_ISSUER_ID: '3388000000022999999',
    GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: 'wallet-signer@smarter-poker.iam.gserviceaccount.com',
    GOOGLE_WALLET_PRIVATE_KEY: fs.readFileSync(path.join(tmpDir, 'gwallet.key'), 'utf8'),
  };
});

afterAll(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  harness.reset({
    poker_venues: [
      {
        id: VENUE_A,
        name: 'Austin Card House',
        address: '500 Congress Ave',
        city: 'Austin',
        state: 'TX',
        zip: '78701',
        timezone: 'America/Chicago',
        latitude: 30.2672,
        longitude: -97.7431,
      },
      {
        id: VENUE_OTHER,
        name: 'Houston Unrelated Room',
        city: 'Houston',
        state: 'TX',
        timezone: 'America/Chicago',
      },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        business_day_rollover_hour: 4,
        room_open: true,
        desk_customization: {
          tc_config: {
            payer_ein: '74-9876543',
            legal_name: 'Austin Card House Holdings LLC',
            payout_dual_custody_threshold: 50000,
          },
        },
      },
    ],
    commander_day_closes: [],
    commander_staff: [
      ownerStaff,
      managerStaff,
      cashierStaff,
      floorStaff,
      dealerStaff,
      otherVenueManager,
    ],
    profiles: [
      {
        id: USER_PLAYER_1,
        first_name: 'Elena',
        last_name: 'Rivers',
        full_name: 'Elena Rivers',
        display_name: 'Elena R',
        city: 'Austin',
        state: 'TX',
      },
      {
        id: USER_PLAYER_2,
        first_name: 'Marcus',
        last_name: 'Vance',
        full_name: 'Marcus Vance',
        display_name: 'Marcus V',
        city: 'Dallas',
        state: 'TX',
      },
    ],
    commander_members: [
      {
        id: MEMBER_1_ID,
        venue_id: VENUE_A,
        user_id: USER_PLAYER_1,
        first_name: 'Elena',
        last_name: 'Rivers',
        member_number: 'ACH-1001',
        qr_code: 'CMD-ACH-1001',
        membership_tier: 'vip',
        membership_status: 'active',
        membership_active: true,
        address: { street: '901 Lavaca St Apt 12', city: 'Austin', state: 'TX', zip: '78701' },
        id_number: '456789123',
        id_state: 'TX',
        id_expiry: '2029-12-31',
        comp_balance: 140.0,
        time_balance_minutes: 180,
        card_version: 2,
        notes: '',
      },
      {
        id: MEMBER_2_ID,
        venue_id: VENUE_A,
        user_id: USER_PLAYER_2,
        first_name: 'Marcus',
        last_name: 'Vance',
        member_number: 'ACH-1002',
        qr_code: 'CMD-ACH-1002',
        membership_tier: 'gold',
        membership_status: 'active',
        membership_active: true,
        address: '2400 Elm St, Dallas, TX 75201',
        id_number: 'TX-88990011',
        id_state: 'TX',
        id_expiry: '2029-12-31',
        comp_balance: 20.0,
        time_balance_minutes: 60,
        card_version: 1,
        notes: '',
      },
    ],
    commander_cash_transactions: [],
    commander_tax_events: [],
    commander_tournaments: [
      {
        id: TOURNAMENT_1_ID,
        venue_id: VENUE_A,
        name: 'Lone Star Championship',
        buyin_amount: 1000,
        buyin_fee: 100,
        scheduled_start: '2026-12-20T18:00:00.000Z',
        status: 'completed',
      },
      {
        id: TOURNAMENT_2_ID,
        venue_id: VENUE_A,
        name: 'High Roller Bounty',
        buyin_amount: 2000,
        buyin_fee: 200,
        scheduled_start: '2026-12-22T18:00:00.000Z',
        status: 'completed',
      },
    ],
    commander_tournament_entries: [
      {
        id: ENTRY_1_ID,
        tournament_id: TOURNAMENT_1_ID,
        player_id: USER_PLAYER_1,
        player_name: 'Elena Rivers',
        status: 'winner',
        total_invested: 1100,
        payout_amount: 25000,
        bounty_winnings: 0,
      },
      {
        id: ENTRY_2_ID,
        tournament_id: TOURNAMENT_2_ID,
        player_id: USER_PLAYER_2,
        player_name: 'Marcus Vance',
        status: 'cashed',
        total_invested: null, // tests fallback to tournament buyin_amount + buyin_fee ($2,200)
        payout_amount: 18000,
        bounty_winnings: 0,
      },
    ],
    commander_tournament_staking_splits: [],
    commander_fincen_sar_cases: [],
    commander_activity_log: [],
    commander_audit_logs: [],
    commander_system_log: [],
    commander_physical_safe_lockers: [],
    commander_safe_locker_access_log: [],
    commander_member_comp_log: [],
    commander_comp_transactions: [],
    commander_self_exclusions: [],
    commander_tournament_templates: [],
    commander_lan_relay_batches: [],
    commander_waitlist: [],
    commander_table_sessions: [],
    commander_tables: [],
    commander_satellite_tickets: [],
  });
});

// ============================================================================
// P4-02: FinCEN CTR XML, IRS FIRE Pub. 1220 & Multi-Tournament Form 5754 Seal
// ============================================================================
describe('P4-02 - Regulatory E-Filing Production Data Seal & Tax Compliance Buttons', () => {
  it('loads payer_ein & legal_name from commander_venue_settings.desk_customization and paginates >1,000 cash rows via readAllPages', async () => {
    const nowMs = Date.now();
    // Insert 1,050 small $20 rows FIRST, then a $12,400 CTR trigger row at index 1,051
    // (old `.limit(1000)` ascending truncated before row 1,051 and falsely returned 404!)
    for (let i = 1; i <= 1050; i += 1) {
      harness.db.tables.commander_cash_transactions.push({
        id: `tx-pad-${String(i).padStart(5, '0')}`,
        venue_id: VENUE_A,
        type: 'buy_in',
        amount: 20,
        payment_method: 'cash',
        player_name: `WalkIn ${i}`,
        notes: null,
        voided_at: null,
        created_at: new Date(nowMs - 3600_000 + i * 100).toISOString(),
      });
    }
    harness.db.tables.commander_cash_transactions.push({
      id: 'tx-pad-99999',
      venue_id: VENUE_A,
      type: 'buy_in',
      amount: 12400,
      payment_method: 'cash',
      player_name: 'Elena Rivers',
      notes: `[MEMBER:${MEMBER_1_ID}]`,
      voided_at: null,
      created_at: new Date(nowMs - 60_000).toISOString(),
    });

    const ctrRes = await call(efilingExportHandler, {
      method: 'GET',
      headers: await staffHeader(managerStaff),
      query: { venue_id: String(VENUE_A), format: 'fincen_ctr_xml', days: '7' },
    });

    expect(ctrRes.statusCode).toBe(200);
    const xml = String(ctrRes.body);
    expect(xml).toContain('<LegalName>Austin Card House Holdings LLC</LegalName>');
    expect(xml).toContain('<EIN>749876543</EIN>');
    expect(xml).toContain('<FirstName>Elena</FirstName>');
    expect(xml).toContain('<LastName>Rivers</LastName>');
    expect(xml).toContain('<TotalCashInReceiveAmountText>12400</TotalCashInReceiveAmountText>');
  });

  it('batch-enriches IRS FIRE Pub. 1220 750-char B-records from commander_members, [W2G_PLAYER:...] tags, and profiles instead of dummy PATRON', async () => {
    harness.db.tables.commander_tax_events.push(
      {
        id: 'w2g-1',
        venue_id: VENUE_A,
        player_id: USER_PLAYER_1,
        event_type: 'tournament_win',
        event_date: '2026-12-20',
        gross_amount: 25000,
        buy_in: 1100,
        net_amount: 23900,
        withholding_amount: 0,
        tin_status: 'on_file',
        notes: 'Championship Payout',
        created_at: '2026-12-20T22:00:00.000Z',
      },
      {
        id: 'w2g-2',
        venue_id: VENUE_A,
        player_id: null,
        event_type: 'high_hand',
        event_date: '2026-12-22',
        gross_amount: 8000,
        buy_in: 0,
        net_amount: 8000,
        withholding_amount: 1920,
        tin_status: 'refused',
        notes: `[W2G_PLAYER:${MEMBER_2_ID}] High Hand Special`,
        created_at: '2026-12-22T23:00:00.000Z',
      }
    );

    const fireRes = await call(efilingExportHandler, {
      method: 'GET',
      headers: await staffHeader(ownerStaff),
      query: { venue_id: String(VENUE_A), format: 'irs_fire_1220', tax_year: '2026' },
    });

    expect(fireRes.statusCode).toBe(200);
    const rawFire = String(fireRes.body);
    const lines = rawFire.split('\r\n');
    expect(lines).toHaveLength(6); // T, A, B, B, C, F
    for (const line of lines) {
      expect(line.length).toBe(750);
    }

    // Payer A-record carries configured EIN & legal name
    expect(lines[1]).toContain('749876543');
    expect(lines[1]).toContain('AUSTIN CARD HOUSE HOLDINGS LLC');

    // Payee B-records carry real winner names & addresses, NOT dummy 'PATRON'
    expect(lines[2]).toContain('RIVERS ELENA');
    expect(lines[2]).toContain('901 LAVACA ST APT 12');
    expect(lines[2]).toContain('456789123');
    expect(lines[3]).toContain('VANCE MARCUS');
    expect(lines[3]).toContain('2400 ELM ST');
    expect(lines[3]).toContain('DALLAS');
    expect(lines[2]).not.toContain('PATRON                                  ');
  });

  it('emits a combined multi-entry Form 5754 CSV across ALL distinct entry_ids using real tournament payouts and buy-ins', async () => {
    harness.db.tables.commander_tournament_staking_splits.push(
      {
        id: 'sp-entry-1',
        venue_id: VENUE_A,
        tournament_id: TOURNAMENT_1_ID,
        entry_id: ENTRY_1_ID,
        seller_member_id: MEMBER_1_ID,
        seller_name: 'Elena Rivers',
        backer_name: 'Alpha Staking Fund',
        backer_tin_last4: '1122',
        share_bps: 4000,
        status: 'settled',
        payout_share_cents: 0,
        withholding_cents: 0,
        created_at: '2026-12-20T22:30:00.000Z',
      },
      {
        id: 'sp-entry-2',
        venue_id: VENUE_A,
        tournament_id: TOURNAMENT_2_ID,
        entry_id: ENTRY_2_ID,
        seller_member_id: MEMBER_2_ID,
        seller_name: 'Marcus Vance',
        backer_name: 'Beta Backer Group',
        backer_tin_last4: '3344',
        share_bps: 5000,
        status: 'settled',
        payout_share_cents: 0,
        withholding_cents: 0,
        created_at: '2026-12-22T22:30:00.000Z',
      }
    );

    const csvRes = await call(efilingExportHandler, {
      method: 'GET',
      headers: await staffHeader(managerStaff),
      query: { venue_id: String(VENUE_A), format: 'form_5754_csv' },
    });

    expect(csvRes.statusCode).toBe(200);
    const csvText = String(csvRes.body);
    // Both tournaments & all 4 recipients (2 primary winners + 2 backers) present in combined schedule!
    expect(csvText).toContain('Lone Star Championship');
    expect(csvText).toContain('High Roller Bounty');
    expect(csvText).toContain('Elena Rivers');
    expect(csvText).toContain('Alpha Staking Fund');
    expect(csvText).toContain('Marcus Vance');
    expect(csvText).toContain('Beta Backer Group');
    // Entry 1: $25,000 payout split 60/40 ($15,000.00 / $10,000.00) and $1,100 buy-in ($660.00 / $440.00)
    expect(csvText).toContain('15000.00');
    expect(csvText).toContain('10000.00');
    expect(csvText).toContain('660.00');
    expect(csvText).toContain('440.00');
    // Entry 2: $18,000 payout split 50/50 ($9,000.00 / $9,000.00) and $2,200 tournament buyin+fee ($1,100.00 / $1,100.00)
    expect(csvText).toContain('9000.00');
    expect(csvText).toContain('1100.00');
  });

  it('refuses unsettled Form 5754 splits with 409 instead of fabricating a hardcoded $10,000 payout', async () => {
    harness.db.tables.commander_tournament_entries[0].payout_amount = 0;
    harness.db.tables.commander_tournament_staking_splits.push({
      id: 'sp-unsettled',
      venue_id: VENUE_A,
      tournament_id: TOURNAMENT_1_ID,
      entry_id: ENTRY_1_ID,
      seller_member_id: MEMBER_1_ID,
      seller_name: 'Elena Rivers',
      backer_name: 'Unsettled Backer',
      share_bps: 2500,
      status: 'active',
      payout_share_cents: 0,
      withholding_cents: 0,
      created_at: '2026-12-20T18:00:00.000Z',
    });

    const unsettledRes = await call(efilingExportHandler, {
      method: 'GET',
      headers: await staffHeader(managerStaff),
      query: { venue_id: String(VENUE_A), format: 'form_5754_csv' },
    });
    expect(unsettledRes.statusCode).toBe(409);
    expect(unsettledRes.body.code).toBe('FORM_5754_PAYOUT_NOT_SETTLED');
  });

  it('wires 1-click SatinButton regulatory e-filing downloads on pages/commander/reports/tax-compliance.js', () => {
    const taxSrc = read('pages/commander/reports/tax-compliance.js');
    expect(taxSrc).toContain('/api/commander/compliance/efiling-export');
    expect(taxSrc).toContain('efiling-fincen-ctr-xml-btn');
    expect(taxSrc).toContain('efiling-irs-fire-1220-btn');
    expect(taxSrc).toContain('efiling-form-5754-csv-btn');
  });
});

// ============================================================================
// P4-03: Real-Time >=$10,000 Cashier & W-2G OFAC SDN Gate + Confidential SAR
// ============================================================================
describe('P4-03 - Real-Time >=$10,000 Cashier & W-2G OFAC Gate + No-Tipping-Off SAR Staging', () => {
  it('blocks >=$10,000 cashier cash_out on OFAC SDN match with 409, auto-stages idempotent identity_fraud SAR, writes ZERO activity logs, and honors verified manager clearance', async () => {
    // 1. Cashier attempts $12,000 cash-out to OFAC SDN match -> 409 + auto-stages SAR
    const blockedRes = await call(cashierHandler, {
      method: 'POST',
      headers: {
        ...(await staffHeader(cashierStaff)),
        'x-idempotency-key': 'cashier-ofac-hold-0001',
      },
      body: {
        venue_id: VENUE_A,
        type: 'cash_out',
        amount: 12000,
        payment_method: 'cash',
        player_name: 'Viktor Anatolyevich Bout',
      },
    });

    expect(blockedRes.statusCode).toBe(409);
    expect(blockedRes.body).toEqual({
      success: false,
      code: 'OFAC_COMPLIANCE_HOLD_REQUIRED',
      error: 'High-Similarity OFAC Watchlist Match Requires Manager Verification Prior To Disbursement',
    });

    // Confidential SAR auto-staged with category 'identity_fraud' & status 'investigating'
    expect(harness.db.tables.commander_fincen_sar_cases).toHaveLength(1);
    expect(harness.db.tables.commander_fincen_sar_cases[0].activity_category).toBe('identity_fraud');
    expect(harness.db.tables.commander_fincen_sar_cases[0].status).toBe('investigating');
    expect(harness.db.tables.commander_fincen_sar_cases[0].suspicious_amount_cents).toBe(1_200_000);

    // 31 U.S.C. 5318(g)(2) No-Tipping-Off: ZERO writes to commander_activity_log & ZERO cash tx recorded!
    expect(harness.db.tables.commander_activity_log).toHaveLength(0);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(0);

    // 2. Cashier retry or forged ofac_cleared_by_manager by non-manager role MUST STILL refuse & NOT duplicate SAR
    const forgedClearance = await call(cashierHandler, {
      method: 'POST',
      headers: {
        ...(await staffHeader(cashierStaff)),
        'x-idempotency-key': 'cashier-ofac-hold-0002',
      },
      body: {
        venue_id: VENUE_A,
        type: 'cash_out',
        amount: 12000,
        payment_method: 'cash',
        player_name: 'Viktor Anatolyevich Bout',
        ofac_cleared_by_manager: true,
        ofac_clearance_reason: 'Cashier Trying To Self-Clear OFAC Match',
      },
    });
    expect(forgedClearance.statusCode).toBe(409);
    expect(forgedClearance.body.code).toBe('OFAC_COMPLIANCE_HOLD_REQUIRED');
    expect(harness.db.tables.commander_fincen_sar_cases).toHaveLength(1); // Idempotent: still 1 SAR dossier!
    expect(harness.db.tables.commander_activity_log).toHaveLength(0);

    // 3. Manager with short clearance reason (< 8 chars) MUST STILL be refused
    const shortReasonRes = await call(cashierHandler, {
      method: 'POST',
      headers: {
        ...(await staffHeader(managerStaff)),
        'x-idempotency-key': 'cashier-ofac-hold-0003',
      },
      body: {
        venue_id: VENUE_A,
        type: 'cash_out',
        amount: 12000,
        payment_method: 'cash',
        player_name: 'Viktor Anatolyevich Bout',
        ofac_cleared_by_manager: true,
        ofac_clearance_reason: 'ok',
      },
    });
    expect(shortReasonRes.statusCode).toBe(409);

    // 4. Manager with verified clearance reason >= 8 chars succeeds (201)
    const clearedRes = await call(cashierHandler, {
      method: 'POST',
      headers: {
        ...(await staffHeader(managerStaff)),
        'x-idempotency-key': 'cashier-ofac-cleared-0004',
      },
      body: {
        venue_id: VENUE_A,
        type: 'cash_out',
        amount: 12000,
        payment_method: 'cash',
        player_name: 'Viktor Anatolyevich Bout',
        ofac_cleared_by_manager: true,
        ofac_clearance_reason: 'Verified US Passport #559182731 DOB 1988-05-19 False Positive',
      },
    });
    expect(clearedRes.statusCode).toBe(201);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(1);
  });

  it('blocks >=$10,000 W-2G creation & generation on OFAC SDN match with 409 + confidential SAR staging and zero activity_log tipping-off', async () => {
    const blockedW2g = await call(w2gHandler, {
      method: 'POST',
      headers: await staffHeader(managerStaff),
      body: {
        action: 'create_event',
        venue_id: VENUE_A,
        player_name: 'Nicolas Maduro Moros',
        event_type: 'bad_beat_jackpot',
        event_date: '2026-12-27',
        gross_amount: 15000,
        buy_in: 0,
        tin_status: 'on_file',
      },
    });

    expect(blockedW2g.statusCode).toBe(409);
    expect(blockedW2g.body.code).toBe('OFAC_COMPLIANCE_HOLD_REQUIRED');
    expect(harness.db.tables.commander_fincen_sar_cases).toHaveLength(1);
    expect(harness.db.tables.commander_fincen_sar_cases[0].activity_category).toBe('identity_fraud');
    expect(harness.db.tables.commander_activity_log).toHaveLength(0);
    expect(harness.db.tables.commander_tax_events).toHaveLength(0);

    // Manager clearance creates event cleanly
    const clearedW2g = await call(w2gHandler, {
      method: 'POST',
      headers: await staffHeader(managerStaff),
      body: {
        action: 'create_event',
        venue_id: VENUE_A,
        player_name: 'Nicolas Maduro Moros',
        event_type: 'bad_beat_jackpot',
        event_date: '2026-12-27',
        gross_amount: 15000,
        buy_in: 0,
        tin_status: 'on_file',
        ofac_cleared_by_manager: true,
        ofac_clearance_reason: 'Verified Texas DL DOB 1994-09-02 Confirmed Distinct Person',
      },
    });
    expect(clearedW2g.statusCode).toBe(201);
    expect(harness.db.tables.commander_tax_events).toHaveLength(1);
  });
});

// ============================================================================
// P4-04: Safe-Locker Atomic Comp RPC & Abandoned Chip Seal-Bag Custody UI
// ============================================================================
describe('P4-04 - Safe-Locker Atomic Comp RPC Billing & Abandoned Chip Seal-Bag Custody Panels', () => {
  it('invokes atomic commander_txn_award_comp RPC for comp locker rental billing and enforces P0001 insufficient-comp refusals', async () => {
    harness.db.tables.commander_physical_safe_lockers.push({
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001',
      venue_id: VENUE_A,
      locker_number: 'Box #1',
      tier_size: 'standard',
      status: 'assigned',
      member_id: MEMBER_1_ID,
      member_name: 'Elena Rivers',
      monthly_rate_cents: 5000, // $50.00
      next_billing_date: '2026-12-27',
    });

    // Install atomic RPC stand-in matching commander_txn_award_comp signature
    harness.db.rpcHandlers.commander_txn_award_comp = (args) => {
      const mem = harness.db.tables.commander_members.find(
        (m) => m.id === args.p_member_id && Number(m.venue_id) === Number(args.p_venue_id)
      );
      if (!mem) return { data: null, error: { code: 'P0002', message: 'Member not found' } };
      if (Number(mem.comp_balance) + args.p_comp_delta < -1e-6) {
        return { data: null, error: { code: 'P0001', message: 'Insufficient comp balance' } };
      }
      mem.comp_balance = Math.round((Number(mem.comp_balance) + args.p_comp_delta) * 100) / 100;
      const txRow = {
        id: 'comp-log-rpc-1',
        venue_id: args.p_venue_id,
        member_id: args.p_member_id,
        amount: args.p_log_amount,
        balance_after: mem.comp_balance,
        type: args.p_type,
        comp_category: args.p_comp_category,
        idempotency_key: args.p_idempotency_key,
      };
      harness.db.tables.commander_member_comp_log.push(txRow);
      return { data: { transaction: txRow, member: { comp_balance: mem.comp_balance } }, error: null };
    };

    const billOk = await call(safeLockersHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: {
        venue_id: VENUE_A,
        action: 'charge_monthly_rental',
        locker_id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001',
        payment_method: 'comp',
      },
    });
    expect(billOk.statusCode).toBe(200);

    const rpcCall = harness.db.rpcCalls.find((c) => c.fn === 'commander_txn_award_comp');
    expect(rpcCall).toBeTruthy();
    expect(rpcCall.args).toMatchObject({
      p_member_id: MEMBER_1_ID,
      p_venue_id: VENUE_A,
      p_log_amount: -50,
      p_comp_delta: -50,
      p_redeemed_delta: 50,
      p_type: 'redeem',
      p_comp_category: 'safe_locker_rental',
    });
    expect(harness.db.tables.commander_members.find((m) => m.id === MEMBER_1_ID).comp_balance).toBe(90);

    // Assign Box #2 ($50/mo) to Member 2 (who only has $20.00 comps) -> P0001 -> 409 INSUFFICIENT_COMP_BALANCE
    harness.db.tables.commander_physical_safe_lockers.push({
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002',
      venue_id: VENUE_A,
      locker_number: 'Box #2',
      tier_size: 'standard',
      status: 'assigned',
      member_id: MEMBER_2_ID,
      member_name: 'Marcus Vance',
      monthly_rate_cents: 5000,
      next_billing_date: '2026-12-27',
    });

    const billFail = await call(safeLockersHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: {
        venue_id: VENUE_A,
        action: 'charge_monthly_rental',
        locker_id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002',
        payment_method: 'comp',
      },
    });
    expect(billFail.statusCode).toBe(409);
    expect(billFail.body.code).toBe('INSUFFICIENT_COMP_BALANCE');
  });

  it('wires member/witness pickers in PhysicalSafeLockersPanel, AbandonedChipBagsPanel, and dynamic mounts in CageComplianceDrawer & loss-prevention.js', () => {
    const safePanelSrc = read('src/components/commander/cashier/PhysicalSafeLockersPanel.jsx');
    expect(safePanelSrc).toContain('/api/commander/members?venue_id=');
    expect(safePanelSrc).toContain('/api/commander/staff?venue_id=');

    const bagsPanelSrc = read('src/components/commander/cashier/AbandonedChipBagsPanel.jsx');
    expect(bagsPanelSrc).toContain('/api/commander/custody/abandoned-chip-bags');
    expect(bagsPanelSrc).toContain("action: 'seal_bag'");
    expect(bagsPanelSrc).toContain("action: 'claim_bag'");
    expect(bagsPanelSrc).toContain("action: 'mark_escheated'");

    const drawerSrc = read('src/components/commander/cashier/CageComplianceDrawer.jsx');
    expect(drawerSrc).toMatch(/AbandonedChipBagsPanel\s*=\s*dynamic\(/);
    expect(drawerSrc).toMatch(/PhysicalSafeLockersPanel\s*=\s*dynamic\(/);
    expect(drawerSrc).toContain('Counterfeit Bill Quick-Report');

    const lpSrc = read('pages/commander/reports/loss-prevention.js');
    expect(lpSrc).toMatch(/AbandonedChipBagsPanel\s*=\s*dynamic\(/);
    expect(lpSrc).toContain('Counterfeit Bill Quick-Report');
  });
});

// ============================================================================
// P4-05: High-Scale Switchover Batching, Comp Log Parity & Workspace Bar Fix
// ============================================================================
describe('P4-05 - Switchover >1,000 Roster Paging, Batched Updates, Comp Log Parity & CobaltWorkspace Fix', () => {
  it('mounts <CobaltWorkspace section="reports"> on pages/commander/switchover.js', () => {
    const swPage = read('pages/commander/switchover.js');
    expect(swPage).toContain('<CobaltWorkspace section="reports">');
    expect(swPage).not.toContain('<CobaltWorkspace section="members">');
  });

  it('paginates >1,000 existing members via readAllPages, batches updates, and records opening comp rows in commander_member_comp_log', async () => {
    // Seed 1,050 existing members so member #1050 (beyond old .limit(1000)) is matched & updated
    for (let i = 1; i <= 1050; i += 1) {
      harness.db.tables.commander_members.push({
        id: `eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`,
        venue_id: VENUE_A,
        first_name: `Existing${i}`,
        last_name: 'Patron',
        phone: `512555${String(1000 + i).slice(-4)}`,
        email: `ex${i}@example.com`,
        member_number: `PA-EX-${i}`,
        membership_status: 'active',
        comp_balance: 5,
        time_balance_minutes: 0,
      });
    }

    const csv = [
      'pa_player_id,first_name,last_name,phone,pa_status,comp_dollars,prepaid_time_minutes',
      'PA-EX-1050,Existing1050,Patron,5125552050,Active,55.00,60',
      'PA-NEW-9001,BrandNew,Winner,512-555-9901,Active,75.50,120',
      'PA-NEW-9002,ZeroComp,Player,512-555-9902,Active,0.00,30',
    ].join('\n');

    const res = await call(switchoverImportHandler, {
      method: 'POST',
      headers: {
        ...(await staffHeader(managerStaff)),
        'idempotency-key': 'switchover-p405-batch-01',
      },
      body: {
        venue_id: VENUE_A,
        mode: 'commit',
        on_duplicate: 'update',
        csv,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.imported_members).toBe(2);
    expect(res.body.data.updated_members).toBe(1);
    expect(res.body.data.comp_log_entries_created).toBe(2);

    const compLogs = harness.db.tables.commander_member_comp_log;
    expect(compLogs).toHaveLength(2);
    const amounts = compLogs.map((l) => l.amount).sort((a, b) => a - b);
    // Updated member PA-EX-1050 moved from $5.00 -> $55.00 (+$50.00 delta), new member PA-NEW-9001 got +$75.50
    expect(amounts).toEqual([50, 75.5]);
  });
});

// ============================================================================
// P4-06: LAN Contingency Outage Batch Replay Console & SLO Canary Polish
// ============================================================================
describe('P4-06 - LAN Contingency Relay Sync GET/POST & SLO Canary Detail Polish', () => {
  it('replays a signed LAN batch (quarantining double-seat conflicts) via POST and lists venue batches via GET with strict role/venue guards', async () => {
    const signingSecret = deriveSessionSubkey('lan-contingency-relay-v1').toString('hex');
    const journal = createLanRelayJournal({
      venueId: VENUE_A,
      relayNodeId: 'cage-ipad-relay-01',
      batchId: 'lan_p406_test_batch',
      outageStartedAt: '2026-12-27T02:00:00.000Z',
      signingSecret,
    });
    appendSignedLanEvent(
      journal,
      {
        event_type: 'waitlist_join',
        payload: { player_name: 'Outage WalkIn', game_type: 'nlh', stakes: '2/5', position: 1 },
      },
      signingSecret
    );
    appendSignedLanEvent(
      journal,
      {
        event_type: 'seat_occupy',
        payload: { table_number: 4, seat_number: 2, player_name: 'First Seated' },
      },
      signingSecret
    );
    appendSignedLanEvent(
      journal,
      {
        event_type: 'seat_occupy',
        payload: { table_number: 4, seat_number: 2, player_name: 'Conflicting Double-Seat' },
      },
      signingSecret
    );

    const signedBatch = exportSignedLanBatch(journal, signingSecret);

    // Cashier & cross-venue manager denied on GET
    const cashierDenied = await call(lanRelaySyncHandler, {
      method: 'GET',
      headers: await staffHeader(cashierStaff),
      query: { venue_id: String(VENUE_A) },
    });
    expect(cashierDenied.statusCode).toBe(403);

    const crossDenied = await call(lanRelaySyncHandler, {
      method: 'GET',
      headers: await staffHeader(otherVenueManager),
      query: { venue_id: String(VENUE_A) },
    });
    expect(crossDenied.statusCode).toBe(403);

    // Manager replays signed batch via POST
    const postRes = await call(lanRelaySyncHandler, {
      method: 'POST',
      headers: await staffHeader(managerStaff),
      body: { batch: signedBatch },
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.body.data.applied_count).toBe(2);
    expect(postRes.body.data.conflict_count).toBe(1);
    expect(postRes.body.data.quarantined_conflicts[0].reason).toBe('SEAT_ALREADY_OCCUPIED_CONFLICT');

    // Manager retrieves historical replayed batches via GET
    const getRes = await call(lanRelaySyncHandler, {
      method: 'GET',
      headers: await staffHeader(managerStaff),
      query: { venue_id: String(VENUE_A) },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.batches).toHaveLength(1);
    expect(getRes.body.data.batches[0].batch_id).toBe('lan_p406_test_batch');
    expect(getRes.body.data.batches[0].applied_count).toBe(2);
    expect(getRes.body.data.batches[0].conflict_count).toBe(1);
  });

  it('mounts LanRelayReplayPanel dynamically in SystemInfoDetails.jsx and polishes SLO Canary ms units, fail vs warn verdict, and probe detail', () => {
    const sysDetails = read('src/components/commander/system/SystemInfoDetails.jsx');
    expect(sysDetails).toMatch(/LanRelayReplayPanel\s*=\s*dynamic\(/);
    expect(sysDetails).toContain("ms / {sloCanaryResult.slo_budget?.target_p95_ms ?? 120} ms");
    expect(sysDetails).toContain("'SLO Canary Failure'");
    expect(sysDetails).toContain("'SLO Latency Warning'");
    expect(sysDetails).toContain('{pr.detail}');
  });
});

// ============================================================================
// P4-07: Gift Passes UI, Wallet Probe & Bearer, Tax Statement, Practice & Nav
// ============================================================================
describe('P4-07 - Gift Passes, Mobile Wallet ?probe=1 & Bearer, Tax Statement, Practice Shapes & Navigation', () => {
  it('supports GET /api/public/member-pass-wallet?probe=1, Bearer JWT pass minting, and CORS-safe Google Wallet JSON', async () => {
    const prevEnv = {};
    const combinedEnv = { ...appleTestEnv, ...googleTestEnv };
    for (const [k, v] of Object.entries(combinedEnv)) {
      prevEnv[k] = process.env[k];
      process.env[k] = v;
    }

    try {
      // 1. ?probe=1&venue_id=... returns capability & geofence metadata without leaking secrets
      const probeRes = await call(memberPassWalletHandler, {
        method: 'GET',
        query: { probe: '1', venue_id: String(VENUE_A) },
      });
      expect(probeRes.statusCode).toBe(200);
      expect(probeRes.body).toEqual({
        success: true,
        data: {
          apple_configured: true,
          google_configured: true,
          live_updates_supported: true,
          geofence_enabled: true,
          geofence_radius_meters: 250,
        },
      });
      expect(JSON.stringify(probeRes.body)).not.toContain('BEGIN');
      expect(JSON.stringify(probeRes.body)).not.toContain('p4-lane-a-apple-pass-hmac');

      // 2. Bearer JWT without `token` query param resolves caller's active membership and builds Apple .pkpass
      harness.db.users['player-jwt-elena'] = { id: USER_PLAYER_1, email: 'elena@example.com' };

      const appleBearerRes = await call(memberPassWalletHandler, {
        method: 'GET',
        headers: { authorization: 'Bearer player-jwt-elena' },
        query: { provider: 'apple', venue_id: String(VENUE_A) },
      });
      expect(appleBearerRes.statusCode).toBe(200);
      expect(appleBearerRes.headers['content-type']).toBe('application/vnd.apple.pkpass');
      expect(Buffer.isBuffer(appleBearerRes.body)).toBe(true);

      // 3. Google Wallet with Bearer header returns 200 JSON { save_url } instead of 302 CORS redirect
      const googleBearerRes = await call(memberPassWalletHandler, {
        method: 'GET',
        headers: { authorization: 'Bearer player-jwt-elena' },
        query: { provider: 'google', venue_id: String(VENUE_A) },
      });
      expect(googleBearerRes.statusCode).toBe(200);
      expect(googleBearerRes.body.success).toBe(true);
      expect(googleBearerRes.body.data.save_url).toMatch(/^https:\/\/pay\.google\.com\/gp\/v\/save\//);

      // 4. Google Wallet with signed pass token + format=json returns 200 JSON; without format=json preserves 302 redirect
      const signedPassTok = createMemberPassToken({ memberId: MEMBER_1_ID, venueId: VENUE_A, cardVersion: 2 });
      const googleJsonRes = await call(memberPassWalletHandler, {
        method: 'GET',
        query: { provider: 'google', token: signedPassTok, format: 'json' },
      });
      expect(googleJsonRes.statusCode).toBe(200);
      expect(googleJsonRes.body.data.save_url).toMatch(/^https:\/\/pay\.google\.com\/gp\/v\/save\//);

      const googleRedirectRes = await call(memberPassWalletHandler, {
        method: 'GET',
        query: { provider: 'google', token: signedPassTok },
      });
      expect(googleRedirectRes.statusCode).toBe(302);
      expect(googleRedirectRes.headers.location).toMatch(/^https:\/\/pay\.google\.com\/gp\/v\/save\//);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('returns tin_status, tin_status_at, player_acknowledged, and acknowledged_at on GET /api/player/tax-statement W-2G events', async () => {
    harness.db.users['player-jwt-tax'] = { id: USER_PLAYER_1, email: 'elena@example.com' };
    harness.db.tables.commander_tax_events.push({
      id: 'w2g-stmt-1',
      venue_id: VENUE_A,
      player_id: USER_PLAYER_1,
      event_type: 'tournament_win',
      event_date: '2026-12-20',
      gross_amount: 25000,
      buy_in: 1100,
      net_amount: 23900,
      withholding_amount: 0,
      w2g_generated: true,
      tin_status: 'on_file',
      tin_status_at: '2026-12-20T22:05:00.000Z',
      player_acknowledged: true,
      acknowledged_at: '2026-12-20T22:10:00.000Z',
    });

    const stmtRes = await call(playerTaxStatementHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer player-jwt-tax' },
      query: { year: '2026', format: 'json' },
    });

    expect(stmtRes.statusCode).toBe(200);
    expect(stmtRes.body.data.w2g_events).toHaveLength(1);
    expect(stmtRes.body.data.w2g_events[0]).toMatchObject({
      id: 'w2g-stmt-1',
      w2g_generated: true,
      tin_status: 'on_file',
      tin_status_at: '2026-12-20T22:05:00.000Z',
      player_acknowledged: true,
      acknowledged_at: '2026-12-20T22:10:00.000Z',
    });
  });

  it('matches live API response shapes across all 4 practiceRoom.js compliance/custody/corporate routes', () => {
    const practice = createPracticeRoom();

    const cf = practice.answer({ method: 'GET', path: 'cashier/counterfeit-alerts' });
    expect(cf.status).toBe(200);
    expect(cf.body.data).toMatchObject({
      active_alerts: [],
      local_alerts_count: 0,
      sister_club_alerts_count: 0,
      sister_venue_ids: [],
      serial_check: null,
    });

    const sl = practice.answer({ method: 'GET', path: 'cashier/safe-lockers' });
    expect(sl.status).toBe(200);
    expect(sl.body.data).toMatchObject({
      lockers: [],
      recent_access_log: [],
      summary: {
        total_lockers: 0,
        available_count: 0,
        assigned_count: 0,
        dormant_over_90d_count: 0,
        billing_due_count: 0,
      },
    });

    const sar = practice.answer({ method: 'GET', path: 'compliance/sar-vault' });
    expect(sar.status).toBe(200);
    expect(sar.body.data).toMatchObject({
      cases: [],
      summary: {
        total_cases: 0,
        open_investigating: 0,
        due_soon_count: 0,
        overdue_count: 0,
        filed_count: 0,
      },
    });

    const corp = practice.answer({ method: 'GET', path: 'venues/corporate-events' });
    expect(corp.status).toBe(200);
    expect(corp.body.data.config).toMatchObject({ enabled: false, mode: 'corporate_b2b' });
    expect(corp.body.data.invoice_summary).toMatchObject({ zero_pot_rake_b2b_mode: true });
  });

  it('registers all 6 Phase 4 routes across navigation catalogs and strictly gates /commander/sar-vault to owner/manager only', () => {
    const expectedRoutes = [
      '/commander/switchover',
      '/commander/sar-vault',
      '/commander/corporate-events',
      '/commander/dealer-portal',
      '/commander/enterprise',
      '/commander/reports/loss-prevention',
    ];

    // 1. cobaltWorkspaceNavigation.js
    expect(workspaceCurrentLabel('reports', '/commander/switchover')).toBe('1-Click Competitor Switchover');
    expect(workspaceCurrentLabel('reports', '/commander/corporate-events')).toBe('Corporate & Charity Events');
    expect(workspaceCurrentLabel('reports', '/commander/enterprise')).toBe('Multi-Club Enterprise HQ');
    expect(workspaceCurrentLabel('reports', '/commander/reports/loss-prevention')).toBe('Loss Prevention & Title 31');
    expect(workspaceCurrentLabel('dealers', '/commander/dealer-portal')).toBe('Dealer Self-Service Portal');
    expect(workspaceCurrentLabel('reports', '/commander/sar-vault', [], 'owner')).toBe('Confidential FinCEN SAR Vault');
    expect(workspaceCurrentLabel('reports', '/commander/sar-vault', [], 'manager')).toBe('Confidential FinCEN SAR Vault');
    expect(workspaceCurrentLabel('reports', '/commander/sar-vault', [], 'cashier')).toBeNull();
    expect(workspaceCurrentLabel('reports', '/commander/sar-vault', [], 'floor')).toBeNull();
    expect(isWorkspaceRouteAllowedForRole('/commander/sar-vault', 'dealer')).toBe(false);
    expect(getExtendedWorkspaceRoutes('reports', 'cashier').some((r) => r.href === '/commander/sar-vault')).toBe(false);
    expect(getExtendedWorkspaceRoutes('reports', 'owner').some((r) => r.href === '/commander/sar-vault')).toBe(true);

    // 2. reportTools.js
    const ownerShortcuts = getReportShortcutsForRole('owner').map((s) => s.href);
    for (const href of expectedRoutes) {
      expect(ownerShortcuts).toContain(href);
    }
    expect(REPORT_SHORTCUTS.map((s) => s.href)).not.toContain('/commander/sar-vault');
    expect(getReportShortcutsForRole('cashier').map((s) => s.href)).not.toContain('/commander/sar-vault');
    expect(getReportShortcutsForRole('manager').map((s) => s.href)).toContain('/commander/sar-vault');

    // 3. CommanderPowerHost.jsx
    const allCatalogHrefs = COMMANDER_ROUTE_CATALOG.map((r) => r.href);
    for (const href of expectedRoutes) {
      expect(allCatalogHrefs).toContain(href);
    }
    expect(filterRouteCatalog(COMMANDER_ROUTE_CATALOG, 'sar vault', 'owner').some((r) => r.href === '/commander/sar-vault')).toBe(true);
    expect(filterRouteCatalog(COMMANDER_ROUTE_CATALOG, 'sar vault', 'manager').some((r) => r.href === '/commander/sar-vault')).toBe(true);
    for (const blockedRole of ['cashier', 'floor', 'dealer', 'brush', 'dualrate', 'security', 'admin']) {
      expect(
        filterRouteCatalog(COMMANDER_ROUTE_CATALOG, 'sar', blockedRole).some((r) => r.href === '/commander/sar-vault'),
        `SAR vault leaked in command palette to ${blockedRole}`
      ).toBe(false);
    }

    // 4. SettingsMorePanel.jsx
    const allRelatedHrefs = RELATED_PAGES.map((r) => r.href);
    for (const href of expectedRoutes) {
      expect(allRelatedHrefs).toContain(href);
    }
    expect(relatedPages(false, 'owner').some((r) => r.href === '/commander/sar-vault')).toBe(true);
    expect(relatedPages(false, 'manager').some((r) => r.href === '/commander/sar-vault')).toBe(true);
    expect(relatedPages(false, 'cashier').some((r) => r.href === '/commander/sar-vault')).toBe(false);
    expect(relatedPages(false, 'floor').some((r) => r.href === '/commander/sar-vault')).toBe(false);

    // 5. responsible-gaming.js manager-only link + GiftPassesPanel dynamic mounts
    const rgSrc = read('pages/commander/responsible-gaming.js');
    expect(rgSrc).toContain('/commander/sar-vault');
    expect(rgSrc).toContain("['owner', 'manager'].includes");

    const mpSrc = read('pages/commander/membership-plans.js');
    expect(mpSrc).toMatch(/GiftPassesPanel\s*=\s*dynamic\(/);

    const ctSrc = read('src/components/commander/cashier/CashierToolsPanel.jsx');
    expect(ctSrc).toMatch(/GiftPassesPanel\s*=\s*dynamic\(/);
  });

  it('enforces Rule 0 (zero em-dashes/en-dashes), Satin UI primitives, approved Cobalt palette, and First-Load JS budget safety across all Phase 4 Lane A files', () => {
    const CREATED_AND_TOUCHED_NO_DASH = [
      'pages/api/compliance/efiling-export.js',
      'src/lib/commander/fincenSarAndOfac.js',
      'pages/api/cashier/safe-lockers.js',
      'src/components/commander/cashier/PhysicalSafeLockersPanel.jsx',
      'src/components/commander/cashier/AbandonedChipBagsPanel.jsx',
      'pages/commander/switchover.js',
      'pages/api/switchover/import.js',
      'pages/api/system/lan-relay-sync.js',
      'src/components/commander/system/LanRelayReplayPanel.jsx',
      'src/components/commander/members/GiftPassesPanel.jsx',
      'pages/api/public/member-pass-wallet.js',
      'src/lib/commander/practiceRoom.js',
      'src/lib/commander/cobaltWorkspaceNavigation.js',
      'src/components/commander/reports/reportTools.js',
      'src/components/commander/settings/SettingsMorePanel.jsx',
    ];

    for (const rel of CREATED_AND_TOUCHED_NO_DASH) {
      const src = read(rel);
      expect(src.includes('\u2014'), `Em-dash found in ${rel}`).toBe(false);
      expect(src.includes('\u2013'), `En-dash found in ${rel}`).toBe(false);
    }

    for (const uiPanel of [
      'src/components/commander/cashier/PhysicalSafeLockersPanel.jsx',
      'src/components/commander/cashier/AbandonedChipBagsPanel.jsx',
      'src/components/commander/system/LanRelayReplayPanel.jsx',
      'src/components/commander/members/GiftPassesPanel.jsx',
      'src/components/commander/settings/SettingsMorePanel.jsx',
    ]) {
      const code = stripComments(read(uiPanel));
      expect(code, uiPanel).toContain('SatinButton');
      expect(code, uiPanel).not.toMatch(/<button\b/);
      expect(code, uiPanel).not.toContain('backdrop-blur');
      expect(code, uiPanel).not.toMatch(/window\.(alert|confirm)\s*\(/);

      const hexes = code.match(/#[0-9A-Fa-f]{6}\b/g) || [];
      for (const hex of hexes) {
        if (uiPanel.endsWith('SettingsMorePanel.jsx') && hex.toUpperCase() === '#FFFFFF') continue;
        expect(APPROVED_COBALT_HEXES.has(hex.toUpperCase()), `Unapproved hex ${hex} in ${uiPanel}`).toBe(true);
      }
    }

    // Verify First-Load JS Budget protection: zero static imports of our new panels in cashier.js, settings.js, system-info.js, or dashboard.js
    for (const entryPage of [
      'pages/commander/cashier.js',
      'pages/commander/settings.js',
      'pages/commander/system-info.js',
      'pages/commander/dashboard.js',
    ]) {
      const entrySrc = read(entryPage);
      expect(entrySrc).not.toContain('AbandonedChipBagsPanel');
      expect(entrySrc).not.toContain('LanRelayReplayPanel');
      expect(entrySrc).not.toContain('GiftPassesPanel');
    }
  });
});
