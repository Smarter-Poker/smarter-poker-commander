/**
 * Member Import Wave 3 law suite (2026-12-28).
 *
 * Locks down every wave-3 hardening fix and feature of /commander/member-import,
 * /api/commander/members/import, /api/commander/members/import-jobs, and
 * /api/commander/members/index:
 *
 *  W3-01 Formula-injection (csvSafe.js) hardening across error report CSV,
 *        pre-flight summary CSV, and /commander/members CSV export.
 *  W3-02 Diacritic folding in foldImportNameKey and buildNameKey delegation.
 *  W3-03 International E.164 and US phone normalization and duplicate keys.
 *  W3-04 Compliance pre-flight: expired IDs and underage DOB detection.
 *  W3-05 Dual-custody Roster Sync (action: 'expire_missing') forces dual custody
 *        and only updates membership_status = 'active' rows.
 *  W3-06 Cross-device Staged Approval Jobs (/api/commander/members/import-jobs):
 *        guardManager, refuseWithoutDualCustody, OWNER_APPROVAL_REQUIRED, and
 *        pruneStagedJobs TTL + MAX_STAGED_JOBS cap.
 *  W3-07 pages/api/members/import.js wires merge_into_member_id, update_diffs,
 *        compliance_flags, missing_from_file, staged_job_id, and 50-row sub-batch.
 *  W3-08 pages/api/members/index.js wires needs_waiver, unclaimed_card, and
 *        last_import (members_csv_import_batch -> response_data.created_member_ids).
 *  W3-09 idscan_net and patron_scan presets exist in MIGRATION_VENDOR_PRESETS
 *        and detectVendorPreset recognizes both without hijacking generic CSVs.
 *  W3-10 Zero emojis and zero em-dashes across all Wave 3 files.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import {
  foldImportNameKey,
  normalizeInternationalPhone,
  phoneDuplicateKey,
  evaluateImportComplianceFlags,
} from '../../src/lib/commander/memberImportFields';
import { buildErrorReportCsv } from '../../src/lib/commander/memberImportClient';
import { buildPreFlightSummaryCsv } from '../../src/lib/commander/memberImportExports';
import { MIGRATION_VENDOR_PRESETS, detectVendorPreset } from '../../src/lib/commander/sandboxMode';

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
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => null) }));

const { default: importHandler } = await import('../../pages/api/members/import.js');
const {
  default: importJobsHandler,
  pruneStagedJobs,
  MAX_STAGED_JOBS,
  STAGED_JOB_TTL_MS,
} = await import('../../pages/api/members/import-jobs.js');

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE_ID = 4343;
const OWNER = {
  ...staffRow('11111111-1111-4111-8111-111111111111', VENUE_ID, 'owner'),
  user_id: '99999999-9999-4999-8999-999999999999',
  display_name: 'Owner One',
  pin: '1111',
};
const MANAGER_ONE = {
  ...staffRow('22222222-2222-4222-8222-222222222222', VENUE_ID, 'manager'),
  display_name: 'Manager One',
  pin: '2222',
};
const MANAGER_TWO = {
  ...staffRow('33333333-3333-4333-8333-333333333333', VENUE_ID, 'manager'),
  display_name: 'Manager Two',
  pin: '3333',
};
const DEALER = {
  ...staffRow('44444444-4444-4444-8444-444444444444', VENUE_ID, 'dealer'),
  display_name: 'Dealer One',
  pin: '4444',
};

function resetDb({ staff = [OWNER, MANAGER_ONE, MANAGER_TWO, DEALER], members = [], desk = {} } = {}) {
  harness.reset({
    poker_venues: [{ id: VENUE_ID, name: 'Wave Three Club', is_active: true }],
    commander_venue_settings: [{ venue_id: VENUE_ID, desk_customization: desk, updated_at: '2026-12-28T00:00:00.000Z' }],
    commander_staff: staff,
    commander_members: members,
    commander_member_comp_log: [],
    commander_self_exclusions: [],
    commander_reward_point_adjustments: [],
    commander_system_log: [],
    commander_notifications: [],
    commander_audit_logs: [],
  });
  installPinLimiter(harness.db);
}

beforeEach(() => resetDb());

describe('W3-01: Formula-injection (csvSafe.js) hardening', () => {
  const PAYLOADS = [
    "=CMD|' /C calc'!A0",
    '+1+1',
    '-2+3',
    '@SUM(1+1)',
  ];

  it('neutralizes formula payloads in buildErrorReportCsv', () => {
    const headers = ['First Name', 'Last Name', 'Notes', 'Extra'];
    const rows = [PAYLOADS];
    const errors = [{ row: 1, reason: '=HYPERLINK("http://evil.example","Click")' }];
    const csv = buildErrorReportCsv(headers, rows, errors);

    expect(csv).toContain("'=CMD|' /C calc'!A0");
    expect(csv).toContain("'+1+1");
    expect(csv).toContain("'-2+3");
    expect(csv).toContain("'@SUM(1+1)");
    expect(csv).toContain("'=HYPERLINK(");
    expect(csv).not.toMatch(/(?:^|,|")=CMD/m);
    expect(csv).not.toMatch(/(?:^|,|")\+1\+1/m);
    expect(csv).not.toMatch(/(?:^|,|")-2\+3/m);
    expect(csv).not.toMatch(/(?:^|,|")@SUM\(1\+1\)/m);
  });

  it('neutralizes formula payloads in buildPreFlightSummaryCsv', () => {
    const csv = buildPreFlightSummaryCsv({
      fileName: PAYLOADS[0],
      mode: 'skip',
      totalRows: 4,
      validRows: 0,
      errors: [
        { row: 1, name: PAYLOADS[1], reason: PAYLOADS[2] },
        { row: 2, name: PAYLOADS[3], reason: PAYLOADS[0] },
      ],
    });

    expect(csv).toContain("'=CMD|' /C calc'!A0");
    expect(csv).toContain("'+1+1");
    expect(csv).toContain("'-2+3");
    expect(csv).toContain("'@SUM(1+1)");
  });

  it('wires csvSafe into memberImportClient.js, memberImportExports.js, and pages/commander/members.js', () => {
    const clientSrc = read('src/lib/commander/memberImportClient.js');
    const exportsSrc = read('src/lib/commander/memberImportExports.js');
    const membersPageSrc = read('pages/commander/members.js');

    expect(clientSrc).toMatch(/from\s+['"]\.\/csvSafe['"]/);
    expect(exportsSrc).toMatch(/from\s+['"]\.\/csvSafe['"]/);
    expect(membersPageSrc).toMatch(/from\s+['"]\.\.\/\.\.\/src\/lib\/commander\/csvSafe['"]/);
    expect(membersPageSrc).toContain('encodeSafeCsvRows(exportRows');
  });
});

describe('W3-02: Diacritic folding in name keys', () => {
  it('folds accented and unaccented names to the same canonical key', () => {
    expect(foldImportNameKey('José', 'Peña')).toBe(foldImportNameKey('Jose', 'Pena'));
    expect(foldImportNameKey('José', 'Peña')).toBe('jose|pena');
    expect(foldImportNameKey('  JOSÉ  ', '  PEÑA ')).toBe('jose|pena');
    expect(foldImportNameKey('François', 'Müller')).toBe(foldImportNameKey('Francois', 'Muller'));
  });

  it('delegates buildNameKey in pages/api/members/import.js to foldImportNameKey', () => {
    const src = read('pages/api/members/import.js');
    expect(src).toContain('foldImportNameKey');
    expect(src).toMatch(/function\s+buildNameKey\s*\(\s*first\s*,\s*last\s*\)\s*\{\s*return\s+foldImportNameKey\s*\(\s*first\s*,\s*last\s*\)\s*;\s*\}/);
  });
});

describe('W3-03: International E.164 and US phone normalization', () => {
  it('normalizes E.164 international and US 10-digit numbers cleanly', () => {
    expect(normalizeInternationalPhone('+52 55 1234 5678')).toBe('+525512345678');
    expect(normalizeInternationalPhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(normalizeInternationalPhone('(512) 555-0199')).toBe('5125550199');
    expect(normalizeInternationalPhone('+1 (512) 555-0199')).toBe('5125550199');
    expect(normalizeInternationalPhone('1-512-555-0199')).toBe('5125550199');
    expect(normalizeInternationalPhone('123')).toBe(null);
    expect(normalizeInternationalPhone('')).toBe(null);
  });

  it('matches both international and US formats in phoneDuplicateKey', () => {
    expect(phoneDuplicateKey('+52 55 1234 5678')).toBe('+525512345678');
    expect(phoneDuplicateKey('+525512345678')).toBe(phoneDuplicateKey('+52 55 1234 5678'));
    expect(phoneDuplicateKey('+44 20 7946 0958')).toBe('+442079460958');
    expect(phoneDuplicateKey('(512) 555-0199')).toBe('5125550199');
    expect(phoneDuplicateKey('+1 512 555 0199')).toBe(phoneDuplicateKey('(512) 555-0199'));
  });
});

describe('W3-04: Compliance pre-flight (expired IDs and underage DOBs)', () => {
  it('flags expired IDs and underage DOBs accurately', () => {
    const expired = evaluateImportComplianceFlags({
      date_of_birth: '1990-05-10',
      id_expiry: '2026-12-27',
      todayKey: '2026-12-28',
      minAge: 21,
    });
    expect(expired.expired_id).toBe(true);
    expect(expired.underage).toBe(false);
    expect(expired.age_years).toBe(36);

    const underage = evaluateImportComplianceFlags({
      date_of_birth: '2005-12-29',
      id_expiry: '2028-01-01',
      todayKey: '2026-12-28',
      minAge: 21,
    });
    expect(underage.expired_id).toBe(false);
    expect(underage.underage).toBe(true);
    expect(underage.age_years).toBe(20);
  });

  it('accepts valid adult non-expired IDs including birthday boundary', () => {
    const valid = evaluateImportComplianceFlags({
      date_of_birth: '2005-12-28',
      id_expiry: '2026-12-28',
      todayKey: '2026-12-28',
      minAge: 21,
    });
    expect(valid.expired_id).toBe(false);
    expect(valid.underage).toBe(false);
    expect(valid.age_years).toBe(21);
  });
});

describe('W3-05: Dual-custody Roster Sync (action: expire_missing)', () => {
  it('source law enforces forceDualCustody and membership_status = active filter', () => {
    const src = read('pages/api/members/import.js');
    expect(src).toContain("if (req.body?.action === 'expire_missing')");
    const fnStart = src.indexOf('async function handleExpireMissing');
    expect(fnStart).toBeGreaterThan(-1);
    const fnSlice = src.slice(fnStart, fnStart + 2200);
    expect(fnSlice).toContain('refuseWithoutDualCustody');
    expect(fnSlice).toContain('forceDualCustody: true');
    expect(fnSlice).toContain(".eq('membership_status', 'active')");
  });

  it('refuses expire_missing without dual custody and only expires active rows when approved', async () => {
    const activeId = crypto.randomUUID();
    const suspendedId = crypto.randomUUID();
    const selfExcludedId = crypto.randomUUID();
    resetDb({
      members: [
        { id: activeId, venue_id: VENUE_ID, first_name: 'Active', last_name: 'Player', membership_status: 'active', membership_active: true },
        { id: suspendedId, venue_id: VENUE_ID, first_name: 'Suspended', last_name: 'Player', membership_status: 'suspended', membership_active: false },
        { id: selfExcludedId, venue_id: VENUE_ID, first_name: 'Excluded', last_name: 'Player', membership_status: 'self_excluded', membership_active: false },
      ],
    });

    // Without dual-custody PIN: refused
    const denied = await call(importHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_ONE),
      body: {
        venue_id: VENUE_ID,
        action: 'expire_missing',
        member_ids: [activeId, suspendedId, selfExcludedId],
      },
    });
    expect(denied.statusCode).toBe(403);
    expect(harness.db.tables.commander_members.find((m) => m.id === activeId).membership_status).toBe('active');

    // With second distinct manager PIN: only the active member becomes expired
    const approved = await call(importHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_ONE),
      body: {
        venue_id: VENUE_ID,
        action: 'expire_missing',
        member_ids: [activeId, suspendedId, selfExcludedId],
        approver_pin: MANAGER_TWO.pin,
      },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.body.success).toBe(true);
    expect(approved.body.data.expired_count).toBe(1);

    const activeAfter = harness.db.tables.commander_members.find((m) => m.id === activeId);
    const suspendedAfter = harness.db.tables.commander_members.find((m) => m.id === suspendedId);
    const excludedAfter = harness.db.tables.commander_members.find((m) => m.id === selfExcludedId);
    expect(activeAfter.membership_status).toBe('expired');
    expect(activeAfter.membership_active).toBe(false);
    expect(suspendedAfter.membership_status).toBe('suspended');
    expect(excludedAfter.membership_status).toBe('self_excluded');
  });
});

describe('W3-06: Cross-device Staged Approval Jobs (/api/commander/members/import-jobs)', () => {
  it('source law enforces guardManager, refuseWithoutDualCustody, and OWNER_APPROVAL_REQUIRED', () => {
    const src = read('pages/api/members/import-jobs.js');
    expect(src).toContain('guardManager');
    expect(src).toContain('refuseWithoutDualCustody');
    expect(src).toContain('OWNER_APPROVAL_REQUIRED');
    expect(src).toContain('patchDeskKeyIfUnchanged');
  });

  it('rejects unauthenticated and non-manager callers via guardManager', async () => {
    const unauth = await call(importJobsHandler, {
      method: 'GET',
      query: { venue_id: VENUE_ID },
    });
    expect([401, 403]).toContain(unauth.statusCode);

    const dealerRes = await call(importJobsHandler, {
      method: 'GET',
      headers: await staffHeader(DEALER),
      query: { venue_id: VENUE_ID },
    });
    expect(dealerRes.statusCode).toBe(403);
  });

  it('enforces dual custody and OWNER_APPROVAL_REQUIRED on owner-only opening balances', async () => {
    const pendingJob = {
      job_id: 'impjob_1234567890abcdef',
      venue_id: VENUE_ID,
      file_name: 'balances.csv',
      file_sha256: 'a'.repeat(64),
      mode: 'skip',
      valid_rows: 10,
      opening_comp_dollars: 250,
      opening_time_minutes: 60,
      status: 'pending_approval',
      staged_by_id: MANAGER_ONE.id,
      staged_by_name: MANAGER_ONE.display_name,
      staged_by_role: 'manager',
      staged_at: new Date().toISOString(),
    };
    resetDb({
      desk: {
        member_import: { safety: { owner_only_opening_balances: true } },
        member_import_jobs: [pendingJob],
      },
    });

    // Without dual-custody PIN -> 403
    const noPin = await call(importJobsHandler, {
      method: 'PATCH',
      headers: await staffHeader(MANAGER_ONE),
      body: {
        venue_id: VENUE_ID,
        job_id: pendingJob.job_id,
        action: 'approve',
      },
    });
    expect(noPin.statusCode).toBe(403);

    // With second non-owner manager PIN when owner_only_opening_balances is true -> 403 OWNER_APPROVAL_REQUIRED
    const managerApprove = await call(importJobsHandler, {
      method: 'PATCH',
      headers: await staffHeader(MANAGER_ONE),
      body: {
        venue_id: VENUE_ID,
        job_id: pendingJob.job_id,
        action: 'approve',
        approver_pin: MANAGER_TWO.pin,
      },
    });
    expect(managerApprove.statusCode).toBe(403);
    expect(managerApprove.body.code).toBe('OWNER_APPROVAL_REQUIRED');
  });

  it('pruneStagedJobs drops jobs older than 24h and caps at MAX_STAGED_JOBS', () => {
    const now = Date.parse('2026-12-28T12:00:00.000Z');
    const freshIso = new Date(now - 60 * 1000).toISOString();
    const expiredIso = new Date(now - STAGED_JOB_TTL_MS - 1000).toISOString();

    const list = [
      { job_id: 'impjob_expired_1', staged_at: expiredIso },
      { job_id: '', staged_at: freshIso },
      { job_id: 'impjob_bad_date', staged_at: 'not-a-date' },
    ];
    for (let i = 0; i < MAX_STAGED_JOBS + 5; i += 1) {
      list.push({ job_id: `impjob_fresh_${i}`, staged_at: freshIso });
    }

    const pruned = pruneStagedJobs(list, now);
    expect(pruned).toHaveLength(MAX_STAGED_JOBS);
    expect(pruned.every((j) => j.job_id.startsWith('impjob_fresh_'))).toBe(true);
    expect(pruned.some((j) => j.job_id === 'impjob_expired_1')).toBe(false);
  });
});

describe('W3-07: pages/api/members/import.js Wave 3 wiring', () => {
  it('wires merge_into_member_id, update_diffs, compliance_flags, missing_from_file, staged_job_id, and 50-row sub-batch fallback', () => {
    const src = read('pages/api/members/import.js');
    expect(src).toContain('merge_into_member_id');
    expect(src).toContain('update_diffs');
    expect(src).toContain('compliance_flags');
    expect(src).toContain('missing_from_file');
    expect(src).toContain('staged_job_id');
    expect(src).toMatch(/for\s*\(\s*let\s+off\s*=\s*0\s*;\s*off\s*<\s*toInsert\.length\s*;\s*off\s*\+=\s*50\s*\)/);
  });
});

describe('W3-08: pages/api/members/index.js Wave 3 filter wiring', () => {
  it('wires needs_waiver, unclaimed_card, and last_import querying members_csv_import_batch', () => {
    const src = read('pages/api/members/index.js');
    expect(src).toContain('needs_waiver');
    expect(src).toContain('unclaimed_card');
    expect(src).toContain('last_import');
    expect(src).toContain("'members_csv_import_batch'");
    expect(src).toContain('response_data?.created_member_ids');
  });
});

describe('W3-09: IDScan.net and PatronScan vendor presets', () => {
  it('defines idscan_net and patron_scan presets in MIGRATION_VENDOR_PRESETS', () => {
    expect(MIGRATION_VENDOR_PRESETS.idscan_net).toBeTruthy();
    expect(MIGRATION_VENDOR_PRESETS.idscan_net.id).toBe('idscan_net');
    expect(MIGRATION_VENDOR_PRESETS.idscan_net.headerMap.documentnumber).toBe('id_number');
    expect(MIGRATION_VENDOR_PRESETS.idscan_net.headerMap.expirationdate).toBe('id_expiry');

    expect(MIGRATION_VENDOR_PRESETS.patron_scan).toBeTruthy();
    expect(MIGRATION_VENDOR_PRESETS.patron_scan.id).toBe('patron_scan');
    expect(MIGRATION_VENDOR_PRESETS.patron_scan.headerMap.docnumber).toBe('id_number');
    expect(MIGRATION_VENDOR_PRESETS.patron_scan.headerMap.banned).toBe('membership_status');
  });

  it('detectVendorPreset detects idscan_net and patron_scan without hijacking generic CSVs', () => {
    expect(detectVendorPreset(MIGRATION_VENDOR_PRESETS.idscan_net.sampleHeaders)).toBe('idscan_net');
    expect(detectVendorPreset(MIGRATION_VENDOR_PRESETS.patron_scan.sampleHeaders)).toBe('patron_scan');
    const genericResult = detectVendorPreset(['First Name', 'Last Name', 'Phone', 'Email', 'Notes']);
    expect(genericResult).not.toBe('idscan_net');
    expect(genericResult).not.toBe('patron_scan');
    const dobGenericResult = detectVendorPreset(['First Name', 'Last Name', 'DOB', 'Phone', 'Email']);
    expect(dobGenericResult).not.toBe('idscan_net');
    expect(dobGenericResult).not.toBe('patron_scan');
    expect(detectVendorPreset(['First Name', 'Last Name', 'Custom Column'])).toBe(null);
  });
});

describe('W3-10: Zero emojis and zero em-dashes across Wave 3 files', () => {
  const WAVE3_ALL_FILES = [
    'pages/api/members/import.js',
    'pages/api/members/import-jobs.js',
    'pages/api/members/index.js',
    'pages/commander/member-import.js',
    'pages/commander/members.js',
    'src/components/commander/memberImport/ImportLaunchpad.jsx',
    'src/components/commander/memberImport/ImportReviewPanels.jsx',
    'src/components/commander/memberImport/ImportWave3Panels.jsx',
    'src/lib/commander/memberImportClient.js',
    'src/lib/commander/memberImportExports.js',
    'src/lib/commander/memberImportFields.js',
    'src/lib/commander/memberImportJoin.js',
    'src/lib/commander/memberNearDuplicates.js',
    'src/lib/commander/rosterPhotoOcr.js',
    'src/lib/commander/sandboxMode.js',
  ];

  const WAVE3_EMDASH_FREE_FILES = [
    'pages/api/members/import.js',
    'pages/api/members/import-jobs.js',
    'pages/api/members/index.js',
    'pages/commander/members.js',
    'src/components/commander/memberImport/ImportLaunchpad.jsx',
    'src/components/commander/memberImport/ImportReviewPanels.jsx',
    'src/components/commander/memberImport/ImportWave3Panels.jsx',
    'src/lib/commander/memberImportClient.js',
    'src/lib/commander/memberImportExports.js',
    'src/lib/commander/memberImportFields.js',
    'src/lib/commander/memberImportJoin.js',
    'src/lib/commander/memberNearDuplicates.js',
    'src/lib/commander/rosterPhotoOcr.js',
  ];

  it('contains zero emojis in all new and modified Wave 3 files', () => {
    const emojiRe = /\p{Extended_Pictographic}/u;
    for (const rel of WAVE3_ALL_FILES) {
      const content = read(rel);
      expect(emojiRe.test(content), `${rel} must not contain emojis`).toBe(false);
    }
  });

  it('contains zero em-dashes in all new Wave 3 files and Wave 3 code blocks', () => {
    for (const rel of WAVE3_EMDASH_FREE_FILES) {
      const content = read(rel);
      expect(content.includes('\u2014'), `${rel} must not contain em-dashes`).toBe(false);
    }
    const sandboxSrc = read('src/lib/commander/sandboxMode.js');
    const idscanIdx = sandboxSrc.indexOf('idscan_net:');
    const normalizeIdx = sandboxSrc.indexOf('function normalizeHeaderKey');
    expect(sandboxSrc.slice(idscanIdx, normalizeIdx).includes('\u2014')).toBe(false);
  });
});
