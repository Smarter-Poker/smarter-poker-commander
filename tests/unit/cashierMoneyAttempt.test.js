import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ATTEMPT_TTL_MS, createMoneyAttempts } from '../../src/lib/commander/moneyAttempt';
import { readCashierWindow } from './helpers/cashierSource.js';

const make = () => { let n = 0; let t = 0; const a = createMoneyAttempts(() => `key-${(n += 1)}`, () => t); return { a, wait: (ms) => { t += ms; } }; };
const CASH_OUT = ['cash_out', 1, 'm1', 'Alex Rivera', null, 300, 'cash'];

describe('a money operation keeps its key until its outcome is known', () => {
  it.each([[0, 'no answer'], [500, 'server failure'], [504, 'gateway timeout'], [408, 'request timeout'], [200, 'unreadable success']])(
    'status %i (%s): pressing again repeats the same operation', (status) => {
      const { a } = make();
      const first = a.key(CASH_OUT);
      expect(a.settle(status, false)).toBe(false);
      expect(a.key([...CASH_OUT])).toBe(first);
    });
  it('a thrown request never reaches settle: the key is still kept', () => {
    const { a } = make();
    expect(a.key(CASH_OUT)).toBe(a.key(CASH_OUT));
  });
  it('a confirmed success or a refusal ends it: the next press is a new operation', () => {
    for (const [status, ok] of [[201, true], [200, true], [400, false], [403, false], [409, false]]) {
      const { a } = make();
      const first = a.key(CASH_OUT);
      expect(a.settle(status, ok)).toBe(true);
      expect(a.key(CASH_OUT)).not.toBe(first);
    }
  });
  it('another amount, player, table or method is another operation', () => {
    for (const i of [0, 2, 3, 4, 5, 6]) {
      const { a } = make();
      const first = a.key(CASH_OUT);
      expect(a.key(CASH_OUT.map((v, j) => (j === i ? 'x' : v)))).not.toBe(first);
    }
  });
  it('an unknown attempt is not mistaken for a retry later in the shift', () => {
    const { a, wait } = make();
    const first = a.key(CASH_OUT);
    wait(ATTEMPT_TTL_MS + 1);
    expect(a.key(CASH_OUT)).not.toBe(first);
  });
});

describe('LAW: no cashier money request makes a key per press', () => {
  const page = readCashierWindow('page');
  it('buy-in and cage operations take the key from moneyAttempts and settle it', () => {
    expect(page.match(/moneyAttemptsRef\.current\.key\(/g)).toHaveLength(2);
    expect(page.match(/moneyAttemptsRef\.current\.settle\(/g)).toHaveLength(2);
    expect(page).not.toMatch(/createIdempotencyKey/);
  });
  it('a lost answer is remembered and looked up in both paths', () => {
    expect(page.match(/trackAttempt\((?:false|buyInKnown|outcomeKnown), /g)).toHaveLength(4);
    expect(page).toContain('<CashierUnconfirmed');
  });
  it('a failure after a lost answer never says only "try again"', () => {
    expect(page).not.toMatch(/'(?:Buy-In|Cage Operation) Failed, Please Try Again'/);
  });
});
