/**
 * Member Import Forensic Root-Cause Hardening Law Suite (2026-12-28)
 *
 * Permanently locks down all 8 root-cause defects discovered and fixed across
 * /commander/member-import and POST /api/commander/members/import for ALL FOUR
 * Club Commander operator types (New Club, Charity, Casino, and Home Game):
 *
 *  - RC-01: Home Game tier access (`canAccessRoute('home_game', '/commander/member-import') === true`),
 *           `homeHostMenuItem('/commander/member-import') === true`, `HomeHost.jsx` / `SettingsMorePanel.jsx` /
 *           `register.js` navigation wiring, and hiding the commercial-only `/commander/switchover` button
 *           on `home_game` accounts while keeping `/commander/switchover` gated to `charity+`.
 *  - RC-02: Dual-custody dry-run precheck (`requires_dual_custody`, `opening_balance_rows`,
 *           `total_opening_comp_dollars`, `total_opening_time_minutes`), balance-reduction/zeroing
 *           dual-custody enforcement on updates, and Step 3 Supervisor Co-Sign PIN UI wiring.
 *  - RC-03: Role gate synchronization (`canRoleAccessRoute('dualrate', '/commander/member-import') === false`)
 *           so non-manager roles always receive CommanderLayout's Manager Override PIN keypad rather than
 *           an un-overridden dead-end screen.
 *  - RC-04: Responsible Gaming `self_excluded` & `banned` preservation (including intra-batch duplicate
 *           compliance escalation, `[SELF_EXCLUSION:...]` note tags, `membership_active: false`, and
 *           `commander_self_exclusions` carry-over records).
 *  - RC-05: Opening & delta comp balance audit ledger parity in `commander_member_comp_log`.
 *  - RC-06: Pure timezone-free calendar date parsing in `normalizeImportDate` (zero UTC-to-Chicago
 *           off-by-one birthday/expiry shifts, 2-digit year pivot, YYYY/MM/DD, and named months).
 *  - RC-07: Canonical phone deduplication (`byPhone`, `seenBatchPhones`) and cross-chunk `prior_seen`
 *           multi-batch dry-run duplicate tracking.
 *  - RC-08: TSV/semicolon delimiter auto-detection, invisible Unicode scrubbing, single-column `Full Name`
 *           auto-splitting (`"Last, First"` and `"First Middle Last"`), Government ID field options,
 *           CasinoTrack & Home/Charity presets, 1-click `.tdt` Tournament Template save, Home Game Group
 *           `commander_home_members` (`is_roster_only: true`) sync, and `Idempotency-Key` batch replay safety.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { canAccessRoute, homeHostMenuItem, NAV_ROUTE_FEATURES } from '../../src/lib/commander/tierConfig';
import { canRoleAccessRoute } from '../../src/lib/commander/roleAccess';
import { homeHostCanOpen } from '../../src/lib/home-games/hostScope';
import {
  MIGRATION_VENDOR_PRESETS,
  applyVendorPresetMapping,
  detectVendorPreset,
} from '../../src/lib/commander/sandboxMode';
import {
  parseRfc4180Csv,
  detectMigrationSource,
  parseSwitcherMigrationInput,
  splitFullNamePair,
} from '../../src/lib/commander/migrationParsers';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {}, default: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAudit: vi.fn(async (entry) => {
    harness.db.tables.commander_audit_logs = harness.db.tables.commander_audit_logs || [];
    harness.db.tables.commander_audit_logs.push(entry);
    return null;
  }),
  logAction: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/staffAudit', () => ({
  recordStaffAction: vi.fn(async () => null),
}));

const {
  default: membersImportHandler,
  normalizeImportDate,
  normalizeImportStatus,
} = await import('../../pages/api/members/import.js');

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE_ID = 777;
const HOME_GROUP_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SOLO_OWNER = {
  ...staffRow('11111111-1111-4111-8111-111111111111', VENUE_ID, 'owner'),
  user_id: '99999999-9999-4999-8999-999999999999',
  linked_user_id: '99999999-9999-4999-8999-999999999999',
  display_name: 'Solo Owner',
};
const MGR_ONE = {
  ...staffRow('22222222-2222-4222-8222-222222222222', VENUE_ID, 'manager'),
  user_id: '88888888-8888-4888-8888-888888888888',
  display_name: 'Manager One',
};
const MGR_TWO = {
  ...staffRow('33333333-3333-4333-8333-333333333333', VENUE_ID, 'manager'),
  user_id: '77777777-7777-4777-8777-777777777777',
  display_name: 'Manager Two',
  pin: '4567',
};

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'test-staff-session-secret-32chars!!';
  harness.reset({
    poker_venues: [
      { id: VENUE_ID, name: 'Lone Star Poker Club', home_group_id: HOME_GROUP_ID, is_active: true },
    ],
    commander_venue_settings: [
      { venue_id: VENUE_ID, desk_customization: { tc_config: { dual_custody_threshold: 500 } } },
    ],
    commander_staff: [SOLO_OWNER],
    commander_members: [],
    commander_member_comp_log: [],
    commander_self_exclusions: [],
    commander_reward_point_adjustments: [],
    commander_home_groups: [
      { id: HOME_GROUP_ID, owner_id: SOLO_OWNER.user_id, name: 'Friday Home Game' },
    ],
    commander_home_members: [],
    commander_system_log: [],
    commander_audit_logs: [],
  });
  installPinLimiter(harness.db);
});

describe('RC-01 & RC-03: Tier & Role Gates Across Club, Charity, Casino & Home Game', () => {
  it('unlocks /commander/member-import for ALL four plans while keeping /commander/switchover Charity+ only', () => {
    expect(NAV_ROUTE_FEATURES['/commander/member-import']).toBe('members_free');
    expect(NAV_ROUTE_FEATURES['/commander/switchover']).toBe('member_import');

    for (const tier of ['home_game', 'charity', 'club', 'enterprise']) {
      expect(canAccessRoute(tier, '/commander/member-import')).toBe(true);
      expect(canAccessRoute(tier, '/commander/members')).toBe(true);
    }
    expect(canAccessRoute('home_game', '/commander/switchover')).toBe(false);
    expect(canAccessRoute('charity', '/commander/switchover')).toBe(true);
    expect(canAccessRoute('club', '/commander/switchover')).toBe(true);

    expect(homeHostMenuItem('/commander/member-import')).toBe(true);
    expect(homeHostMenuItem('/commander/members')).toBe(true);
    expect(homeHostCanOpen('/commander/member-import')).toBe(true);
    expect(homeHostCanOpen('/commander/switchover')).toBe(false);
  });

  it('aligns /commander/member-import role access strictly to manager roles so non-managers get PIN override', () => {
    for (const mgr of ['owner', 'manager', 'admin']) {
      expect(canRoleAccessRoute(mgr, '/commander/member-import')).toBe(true);
    }
    for (const nonMgr of ['dualrate', 'floor', 'brush', 'cashier', 'dealer', 'security']) {
      expect(canRoleAccessRoute(nonMgr, '/commander/member-import')).toBe(false);
    }
  });

  it('wires Member Import into HomeHost, SettingsMorePanel, and Register SETUP_CHECKLIST and guards switchover CTA by tier', () => {
    const pageSrc = read('pages/commander/member-import.js');
    expect(pageSrc).toContain("canAccessRoute(currentTier, '/commander/switchover')");
    expect(pageSrc).toContain('{canOpenSwitchover && (');

    const homeHostSrc = read('src/components/commander/dashboard/HomeHost.jsx');
    expect(homeHostSrc).toContain("['Member Import','member-import']");
    expect(homeHostSrc).toContain('href="/commander/member-import"');

    const moreSrc = read('src/components/commander/settings/SettingsMorePanel.jsx');
    expect(moreSrc).toContain("href: '/commander/member-import'");

    const regSrc = read('pages/commander/register.js');
    expect(regSrc).toContain("href: '/commander/member-import'");
  });
});

describe('RC-06 & RC-08: Timezone-Free Date Parsing, Delimiters, Full Name Splitting & Vendor Presets', () => {
  it('parses YYYY-MM-DD, YYYY/MM/DD, M/D/YYYY, M/D/YY, ISO timestamps, and named months with ZERO UTC-to-Chicago day shift', () => {
    expect(normalizeImportDate('1988-05-14')).toEqual({ ok: true, value: '1988-05-14' });
    expect(normalizeImportDate('1988/5/4')).toEqual({ ok: true, value: '1988-05-04' });
    expect(normalizeImportDate('05/14/1988')).toEqual({ ok: true, value: '1988-05-14' });
    expect(normalizeImportDate('5/14/88')).toEqual({ ok: true, value: '1988-05-14' });
    expect(normalizeImportDate('1/31/27')).toEqual({ ok: true, value: '2027-01-31' });
    expect(normalizeImportDate('May 14, 1988')).toEqual({ ok: true, value: '1988-05-14' });
    expect(normalizeImportDate('14 May 1988')).toEqual({ ok: true, value: '1988-05-14' });
    expect(normalizeImportDate('1988-05-14T00:00:00.000Z')).toEqual({ ok: true, value: '1988-05-14' });
    expect(normalizeImportDate('\u200B1988-05-14\u00A0')).toEqual({ ok: true, value: '1988-05-14' });
    // Impossible calendar dates rejected cleanly
    expect(normalizeImportDate('2026-02-30').ok).toBe(false);
    expect(normalizeImportDate('13/40/1990').ok).toBe(false);
  });

  it('self-contained parseCSV and guessMapping in member-import.js parse TSV, semicolon CSV, invisible chars, Full Name, and ID columns', () => {
    const src = read('pages/commander/member-import.js');
    const parseMatch = src.match(/export (function parseCSV[\s\S]*?\n\})/);
    const guessMatch = src.match(/export (function guessMapping[\s\S]*?\n\})/);
    expect(parseMatch).toBeTruthy();
    expect(guessMatch).toBeTruthy();
    const { parseCSV, guessMapping } = new Function(`${parseMatch[1]}\n${guessMatch[1]}\nreturn { parseCSV, guessMapping };`)();

    // Tab-separated Excel / Google Sheets paste with NBSP & zero-width chars
    const tsv = '\uFEFFPlayer\u00A0Name\tPhone\tEmail\nJordan Taylor\t512-555-0199\t\u200Bjordan@example.com\n';
    const parsedTsv = parseCSV(tsv);
    expect(parsedTsv.headers).toEqual(['Player Name', 'Phone', 'Email']);
    expect(parsedTsv.rows[0]).toEqual(['Jordan Taylor', '512-555-0199', 'jordan@example.com']);

    // European semicolon CSV
    const semi = 'First Name;Last Name;Comp Balance\nElena;Vargas;"12,50"\n';
    const parsedSemi = parseCSV(semi);
    expect(parsedSemi.headers).toEqual(['First Name', 'Last Name', 'Comp Balance']);
    expect(parsedSemi.rows[0]).toEqual(['Elena', 'Vargas', '12,50']);

    expect(guessMapping('Player Name')).toBe('full_name');
    expect(guessMapping('CT_Card_ID')).toBe('member_number');
    expect(guessMapping('Drivers License')).toBe('id_number');
    expect(guessMapping('ID Expiration')).toBe('id_expiry');
    expect(guessMapping('Self_Excl_Flag')).toBe('membership_status');
  });

  it('splits "Last, First" and "First Middle Last" and auto-detects CasinoTrack and Home/Charity presets', () => {
    expect(splitFullNamePair('Taylor, Jordan')).toEqual({ first_name: 'Jordan', last_name: 'Taylor' });
    expect(splitFullNamePair('Jordan Lee Taylor')).toEqual({ first_name: 'Jordan', last_name: 'Lee Taylor' });

    const ctCsv = 'CT_Card_ID,First_Name,Last_Name,Track_Comp_Pts,Self_Excl_Flag\nCT-99,Taylor,Hayes,85.50,Self-Excluded';
    expect(detectMigrationSource(ctCsv)).toBe('casinotrack_csv');
    expect(detectVendorPreset(['CT_Card_ID', 'First_Name', 'Last_Name', 'Track_Comp_Pts', 'Self_Excl_Flag'])).toBe('casino_track');

    const homeMap = applyVendorPresetMapping(['Player Name', 'Cell Phone', 'Email', 'RSVP Notes'], 'home_charity_roster');
    expect(homeMap).toEqual({ 0: 'full_name', 1: 'phone', 2: 'email', 3: 'notes' });

    const parsedTsvReport = parseRfc4180Csv('Player Name\tPhone\n"Taylor, Jordan"\t(512) 555-0100');
    expect(parsedTsvReport.headers).toEqual(['Player Name', 'Phone']);
    const mig = parseSwitcherMigrationInput('Player Name\tPhone\n"Taylor, Jordan"\t(512) 555-0100');
    expect(mig.validMembers).toBe(1);
    expect(mig.normalizedRows[0]).toMatchObject({ first_name: 'Jordan', last_name: 'Taylor', phone: '5125550100' });
  });
});

describe('RC-02, RC-04, RC-05, RC-07 & RC-08: End-to-End Batch API Hardening', () => {
  it('RC-04: imports self_excluded & banned patrons locked (never active), escalates intra-batch duplicates, and writes commander_self_exclusions', async () => {
    expect(normalizeImportStatus('Self-Excluded')).toBe('self_excluded');
    expect(normalizeImportStatus('Voluntary Exclusion')).toBe('self_excluded');
    expect(normalizeImportStatus('Do Not Play')).toBe('self_excluded');
    expect(normalizeImportStatus("86'd")).toBe('banned');

    const res = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(SOLO_OWNER),
      body: {
        venue_id: VENUE_ID,
        rows: [
          { full_name: 'Casey, Morgan', phone: '(512) 555-0188', membership_status: 'Self-Excluded', notes: 'Voluntary RG request' },
          // Intra-batch duplicate where row 1 looks active and row 2 reveals self-exclusion -> must escalate row 1 to self_excluded!
          { first_name: 'Alex', last_name: 'Rivera', phone: '512-555-0144', membership_status: 'Active' },
          { first_name: 'Alex', last_name: 'Rivera', phone: '(512) 555-0144', membership_status: 'DNP' },
          { first_name: 'Devon', last_name: 'Brooks', phone: '512-555-0199', membership_status: "86'd" },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.imported).toBe(3);
    expect(res.body.data.skipped).toBe(1);
    expect(res.body.data.self_exclusion_rows_created).toBe(2);

    const casey = harness.db.tables.commander_members.find((m) => m.first_name === 'Morgan' && m.last_name === 'Casey');
    expect(casey).toBeTruthy();
    expect(casey.membership_status).toBe('self_excluded');
    expect(casey.membership_active).toBe(false);
    expect(casey.notes).toMatch(/\[SELF_EXCLUSION:type=self_exclusion;until=permanent\]/);

    const alex = harness.db.tables.commander_members.find((m) => m.first_name === 'Alex');
    expect(alex.membership_status).toBe('self_excluded');
    expect(alex.membership_active).toBe(false);

    const devon = harness.db.tables.commander_members.find((m) => m.first_name === 'Devon');
    expect(devon.membership_status).toBe('banned');
    expect(devon.membership_active).toBe(false);

    expect(harness.db.tables.commander_self_exclusions).toHaveLength(2);
  });

  it('RC-02 & RC-05: reports requires_dual_custody in dry_run for multi-manager venues, enforces dual custody on balance zeroing, and writes commander_member_comp_log', async () => {
    // Add two active managers -> solo-owner exception no longer applies!
    harness.db.tables.commander_staff = [SOLO_OWNER, MGR_ONE, MGR_TWO];

    const rows = [
      { first_name: 'Jordan', last_name: 'Taylor', phone: '512-555-1001', comp_balance: '42.50', time_balance_minutes: '90' },
    ];

    // 1. Dry-run informs Step 3 UI upfront that dual-custody PIN is required
    const dryRes = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_ONE),
      body: { venue_id: VENUE_ID, dry_run: true, rows },
    });
    expect(dryRes.statusCode).toBe(200);
    expect(dryRes.body.data.requires_dual_custody).toBe(true);
    expect(dryRes.body.data.opening_balance_rows).toBe(1);
    expect(dryRes.body.data.total_opening_comp_dollars).toBe(42.5);
    expect(dryRes.body.data.total_opening_time_minutes).toBe(90);

    // 2. Commit without approver_pin is refused (403)
    const unapproved = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_ONE),
      body: { venue_id: VENUE_ID, dry_run: false, rows },
    });
    expect(unapproved.statusCode).toBe(403);

    // 3. Commit with MGR_TWO's approver_pin succeeds AND records commander_member_comp_log
    const approved = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_ONE),
      body: { venue_id: VENUE_ID, dry_run: false, approver_pin: '4567', rows },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.body.data.imported).toBe(1);
    expect(approved.body.data.comp_log_entries_created).toBe(1);
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(1);
    expect(harness.db.tables.commander_member_comp_log[0]).toMatchObject({
      venue_id: VENUE_ID,
      amount: 42.5,
      balance_after: 42.5,
      type: 'award',
      comp_category: 'csv_import_opening_balance',
    });

    // 4. Updating Jordan's existing $42.50 comp_balance down to $0 ALSO requires dual custody and logs negative adjustment!
    const zeroWithoutPin = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_ONE),
      body: {
        venue_id: VENUE_ID,
        on_duplicate: 'update',
        rows: [{ first_name: 'Jordan', last_name: 'Taylor', phone: '512-555-1001', comp_balance: '0' }],
      },
    });
    expect(zeroWithoutPin.statusCode).toBe(403);

    const zeroWithPin = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(MGR_ONE),
      body: {
        venue_id: VENUE_ID,
        on_duplicate: 'update',
        approver_pin: '4567',
        rows: [{ first_name: 'Jordan', last_name: 'Taylor', phone: '512-555-1001', comp_balance: '0' }],
      },
    });
    expect(zeroWithPin.statusCode).toBe(200);
    expect(harness.db.tables.commander_member_comp_log).toHaveLength(2);
    expect(harness.db.tables.commander_member_comp_log[1]).toMatchObject({
      amount: -42.5,
      balance_after: 0,
      type: 'adjustment',
    });
  });

  it('RC-07 & RC-08: deduplicates canonical phones across formats, tracks cross-chunk prior_seen, syncs Home Game roster, and replays Idempotency-Key safely', async () => {
    harness.db.tables.commander_members.push({
      id: 'ex-phone-1',
      venue_id: VENUE_ID,
      first_name: 'M.',
      last_name: 'Ross',
      phone: '(512) 555-7788',
      member_number: 'LONE-00001',
      membership_status: 'active',
    });

    // Cross-chunk dry_run with prior_seen catches duplicate from chunk 1
    const crossChunkDry = await call(membersImportHandler, {
      method: 'POST',
      headers: await staffHeader(SOLO_OWNER),
      body: {
        venue_id: VENUE_ID,
        dry_run: true,
        row_offset: 250,
        prior_seen: { names: [], emails: [], numbers: [], phones: ['5125559900'] },
        rows: [
          { first_name: 'Michael', last_name: 'Ross', phone: '+1-512-555-7788' }, // matches DB byPhone!
          { first_name: 'Riley', last_name: 'Bennett', phone: '512.555.9900' }, // matches chunk 1 prior_seen phone!
          { first_name: 'Quinn', last_name: 'Foster', phone: '512-555-3344' }, // brand new
        ],
      },
    });
    expect(crossChunkDry.statusCode).toBe(200);
    expect(crossChunkDry.body.data.would_import).toBe(1);
    expect(crossChunkDry.body.data.would_skip).toBe(2);

    // Commit with Idempotency-Key + Home Game Group sync
    const idemHeaders = {
      ...(await staffHeader(SOLO_OWNER)),
      'idempotency-key': 'csvimp-777-batch-replay-proof-01',
    };
    const commit1 = await call(membersImportHandler, {
      method: 'POST',
      headers: idemHeaders,
      body: {
        venue_id: VENUE_ID,
        sync_home_group: true,
        home_group_id: HOME_GROUP_ID,
        rows: [
          { full_name: 'Quinn Foster', phone: '512-555-3344', notes: 'Home Game Regular' },
        ],
      },
    });
    expect(commit1.statusCode).toBe(200);
    expect(commit1.body.replayed).toBe(false);
    expect(commit1.body.data.imported).toBe(1);
    expect(commit1.body.data.home_group_synced).toBe(1);
    expect(harness.db.tables.commander_home_members).toHaveLength(1);
    expect(harness.db.tables.commander_home_members[0]).toMatchObject({
      group_id: HOME_GROUP_ID,
      display_name: 'Quinn Foster',
      is_roster_only: true,
      status: 'approved',
    });

    // Duplicate network retry with the same Idempotency-Key replays receipt without re-inserting
    const commit2 = await call(membersImportHandler, {
      method: 'POST',
      headers: idemHeaders,
      body: {
        venue_id: VENUE_ID,
        sync_home_group: true,
        home_group_id: HOME_GROUP_ID,
        rows: [
          { full_name: 'Quinn Foster', phone: '512-555-3344', notes: 'Home Game Regular' },
        ],
      },
    });
    expect(commit2.statusCode).toBe(200);
    expect(commit2.body.replayed).toBe(true);
    expect(commit2.body.data.imported).toBe(1);
    expect(harness.db.tables.commander_members).toHaveLength(2);
    expect(harness.db.tables.commander_home_members).toHaveLength(1);
  });
});
