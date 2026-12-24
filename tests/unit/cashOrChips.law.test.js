/**
 * A buy-in is paid in cash or chips, never a card, and one rebuy is charged once
 * whichever screen records it (owner, 2026-12-24).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BUY_IN_PAYMENT_METHOD_OPTIONS, buyInPaymentMethod } from '../../src/lib/commander/paymentMethods';
import { buyInPaymentRefusal } from '../../src/lib/commander/cashier/cashierSaleRules';
import { cageDownMethodsFor } from '../../src/lib/commander/cashier/cageDownSlip';
import { settleBuyIn } from '../../src/lib/commander/tournamentBuyInSettlement';
import { tournamentChargeBody, tournamentChargeKey } from '../../src/lib/commander/tournamentChargeKey';

const read = (p) => readFileSync(p, 'utf8');
function sources(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.jsx?$/.test(name) ? [path] : [];
  });
}

describe('cash or chips', () => {
  it('is the whole list, and blank is cash', () => {
    expect(BUY_IN_PAYMENT_METHOD_OPTIONS.map((o) => o.value)).toEqual(['cash', 'chips']);
    expect([buyInPaymentMethod(), buyInPaymentMethod(''), buyInPaymentMethod(' CHIPS ')]).toEqual(['cash', 'cash', 'chips']);
    for (const bad of ['card', 'credit', 'marker', 'transfer', 'other', 'visa', 7]) expect(buyInPaymentMethod(bad)).toBeNull();
  });

  it('refuses a card on a cash game buy-in, alone or as half of one, and leaves other sales alone', () => {
    for (const type of ['buy_in', 'add_on']) {
      expect(buyInPaymentRefusal(type, ['card'])).toMatchObject({ status: 400, body: { code: 'INVALID_PAYMENT_METHOD' } });
      expect(buyInPaymentRefusal(type, ['cash', 'card'])).not.toBeNull();
      expect(buyInPaymentRefusal(type, ['chips', 'cash'])).toBeNull();
    }
    for (const type of ['membership', 'time_purchase', 'cash_out']) expect(buyInPaymentRefusal(type, ['card'])).toBeNull();
  });

  it('holds on paper slips and on a split tournament entry', () => {
    expect(cageDownMethodsFor('buy_in')).toEqual(['cash', 'chips']);
    expect(cageDownMethodsFor('time_purchase')).toContain('card');
    const split = settleBuyIn({ tournament: { buyin_amount: 100, buyin_fee: 0 }, tenders: [{ type: 'cash', amount: 60 }, { type: 'card', amount: 40 }] });
    expect(split.error).toMatchObject({ code: 'INVALID_PAYMENT_METHOD' });
  });

  it('is asked by every server door that takes a buy-in', () => {
    for (const kind of ['rebuy', 'addon']) {
      const route = read(`pages/api/tournaments/[id]/entries/[entryId]/${kind}.js`);
      expect(route).toMatch(/buyInPaymentMethod\(req\.body\?\.payment_method\)/);
      expect(route).toMatch(/p_payment_method: paymentMethod/);
    }
    expect(read('pages/api/tournaments/[id]/register.js')).toMatch(/ENTRY_PAYMENT_METHODS = BUY_IN_PAYMENT_METHODS/);
    expect(read('pages/api/cashier.js')).toMatch(/buyInPaymentRefusal\(type,/);
  });

  it('is what every buy-in screen offers', () => {
    for (const path of ['src/components/commander/cashier/CashierSeatAndTournamentModal.jsx', 'src/components/commander/cashier/CashierBuyInModal.jsx', 'pages/commander/td/[tournamentId]/register.js']) {
      expect(read(path), path).toMatch(/BUY_IN_PAYMENT_METHOD_OPTIONS/);
      expect(read(path), path).not.toMatch(/CASH_TX_PAYMENT_METHOD_OPTIONS/);
    }
  });
});

describe('one rebuy, one charge', () => {
  it('gives the same rebuy the same key on every screen, and the next rebuy a new one', () => {
    expect(tournamentChargeKey('rebuy', { id: 'e1' })).toBe('rebuy-e1-0');
    expect(tournamentChargeKey('rebuy', { entry_id: 'e1', id: 'seat', rebuy_count: 1 })).toBe('rebuy-e1-1');
    expect(tournamentChargeKey('addon', { entry_id: 'e1' })).toBe('addon-e1');
    expect(tournamentChargeBody('rebuy', { id: 'e1' }, 'chips')).toEqual({ idempotency_key: 'rebuy-e1-0', payment_method: 'chips' });
    expect(() => tournamentChargeKey('rebuy', {})).toThrow();
  });

  it('has no caller that builds its own body', () => {
    const callers = [...sources('src/components'), ...sources('pages/commander')]
      .filter((path) => /\/entries\/[^\n]*\/(rebuy|addon)`/.test(read(path)));
    expect(callers.length).toBeGreaterThanOrEqual(5);
    for (const path of callers) {
      const text = read(path);
      const calls = text.match(/\/entries\/[^\n]*\/(?:rebuy|addon)`/g).length;
      const bodies = (text.match(/tournamentChargeBody\(/g) || []).length;
      // The cashier picks the address by kind and sends one body.
      expect(bodies, path).toBeGreaterThanOrEqual(path.includes('CashierSeatAndTournament') ? 1 : calls);
    }
  });

  it('is fed the real rebuy count by every list a screen charges from', () => {
    for (const path of ['pages/api/tournaments/player-entries.js', 'pages/api/tournaments/[id]/entries.js', 'pages/api/tournaments/[id]/floor-view.js', 'pages/api/dealer/tablet-data.js', 'pages/api/tables/by-number.js']) {
      expect(read(path), path).toMatch(/rebuy_count:/);
    }
  });
});
