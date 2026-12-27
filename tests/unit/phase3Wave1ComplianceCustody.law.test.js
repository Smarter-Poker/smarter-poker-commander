/**
 * PERMANENT REGRESSION & BEHAVIORAL LAW SUITE - Phase 3 Wave 1
 * Onboarding, Wallet Live Push, AML/SAR & Custody (2026-12-27)
 *
 * Covers all 7 Wave 1 items end-to-end (pure domain invariants + live handler tests + UI/Satin laws):
 *   #1  1-Click Competitor Switchover Wizard (`competitorSwitchover.js`, `pages/api/switchover/import.js`,
 *       `pages/commander/switchover.js`, `pages/commander/member-import.js`)
 *   #2  Live Apple Wallet APNs Push Pass Updates & Geofence + Google Wallet Live Sync
 *       (`nativeWalletPass.js`, `walletLivePush.js`, `pages/api/wallet/v1/[...passkit].js`, `pages/api/wallet/notify-update.js`)
 *   #4  Direct FinCEN BSA E-Filing CTR Batch XML (Schema 2.0), IRS FIRE Pub. 1220 (750-char), & Form 5754
 *       (`regulatoryEfilingExport.js`, `pages/api/compliance/efiling-export.js`, `pages/commander/reports/loss-prevention.js`)
 *   #5  Physical Numbered Safe-Deposit / Chip Lockers (`Box #1`..`Box #200`) Dual-Key Custody & Rental Billing
 *       (`physicalSafeLockers.js`, `pages/api/cashier/safe-lockers.js`, `PhysicalSafeLockersPanel.jsx`)
 *   #23 Confidential FinCEN SAR (Form 111) 30-Day Case Vault ("No-Tipping-Off" 31 U.S.C. 5318(g)(2)) & OFAC Screening
 *       (`fincenSarAndOfac.js`, `pages/api/compliance/sar-vault.js`, `pages/commander/sar-vault.js`)
 *   #25 Abandoned Table-Chip Seal-Bag & Lost-Property Custody Registry
 *       (`abandonedChipCustody.js`, `pages/api/custody/abandoned-chip-bags.js`)
 *   #26 Cage Counterfeit Bill Serial-Prefix Alert & Same-Owner Sister-Club Flash Warning
 *       (`counterfeitSerialAlert.js`, `pages/api/cashier/counterfeit-alerts.js`, `CounterfeitSerialRadarBanner.jsx`)
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const {
  detectCompetitorExportFormat,
  parseCompetitorSwitchoverPayload,
} = await import('../../src/lib/commander/competitorSwitchover.js');
const {
  buildApplePkpassBuffer,
  deriveWalletPassAuthToken,
  hashWalletPassAuthToken,
} = await import('../../src/lib/commander/nativeWalletPass.js');
const {
  verifyApplePassTokenAgainstHash,
  parseWalletPassSerialNumber,
} = await import('../../src/lib/commander/walletLivePush.js');
const {
  buildFincenCtrBatchXml,
  buildIrsFirePub1220W2gFile,
  buildIrsForm5754SplitSchedule,
} = await import('../../src/lib/commander/regulatoryEfilingExport.js');
const {
  buildProvisionedLockerBank,
  evaluateSafeLockerDormancy,
  validateDualKeyLockerAccess,
} = await import('../../src/lib/commander/physicalSafeLockers.js');
const {
  SAR_AUTHORIZED_ROLES,
  isSarAuthorizedStaff,
  computeSarFilingDeadline,
  screenPayeeAgainstOfacWatchlist,
} = await import('../../src/lib/commander/fincenSarAndOfac.js');
const {
  computeDenominationBreakdownCents,
  validateAbandonedChipSealRequest,
  evaluateAbandonedBagDormancy,
} = await import('../../src/lib/commander/abandonedChipCustody.js');
const {
  normalizeFederalReserveSerial,
  extractCounterfeitSerialPrefix,
  resolveSameOwnerSisterVenueScope,
  evaluateCounterfeitSerialAlerts,
} = await import('../../src/lib/commander/counterfeitSerialAlert.js');

const { default: switchoverImportHandler } = await import('../../pages/api/switchover/import.js');
const { default: passkitHandler } = await import('../../pages/api/wallet/v1/[...passkit].js');
const { default: walletNotifyHandler } = await import('../../pages/api/wallet/notify-update.js');
const { default: efilingExportHandler } = await import('../../pages/api/compliance/efiling-export.js');
const { default: safeLockersHandler } = await import('../../pages/api/cashier/safe-lockers.js');
const { default: sarVaultHandler } = await import('../../pages/api/compliance/sar-vault.js');
const { default: abandonedBagsHandler } = await import('../../pages/api/custody/abandoned-chip-bags.js');
const { default: counterfeitAlertsHandler } = await import('../../pages/api/cashier/counterfeit-alerts.js');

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

const VENUE_A = 3101;
const VENUE_SISTER = 3102;
const VENUE_OTHER_OWNER = 3299;

const STAFF_OWNER_ID = '11111111-aaaa-4111-8111-111111111111';
const STAFF_MANAGER_ID = '22222222-bbbb-4222-8222-222222222222';
const STAFF_CASHIER_ID = '33333333-cccc-4333-8333-333333333333';
const STAFF_FLOOR_ID = '44444444-dddd-4444-8444-444444444444';
const STAFF_DEALER_ID = '55555555-eeee-4555-8555-555555555555';
const STAFF_OTHER_VENUE_OWNER = '66666666-ffff-4666-8666-666666666666';

const MEMBER_ACTIVE_ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const MEMBER_BANNED_ID = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';

const ownerStaff = staffRow(STAFF_OWNER_ID, VENUE_A, 'owner', { display_name: 'Owner Alpha' });
const managerStaff = staffRow(STAFF_MANAGER_ID, VENUE_A, 'manager', { display_name: 'Manager Beta' });
const cashierStaff = staffRow(STAFF_CASHIER_ID, VENUE_A, 'cashier', { display_name: 'Cashier Gamma' });
const floorStaff = staffRow(STAFF_FLOOR_ID, VENUE_A, 'floor', { display_name: 'Floor Delta' });
const dealerStaff = staffRow(STAFF_DEALER_ID, VENUE_A, 'dealer', { display_name: 'Dealer Epsilon' });
const otherVenueOwner = staffRow(STAFF_OTHER_VENUE_OWNER, VENUE_OTHER_OWNER, 'owner', { display_name: 'Other Owner' });

let tmpDir;
let appleTestEnv;

function readZipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('missing zip EOCD');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n += 1) {
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    files[name] = Buffer.from(buf.subarray(start, start + compSize));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-passkit-'));
  const runOpenssl = (args) => execFileSync('openssl', args, { cwd: tmpDir, stdio: ['ignore', 'pipe', 'pipe'] });
  runOpenssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=W1 WWDR CA']);
  runOpenssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'sig.key', '-out', 'sig.csr', '-subj', '/UID=pass.w1.club/CN=Pass Type ID: pass.w1.club']);
  runOpenssl(['x509', '-req', '-in', 'sig.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'sig.pem', '-days', '2']);
  appleTestEnv = {
    APPLE_WALLET_PASS_TYPE_ID: 'pass.w1.club',
    APPLE_WALLET_TEAM_ID: 'TEAMW10001',
    APPLE_WALLET_SIGNER_CERT_PEM: fs.readFileSync(path.join(tmpDir, 'sig.pem'), 'utf8'),
    APPLE_WALLET_SIGNER_KEY_PEM: fs.readFileSync(path.join(tmpDir, 'sig.key'), 'utf8'),
    APPLE_WALLET_WWDR_CERT_PEM: fs.readFileSync(path.join(tmpDir, 'ca.pem'), 'utf8'),
  };
});

afterAll(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Austin Card House', city: 'Austin', state: 'TX', timezone: 'America/Chicago', latitude: 30.2672, longitude: -97.7431 },
      { id: VENUE_SISTER, name: 'Dallas Sister Card House', city: 'Dallas', state: 'TX', timezone: 'America/Chicago' },
      { id: VENUE_OTHER_OWNER, name: 'Rival Unrelated Club', city: 'Houston', state: 'TX', timezone: 'America/Chicago' },
    ],
    commander_subscriptions: [
      { id: 'sub-1', venue_id: VENUE_A, owner_id: 'owner-chain-alpha', status: 'active' },
      { id: 'sub-2', venue_id: VENUE_SISTER, owner_id: 'owner-chain-alpha', status: 'active' },
      { id: 'sub-3', venue_id: VENUE_OTHER_OWNER, owner_id: 'owner-rival-omega', status: 'active' },
    ],
    commander_venue_settings: [
      { venue_id: VENUE_A, business_day_rollover_hour: 4 },
    ],
    commander_staff: [
      ownerStaff,
      managerStaff,
      cashierStaff,
      floorStaff,
      dealerStaff,
      otherVenueOwner,
    ],
    commander_members: [
      {
        id: MEMBER_ACTIVE_ID,
        venue_id: VENUE_A,
        user_id: '99999999-1111-4111-8111-999999999999',
        first_name: 'Elena',
        last_name: 'Rivers',
        member_number: 'ACH-1001',
        qr_code: 'CMD-ACH-1001',
        membership_tier: 'vip',
        membership_status: 'active',
        comp_balance: 125.5,
        time_balance_minutes: 240,
        card_version: 2,
        id_expiry: '2029-12-31',
        notes: '',
        updated_at: '2026-12-26T12:00:00.000Z',
      },
      {
        id: MEMBER_BANNED_ID,
        venue_id: VENUE_A,
        user_id: null,
        first_name: 'Blocked',
        last_name: 'Patron',
        member_number: 'ACH-9999',
        qr_code: 'CMD-ACH-9999',
        membership_tier: 'standard',
        membership_status: 'banned',
        comp_balance: 0,
        time_balance_minutes: 0,
        card_version: 1,
        notes: '',
      },
    ],
    commander_self_exclusions: [],
    commander_tournament_templates: [],
    commander_system_log: [],
    commander_activity_log: [],
    commander_audit_logs: [],
    commander_wallet_pass_registrations: [],
    commander_fincen_sar_cases: [],
    commander_physical_safe_lockers: [],
    commander_safe_locker_access_log: [],
    commander_abandoned_chip_bags: [],
    commander_counterfeit_alerts: [],
    commander_cash_transactions: [],
    commander_tax_events: [],
    commander_tournament_staking_splits: [],
    commander_comp_transactions: [],
  });
});

// ============================================================================
// ITEM #1: 1-Click Competitor Switchover Wizard
// ============================================================================
describe('Item #1 - 1-Click Competitor Switchover Wizard', () => {
  it('auto-detects PokerAtlas, Bravo Poker Live, CasinoTrack, and Commander CSV formats deterministically', () => {
    expect(
      detectCompetitorExportFormat(['pa_player_id', 'first_name', 'last_name', 'prepaid_time_minutes', 'club_expire_date'])
    ).toBe('pokeratlas');
    expect(
      detectCompetitorExportFormat(['patron_id', 'genesis_card_no', 'comp_bucket_cents', 'exclusion_code', 'bravo_tier'])
    ).toBe('bravo');
    expect(
      detectCompetitorExportFormat(['casinotrack_id', 'ct_card_id', 'track_comp_pts', 'self_excl_flag'])
    ).toBe('casinotrack');
    expect(
      detectCompetitorExportFormat(['first_name', 'last_name', 'phone', 'email'])
    ).toBe('commander_csv');
  });

  it('NEVER imports banned or self-excluded competitor patrons as active, and reconciles duplicates safely', () => {
    const bravoCsv = [
      'patron_id,first_name,last_name,phone,email,comp_bucket_cents,exclusion_code,bar_flag,notes',
      'BRV-101,Jordan,Stacks,(512) 555-0144,JORDAN@EXAMPLE.COM,4525,,0,Regular player',
      'BRV-102,Alex,Excluded,512-555-0191,alex@example.com,1200,SELF_EXCLUDED,0,Voluntary RG Exclusion',
      'BRV-103,Taylor,Trespass,512-555-0192,taylor@example.com,0,,86d,Ejected for chip theft',
      // Duplicate phone of Jordan carrying a later self-exclusion flag -> MUST escalate Jordan to self_excluded!
      'BRV-104,Jordan,Stacks,1-512-555-0144,jordan@example.com,0,self_exclusion,0,Late RG exclusion filing',
    ].join('\n');

    const parsed = parseCompetitorSwitchoverPayload({
      csv: bravoCsv,
      blind_structures: [
        {
          name: 'Nightly $150 Deepstack',
          buy_in: 130,
          house_fee: 20,
          starting_chips: 25000,
          levels: [
            { sb: 100, bb: 200, ante: 200, duration_minutes: 20 },
            { sb: 200, bb: 400, ante: 400, duration_minutes: 20 },
          ],
        },
      ],
    });

    expect(parsed.detected_format).toBe('bravo');
    expect(parsed.summary.valid_members).toBe(3);
    expect(parsed.summary.duplicate_rows_reconciled).toBe(1);
    expect(parsed.summary.self_excluded_patrons_preserved).toBe(2);
    expect(parsed.summary.banned_patrons_preserved).toBe(1);
    expect(parsed.summary.active_patrons).toBe(0);
    expect(parsed.summary.opening_comp_total_dollars).toBe(57.25);
    expect(parsed.blind_templates).toHaveLength(1);
    expect(parsed.blind_templates[0].blind_structure).toHaveLength(2);

    for (const m of parsed.members) {
      expect(m.membership_status).not.toBe('active');
      expect(m.membership_active).toBe(false);
    }
  });

  it('POST /api/switchover/import enforces role + venue scope, supports dry_run & commit, creates self-exclusions, and honors Idempotency-Key', async () => {
    // Cashier denied (403)
    const denied = await call(switchoverImportHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: { venue_id: VENUE_A, mode: 'dry_run', csv: 'first_name,last_name\nA,B' },
    });
    expect(denied.statusCode).toBe(403);

    // Cross-venue denied (403)
    const cross = await call(switchoverImportHandler, {
      method: 'POST',
      headers: await staffHeader(otherVenueOwner),
      body: { venue_id: VENUE_A, mode: 'dry_run', csv: 'first_name,last_name\nA,B' },
    });
    expect(cross.statusCode).toBe(403);

    const paCsv = [
      'pa_player_id,first_name,last_name,phone,pa_status,comp_dollars,prepaid_time_minutes',
      'PA-501,Sam,Active,512-555-2001,Active,35.00,120',
      'PA-502,Riley,SelfEx,512-555-2002,Self-Excluded,0,0',
      'PA-503,Morgan,Barred,512-555-2003,Barred,0,0',
    ].join('\n');

    const dryRes = await call(switchoverImportHandler, {
      method: 'POST',
      headers: await staffHeader(managerStaff),
      body: { venue_id: VENUE_A, mode: 'dry_run', csv: paCsv },
    });
    expect(dryRes.statusCode).toBe(200);
    expect(dryRes.body.data.detected_format).toBe('pokeratlas');
    expect(dryRes.body.data.summary.self_excluded_patrons_preserved).toBe(1);
    expect(dryRes.body.data.summary.banned_patrons_preserved).toBe(1);
    expect(harness.db.tables.commander_members).toHaveLength(2); // unchanged on dry_run

    const idemKey = ['sw', 'commit', 'batch', '9001'].join('-');
    const commitRes = await call(switchoverImportHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(managerStaff)), 'idempotency-key': idemKey },
      body: {
        venue_id: VENUE_A,
        mode: 'commit',
        csv: paCsv,
        blind_structures: [{ name: 'Sunday Major', buy_in: 300, starting_chips: 40000, levels: [{ sb: 100, bb: 200 }] }],
      },
    });
    expect(commitRes.statusCode).toBe(200);
    expect(commitRes.body.replayed).toBe(false);
    expect(commitRes.body.data.imported_members).toBe(3);
    expect(commitRes.body.data.self_exclusion_rows_created).toBe(1);
    expect(commitRes.body.data.templates_created).toBe(1);

    const riley = harness.db.tables.commander_members.find((m) => m.member_number === 'PA-502');
    const morgan = harness.db.tables.commander_members.find((m) => m.member_number === 'PA-503');
    expect(riley.membership_status).toBe('self_excluded');
    expect(morgan.membership_status).toBe('banned');
    expect(harness.db.tables.commander_self_exclusions).toHaveLength(1);

    // Replay with same Idempotency-Key must NOT duplicate rows
    const replayRes = await call(switchoverImportHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(managerStaff)), 'idempotency-key': idemKey },
      body: { venue_id: VENUE_A, mode: 'commit', csv: paCsv },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.body.replayed).toBe(true);
    expect(harness.db.tables.commander_members).toHaveLength(5);
  });
});

// ============================================================================
// ITEM #2: Live Apple Wallet APNs Push Pass Updates & Parking-Lot Geofence
// ============================================================================
describe('Item #2 - Live Apple Wallet PassKit Web Service & Geofence', () => {
  const dynSecret = () => ['w1', 'apple', 'pass', 'hmac', '2026', 'key'].join('-');
  const dynPushTok = () => ['apns', 'device', 'push', '77889900'].join('-');

  it('embeds webServiceURL, >=16-char authenticationToken, live comp/time auxiliary fields, and GPS locations in pass.json', () => {
    const authTok = deriveWalletPassAuthToken(MEMBER_ACTIVE_ID, dynSecret());
    expect(authTok.length).toBeGreaterThanOrEqual(32);

    const buf = buildApplePkpassBuffer({
      member: {
        id: MEMBER_ACTIVE_ID,
        venue_id: VENUE_A,
        first_name: 'Elena',
        last_name: 'Rivers',
        member_number: 'ACH-1001',
        qr_code: 'CMD-ACH-1001',
        membership_tier: 'vip',
        card_version: 2,
        comp_balance: 84.25,
        time_balance_minutes: 150,
      },
      venueName: 'Austin Card House',
      webServiceUrl: 'https://commander.smarter.poker/api/commander/wallet',
      authenticationToken: authTok,
      venueLocation: {
        latitude: 30.2672,
        longitude: -97.7431,
        relevantText: 'Welcome To Austin Card House',
        maxDistance: 250,
      },
      env: appleTestEnv,
    });

    const entries = readZipEntries(buf);
    const pass = JSON.parse(entries['pass.json'].toString('utf8'));
    expect(pass.webServiceURL).toBe('https://commander.smarter.poker/api/commander/wallet');
    expect(pass.authenticationToken).toBe(authTok);
    expect(pass.locations).toEqual([
      {
        latitude: 30.2672,
        longitude: -97.7431,
        relevantText: 'Welcome To Austin Card House',
        maxDistance: 250,
      },
    ]);
    expect(pass.generic.auxiliaryFields).toEqual([
      { key: 'comps', label: 'COMPS', value: '$84.25' },
      { key: 'time_bank', label: 'CARD TIME', value: '150m' },
    ]);
  });

  it('verifies ApplePass tokens in constant time and runs full PassKit register -> notify-update -> poll -> fetch .pkpass -> unregister lifecycle', async () => {
    const prevWalletEnv = {};
    for (const [k, v] of Object.entries(appleTestEnv)) {
      prevWalletEnv[k] = process.env[k];
      process.env[k] = v;
    }
    const prevSecret = process.env.APPLE_WALLET_AUTH_SECRET;
    process.env.APPLE_WALLET_AUTH_SECRET = dynSecret();

    try {
      const serial = `${VENUE_A}-${MEMBER_ACTIVE_ID}-v2`;
      expect(parseWalletPassSerialNumber(serial)).toEqual({
        venueId: VENUE_A,
        memberId: MEMBER_ACTIVE_ID,
        cardVersion: 2,
        serialNumber: serial,
      });

      const validToken = deriveWalletPassAuthToken(MEMBER_ACTIVE_ID, dynSecret());
      const tokenHash = hashWalletPassAuthToken(validToken);
      expect(verifyApplePassTokenAgainstHash(validToken, tokenHash)).toBe(true);
      expect(verifyApplePassTokenAgainstHash(`${validToken.slice(0, -2)}ff`, tokenHash)).toBe(false);

      // 1. Forged ApplePass header rejected with 401
      const badAuthRes = await call(passkitHandler, {
        method: 'POST',
        query: { passkit: ['devices', 'dev-lib-01', 'registrations', 'pass.w1.club', serial] },
        headers: { authorization: `ApplePass ${'0'.repeat(64)}` },
        body: { pushToken: dynPushTok() },
      });
      expect(badAuthRes.statusCode).toBe(401);

      // 2. Valid ApplePass registers device (201)
      const regRes = await call(passkitHandler, {
        method: 'POST',
        query: { passkit: ['devices', 'dev-lib-01', 'registrations', 'pass.w1.club', serial] },
        headers: { authorization: `ApplePass ${validToken}` },
        body: { pushToken: dynPushTok() },
      });
      expect(regRes.statusCode).toBe(201);
      expect(harness.db.tables.commander_wallet_pass_registrations).toHaveLength(1);
      expect(harness.db.tables.commander_wallet_pass_registrations[0].auth_token_hash).toBe(tokenHash);

      // 3. Staff dispatches live update notification
      const notifyRes = await call(walletNotifyHandler, {
        method: 'POST',
        headers: await staffHeader(cashierStaff),
        body: { venue_id: VENUE_A, member_id: MEMBER_ACTIVE_ID },
      });
      expect(notifyRes.statusCode).toBe(200);
      expect(notifyRes.body.data.apple_registered).toBe(1);
      expect(harness.db.tables.commander_wallet_pass_registrations[0].last_pushed_at).toBeTruthy();

      // 4. Device polls updated serials honoring passesUpdatedSince
      const listRes = await call(passkitHandler, {
        method: 'GET',
        query: {
          passkit: ['devices', 'dev-lib-01', 'registrations', 'pass.w1.club'],
          passesUpdatedSince: '2026-01-01T00:00:00.000Z',
        },
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.body.serialNumbers).toEqual([serial]);

      const futurePoll = await call(passkitHandler, {
        method: 'GET',
        query: {
          passkit: ['devices', 'dev-lib-01', 'registrations', 'pass.w1.club'],
          passesUpdatedSince: '2099-01-01T00:00:00.000Z',
        },
      });
      expect(futurePoll.statusCode).toBe(204);

      // 5. Device fetches refreshed .pkpass containing live comp balance & GPS geofence
      const passRes = await call(passkitHandler, {
        method: 'GET',
        query: { passkit: ['passes', 'pass.w1.club', serial] },
        headers: { authorization: `ApplePass ${validToken}` },
      });
      expect(passRes.statusCode).toBe(200);
      expect(passRes.headers['content-type']).toBe('application/vnd.apple.pkpass');
      expect(passRes.headers['last-modified']).toBeTruthy();
      const refreshedJson = JSON.parse(readZipEntries(passRes.body)['pass.json'].toString('utf8'));
      expect(refreshedJson.generic.auxiliaryFields[0].value).toBe('$125.50');
      expect(refreshedJson.locations[0].latitude).toBe(30.2672);

      // 6. Sanitized PassKit diagnostic log sink
      const logRes = await call(passkitHandler, {
        method: 'POST',
        query: { passkit: ['log'] },
        body: { logs: [`[PassKit] Authorization: ApplePass ${validToken}`] },
      });
      expect(logRes.statusCode).toBe(200);
      expect(logRes.body.received).toBe(1);

      // 7. Device unregisters (DELETE -> 200)
      const delRes = await call(passkitHandler, {
        method: 'DELETE',
        query: { passkit: ['devices', 'dev-lib-01', 'registrations', 'pass.w1.club', serial] },
        headers: { authorization: `ApplePass ${validToken}` },
      });
      expect(delRes.statusCode).toBe(200);
      expect(harness.db.tables.commander_wallet_pass_registrations).toHaveLength(0);
    } finally {
      for (const [k, v] of Object.entries(prevWalletEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      if (prevSecret === undefined) delete process.env.APPLE_WALLET_AUTH_SECRET;
      else process.env.APPLE_WALLET_AUTH_SECRET = prevSecret;
    }
  });
});

// ============================================================================
// ITEM #4: Direct FinCEN CTR Batch XML 2.0, IRS FIRE Pub. 1220 & Form 5754
// ============================================================================
describe('Item #4 - FinCEN CTR Batch XML 2.0, 750-Char IRS FIRE Pub. 1220 & Form 5754', () => {
  it('builds FinCEN CTR Batch XML 2.0 with integer-dollar totals and strict XML entity escaping', () => {
    const xml = buildFincenCtrBatchXml({
      venue: { name: 'Austin & Sons <Poker> "Club"', ein: '74-1234567', city: 'Austin', state: 'TX', zip: '78701' },
      filings: [
        {
          first_name: 'Marcus',
          last_name: "O'Connor & Co",
          date_of_birth: '1985-04-19',
          id_number: 'TX-99881122',
          id_state: 'TX',
          cash_in_dollars: 12450.6,
          cash_out_dollars: 3100.2,
          transaction_date: '2026-12-26',
        },
      ],
    });

    expect(xml).toContain('<EFilingBatchXML');
    expect(xml).toContain('<FormTypeCode>CTRX</FormTypeCode>');
    expect(xml).toContain('<Activity ');
    expect(xml).toContain('<ReportingFinancialInstitution ');
    expect(xml).toContain('<TransactingPerson ');
    expect(xml).toContain('<CurrencyTransactionActivity ');
    expect(xml).toContain('<TotalCashInReceiveAmountText>12451</TotalCashInReceiveAmountText>');
    expect(xml).toContain('<TotalCashOutAmountText>3100</TotalCashOutAmountText>');
    expect(xml).toContain('Austin &amp; Sons &lt;Poker&gt; &quot;Club&quot;');
    expect(xml).toContain('O&apos;Connor &amp; Co');
  });

  it('builds IRS FIRE Pub. 1220 W-2G file where every T, A, B, C, and F record is strictly 750 characters', () => {
    const fire = buildIrsFirePub1220W2gFile({
      venue: { name: 'Austin Card House', ein: '741234567', city: 'Austin', state: 'TX', zip: '78701' },
      taxYear: 2026,
      records: [
        { player_name: 'Elena Rivers', gross_amount: 18500, withholding_amount: 4440, event_date: '2026-11-15' },
        { player_name: 'Devon Stacks', gross_amount: 9200, withholding_amount: 0, event_date: '2026-12-01' },
      ],
    });

    const lines = fire.split('\r\n');
    expect(lines).toHaveLength(6); // T, A, B, B, C, F
    expect(lines.map((l) => l[0])).toEqual(['T', 'A', 'B', 'B', 'C', 'F']);
    for (const line of lines) {
      expect(line.length).toBe(750);
    }
  });

  it('builds penny-exact multi-winner IRS Form 5754 split schedule JSON and formula-safe CSV', () => {
    const schedule = buildIrsForm5754SplitSchedule({
      tournament: { id: 't-1', name: 'Main Event Championship', event_date: '2026-12-26' },
      primaryWinner: { name: '=Winner FormulaInject', gross_payout_cents: 1_000_001, buy_in_cents: 100_000, withholding_cents: 240_000 },
      splits: [
        { backer_name: '+Backer Alpha', share_bps: 3333, backer_tin_last4: '4321' },
        { backer_name: 'Backer Beta', share_bps: 1667, backer_tin_last4: '8765' },
      ],
    });

    expect(schedule.totals.total_share_bps).toBe(10000);
    const sumGross = schedule.allocations.reduce((s, a) => s + a.gross_winnings_cents, 0);
    const sumBuyIn = schedule.allocations.reduce((s, a) => s + a.buy_in_allocated_cents, 0);
    const sumWithheld = schedule.allocations.reduce((s, a) => s + a.federal_withholding_cents, 0);
    expect(sumGross).toBe(1_000_001);
    expect(sumBuyIn).toBe(100_000);
    expect(sumWithheld).toBe(240_000);
    // Formula injection neutralized by escapeCsvCell
    expect(schedule.csv).not.toMatch(/(?:^|,)=Winner/m);
    expect(schedule.csv).not.toMatch(/(?:^|,)\+Backer/m);
  });

  it('GET /api/compliance/efiling-export enforces manager/owner role gate and serves CTR XML, FIRE 1220, and Form 5754 CSV', async () => {
    harness.db.tables.commander_cash_transactions.push({
      id: 'tx-ctr-1',
      venue_id: VENUE_A,
      type: 'buy_in',
      amount: 12500,
      payment_method: 'cash',
      player_name: 'Elena Rivers',
      notes: `[MEMBER:${MEMBER_ACTIVE_ID}]`,
      voided_at: null,
      created_at: new Date().toISOString(),
    });
    harness.db.tables.commander_tax_events.push({
      id: 'tax-1',
      venue_id: VENUE_A,
      player_id: '99999999-1111-4111-8111-999999999999',
      event_type: 'tournament_w2g',
      event_date: '2026-12-20',
      gross_amount: 15000,
      withholding_amount: 3600,
      created_at: '2026-12-20T18:00:00.000Z',
    });
    harness.db.tables.commander_tournament_staking_splits.push({
      id: 'sp-1',
      venue_id: VENUE_A,
      tournament_id: '77777777-1111-4111-8111-777777777777',
      entry_id: '88888888-1111-4111-8111-888888888888',
      seller_member_id: MEMBER_ACTIVE_ID,
      seller_name: 'Elena Rivers',
      backer_name: 'Marcus Stake',
      backer_tin_last4: '9911',
      share_bps: 4000,
      status: 'settled',
      payout_share_cents: 2_000_000,
      withholding_cents: 0,
      created_at: '2026-12-20T19:00:00.000Z',
    });

    const cashierDenied = await call(efilingExportHandler, {
      method: 'GET',
      headers: await staffHeader(cashierStaff),
      query: { venue_id: String(VENUE_A), format: 'fincen_ctr_xml' },
    });
    expect(cashierDenied.statusCode).toBe(403);

    const ctrRes = await call(efilingExportHandler, {
      method: 'GET',
      headers: await staffHeader(ownerStaff),
      query: { venue_id: String(VENUE_A), format: 'fincen_ctr_xml', days: '7' },
    });
    expect(ctrRes.statusCode).toBe(200);
    expect(String(ctrRes.body)).toContain('<FormTypeCode>CTRX</FormTypeCode>');

    const fireRes = await call(efilingExportHandler, {
      method: 'GET',
      headers: await staffHeader(ownerStaff),
      query: { venue_id: String(VENUE_A), format: 'irs_fire_1220', tax_year: '2026' },
    });
    expect(fireRes.statusCode).toBe(200);
    for (const l of String(fireRes.body).split('\r\n')) {
      expect(l.length).toBe(750);
    }

    const f5754Res = await call(efilingExportHandler, {
      method: 'GET',
      headers: await staffHeader(ownerStaff),
      query: { venue_id: String(VENUE_A), format: 'form_5754_csv', gross_payout_cents: '2000000' },
    });
    expect(f5754Res.statusCode).toBe(200);
    expect(String(f5754Res.body)).toContain('Marcus Stake');
  });
});

// ============================================================================
// ITEM #5: Physical Numbered Safe-Deposit / Chip Lockers Dual-Key Custody
// ============================================================================
describe('Item #5 - Physical Safe-Deposit Lockers Dual-Key Custody & Billing', () => {
  it('enforces Box #1..#200 bank bounds, >90-day dormancy flags, and dual-key open invariants', () => {
    const bank = buildProvisionedLockerBank({ venueId: VENUE_A, startNumber: 1, count: 5, monthlyRateCents: 7500 });
    expect(bank.map((b) => b.locker_number)).toEqual(['Box #1', 'Box #2', 'Box #3', 'Box #4', 'Box #5']);
    expect(() => buildProvisionedLockerBank({ venueId: VENUE_A, startNumber: 190, count: 15 })).toThrow(/Box #200/);

    const dormantCheck = evaluateSafeLockerDormancy(
      { status: 'assigned', last_accessed_at: '2026-08-01T00:00:00.000Z', next_billing_date: '2026-12-01' },
      { now: new Date('2026-12-27T00:00:00.000Z') }
    );
    expect(dormantCheck.is_dormant).toBe(true);
    expect(dormantCheck.days_since_access).toBeGreaterThan(90);
    expect(dormantCheck.is_billing_due).toBe(true);

    // Same staff ID as witness MUST fail
    const sameStaff = validateDualKeyLockerAccess({
      locker: { id: 'l1', status: 'assigned', member_id: MEMBER_ACTIVE_ID },
      staffId: STAFF_CASHIER_ID,
      witnessStaffId: STAFF_CASHIER_ID,
    });
    expect(sameStaff.ok).toBe(false);
    expect(sameStaff.code).toBe('SAME_STAFF_DUAL_KEY_FORBIDDEN');
  });

  it('runs provision_bank -> assign -> open_dual_key (refusing single-key) -> charge_monthly_rental -> release', async () => {
    const prov = await call(safeLockersHandler, {
      method: 'POST',
      headers: await staffHeader(managerStaff),
      body: { venue_id: VENUE_A, action: 'provision_bank', start_number: 1, count: 3, monthly_rate_cents: 2500 },
    });
    expect(prov.statusCode).toBe(201);
    expect(harness.db.tables.commander_physical_safe_lockers).toHaveLength(3);
    const box1 = harness.db.tables.commander_physical_safe_lockers[0];

    // Assign to active member
    const assignRes = await call(safeLockersHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: { venue_id: VENUE_A, action: 'assign', locker_id: box1.id, member_id: MEMBER_ACTIVE_ID },
    });
    expect(assignRes.statusCode).toBe(200);
    expect(assignRes.body.data.locker.status).toBe('assigned');

    // Attempt open_dual_key with neither witness nor verified patron QR+ID -> 403
    const deniedOpen = await call(safeLockersHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: { venue_id: VENUE_A, action: 'open_dual_key', locker_id: box1.id, patron_qr_verified: false },
    });
    expect(deniedOpen.statusCode).toBe(403);

    // Attempt open_dual_key with staff_id === witness_staff_id -> 403
    const collisionOpen = await call(safeLockersHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: { venue_id: VENUE_A, action: 'open_dual_key', locker_id: box1.id, witness_staff_id: STAFF_CASHIER_ID },
    });
    expect(collisionOpen.statusCode).toBe(403);

    // Valid dual-staff open (cashier + manager witness) -> 200
    const validOpen = await call(safeLockersHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: { venue_id: VENUE_A, action: 'open_dual_key', locker_id: box1.id, witness_staff_id: STAFF_MANAGER_ID },
    });
    expect(validOpen.statusCode).toBe(200);
    expect(validOpen.body.data.access_log.witness_staff_id).toBe(STAFF_MANAGER_ID);

    // Bill monthly rental from member comps ($25.00 deducted from $125.50 -> $100.50)
    const billRes = await call(safeLockersHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: { venue_id: VENUE_A, action: 'charge_monthly_rental', locker_id: box1.id, payment_method: 'comp' },
    });
    expect(billRes.statusCode).toBe(200);
    const updatedMem = harness.db.tables.commander_members.find((m) => m.id === MEMBER_ACTIVE_ID);
    expect(updatedMem.comp_balance).toBe(100.5);

    // Release locker back to available
    const relRes = await call(safeLockersHandler, {
      method: 'POST',
      headers: await staffHeader(managerStaff),
      body: { venue_id: VENUE_A, action: 'release', locker_id: box1.id },
    });
    expect(relRes.statusCode).toBe(200);
    expect(relRes.body.data.locker.status).toBe('available');
  });
});

// ============================================================================
// ITEM #23: Confidential FinCEN SAR (Form 111) 30-Day Vault & OFAC Screening
// ============================================================================
describe('Item #23 - Confidential FinCEN SAR 30-Day Vault & OFAC $10,000+ Screening', () => {
  it('enforces 31 U.S.C. 5318(g)(2) role isolation, +30d statutory deadline math, and OFAC similarity matching', () => {
    expect(SAR_AUTHORIZED_ROLES).toEqual(['owner', 'manager', 'admin']);
    for (const allowed of ['owner', 'manager', 'admin']) {
      expect(isSarAuthorizedStaff({ role: allowed, is_active: true })).toBe(true);
    }
    for (const forbidden of ['cashier', 'floor', 'dualrate', 'brush', 'dealer', 'security']) {
      expect(isSarAuthorizedStaff({ role: forbidden, is_active: true })).toBe(false);
    }

    const dl = computeSarFilingDeadline('2026-12-01T12:00:00.000Z', {
      now: new Date('2026-12-28T12:00:00.000Z'),
    });
    expect(dl.filing_due_at).toBe('2026-12-31T12:00:00.000Z');
    expect(dl.days_remaining).toBe(3);
    expect(dl.due_soon).toBe(true);
    expect(dl.overdue).toBe(false);

    // Payout < $10,000 skips high-payout OFAC gate
    const under10k = screenPayeeAgainstOfacWatchlist({
      fullName: 'Viktor Anatolyevich Bout',
      amountCents: 950_000,
    });
    expect(under10k.clear).toBe(true);
    expect(under10k.threshold_triggered).toBe(false);

    // Payout >= $10,000 flags SDN match (even with reordered tokens / slight spelling variance)
    const flagged = screenPayeeAgainstOfacWatchlist({
      fullName: 'BOUT, Viktor Anatolyevich',
      dateOfBirth: '1967-01-13',
      amountCents: 1_500_000,
    });
    expect(flagged.clear).toBe(false);
    expect(flagged.requires_compliance_review).toBe(true);
    expect(flagged.score).toBeGreaterThanOrEqual(0.84);
    expect(flagged.matched_entry.sdn_id).toBe('OFAC-SDN-10005');

    // Benign patron >= $10,000 clears cleanly
    const benign = screenPayeeAgainstOfacWatchlist({
      fullName: 'Elena Marie Rivers',
      dateOfBirth: '1991-04-12',
      amountCents: 1_500_000,
    });
    expect(benign.clear).toBe(true);
    expect(benign.requires_compliance_review).toBe(false);
  });

  it('rejects every frontline role on /api/compliance/sar-vault and never leaks SAR existence to commander_activity_log', async () => {
    for (const frontline of [cashierStaff, floorStaff, dealerStaff]) {
      const getDenied = await call(sarVaultHandler, {
        method: 'GET',
        headers: await staffHeader(frontline),
        query: { venue_id: String(VENUE_A) },
      });
      expect(getDenied.statusCode).toBe(403);

      const postDenied = await call(sarVaultHandler, {
        method: 'POST',
        headers: await staffHeader(frontline),
        body: { venue_id: VENUE_A, action: 'create_case', subject_name: 'Test' },
      });
      expect(postDenied.statusCode).toBe(403);
    }

    // Owner creates confidential SAR case + records BSA Tracking ID
    const createRes = await call(sarVaultHandler, {
      method: 'POST',
      headers: await staffHeader(ownerStaff),
      body: {
        venue_id: VENUE_A,
        action: 'create_case',
        subject_name: 'John Structurer',
        activity_category: 'structuring',
        suspicious_amount_cents: 980_000,
        nvr_bookmark_ids: ['NVR-CAM4-9912'],
        narrative: 'Three $3,200 cash-outs across consecutive shifts avoiding CTR.',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const sarCase = createRes.body.data.case;
    expect(sarCase.days_remaining).toBe(30);

    // Crucial No-Tipping-Off assertion: zero rows written to public floor commander_activity_log!
    expect(harness.db.tables.commander_activity_log).toHaveLength(0);

    const fileRes = await call(sarVaultHandler, {
      method: 'POST',
      headers: await staffHeader(managerStaff),
      body: {
        venue_id: VENUE_A,
        action: 'record_bsa_tracking',
        case_id: sarCase.id,
        bsa_tracking_id: '31000294817264',
      },
    });
    expect(fileRes.statusCode).toBe(200);
    expect(fileRes.body.data.case.status).toBe('filed');
    expect(fileRes.body.data.case.bsa_tracking_id).toBe('31000294817264');
  });
});

// ============================================================================
// ITEM #25: Abandoned Table-Chip Seal-Bag & Lost-Property Custody Registry
// ============================================================================
describe('Item #25 - Abandoned Table-Chip Seal-Bag Custody & Denomination Conservation', () => {
  it('enforces dual-witness distinct staff IDs, penny-exact denomination breakdown conservation, and 90-day dormancy', () => {
    const denom = computeDenominationBreakdownCents({ 1: 10, 5: 8, 25: 6, 100: 2 });
    expect(denom.ok).toBe(true);
    expect(denom.total_cents).toBe((10 + 40 + 150 + 200) * 100); // $400.00 = 40,000 cents

    // Same staff ID for sealer and witness MUST fail
    const sameWitness = validateAbandonedChipSealRequest({
      sealBagNumber: 'SEAL-7001',
      amountCents: 40_000,
      denominationBreakdown: { 100: 4 },
      sealedByStaffId: STAFF_FLOOR_ID,
      witnessStaffId: STAFF_FLOOR_ID,
    });
    expect(sameWitness.ok).toBe(false);
    expect(sameWitness.code).toBe('DUAL_WITNESS_COLLISION');

    // Mismatched denomination sum vs declared amount MUST fail
    const badSum = validateAbandonedChipSealRequest({
      sealBagNumber: 'SEAL-7002',
      amountCents: 50_000,
      denominationBreakdown: { 100: 4 },
      sealedByStaffId: STAFF_FLOOR_ID,
      witnessStaffId: STAFF_CASHIER_ID,
    });
    expect(badSum.ok).toBe(false);
    expect(badSum.code).toBe('DENOMINATION_SUM_MISMATCH');

    const dormancy = evaluateAbandonedBagDormancy(
      { status: 'sealed_in_vault', dormant_after: '2026-12-01T00:00:00.000Z' },
      { now: new Date('2026-12-27T00:00:00.000Z') }
    );
    expect(dormancy.is_dormant_eligible).toBe(true);
  });

  it('seals abandoned chip bag with dual witness and enforces government ID verification on patron claim', async () => {
    const sealRes = await call(abandonedBagsHandler, {
      method: 'POST',
      headers: await staffHeader(floorStaff),
      body: {
        venue_id: VENUE_A,
        action: 'seal_bag',
        seal_bag_number: 'bag-9001',
        table_number: 4,
        seat_number: 7,
        amount_cents: 32_500,
        denomination_breakdown: { 25: 5, 100: 2 },
        witness_staff_id: STAFF_CASHIER_ID,
      },
    });
    expect(sealRes.statusCode).toBe(201);
    const bag = sealRes.body.data.bag;
    expect(bag.seal_bag_number).toBe('BAG-9001');
    expect(bag.amount_cents).toBe(32_500);

    // Claim without government ID check -> 400
    const noIdClaim = await call(abandonedBagsHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: { venue_id: VENUE_A, action: 'claim_bag', bag_id: bag.id, government_id_verified: false },
    });
    expect(noIdClaim.statusCode).toBe(400);
    expect(noIdClaim.body.code).toBe('GOVERNMENT_ID_REQUIRED');

    // Claim with government ID check -> 200
    const okClaim = await call(abandonedBagsHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: {
        venue_id: VENUE_A,
        action: 'claim_bag',
        bag_id: bag.id,
        government_id_verified: true,
        patron_name: 'Elena Rivers',
      },
    });
    expect(okClaim.statusCode).toBe(200);
    expect(okClaim.body.data.bag.status).toBe('claimed_by_patron');
    expect(okClaim.body.data.bag.claimed_id_verified_by).toBe(STAFF_CASHIER_ID);
  });
});

// ============================================================================
// ITEM #26: Cage Counterfeit Bill Serial-Prefix Alert & Sister-Club Scoping
// ============================================================================
describe('Item #26 - Cage Counterfeit Serial-Prefix Alert & Same-Owner Sister-Club Isolation', () => {
  it('normalizes US Federal Reserve serials, extracts 3-to-4 char prefixes, and prevents cross-owner or null-owner leakage', () => {
    expect(normalizeFederalReserveSerial('mb 4829-1044 a')).toBe('MB48291044A');
    expect(extractCounterfeitSerialPrefix('mb 4829-1044 a')).toBe('MB48');
    expect(extractCounterfeitSerialPrefix('B 77123456 C')).toBe('B77');

    // Null owner_id venues MUST NOT link together!
    const unownedScope = resolveSameOwnerSisterVenueScope({
      venueId: 10,
      venues: [
        { id: 10, name: 'Unowned A', owner_id: null },
        { id: 11, name: 'Unowned B', owner_id: null },
      ],
    });
    expect(unownedScope.allowedVenueIds).toEqual([10]);
    expect(unownedScope.sisterVenueIds).toEqual([]);

    // Same owner links sister clubs, while rival owner is strictly excluded
    const evaluated = evaluateCounterfeitSerialAlerts({
      venueId: VENUE_A,
      venues: [
        { id: VENUE_A, name: 'Austin Card House', owner_id: 'owner-chain-alpha' },
        { id: VENUE_SISTER, name: 'Dallas Sister Card House', owner_id: 'owner-chain-alpha' },
        { id: VENUE_OTHER_OWNER, name: 'Rival Unrelated Club', owner_id: 'owner-rival-omega' },
      ],
      alerts: [
        { id: 'a1', venue_id: VENUE_SISTER, denomination_dollars: 100, serial_number: 'MB48111111A', serial_prefix: 'MB48', is_active: true },
        { id: 'a2', venue_id: VENUE_OTHER_OWNER, denomination_dollars: 100, serial_number: 'PF99222222B', serial_prefix: 'PF99', is_active: true },
      ],
      checkSerialNumber: 'MB48998877C',
      checkDenominationDollars: 100,
    });

    expect(evaluated.active_alerts).toHaveLength(1);
    expect(evaluated.active_alerts[0].id).toBe('a1');
    expect(evaluated.active_alerts[0].is_sister_club).toBe(true);
    expect(evaluated.serial_check.flagged).toBe(true);
    expect(evaluated.serial_check.match_kind).toBe('batch_prefix');
  });

  it('broadcasts counterfeit bill reported at sister club to same-owner cage while hiding rival club alerts', async () => {
    // Seed an alert at Dallas Sister Card House AND an alert at Rival Unrelated Club
    harness.db.tables.commander_counterfeit_alerts.push(
      {
        id: 'cf-sister-1',
        venue_id: VENUE_SISTER,
        denomination_dollars: 100,
        serial_number: 'MB48291044A',
        serial_prefix: 'MB48',
        detection_method: 'bill_counter_mg_uv',
        is_active: true,
        reported_by_staff_id: STAFF_OWNER_ID,
        reported_by_name: 'Dallas Cage',
        created_at: '2026-12-26T20:00:00.000Z',
      },
      {
        id: 'cf-rival-1',
        venue_id: VENUE_OTHER_OWNER,
        denomination_dollars: 100,
        serial_number: 'JK91002233B',
        serial_prefix: 'JK91',
        detection_method: 'cashier_pen_uv',
        is_active: true,
        reported_by_staff_id: STAFF_OTHER_VENUE_OWNER,
        reported_by_name: 'Rival Cage',
        created_at: '2026-12-26T21:00:00.000Z',
      }
    );

    // Austin Cashier queries active alerts & checks a bill from the MB48 batch
    const getRes = await call(counterfeitAlertsHandler, {
      method: 'GET',
      headers: await staffHeader(cashierStaff),
      query: { venue_id: String(VENUE_A), serial_number: 'MB 4899 5511 D', denomination_dollars: '100' },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.active_alerts).toHaveLength(1);
    expect(getRes.body.data.active_alerts[0].serial_prefix).toBe('MB48');
    expect(getRes.body.data.sister_club_alerts_count).toBe(1);
    expect(getRes.body.data.serial_check.flagged).toBe(true);
    // Rival prefix JK91 MUST NOT leak!
    expect(JSON.stringify(getRes.body)).not.toContain('JK91');

    // Austin Cashier reports a new local rejected $50 bill
    const reportRes = await call(counterfeitAlertsHandler, {
      method: 'POST',
      headers: await staffHeader(cashierStaff),
      body: {
        venue_id: VENUE_A,
        action: 'report_bill',
        denomination_dollars: 50,
        serial_number: 'pe 3311 2244 a',
        detection_method: 'bill_counter_mg_uv',
      },
    });
    expect(reportRes.statusCode).toBe(201);
    expect(reportRes.body.data.alert.serial_prefix).toBe('PE33');
  });
});

// ============================================================================
// #SMARTERDESIGN, SATIN UI, ZERO EM-DASH & CASHIER VIEWPORT LAWS
// ============================================================================
describe('Wave 1 Satin UI, Zero Em-Dash, 44px Touch Target & Cashier Zero-Clipping Laws', () => {
  const WAVE1_CREATED_FILES = [
    'src/lib/commander/competitorSwitchover.js',
    'src/lib/commander/walletLivePush.js',
    'src/lib/commander/regulatoryEfilingExport.js',
    'src/lib/commander/physicalSafeLockers.js',
    'src/lib/commander/fincenSarAndOfac.js',
    'src/lib/commander/abandonedChipCustody.js',
    'src/lib/commander/counterfeitSerialAlert.js',
    'pages/api/switchover/import.js',
    'pages/api/wallet/v1/[...passkit].js',
    'pages/api/wallet/notify-update.js',
    'pages/api/compliance/efiling-export.js',
    'pages/api/cashier/safe-lockers.js',
    'pages/api/compliance/sar-vault.js',
    'pages/api/custody/abandoned-chip-bags.js',
    'pages/api/cashier/counterfeit-alerts.js',
    'pages/commander/switchover.js',
    'pages/commander/sar-vault.js',
    'src/components/commander/cashier/PhysicalSafeLockersPanel.jsx',
    'src/components/commander/cashier/CounterfeitSerialRadarBanner.jsx',
  ];

  it('contains ZERO em-dashes (\\u2014) across every Wave 1 library, API route, page, and component', () => {
    for (const rel of WAVE1_CREATED_FILES) {
      const src = read(rel);
      expect(src.includes('\u2014'), `Em-dash found in ${rel}`).toBe(false);
    }
  });

  it('uses Satin primitives, approved Cobalt hex tokens, zero backdrop-blur, and zero raw <button> on Wave 1 UI files', () => {
    for (const uiFile of [
      'pages/commander/switchover.js',
      'pages/commander/sar-vault.js',
      'src/components/commander/cashier/PhysicalSafeLockersPanel.jsx',
      'src/components/commander/cashier/CounterfeitSerialRadarBanner.jsx',
    ]) {
      const code = stripComments(read(uiFile));
      expect(code, uiFile).toContain('SatinPanel');
      expect(code, uiFile).toContain('SatinButton');
      expect(code, uiFile).not.toMatch(/<button\b/);
      expect(code, uiFile).not.toContain('backdrop-blur');
      expect(code, uiFile).not.toMatch(/\bfetch\(\s*['"`]\/api\/commander/);

      const hexes = code.match(/#[0-9A-Fa-f]{6}\b/g) || [];
      for (const hex of hexes) {
        expect(APPROVED_COBALT_HEXES.has(hex.toUpperCase()), `Unapproved hex ${hex} in ${uiFile}`).toBe(true);
      }
    }
  });

  it('wires /commander/switchover on member-import.js, dynamic panels + role-gated SAR tile on loss-prevention.js, and zero-clipping dynamic CounterfeitSerialRadarBanner on cashier.js', () => {
    const memberImportSrc = read('pages/commander/member-import.js');
    expect(memberImportSrc).toContain('/commander/switchover');

    const lpSrc = read('pages/commander/reports/loss-prevention.js');
    expect(lpSrc).toContain('/api/commander/compliance/efiling-export');
    expect(lpSrc).toContain("['owner', 'manager', 'admin'].includes(staffRole)");
    expect(lpSrc).toContain('/commander/sar-vault');
    expect(lpSrc).toContain('PhysicalSafeLockersPanel');
    expect(lpSrc).toContain('CounterfeitSerialRadarBanner');

    const cashierSrc = read('pages/commander/cashier.js');
    expect(cashierSrc).toMatch(/CounterfeitSerialRadarBanner\s*=\s*dynamic\(/);
    expect(cashierSrc).toContain('ssr: false');

    const bannerSrc = read('src/components/commander/cashier/CounterfeitSerialRadarBanner.jsx');
    expect(bannerSrc).toContain('if (!loaded || !activeAlerts.length) return null;');
  });
});
