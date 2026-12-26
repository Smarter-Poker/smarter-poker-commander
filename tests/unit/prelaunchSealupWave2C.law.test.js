/**
 * PERMANENT PRE-LAUNCH SEAL-UP REGRESSION LAWS — WAVE 2C
 * (Cashier, Memberships, Comps, Responsible Gaming, Privacy Tombstones,
 *  FinCEN Title 31 24h Rolling CTR/Structuring, Enterprise Roll-Up & API Error Safety)
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isLawfullyErasedMember } from '../../src/lib/commander/erasedMember.js';
import { safeClientErrorMessage } from '../../src/lib/commander/safeApiError.js';
import {
  evaluateRolling24hCashThresholds,
  FINCEN_CTR_THRESHOLD_USD,
  FINCEN_STRUCTURING_MIN_USD,
} from '../../pages/api/reports/loss-prevention.js';

const ROOT = join(__dirname, '..', '..');

function walkApiFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walkApiFiles(full, out);
    } else if (/\.jsx?$/.test(entry)) {
      out.push(relative(ROOT, full).split('\\').join('/'));
    }
  }
  return out;
}

describe('Wave 2C Pre-Launch Root-Cause Regression Laws', () => {
  it('H-14 GLOBAL LAW: zero API routes in pages/api/ may call `return reportApiError(err, req, res)` without sending an HTTP response', () => {
    const apiFiles = walkApiFiles(join(ROOT, 'pages/api'));
    const offenders = [];
    for (const relPath of apiFiles) {
      const src = readFileSync(join(ROOT, relPath), 'utf8');
      if (/return\s+reportApiError\s*\(/.test(src) || /reportApiError\s*\([^)]*,\s*res\s*\)/.test(src)) {
        offenders.push(relPath);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('C-10, C-12, C-15, M-17: isLawfullyErasedMember detects both [LAWFUL-ERASURE-TOMBSTONE: and [GDPR_TOMBSTONE] plus REDACTED/ERASURE rows', () => {
    expect(isLawfullyErasedMember({ notes: 'Prior VIP [LAWFUL-ERASURE-TOMBSTONE:2026-12-01]' })).toBe(true);
    expect(isLawfullyErasedMember({ notes: '[GDPR_TOMBSTONE]' })).toBe(true);
    expect(isLawfullyErasedMember({ first_name: 'REDACTED', last_name: 'ERASURE' })).toBe(true);
    expect(isLawfullyErasedMember({ first_name: 'REDACTED', last_name: 'ERASED' })).toBe(true);
    expect(isLawfullyErasedMember({ membership_status: 'erased' })).toBe(true);
    expect(isLawfullyErasedMember({ first_name: 'Daniel', last_name: 'Negreanu', membership_status: 'active' })).toBe(false);
  });

  it('M-03: safeClientErrorMessage strips Postgres/PostgREST schema leaks while preserving domain error messages', () => {
    expect(
      safeClientErrorMessage('null value in column "venue_id" of relation "commander_members" violates not-null constraint')
    ).toBe('Operation Could Not Be Completed');
    expect(
      safeClientErrorMessage({ message: 'PGRST204: Could not find the "foo_bar" column of "commander_staff"' }, 'Save Failed')
    ).toBe('Save Failed');
    expect(
      safeClientErrorMessage('Insufficient Comp Balance For Redemption', 'Redemption Failed')
    ).toBe('Insufficient Comp Balance For Redemption');
  });

  it('Tier 1 FinCEN Title 31: evaluateRolling24hCashThresholds flags >= $10,000 rolling 24h CTR and $8,000-$9,999 structuring splits', () => {
    const baseMs = Date.parse('2026-12-25T18:00:00Z');
    const txs = [
      // Patron A: three $3,500 cash buy-ins across 14 hours = $10,500 -> Mandatory CTR
      { id: '1', member_id: 'mem-ctr', player_name: 'High Roller', type: 'buy_in', payment_method: 'cash', amount: 3500, created_at: new Date(baseMs).toISOString() },
      { id: '2', member_id: 'mem-ctr', player_name: 'High Roller', type: 'buy_in', payment_method: 'cash', amount: 3500, created_at: new Date(baseMs + 6 * 3600_000).toISOString() },
      { id: '3', member_id: 'mem-ctr', player_name: 'High Roller', type: 'buy_in', payment_method: 'cash', amount: 3500, created_at: new Date(baseMs + 14 * 3600_000).toISOString() },
      // Patron B: three $3,000 cash buy-ins across 8 hours = $9,000 -> Structuring Watch (< $10k, >= $8k)
      { id: '4', member_id: 'mem-struct', player_name: 'Split Buyer', type: 'buy_in', payment_method: 'cash', amount: 3000, created_at: new Date(baseMs).toISOString() },
      { id: '5', member_id: 'mem-struct', player_name: 'Split Buyer', type: 'buy_in', payment_method: 'cash', amount: 3000, created_at: new Date(baseMs + 2 * 3600_000).toISOString() },
      { id: '6', member_id: 'mem-struct', player_name: 'Split Buyer', type: 'buy_in', payment_method: 'cash', amount: 3000, created_at: new Date(baseMs + 5 * 3600_000).toISOString() },
      // Voided $12,000 transaction MUST NOT trigger false CTR
      { id: '7', member_id: 'mem-void', player_name: 'Voided Buy', type: 'buy_in', payment_method: 'cash', amount: 12000, voided_at: new Date(baseMs + 60_000).toISOString(), created_at: new Date(baseMs).toISOString() },
    ];

    const report = evaluateRolling24hCashThresholds(txs);
    expect(FINCEN_CTR_THRESHOLD_USD).toBe(10_000);
    expect(FINCEN_STRUCTURING_MIN_USD).toBe(8_000);
    expect(report.ctr_required).toHaveLength(1);
    expect(report.ctr_required[0].member_id).toBe('mem-ctr');
    expect(report.ctr_required[0].rolling_24h_cash_in).toBe(10_500);
    expect(report.structuring_watch).toHaveLength(1);
    expect(report.structuring_watch[0].member_id).toBe('mem-struct');
    expect(report.structuring_watch[0].rolling_24h_cash_in).toBe(9_000);
  });

  it('C-11, H-15, H-17, M-15, M-17: gift-passes 1-arg audit & void RPC, membership-plans getStaffData, OAuth nonce cookie, and room-economics player_id stay wired', () => {
    const giftPassesSrc = readFileSync(join(ROOT, 'pages/api/memberships/gift-passes.js'), 'utf8');
    expect(giftPassesSrc).toContain('commander_void_membership_gift_pass');
    expect(giftPassesSrc).toContain('refuseIfDayClosed');
    expect(giftPassesSrc).not.toContain('recordStaffAction(db,');

    const membershipPlansSrc = readFileSync(join(ROOT, 'pages/commander/membership-plans.js'), 'utf8');
    expect(membershipPlansSrc).not.toContain('getStaffSession()?.role');
    expect(membershipPlansSrc).toContain('getStaffData()?.role');

    const acctConnectSrc = readFileSync(join(ROOT, 'pages/api/accounting/connect.js'), 'utf8');
    const acctCallbackSrc = readFileSync(join(ROOT, 'pages/api/accounting/callback.js'), 'utf8');
    expect(acctConnectSrc).toContain('commander_acct_oauth_nonce');
    expect(acctCallbackSrc).toContain('commander_acct_oauth_nonce');
    expect(acctCallbackSrc).toContain('timingSafeEqual');

    const tokeCardSrc = readFileSync(
      join(ROOT, 'src/components/commander/reports/CloseDayTokePoolCard.jsx'),
      'utf8'
    );
    expect(tokeCardSrc).toContain('escapeCsvCell');
    expect(tokeCardSrc).toContain('\\uFEFF');

    const roomEconSrc = readFileSync(join(ROOT, 'pages/api/analytics/room-economics.js'), 'utf8');
    expect(roomEconSrc).toContain('player_id: memberRow?.user_id || null');
    expect(roomEconSrc).toContain('isLawfullyErasedMember');
  });
});
