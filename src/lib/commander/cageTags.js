/**
 * Cage ledger tags and promotion payouts.
 *
 * commander_cash_transactions.type is CHECK-limited to buy_in, cash_out,
 * add_on, time_purchase, membership and void, so table chip movements and
 * promotion payouts are stored as a typed row with a leading tag in notes:
 *   [CHIP FILL] / [TABLE CREDIT]  - table chip movements (pages/api/cashier.js)
 *   [PROMO PAYOUT]                - high hand, bad beat jackpot and drawing
 *                                   prizes paid from the cage (QA 2026-12-07:
 *                                   these payouts left no cage row, so the
 *                                   drawer never reconciled after one).
 * Internal bookkeeping tags such as [MEMBER:<uuid>] and [IDEM:<key>] are for
 * the code only; stripInternalTags() removes them before staff see a note.
 */
import { resolveMemberCashTag, placeMemberTag } from './cashMemberTag';


export const PROMO_PAYOUT_PREFIX = '[PROMO PAYOUT]';

const LEADING_KIND_TAG_RE = /^\s*\[(CHIP FILL|TABLE CREDIT|PROMO PAYOUT)\]\s*/i;
const INTERNAL_TAG_RE = /\s*\[(MEMBER|IDEM|PAID_BY|SRC):[^\]]*\]/gi;

export function isPromoPayout(tx) {
  return Boolean(tx) && String(tx.notes || '').startsWith(PROMO_PAYOUT_PREFIX);
}

/** Note text a member of staff should read: no internal ids, no kind tag. */
export function stripInternalTags(notes) {
  return String(notes || '')
    .replace(INTERNAL_TAG_RE, '')
    .replace(LEADING_KIND_TAG_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Record a promotion prize paid out of the cage. Idempotent on sourceKey:
 * the same payout is never written twice (unique idempotency_key).
 * `memberId` / `playerId` name the one winner when there is one: the row then
 * carries the member tag the database confirms for this venue (cashMemberTag.js),
 * placed after the "[PROMO PAYOUT]" prefix. A split payout with several
 * winners passes neither. A failed tag lookup writes nothing.
 * Returns { recorded, duplicate, error, row }.
 */
export async function recordPromoPayout(supabase, {
  venueId,
  amount,
  playerName,
  label,
  sourceKey,
  staffId = null,
  tableNumber = null,
  paymentMethod = 'cash',
  memberId = null,
  playerId = null,
} = {}) {
  const amt = roundMoney(amount);
  if (!supabase || !venueId || !sourceKey || !(amt > 0)) {
    return { recorded: false, duplicate: false, error: null, row: null };
  }
  let memberTag = '';
  try {
    memberTag = await resolveMemberCashTag(supabase, venueId, { memberId, playerId });
  } catch (tagError) {
    console.error('[cageTags] promo payout member tag lookup failed:', tagError?.message || tagError);
    return { recorded: false, duplicate: false, error: tagError, row: null };
  }
  const parsedTable = Number.parseInt(tableNumber, 10);
  const { data, error } = await supabase
    .from('commander_cash_transactions')
    .insert({
      venue_id: Number(venueId),
      player_name: String(playerName || 'Promotion Winner').trim().slice(0, 120) || 'Promotion Winner',
      table_number: Number.isInteger(parsedTable) && parsedTable > 0 ? parsedTable : null,
      type: 'cash_out',
      amount: amt,
      payment_method: paymentMethod,
      processed_by: staffId || null,
      notes: placeMemberTag(`${PROMO_PAYOUT_PREFIX} ${String(label || 'Promotion Payout').trim()}`, memberTag, { maxLength: 500 }),
      idempotency_key: `promo-payout:${sourceKey}`,
    })
    .select('id')
    .maybeSingle();
  if (error && String(error.code) === '23505') return { recorded: false, duplicate: true, error: null, row: null };
  if (error) {
    console.error('[cageTags] promo payout cage row failed:', error.message || error);
    return { recorded: false, duplicate: false, error, row: null };
  }
  return { recorded: true, duplicate: false, error: null, row: data };
}

/**
 * A cash prize paid from an award (drawings and other promotions) leaves the
 * cage. High hand and bad beat awards are recorded where they are paid
 * (high-hands/[id] and the jackpot payout), so they are not recorded twice.
 */
export async function recordAwardCagePayout(supabase, award) {
  if (!award || ['high_hand', 'bad_beat'].includes(award.award_type)) return { recorded: false };
  const { data: promo, error } = await supabase
    .from('commander_promotions')
    .select('name, prize_type')
    .eq('id', award.promotion_id)
    .maybeSingle();
  if (error) {
    console.error('[awards] promotion lookup for cage payout failed:', error.message || error);
    return { recorded: false };
  }
  if (promo && promo.prize_type && promo.prize_type !== 'cash') return { recorded: false };
  return recordPromoPayout(supabase, {
    venueId: award.venue_id,
    amount: award.prize_value,
    playerName: award.player_name,
    label: promo?.name || 'Promotion Prize',
    sourceKey: `award:${award.id}`,
    staffId: award.staffId || null,
  });
}
