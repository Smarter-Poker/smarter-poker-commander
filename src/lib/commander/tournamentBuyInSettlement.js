/**
 * What one tournament registration costs and how it was paid. One place.
 *
 * Until 2026-12-23 register.js filed every buy-in as a single row for the full
 * price under a single method. A dealer bonus was taken and never filed, a
 * split payment was filed under one method, and a freeroll discount or a seat
 * voucher was filed as money that never came in. The drawer could not balance.
 *
 *   price    buy-in + fee as the event lists it
 *   due      price - discount - voucher credit + dealer bonus: what the cage takes
 *   legs     one ledger row each, adding up to `due` exactly
 *
 * All arithmetic is in cents.
 */
import { BUY_IN_PAYMENT_TEXT, normalizeCashTxPaymentMethod } from './paymentMethods';

const cents = (value) => Math.max(0, Math.round((Number(value) || 0) * 100));
const dollars = (n) => n / 100;

/**
 * Tender types on the split screen -> methods the ledger column accepts. Cash and
 * chips are money (owner, 2026-12-24); a voucher is paper that stands for a seat.
 * Anything else is refused: a type this list did not know used to be filed as 'other'.
 */
const TENDER_METHODS = Object.freeze({ cash: 'cash', chips: 'chips', voucher: 'other' });
export const tenderPaymentMethod = (type) => TENDER_METHODS[String(type || 'cash').toLowerCase()] || null;

/**
 * @param tenders [{ type, amount }] of a split payment, or null for one method
 * @returns {{ settlement } | { error: { code, message } }}
 */
export function settleBuyIn({ tournament, paymentMethod, discount = 0, voucherValue = 0, dealerBonus = 0, tenders = null }) {
  const listedBuyIn = cents(tournament.buyin_amount);
  const fee = cents(tournament.buyin_fee);
  const discountCents = Math.min(cents(discount), listedBuyIn);
  const credit = Math.min(cents(voucherValue), listedBuyIn - discountCents + fee);
  const bonus = cents(dealerBonus);
  const due = listedBuyIn - discountCents + fee - credit + bonus;

  const paid = new Map();
  if (tenders) {
    // A redeemed seat voucher is already the credit above. Entered again as a
    // tender it is the same paper, not more money.
    let voucherLeft = credit;
    for (const tender of tenders) {
      let amount = cents(tender.amount);
      if (String(tender.type).toLowerCase() === 'voucher' && voucherLeft > 0) {
        const covered = Math.min(amount, voucherLeft);
        voucherLeft -= covered;
        amount -= covered;
      }
      const method = tenderPaymentMethod(tender.type);
      if (!method) return { error: { code: 'INVALID_PAYMENT_METHOD', message: BUY_IN_PAYMENT_TEXT } };
      if (amount > 0) paid.set(method, (paid.get(method) || 0) + amount);
    }
    const total = [...paid.values()].reduce((sum, n) => sum + n, 0);
    if (total < due) {
      return { error: { code: 'UNBALANCED_SPLIT_TENDER', message: `Split Tender Is Short By $${dollars(due - total).toFixed(2)}.` } };
    }
    // Change is handed back in cash, so it only ever comes off the cash.
    const change = total - due;
    if (change > (paid.get('cash') || 0)) {
      return { error: { code: 'UNBALANCED_SPLIT_TENDER', message: `Split Tender Is Over By $${dollars(change).toFixed(2)}.` } };
    }
    if (change > 0) paid.set('cash', paid.get('cash') - change);
  } else if (due > 0) {
    paid.set(normalizeCashTxPaymentMethod(paymentMethod), due);
  }

  // Fill the entry first, then the dealer bonus, from each payment in turn.
  let buyInLeft = Math.max(0, listedBuyIn - discountCents - credit);
  let feeLeft = listedBuyIn - discountCents + fee - credit - buyInLeft;
  const entryLegs = [];
  const bonusLegs = [];
  for (const [method, amount] of paid) {
    const toBuyIn = Math.min(amount, buyInLeft);
    const toFee = Math.min(amount - toBuyIn, feeLeft);
    const toBonus = amount - toBuyIn - toFee;
    buyInLeft -= toBuyIn;
    feeLeft -= toFee;
    if (toBuyIn + toFee > 0) {
      entryLegs.push({ kind: 'entry', payment_method: method, amount: dollars(toBuyIn + toFee), buyin: dollars(toBuyIn), fee: dollars(toFee) });
    }
    if (toBonus > 0) bonusLegs.push({ kind: 'dealer_bonus', payment_method: method, amount: dollars(toBonus) });
  }
  return {
    settlement: {
      price: dollars(listedBuyIn + fee),
      discount: dollars(discountCents),
      voucher_credit: dollars(credit),
      dealer_bonus: dollars(bonus),
      due: dollars(due),
      legs: [...entryLegs, ...bonusLegs],
    },
  };
}

/** One row at the full price: nothing about it needs keeping on the entry. */
export function isPlainSettlement(settlement) {
  return !settlement.discount && !settlement.voucher_credit && !settlement.dealer_bonus && settlement.legs.length <= 1;
}

/** How a saved entry was settled. Without a record it was the full price, one method. */
export function settlementOfEntry(entry, tournament) {
  const saved = entry?.metadata?.buyin_settlement;
  if (saved && Array.isArray(saved.legs)) return saved;
  return settleBuyIn({ tournament, paymentMethod: entry?.payment_method }).settlement;
}

/** Money expected in the drawer for the entry itself, without the dealer bonus. */
export function entryMoneyDue(entry, tournament) {
  const saved = entry?.metadata?.buyin_settlement;
  if (saved && Number.isFinite(Number(saved.due))) return dollars(cents(saved.due) - cents(saved.dealer_bonus));
  return dollars(cents(tournament.buyin_amount) + cents(tournament.buyin_fee));
}

/** The dealer bonus money that was filed for an entry. */
export function dealerBonusFiled(entry) {
  return dollars(cents(entry?.metadata?.buyin_settlement?.dealer_bonus));
}

/** Opens the note of a dealer bonus row; reconciliation reads the row by it. */
export const DEALER_BONUS_NOTE = 'Tournament Dealer Bonus';

/** What a printed buy-in receipt shows for a settlement: the money taken, not the listed price. */
export function settlementReceiptFields(settlement) {
  const entry = settlement.legs.filter((leg) => leg.kind === 'entry');
  const sum = (key) => dollars(entry.reduce((total, leg) => total + cents(leg[key]), 0));
  return {
    buyin_amount: sum('buyin'),
    buyin_fee: sum('fee'),
    dealer_addon: settlement.dealer_bonus,
    buyin_method: settlement.legs.length
      ? [...new Set(settlement.legs.map((leg) => leg.payment_method))].join(' + ').toUpperCase()
      : (settlement.voucher_credit > 0 ? 'SEAT VOUCHER' : 'NOTHING DUE'),
  };
}
