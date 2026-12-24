/**
 * The weekly owner email carries the room's newest nightly audit chain head
 * ("Audit Chain Fingerprint"), read from commander_audit_chain_anchors
 * (migration 20261211221000), so owners hold a copy outside the database.
 * The database side is proven by scripts/ci/test-audit-chain-ops.sh.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  AUDIT_ANCHOR_TABLE, AUDIT_FINGERPRINT_NOTE, auditFingerprintRows, buildWeeklyOwnerEmail, fetchAuditChainFingerprint,
} from '../../src/lib/commander/weeklyOwnerReport.js';
import { createSchemaAwareSupabaseMock } from '../helpers/schemaAwareSupabaseMock.js';

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const HASH = 'a3f1'.repeat(16);
const week = { start: '2026-11-30', end: '2026-12-06' };
const current = { revenue: 100, total_players: 4, table_hours: 2, tournaments_run: 0, revenue_breakdown: {} };
const anchor = { anchor_date: '2026-12-06', head_seq: 412, head_hash: HASH, verified: true, anchored_at: '2026-12-06T04:35:02Z' };

describe('fetchAuditChainFingerprint', () => {
  it('reads the newest anchor for the room only, with real columns', async () => {
    const sb = createSchemaAwareSupabaseMock({ fixtures: { [AUDIT_ANCHOR_TABLE]: [anchor] } });
    const out = await fetchAuditChainFingerprint(sb, 1996);
    expect(out).toEqual({ status: 'ok', anchor });
    const [call] = sb.recordedCalls;
    expect(call.table).toBe('commander_audit_chain_anchors');
    expect(call.filters).toEqual([{ op: 'eq', col: 'venue_key', val: 1996 }]);
    expect(call.limitCount).toBe(1);
  });
  it('says none when nothing is recorded yet', async () => {
    const sb = createSchemaAwareSupabaseMock({ fixtures: { [AUDIT_ANCHOR_TABLE]: [] } });
    expect(await fetchAuditChainFingerprint(sb, 7)).toEqual({ status: 'none' });
  });
  it('says unavailable on a failed read or a throw, never a fake fingerprint', async () => {
    const failing = createSchemaAwareSupabaseMock({ fixtures: { [AUDIT_ANCHOR_TABLE]: () => ({ data: null, error: { message: 'timeout' } }) } });
    expect(await fetchAuditChainFingerprint(failing, 7)).toEqual({ status: 'unavailable' });
    const throwing = { from() { throw new Error('network down'); } };
    expect(await fetchAuditChainFingerprint(throwing, 7)).toEqual({ status: 'unavailable' });
  });
});

describe('Audit Chain Fingerprint rows', () => {
  it('shows the date, entry number, full hash and check result', () => {
    expect(auditFingerprintRows({ status: 'ok', anchor })).toEqual([
      ['Recorded', 'Dec 6, 2026'],
      ['Entry Number', '412'],
      ['Fingerprint', HASH],
      ['Nightly Check', 'Passed'],
    ]);
  });
  it('says plainly when the nightly check did not pass', () => {
    const rows = auditFingerprintRows({ status: 'ok', anchor: { ...anchor, verified: false } });
    expect(rows).toContainEqual(['Nightly Check', 'Did Not Pass. Smarter.Poker Has Been Alerted']);
  });
  it('handles a room with no chained entries, nothing recorded, and a failed read', () => {
    expect(auditFingerprintRows({ status: 'ok', anchor: { ...anchor, head_seq: null, head_hash: null } }))
      .toEqual([['Recorded', 'Dec 6, 2026'], ['Fingerprint', 'No Audit Entries Yet']]);
    expect(auditFingerprintRows({ status: 'none' })).toEqual([['Fingerprint', 'Not Recorded Yet']]);
    expect(auditFingerprintRows({ status: 'unavailable' })).toEqual([['Fingerprint', 'Unavailable This Week']]);
    expect(auditFingerprintRows(undefined)).toBeNull();
  });
});

describe('weekly owner email section', () => {
  it('prints the fingerprint in the HTML and the text', () => {
    const out = buildWeeklyOwnerEmail({ venueName: 'Aces', week, current, prev: {}, fingerprint: { status: 'ok', anchor } });
    expect(out.html).toContain('AUDIT CHAIN FINGERPRINT');
    expect(out.html).toContain(HASH);
    expect(out.html).toMatch(/monospace;font-size:12px;word-break:break-all">a3f1/);
    expect(out.text).toContain('Audit Chain Fingerprint');
    expect(out.text).toContain(`Fingerprint: ${HASH}`);
    expect(out.text).toContain('Entry Number: 412');
    expect(out.text).toContain('Nightly Check: Passed');
    expect(out.text).toContain(AUDIT_FINGERPRINT_NOTE);
    // The section sits after the detail and before the footer link.
    expect(out.text.indexOf('Audit Chain Fingerprint')).toBeLessThan(out.text.indexOf('Full reports:'));
  });
  it('still sends with Unavailable when the read failed', () => {
    const out = buildWeeklyOwnerEmail({ venueName: 'Aces', week, current, prev: {}, fingerprint: { status: 'unavailable' } });
    expect(out.text).toContain('Fingerprint: Unavailable This Week');
    expect(out.html).toContain('Unavailable This Week');
  });
  it('escapes whatever the anchor row holds', () => {
    const out = buildWeeklyOwnerEmail({ venueName: 'Aces', week, current, prev: {},
      fingerprint: { status: 'ok', anchor: { ...anchor, head_hash: '<img src=x>' } } });
    expect(out.html).not.toContain('<img src=x>');
    expect(out.html).toContain('&lt;img src=x&gt;');
  });
  it('leaves the email unchanged when no fingerprint is passed', () => {
    const out = buildWeeklyOwnerEmail({ venueName: 'Aces', week, current, prev: {} });
    expect(out.html).not.toContain('AUDIT CHAIN FINGERPRINT');
    expect(out.text).not.toContain('Audit Chain Fingerprint');
  });
  it('the route reads the fingerprint for every room it emails and records the head it sent', () => {
    const src = read('pages/api/internal/weekly-owner-report.js');
    expect(src).toMatch(/const fingerprint = await fetchAuditChainFingerprint\(sb, venue\.id\);/);
    // The Memberships & Rewards block (2026-12-14) rides after the fingerprint.
    expect(src).toMatch(/buildWeeklyOwnerEmail\(\{ venueName: venue\.name, week, current: cur, prev, fingerprint(, memberships)? \}\)/);
    expect(src).toMatch(/audit_head_hash: fingerprint\.anchor\?\.head_hash \?\? null/);
  });
});
