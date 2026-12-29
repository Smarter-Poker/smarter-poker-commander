/**
 * Member Import Forensic Audit Hardening Law Tests (FA-01 through FA-18).
 *
 * Permanently locks down every single bug, wiring gap, and security/compliance
 * defect discovered during the full adversarial forensic audit of Waves 1-3.
 */
import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import {
  buildPreFlightSummaryCsv,
  buildOpeningBalanceCertificateHtml,
} from '../../src/lib/commander/memberImportExports';
import { joinRosterTables } from '../../src/lib/commander/memberImportJoin';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Member Import Forensic Audit Hardening (FA-01 through FA-18)', () => {
  it('FA-01: import-jobs.js approve passes approving caller as actorStaff and stager as terminalStaff/processedBy', () => {
    const src = read('pages/api/members/import-jobs.js');
    expect(src).toContain('actorStaff: resolved.staff');
    expect(src).toContain('processedBy: target.staged_by_id || null');
    expect(src).not.toMatch(/actorStaff:\s*\{\s*id:\s*target\.staged_by_id/);
  });

  it('FA-02: import.js enforces 24h TTL and cumulative opening-balance ceiling across chunks for staged_job_id', () => {
    const src = read('pages/api/members/import.js');
    expect(src).toContain('const stagedTtlMs = 24 * 60 * 60 * 1000');
    expect(src).toContain('if ((nowMs - stagedTs) > stagedTtlMs) return false');
    expect(src).toContain('row?.details?.staged_job_id === matchedJob.job_id');
    expect(src).toContain('withinCompCeiling && withinTimeCeiling');
    expect(src).toContain('staged_job_id: openingApprovalOut.staged_job_id');
  });

  it('FA-03: multi-chunk sync_missing_action carries matched_existing_ids through prior_seen and seen_keys', () => {
    const apiSrc = read('pages/api/members/import.js');
    const uiSrc = read('pages/commander/member-import.js');
    expect(apiSrc).toContain('priorSeen.matched_existing_ids');
    expect(apiSrc).toContain('matched_existing_ids: [...matchedExistingIds]');
    expect(uiSrc).toContain('matched_existing_ids: []');
  });

  it('FA-04: GET /api/members?last_import=true aggregates all chunks sharing the latest import_session_id', () => {
    const src = read('pages/api/members/index.js');
    expect(src).toContain(".eq('action', 'members_csv_import_batch')");
    expect(src).toContain('.limit(100)');
    expect(src).toContain('latest?.details?.import_session_id');
    expect(src).toContain('r?.details?.import_session_id === latestSessionId');
  });

  it('FA-05: needs_waiver filter and import waiver guard check both signed_waiver_at and waiver_signed_at', () => {
    const idxSrc = read('pages/api/members/index.js');
    const impSrc = read('pages/api/members/import.js');
    expect(idxSrc).toMatch(/\.is\('signed_waiver_at',\s*null\)\s*\.is\('waiver_signed_at',\s*null\)/);
    expect(impSrc).toContain('signed_waiver_at, waiver_signed_at');
    expect(impSrc).toContain('!(existingMatch.signed_waiver_at || existingMatch.waiver_signed_at)');
  });

  it('FA-06: explicit merge_into_member_id checks byNumber/byEmail/byPhone conflicts against other members', () => {
    const src = read('pages/api/members/import.js');
    expect(src).toContain('const hasOtherOwner = (set) =>');
    expect(src).toContain('Member Identifiers Conflict With Another Existing Record');
  });

  it('FA-07: expire_missing and import-jobs call logAudit with the single camelCase options object', () => {
    const impSrc = read('pages/api/members/import.js');
    const jobsSrc = read('pages/api/members/import-jobs.js');
    expect(impSrc).not.toContain('logAudit(getSupabase(),');
    expect(jobsSrc).not.toContain('logAudit(sb,');
    expect(impSrc).toContain("action: 'members_roster_sync_expired_missing'");
    expect(jobsSrc).toContain("action: 'member_import_job_approved'");
    expect(jobsSrc).toContain("action: 'member_import_job_rejected'");
    expect(jobsSrc).toContain("action: 'member_import_job_cancelled'");
  });

  it('FA-08: expire_missing pre-selects candidates and excludes staff/admin, erased tombstones, and note-tagged self-exclusions', () => {
    const src = read('pages/api/members/import.js');
    expect(src).toContain("if (mt && mt !== 'player') continue;");
    expect(src).toContain('if (isLawfullyErasedMember(m)) continue;');
    expect(src).toContain('evaluateMemberSelfExclusionNotes(m).excluded');
  });

  it('FA-09: import-jobs guards reject/cancel and import.js applies autoSuspendedExpiredId on update rows', () => {
    const jobsSrc = read('pages/api/members/import-jobs.js');
    const impSrc = read('pages/api/members/import.js');
    expect(jobsSrc).toContain('Only Pending Staged Import Jobs Can Be Rejected');
    expect(jobsSrc).toContain('Only The Owner Or Original Stager Of A Pending Job Can Cancel It');
    expect(impSrc).toContain('autoSuspendedExpiredId = true');
    expect(impSrc).toContain('rawStatusStr || autoSuspendedExpiredId');
  });

  it('FA-10: print window helpers never pass noopener,noreferrer to window.open and ImportLaunchpad warns if blocked', () => {
    const expSrc = read('src/lib/commander/memberImportExports.js');
    const padSrc = read('src/components/commander/memberImport/ImportLaunchpad.jsx');
    expect(expSrc).not.toMatch(/window\.open\([^)]*noopener/);
    expect(expSrc).toContain('win.opener = null');
    expect(padSrc).toContain('Pop-Up Blocked. Allow Pop-Ups For This Site To Print.');
  });

  it('FA-11: buildOpeningBalanceCertificateHtml renders exact values passed by member-import.js setLastSessionMeta', () => {
    const html = buildOpeningBalanceCertificateHtml({
      venueName: 'Apex Poker Club',
      sessionId: 'sess_123',
      fileName: 'roster.csv',
      fileSha256: 'abc123def456',
      timestampIso: '2026-12-28T20:00:00.000Z',
      totalRows: 42,
      imported: 38,
      updated: 4,
      openingCompDollars: 1250.5,
      openingTimeMinutes: 360,
      importingManager: 'Sam Floor',
      approverName: 'Dana Owner',
      approverRole: 'owner',
    });
    expect(html).toContain('38');
    expect(html).toContain('$1,250.50');
    expect(html).toContain('360 Minutes (6.00 Hours)');
    expect(html).toContain('2026-12-28T20:00:00.000Z');
  });

  it('FA-12: buildPreFlightSummaryCsv handles object-shaped complianceFlags, missingFromFile, nearDuplicates, and unknownTiers', () => {
    const csv = buildPreFlightSummaryCsv({
      fileName: 'club.csv',
      mode: 'update',
      totalRows: 10,
      validRows: 9,
      unknownTiers: [{ key: 'founders', label: 'Founders Club', count: 3 }],
      nearDuplicates: [{ row: 4, member_name: 'Bob Smith', reasons: ['Nickname Match', 'Same Phone'] }],
      complianceFlags: {
        min_age: 21,
        expired_ids: [{ row: 2, name: 'Jane Doe', id_expiry: '2020-01-01' }],
        underage: [{ row: 5, name: 'Kid Player', date_of_birth: '2010-05-05', min_age: 21 }],
      },
      missingFromFile: {
        count: 14,
        sample: [{ id: '1', name: 'Old Regular', member_number: 'M-99', membership_tier: 'monthly' }],
      },
    });
    expect(csv).toContain('Compliance Flags,2');
    expect(csv).toContain('Missing From File,14');
    expect(csv).toContain('Expired ID (2020-01-01)');
    expect(csv).toContain('Underage (DOB 2010-05-05, Minimum 21+)');
    expect(csv).toContain('Bob Smith');
    expect(csv).toContain('Nickname Match, Same Phone');
    expect(csv).toContain('Founders Club,3 Rows');
    expect(csv).toContain('Old Regular,#M-99 monthly');
  });

  it('FA-13: ImportLaunchpad tracks activeQueueRef for pause/resume during retries and handles zero printable cards', () => {
    const src = read('src/components/commander/memberImport/ImportLaunchpad.jsx');
    expect(src).toContain('activeQueueRef.current');
    expect(src).toContain('No Printable Member Cards');
  });

  it('FA-14 & FA-15: member-import.js clears all Wave 3 states on reset, revokes OCR preview URLs, and hashes fresh validRows', () => {
    const src = read('pages/commander/member-import.js');
    expect(src).toContain('clearOcrPreview');
    expect(src).toContain('URL.revokeObjectURL');
    expect(src).toContain("setSyncMissingPin('')");
    expect(src).toContain("setActiveFileSha('')");
    expect(src).toContain('const digest = await sha256Hex(JSON.stringify(validRows))');
  });

  it('FA-16: members.js hides Needs Or Expired ID from Member View select when !canViewIdDocuments', () => {
    const src = read('pages/commander/members.js');
    expect(src).toContain("DIRECTORY_VIEWS.filter(({ id }) => id !== 'needs_id' || canViewIdDocuments)");
  });

  it('FA-17 & FA-18: MultiFileJoinPanel clamps key columns and joinRosterTables handles blank and duplicate secondary headers safely', () => {
    const panelSrc = read('src/components/commander/memberImport/ImportWave3Panels.jsx');
    expect(panelSrc).toContain('safePrimaryKeyCol');
    expect(panelSrc).toContain('safeSecondaryKeyCol');

    const res = joinRosterTables(
      { headers: ['ID', ' ', 'Notes'], rows: [['1', 'keep', '']] },
      { headers: ['ID', '  ', 'Notes', 'Notes'], rows: [['1', 'extra', 'first-note', 'second-note']] },
      { primaryKeyCol: 0, secondaryKeyCol: 0, keyType: 'member_number' }
    );
    expect(res.stats.matched).toBe(1);
    // Blank primary cell 'keep' must NOT be overwritten by whitespace secondary header,
    // and both duplicate 'Notes' columns must be preserved (first fills blank, second appends).
    expect(res.rows[0][1]).toBe('keep');
    expect(res.rows[0][2]).toBe('first-note');
    expect(res.rows[0]).toContain('extra');
    expect(res.rows[0]).toContain('second-note');
  });
});
