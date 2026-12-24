// Free Rolls Phase 3 independent review, money gates (2026-12-13).
//
// 1. A club voucher credits real comp money, so only comp staff (owner,
//    manager, dual rate, the comp.issue rule) may set or change its value.
// 2. The voucher covers EXTRA qualifications: a single-seat qualifier cannot
//    cash out their seat.
// 3. Freeroll promo fund posts (accrual and payout debit) follow the
//    jackpot.ledger_post rule (owner, manager, admin) and may never target a
//    regulated jackpot pool or a progressive jackpot.
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  voucherConfigNeedsCompRole,
  isReservedJackpotPoolKey,
  VOUCHER_CONFIG_ROLES,
} from '../../src/lib/commander/freerollSecurity';

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('Free Rolls money gates', () => {
  it('voucher value changes need comp staff; unchanged values do not', () => {
    const voucher = { double_qualifier_policy: 'club_voucher', double_qualifier_voucher_value: 100 };
    expect(VOUCHER_CONFIG_ROLES).toEqual(['owner', 'manager', 'dualrate']);
    expect(voucherConfigNeedsCompRole(null, voucher)).toBe(true);
    expect(voucherConfigNeedsCompRole({ double_qualifier_policy: 'bonus_chips' }, voucher)).toBe(true);
    expect(voucherConfigNeedsCompRole(voucher, { ...voucher, double_qualifier_voucher_value: 50000 })).toBe(true);
    expect(voucherConfigNeedsCompRole(voucher, { ...voucher })).toBe(false);
    expect(voucherConfigNeedsCompRole(null, { double_qualifier_policy: 'club_voucher', double_qualifier_voucher_value: 0 })).toBe(false);
    expect(voucherConfigNeedsCompRole(null, { double_qualifier_policy: 'bonus_chips' })).toBe(false);
  });

  it('create and update both enforce the voucher role gate', () => {
    expect(read('pages/api/freerolls/index.js')).toContain('voucherConfigNeedsCompRole(null, normalizedSettings)');
    expect(read('pages/api/freerolls/[id]/index.js')).toContain(
      'voucherConfigNeedsCompRole(normalizeFreerollSettings(existing.settings), merged)'
    );
  });

  it('claim_voucher refuses single-seat qualifiers before the RPC', () => {
    const my = read('pages/api/freerolls/my.js');
    const fn = my.slice(my.indexOf("if (action === 'claim_voucher')"));
    const gateAt = fn.indexOf('double_qual_count');
    const rpcAt = fn.indexOf("rpc('commander_freeroll_defer_or_voucher'");
    expect(gateAt).toBeGreaterThan(-1);
    expect(rpcAt).toBeGreaterThan(gateAt);
  });

  it('promo fund keys cannot be jackpot pools', () => {
    for (const k of ['primary_bbj', 'backup_bbj', 'high_hand_pool', 'splash_pot_pool', 'progressive:abc', 'PRIMARY_BBJ']) {
      expect(isReservedJackpotPoolKey(k)).toBe(true);
    }
    expect(isReservedJackpotPoolKey('freeroll_monthly')).toBe(false);
  });

  it('promo fund posts need owner, manager or admin, checked before any write', () => {
    const ops = read('pages/api/freerolls/[id]/operations.js');
    const link = ops.slice(ops.indexOf('async function handleLinkPromoFund'));
    expect(link.indexOf('OWNER_MANAGER_ADMIN')).toBeGreaterThan(-1);
    expect(link.indexOf('OWNER_MANAGER_ADMIN')).toBeLessThan(link.indexOf('.update('));
    const sync = ops.slice(ops.indexOf('async function handleSyncTournamentResults'), ops.indexOf('async function handleMergeFlights'));
    expect(sync.indexOf('OWNER_MANAGER_ADMIN')).toBeGreaterThan(-1);
    expect(sync.indexOf('OWNER_MANAGER_ADMIN')).toBeLessThan(sync.indexOf("status: 'completed'"));
    expect(sync).toContain('isReservedJackpotPoolKey(promoPoolKey)');
  });
});
