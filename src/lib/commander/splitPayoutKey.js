/**
 * Keys of a payout paid to several people (a bad beat jackpot), one cage row
 * per recipient: `promo-payout:<base>:<part>` (written by pages/api/promotions
 * index.js, one recordPromoPayout per share).
 * Pure, safe on server and browser (promotionsLedger.js counts them).
 */
export const SPLIT_PAYOUT_PARTS = Object.freeze(['loser', 'winner', 'table']);
const SPLIT_PART_SUFFIX = new RegExp(`:(${SPLIT_PAYOUT_PARTS.join('|')})$`);

/** The payout a cage key belongs to: `bbj:jp:1:loser` -> `bbj:jp:1` (unchanged when not a part). */
export function splitPayoutBase(sourceKey) {
  return String(sourceKey || '').replace(SPLIT_PART_SUFFIX, '');
}

/** The source key of one recipient's share: `bbj:jp:1` + `loser` -> `bbj:jp:1:loser`. */
export function splitPayoutKey(baseKey, part) {
  if (!SPLIT_PAYOUT_PARTS.includes(part)) throw new Error(`splitPayoutKey: unknown part ${part}`);
  return `${baseKey}:${part}`;
}
