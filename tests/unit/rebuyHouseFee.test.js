import { it, expect } from 'vitest';
import { settleBuyIn } from '../../src/lib/commander/tournamentBuyInSettlement';
import { rebuyPrice } from '../../src/lib/commander/rebuyPrice';
import { rebuyReceiptFields } from '../../src/lib/commander/rebuyReceipt';

const tournament = { buyin_amount: 100, buyin_fee: 20, rebuy_amount: 100 };
it('quotes the combined charge once and itemizes the actual receipt including on historical replay', () => {
  expect(rebuyPrice(tournament)).toBe(120);
  expect(rebuyPrice({ ...tournament, buyin_fee: 0 })).toBe(100);
  expect(rebuyPrice({ rebuy_amount: '0.10', buyin_fee: '0.20' })).toBe(0.30);
  for (const fee of [0, 20]) {
    expect(rebuyReceiptFields({ cost: 100 + fee, rebuy_fee: fee }, {}, tournament))
      .toMatchObject({ buyinAmount: 100, buyinFee: fee, dealerAddon: 0 });
  }
});
it('keeps the full seat fee due on a discounted or voucher-funded re-entry', () => {
  for (const options of [{ discount: 120 }, { voucherValue: 120 }, { voucherValue: 80, discount: 40 }]) {
    const { settlement } = settleBuyIn({ tournament, paymentMethod: 'cash', reentry: true, ...options });
    expect(settlement).toMatchObject({ due: 20, legs: [{ buyin: 0, fee: 20, amount: 20 }] });
  }
});
